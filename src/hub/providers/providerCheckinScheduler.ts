import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  getProfileDir,
  parseProviderAccountKey,
  resolveAuthoritativeProfileDir,
  type ProviderAccountStore,
} from './accounts';
import {
  SCHEDULED_PROVIDER_IDS,
  accountKeyForProvider,
  defaultProviderFetch,
  parseProviderId,
  providerRegionOf,
  type CredentialAdapter,
  type EphemeralCredential,
  type ProviderCheckinOutcome,
  type ProviderCheckinResult,
  type ProviderCheckinStateRecord,
  type ProviderFetch,
  type ProviderId,
  type ProviderQuota,
  type ProviderRegistry,
} from './types';

export type ProviderCheckinRunStatus =
  | 'idle'
  | 'signed'
  | 'already_signed'
  | 'retry_waiting'
  | 'auth_required'
  | 'unsupported'
  | 'fatal';

const VALID_STATUS: readonly ProviderCheckinRunStatus[] = [
  'idle',
  'signed',
  'already_signed',
  'retry_waiting',
  'auth_required',
  'unsupported',
  'fatal',
];

const BACKOFF_MS = [5 * 60_000, 15 * 60_000, 45 * 60_000, 2 * 3600_000];
const MAX_RETRIES_PER_DAY = BACKOFF_MS.length;
const TICK_MS = 15 * 60_000;
const STARTUP_DELAY_MS = 20_000;

export interface ProviderCheckinSchedulerOptions {
  hubDir: string;
  registry: ProviderRegistry;
  providerIds?: readonly ProviderId[];
  /** Optional account-slot store; when absent the legacy single default slot is used. */
  accountStore?: ProviderAccountStore;
  fetchFn?: ProviderFetch;
  now?: () => number;
  random?: () => number;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
  sleepFn?: (ms: number) => Promise<void>;
  onSettled?: (
    providerId: ProviderId,
    result: ProviderCheckinResult,
    record: ProviderCheckinStateRecord,
  ) => void;
}

export interface ProviderQuotaRefreshResult {
  ok: boolean;
  providerId: ProviderId | null;
  quota?: ProviderQuota;
  code?: string;
}

/** A concrete scheduled account (the unit of single-flight and state). */
interface ScheduleTarget {
  providerId: ProviderId;
  accountKey: string;
  accountId: string;
}

interface ResolveFailure {
  error: 'invalid_provider' | 'invalid_account';
  providerId: ProviderId | null;
}

type ResolveResult = ScheduleTarget | ResolveFailure;

function isResolveFailure(value: ResolveResult): value is ResolveFailure {
  return 'error' in value;
}

function sanitizeCode(value: unknown, fallback: string): string {
  const raw =
    typeof value === 'string'
      ? value
      : value === undefined || value === null
        ? ''
        : String(value);
  const cleaned = raw.replace(/[^a-zA-Z0-9_.:-]+/g, '_').slice(0, 80);
  return cleaned || fallback;
}

function finiteNonNegative(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

function sanitizeQuota(raw: unknown): ProviderQuota | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const num = (v: unknown): number | undefined => {
    if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? v : undefined;
    if (typeof v === 'string' && v.trim()) {
      const parsed = Number(v);
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
    }
    return undefined;
  };
  const remaining = num(obj.remaining);
  const total = num(obj.total);
  if (remaining === undefined || total === undefined) return null;
  const out: ProviderQuota = { remaining, total };
  const used = num(obj.used);
  if (used !== undefined) out.used = used;
  if (typeof obj.planName === 'string') {
    const cleaned = obj.planName.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 80);
    if (cleaned) out.planName = cleaned;
  }
  const updatedAt = num(obj.updatedAt);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  return out;
}

function defaultRecord(providerId: ProviderId, accountKey: string): ProviderCheckinStateRecord {
  return {
    providerId,
    accountKey,
    lastBizDate: null,
    status: 'idle',
    lastAttemptAt: null,
    nextRetryAt: null,
    retryCountToday: 0,
    lastErrorCode: null,
    authMtimeMs: null,
    quota: null,
  };
}

