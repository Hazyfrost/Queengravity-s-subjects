/**
 * REQ-036 — AI Provider Group Manager & Free-Quota Concurrent Dispatch Engine.
 * REQ-054 Ticket 01 — eligibility evaluation, autoBalance scoring, CLI single-account clamp,
 * and event-driven (AbortSignal-aware) batch dispatch.
 *
 * Reuses existing Hub state/cooldowns/Solo guardrails with zero idle polling
 * (REQ-007 compliant: probes only on demand or before dispatch; no fixed-interval waits).
 * Never stores or exposes plaintext API keys.
 */
import {
  isProviderDisabled,
  resolveEffectiveStateForSession,
  type HubState,
  type ProviderEligibility,
  type ProviderEligibilityReason,
} from './types';

export type ProviderGroupTaskScope = 'simple_only' | 'readonly_and_simple' | 'all_non_critical';

export interface ProviderGroupConfig {
  id: string;
  name: string;
  providerIds: string[];
  enabled: boolean;
  taskScope: ProviderGroupTaskScope;
  /** Default 1 (anti-ban safe), clamped to 1..3. */
  maxConcurrencyPerProvider: number;
  /** Default 4, clamped to 1..16. */
  maxGroupConcurrency: number;
  autoBalance: boolean;
  reconnectBackoffSec: number[];
  updatedAt: number;
}

export interface ProviderMemberHealth {
  providerId: string;
  status: 'idle' | 'ok' | 'cooldown' | 'paused' | 'disabled';
  inFlight: number;
  consecutiveFailures: number;
  cooldownUntil?: number;
  lastError?: string;
  lastCheckedAt?: number;
}

export interface ProviderGroupStatus {
  id: string;
  name: string;
  enabled: boolean;
  taskScope: ProviderGroupTaskScope;
  totalMembers: number;
  healthyCount: number;
  cooldownCount: number;
  pausedCount: number;
  members: ProviderMemberHealth[];
}

export interface GroupBatchTask<TInput = string> {
  id: string;
  input: TInput;
  taskKind?: 'readonly' | 'simple' | 'complex';
}

export interface GroupBatchResult<TOutput = string> {
  id: string;
  ok: boolean;
  providerId?: string;
  output?: TOutput;
  error?: string;
}

/**
 * REQ-054 — sanitized, caller-supplied facts used for eligibility. Never carries secrets:
 * `hasApiKey` is a boolean, quota values are plain numbers.
 */
export interface ProviderEligibilityFacts {
  /** API-type providers: whether a key is configured (boolean only). */
  hasApiKey?: boolean;
  /** CLI-type providers: login/credential state. */
  authState?: 'ok' | 'auth_required' | 'no_credential';
  /** Balance in the provider's currency; negative => exhausted. */
  balance?: number | null;
  /** Remaining quota units; <= 0 => exhausted. */
  remaining?: number | null;
  /** Daily/period limit used to derive remainingRatio when remainingRatio is not given. */
  limit?: number | null;
  /** Optional precomputed remaining ratio in [0,1]. */
  remainingRatio?: number;
  /** True when credits expire soon and should be consumed first. */
  expiringCredit?: boolean;
  /** Available login slots for a CLI source (single-account sources => 1). */
  accountSlots?: number;
}

export interface EligibilityContext {
  hubState: HubState;
  sessionId?: string;
  now?: number;
  facts?: ProviderEligibilityFacts;
  health?: Pick<ProviderMemberHealth, 'status' | 'cooldownUntil'>;
  /** Group-level per-provider cap (before CLI clamp). Default 1. */
  groupMaxConcurrencyPerProvider?: number;
}

export interface EligibleSyncResult {
  added: string[];
  skipped: Array<{ id: string; reason: string }>;
}

const DEFAULT_BACKOFF_SEC = [30, 120, 600];
const MAX_CONSECUTIVE_FAILURES = 3;
const CLI_SINGLE_ACCOUNT_PREFIXES = ['workbuddy-', 'trae-', 'qoder-'] as const;
const LOCAL_PROVIDER_IDS: ReadonlySet<string> = new Set(['localai']);
const ABORTED = Symbol('aborted');

