/**
 * Contract UI v1 §1.1–1.3 / §2 — redesigned Overview panel.
 * Contract UI v2 §5 — compact Global Analytics launcher card.
 *
 * Pure string renderer (no DOM access). Only relative imports allowed.
 */
import { type AnalyticsMetric, type AnalyticsRange, type AnalyticsSeries, type AgentArchitectureMode, type NonSoloArchitectureMode, type CapsuleMetricId, type HudMetricRange, type HudFreeAuthSession, type HudVisualTelemetry, type HubPublicSnapshot, type Stats, type SubagentConfig, type VisibleProviderSummary, createDefaultHudCustomRule } from './types';
import { type HudScopeMode } from './sessionBinding';
export interface ProviderCardDeps {
    stats: Stats | null;
    snapshot: HubPublicSnapshot | null;
    subagentConfig: SubagentConfig | null;
    now: number;
    selectedProviderId: string;
    analyticsSeries?: AnalyticsSeries | null;
    analyticsRange?: AnalyticsRange;
    analyticsMetric?: AnalyticsMetric;
    analyticsLoading?: boolean;
    statsExpanded?: boolean;
    /** Contract UI v3.4 §3.2 — selected cumulative stats range (Today | Yesterday | 7D | 30D). */
    metricRange?: HudMetricRange;
    iconUrls?: Map<string, string> | Record<string, string | null>;
    taskDrawerHtml?: string;
    visualState?: HudVisualTelemetry;
    addProviderOpen?: boolean;
    addProviderKind?: 'api' | 'local' | 'ide';
    addProviderDraft?: {
        name?: string;
        baseUrl?: string;
        defaultModel?: string;
        apiKey?: string;
    };
    addProviderApiFormat?: string;
    addProviderDiscoveredModels?: Array<{
        id: string;
        context_window?: number;
        is_free?: boolean;
        price_per_1m_in?: number;
        price_per_1m_out?: number;
        price_currency?: string;
        price_raw_in?: number;
        price_raw_out?: number;
    }>;
    addProviderSelectedModels?: string[];
    addProviderFetching?: boolean;
    addProviderFetchError?: string;
    providerFetchStatus?: {
        providerId?: string;
        status: 'idle' | 'loading' | 'ok' | 'error';
        message?: string;
        count?: number;
    } | null;
    providerPricingStatus?: {
        providerId?: string;
        status: 'idle' | 'loading' | 'ok' | 'error';
        message?: string;
        stale?: boolean;
    } | null;
    providerPriceEditOpen?: boolean;
    providerPriceEditModelId?: string;
    providerContextMenu?: {
        providerId: string;
        source?: 'builtin' | 'custom_config' | 'custom_models';
        label?: string;
        isCli?: boolean;
        deletable?: boolean;
        confirmDelete?: boolean;
        x: number;
        y: number;
        runningTasks?: number;
    } | null;
    priorityModalOpen?: boolean;
    /** REQ-029 Slice 29-D — active host sessionId and HUD scope mode. */
    activeSessionId?: string | null;
    hudScopeMode?: HudScopeMode;
    /** REQ-035 — live search filter above provider list. */
    providerSearchQuery?: string;
    /** REQ-037 — one-click batch connection check state & failed-provider modal. */
    connectionCheckBusy?: boolean;
    connectionCheckModal?: {
        open: boolean;
        total: number;
        okCount: number;
        failures: Array<{
            providerId: string;
            label: string;
            reason: string;
        }>;
    } | null;
    /** REQ-036 Phase C — HUD multi-select provider group builder state. */
    groupSelectMode?: boolean;
    groupSelectedIds?: string[];
    groupDraftName?: string;
    groupProbeStatus?: Record<string, string>;
    /** REQ-046 — blacklist-mode provider group modal state. */
    groupModalOpen?: boolean;
    groupModalQuery?: string;
    groupBatchStatus?: string;
    /** REQ-054 — batch dispatch task input (one task per line) in the group modal. */
    groupDispatchTasks?: string;
    freeBatchStatus?: string;
    /** REQ-045 — per-provider one-click authorization status/message + busy provider. */
    providerAuthStatus?: Record<string, string>;
    providerAuthBusy?: string;
    /** REQ-052 — active free-provider auth session for the guided one-click modal. */
    freeAuthSession?: HudFreeAuthSession | null;
    /** REQ-055 — low-privacy toggle/group feedback text. */
    lowPrivacyStatus?: string;
    /** REQ-056 — TRAE IDE worker panel feedback/busy state. */
    traeWorkerBusy?: boolean;
    traeWorkerStatusText?: string;
    /** REQ-059 — Swarm modal visibility. */
    swarmModalOpen?: boolean;
}
export declare function parseHudFreeBatchKeys(rawText: string): {
    items: Array<{
        id: string;
        label: string;
        apiFormat: string;
        baseUrl: string;
        defaultModel: string;
        apiKey: string;
    }>;
    unmatched: string[];
};
/** REQ-035 / REQ-055 — 19 built-in free API provider blueprints (self-contained for HUD bundle). */
export declare const HUD_FREE_BLUEPRINTS: ReadonlyArray<{
    id: string;
    label: string;
    apiFormat: string;
    baseUrl: string;
    defaultModel: string;
}>;
/** Match an existing provider id to a free blueprint (aliases/normalized ids incl. opencode-go). */
export declare function hudProviderMatchesFreeBlueprint(blueprintId: string, providerId: string): boolean;
export type RoutingTierId = 'free_first' | 'cheap_workhorse';
/** Resolve the active routing tier (legacy `workbuddy_cli` maps to `cheap_workhorse`). */
export declare function activeRoutingTier(snapshot: HubPublicSnapshot | null): RoutingTierId | null;
/** REQ-059 — Resolve per-session Swarm settings from HubPublicSnapshot. */
export declare function resolveSessionSwarmSettings(snapshot: HubPublicSnapshot | null, sessionId?: string | null): {
    enabled: boolean;
    exclusiveWrite: boolean;
    allowWorkerSpawn: boolean;
};
/** Contract UI v3.3 §3.1 — 2-state sliding routing tier toggle (`Free First` ⇄ `Workhorse`) + REQ-059 Swarm toggle. */
export declare function renderRoutingStrip(snapshot: HubPublicSnapshot | null, sessionId?: string | null): string;
export type RoutingModeId = 'locked' | 'auto';
/** Resolve the active routing mode (`locked` vs `auto`) from hub state. */
export declare function activeRoutingMode(snapshot: HubPublicSnapshot | null): RoutingModeId;
/** Contract UI v3.5 §2.5 — 2-state sliding routing mode toggle (`Locked` ⇄ `Agent Auto`). */
export declare function renderRoutingModeToggle(snapshot: HubPublicSnapshot | null): string;
/** Contract UI v3.4 §3.2 — 4-stop cumulative metrics ranges. */
export declare const METRIC_RANGE_OPTIONS: ReadonlyArray<{
    id: HudMetricRange;
    label: string;
}>;
export declare function normalizeMetricRange(value: unknown): HudMetricRange;
/** Contract UI v3.4 §3.2 — 4-stop sliding range toggle (`Today` | `Yesterday` | `7D` | `30D`). */
export declare function renderMetricRangeSlider(active: HudMetricRange): string;
export interface MetricsCardOptions {
    providerId?: string;
    scope?: 'overview' | 'provider';
    activeRange?: HudMetricRange;
    expanded?: boolean;
    runTokens: number;
    runSub?: string;
    tokens: number;
    spendLabel: string;
}
/** Contract UI v3.4 §3.2 — unified range-slider metrics card with integrated Open Analytics. */
export declare function renderMetricsCard(opts: MetricsCardOptions): string;
export interface ArchitectureOption {
    id: AgentArchitectureMode;
    label: string;
    hint: string;
}
export declare const ARCHITECTURE_MODE_OPTIONS: ReadonlyArray<ArchitectureOption>;
export interface ActiveArchitectureView {
    mode: AgentArchitectureMode;
    previousNonSoloMode?: NonSoloArchitectureMode;
    customRule: ReturnType<typeof createDefaultHudCustomRule>;
    strictRestrictions: boolean;
}
export interface ArchitectureScopeOpts {
    activeSessionId?: string | null;
    hudScopeMode?: 'session' | 'global';
}
export declare function activeArchitectureState(snapshot: HubPublicSnapshot | null, opts?: ArchitectureScopeOpts): ActiveArchitectureView;
/** REQ-005 \u2014 prominent Solo shortcut: switches to Solo and one-click restores the previous non-solo mode. */
export declare function renderSoloShortcut(snapshot: HubPublicSnapshot | null, opts?: ArchitectureScopeOpts): string;
/** REQ-022 \u2014 collapsed structured Custom architecture rule editor. */
export declare function renderCustomArchitectureEditor(snapshot: HubPublicSnapshot | null, mode?: AgentArchitectureMode, opts?: ArchitectureScopeOpts): string;
/** REQ-023 \u2014 bounded peer-review toggle; disabled/greyed while Solo is active. */
export declare function renderPeerReviewRow(snapshot: HubPublicSnapshot | null, opts?: ArchitectureScopeOpts): string;
/** Auto mode only: this conversation's level and a switch to pin the other one. */
export declare function renderAutoLevelRow(snapshot: HubPublicSnapshot | null, opts?: ArchitectureScopeOpts): string;
export declare function renderUnavailableProvidersBanner(snapshot: HubPublicSnapshot | null, nowMs?: number): string;
export declare function renderArchitectureBar(snapshotOrDeps: {
    snapshot: HubPublicSnapshot | null;
    activeSessionId?: string | null;
    hudScopeMode?: HudScopeMode;
} | HubPublicSnapshot | null): string;
/** REQ-010 — compact BOSS · Gemini Lead status badge (read-only; zero new IPC). */
export declare function renderBossAdvisorBadge(snapshotOrDeps: {
    snapshot: HubPublicSnapshot | null;
    activeSessionId?: string | null;
    hudScopeMode?: HudScopeMode;
} | HubPublicSnapshot | null, opts?: ArchitectureScopeOpts): string;
/** REQ-010 — read-only BOSS manager inbox card (pending directives pushed by Gemini lead). */
export declare function renderBossManagerCard(snapshotOrDeps: {
    snapshot: HubPublicSnapshot | null;
    activeSessionId?: string | null;
    hudScopeMode?: HudScopeMode;
} | HubPublicSnapshot | null, opts?: ArchitectureScopeOpts): string;
/** REQ-015 MVP2+ — read-only MainAgent status strip (mode, owner, context budget, takeover candidates). */
export declare function renderMainAgentStatus(snapshotOrDeps: {
    snapshot: HubPublicSnapshot | null;
} | HubPublicSnapshot | null): string;
/** Fixed panel header: title, active/idle pill, top-right tok/s rate, routing toggle, refresh button. */
export declare function renderOverviewHeader(deps: ProviderCardDeps): string;
export declare function formatTokenSpeed(tps: number): string;
/** REQ-046 — collapsed provider entries shared by the group modal and default selection. */
export interface OverviewProviderGroupEntry {
    provider: VisibleProviderSummary;
    unifiedWorkbuddy?: boolean;
    unifiedWorkbuddySource?: string;
    unifiedFamily?: 'qoder' | 'trae';
}
/** REQ-046 — default blacklist-mode selection: healthy/enabled providers pre-checked. */
export declare function computeDefaultGroupSelection(snapshot: HubPublicSnapshot | null, providers: VisibleProviderSummary[], selectedProviderId?: string): string[];
/** REQ-046 — all visible provider ids in the group modal (unchecked = blacklisted/manual). */
export declare function computeAllGroupProviderIds(snapshot: HubPublicSnapshot | null, providers: VisibleProviderSummary[], selectedProviderId?: string): string[];
/** Merge saved priority order with all visible providers (each provider once). */
export declare function mergeProviderPriorityOrder(providers: VisibleProviderSummary[], savedOrder?: string[]): VisibleProviderSummary[];
export declare const CAPSULE_METRIC_OPTIONS: ReadonlyArray<{
    id: CapsuleMetricId;
    label: string;
}>;
export declare function normalizeCapsuleMetric(value: unknown): CapsuleMetricId;
/** REQ-011 — compact single-line provider idle shutdown controls (Local / CLI / IDE, OFF at bottom of select). */
export declare function renderLocalModelIdleCard(snapshot: HubPublicSnapshot | null, _now?: number): string;
export declare function renderTraeWorkerPanel(deps: ProviderCardDeps): string;
/** REQ-059 — Swarm status & policy card placed right above the Task drawer. */
export declare function renderSwarmCard(deps: ProviderCardDeps): string;
/** REQ-059 — Scrollable Swarm List modal showing active/recent runs and what each subagent is doing. */
export declare function renderSwarmModal(deps: ProviderCardDeps): string;
/** Full Overview panel body (header is rendered separately by the popover). */
/**
 * Phase 3D — HUD lightweight resilience pill.
 *
 * Thin glue over `buildResilienceBadgeViewModel` + `renderResilienceBadgeHtml`:
 * it only maps the (already desensitized) hub snapshot fields onto the badge
 * input, so the view-model/render logic stays in `resilienceBadge.ts`.
 */
export declare function renderOverviewResilienceBadge(deps: ProviderCardDeps): string;
export declare function renderOverviewAuthAlertBanner(deps: ProviderCardDeps): string;
export declare function renderOverviewPanel(deps: ProviderCardDeps): string;
/** REQ-052 — pure renderer for the guided free-provider one-click auth modal. */
export declare function renderFreeAuthModal(deps: ProviderCardDeps): string;
/** Right-click context menu for provider rows/headers (rendered outside the panel shell). */
export declare function renderProviderContextMenu(deps: ProviderCardDeps): string;
//# sourceMappingURL=overviewPanel.d.ts.map