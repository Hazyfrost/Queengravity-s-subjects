import type { ProviderConfig, ProviderModelSpec } from '../types';
import { type TaskType } from '../routing/taskClassifier';
import { listAllProfiles } from './profileUpdater';
import { CapabilityCircuitBreaker } from './capabilityCircuit';
import { listActivePitfalls } from './pitfallExtractor';
import { type ContextBudgetDecision, type PolicyScoreResult, type RouterMemoryConfig, type RouterTaskComplexity, type RouterTaskType, type RouterWeightStrategy, type RoutingCardPayload, type RoutingDecisionRecord, type RunTelemetryRecord } from './types';
export declare function mapClassifierTaskType(raw: TaskType | string | undefined, readOnly?: boolean): RouterTaskType;
export declare function computePromptFingerprint(prompt: string, allowedPaths?: string[]): string;
export interface RouterMemoryMiddlewareOptions {
    hubDir: string;
    dbPathOverride?: string;
    config?: Partial<RouterMemoryConfig>;
    now?: () => number;
}
export interface RecordRunCompletionInput {
    runId?: string;
    traceId?: string;
    sessionId: string;
    provider: ProviderConfig;
    model: ProviderModelSpec;
    toolName: string;
    prompt: string;
    readOnly?: boolean;
    allowedPaths?: string[];
    thinkingLevel?: string;
    inputTokens: number;
    peakContextTokens?: number;
    totalInputTokens?: number;
    totalOutputTokens?: number;
    cachedInputTokens?: number;
    turnsUsed?: number;
    maxTurnsBudget?: number;
    toolCalls?: number;
    toolErrorCount?: number;
    toolSchemaErrorCount?: number;
    emptySearchCount?: number;
    repeatedCallCount?: number;
    compactionCount?: number;
    toolTruncationCount?: number;
    ok: boolean;
    aborted?: boolean;
    error?: unknown;
    outputText?: string;
    modifiedFilesCount?: number;
    allModifiedWithinScope?: boolean;
    verifyStatus?: 'passed' | 'failed' | 'skipped' | null;
    estimatedCostUsd?: number;
    latencyMs: number;
    providersForCard?: ProviderConfig[];
    disabledProviders?: string[];
    modeLabel?: string;
}
export declare class RouterMemoryMiddleware {
    private readonly db;
    private readonly dbInitError?;
    private readonly hubDir;
    private readonly config;
    private readonly now;
    private readonly circuit;
    private readonly policy;
    private readonly recentRetrievals;
    private lastCardWriteAtMs;
    constructor(options: RouterMemoryMiddlewareOptions);
    isAvailable(): boolean;
    getConfig(): RouterMemoryConfig;
    close(): void;
    /** Score a candidate node using EMA/Bandit + real billing + latency + L2 circuit. */
    scoreCandidate(input: {
        provider: ProviderConfig;
        model: ProviderModelSpec;
        taskType: RouterTaskType;
        complexity?: RouterTaskComplexity;
        estInputTokens: number;
        fileCount?: number;
        isWriteTask?: boolean;
        requiresWeb?: boolean;
        strategy?: RouterWeightStrategy;
        cacheHitRate?: number;
        quotaBurnPressure?: number;
    }): PolicyScoreResult | null;
    /** Pre-dispatch Context Budget Guard using historical expansion EMA & p90. */
    evaluatePreDispatch(input: {
        provider: ProviderConfig;
        model: ProviderModelSpec;
        taskType: RouterTaskType;
        estInputTokens: number;
        policyMaxTurnsCap?: number;
        largerAlternativeHint?: {
            subagentId: string;
            safeInputTokens: number;
        };
    }): ContextBudgetDecision;
    /** Check whether a new prompt/paths cites anchors from a recent retrieval run in the same session. */
    observeMainAgentFollowUp(sessionId: string, prompt: string, allowedPaths?: string[]): void;
    /** Record routing decision for Phase 3 offline IPS/Bandit replay. */
    recordRoutingDecision(rec: Omit<RoutingDecisionRecord, 'decisionId' | 'createdAtMs'>): void;
    /** Complete a subagent run: persist telemetry, update EMA profile, L2 circuit, pitfalls, and card cache. */
    onRunCompleted(input: RecordRunCompletionInput): RunTelemetryRecord | null;
    refreshRoutingCardCache(input: {
        providers: ProviderConfig[];
        disabledProviders?: string[];
        modeLabel?: string;
        authAlerts?: string[];
    }): RoutingCardPayload | null;
    getSnapshot(input?: {
        providers?: ProviderConfig[];
        disabledProviders?: string[];
        modeLabel?: string;
    }): {
        available: boolean;
        error?: string;
        config: RouterMemoryConfig;
        profilesCount: number;
        profiles: ReturnType<typeof listAllProfiles>;
        activePitfalls: ReturnType<typeof listActivePitfalls>;
        openCircuits: ReturnType<CapabilityCircuitBreaker['listOpenOrHalfOpen']>;
        routingCard: RoutingCardPayload | null;
    };
    resetSubagent(subagentId?: string): void;
    pruneOldRuns(): number;
}
//# sourceMappingURL=middleware.d.ts.map