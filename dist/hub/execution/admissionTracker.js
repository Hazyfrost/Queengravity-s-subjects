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
exports.DemiurgeAdmissionTracker = void 0;
exports.publishSoloFallbackSignal = publishSoloFallbackSignal;
/**
 * Demiurge fairness admission + per-session circuit breaker, split out of
 * taskManager.ts (Strangler-Fig). taskManager.ts re-exports all public symbols.
 */
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
/**
 * Demiurge fairness admission + per-session circuit breaker. Pure in-memory
 * bookkeeping with injectable clock for deterministic tests.
 */
class DemiurgeAdmissionTracker {
    constructor(options = {}) {
        this.active = new Map();
        this.outcomes = new Map();
        this.maxConcurrent = Math.max(1, Math.floor(options.maxConcurrent ?? 4));
        this.maxPerSession = Math.max(1, Math.floor(options.maxPerSession ?? 2));
        this.dynamicMaxConcurrent = options.dynamicMaxConcurrent;
        this.circuitOpenMs = Math.max(1000, Math.floor(options.circuitOpenMs ?? 90000));
        this.failureWindowMs = Math.max(1000, Math.floor(options.failureWindowMs ?? 900000));
        this.now = options.now ?? (() => Date.now());
    }
    prune(state, now) {
        state.entries = state.entries.filter((entry) => now - entry.at <= this.failureWindowMs);
        if (state.openUntil !== undefined && state.openUntil <= now) {
            state.openUntil = undefined;
            state.consecutive = 0;
        }
    }
    evictStaleOutcomes(now) {
        for (const [sid, st] of this.outcomes) {
            this.prune(st, now);
            if (st.entries.length === 0 && st.openUntil === undefined && !this.active.has(sid)) {
                this.outcomes.delete(sid);
            }
        }
        while (this.outcomes.size > 128) {
            const oldest = this.outcomes.keys().next().value;
            if (typeof oldest !== 'string')
                break;
            this.outcomes.delete(oldest);
        }
    }
    getCircuit(sessionId, nowMs = this.now()) {
        const now = nowMs;
        const state = this.outcomes.get(sessionId);
        if (!state) {
            return { open: false, consecutiveFailures: 0, failuresInWindow: 0, totalInWindow: 0, failureRate: 0 };
        }
        this.prune(state, now);
        if (state.entries.length === 0 && state.openUntil === undefined && !this.active.has(sessionId)) {
            this.outcomes.delete(sessionId);
        }
        const failures = state.entries.filter((entry) => !entry.ok).length;
        const total = state.entries.length;
        const open = Boolean(state.openUntil !== undefined && state.openUntil > now);
        return {
            open,
            ...(open && state.openUntil !== undefined
                ? { openUntil: state.openUntil, openUntilIso: new Date(state.openUntil).toISOString() }
                : {}),
            consecutiveFailures: state.consecutive,
            failuresInWindow: failures,
            totalInWindow: total,
            failureRate: total > 0 ? failures / total : 0,
        };
    }
    check(sessionId, architectureMode, nowMs = this.now(), busyChannels = []) {
        if (architectureMode !== 'demiurge')
            return { ok: true };
        const now = nowMs;
        const circuit = this.getCircuit(sessionId, now);
        if (circuit.open) {
            return {
                ok: false,
                code: 'SESSION_CIRCUIT_OPEN',
                status: 503,
                details: {
                    ...(circuit.openUntil !== undefined ? { openUntil: circuit.openUntil } : {}),
                    ...(circuit.openUntilIso ? { openUntilIso: circuit.openUntilIso } : {}),
                    consecutiveFailures: circuit.consecutiveFailures,
                    failuresInWindow: circuit.failuresInWindow,
                    suggestedAction: 'solo_fallback',
                    fallbackAction: 'solo_immediate',
                    hint: 'Fall back to Solo immediately; do NOT call schedule to wait for cooldown.',
                },
            };
        }
        let totalActive = 0;
        let activeSessions = 0;
        for (const activeSet of this.active.values()) {
            if (activeSet.size > 0) {
                activeSessions += 1;
                totalActive += activeSet.size;
            }
        }
        const sessionActive = this.active.get(sessionId)?.size ?? 0;
        if (this.dynamicMaxConcurrent) {
            const rawDyn = this.dynamicMaxConcurrent();
            const dyn = typeof rawDyn === 'number'
                ? { globalCap: rawDyn }
                : rawDyn;
            const globalCap = Math.max(0, Math.min(64, Math.floor(Number(dyn.globalCap) || 0)));
            const routableProviders = typeof dyn.routableProviders === 'number' ? Math.max(0, Math.floor(dyn.routableProviders)) : undefined;
            if (globalCap === 0 || routableProviders === 0) {
                return {
                    ok: false,
                    code: 'NO_ELIGIBLE_PROVIDER',
                    status: 503,
                    details: {
                        retryAfterMs: 5000,
                        busyChannels,
                        activeTasks: totalActive,
                        activeSessions,
                        globalCap: 0,
                        routableProviders: 0,
                        suggestedAction: 'check_providers_or_solo',
                    },
                };
            }
            // Overhang-safe globalFree: clamp to provider-level free budget when supplied.
            const naiveFree = Math.max(0, globalCap - totalActive);
            const globalFree = typeof dyn.globalFree === 'number' && Number.isFinite(dyn.globalFree)
                ? Math.min(naiveFree, Math.max(0, Math.floor(dyn.globalFree)))
                : naiveFree;
            const effectiveSessions = sessionActive > 0 ? activeSessions : activeSessions + 1;
            const fairCap = effectiveSessions <= 1
                ? globalCap
                : Math.max(1, Math.ceil(globalCap / effectiveSessions));
            // Work-conserving borrow: allow exceeding fairCap when >= 2 global slots remain free.
            const canBorrow = globalFree >= 2;
            if (globalFree <= 0 || (sessionActive >= fairCap && !canBorrow)) {
                return {
                    ok: false,
                    code: 'HUB_SATURATED',
                    status: 503,
                    details: {
                        retryAfterMs: 5000,
                        busyChannels,
                        activeTasks: totalActive,
                        activeSessions,
                        sessionActive,
                        sessionCap: fairCap,
                        globalCap,
                        globalFree,
                        suggestedAction: 'solo_or_wait',
                    },
                };
            }
            return { ok: true };
        }
        const freeSlots = Math.max(0, this.maxConcurrent - totalActive);
        const fairCap = Math.max(1, Math.min(this.maxPerSession, Math.ceil(Math.max(1, freeSlots) / Math.max(1, activeSessions))));
        if (totalActive >= this.maxConcurrent || sessionActive >= fairCap) {
            return {
                ok: false,
                code: 'HUB_SATURATED',
                status: 503,
                details: {
                    retryAfterMs: 5000,
                    busyChannels,
                    activeTasks: totalActive,
                    activeSessions,
                    sessionActive,
                    sessionCap: fairCap,
                    suggestedAction: 'solo_or_wait',
                },
            };
        }
        return { ok: true };
    }
    start(sessionId, taskId) {
        let activeSet = this.active.get(sessionId);
        if (!activeSet) {
            activeSet = new Set();
            this.active.set(sessionId, activeSet);
        }
        activeSet.add(taskId);
    }
    finish(sessionId, taskId) {
        const activeSet = this.active.get(sessionId);
        if (!activeSet)
            return;
        activeSet.delete(taskId);
        if (activeSet.size === 0)
            this.active.delete(sessionId);
    }
    recordOutcome(sessionId, ok, nowMs = this.now()) {
        const now = nowMs;
        if (this.outcomes.size > 128)
            this.evictStaleOutcomes(now);
        let state = this.outcomes.get(sessionId);
        if (!state) {
            state = { consecutive: 0, entries: [] };
            this.outcomes.set(sessionId, state);
        }
        this.prune(state, now);
        state.entries.push({ at: now, ok });
        this.prune(state, now);
        if (ok) {
            state.consecutive = 0;
            return { circuitOpened: false };
        }
        state.consecutive += 1;
        const failures = state.entries.filter((entry) => !entry.ok).length;
        const total = state.entries.length;
        const shouldOpen = state.consecutive >= 3 || (total >= 4 && failures / total > 0.5);
        if (shouldOpen) {
            const alreadyOpen = state.openUntil !== undefined && state.openUntil > now;
            state.openUntil = now + this.circuitOpenMs;
            return { circuitOpened: !alreadyOpen };
        }
        return { circuitOpened: false };
    }
    reset(sessionId) {
        this.outcomes.delete(sessionId);
    }
    activeCount(sessionId) {
        if (sessionId !== undefined)
            return this.active.get(sessionId)?.size ?? 0;
        let count = 0;
        for (const activeSet of this.active.values())
            count += activeSet.size;
        return count;
    }
}
exports.DemiurgeAdmissionTracker = DemiurgeAdmissionTracker;
/**
 * Publish the open circuit window next to runtime.json so `.agents/hooks.json`
 * lets the main agent work solo until the circuit closes.
 */
function publishSoloFallbackSignal(tracker, hubDir, sessionId, nowMs) {
    if (!hubDir)
        return;
    const file = path.join(hubDir, 'solo-fallback.json');
    const now = nowMs;
    const { open, openUntil } = tracker.getCircuit(sessionId, now);
    try {
        const sessions = {};
        if (fs.existsSync(file)) {
            try {
                const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
                for (const [sid, entry] of Object.entries(stored?.sessions ?? {})) {
                    if (sid !== sessionId && typeof entry?.until === 'number' && entry.until > now) {
                        sessions[sid] = { until: entry.until };
                    }
                }
            }
            catch {
                /* unreadable file: rewrite it below */
            }
        }
        else if (!open) {
            return;
        }
        if (open && openUntil !== undefined)
            sessions[sessionId] = { until: openUntil };
        const temporary = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(temporary, `${JSON.stringify({ version: 1, sessions }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
        fs.renameSync(temporary, file);
    }
    catch {
        /* best-effort: the circuit itself keeps working without the hook signal */
    }
}
//# sourceMappingURL=admissionTracker.js.map