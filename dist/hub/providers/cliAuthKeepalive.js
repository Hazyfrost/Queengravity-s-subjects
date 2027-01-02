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
exports.CliAuthKeepaliveService = void 0;
exports.computeProfileCredentialFingerprint = computeProfileCredentialFingerprint;
/**
 * Tier-1 CLI Auth Keepalive & Proactive Logout Alerting Service.
 *
 * Design invariants (reviewed by Carbon High):
 *  - Zero false positives: DPAPI `unverified` warmup, transient network errors,
 *    busy profile locks, and disabled providers NEVER raise `relogin_required`.
 *  - `credFingerprint` watermark: once live execution/probe confirms a profile
 *    is `relogin_required` for a given `credFingerprint`, static local
 *    `refresh_token_expire_time > now` CANNOT re-promote it until the on-disk
 *    credential fingerprint changes (e.g. atomic `rename()` after CLI login) or
 *    interactive re-login succeeds.
 *  - Low overhead & Linux atomic-rename safe: 30m unref'd timer with +-20%
 *    jitter, SingleFlight deduplication, non-blocking busy-profile skip, and
 *    cheap `fs.stat()`/`credFingerprint` checks on `relogin_required` profiles
 *    so external logins self-heal even when `fs.watch` inodes change.
 */
const crypto = __importStar(require("node:crypto"));
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
const accounts_1 = require("./accounts");
const DEFAULT_KEEPALIVE_INTERVAL_MS = 30 * 60000;
const EXPIRING_SOON_WINDOW_MS = 2 * 60 * 60000;
const DEFAULT_CLI_PROVIDER_IDS = [
    'qoder-cn',
    'qoder-global',
    'trae-cn',
    'trae-global',
];
/**
 * Compute a deterministic fingerprint of the credential files inside a profile
 * directory (handles atomic `rename()` inode swaps via mtime/size/content hash).
 */
