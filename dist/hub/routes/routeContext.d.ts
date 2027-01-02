/**
 * Shared HTTP route helpers: response writers, request body parsing, auth checks,
 * snapshot enrichment, orchestrator service cache, and SSE event handling helpers.
 */
import * as http from 'node:http';
import { NativeQuotaLedger } from '../nativeQuotaLedger';
import type { HubStateStore } from '../stateStore';
import type { WorkbuddyModelsManager } from '../workbuddyModels';
import type { OrchestratorSummary, ProviderTelemetryStats } from '../telemetry';
import type { AnalyticsRange, HubPublicSnapshot } from '../types';
import { type HudVisualStateTracker } from '../hudVisualState';
import { type ReadinessAlert, type ReadinessAlertsSummary } from '../observability/readinessAlerts';
import { type NodeCircuitBreakerSnapshot } from '../state/circuitBreaker';
import { type PromptCacheSnapshot } from '../quota/cacheMetrics';
import { type WorkbuddySourceId } from '../workbuddyProfiles';
import { type ContextCompactionConfig } from '../contextCompactor';
import { type SubagentReport } from '../contractV1';
import { AutoModeController } from '../autoMode';
import { type VerificationResult } from '../verify';
import type { OrchestratorService } from '../orchestrator/adapters';
import type { HubRoutesOptions } from '../httpRoutes';
export type { HubRoutesOptions };
export interface HubRouteContext {
    req: http.IncomingMessage;
    res: http.ServerResponse;
    options: HubRoutesOptions;
    url: URL;
    pathname: string;
    method: string;
}
/** Validate same-origin UI exceptions and the Bearer token. Returns false when a response was sent. */
export declare function authorizeHubRequest(req: http.IncomingMessage, res: http.ServerResponse, options: HubRoutesOptions, pathname: string): boolean;
/** Map an unexpected POST route failure to the documented structured HTTP response. */
export declare function sendUnhandledPostRouteError(res: http.ServerResponse, error: unknown): void;
export declare const MAX_BODY_BYTES: number;
export declare const HEARTBEAT_MS = 25000;
export declare const MAX_SSE_BUFFERED_BYTES = 262144;
export declare const ANALYTICS_RANGES: readonly AnalyticsRange[];
export declare const TELEMETRY_PHASES: readonly string[];
export declare function safeEqual(a: string, b: string): boolean;
export declare function sendJson(res: http.ServerResponse, status: number, body: unknown): void;
export declare function sendHtml(res: http.ServerResponse, status: number, html: string): void;
export declare const ORCHESTRATOR_STATUS_BY_CODE: Record<string, number>;
export declare function orchestratorHttpStatus(error: unknown): number;
export declare function sendOrchestratorRouteError(res: http.ServerResponse, error: unknown): void;
/** REQ-054 — map ProviderGroupSchedulerError to its status/code/details without leaking internals. */
export declare function sendGroupSchedulerError(res: http.ServerResponse, error: unknown): boolean;
/**
 * One service per task manager. The options object is rebuilt for every request, so keying by it
 * would give each request a service that knows nothing about runs started by an earlier one.
 */
export declare const lazyOrchestratorServices: WeakMap<object, {
    service: OrchestratorService;
    options: HubRoutesOptions;
}>;
export declare function getOrchestratorService(options: HubRoutesOptions): OrchestratorService;
export declare const VERIFY_NOTHING_CHANGED: {
    readonly status: "skipped";
    readonly message: "The worker changed no files, so there was nothing to verify.";
};
export declare function verificationHeadline(result: VerificationResult): string;
/**
 * Prepare the verification of one delegated task. Its state is kept on the task
 * as well, for a caller that stopped waiting and polls get_task_status.
 */