function parseCooldownUntilMs(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

/** REQ-054 — DeepSeek is never part of the free sub-agent pool (rule + negative balance). */
export function isDeepseekProviderId(providerId: string): boolean {
  const head = (providerId || '').trim().toLowerCase().split(':')[0];
  return head === 'deepseek' || head === 'ds';
}

/** REQ-054 — CLI single-account sources (WorkBuddy / Trae / Qoder). */
export function isCliSingleAccountProvider(providerId: string): boolean {
  const id = (providerId || '').trim().toLowerCase();
  return CLI_SINGLE_ACCOUNT_PREFIXES.some((prefix) => id.startsWith(prefix));
}

/**
 * REQ-054 — effective single-source concurrency cap.
 * CLI single-account sources: min(groupMax, availableAccountSlots), floor 1.
 */
export function effectiveMaxConcurrencyFor(
  providerId: string,
  groupMaxConcurrencyPerProvider: number,
  facts?: ProviderEligibilityFacts,
): number {
  const groupMax = Math.max(1, Math.floor(Number(groupMaxConcurrencyPerProvider) || 1));
  if (!isCliSingleAccountProvider(providerId)) return groupMax;
  const slots = Math.max(1, Math.floor(Number(facts?.accountSlots ?? 1) || 1));
  return Math.max(1, Math.min(groupMax, slots));
}

/** Remaining ratio in [0,1] from explicit ratio or remaining/limit; undefined when unknown. */
export function computeRemainingRatio(facts?: ProviderEligibilityFacts): number | undefined {
  if (!facts) return undefined;
  if (typeof facts.remainingRatio === 'number' && Number.isFinite(facts.remainingRatio)) {
    return clamp01(facts.remainingRatio);
  }
  if (
    typeof facts.remaining === 'number' &&
    Number.isFinite(facts.remaining) &&
    typeof facts.limit === 'number' &&
    Number.isFinite(facts.limit) &&
    facts.limit > 0
  ) {
    return clamp01(facts.remaining / facts.limit);
  }
  return undefined;
}

/**
 * REQ-054 — deterministic autoBalance score (higher = preferred).
 * score = expiringCreditBonus + remainingQuotaScore - inFlight*25 - consecutiveFailures*10
 */
export function computeAutoBalanceScore(input: {
  remainingRatio?: number;
  expiringCredit?: boolean;
  inFlight: number;
  consecutiveFailures: number;
}): number {
  const expiringBonus = input.expiringCredit ? 30 : 0;
  const ratio = input.remainingRatio !== undefined ? clamp01(input.remainingRatio) : 0.5;
  return expiringBonus + ratio * 100 - input.inFlight * 25 - input.consecutiveFailures * 10;
}

/**
 * REQ-054 — pure eligibility classifier for one provider.
 * Check order: DISABLED → DEEPSEEK_FORBIDDEN → AUTH_REQUIRED → UNCONFIGURED →
 * QUOTA_EXHAUSTED → COOLDOWN_ACTIVE → PAUSED → READY.
 */
export function evaluateGroupProviderEligibility(
  providerId: string,
  ctx: EligibilityContext,
): ProviderEligibility {
  const now = ctx.now ?? Date.now();
  const effective = resolveEffectiveStateForSession(ctx.hubState, ctx.sessionId, now);
  const facts = ctx.facts ?? {};
  const isCli = isCliSingleAccountProvider(providerId);
  const isLocal = LOCAL_PROVIDER_IDS.has(providerId);
  const tierTag: ProviderEligibility['tierTag'] = isLocal ? 'local' : isCli ? 'free_cli_credits' : 'free_api';
  const remainingRatio = computeRemainingRatio(facts);
  const base = {
    providerId,
    tierTag,
    remainingRatio,
    expiringCredit: facts.expiringCredit === true ? true : undefined,
    effectiveMaxConcurrency: effectiveMaxConcurrencyFor(
      providerId,
      ctx.groupMaxConcurrencyPerProvider ?? 1,
      facts,
    ),
  };
  const deny = (reason: ProviderEligibilityReason): ProviderEligibility => ({
    ...base,
    eligible: false,
    reason,
  });

  if (isProviderDisabled(effective, providerId)) return deny('DISABLED');
  if (isDeepseekProviderId(providerId)) return deny('DEEPSEEK_FORBIDDEN');
  if (isCli && facts.authState !== 'ok') return deny('AUTH_REQUIRED');
  if (!isCli && !isLocal && facts.hasApiKey !== true) return deny('UNCONFIGURED');
  if (
    (typeof facts.balance === 'number' && Number.isFinite(facts.balance) && facts.balance < 0) ||
    (typeof facts.remaining === 'number' && Number.isFinite(facts.remaining) && facts.remaining <= 0)
  ) {
    return deny('QUOTA_EXHAUSTED');
  }
  const stateCooldownUntil = parseCooldownUntilMs(effective.cooldowns?.[providerId]?.until);
  const healthCooldownUntil =
    ctx.health?.status === 'cooldown' ? (ctx.health.cooldownUntil ?? 0) : 0;
  if (stateCooldownUntil > now || healthCooldownUntil > now) return deny('COOLDOWN_ACTIVE');
  if (ctx.health?.status === 'paused') return deny('PAUSED');

  return { ...base, eligible: true, reason: 'READY' };
}

export function normalizeProviderGroupConfig(raw: Partial<ProviderGroupConfig> & { id: string }): ProviderGroupConfig {
  const id = raw.id.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 64) || 'free-pool';
  const name = (raw.name || id).trim().slice(0, 80);
  const providerIds = Array.from(
    new Set(
      (Array.isArray(raw.providerIds) ? raw.providerIds : [])
        .map((p) => (typeof p === 'string' ? p.trim() : ''))
        .filter(Boolean),
    ),
  );
  const taskScope: ProviderGroupTaskScope =
    raw.taskScope === 'simple_only' || raw.taskScope === 'all_non_critical'
      ? raw.taskScope
      : 'readonly_and_simple';
  const maxPer = Math.max(1, Math.min(16, Math.floor(Number(raw.maxConcurrencyPerProvider) || 4)));
  const maxGroup = Math.max(1, Math.min(64, Math.floor(Number(raw.maxGroupConcurrency) || 8)));
  const backoff =
    Array.isArray(raw.reconnectBackoffSec) && raw.reconnectBackoffSec.length > 0
      ? raw.reconnectBackoffSec
          .map((n) => Math.max(5, Math.min(3600, Math.floor(Number(n) || 30))))
          .slice(0, 5)
      : [...DEFAULT_BACKOFF_SEC];

  return {
    id,
    name,
    providerIds,
    enabled: raw.enabled !== false,
    taskScope,
    maxConcurrencyPerProvider: maxPer,
    maxGroupConcurrency: maxGroup,
    autoBalance: raw.autoBalance !== false,
    reconnectBackoffSec: backoff,
    updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : Date.now(),
  };
}