function computeProfileCredentialFingerprint(profileDir) {
    if (!profileDir)
        return null;
    const candidates = [
        path.join(profileDir, '.auth', 'user'),
        path.join(profileDir, 'globalStorage', 'storage.json'),
        path.join(profileDir, 'User', 'globalStorage', 'storage.json'),
        path.join(profileDir, 'auth.json'),
        path.join(profileDir, 'storage.json'),
    ];
    const hash = crypto.createHash('sha256');
    let found = 0;
    for (const filePath of candidates) {
        try {
            const st = fs.statSync(filePath);
            if (!st.isFile())
                continue;
            found += 1;
            hash.update(path.relative(profileDir, filePath));
            hash.update('|');
            hash.update(String(Math.floor(st.mtimeMs)));
            hash.update('|');
            hash.update(String(st.size));
            hash.update('|');
            if (st.size <= 256 * 1024) {
                hash.update(fs.readFileSync(filePath));
            }
            hash.update('\n');
        }
        catch {
            /* ignore missing/unreadable candidate */
        }
    }
    return found > 0 ? hash.digest('hex').slice(0, 16) : null;
}
class CliAuthKeepaliveService {
    onAlert(listener) {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }
    constructor(options) {
        this.timer = null;
        this.stopped = false;
        this.inFlightTick = null;
        this.healthByAccount = new Map();
        /** Revoked `(accountKey -> credFingerprint)` watermark preventing static refresh-expiry flapping. */
        this.revokedFingerprints = new Map();
        /** Deduplication edge key `(accountKey -> state|credFingerprint)`. */
        this.lastEmittedEdge = new Map();
        this.listeners = new Set();
        this.hubDir = options.hubDir;
        this.registry = options.registry;
        this.providerIds = [...(options.providerIds ?? DEFAULT_CLI_PROVIDER_IDS)];
        this.isProviderDisabled = options.isProviderDisabled;
        this.isProfileBusy = options.isProfileBusy;
        this.getWorkbuddySources = options.getWorkbuddySources;
        this.onAuthAlert = options.onAuthAlert;
        this.intervalMs = Math.max(30000, Math.floor(options.intervalMs ?? DEFAULT_KEEPALIVE_INTERVAL_MS));
        this.now = options.now ?? Date.now;
    }
    start() {
        this.stopped = false;
        this.scheduleNext();
    }
    stop() {
        this.stopped = true;
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
    }
    scheduleNext() {
        if (this.stopped)
            return;
        if (this.timer)
            clearTimeout(this.timer);
        // +-20% jitter to avoid thundering herds across processes
        const jitter = 0.8 + Math.random() * 0.4;
        const delayMs = Math.max(15000, Math.floor(this.intervalMs * jitter));
        this.timer = setTimeout(() => {
            void this.tick().finally(() => this.scheduleNext());
        }, delayMs);
        this.timer.unref?.();
    }
    /**
     * Record a confirmed live-execution `AUTH_REQUIRED` failure for an account.
     * Watermarks the current `credFingerprint` so static local `refresh_token_expire_time`
     * cannot re-promote this revoked credential back to `healthy_verified`.
     */
    markAuthFailure(providerId, accountId = 'default', detail) {
        const accountKey = `${providerId}:${accountId}`;
        const profileDir = (0, accounts_1.resolveAuthoritativeProfileDir)(this.hubDir, providerId, accountId);
        const fingerprint = computeProfileCredentialFingerprint(profileDir);
        this.revokedFingerprints.set(accountKey, fingerprint);
        const entry = {
            providerId,
            accountId,
            accountKey,
            state: 'relogin_required',
            credFingerprint: fingerprint,
            lastCheckedAt: this.now(),
            ...(detail ? { detail } : {}),
        };
        this.healthByAccount.set(accountKey, entry);
        this.emitEdgeIfChanged(entry);
    }
    /** Clear any revoked watermark after an interactive re-login succeeds. */
    markReloginSuccess(providerId, accountId = 'default') {
        const accountKey = `${providerId}:${accountId}`;
        this.revokedFingerprints.delete(accountKey);
        const profileDir = (0, accounts_1.resolveAuthoritativeProfileDir)(this.hubDir, providerId, accountId);
        const fingerprint = computeProfileCredentialFingerprint(profileDir);
        const entry = {
            providerId,
            accountId,
            accountKey,
            state: 'healthy_verified',
            credFingerprint: fingerprint,
            lastCheckedAt: this.now(),
        };
        this.healthByAccount.set(accountKey, entry);
        this.emitEdgeIfChanged(entry);
    }
    /** SingleFlight keepalive & re-verification sweep (non-blocking when busy). */
    async tick(targetProviderId) {
        if (!targetProviderId && this.inFlightTick)
            return this.inFlightTick;
        const run = async () => {
            const nowMs = this.now();
            const results = [];
            const ids = targetProviderId
                ? this.providerIds.filter((p) => p === targetProviderId)
                : this.providerIds;
            for (const providerId of ids) {
                if (this.isProviderDisabled?.(providerId))
                    continue;
                const accountId = 'default';
                const accountKey = `${providerId}:${accountId}`;
                const profileDir = (0, accounts_1.resolveAuthoritativeProfileDir)(this.hubDir, providerId, accountId);
                // Non-blocking busy skip: never preempt or race an active CLI execution.
                if (this.isProfileBusy?.(providerId, profileDir)) {
                    const existing = this.healthByAccount.get(accountKey);
                    if (existing)
                        results.push(existing);
                    continue;
                }
                const fingerprint = computeProfileCredentialFingerprint(profileDir);
                const revokedFp = this.revokedFingerprints.has(accountKey)
                    ? this.revokedFingerprints.get(accountKey)
                    : undefined;
                // If the credential file changed on disk (e.g. atomic rename after CLI login),
                // clear the revoked watermark so the fresh credential can self-heal.
                if (revokedFp !== undefined && fingerprint !== revokedFp) {
                    this.revokedFingerprints.delete(accountKey);
                }
                // If still on the exact revoked fingerprint, stay in `relogin_required`
                // without flapping back to `logged_in` on static refresh_token_expire_time.
                if (this.revokedFingerprints.has(accountKey)) {
                    const locked = {
                        providerId,
                        accountId,
                        accountKey,
                        state: 'relogin_required',
                        credFingerprint: fingerprint,
                        lastCheckedAt: nowMs,
                        detail: 'Credential fingerprint revoked by server; waiting for re-login.',
                    };
                    this.healthByAccount.set(accountKey, locked);
                    this.emitEdgeIfChanged(locked);
                    results.push(locked);
                    continue;
                }
                const adapter = this.registry?.getCredentialAdapter(providerId);
                let state = 'missing';
                let expiresAt;
                let detail;
                try {
                    const status = adapter?.getCredentialStatus(profileDir);
                    if (!status || status.status === 'missing') {
                        state = 'missing';
                    }
                    else if (status.status === 'unverified') {
                        state = 'unverified_local';
                    }
                    else if (status.status === 'expired' || status.status === 'invalid') {
                        state = 'relogin_required';
                        expiresAt = status.expiresAt;
                        detail = `${providerId} credentials are ${status.status}.`;
                    }
                    else if (status.loggedIn && status.status === 'logged_in') {
                        expiresAt = status.expiresAt;
                        if (typeof expiresAt === 'number' && expiresAt - nowMs <= EXPIRING_SOON_WINDOW_MS) {
                            state = 'expiring_soon';
                        }
                        else {
                            state = 'healthy_verified';
                        }
                    }
                }
                catch (err) {
                    state = 'transient_degraded';
                    detail = err instanceof Error ? err.message : String(err);
                }
                const entry = {
                    providerId,
                    accountId,
                    accountKey,
                    state,
                    credFingerprint: fingerprint,
                    ...(expiresAt !== undefined ? { expiresAt } : {}),
                    lastCheckedAt: nowMs,
                    ...(detail ? { detail } : {}),
                };
                this.healthByAccount.set(accountKey, entry);
                this.emitEdgeIfChanged(entry);
                results.push(entry);
            }
            // Also fold WorkBuddy live auth states (no subprocess spawn needed).
            if (this.getWorkbuddySources) {
                try {
                    const sources = this.getWorkbuddySources();
                    for (const [sourceId, src] of Object.entries(sources ?? {})) {
                        if (!src || src.enabled === false)
                            continue;
                        if (targetProviderId && targetProviderId !== sourceId)
                            continue;
                        if (this.isProviderDisabled?.(sourceId))
                            continue;
                        const accountKey = `${sourceId}:default`;
                        const authState = String(src.auth?.state ?? '').trim().toLowerCase();
                        let state = 'unknown';
                        if (authState === 'connected_verified')
                            state = 'healthy_verified';
                        else if (authState === 'auth_expired' || authState === 'account_restricted') {
                            state = 'relogin_required';
                        }
                        else if (authState === 'logged_out') {
                            state = 'missing';
                        }
                        const entry = {
                            providerId: sourceId,
                            accountId: 'default',
                            accountKey,
                            state,
                            credFingerprint: null,
                            lastCheckedAt: nowMs,
                            ...(src.auth?.lastAuthError ? { detail: src.auth.lastAuthError } : {}),
                        };
                        this.healthByAccount.set(accountKey, entry);
                        this.emitEdgeIfChanged(entry);
                        results.push(entry);
                    }
                }
                catch {
                    /* best-effort WorkBuddy auth projection */
                }
            }
            return results;
        };
        const promise = run();
        if (!targetProviderId) {
            this.inFlightTick = promise.finally(() => {
                this.inFlightTick = null;
            });
            return this.inFlightTick;
        }
        return promise;
    }
    /** On-demand re-verification (e.g. HUD Re-verify button or POST /_hub/providers/cli/reverify). */
    async reverify(providerId) {
        return this.tick(providerId);
    }
    getAuthHealth() {
        return Array.from(this.healthByAccount.values()).sort((a, b) => a.accountKey.localeCompare(b.accountKey));
    }
    /** Active, deterministic list of enabled CLI accounts requiring re-login (prompt-cache safe). */
    getActiveAuthAlerts() {
        return this.getAuthHealth().filter((entry) => entry.state === 'relogin_required' && !this.isProviderDisabled?.(entry.providerId));
    }
    emitEdgeIfChanged(entry) {
        if (!this.onAuthAlert && this.listeners.size === 0)
            return;
        if (entry.state !== 'relogin_required' && entry.state !== 'healthy_verified')
            return;
        const edgeKey = `${entry.state}|${entry.credFingerprint ?? ''}`;
        const prev = this.lastEmittedEdge.get(entry.accountKey);
        if (prev === edgeKey)
            return;
        // Do not emit an initial `healthy_verified` edge unless recovering from an alert.
        if (prev === undefined && entry.state === 'healthy_verified') {
            this.lastEmittedEdge.set(entry.accountKey, edgeKey);
            return;
        }
        this.lastEmittedEdge.set(entry.accountKey, edgeKey);
        const payload = {
            providerId: entry.providerId,
            accountId: entry.accountId,
            accountKey: entry.accountKey,
            state: entry.state,
            credFingerprint: entry.credFingerprint,
            ...(entry.detail ? { detail: entry.detail } : {}),
            timestamp: entry.lastCheckedAt,
        };
        if (this.onAuthAlert) {
            try {
                this.onAuthAlert(payload);
            }
            catch {
                /* listener errors must never break keepalive */
            }
        }
        for (const listener of this.listeners) {
            try {
                listener(payload);
            }
            catch {
                /* listener errors must never break keepalive */
            }
        }
    }
}
exports.CliAuthKeepaliveService = CliAuthKeepaliveService;
//# sourceMappingURL=cliAuthKeepalive.js.map