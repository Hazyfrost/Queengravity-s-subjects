/**
 * Shared HTTP route helpers: response writers, request body parsing, auth checks,
 * snapshot enrichment, orchestrator service cache, and SSE event handling helpers.
 */
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { normalizeHarnessPathname, readHarnessConfig } from '../harnessConfig';
import { NativeQuotaLedger, budgetFromHarnessConfig, defaultNativeLedgerPath } from '../nativeQuotaLedger';
import { executeNativeSubagent, type NativeRunRequest } from '../nativeSubagentExecutor';
import type { HubStateStore } from '../stateStore';
import type { AdvisorCoordinator } from '../bridges/advisorCoordinator';
import { normalizeLocalModelIdleConfig, type LocalModelLifecycleManager } from '../localModelLifecycle';
import type { TaskManager } from '../taskManager';
import type { QuotaManager } from '../quota';
import type { WorkbuddyModelsManager, WorkbuddyModelOverride } from '../workbuddyModels';
import type { WorkbuddyAuthService } from '../workbuddyAuthService';
import type { HubAnalyticsStore } from '../analytics';
import type { OrchestratorSummary, ProviderTelemetryStats, SubagentTelemetry } from '../telemetry';
import { applyDeepseekStatsFallback, buildProviderStats } from '../telemetry';
import type { AnalyticsRange, HubFlashEvent, HubPublicSnapshot, SessionArchitecturePatch, SessionRoutingPatch } from '../types';
import { normalizeSessionId, validateRoutingTargetInput } from '../types';
import type {
  AddProviderInput,
  UpdateProviderConfigInput,
} from '../config';
import {
  createHudVisualStateTracker,
  deriveHudVisualTelemetry,
  type HudVisualSignals,
  type HudVisualStateTracker,
  type HudVisualTelemetry,
} from '../hudVisualState';
import { normalizeFreeQuotaUnit } from '../workbuddyFreeQuota';
import { projectPublicWorkbuddyQuad } from '../quota/oauthCredits';
import {
  evaluateReadinessAlerts,
  type ReadinessAlert,
  type ReadinessAlertsSummary,
} from '../observability/readinessAlerts';
import { sharedNodeCircuitBreaker, type NodeCircuitBreakerSnapshot } from '../state/circuitBreaker';
import {
  sharedPromptCacheTracker,
  type PromptCacheSnapshot,
} from '../quota/cacheMetrics';
import { sharedAdaptiveRateLimiter } from '../quota/rateLimit';
import { checkinWorkbuddySource } from '../workbuddyCheckin';
import {
  buildQoderTraeCliProbeEnv,
  probeQoderTraeCliModels,
  qoderTraeFamilyOf,
} from '../drivers/qoderTraeCli';
import {
  buildSafePoolSummary,
  FREE_PROVIDER_BLUEPRINTS,
  parseBatchProviderImport,
  type BatchImportRow,
} from '../freeProviderCatalog';
import { ProviderGroupManager } from '../providerGroups';
import { ProviderGroupSchedulerError, type GroupDispatchRequest } from '../providerGroupScheduler';
import type { WorkbuddyCheckinScheduler } from '../workbuddyCheckinScheduler';
import type { ProviderCheckinScheduler } from '../providers/providerCheckinScheduler';
import { buildProviderCheckinSnapshot } from '../providers/providerCheckinSnapshot';
import { parseProviderId, type ProviderRegistry } from '../providers/types';
import { deleteProviderForHub } from '../providerDelete';
import { buildHubHealthReport } from '../autoTune';
import {
  buildFailureDiagnosticsReport,
  evaluateProviderPreflight,
} from '../providerAvailability';
import { discoverProviderModelsForHub } from '../providerDiscovery';
import type { FreeProviderAuthManager } from '../freeProviderAuth';
import { autoRefreshProviderPricingForHub, refreshProviderPricingForHub } from '../providerPricing';
import type { PricingCatalog } from '../pricingCatalog';
import {
  WORKBUDDY_SOURCE_CN,
  WORKBUDDY_SOURCE_INTL,
  WORKBUDDY_SOURCE_IDS,
  editionForSourceId,
  getWorkbuddyProfileDir,
  labelForWorkbuddySource,
  normalizeWorkbuddySourceId,
  isWorkbuddyAuthLoggedIn,
  normalizeWorkbuddyAuthInfo,
  reconcileWorkbuddyAuthForProfile,
  type WorkbuddySourceId,
} from '../workbuddyProfiles';
import {
  DEFAULT_RESET_TIMEZONE_CN,
  DEFAULT_RESET_TIMEZONE_INTL,
  normalizeResetTimezone,
} from '../timezone';
import {
  createDefaultCompactionConfig,
  sanitizeZeroBodyPayload,
  type ContextCompactionConfig,
  type ContextMessage,
} from '../contextCompactor';
import {
  CONTRACT_VERSION,
  validateTaskPacket,
  ContractViolationError,
  isSoloModeActive,
  resolveArchitecturePolicy,
  buildDispatchEnvelope,
  buildSubagentReport,
  buildSubagentReportFromTaskResult,
  acceptSubagentReport,
  classifyContractFailure,
  type SubagentReport,
} from '../contractV1';
import { assertMainAgentPacketDispatchAllowed, buildMainAgentCompactReturn } from '../stateStore';
import { AutoModeController, countDagWriteTasks } from '../autoMode';
import { ProjectVerifier, VERIFY_NOT_CONFIGURED, type VerificationResult } from '../verify';
import { SwarmError } from '../swarm/types';
import {
  fanOutAndReduce,
  FileAnalysisRoutingError,
  type FileAnalysisRequest,
  type FileAnalysisFanoutDeps,
} from '../fileAnalysisRouter';