function sanitizeRecord(
  providerId: ProviderId,
  accountKey: string,
  raw: unknown,
): ProviderCheckinStateRecord {
  const base = defaultRecord(providerId, accountKey);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const r = raw as Record<string, unknown>;
  const status =
    typeof r.status === 'string' && (VALID_STATUS as readonly string[]).includes(r.status)
      ? (r.status as ProviderCheckinRunStatus)
      : 'idle';
  const lastBizDate =
    typeof r.lastBizDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.lastBizDate) ? r.lastBizDate : null;
  const retryCountToday =
    typeof r.retryCountToday === 'number' && Number.isFinite(r.retryCountToday)
      ? Math.max(0, Math.min(100, Math.floor(r.retryCountToday)))
      : 0;
  const lastErrorCode =
    typeof r.lastErrorCode === 'string' && r.lastErrorCode.trim()
      ? sanitizeCode(r.lastErrorCode, 'error')
      : null;
  return {
    providerId,
    accountKey,
    lastBizDate,
    status,
    lastAttemptAt: finiteNonNegative(r.lastAttemptAt),
    nextRetryAt: finiteNonNegative(r.nextRetryAt),
    retryCountToday,
    lastErrorCode,
    authMtimeMs: finiteNonNegative(r.authMtimeMs),
    quota: sanitizeQuota(r.quota),
  };
}

/**
 * Accept a persisted accountKey only when it is canonical for this provider and
 * (with a store) still refers to a known account. Legacy records without a key
 * fall back to the provider's default key.
 */
function validStoredAccountKey(
  providerId: ProviderId,
  raw: unknown,
  store: ProviderAccountStore | undefined,
): string {
  if (typeof raw === 'string') {
    const parsed = parseProviderAccountKey(raw);
    if (parsed && parsed.providerId === providerId && parsed.accountKey === raw) {
      if (!store) return parsed.accountId === 'default' ? raw : accountKeyForProvider(providerId);
      if (store.getAccount(raw)) return raw;
    }
  }
  return accountKeyForProvider(providerId);
}

/**
 * Hub-main-process singleton for provider quota/check-in scheduling (Trae / Qoder).
 * - All automatic and manual runs share an in-flight promise per account (single-flight).
 * - Automatic scans run serially with a 2-5s random gap; no parallel requests.
 * - Persisted state contains sanitized metadata only (never tokens, uids, or raw responses).
 * - Internal state is keyed by accountKey; without a store only the default slot exists,
 *   preserving the legacy single-account behaviour.
 */
export class ProviderCheckinScheduler {
  private readonly records = new Map<string, ProviderCheckinStateRecord>();
  private readonly inFlight = new Map<string, Promise<ProviderCheckinResult>>();
  private readonly quotaInFlight = new Map<string, Promise<ProviderQuotaRefreshResult>>();
  private readonly providerIds: readonly ProviderId[];
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly stateFile: string;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(private readonly opts: ProviderCheckinSchedulerOptions) {
    this.now = opts.now ?? Date.now;
    this.random = opts.random ?? Math.random;
    this.stateFile = path.join(opts.hubDir, 'provider-checkin-state.json');
    this.providerIds = [...new Set(opts.providerIds ?? SCHEDULED_PROVIDER_IDS)];
    this.load();
    for (const providerId of this.providerIds) this.record(this.activeTarget(providerId));
  }

