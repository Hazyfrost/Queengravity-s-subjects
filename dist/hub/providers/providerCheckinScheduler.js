"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.ProviderCheckinScheduler = void 0;
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
const accounts_1 = require("./accounts");
const types_1 = require("./types");
const VALID_STATUS = [
    'idle',
    'signed',
    'already_signed',
    'retry_waiting',
    'auth_required',
    'unsupported',
    'fatal',
];
const BACKOFF_MS = [5 * 60000, 15 * 60000, 45 * 60000, 2 * 3600000];
const MAX_RETRIES_PER_DAY = BACKOFF_MS.length;
const TICK_MS = 15 * 60000;
const STARTUP_DELAY_MS = 20000;
function isResolveFailure(value) {
    return 'error' in value;
}
function sanitizeCode(value, fallback) {
    const raw = typeof value === 'string'
        ? value
        : value === undefined || value === null
            ? ''
            : String(value);
    const cleaned = raw.replace(/[^a-zA-Z0-9_.:-]+/g, '_').slice(0, 80);
    return cleaned || fallback;
}
function finiteNonNegative(v) {
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}
function sanitizeQuota(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return null;
    const obj = raw;
    const num = (v) => {
        if (typeof v === 'number')
            return Number.isFinite(v) && v >= 0 ? v : undefined;
        if (typeof v === 'string' && v.trim()) {
            const parsed = Number(v);
            return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
        }
        return undefined;
    };
    const remaining = num(obj.remaining);
    const total = num(obj.total);
    if (remaining === undefined || total === undefined)
        return null;
    const out = { remaining, total };
    const used = num(obj.used);
    if (used !== undefined)
        out.used = used;
    if (typeof obj.planName === 'string') {
        const cleaned = obj.planName.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 80);
        if (cleaned)
            out.planName = cleaned;
    }
    const updatedAt = num(obj.updatedAt);
    if (updatedAt !== undefined)
        out.updatedAt = updatedAt;
    return out;
}
function defaultRecord(providerId, accountKey) {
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
function sanitizeRecord(providerId, accountKey, raw) {
    const base = defaultRecord(providerId, accountKey);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return base;
    const r = raw;
    const status = typeof r.status === 'string' && VALID_STATUS.includes(r.status)
        ? r.status
        : 'idle';
    const lastBizDate = typeof r.lastBizDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.lastBizDate) ? r.lastBizDate : null;
    const retryCountToday = typeof r.retryCountToday === 'number' && Number.isFinite(r.retryCountToday)
        ? Math.max(0, Math.min(100, Math.floor(r.retryCountToday)))
        : 0;
    const lastErrorCode = typeof r.lastErrorCode === 'string' && r.lastErrorCode.trim()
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
function validStoredAccountKey(providerId, raw, store) {
    if (typeof raw === 'string') {
        const parsed = (0, accounts_1.parseProviderAccountKey)(raw);
        if (parsed && parsed.providerId === providerId && parsed.accountKey === raw) {
            if (!store)
                return parsed.accountId === 'default' ? raw : (0, types_1.accountKeyForProvider)(providerId);
            if (store.getAccount(raw))
                return raw;
        }
    }
    return (0, types_1.accountKeyForProvider)(providerId);
}
/**
 * Hub-main-process singleton for provider quota/check-in scheduling (Trae / Qoder).
 * - All automatic and manual runs share an in-flight promise per account (single-flight).
 * - Automatic scans run serially with a 2-5s random gap; no parallel requests.
 * - Persisted state contains sanitized metadata only (never tokens, uids, or raw responses).
 * - Internal state is keyed by accountKey; without a store only the default slot exists,
 *   preserving the legacy single-account behaviour.
 */
class ProviderCheckinScheduler {
    constructor(opts) {
        this.opts = opts;
        this.records = new Map();
        this.inFlight = new Map();
        this.quotaInFlight = new Map();
        this.timer = null;
        this.stopped = false;
        this.now = opts.now ?? Date.now;
        this.random = opts.random ?? Math.random;
        this.stateFile = path.join(opts.hubDir, 'provider-checkin-state.json');
        this.providerIds = [...new Set(opts.providerIds ?? types_1.SCHEDULED_PROVIDER_IDS)];
        this.load();
        for (const providerId of this.providerIds)
            this.record(this.activeTarget(providerId));
    }
    start() {
        if (this.timer)
            (this.opts.clearTimeoutFn ?? clearTimeout)(this.timer);
        this.timer = null;
        this.stopped = false;
        this.schedule(STARTUP_DELAY_MS);
    }
    stop() {
        this.stopped = true;
        if (this.timer)
            (this.opts.clearTimeoutFn ?? clearTimeout)(this.timer);
        this.timer = null;
    }
    getRecords() {
        return this.providerIds.map((providerId) => {
            const rec = this.record(this.activeTarget(providerId));
            return { ...rec, quota: rec.quota ? { ...rec.quota } : null };
        });
    }
    isRunning(raw) {
        const target = this.resolveTarget(raw);
        return !isResolveFailure(target) && this.inFlight.has(target.accountKey);
    }
    /** Manual trigger: bypasses backoff/auth-pause but shares the in-flight promise. */
    trigger(raw) {
        const target = this.resolveTarget(raw);
        if (isResolveFailure(target)) {
            const providerId = target.providerId ?? this.providerIds[0] ?? 'trae-cn';
            return Promise.resolve({
                ok: false,
                outcome: 'fatal',
                providerId,
                region: (0, types_1.providerRegionOf)(providerId),
                code: target.error,
                message: target.error === 'invalid_account'
                    ? 'Unknown or unavailable provider account.'
                    : 'Unknown or unmanaged provider.',
            });
        }
        return this.run(target, true);
    }
    /** Best-effort quota refresh through the same provider driver; single-flight per account. */
    refreshQuota(raw) {
        const target = this.resolveTarget(raw);
        if (isResolveFailure(target)) {
            return Promise.resolve({ ok: false, providerId: target.providerId, code: target.error });
        }
        const existing = this.quotaInFlight.get(target.accountKey);
        if (existing)
            return existing;
        const p = this.executeRefreshQuota(target).finally(() => this.quotaInFlight.delete(target.accountKey));
        this.quotaInFlight.set(target.accountKey, p);
        return p;
    }
    /** One scan over all providers' active accounts; only due accounts run, serially with a random gap. */
    async tick() {
        const ids = this.providerIds;
        for (let i = 0; i < ids.length; i += 1) {
            const target = this.activeTarget(ids[i]);
            if (this.stopped)
                return;
            let due = false;
            try {
                due = this.due(target);
            }
            catch {
                due = false;
            }
            if (!due)
                continue;
            try {
                await this.run(target, false);
            }
            catch {
                /* one account must not abort the scan */
            }
            if (i < ids.length - 1 && !this.stopped) {
                await this.sleep(2000 + Math.floor(this.random() * 3000));
            }
        }
    }
    activeTarget(providerId) {
        const active = this.opts.accountStore?.getActiveAccount(providerId);
        const accountId = active?.accountId ?? 'default';
        return {
            providerId,
            accountKey: active?.accountKey ?? (0, types_1.accountKeyForProvider)(providerId),
            accountId,
        };
    }
    /** Resolve a provider id / alias / explicit `family:region:accountId` into a scheduled account. */
    resolveTarget(raw) {
        const explicit = typeof raw === 'string' && raw.trim().split(':').length === 3
            ? (0, accounts_1.parseProviderAccountKey)(raw)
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
        const providerId = (0, types_1.parseProviderId)(raw);
        if (!providerId || !this.providerIds.includes(providerId)) {
            return { error: 'invalid_provider', providerId: null };
        }
        return this.activeTarget(providerId);
    }
    /** Resolve the authoritative profile directory for any account (including isolated `default`). */
    profileIdForAccount(providerId, accountId = 'default') {
        return (0, accounts_1.resolveAuthoritativeProfileDir)(this.opts.hubDir, providerId, accountId);
    }
    profileIdFor(target) {
        return (0, accounts_1.resolveAuthoritativeProfileDir)(this.opts.hubDir, target.providerId, target.accountId);
    }
    due(target) {
        const driver = this.opts.registry.getDriver(target.providerId);
        const adapter = this.opts.registry.getCredentialAdapter(target.providerId);
        if (!driver || !adapter || !driver.capabilities.supportsCheckin)
            return false;
        const now = this.now();
        const today = driver.getBizDate(now);
        const rec = this.record(target);
        const authMtime = this.authMtime(adapter, this.profileIdFor(target));
        // Check day rollover BEFORE auth_required so check-in never deadlocks across midnight.
        if (rec.lastBizDate !== today)
            return authMtime !== null;
        if (rec.status === 'auth_required')
            return authMtime !== null && authMtime !== rec.authMtimeMs;
        if (rec.status === 'signed' ||
            rec.status === 'already_signed' ||
            rec.status === 'unsupported' ||
            rec.status === 'fatal') {
            return false;
        }
        if (rec.status === 'retry_waiting') {
            return (rec.retryCountToday < MAX_RETRIES_PER_DAY &&
                rec.nextRetryAt !== null &&
                rec.nextRetryAt <= now);
        }
        return authMtime !== null;
    }
    run(target, manual) {
        const existing = this.inFlight.get(target.accountKey);
        if (existing)
            return existing;
        const p = this.execute(target, manual).finally(() => this.inFlight.delete(target.accountKey));
        this.inFlight.set(target.accountKey, p);
        return p;
    }
    async execute(target, manual) {
        const { providerId } = target;
        const driver = this.opts.registry.getDriver(providerId);
        const adapter = this.opts.registry.getCredentialAdapter(providerId);
        if (!driver || !adapter || !driver.capabilities.supportsCheckin) {
            return {
                ok: false,
                outcome: 'fatal',
                providerId,
                region: (0, types_1.providerRegionOf)(providerId),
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
        const fetchFn = this.opts.fetchFn ?? types_1.defaultProviderFetch;
        const profileId = this.profileIdFor(target);
        let cred = null;
        try {
            cred = await adapter.getAccessCredential(profileId);
        }
        catch {
            cred = null;
        }
        let result;
        if (!cred) {
            result = {
                ok: false,
                outcome: 'auth_required',
                providerId,
                region: driver.region,
                code: 'no_credential',
                message: 'No usable local credential found.',
            };
        }
        else {
            try {
                result = await driver.checkin(cred, fetchFn, now);
            }
            catch {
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
                }
                catch {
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
        }
        catch {
            /* UI sync is best-effort */
        }
        return result;
    }
    apply(target, result, adapter, manual, profileId) {
        const now = this.now();
        const rec = this.record(target);
        const sanitizedQuota = result.quota ? sanitizeQuota(result.quota) : null;
        const base = {
            lastAttemptAt: now,
            lastErrorCode: result.ok ? null : sanitizeCode(result.code ?? result.outcome, 'error'),
            quota: sanitizedQuota ?? rec.quota,
        };
        const map = {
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
    async executeRefreshQuota(target) {
        const { providerId } = target;
        const driver = this.opts.registry.getDriver(providerId);
        const adapter = this.opts.registry.getCredentialAdapter(providerId);
        if (!driver || !adapter)
            return { ok: false, providerId, code: 'unsupported_provider' };
        if (!driver.capabilities.supportsQuota)
            return { ok: false, providerId, code: 'quota_unsupported' };
        let cred = null;
        try {
            cred = await adapter.getAccessCredential(this.profileIdFor(target));
        }
        catch {
            cred = null;
        }
        if (!cred)
            return { ok: false, providerId, code: 'no_credential' };
        try {
            const quota = await driver.fetchQuota(cred, this.opts.fetchFn ?? types_1.defaultProviderFetch, this.now());
            this.set(target, { quota });
            return { ok: true, providerId, quota: { ...quota } };
        }
        catch (err) {
            const errCode = err?.code;
            const code = typeof errCode === 'string' && errCode.trim() ? sanitizeCode(errCode, 'quota_failed') : 'quota_failed';
            return { ok: false, providerId, code };
        }
    }
    schedule(delayMs) {
        if (this.stopped)
            return;
        const st = this.opts.setTimeoutFn ?? setTimeout;
        this.timer = st(async () => {
            try {
                await this.tick();
            }
            catch {
                /* scheduler must never crash the hub */
            }
            this.schedule(TICK_MS + Math.floor(this.random() * 60000));
        }, delayMs);
        this.timer.unref?.();
    }
    sleep(ms) {
        if (this.opts.sleepFn)
            return this.opts.sleepFn(ms);
        return new Promise((resolve) => {
            const t = (this.opts.setTimeoutFn ?? setTimeout)(resolve, ms);
            t.unref?.();
        });
    }
    authMtime(adapter, profileId) {
        try {
            const m = adapter.getCredentialMtimeMs(profileId);
            return typeof m === 'number' && Number.isFinite(m) ? m : null;
        }
        catch {
            return null;
        }
    }
    record(target) {
        let rec = this.records.get(target.accountKey);
        if (!rec) {
            rec = defaultRecord(target.providerId, target.accountKey);
            this.records.set(target.accountKey, rec);
        }
        return rec;
    }
    set(target, patch) {
        const next = {
            ...this.record(target),
            ...patch,
            providerId: target.providerId,
            accountKey: target.accountKey,
        };
        this.records.set(target.accountKey, next);
        this.persist();
        return next;
    }
    load() {
        try {
            const parsed = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
            const arr = Array.isArray(parsed) ? parsed : [];
            const allowed = new Set(this.providerIds);
            for (const item of arr) {
                if (!item || typeof item !== 'object' || Array.isArray(item))
                    continue;
                const rawId = item.providerId;
                if (typeof rawId !== 'string' || !allowed.has(rawId))
                    continue;
                const providerId = rawId;
                const accountKey = validStoredAccountKey(providerId, item.accountKey, this.opts.accountStore);
                this.records.set(accountKey, sanitizeRecord(providerId, accountKey, item));
            }
        }
        catch {
            /* first run */
        }
    }
    persist() {
        try {
            fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
            const tmp = `${this.stateFile}.tmp`;
            const data = [...this.records.values()];
            fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
            fs.renameSync(tmp, this.stateFile);
        }
        catch {
            /* state is best-effort; never stores tokens */
        }
    }
}
exports.ProviderCheckinScheduler = ProviderCheckinScheduler;
//# sourceMappingURL=providerCheckinScheduler.js.map