import { ProviderAccountError, parseProviderAccountKey, toProviderAccountPublic } from '../providers/accounts';
import type {
  OrchestratorService,
  CreateOrchestratorRunInput,
  OrchestratorCheckpointSaveInput,
} from '../orchestrator/adapters';
import { createOrchestratorService } from '../orchestrator/adapters';
import type { WorkbuddyProfileLock } from '../workspaceLock';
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
export function authorizeHubRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  options: HubRoutesOptions,
  pathname: string,
): boolean {
  if (req.headers.origin !== undefined) {
    const allowSameOriginUiFetch =
      (pathname === '/_hub/ui' || pathname.startsWith('/_hub/workbuddy/free-quota')) &&
      isSameOriginLoopback(req.headers.origin, req.headers.host);
    if (!allowSameOriginUiFetch) {
      sendJson(res, 403, { ok: false, error: 'origin_not_allowed' });
      return false;
    }
  }
  const auth = req.headers.authorization ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(auth);
  if (!match || !safeEqual(match[1], options.token)) {
    sendJson(res, 401, { ok: false, error: 'unauthorized' });
    return false;
  }
  return true;
}

/** Map an unexpected POST route failure to the documented structured HTTP response. */
export function sendUnhandledPostRouteError(res: http.ServerResponse, error: unknown): void {
        const message = error instanceof Error ? error.message : 'internal_error';
        const code = (error as { code?: string }).code;
        const status = (error as { status?: number }).status;
        const rawDetails = (error as { details?: unknown }).details;
        const details =
          rawDetails && typeof rawDetails === 'object' && !Array.isArray(rawDetails)
            ? (rawDetails as Record<string, unknown>)
            : {};
        const statusByCode: Record<string, number> = {
          CLI_NOT_CONFIGURED: 409,
          SOLO_MODE_ACTIVE: 409,
          ARCHITECTURE_MODE_BLOCKED: 409,
          BOSS_IMPLEMENTATION_FORBIDDEN: 409,
          BOSS_PACKET_REQUIRED: 400,
          NO_CANDIDATES: 422,
          POLICY_DISABLED: 422,
          WEB_ACCESS_DISABLED: 403,
          CONTEXT_TOO_LARGE: 422,
          ARCHITECTURE_TIER_NOT_ALLOWED: 422,
          ARCHITECTURE_MAX_TURNS_EXCEEDED: 422,
          MAX_TURNS_EXCEEDED: 422,
          APPROVAL_REQUIRED: 422,
          ADVISOR_NOT_INITIALIZED: 409,
          ADVISOR_UNAVAILABLE: 503,
          WORKSPACE_CONFLICT: 409,
          INVALID_WORKSPACE: 400,
          SESSION_REQUIRED: 400,
          INVALID_SESSION: 400,
          SESSION_OUT_OF_SCOPE: 403,
          LEAD_SCOPE_NOT_FOUND: 409,
          SESSION_SCOPE_CONFLICT: 409,
          MANAGER_ITEM_NOT_FOUND: 404,
          MANAGER_ITEM_DUPLICATE: 409,
          MANAGER_ITEM_CLAIMED: 409,
          MANAGER_ITEM_TERMINAL: 409,
          MANAGER_ITEM_NOT_CLAIMED: 409,
          REPORT_DELIVERY_FAILED: 502,
          FACTS_PUSH_FAILED: 502,
          INVALID_DIRECTIVE: 400,
          INVALID_REPORT_STATUS: 400,
          INVALID_REPORT_SUMMARY: 400,
          INVALID_PATHS: 400,
          FORBIDDEN_PATH: 400,
          PLAN_MODE_WRITE_FORBIDDEN: 409,
          WRITE_DOMAIN_VIOLATION: 403,
          ALLOWED_PATHS_VIOLATION: 403,
          INVALID_CONFIG: 400,
          INVALID_SELECTORS: 400,
          LAUNCH_FAILED: 500,
          BRIDGE_UNAVAILABLE: 503,
          CDP_UNAVAILABLE: 503,
          TARGET_NOT_FOUND: 503,
          DISPATCH_FAILED: 502,
          TASK_FAILED: 502,
          TASK_BLOCKED: 502,
          QUOTA_EXHAUSTED: 429,
          RATE_LIMITED: 429,
          COOLDOWN: 429,
          TIMEOUT: 504,
          ...ORCHESTRATOR_STATUS_BY_CODE,
        };
        const mappedStatus =
          typeof code === 'string'
            ? (statusByCode[code] ?? (code.startsWith('ORCH_') ? 400 : undefined))
            : undefined;
        const errObj = error as Record<string, unknown>;
        const rawCode = typeof code === 'string' ? code : '';
        const fallbackStatus =
          typeof errObj.statusCode === 'number'
            ? errObj.statusCode
            : typeof details.status === 'number'
              ? details.status
              : typeof details.statusCode === 'number'
                ? details.statusCode
                : undefined;
        const rawUpstream = details.upstream_status ?? errObj.upstream_status;
        const upstreamStatus =
          typeof rawUpstream === 'number'
            ? rawUpstream
            : typeof rawUpstream === 'string' && rawUpstream.trim() !== '' && Number.isFinite(Number(rawUpstream))
              ? Number(rawUpstream)
              : undefined;
        const effectiveUpstream =
          upstreamStatus ??
          ((rawCode === 'http' || rawCode === 'rate_limit') && (typeof status === 'number' || typeof fallbackStatus === 'number')
            ? (status ?? fallbackStatus)
            : undefined);
        const isUpstream =
          rawCode.startsWith('UPSTREAM_') ||
          rawCode === 'CLI_FAILED' ||
          ((rawCode === 'http' || rawCode === 'rate_limit') && typeof effectiveUpstream === 'number') ||
          typeof upstreamStatus === 'number';
        const normalizedCode =
          rawCode === 'http' && typeof effectiveUpstream === 'number'
            ? `UPSTREAM_HTTP_${effectiveUpstream}`
            : rawCode;
        const httpStatus = isUpstream
          ? effectiveUpstream === 429 ||
            effectiveUpstream === 503 ||
            /rate_limit|RATE_LIMITED_429|quota|quota_exhausted|timeout|TIMEOUT/.test(normalizedCode)
            ? 503
            : 502
          : mappedStatus ?? (typeof status === 'number' && status >= 400 && status < 500 ? status : 500);
        const pickField = (key: string) => details[key] ?? errObj[key];
        const hint = pickField('hint');
        sendJson(res, httpStatus, {
          ...details,
          ok: false,
          error: message,
          ...(normalizedCode ? { code: normalizedCode } : {}),
          ...(isUpstream
            ? {
                failure_kind: 'api/network',
                ...(typeof effectiveUpstream === 'number' ? { upstream_status: effectiveUpstream } : {}),
                ...(pickField('failed_candidate') !== undefined
                  ? { failed_candidate: pickField('failed_candidate') }
                  : {}),
                ...(pickField('tried_candidates') !== undefined
                  ? { tried_candidates: pickField('tried_candidates') }
                  : {}),
                ...(pickField('available_providers') !== undefined
                  ? { available_providers: pickField('available_providers') }
                  : {}),
                hint:
                  typeof hint === 'string' && hint.trim()
                    ? hint
                    : 'Upstream provider error; do not retry immediately; check cooldown/model or switch provider.',
              }
            : {}),
        });
}

