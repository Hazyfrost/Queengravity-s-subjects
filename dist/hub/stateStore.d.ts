import { type AddProviderInput, type CustomModelLike, type DeleteProviderOptions, type ResolveDeps, type UpdateProviderConfigInput } from './config';
import { type LocalModelIdleConfig, type LocalModelLifecyclePublicSnapshot } from './localModelLifecycle';
import { type WebAccessConfig } from './webTools';
import { type MemoryCandidateScorer } from './routingPlan';
import { type ContextCompactionConfig } from './contextCompactor';
import { type AgentArchitectureMode, type ArchitectureState, type AutoLevelState, type CapsuleMetricId, type CooldownEntry, type CustomArchitectureRule, type HubFlashEvent, type HubPublicSnapshot, type HubRuntimeInfo, type HubState, type MainAgentPublicSnapshot, type MainAgentState, type PeerReviewPolicy, type ProviderPriorityConfig, type ProviderQuotaSnapshot, type ProvidersConfigFile, type SessionOverrideSettings, type SessionSettingsPatch, type SubagentDefaultPolicy, type SubagentOverridePolicy, type TaskSnapshot, type TemporaryPriorityBoost, type ThinkingLevel, type TiersConfigFile, type VisibleProviderSummary, type WorkbuddySourceId, type WorkbuddySourceState, type AgentAutoTuneMode, type AgentAutoTuneState, type AutoTuneChanges } from './types';
import type { MainAgentHandoffPackage } from './mainAgent';
export interface HubStateStoreOptions {
    dataDir: string;
    now?: () => number;
    loadCustomModels?: () => CustomModelLike[];
    env?: NodeJS.ProcessEnv;
    cliReady?: boolean;
    /** Profile-aware CLI capability projection (Trae/Qoder binary readiness). */
    resolveAccountCliEnv?: ResolveDeps['resolveAccountCliEnv'];
    resolveCliBinary?: ResolveDeps['resolveCliBinary'];
    isCliLoggedIn?: ResolveDeps['isCliLoggedIn'];
    watch?: boolean;
    /** Contract UI v3.6 §1 — optional runtime compaction overrides. */
    compaction?: Partial<ContextCompactionConfig>;
}
/** Result of a provider-state cleanup, surfaced for UI hints (Contract v1 §2.4). */
export interface ProviderStateCleanupResult {
    /** Subagent override keys whose provider target was cleared (reset to inherit). */
    clearedOverrides: string[];
    /** True when an explicit routing lock on the deleted provider was unlocked. */
    unlockedRouting: boolean;
    /** True when the active WorkBuddy source pointed at the deleted id and was reset. */
    switchedWorkbuddyActiveSource: boolean;
}
/**
 * Remove every reference to `providerId` from a HubState in place (Contract v1 §2.4).
 * Pure state mutation only — no config/IO — so it is safe inside `HubStateStore.commit`.
 * WorkBuddy virtual sources / `deepseek` are built-in and never reference a deletable
 * provider id, so they are intentionally left intact.
 */