  start(): void {
    if (this.timer) (this.opts.clearTimeoutFn ?? clearTimeout)(this.timer);
    this.timer = null;
    this.stopped = false;
    this.schedule(STARTUP_DELAY_MS);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) (this.opts.clearTimeoutFn ?? clearTimeout)(this.timer);
    this.timer = null;
  }

  getRecords(): ProviderCheckinStateRecord[] {
    return this.providerIds.map((providerId) => {
      const rec = this.record(this.activeTarget(providerId));
      return { ...rec, quota: rec.quota ? { ...rec.quota } : null };
    });
  }

  isRunning(raw: unknown): boolean {
    const target = this.resolveTarget(raw);
    return !isResolveFailure(target) && this.inFlight.has(target.accountKey);
  }

  /** Manual trigger: bypasses backoff/auth-pause but shares the in-flight promise. */
  trigger(raw: unknown): Promise<ProviderCheckinResult> {
    const target = this.resolveTarget(raw);
    if (isResolveFailure(target)) {
      const providerId = target.providerId ?? this.providerIds[0] ?? 'trae-cn';
      return Promise.resolve({
        ok: false,
        outcome: 'fatal',
        providerId,
        region: providerRegionOf(providerId),
        code: target.error,
        message:
          target.error === 'invalid_account'
            ? 'Unknown or unavailable provider account.'
            : 'Unknown or unmanaged provider.',
      });
    }
    return this.run(target, true);
  }

  /** Best-effort quota refresh through the same provider driver; single-flight per account. */
  refreshQuota(raw: unknown): Promise<ProviderQuotaRefreshResult> {
    const target = this.resolveTarget(raw);
    if (isResolveFailure(target)) {
      return Promise.resolve({ ok: false, providerId: target.providerId, code: target.error });
    }
    const existing = this.quotaInFlight.get(target.accountKey);
    if (existing) return existing;
    const p = this.executeRefreshQuota(target).finally(() => this.quotaInFlight.delete(target.accountKey));
    this.quotaInFlight.set(target.accountKey, p);
    return p;
  }

  /** One scan over all providers' active accounts; only due accounts run, serially with a random gap. */
  async tick(): Promise<void> {
    const ids = this.providerIds;
    for (let i = 0; i < ids.length; i += 1) {
      const target = this.activeTarget(ids[i]!);
      if (this.stopped) return;
      let due = false;
      try {
        due = this.due(target);
      } catch {
        due = false;
      }
      if (!due) continue;
      try {
        await this.run(target, false);
      } catch {
        /* one account must not abort the scan */
      }
      if (i < ids.length - 1 && !this.stopped) {
        await this.sleep(2000 + Math.floor(this.random() * 3000));
      }
    }
  }

  private activeTarget(providerId: ProviderId): ScheduleTarget {
    const active = this.opts.accountStore?.getActiveAccount(providerId);
    const accountId = active?.accountId ?? 'default';
    return {
      providerId,
      accountKey: active?.accountKey ?? accountKeyForProvider(providerId),
      accountId,
    };
  }

  /** Resolve a provider id / alias / explicit `family:region:accountId` into a scheduled account. */
  private resolveTarget(raw: unknown): ResolveResult {
    const explicit =
      typeof raw === 'string' && raw.trim().split(':').length === 3
        ? parseProviderAccountKey(raw)
        : null;
    if (explicit) {
      if (!this.providerIds.includes(explicit.providerId)) {
        return { error: 'invalid_provider', providerId: null };
      }
      if (!this.opts.accountStore) {
        if (explicit.accountId !== 'default') {
          return { error: 'invalid_account', providerId: explicit.providerId };
        }
        return {
          providerId: explicit.providerId,
          accountKey: explicit.accountKey,
          accountId: 'default',
        };
      }
      if (!this.opts.accountStore.getAccount(explicit.accountKey)) {
        return { error: 'invalid_account', providerId: explicit.providerId };
      }
      return {
        providerId: explicit.providerId,
        accountKey: explicit.accountKey,
        accountId: explicit.accountId,
      };
    }
    const providerId = parseProviderId(raw);
    if (!providerId || !this.providerIds.includes(providerId)) {
      return { error: 'invalid_provider', providerId: null };
    }
    return this.activeTarget(providerId);
  }

  /** Resolve the authoritative profile directory for any account (including isolated `default`). */
  profileIdForAccount(providerId: ProviderId, accountId = 'default'): string | undefined {
    return resolveAuthoritativeProfileDir(this.opts.hubDir, providerId, accountId);
  }

  private profileIdFor(target: ScheduleTarget): string | undefined {
    return resolveAuthoritativeProfileDir(this.opts.hubDir, target.providerId, target.accountId);
  }

  private due(target: ScheduleTarget): boolean {
    const driver = this.opts.registry.getDriver(target.providerId);
    const adapter = this.opts.registry.getCredentialAdapter(target.providerId);
    if (!driver || !adapter || !driver.capabilities.supportsCheckin) return false;
    const now = this.now();
    const today = driver.getBizDate(now);
    const rec = this.record(target);
    const authMtime = this.authMtime(adapter, this.profileIdFor(target));
    // Check day rollover BEFORE auth_required so check-in never deadlocks across midnight.
    if (rec.lastBizDate !== today) return authMtime !== null;
    if (rec.status === 'auth_required') return authMtime !== null && authMtime !== rec.authMtimeMs;
    if (
      rec.status === 'signed' ||
      rec.status === 'already_signed' ||
      rec.status === 'unsupported' ||
      rec.status === 'fatal'
    ) {
      return false;
    }
    if (rec.status === 'retry_waiting') {
      return (
        rec.retryCountToday < MAX_RETRIES_PER_DAY &&
        rec.nextRetryAt !== null &&
        rec.nextRetryAt <= now
      );
    }
    return authMtime !== null;
  }

  private run(target: ScheduleTarget, manual: boolean): Promise<ProviderCheckinResult> {
    const existing = this.inFlight.get(target.accountKey);
    if (existing) return existing;
    const p = this.execute(target, manual).finally(() => this.inFlight.delete(target.accountKey));
    this.inFlight.set(target.accountKey, p);
    return p;
  }

  private async execute(target: ScheduleTarget, manual: boolean): Promise<ProviderCheckinResult> {
    const { providerId } = target;
    const driver = this.opts.registry.getDriver(providerId);
    const adapter = this.opts.registry.getCredentialAdapter(providerId);
    if (!driver || !adapter || !driver.capabilities.supportsCheckin) {
      return {
        ok: false,
        outcome: 'fatal',
        providerId,
        region: providerRegionOf(providerId),
        code: 'unsupported_provider',
        message: 'Provider check-in is not available.',
      };
    }
    const now = this.now();
    const today = driver.getBizDate(now);
    let rec = this.record(target);
    if (rec.lastBizDate !== today) {
      rec = this.set(target, {
        lastBizDate: today,
        status: 'idle',
        retryCountToday: 0,
        nextRetryAt: null,
        lastErrorCode: null,
        authMtimeMs: null,
      });
    }
    const fetchFn = this.opts.fetchFn ?? defaultProviderFetch;
    const profileId = this.profileIdFor(target);
    let cred: EphemeralCredential | null = null;
    try {
      cred = await adapter.getAccessCredential(profileId);
    } catch {
      cred = null;
    }
    let result: ProviderCheckinResult;
    if (!cred) {
      result = {
        ok: false,
        outcome: 'auth_required',
        providerId,
        region: driver.region,
        code: 'no_credential',
        message: 'No usable local credential found.',
      };
    } else {
      try {
        result = await driver.checkin(cred, fetchFn, now);
      } catch {
        result = {
          ok: false,
          outcome: 'retryable',
          providerId,
          region: driver.region,
          code: 'driver_error',
          message: 'Check-in request failed.',
        };
      }
      if (result.outcome !== 'auth_required' && driver.capabilities.supportsQuota) {
        try {
          const quota = await driver.fetchQuota(cred, fetchFn, now);
          result = { ...result, quota };
        } catch {
          /* quota is best-effort */
        }
      }
    }
    this.apply(target, result, adapter, manual, profileId);
    const updated = this.record(target);
    try {
      this.opts.onSettled?.(providerId, result, {
        ...updated,
        quota: updated.quota ? { ...updated.quota } : null,
      });
    } catch {
      /* UI sync is best-effort */
    }
    return result;
  }

  private apply(
    target: ScheduleTarget,
    result: ProviderCheckinResult,
    adapter: CredentialAdapter,
    manual: boolean,
    profileId?: string,
  ): void {
    const now = this.now();
    const rec = this.record(target);
    const sanitizedQuota = result.quota ? sanitizeQuota(result.quota) : null;
    const base: Partial<ProviderCheckinStateRecord> = {
      lastAttemptAt: now,
      lastErrorCode: result.ok ? null : sanitizeCode(result.code ?? result.outcome, 'error'),
      quota: sanitizedQuota ?? rec.quota,
    };
    const map: Record<ProviderCheckinOutcome, () => Partial<ProviderCheckinStateRecord>> = {
      checked_in_now: () => ({ status: 'signed', nextRetryAt: null }),
      already_checked_in: () => ({ status: 'already_signed', nextRetryAt: null }),
      unsupported: () => ({ status: 'unsupported', nextRetryAt: null }),
      fatal: () => ({ status: 'fatal', nextRetryAt: null }),
      auth_required: () => ({
        status: 'auth_required',
        nextRetryAt: null,
        authMtimeMs: this.authMtime(adapter, profileId),
      }),
      retryable: () => {
        const count = rec.retryCountToday + 1;
        if (count >= MAX_RETRIES_PER_DAY && !manual) {
          return { status: 'retry_waiting', retryCountToday: count, nextRetryAt: null };
        }
        const step = BACKOFF_MS[Math.min(count - 1, BACKOFF_MS.length - 1)];
        const jitter = 1 + (this.random() * 0.4 - 0.2);
        return {
          status: 'retry_waiting',
          retryCountToday: count,
          nextRetryAt: now + Math.round(step * jitter),
        };
      },
    };
    this.set(target, { ...base, ...map[result.outcome]() });
  }

  private async executeRefreshQuota(target: ScheduleTarget): Promise<ProviderQuotaRefreshResult> {
    const { providerId } = target;
    const driver = this.opts.registry.getDriver(providerId);
    const adapter = this.opts.registry.getCredentialAdapter(providerId);
    if (!driver || !adapter) return { ok: false, providerId, code: 'unsupported_provider' };
    if (!driver.capabilities.supportsQuota) return { ok: false, providerId, code: 'quota_unsupported' };
    let cred: EphemeralCredential | null = null;
    try {
      cred = await adapter.getAccessCredential(this.profileIdFor(target));
    } catch {
      cred = null;
    }
    if (!cred) return { ok: false, providerId, code: 'no_credential' };
    try {
      const quota = await driver.fetchQuota(cred, this.opts.fetchFn ?? defaultProviderFetch, this.now());
      this.set(target, { quota });
      return { ok: true, providerId, quota: { ...quota } };
    } catch (err) {
      const errCode = (err as { code?: unknown } | null)?.code;
      const code =
        typeof errCode === 'string' && errCode.trim() ? sanitizeCode(errCode, 'quota_failed') : 'quota_failed';
      return { ok: false, providerId, code };
    }
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    const st = this.opts.setTimeoutFn ?? setTimeout;
    this.timer = st(async () => {
      try {
        await this.tick();
      } catch {
        /* scheduler must never crash the hub */
      }
      this.schedule(TICK_MS + Math.floor(this.random() * 60_000));
    }, delayMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  private sleep(ms: number): Promise<void> {
    if (this.opts.sleepFn) return this.opts.sleepFn(ms);
    return new Promise((resolve) => {
      const t = (this.opts.setTimeoutFn ?? setTimeout)(resolve, ms);
      (t as { unref?: () => void }).unref?.();
    });
  }

  private authMtime(adapter: CredentialAdapter, profileId?: string): number | null {
    try {
      const m = adapter.getCredentialMtimeMs(profileId);
      return typeof m === 'number' && Number.isFinite(m) ? m : null;
    } catch {
      return null;
    }
  }

  private record(target: ScheduleTarget): ProviderCheckinStateRecord {
    let rec = this.records.get(target.accountKey);
    if (!rec) {
      rec = defaultRecord(target.providerId, target.accountKey);
      this.records.set(target.accountKey, rec);
    }
    return rec;
  }

  private set(target: ScheduleTarget, patch: Partial<ProviderCheckinStateRecord>): ProviderCheckinStateRecord {
    const next: ProviderCheckinStateRecord = {
      ...this.record(target),
      ...patch,
      providerId: target.providerId,
      accountKey: target.accountKey,
    };
    this.records.set(target.accountKey, next);
    this.persist();
    return next;
  }

  private load(): void {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.stateFile, 'utf8')) as unknown;
      const arr = Array.isArray(parsed) ? parsed : [];
      const allowed = new Set<string>(this.providerIds);
      for (const item of arr) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const rawId = (item as { providerId?: unknown }).providerId;
        if (typeof rawId !== 'string' || !allowed.has(rawId)) continue;
        const providerId = rawId as ProviderId;
        const accountKey = validStoredAccountKey(
          providerId,
          (item as { accountKey?: unknown }).accountKey,
          this.opts.accountStore,
        );
        this.records.set(accountKey, sanitizeRecord(providerId, accountKey, item));
      }
    } catch {
      /* first run */
    }
  }

  private persist(): void {
    try {
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
      const tmp = `${this.stateFile}.tmp`;
      const data = [...this.records.values()];
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.stateFile);
    } catch {
      /* state is best-effort; never stores tokens */
    }
  }
}