export const MAX_BODY_BYTES = 512 * 1024;
export const HEARTBEAT_MS = 25_000;
export const MAX_SSE_BUFFERED_BYTES = 262_144;
export const ANALYTICS_RANGES: readonly AnalyticsRange[] = ['hour', 'week', 'month', 'year'];
export const TELEMETRY_PHASES: readonly string[] = ['start', 'end', 'error'];

export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(payload);
}

export function sendHtml(res: http.ServerResponse, status: number, html: string): void {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'x-frame-options': 'DENY',
    'content-security-policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
  });
  res.end(html);
}

export const ORCHESTRATOR_STATUS_BY_CODE: Record<string, number> = {
  SOLO_MODE_ACTIVE: 409,
  ARCHITECTURE_MODE_BLOCKED: 409,
  ORCH_RUN_EXISTS: 409,
  ORCH_RUN_NOT_ACTIVE: 409,
  ORCH_RUN_NOT_FOUND: 404,
  ORCH_TASK_NOT_FOUND: 404,
  ORCH_TIER_POOL_EXHAUSTED: 422,
  TIER_POOL_EXHAUSTED: 422,
};

export function orchestratorHttpStatus(error: unknown): number {
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === 'number' && status >= 400 && status < 600) return status;
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string') {
    if (ORCHESTRATOR_STATUS_BY_CODE[code]) return ORCHESTRATOR_STATUS_BY_CODE[code];
    if (code.startsWith('ORCH_')) return 400;
  }
  return 500;
}