export declare function trackDelegatedChanges(options: HubRoutesOptions, dir: string): Promise<((taskId: string) => Promise<VerificationResult | null>) | null>;
export declare function withFailedVerification(report: SubagentReport, result: VerificationResult): SubagentReport;
/** Keyed by store: the options object is rebuilt for every request, and the counts must outlive it. */
export declare const autoModeControllers: WeakMap<HubStateStore, AutoModeController>;
export declare function getAutoMode(options: HubRoutesOptions): AutoModeController;
export declare function isSameOriginLoopback(origin: string | undefined, host: string | undefined): boolean;
export declare function readJsonBody(req: http.IncomingMessage, signal: AbortSignal): Promise<Record<string, unknown>>;
export declare function str(value: unknown): string | undefined;
export declare function strArray(value: unknown): string[] | undefined;
export declare function pickWorkbuddyDriver(options: HubRoutesOptions, sourceId: WorkbuddySourceId): import("../quota").OAuthCreditsQuota;
export declare function pickWorkbuddyModelsManager(options: HubRoutesOptions, sourceId: WorkbuddySourceId): WorkbuddyModelsManager | undefined;
export declare function getActiveWorkbuddySource(options: HubRoutesOptions): WorkbuddySourceId;
export declare function resolveWorkbuddyRequestSource(options: HubRoutesOptions, body: Record<string, unknown> | undefined, url: URL): {
    sourceId: WorkbuddySourceId;
    explicit: boolean;
};
export declare function workbuddySourceMeta(sourceId: WorkbuddySourceId): {
    sourceId: "workbuddy-cn" | "workbuddy-intl";
    source: "workbuddy-cn" | "workbuddy-intl";
    edition: "cn" | "intl";
};
export declare function resolveCompactionConfig(options: HubRoutesOptions): ContextCompactionConfig;
/**
 * Phase 3 resilience projection surfaced on the public snapshot (optional —
 * every field degrades to empty when no telemetry is available yet).
 */
export interface HubResilienceSnapshot {
    circuitBreaker: NodeCircuitBreakerSnapshot;
    promptCache: PromptCacheSnapshot;
    alerts: ReadinessAlert[];
    summary: ReadinessAlertsSummary;
}
export type HubPublicSnapshotWithOrchestrator = HubPublicSnapshot & {
    orchestratorSummary?: OrchestratorSummary;
    resilience?: HubResilienceSnapshot;
};
/**
 * Build the Phase 3 resilience projection (circuit breaker + prompt-cache
 * savings + readiness alerts + summary). Best-effort by construction: any
 * failure while reading a tracker collapses this to `undefined` so the snapshot
 * contract never breaks.
 */
export declare function buildResilienceSnapshot(state: HubPublicSnapshot['state'] | undefined, providerStats: Record<string, ProviderTelemetryStats> | undefined, at: number, authInputs?: {
    providerCheckins?: HubPublicSnapshot['providerCheckins'];
    workbuddySources?: HubPublicSnapshot['workbuddySources'];
}): HubResilienceSnapshot | undefined;
/**
 * Merge telemetry + HUD visual telemetry into a public snapshot
 * (Contract v2 §1, §5; Contract UI v3.2 §3).
 */
export declare function enrichSnapshot(snapshot: HubPublicSnapshot, options: HubRoutesOptions, tracker?: HudVisualStateTracker): HubPublicSnapshotWithOrchestrator;
/**
 * REQ-029 — resolve an optional conversation/session scope from body, headers, or query.
 * `provided` is true when a non-empty value was supplied; `sessionId` is null when invalid.
 */
export declare function extractSessionIdFromRequest(req: http.IncomingMessage, url: URL, body?: Record<string, unknown>): {
    provided: boolean;
    sessionId: string | null;
};
/**
 * Handle a `/_hub/*` request. Returns `true` when the request was handled,
 * `false` when the path is not a hub route (caller should continue).
 */
export declare const harnessLedgerCache: Map<string, NativeQuotaLedger>;
export declare function harnessHubDir(options: HubRoutesOptions): string;
export declare function getHarnessLedger(options: HubRoutesOptions): NativeQuotaLedger;
export declare const readBody: typeof readJsonBody;
//# sourceMappingURL=routeContext.d.ts.map