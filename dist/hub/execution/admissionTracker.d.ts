import type { BusyChannelInfo } from '../workspaceLock';
export interface DemiurgeMetrics {
    rejectedTooBroad: number;
    rejectedPathLocked: number;
    rejectedSaturated: number;
    stallAborts: number;
    circuitOpens: number;
    soloFallbacks: number;
}
export interface DemiurgeCircuitSnapshot {
    open: boolean;
    openUntil?: number;
    openUntilIso?: string;
    consecutiveFailures: number;
    failuresInWindow: number;
    totalInWindow: number;
    failureRate: number;
}
export interface DynamicConcurrencyBudgetSnapshot {
    globalCap: number;
    globalFree?: number;
    routableProviders?: number;
}
export interface DemiurgeAdmissionTrackerOptions {
    maxConcurrent?: number;
    maxPerSession?: number;
    /** Optional dynamic provider-scaled concurrency budget (overrides static 4/2). */
    dynamicMaxConcurrent?: () => DynamicConcurrencyBudgetSnapshot | number;
    circuitOpenMs?: number;
    failureWindowMs?: number;
    now?: () => number;
}
export type DemiurgeAdmissionDecision = {
    ok: true;
} | {
    ok: false;
    code: 'HUB_SATURATED' | 'SESSION_CIRCUIT_OPEN' | 'NO_ELIGIBLE_PROVIDER';
    status: 503;
    details: Record<string, unknown>;
};
/**
 * Demiurge fairness admission + per-session circuit breaker. Pure in-memory
 * bookkeeping with injectable clock for deterministic tests.
 */
export declare class DemiurgeAdmissionTracker {
    private readonly maxConcurrent;
    private readonly maxPerSession;
    private readonly dynamicMaxConcurrent?;
    private readonly circuitOpenMs;
    private readonly failureWindowMs;
    private readonly now;
    private readonly active;
    private readonly outcomes;
    constructor(options?: DemiurgeAdmissionTrackerOptions);
    private prune;
    private evictStaleOutcomes;
    getCircuit(sessionId: string, nowMs?: number): DemiurgeCircuitSnapshot;
    check(sessionId: string, architectureMode: string | null | undefined, nowMs?: number, busyChannels?: BusyChannelInfo[]): DemiurgeAdmissionDecision;
    start(sessionId: string, taskId: string): void;
    finish(sessionId: string, taskId: string): void;
    recordOutcome(sessionId: string, ok: boolean, nowMs?: number): {
        circuitOpened: boolean;
    };
    reset(sessionId: string): void;
    activeCount(sessionId?: string): number;
}
/**
 * Publish the open circuit window next to runtime.json so `.agents/hooks.json`
 * lets the main agent work solo until the circuit closes.
 */
export declare function publishSoloFallbackSignal(tracker: DemiurgeAdmissionTracker, hubDir: string | undefined, sessionId: string, nowMs: number): void;
//# sourceMappingURL=admissionTracker.d.ts.map