export function sendOrchestratorRouteError(res: http.ServerResponse, error: unknown): void {
  const message = error instanceof Error ? error.message : 'internal_error';
  const code = (error as { code?: unknown } | null)?.code;
  const rawDetails = (error as { details?: unknown } | null)?.details;
  const details =
    rawDetails && typeof rawDetails === 'object' && !Array.isArray(rawDetails)
      ? (rawDetails as Record<string, unknown>)
      : {};
  sendJson(res, orchestratorHttpStatus(error), {
    ...details,
    ok: false,
    error: message,
    ...(typeof code === 'string' && code ? { code } : {}),
  });
}

/** REQ-054 — map ProviderGroupSchedulerError to its status/code/details without leaking internals. */
export function sendGroupSchedulerError(res: http.ServerResponse, error: unknown): boolean {
  if (!(error instanceof ProviderGroupSchedulerError)) return false;
  sendJson(res, error.status, {
    ...(error.details ?? {}),
    ok: false,
    error: error.code,
    code: error.code,
    message: error.message,
  });
  return true;
}

/**
 * One service per task manager. The options object is rebuilt for every request, so keying by it
 * would give each request a service that knows nothing about runs started by an earlier one.
 */
export const lazyOrchestratorServices = new WeakMap<object, { service: OrchestratorService; options: HubRoutesOptions }>();

export function getOrchestratorService(options: HubRoutesOptions): OrchestratorService {
  if (options.orchestrator) return options.orchestrator;
  const known = lazyOrchestratorServices.get(options.tasks);
  if (known) {
    known.options = options;
    return known.service;
  }
  const entry = { options } as { service: OrchestratorService; options: HubRoutesOptions };
  entry.service = createOrchestratorService({
    store: options.store,
    tasks: options.tasks,
    hubDir: options.hubDir,
    profileLock: options.profileLock,
    // The CLI can be re-probed while the Hub runs.
    cliReady: () => entry.options.cliReady,
    now: options.now,
    telemetry: options.telemetry,
    ...(options.providerAccounts ? { providerAccounts: options.providerAccounts } : {}),
    ...(options.providerCheckinScheduler
      ? {
          providerCheckins: () =>
            buildProviderCheckinSnapshot({
              providerCheckinScheduler: entry.options.providerCheckinScheduler,
              providerRegistry: entry.options.providerRegistry,
              providerAccounts: entry.options.providerAccounts,
            }).providerCheckins,
        }
      : {}),
    ...(options.allowDeepseekWorker === true ? { allowDeepseekWorker: true } : {}),
    ...(options.accountKeysByProvider ? { accountKeysByProvider: options.accountKeysByProvider } : {}),
    ...(options.routerMemory ? { routerMemory: options.routerMemory } : {}),
  });
  lazyOrchestratorServices.set(options.tasks, entry);
  return entry.service;
}

export const VERIFY_NOTHING_CHANGED = { status: 'skipped', message: 'The worker changed no files, so there was nothing to verify.' } as const;

export function verificationHeadline(result: VerificationResult): string {
  if (result.status === 'passed') return `[Hub verification passed] ${result.command}`;
  return `[Hub verification ${result.status.toUpperCase()}] This task is NOT done. ${result.command}: ${result.message}`;
}

/**
 * Prepare the verification of one delegated task. Its state is kept on the task
 * as well, for a caller that stopped waiting and polls get_task_status.
 */
export async function trackDelegatedChanges(
  options: HubRoutesOptions,
  dir: string,
): Promise<((taskId: string) => Promise<VerificationResult | null>) | null> {
  const verify = await new ProjectVerifier(options.hubDir).track(dir);
  if (!verify) return null;
  return async (taskId) => {
    const result = await verify(() => options.tasks.setTaskVerification?.(taskId, { status: 'running' }));
    if (result) {
      const { status, command, message } = result;
      options.tasks.setTaskVerification?.(taskId, { status, command, message });
    }
    return result;
  };
}

export function withFailedVerification(report: SubagentReport, result: VerificationResult): SubagentReport {
  const failed = result.status === 'failed';
  return {
    ...report,
    status: report.status === 'needs_input' ? report.status : 'failed',
    failure: {
      code: `VERIFY_${result.status.toUpperCase()}`,
      kind: failed ? 'app-logic' : 'env/dep',
      terminal: false,
      retryable: failed,
    },
  };
}

/** Keyed by store: the options object is rebuilt for every request, and the counts must outlive it. */
export const autoModeControllers = new WeakMap<HubStateStore, AutoModeController>();

export function getAutoMode(options: HubRoutesOptions): AutoModeController {
  let controller = autoModeControllers.get(options.store);
  if (!controller) {
    controller = new AutoModeController({
      store: options.store,
      env: options.env,
      canDispatch: (sessionId) => {
        const circuitOpen =
          typeof options.tasks.getSessionCircuit === 'function' && options.tasks.getSessionCircuit(sessionId).open;
        if (circuitOpen) return false;
        return getOrchestratorService(options)
          .getCapabilities(sessionId)
          .workers.some((worker) => worker.routable && (worker.state === 'IDLE' || worker.state === 'BUSY'));
      },
    });
    autoModeControllers.set(options.store, controller);
  }
  return controller;
}