export declare function cleanupProviderState(state: HubState, providerId: string): ProviderStateCleanupResult;
export declare class HubStateStore {
    private readonly hubDir;
    private readonly statePath;
    private readonly now;
    private readonly loadCustomModels?;
    private readonly env?;
    private readonly resolveAccountCliEnv?;
    private readonly resolveCliBinary?;
    private isCliLoggedIn?;
    private cliReady;
    private state;
    private configs;
    private compaction;
    private readonly compactionOverride?;
    private visible;
    private fingerprint;
    private revision;
    private stateListeners;
    private schemaListeners;
    private flashListeners;
    private localModelStatusProvider?;
    private watcher;
    private persistTimer;
    private persistDirty;
    private disposed;
    private lastActiveSessionId;
    constructor(options: HubStateStoreOptions);
    private loadState;
    private persist;
    /** Coalesce bursty per-line task log writes into a single atomic disk flush. */
    private schedulePersist;
    private flushPendingPersist;
    setCliLoginChecker(checker: ResolveDeps['isCliLoggedIn']): void;
    private computeVisible;
    private commit;
    /** Emit state + schema-dirty notifications synchronously to all listeners. */
    private flush;
    getState(): HubState;
    /** REQ-029 — list non-expired session override entries (newest first). */
    listSessionSettings(nowMs?: number): Array<{
        sessionId: string;
        settings: SessionOverrideSettings;
    }>;
    getSessionSettings(sessionIdInput?: string | null, nowMs?: number): SessionOverrideSettings | undefined;
    /** REQ-029 — effective state for a session (global values remain fallback). */
    getEffectiveState(sessionIdInput?: string | null): HubState;
    /** REQ-029 — update per-session architecture and/or routing overrides. */
    setSessionSettings(sessionIdInput: string, patch: SessionSettingsPatch): HubState;
    /** Record the Auto level of one conversation without touching its other overrides. */
    setSessionAutoLevel(sessionIdInput: string, next: Omit<AutoLevelState, 'at'>): HubState;
    /** REQ-029 — drop one session's overrides so it falls back to global defaults. */
    getProviderGroups(): NonNullable<HubState['providerGroups']>;
    setProviderGroups(groups: NonNullable<HubState['providerGroups']>): HubState;
    clearSessionSettings(sessionIdInput: string): HubState;
    /**
     * REQ-010 — set or clear ONLY one session's architecture override.
     * Preserves routing/disabledProviders/providerPriority overrides and never touches global state.
     */
    setSessionArchitectureOverride(sessionIdInput: string, architectureInput?: ArchitectureState | null): HubState;
    getConfigs(): {
        providers: ProvidersConfigFile;
        tiers: TiersConfigFile;
        compaction: ContextCompactionConfig;
    };
    getCompactionConfig(): ContextCompactionConfig;
    setCompactionConfig(patch: Partial<ContextCompactionConfig>): ContextCompactionConfig;
    getVisibleProviders(): VisibleProviderSummary[];
    /** Contract UI v3.6 §2 — refresh CLI readiness after login/re-probe. */
    setCliReady(ready: boolean): boolean;
    getPublicSnapshot(deepseekStats?: unknown, priorityOptions?: {
        memoryScorer?: MemoryCandidateScorer;
        sessionId?: string;
        now?: number;
    }): HubPublicSnapshot;
    setRouting(patch: Partial<Omit<HubState['routing'], 'lockedTarget'>> & {
        lockedTarget?: string | null;
        temporaryBoosts?: TemporaryPriorityBoost[];
    }): HubState;
    /**
     * Set (or refresh) a temporary additive priority boost for a provider.
     * Scoped to one session when `sessionId` is given, otherwise global routing.
     */
    setTemporaryBoost(input: {
        providerId: string;
        level?: 'high' | 'max';
        boost?: number;
        ttlMs?: number;
        reason?: string;
        sessionId?: string;
        now?: number;
    }): TemporaryPriorityBoost[];
    /**
     * Clear temporary boosts for `providerId` (all boosts when omitted), prune expired
     * entries, and drop the property when nothing remains. Scoped to session or global.
     */
    clearTemporaryBoost(providerId?: string, sessionId?: string, now?: number): TemporaryPriorityBoost[];
    /** Single source of truth for explicit lock/unlock: null/""/"auto" unlock and clear stale targets. */
    setLockedTarget(rawTarget: string | null | undefined): HubState;
    getWorkbuddyActiveSource(): WorkbuddySourceId;
    getWorkbuddySourceState(sourceId?: WorkbuddySourceId | string | null): WorkbuddySourceState;
    setWorkbuddyActiveSource(sourceId: string): HubState;
    setWorkbuddyConfig(patch: Partial<WorkbuddySourceState> & {
        sourceId?: string;
        providerId?: string;
        source?: string;
    }, sourceIdOrOptions?: string | {
        sourceId?: string;
        providerId?: string;
        source?: string;
        edition?: string;
        setActive?: boolean;
    }): HubState;
    setProviderSetting(providerId: string, patch: {
        selectedModel?: string;
        thinkingLevel?: ThinkingLevel;
        enabledFreeModels?: string[];
        modelWhitelist?: string[];
    }): HubState;
    setPinnedSlots(slots: string[]): HubState;
    setCapsuleMetric(metric: CapsuleMetricId | string): HubState;
    getLocalModelLifecycleConfig(): LocalModelIdleConfig;
    setLocalModelLifecycleConfig(patch: Partial<LocalModelIdleConfig> | Record<string, unknown>): HubState;
    getWebAccessConfig(): WebAccessConfig;
    setWebAccessConfig(patch: Partial<WebAccessConfig>): HubState;
    getAgentAutoTuneState(): AgentAutoTuneState;
    /** Local HUD-only mode setter (never exposed to Agent MCP/HTTP). */
    setAgentAutoTuneMode(mode: AgentAutoTuneMode): AgentAutoTuneState;
    private autoTuneBridge;
    proposeOrApplyAutoTune(input: {
        reason?: unknown;
        changes?: unknown;
        dryRun?: unknown;
    }): {
        ok: boolean;
        status: number;
        code?: string;
        error?: string;
        mode: AgentAutoTuneMode;
        outcome?: 'dry_run' | 'proposed' | 'applied';
        proposalId?: string;
        snapshotId?: string;
        summary?: string;
        changes?: AutoTuneChanges;
    };
    reviewAutoTuneProposal(proposalId: string, action: 'apply' | 'reject'): {
        ok: boolean;
        error?: string;
        snapshotId?: string;
        summary?: string;
    };
    rollbackAutoTune(snapshotId?: string): {
        ok: boolean;
        error?: string;
        restoredSnapshotId?: string;
    };
    setLocalModelStatusProvider(provider: (() => LocalModelLifecyclePublicSnapshot | undefined) | undefined): void;
    /** REQ-022 — switch main-agent architecture; Solo remembers the previous non-solo mode for one-click restore. */
    setArchitectureMode(modeInput?: AgentArchitectureMode | string | null, opts?: {
        restorePrevious?: boolean;
        customRule?: Record<string, unknown>;
        strictRestrictions?: boolean;
    }): HubState;
    /** REQ-022 — update the persisted Custom architecture rule without changing mode. */
    setCustomArchitectureRule(patch: Record<string, unknown> | Partial<CustomArchitectureRule>): HubState;
    /** REQ-023 — bounded peer-review policy switch (placeholder wired in Batch 1). */
    setPeerReviewPolicy(patch: Partial<PeerReviewPolicy> | Record<string, unknown>): HubState;
    /** REQ-015 MVP2+ — normalized MainAgent state (derived lazily when not yet persisted). */
    getMainAgentState(): MainAgentState;
    /** REQ-015 MVP2+ — public MainAgent view + takeover candidates + guard telemetry. */
    getMainAgentView(): MainAgentPublicSnapshot;
    /** REQ-015 MVP2+ — switch operating mode (direct | packet_only) and clamp return-token cap. */
    setMainAgentOperatingMode(modeInput: unknown, opts?: {
        maxReturnTokens?: number;
    }): {
        state: HubState;
        mainAgent: MainAgentPublicSnapshot;
    };
    /** REQ-015 MVP2+ — lossless promote/switch takeover with Solo/DeepSeek guards re-checked. */
    takeoverMainAgent(payload: unknown, opts?: {
        env?: NodeJS.ProcessEnv;
    }): {
        state: HubState;
        action: 'promote' | 'switch';
        handoff: MainAgentHandoffPackage;
        mainAgent: MainAgentPublicSnapshot;
    };
    /** Atomically update a provider's credential/endpoint, reload configs, and return the public snapshot. */
    updateProviderConfig(providerId: string, patch: UpdateProviderConfigInput): HubPublicSnapshot;
    /** Record a classified provider failure into the auto-recovering availability ledger. */
    recordProviderFailure(providerId: string, error: unknown, opts?: {
        fallbackKind?: string;
        retryAfterSec?: number;
        taskId?: string;
        modelId?: string;
    }): import('./types').ProviderAvailabilityRecord | null;
    /** Mark a provider available again (called on task success, login recovery, or recheck). */
    markProviderAvailable(providerId: string): boolean;
    /**
     * Learned per-provider concurrency cap (from `providerConcurrencyCaps`), if any.
     * Returns a sanitized integer >= 1, or undefined when no cap was ever learned.
     */
    getLearnedMaxConcurrency(providerId: string): number | undefined;
    /**
     * Record a concurrency-induced error for a provider using AIMD memory.
     * - Requires `currentConcurrency >= 2` (single-flight RPM 429s never shrink AIMD cap).
     * - Optional `debounceWindowMs` collapses burst 429s into a single reduction.
     * - When in `probing` state, rolls back cleanly to `preProbeCap` (no double penalty)
     *   and exponentially backs off the probe interval (60s -> 30m).
     */
    recordProviderConcurrencyError(providerId: string, currentConcurrency: number, reason?: string, options?: {
        debounceWindowMs?: number;
    }): number;
    /**
     * Record a successful run and advance AIMD recovery (`backed_off -> probing -> steady`).
     * Uses acquire-time `wasSaturated` stamping (or 60m error-free idle decay) so
     * lowered caps recover automatically instead of staying permanently pinned.
     */
    recordProviderConcurrencySuccess(providerId: string, options?: {
        wasSaturated?: boolean;
        physicalCap?: number;
    }): void;
    /** Acknowledge unavailable-provider HUD alerts (clears capsule badge + yellow banner, keeps provider detail notice). */
    acknowledgeProviderAlerts(providerIds?: string[]): {
        ok: true;
        acknowledged: number;
    };
    /** Re-evaluate a provider's local login/credit preflight and restore it if clear. */
    recheckProviderAvailability(providerId: string): {
        ok: true;
        providerId: string;
        available: boolean;
        record: import('./types').ProviderAvailabilityRecord | null;
    };
    /** Atomically append a new custom provider, reload configs, and return the public snapshot. */
    addProvider(input: AddProviderInput): HubPublicSnapshot;
    /**
     * Phase 2B — hard-delete a user-created provider and purge all of its references
     * from HubState. Built-in / custom_models / not-found ids are rejected with the
     * coded errors raised by `deleteProviderFromConfigFile` before any state mutation.
     */
    deleteProvider(providerId: string, opts?: DeleteProviderOptions): HubPublicSnapshot;
    /** Enable or disable a provider (globally or scoped to a single session per REQ-039). */
    setProviderDisabled(providerId: string, disabled: boolean, sessionIdInput?: string | null): HubState;
    /** REQ-055 — replace the user-defined low-privacy provider group (global list of provider IDs). */
    setLowPrivacyProviders(providerIds: unknown): HubState;
    /**
     * REQ-055 — one-click disable/enable all low-privacy providers for one session only.
     * Never touches global disabledProviders or other sessions; effective resolution unions
     * the session's disabled list with global lowPrivacyProviders while the flag is true.
     */
    setLowPrivacyDisabled(disabled: boolean, sessionIdInput: string): HubState;
    /** REQ-059 — Read per-session Swarm settings (defaults: enabled=false, exclusiveWrite=true, allowWorkerSpawn=false). */
    getSessionSwarmSettings(sessionIdInput?: string | null): {
        enabled: boolean;
        exclusiveWrite: boolean;
        allowWorkerSpawn: boolean;
    };
    /** REQ-059 — Update per-session Swarm toggle / policy switches (HUD / IPC only). */
    setSessionSwarmSettings(sessionIdInput: string | null | undefined, patch: {
        enabled?: boolean;
        exclusiveWrite?: boolean;
        allowWorkerSpawn?: boolean;
    }): HubState;
    /** REQ-059 — Return the most recently touched Swarm session id (in-memory). */
    getLastActiveSessionId(): string | null;
    /** REQ-059 — Return all session ids that currently have Swarm enabled. */
    getSwarmEnabledSessions(): string[];
    /** Update the user-defined subagent provider priority order and enabled flag (global or per-session REQ-039). */
    setProviderPriority(patch: Partial<ProviderPriorityConfig>, sessionIdInput?: string | null): HubState;
    /** Set or clear a per-subagent model override policy. */
    setSubagentOverride(subagentKey: string, policy: SubagentOverridePolicy | null): HubState;
    /** Set or clear a per-subagent default routing strategy. */
    setSubagentDefault(subagentKey: string, policy: SubagentDefaultPolicy | null): HubState;
    /**
     * Prune every expired cooldown (ISO string or legacy numeric timestamp).
     * Called automatically on startup and before every setCooldown write.
     * Returns the number of removed entries.
     */
    pruneExpiredCooldowns(nowMs?: number): number;
    setCooldown(nodeKey: string, entry: CooldownEntry): HubState;
    /** REQ-056 — clear all active cooldowns for a provider / IDE worker node keys. */
    clearCooldownsForProvider(providerId: string): boolean;
    clearExpiredCooldowns(): boolean;
    isCoolingDown(nodeKey: string): boolean;
    updateQuota(snapshot: ProviderQuotaSnapshot): HubState;
    /** Contract UI v3.6 §2 — atomically sync live DeepSeek balance into state + quotas. */
    syncDeepseekBalance(balanceCny: number | null, patch?: Partial<ProviderQuotaSnapshot>): HubState;
    upsertTask(task: TaskSnapshot): HubState;
    findTask(taskId: string): TaskSnapshot | undefined;
    appendTaskLog(taskId: string, line: string): void;
    emitFlash(event: Omit<HubFlashEvent, 'timestamp'>): HubFlashEvent;
    /** Reload config files from disk into memory without emitting events. */
    private refreshConfigs;
    reloadConfigs(): void;
    onStateChange(fn: (snapshot: HubPublicSnapshot) => void): () => void;
    onSchemaDirty(fn: (reason: string, snapshot: HubPublicSnapshot) => void): () => void;
    onFlash(fn: (event: HubFlashEvent) => void): () => void;
    dispose(): void;
}
/** Read runtime.json safely (returns null if missing, symlink, or invalid). */
export declare function readRuntimeFile(hubDir: string): HubRuntimeInfo | null;
/** Atomically write runtime.json (mode 0o600). Rejects symlinked targets. */
export declare function writeRuntimeFile(hubDir: string, info: HubRuntimeInfo): string;
/** Remove runtime.json only when it belongs to `instance` (or when no instance is given). */
export declare function removeRuntimeFile(hubDir: string, instance?: string): void;
export { createDefaultProvidersConfig, createDefaultTiersConfig } from './config';
export { isProviderDisabled } from './types';
export { MAIN_AGENT_STATE_VERSION, DEFAULT_MAIN_AGENT_MAX_RETURN_TOKENS, MAIN_AGENT_MIN_RETURN_TOKENS, MAIN_AGENT_MAX_RETURN_TOKENS, normalizeMainAgentMaxTokens, normalizeMainAgentOperatingMode, normalizeMainAgentPath, mainAgentOwnerKey, createDefaultMainAgentPermissions, createDefaultMainAgentState, deriveDefaultMainAgentState, normalizeMainAgentState, collectMainAgentSelectedModels, listMainAgentCandidates, buildMainAgentView, evaluateMainAgentPermissions, parseMainAgentTakeoverRequest, planMainAgentTakeover, assertMainAgentPacketDispatchAllowed, buildMainAgentCompactReturn, } from './state/mainAgentState';
export { getWorkbuddySourceState } from './state/workbuddyState';
export { MAX_PINNED_SLOTS } from './state/taskHistoryState';
export { cooldownUntilMs, isCooldownActive, pruneExpiredCooldownsFromState, } from './state/cooldownState';
//# sourceMappingURL=stateStore.d.ts.map