export function isTaskAllowedForGroupScope(
  scope: ProviderGroupTaskScope,
  taskKind: 'readonly' | 'simple' | 'complex' = 'readonly',
): boolean {
  if (taskKind === 'readonly') return true;
  if (taskKind === 'simple') return scope !== 'simple_only';
  return scope === 'all_non_critical';
}

/** Resolves with ABORTED as soon as the signal fires; never rejects on abort. */
function untilAborted<T>(p: Promise<T>, signal?: AbortSignal): Promise<T | typeof ABORTED> {
  if (!signal) return p;
  if (signal.aborted) return Promise.resolve(ABORTED);
  return new Promise<T | typeof ABORTED>((resolve, reject) => {
    const onAbort = () => resolve(ABORTED);
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

export class ProviderGroupManager {
  private readonly groups = new Map<string, ProviderGroupConfig>();
  private readonly health = new Map<string, ProviderMemberHealth>();
  private readonly now: () => number;
  private roundRobinCursor = 0;
  /** Event-driven slot waiters: woken on every slot release or abort (no polling). */
  private readonly slotWaiters = new Set<() => void>();

  constructor(initialGroups: Record<string, ProviderGroupConfig> = {}, now: () => number = Date.now) {
    this.now = now;
    for (const [key, cfg] of Object.entries(initialGroups)) {
      if (!cfg) continue;
      const norm = normalizeProviderGroupConfig({ ...cfg, id: cfg.id || key });
      this.groups.set(norm.id, norm);
    }
  }

  upsertGroup(input: Partial<ProviderGroupConfig> & { id: string }): ProviderGroupConfig {
    const existing = this.groups.get(input.id);
    const merged = normalizeProviderGroupConfig({
      ...(existing ?? {}),
      ...input,
      updatedAt: this.now(),
    });
    this.groups.set(merged.id, merged);
    return merged;
  }

  deleteGroup(groupId: string): boolean {
    return this.groups.delete(groupId);
  }

  getGroup(groupId: string): ProviderGroupConfig | undefined {
    return this.groups.get(groupId);
  }

  listGroups(): ProviderGroupConfig[] {
    return Array.from(this.groups.values());
  }

  toRecord(): Record<string, ProviderGroupConfig> {
    const out: Record<string, ProviderGroupConfig> = {};
    for (const [k, v] of this.groups.entries()) out[k] = v;
    return out;
  }

  private getOrInitHealth(providerId: string): ProviderMemberHealth {
    let entry = this.health.get(providerId);
    if (!entry) {
      entry = { providerId, status: 'idle', inFlight: 0, consecutiveFailures: 0 };
      this.health.set(providerId, entry);
    }
    if (entry.status === 'cooldown' && entry.cooldownUntil && entry.cooldownUntil <= this.now()) {
      entry.status = 'idle';
      entry.cooldownUntil = undefined;
    }
    return entry;
  }

  recordSuccess(providerId: string): void {
    const entry = this.getOrInitHealth(providerId);
    entry.status = 'ok';
    entry.consecutiveFailures = 0;
    entry.cooldownUntil = undefined;
    entry.lastError = undefined;
    entry.lastCheckedAt = this.now();
  }

  recordFailure(providerId: string, group: ProviderGroupConfig, reason: string, retryAfterSec?: number): void {
    const entry = this.getOrInitHealth(providerId);
    entry.consecutiveFailures += 1;
    entry.lastError = reason.slice(0, 200);
    entry.lastCheckedAt = this.now();
    if (entry.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      entry.status = 'paused';
      entry.cooldownUntil = undefined;
      return;
    }
    const backoffIdx = Math.min(group.reconnectBackoffSec.length - 1, entry.consecutiveFailures - 1);
    const sec =
      typeof retryAfterSec === 'number' && Number.isFinite(retryAfterSec) && retryAfterSec > 0
        ? retryAfterSec
        : group.reconnectBackoffSec[backoffIdx] ?? 30;
    entry.status = 'cooldown';
    entry.cooldownUntil = this.now() + sec * 1000;
  }

  /** On-demand connectivity probe for all members of a group (zero idle polling). */
  async probeGroup(
    groupId: string,
    probeFn: (providerId: string) => Promise<{ ok: boolean; error?: string; retryAfterSec?: number }>,
    hubState?: HubState,
    sessionId?: string,
  ): Promise<ProviderGroupStatus | null> {
    const group = this.groups.get(groupId);
    if (!group) return null;
    const effective = hubState ? resolveEffectiveStateForSession(hubState, sessionId, this.now()) : null;

    await Promise.all(
      group.providerIds.map(async (pid) => {
        if (effective && isProviderDisabled(effective, pid)) {
          const h = this.getOrInitHealth(pid);
          h.status = 'disabled';
          return;
        }
        try {
          const res = await probeFn(pid);
          if (res.ok) {
            this.recordSuccess(pid);
          } else {
            this.recordFailure(pid, group, res.error || 'Probe failed', res.retryAfterSec);
          }
        } catch (err) {
          this.recordFailure(pid, group, err instanceof Error ? err.message : 'Probe error');
        }
      }),
    );

    return this.getGroupStatus(groupId, hubState, sessionId);
  }

  getGroupStatus(groupId: string, hubState?: HubState, sessionId?: string): ProviderGroupStatus | null {
    const group = this.groups.get(groupId);
    if (!group) return null;
    const effective = hubState ? resolveEffectiveStateForSession(hubState, sessionId, this.now()) : null;
    const members: ProviderMemberHealth[] = group.providerIds.map((pid) => {
      const h = { ...this.getOrInitHealth(pid) };
      const stateCooldownUntil = parseCooldownUntilMs(effective?.cooldowns?.[pid]?.until);
      if (effective && isProviderDisabled(effective, pid)) {
        h.status = 'disabled';
      } else if (stateCooldownUntil > this.now()) {
        h.status = 'cooldown';
        h.cooldownUntil = stateCooldownUntil;
      }
      return h;
    });
    return {
      id: group.id,
      name: group.name,
      enabled: group.enabled,
      taskScope: group.taskScope,
      totalMembers: members.length,
      healthyCount: members.filter((m) => m.status === 'ok' || m.status === 'idle').length,
      cooldownCount: members.filter((m) => m.status === 'cooldown').length,
      pausedCount: members.filter((m) => m.status === 'paused').length,
      members,
    };
  }

  /**
   * REQ-054 — on-demand sync: adds eligible (READY) providers that are not yet members.
   * Existing members are kept (never removed); ineligible candidates are reported with reasons.
   */
  syncEligibleToGroup(
    groupId: string,
    candidates: Array<{ providerId: string; facts?: ProviderEligibilityFacts }>,
    hubState: HubState,
    sessionId?: string,
  ): EligibleSyncResult {
    const group = this.groups.get(groupId);
    const result: EligibleSyncResult = { added: [], skipped: [] };
    if (!group) return result;
    const members = new Set(group.providerIds);
    const next = [...group.providerIds];
    for (const cand of candidates) {
      const pid = (cand.providerId || '').trim();
      if (!pid) continue;
      if (members.has(pid)) {
        result.skipped.push({ id: pid, reason: 'ALREADY_MEMBER' });
        continue;
      }
      const ev = evaluateGroupProviderEligibility(pid, {
        hubState,
        sessionId,
        now: this.now(),
        facts: cand.facts,
        groupMaxConcurrencyPerProvider: group.maxConcurrencyPerProvider,
      });
      if (!ev.eligible) {
        result.skipped.push({ id: pid, reason: ev.reason });
        continue;
      }
      members.add(pid);
      next.push(pid);
      result.added.push(pid);
    }
    if (result.added.length > 0) this.upsertGroup({ id: groupId, providerIds: next });
    return result;
  }

  private balanceScoreFor(pid: string, facts: ProviderEligibilityFacts | undefined): number {
    const h = this.getOrInitHealth(pid);
    return computeAutoBalanceScore({
      remainingRatio: computeRemainingRatio(facts),
      expiringCredit: facts?.expiringCredit === true,
      inFlight: h.inFlight,
      consecutiveFailures: h.consecutiveFailures,
    });
  }

  /**
   * Selects the next eligible provider in `groupId` obeying Solo, cooldowns, eligibility facts
   * (when supplied per provider), and effective concurrency caps.
   * autoBalance=true: highest deterministic score wins; ties keep round-robin rotation order,
   * so with no facts the default first candidate is unchanged (req036 behavior).
   */
  selectCandidate(
    groupId: string,
    options: {
      hubState: HubState;
      sessionId?: string;
      taskKind?: 'readonly' | 'simple' | 'complex';
      excludeProviderIds?: Set<string>;
      facts?: Record<string, ProviderEligibilityFacts>;
    },
  ): string | null {
    const group = this.groups.get(groupId);
    if (!group || !group.enabled || group.providerIds.length === 0) return null;
    const effective = resolveEffectiveStateForSession(options.hubState, options.sessionId, this.now());
    if (effective.architecture?.mode === 'solo') return null;
    if (!isTaskAllowedForGroupScope(group.taskScope, options.taskKind ?? 'readonly')) return null;

    const totalInFlight = group.providerIds.reduce(
      (sum, pid) => sum + this.getOrInitHealth(pid).inFlight,
      0,
    );
    if (totalInFlight >= group.maxGroupConcurrency) return null;

    const now = this.now();
    const eligible: string[] = [];
    for (const pid of group.providerIds) {
      if (options.excludeProviderIds?.has(pid)) continue;
      if (isProviderDisabled(effective, pid)) continue;
      if (isDeepseekProviderId(pid)) continue;
      if (parseCooldownUntilMs(effective.cooldowns?.[pid]?.until) > now) continue;
      const h = this.getOrInitHealth(pid);
      if (h.status === 'paused' || h.status === 'cooldown') continue;
      const facts = options.facts?.[pid];
      if (facts) {
        const ev = evaluateGroupProviderEligibility(pid, {
          hubState: options.hubState,
          sessionId: options.sessionId,
          now,
          facts,
          health: h,
          groupMaxConcurrencyPerProvider: group.maxConcurrencyPerProvider,
        });
        if (!ev.eligible) continue;
      }
      const cap = effectiveMaxConcurrencyFor(pid, group.maxConcurrencyPerProvider, facts);
      if (h.inFlight >= cap) continue;
      eligible.push(pid);
    }
    if (eligible.length === 0) return null;

    const start = this.roundRobinCursor % eligible.length;
    const rotated = [...eligible.slice(start), ...eligible.slice(0, start)];
    let chosen = rotated[0];
    if (group.autoBalance) {
      let best = -Infinity;
      for (const pid of rotated) {
        const score = this.balanceScoreFor(pid, options.facts?.[pid]);
        if (score > best) {
          best = score;
          chosen = pid;
        }
      }
    }
    this.roundRobinCursor = (this.roundRobinCursor + 1) % 1_000_000;
    return chosen;
  }

  /** Wakes waiting dispatch workers (called on every slot release). */
  private notifySlotReleased(): void {
    for (const wake of Array.from(this.slotWaiters)) wake();
  }

  /** Resolves on next slot release or on abort; no timers. */
  private waitForSlotRelease(signal?: AbortSignal): Promise<void> {
    return new Promise<void>((resolve) => {
      const wake = () => {
        this.slotWaiters.delete(wake);
        signal?.removeEventListener('abort', wake);
        resolve();
      };
      this.slotWaiters.add(wake);
      signal?.addEventListener('abort', wake, { once: true });
    });
  }

  /**
   * Concurrently dispatches a batch of simple/read-only tasks across healthy group members,
   * strictly enforcing `maxConcurrencyPerProvider` and `maxGroupConcurrency`, with failover.
   * Waiting for a slot is event-driven (woken by releases); AbortSignal cancels pending
   * tasks and races in-flight executors so cancellation takes effect immediately.
   */
  async dispatchBatch<TInput, TOutput>(
    groupId: string,
    tasks: GroupBatchTask<TInput>[],
    executor: (
      providerId: string,
      task: GroupBatchTask<TInput>,
      signal?: AbortSignal,
    ) => Promise<{ ok: boolean; output?: TOutput; error?: string; retryAfterSec?: number }>,
    options: {
      hubState: HubState;
      sessionId?: string;
      facts?: Record<string, ProviderEligibilityFacts>;
      signal?: AbortSignal;
    },
  ): Promise<GroupBatchResult<TOutput>[]> {
    const group = this.groups.get(groupId);
    if (!group || !group.enabled) {
      return tasks.map((t) => ({ id: t.id, ok: false, error: 'Group not found or disabled' }));
    }
    const effective = resolveEffectiveStateForSession(options.hubState, options.sessionId, this.now());
    if (effective.architecture?.mode === 'solo') {
      return tasks.map((t) => ({ id: t.id, ok: false, error: 'SOLO_MODE_ACTIVE' }));
    }
    const signal = options.signal;
    const cancelled = (id: string): GroupBatchResult<TOutput> => ({ id, ok: false, error: 'CANCELLED' });
    if (signal?.aborted) return tasks.map((t) => cancelled(t.id));

    const results: GroupBatchResult<TOutput>[] = new Array(tasks.length);
    let nextIndex = 0;

    const hasBusyHealthyProviderNotTried = (tried: Set<string>): boolean =>
      group.providerIds.some((pid) => {
        if (tried.has(pid)) return false;
        const h = this.getOrInitHealth(pid);
        return h.inFlight > 0 && h.status !== 'paused' && h.status !== 'cooldown';
      });

    const runOne = async (idx: number): Promise<void> => {
      const task = tasks[idx];
      const tried = new Set<string>();
      for (let attempt = 0; attempt < group.providerIds.length; ) {
        if (signal?.aborted) {
          results[idx] = cancelled(task.id);
          return;
        }
        const pid = this.selectCandidate(groupId, {
          hubState: options.hubState,
          sessionId: options.sessionId,
          taskKind: task.taskKind ?? 'readonly',
          excludeProviderIds: tried,
          facts: options.facts,
        });
        if (!pid) {
          if (hasBusyHealthyProviderNotTried(tried)) {
            await this.waitForSlotRelease(signal);
            continue;
          }
          results[idx] = { id: task.id, ok: false, error: 'No eligible healthy provider in group' };
          return;
        }
        attempt += 1;
        tried.add(pid);
        const h = this.getOrInitHealth(pid);
        h.inFlight += 1;
        try {
          const settled = await untilAborted(executor(pid, task, signal), signal);
          if (settled === ABORTED || signal?.aborted) {
            results[idx] = cancelled(task.id);
            return;
          }
          if (settled.ok) {
            this.recordSuccess(pid);
            results[idx] = { id: task.id, ok: true, providerId: pid, output: settled.output };
            return;
          }
          this.recordFailure(pid, group, settled.error || 'Task failed', settled.retryAfterSec);
        } catch (err) {
          if (signal?.aborted) {
            results[idx] = cancelled(task.id);
            return;
          }
          this.recordFailure(pid, group, err instanceof Error ? err.message : 'Execution error');
        } finally {
          h.inFlight = Math.max(0, h.inFlight - 1);
          this.notifySlotReleased();
        }
      }
      results[idx] = { id: task.id, ok: false, error: 'All attempted group providers failed' };
    };

    const workers = Array.from(
      { length: Math.min(group.maxGroupConcurrency, Math.max(1, tasks.length)) },
      async () => {
        while (nextIndex < tasks.length) {
          if (signal?.aborted) return;
          const current = nextIndex;
          nextIndex += 1;
          await runOne(current);
        }
      },
    );
    await Promise.all(workers);
    for (let i = 0; i < tasks.length; i += 1) {
      if (!results[i]) results[i] = cancelled(tasks[i].id);
    }
    return results;
  }
}

/** REQ-046 — probe an ad-hoc checked provider set without persisting a new group. */
export async function probeAdHocGroup(
  providerIds: string[],
  probeFn: (providerId: string) => Promise<{ ok: boolean; error?: string; retryAfterSec?: number }>,
  hubState?: HubState,
  sessionId?: string,
): Promise<ProviderGroupStatus | null> {
  const ids = Array.from(
    new Set((Array.isArray(providerIds) ? providerIds : []).map((p) => (typeof p === 'string' ? p.trim() : '')).filter(Boolean)),
  );
  if (ids.length === 0) return null;
  const mgr = new ProviderGroupManager();
  mgr.upsertGroup({ id: '__adhoc__', name: 'Ad-hoc', providerIds: ids, enabled: true, taskScope: 'all_non_critical' });
  return mgr.probeGroup('__adhoc__', probeFn, hubState, sessionId);
}