export function isSameOriginLoopback(origin: string | undefined, host: string | undefined): boolean {
  if (!origin || typeof host !== 'string') return false;
  if (!/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(host)) return false;
  return origin === `http://${host}` || origin === `https://${host}`;
}

export function readJsonBody(req: http.IncomingMessage, signal: AbortSignal): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const onAbort = () => reject(new Error('request aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        signal.removeEventListener('abort', onAbort);
        req.destroy();
        reject(new Error('payload too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      signal.removeEventListener('abort', onAbort);
      if (!chunks.length) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {});
      } catch {
        reject(new Error('invalid json'));
      }
    });
    req.on('error', (error) => {
      signal.removeEventListener('abort', onAbort);
      reject(error);
    });
  });
}

export function str(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

export function strArray(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : undefined;
}

export function pickWorkbuddyDriver(options: HubRoutesOptions, sourceId: WorkbuddySourceId) {
  const quota = options.quota as QuotaManager & {
    getOAuthCredits?: (selector?: WorkbuddySourceId | string) => QuotaManager['oauthCredits'];
  };
  if (quota && typeof quota.getOAuthCredits === 'function') {
    return quota.getOAuthCredits(sourceId);
  }
  return quota?.oauthCredits;
}

export function pickWorkbuddyModelsManager(
  options: HubRoutesOptions,
  sourceId: WorkbuddySourceId,
): WorkbuddyModelsManager | undefined {
  const bySource = options.workbuddyModelsBySource;
  if (bySource) return bySource[sourceId];
  return sourceId === WORKBUDDY_SOURCE_CN ? options.workbuddyModels : undefined;
}

export function getActiveWorkbuddySource(options: HubRoutesOptions): WorkbuddySourceId {
  try {
    const store = options.store as HubStateStore & {
      getWorkbuddyActiveSource?: () => WorkbuddySourceId | undefined;
    };
    const direct = normalizeWorkbuddySourceId(store.getWorkbuddyActiveSource?.());
    if (direct) return direct;
    const snapshot = options.store.getPublicSnapshot?.();
    return (
      normalizeWorkbuddySourceId(snapshot?.workbuddyActiveSource) ?? WORKBUDDY_SOURCE_CN
    );
  } catch {
    return WORKBUDDY_SOURCE_CN;
  }
}

export function resolveWorkbuddyRequestSource(
  options: HubRoutesOptions,
  body: Record<string, unknown> | undefined,
  url: URL,
): { sourceId: WorkbuddySourceId; explicit: boolean } {
  const candidates: unknown[] = [
    body?.sourceId,
    body?.providerId,
    body?.source,
    url.searchParams.get('sourceId'),
    url.searchParams.get('providerId'),
    url.searchParams.get('source'),
  ];
  for (const candidate of candidates) {
    const normalized = normalizeWorkbuddySourceId(candidate);
    if (normalized) return { sourceId: normalized, explicit: true };
  }
  return { sourceId: getActiveWorkbuddySource(options), explicit: false };
}

export function workbuddySourceMeta(sourceId: WorkbuddySourceId) {
  return { sourceId, source: sourceId, edition: editionForSourceId(sourceId) };
}

export function resolveCompactionConfig(options: HubRoutesOptions): ContextCompactionConfig {
  if (typeof options.getCompactionConfig === 'function') return options.getCompactionConfig();
  if (options.compaction) return options.compaction;
  const storeGetter = (options.store as unknown as { getCompactionConfig?: () => ContextCompactionConfig })
    .getCompactionConfig;
  if (typeof storeGetter === 'function') return storeGetter.call(options.store);
  return createDefaultCompactionConfig();
}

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
export function buildResilienceSnapshot(
  state: HubPublicSnapshot['state'] | undefined,
  providerStats: Record<string, ProviderTelemetryStats> | undefined,
  at: number,
  authInputs?: {
    providerCheckins?: HubPublicSnapshot['providerCheckins'];
    workbuddySources?: HubPublicSnapshot['workbuddySources'];
  },
): HubResilienceSnapshot | undefined {
  try {
    const circuitBreaker = sharedNodeCircuitBreaker.getSnapshot(at);
    const promptCache = sharedPromptCacheTracker.getSnapshot();
    const { alerts, summary } = evaluateReadinessAlerts({
      state: {
        quotas: state?.quotas,
        cooldowns: state?.cooldowns,
        disabledProviders: state?.disabledProviders,
      },
      circuitBreaker,
      providerTelemetry: providerStats,
      limiter: sharedAdaptiveRateLimiter,
      ...(authInputs?.providerCheckins ? { providerCheckins: authInputs.providerCheckins } : {}),
      ...(authInputs?.workbuddySources ? { workbuddySources: authInputs.workbuddySources } : {}),
      now: at,
    });
    return { circuitBreaker, promptCache, alerts, summary };
  } catch {
    return undefined;
  }
}

/**
 * Merge telemetry + HUD visual telemetry into a public snapshot
 * (Contract v2 §1, §5; Contract UI v3.2 §3).
 */
export function enrichSnapshot(
  snapshot: HubPublicSnapshot,
  options: HubRoutesOptions,
  tracker?: HudVisualStateTracker,
): HubPublicSnapshotWithOrchestrator {
  const at = options.now ? options.now() : Date.now();
  let enriched = snapshot;
  const telemetrySnapshot = options.telemetry?.getSnapshot(at);
  const dailyStats = options.analytics?.getProviderDailyStats(at);
  const deepseekStats = options.getDeepseekStats?.() ?? enriched.deepseekStats;
  if (telemetrySnapshot || dailyStats) {
    const baseStats = buildProviderStats(
      telemetrySnapshot?.providerStats,
      dailyStats,
      enriched.providers.map((provider) => provider.id),
    );
    const providerStats = applyDeepseekStatsFallback(baseStats, deepseekStats);
    enriched = {
      ...enriched,
      ...(telemetrySnapshot
        ? {
            activeSubagents: telemetrySnapshot.activeSubagents,
            errorAgentCount: telemetrySnapshot.errorAgentCount,
            tokensPerSec: telemetrySnapshot.tokensPerSec,
            ...(telemetrySnapshot.lastSessionTopBurn
              ? { lastSessionTopBurn: telemetrySnapshot.lastSessionTopBurn }
              : {}),
            ...(telemetrySnapshot.demiurgeMetrics
              ? { demiurgeMetrics: telemetrySnapshot.demiurgeMetrics }
              : {}),
          }
        : {}),
      providerStats,
    };
  }
  if (options.analytics) {
    const currencyByProvider: Record<string, string> = {};
    const quotas = enriched.state?.quotas;
    if (quotas && typeof quotas === 'object') {
      for (const [providerId, quotaSnapshot] of Object.entries(quotas)) {
        if (quotaSnapshot && typeof quotaSnapshot.currency === 'string' && quotaSnapshot.currency) {
          currencyByProvider[providerId] = quotaSnapshot.currency;
        }
      }
    }
    const windowStats = options.analytics.getWindowStats(at, {
      currencyByProvider,
      providerIds: (enriched.providers ?? []).map((provider) => provider.id),
      deepseekStats,
    });
    enriched = { ...enriched, windowStats };
  }
  const activeSource = normalizeWorkbuddySourceId(enriched.workbuddyActiveSource) ?? getActiveWorkbuddySource(options);
  const quadsBySource: Partial<Record<WorkbuddySourceId, unknown>> = {};
  const modelsBySourceSnapshot: Partial<Record<WorkbuddySourceId, unknown>> = {};
  let enrichedSources = enriched.workbuddySources;
  const shouldEnrichSources =
    Boolean(enrichedSources) || Boolean(options.workbuddyModelsBySource) || Boolean(options.hubDir);
  if (shouldEnrichSources) {
    const nextSources = { ...(enrichedSources ?? {}) } as Record<WorkbuddySourceId, any>;
    let nextState = enriched.state;
    let stateChanged = false;
    for (const sourceId of WORKBUDDY_SOURCE_IDS) {
      const existing = nextSources[sourceId] ?? {
        providerId: sourceId,
        label: labelForWorkbuddySource(sourceId),
        edition: editionForSourceId(sourceId),
        loggedIn: false,
        profileDir: options.hubDir ? getWorkbuddyProfileDir(options.hubDir, sourceId) : '',
        profileIsolated: true,
        resetTimezone:
          sourceId === WORKBUDDY_SOURCE_INTL
            ? DEFAULT_RESET_TIMEZONE_INTL
            : DEFAULT_RESET_TIMEZONE_CN,
        selectedModel: 'workbuddy-default',
      };
      const profileDir = existing.profileDir || (options.hubDir ? getWorkbuddyProfileDir(options.hubDir, sourceId) : '');
      const sourceState =
        nextState?.workbuddySources?.[sourceId] ??
        (sourceId === WORKBUDDY_SOURCE_CN ? nextState?.workbuddy : undefined);
      const existingAuth = existing.auth;
      const auth = existingAuth
        ? normalizeWorkbuddyAuthInfo(existingAuth)
        : reconcileWorkbuddyAuthForProfile(
            profileDir,
            sourceState?.auth,
            sourceState?.loggedIn ?? existing.loggedIn,
          );
      const loggedIn = isWorkbuddyAuthLoggedIn(auth.state);
      const persistedAuth = sourceState?.auth
        ? normalizeWorkbuddyAuthInfo(sourceState.auth)
        : undefined;
      const authDiffers =
        !persistedAuth ||
        persistedAuth.state !== auth.state ||
        persistedAuth.verifiedAt !== auth.verifiedAt ||
        persistedAuth.lastAuthError !== auth.lastAuthError ||
        persistedAuth.lastErrorCode !== auth.lastErrorCode;
      if (authDiffers) {
        try {
          options.store.setWorkbuddyConfig({ auth }, sourceId);
        } catch {
          /* best-effort persistence */
        }
      }
      existing.auth = auth;
      existing.loggedIn = loggedIn;
      const resetTimezone = normalizeResetTimezone(
        existing.resetTimezone ?? sourceState?.resetTimezone,
        sourceId === WORKBUDDY_SOURCE_INTL
          ? DEFAULT_RESET_TIMEZONE_INTL
          : DEFAULT_RESET_TIMEZONE_CN,
      );
      if (nextState && sourceState && (sourceState.loggedIn !== loggedIn || authDiffers)) {
        const updatedSource = { ...sourceState, loggedIn, auth };
        const prevSources = nextState.workbuddySources ?? {};
        nextState = {
          ...nextState,
          ...(sourceId === WORKBUDDY_SOURCE_CN ? { workbuddy: updatedSource } : {}),
          workbuddySources: {
            ...prevSources,
            [sourceId]: updatedSource,
          } as Record<WorkbuddySourceId, typeof updatedSource>,
        };
        stateChanged = true;
      }
      const driver = pickWorkbuddyDriver(options, sourceId);
      const manager = pickWorkbuddyModelsManager(options, sourceId);
      let quad: unknown;
      try {
        const discoveredQuad = driver?.getQuadState?.(at, { includeLedgerSeen: false });
        quad = discoveredQuad !== undefined ? projectPublicWorkbuddyQuad(discoveredQuad) : undefined;
        if (quad !== undefined) quadsBySource[sourceId] = quad;
      } catch {
        /* WorkBuddy quad telemetry is best-effort */
      }
      let modelsSnapshot: unknown;
      try {
        modelsSnapshot = manager?.getSnapshot(at);
        if (modelsSnapshot !== undefined) modelsBySourceSnapshot[sourceId] = modelsSnapshot;
      } catch {
        /* WorkBuddy models snapshot is best-effort */
      }
      let freeQuota: unknown;
      try {
        freeQuota = driver?.getFreeQuota?.();
      } catch {
        freeQuota = existing.freeQuota;
      }
      const quadObj = quad as { credentialHealth?: unknown } | undefined;
      const credentialHealth =
        quadObj?.credentialHealth ?? existing.credentialHealth ?? sourceState?.credentialHealth;
      nextSources[sourceId] = {
        ...existing,
        providerId: sourceId,
        label: existing.label ?? labelForWorkbuddySource(sourceId),
        edition: editionForSourceId(sourceId),
        auth,
        loggedIn,
        profileDir,
        profileIsolated: true,
        resetTimezone,
        selectedModel: sourceState?.selectedModel ?? existing.selectedModel,
        ...(quad !== undefined ? { quad } : {}),
        ...(modelsSnapshot !== undefined ? { models: modelsSnapshot } : {}),
        ...(freeQuota !== undefined
          ? { freeQuota }
          : existing.freeQuota !== undefined
            ? { freeQuota: existing.freeQuota }
            : {}),
        ...(credentialHealth !== undefined ? { credentialHealth } : {}),
      };
    }
    enrichedSources = nextSources as typeof enrichedSources;
    enriched = {
      ...enriched,
      ...(stateChanged ? { state: nextState } : {}),
      workbuddySources: enrichedSources,
      workbuddyActiveSource: activeSource,
    };
  }
  let workbuddyQuad =
    (quadsBySource[activeSource] as ReturnType<typeof options.quota.oauthCredits.getQuadState>) ??
    (quadsBySource[WORKBUDDY_SOURCE_CN] as ReturnType<typeof options.quota.oauthCredits.getQuadState>);
  if (workbuddyQuad === undefined) {
    try {
      const fallbackQuad = pickWorkbuddyDriver(options, activeSource)?.getQuadState(at, {
        includeLedgerSeen: false,
      });
      workbuddyQuad = fallbackQuad !== undefined ? projectPublicWorkbuddyQuad(fallbackQuad) : undefined;
    } catch {
      /* WorkBuddy quad telemetry is best-effort */
    }
  }
  let workbuddyModelsSnapshot =
    (modelsBySourceSnapshot[activeSource] as ReturnType<WorkbuddyModelsManager['getSnapshot']>) ??
    (modelsBySourceSnapshot[WORKBUDDY_SOURCE_CN] as ReturnType<WorkbuddyModelsManager['getSnapshot']>);
  if (workbuddyModelsSnapshot === undefined) {
    try {
      workbuddyModelsSnapshot = pickWorkbuddyModelsManager(options, activeSource)?.getSnapshot(at);
    } catch {
      /* WorkBuddy models snapshot is best-effort */
    }
  }
  if (options.checkinScheduler) {
    const checkinStates: NonNullable<HubPublicSnapshot['workbuddyCheckinStates']> = {};
    for (const rec of options.checkinScheduler.getRecords()) {
      checkinStates[rec.sourceId] = {
        sourceId: rec.sourceId,
        lastBizDate: rec.lastBizDate,
        status: rec.status,
        lastAttemptAt: rec.lastAttemptAt,
        nextRetryAt: rec.nextRetryAt,
        retryCountToday: rec.retryCountToday,
        lastErrorCode: rec.lastErrorCode,
        running: options.checkinScheduler.isRunning(rec.sourceId),
      };
    }
    enriched = { ...enriched, workbuddyCheckinStates: checkinStates };
  }
  if (options.providerCheckinScheduler || options.providerAccounts) {
    const providerCheckinProjection = buildProviderCheckinSnapshot({
      providerCheckinScheduler: options.providerCheckinScheduler,
      providerRegistry: options.providerRegistry,
      providerAccounts: options.providerAccounts,
    });
    enriched = {
      ...enriched,
      ...(providerCheckinProjection.providerCheckins
        ? { providerCheckins: providerCheckinProjection.providerCheckins }
        : {}),
      ...(providerCheckinProjection.providerAccounts
        ? { providerAccounts: providerCheckinProjection.providerAccounts }
        : {}),
    };
  }
  const hudSignals = options.getHudSignals ? options.getHudSignals(enriched, at) : undefined;
  const visualInput = {
    ...enriched,
    ...(hudSignals ? { hudSignals } : {}),
    ...(workbuddyQuad ? { workbuddyQuad } : {}),
    ...(workbuddyModelsSnapshot ? { workbuddyModels: workbuddyModelsSnapshot } : {}),
    ...(enrichedSources ? { workbuddySources: enrichedSources } : {}),
    workbuddyActiveSource: activeSource,
  };
  const activeTracker = tracker ?? options.visualTracker;
  const visualState: HudVisualTelemetry = activeTracker
    ? activeTracker.update(visualInput, at)
    : deriveHudVisualTelemetry(visualInput, at);
  const compaction = enriched.compaction ?? resolveCompactionConfig(options);
  let orchestratorSummary: OrchestratorSummary | undefined = telemetrySnapshot?.orchestratorSummary;
  try {
    const orchestratorService = options.orchestrator ?? lazyOrchestratorServices.get(options.tasks)?.service;
    if (orchestratorService && typeof orchestratorService.getSummary === 'function') {
      const candidate = orchestratorService.getSummary();
      if (candidate && candidate.totalRuns > 0 && Array.isArray(candidate.runs) && candidate.runs.length > 0) {
        orchestratorSummary = candidate;
      }
    }
  } catch {
    /* orchestrator summary must not break snapshots */
  }
  const resilience = buildResilienceSnapshot(enriched.state, telemetrySnapshot?.providerStats, at, {
    providerCheckins: enriched.providerCheckins,
    workbuddySources: enriched.workbuddySources,
  });
  return {
    ...enriched,
    compaction,
    ...(workbuddyQuad ? { workbuddyQuad } : {}),
    ...(workbuddyModelsSnapshot ? { workbuddyModels: workbuddyModelsSnapshot } : {}),
    ...(orchestratorSummary ? { orchestratorSummary } : {}),
    ...(resilience ? { resilience } : {}),
    ...(options.traeWorker ? { traeWorker: options.traeWorker.getPublicStatus() } : {}),
    visualState,
  };
}

/**
 * REQ-029 — resolve an optional conversation/session scope from body, headers, or query.
 * `provided` is true when a non-empty value was supplied; `sessionId` is null when invalid.
 */
export function extractSessionIdFromRequest(
  req: http.IncomingMessage,
  url: URL,
  body?: Record<string, unknown>,
): { provided: boolean; sessionId: string | null } {
  const headerCandidates = [req.headers['x-agy-session-id'], req.headers['x-session-id']];
  const candidates: unknown[] = [
    body?.sessionId,
    body?.session_id,
    body?.conversationId,
    body?.conversation_id,
    ...headerCandidates,
    url.searchParams.get('sessionId'),
    url.searchParams.get('session_id'),
    url.searchParams.get('conversationId'),
    url.searchParams.get('conversation_id'),
  ];
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null) continue;
    const raw = Array.isArray(candidate) ? candidate[0] : candidate;
    if (raw === undefined || raw === null) continue;
    if (typeof raw === 'string' && raw.trim() === '') continue;
    return { provided: true, sessionId: normalizeSessionId(raw) };
  }
  return { provided: false, sessionId: null };
}

/**
 * Handle a `/_hub/*` request. Returns `true` when the request was handled,
 * `false` when the path is not a hub route (caller should continue).
 */
export const harnessLedgerCache = new Map<string, NativeQuotaLedger>();

export function harnessHubDir(options: HubRoutesOptions): string {
  return options.hubDir || path.join(os.homedir(), '.gemini', 'antigravity', 'hub');
}

export function getHarnessLedger(options: HubRoutesOptions): NativeQuotaLedger {
  const file = defaultNativeLedgerPath(harnessHubDir(options));
  let ledger = harnessLedgerCache.get(file);
  if (!ledger) {
    ledger = new NativeQuotaLedger(file);
    harnessLedgerCache.set(file, ledger);
  }
  return ledger;
}

export const readBody = readJsonBody;
