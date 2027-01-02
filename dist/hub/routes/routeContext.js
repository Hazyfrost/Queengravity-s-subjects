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
exports.readBody = exports.harnessLedgerCache = exports.autoModeControllers = exports.VERIFY_NOTHING_CHANGED = exports.lazyOrchestratorServices = exports.ORCHESTRATOR_STATUS_BY_CODE = exports.TELEMETRY_PHASES = exports.ANALYTICS_RANGES = exports.MAX_SSE_BUFFERED_BYTES = exports.HEARTBEAT_MS = exports.MAX_BODY_BYTES = void 0;
exports.authorizeHubRequest = authorizeHubRequest;
exports.sendUnhandledPostRouteError = sendUnhandledPostRouteError;
exports.safeEqual = safeEqual;
exports.sendJson = sendJson;
exports.sendHtml = sendHtml;
exports.orchestratorHttpStatus = orchestratorHttpStatus;
exports.sendOrchestratorRouteError = sendOrchestratorRouteError;
exports.sendGroupSchedulerError = sendGroupSchedulerError;
exports.getOrchestratorService = getOrchestratorService;
exports.verificationHeadline = verificationHeadline;
exports.trackDelegatedChanges = trackDelegatedChanges;
exports.withFailedVerification = withFailedVerification;
exports.getAutoMode = getAutoMode;
exports.isSameOriginLoopback = isSameOriginLoopback;
exports.readJsonBody = readJsonBody;
exports.str = str;
exports.strArray = strArray;
exports.pickWorkbuddyDriver = pickWorkbuddyDriver;
exports.pickWorkbuddyModelsManager = pickWorkbuddyModelsManager;
exports.getActiveWorkbuddySource = getActiveWorkbuddySource;
exports.resolveWorkbuddyRequestSource = resolveWorkbuddyRequestSource;
exports.workbuddySourceMeta = workbuddySourceMeta;
exports.resolveCompactionConfig = resolveCompactionConfig;
exports.buildResilienceSnapshot = buildResilienceSnapshot;
exports.enrichSnapshot = enrichSnapshot;
exports.extractSessionIdFromRequest = extractSessionIdFromRequest;
exports.harnessHubDir = harnessHubDir;
exports.getHarnessLedger = getHarnessLedger;
const os = __importStar(require("node:os"));
const path = __importStar(require("node:path"));
const node_crypto_1 = require("node:crypto");
const nativeQuotaLedger_1 = require("../nativeQuotaLedger");
const telemetry_1 = require("../telemetry");
const types_1 = require("../types");
const hudVisualState_1 = require("../hudVisualState");
const oauthCredits_1 = require("../quota/oauthCredits");
const readinessAlerts_1 = require("../observability/readinessAlerts");
const circuitBreaker_1 = require("../state/circuitBreaker");
const cacheMetrics_1 = require("../quota/cacheMetrics");
const rateLimit_1 = require("../quota/rateLimit");
const providerGroupScheduler_1 = require("../providerGroupScheduler");
const providerCheckinSnapshot_1 = require("../providers/providerCheckinSnapshot");
const workbuddyProfiles_1 = require("../workbuddyProfiles");
const timezone_1 = require("../timezone");
const contextCompactor_1 = require("../contextCompactor");
const autoMode_1 = require("../autoMode");
const verify_1 = require("../verify");
const adapters_1 = require("../orchestrator/adapters");
/** Validate same-origin UI exceptions and the Bearer token. Returns false when a response was sent. */
function authorizeHubRequest(req, res, options, pathname) {
    if (req.headers.origin !== undefined) {
        const allowSameOriginUiFetch = (pathname === '/_hub/ui' || pathname.startsWith('/_hub/workbuddy/free-quota')) &&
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
function sendUnhandledPostRouteError(res, error) {
    const message = error instanceof Error ? error.message : 'internal_error';
    const code = error.code;
    const status = error.status;
    const rawDetails = error.details;
    const details = rawDetails && typeof rawDetails === 'object' && !Array.isArray(rawDetails)
        ? rawDetails
        : {};
    const statusByCode = {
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
        ...exports.ORCHESTRATOR_STATUS_BY_CODE,
    };
    const mappedStatus = typeof code === 'string'
        ? (statusByCode[code] ?? (code.startsWith('ORCH_') ? 400 : undefined))
        : undefined;
    const errObj = error;
    const rawCode = typeof code === 'string' ? code : '';
    const fallbackStatus = typeof errObj.statusCode === 'number'
        ? errObj.statusCode
        : typeof details.status === 'number'
            ? details.status
            : typeof details.statusCode === 'number'
                ? details.statusCode
                : undefined;
    const rawUpstream = details.upstream_status ?? errObj.upstream_status;
    const upstreamStatus = typeof rawUpstream === 'number'
        ? rawUpstream
        : typeof rawUpstream === 'string' && rawUpstream.trim() !== '' && Number.isFinite(Number(rawUpstream))
            ? Number(rawUpstream)
            : undefined;
    const effectiveUpstream = upstreamStatus ??
        ((rawCode === 'http' || rawCode === 'rate_limit') && (typeof status === 'number' || typeof fallbackStatus === 'number')
            ? (status ?? fallbackStatus)
            : undefined);
    const isUpstream = rawCode.startsWith('UPSTREAM_') ||
        rawCode === 'CLI_FAILED' ||
        ((rawCode === 'http' || rawCode === 'rate_limit') && typeof effectiveUpstream === 'number') ||
        typeof upstreamStatus === 'number';
    const normalizedCode = rawCode === 'http' && typeof effectiveUpstream === 'number'
        ? `UPSTREAM_HTTP_${effectiveUpstream}`
        : rawCode;
    const httpStatus = isUpstream
        ? effectiveUpstream === 429 ||
            effectiveUpstream === 503 ||
            /rate_limit|RATE_LIMITED_429|quota|quota_exhausted|timeout|TIMEOUT/.test(normalizedCode)
            ? 503
            : 502
        : mappedStatus ?? (typeof status === 'number' && status >= 400 && status < 500 ? status : 500);
    const pickField = (key) => details[key] ?? errObj[key];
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
                hint: typeof hint === 'string' && hint.trim()
                    ? hint
                    : 'Upstream provider error; do not retry immediately; check cooldown/model or switch provider.',
            }
            : {}),
    });
}
exports.MAX_BODY_BYTES = 512 * 1024;
exports.HEARTBEAT_MS = 25000;
exports.MAX_SSE_BUFFERED_BYTES = 262144;
exports.ANALYTICS_RANGES = ['hour', 'week', 'month', 'year'];
exports.TELEMETRY_PHASES = ['start', 'end', 'error'];
function safeEqual(a, b) {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length)
        return false;
    return (0, node_crypto_1.timingSafeEqual)(bufA, bufB);
}
function sendJson(res, status, body) {
    if (res.writableEnded || res.destroyed)
        return;
    const payload = JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(payload);
}
function sendHtml(res, status, html) {
    if (res.writableEnded || res.destroyed)
        return;
    res.writeHead(status, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-frame-options': 'DENY',
        'content-security-policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
    });
    res.end(html);
}
exports.ORCHESTRATOR_STATUS_BY_CODE = {
    SOLO_MODE_ACTIVE: 409,
    ARCHITECTURE_MODE_BLOCKED: 409,
    ORCH_RUN_EXISTS: 409,
    ORCH_RUN_NOT_ACTIVE: 409,
    ORCH_RUN_NOT_FOUND: 404,
    ORCH_TASK_NOT_FOUND: 404,
    ORCH_TIER_POOL_EXHAUSTED: 422,
    TIER_POOL_EXHAUSTED: 422,
};
function orchestratorHttpStatus(error) {
    const status = error?.status;
    if (typeof status === 'number' && status >= 400 && status < 600)
        return status;
    const code = error?.code;
    if (typeof code === 'string') {
        if (exports.ORCHESTRATOR_STATUS_BY_CODE[code])
            return exports.ORCHESTRATOR_STATUS_BY_CODE[code];
        if (code.startsWith('ORCH_'))
            return 400;
    }
    return 500;
}
function sendOrchestratorRouteError(res, error) {
    const message = error instanceof Error ? error.message : 'internal_error';
    const code = error?.code;
    const rawDetails = error?.details;
    const details = rawDetails && typeof rawDetails === 'object' && !Array.isArray(rawDetails)
        ? rawDetails
        : {};
    sendJson(res, orchestratorHttpStatus(error), {
        ...details,
        ok: false,
        error: message,
        ...(typeof code === 'string' && code ? { code } : {}),
    });
}
/** REQ-054 — map ProviderGroupSchedulerError to its status/code/details without leaking internals. */
function sendGroupSchedulerError(res, error) {
    if (!(error instanceof providerGroupScheduler_1.ProviderGroupSchedulerError))
        return false;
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
exports.lazyOrchestratorServices = new WeakMap();
function getOrchestratorService(options) {
    if (options.orchestrator)
        return options.orchestrator;
    const known = exports.lazyOrchestratorServices.get(options.tasks);
    if (known) {
        known.options = options;
        return known.service;
    }
    const entry = { options };
    entry.service = (0, adapters_1.createOrchestratorService)({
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
                providerCheckins: () => (0, providerCheckinSnapshot_1.buildProviderCheckinSnapshot)({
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
    exports.lazyOrchestratorServices.set(options.tasks, entry);
    return entry.service;
}
exports.VERIFY_NOTHING_CHANGED = { status: 'skipped', message: 'The worker changed no files, so there was nothing to verify.' };
function verificationHeadline(result) {
    if (result.status === 'passed')
        return `[Hub verification passed] ${result.command}`;
    return `[Hub verification ${result.status.toUpperCase()}] This task is NOT done. ${result.command}: ${result.message}`;
}
/**
 * Prepare the verification of one delegated task. Its state is kept on the task
 * as well, for a caller that stopped waiting and polls get_task_status.
 */
async function trackDelegatedChanges(options, dir) {
    const verify = await new verify_1.ProjectVerifier(options.hubDir).track(dir);
    if (!verify)
        return null;
    return async (taskId) => {
        const result = await verify(() => options.tasks.setTaskVerification?.(taskId, { status: 'running' }));
        if (result) {
            const { status, command, message } = result;
            options.tasks.setTaskVerification?.(taskId, { status, command, message });
        }
        return result;
    };
}
function withFailedVerification(report, result) {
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
exports.autoModeControllers = new WeakMap();
function getAutoMode(options) {
    let controller = exports.autoModeControllers.get(options.store);
    if (!controller) {
        controller = new autoMode_1.AutoModeController({
            store: options.store,
            env: options.env,
            canDispatch: (sessionId) => {
                const circuitOpen = typeof options.tasks.getSessionCircuit === 'function' && options.tasks.getSessionCircuit(sessionId).open;
                if (circuitOpen)
                    return false;
                return getOrchestratorService(options)
                    .getCapabilities(sessionId)
                    .workers.some((worker) => worker.routable && (worker.state === 'IDLE' || worker.state === 'BUSY'));
            },
        });
        exports.autoModeControllers.set(options.store, controller);
    }
    return controller;
}
function isSameOriginLoopback(origin, host) {
    if (!origin || typeof host !== 'string')
        return false;
    if (!/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(host))
        return false;
    return origin === `http://${host}` || origin === `https://${host}`;
}
function readJsonBody(req, signal) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        const onAbort = () => reject(new Error('request aborted'));
        signal.addEventListener('abort', onAbort, { once: true });
        req.on('data', (chunk) => {
            size += chunk.length;
            if (size > exports.MAX_BODY_BYTES) {
                signal.removeEventListener('abort', onAbort);
                req.destroy();
                reject(new Error('payload too large'));
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            signal.removeEventListener('abort', onAbort);
            if (!chunks.length)
                return resolve({});
            try {
                const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                resolve(parsed && typeof parsed === 'object' ? parsed : {});
            }
            catch {
                reject(new Error('invalid json'));
            }
        });
        req.on('error', (error) => {
            signal.removeEventListener('abort', onAbort);
            reject(error);
        });
    });
}
function str(value) {
    return typeof value === 'string' && value ? value : undefined;
}
function strArray(value) {
    return Array.isArray(value) ? value.filter((v) => typeof v === 'string') : undefined;
}
function pickWorkbuddyDriver(options, sourceId) {
    const quota = options.quota;
    if (quota && typeof quota.getOAuthCredits === 'function') {
        return quota.getOAuthCredits(sourceId);
    }
    return quota?.oauthCredits;
}
function pickWorkbuddyModelsManager(options, sourceId) {
    const bySource = options.workbuddyModelsBySource;
    if (bySource)
        return bySource[sourceId];
    return sourceId === workbuddyProfiles_1.WORKBUDDY_SOURCE_CN ? options.workbuddyModels : undefined;
}
function getActiveWorkbuddySource(options) {
    try {
        const store = options.store;
        const direct = (0, workbuddyProfiles_1.normalizeWorkbuddySourceId)(store.getWorkbuddyActiveSource?.());
        if (direct)
            return direct;
        const snapshot = options.store.getPublicSnapshot?.();
        return ((0, workbuddyProfiles_1.normalizeWorkbuddySourceId)(snapshot?.workbuddyActiveSource) ?? workbuddyProfiles_1.WORKBUDDY_SOURCE_CN);
    }
    catch {
        return workbuddyProfiles_1.WORKBUDDY_SOURCE_CN;
    }
}
function resolveWorkbuddyRequestSource(options, body, url) {
    const candidates = [
        body?.sourceId,
        body?.providerId,
        body?.source,
        url.searchParams.get('sourceId'),
        url.searchParams.get('providerId'),
        url.searchParams.get('source'),
    ];
    for (const candidate of candidates) {
        const normalized = (0, workbuddyProfiles_1.normalizeWorkbuddySourceId)(candidate);
        if (normalized)
            return { sourceId: normalized, explicit: true };
    }
    return { sourceId: getActiveWorkbuddySource(options), explicit: false };
}
function workbuddySourceMeta(sourceId) {
    return { sourceId, source: sourceId, edition: (0, workbuddyProfiles_1.editionForSourceId)(sourceId) };
}
function resolveCompactionConfig(options) {
    if (typeof options.getCompactionConfig === 'function')
        return options.getCompactionConfig();
    if (options.compaction)
        return options.compaction;
    const storeGetter = options.store
        .getCompactionConfig;
    if (typeof storeGetter === 'function')
        return storeGetter.call(options.store);
    return (0, contextCompactor_1.createDefaultCompactionConfig)();
}
/**
 * Build the Phase 3 resilience projection (circuit breaker + prompt-cache
 * savings + readiness alerts + summary). Best-effort by construction: any
 * failure while reading a tracker collapses this to `undefined` so the snapshot
 * contract never breaks.
 */
function buildResilienceSnapshot(state, providerStats, at, authInputs) {
    try {
        const circuitBreaker = circuitBreaker_1.sharedNodeCircuitBreaker.getSnapshot(at);
        const promptCache = cacheMetrics_1.sharedPromptCacheTracker.getSnapshot();
        const { alerts, summary } = (0, readinessAlerts_1.evaluateReadinessAlerts)({
            state: {
                quotas: state?.quotas,
                cooldowns: state?.cooldowns,
                disabledProviders: state?.disabledProviders,
            },
            circuitBreaker,
            providerTelemetry: providerStats,
            limiter: rateLimit_1.sharedAdaptiveRateLimiter,
            ...(authInputs?.providerCheckins ? { providerCheckins: authInputs.providerCheckins } : {}),
            ...(authInputs?.workbuddySources ? { workbuddySources: authInputs.workbuddySources } : {}),
            now: at,
        });
        return { circuitBreaker, promptCache, alerts, summary };
    }
    catch {
        return undefined;
    }
}
/**
 * Merge telemetry + HUD visual telemetry into a public snapshot
 * (Contract v2 §1, §5; Contract UI v3.2 §3).
 */
function enrichSnapshot(snapshot, options, tracker) {
    const at = options.now ? options.now() : Date.now();
    let enriched = snapshot;
    const telemetrySnapshot = options.telemetry?.getSnapshot(at);
    const dailyStats = options.analytics?.getProviderDailyStats(at);
    const deepseekStats = options.getDeepseekStats?.() ?? enriched.deepseekStats;
    if (telemetrySnapshot || dailyStats) {
        const baseStats = (0, telemetry_1.buildProviderStats)(telemetrySnapshot?.providerStats, dailyStats, enriched.providers.map((provider) => provider.id));
        const providerStats = (0, telemetry_1.applyDeepseekStatsFallback)(baseStats, deepseekStats);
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
        const currencyByProvider = {};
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
    const activeSource = (0, workbuddyProfiles_1.normalizeWorkbuddySourceId)(enriched.workbuddyActiveSource) ?? getActiveWorkbuddySource(options);
    const quadsBySource = {};
    const modelsBySourceSnapshot = {};
    let enrichedSources = enriched.workbuddySources;
    const shouldEnrichSources = Boolean(enrichedSources) || Boolean(options.workbuddyModelsBySource) || Boolean(options.hubDir);
    if (shouldEnrichSources) {
        const nextSources = { ...(enrichedSources ?? {}) };
        let nextState = enriched.state;
        let stateChanged = false;
        for (const sourceId of workbuddyProfiles_1.WORKBUDDY_SOURCE_IDS) {
            const existing = nextSources[sourceId] ?? {
                providerId: sourceId,
                label: (0, workbuddyProfiles_1.labelForWorkbuddySource)(sourceId),
                edition: (0, workbuddyProfiles_1.editionForSourceId)(sourceId),
                loggedIn: false,
                profileDir: options.hubDir ? (0, workbuddyProfiles_1.getWorkbuddyProfileDir)(options.hubDir, sourceId) : '',
                profileIsolated: true,
                resetTimezone: sourceId === workbuddyProfiles_1.WORKBUDDY_SOURCE_INTL
                    ? timezone_1.DEFAULT_RESET_TIMEZONE_INTL
                    : timezone_1.DEFAULT_RESET_TIMEZONE_CN,
                selectedModel: 'workbuddy-default',
            };
            const profileDir = existing.profileDir || (options.hubDir ? (0, workbuddyProfiles_1.getWorkbuddyProfileDir)(options.hubDir, sourceId) : '');
            const sourceState = nextState?.workbuddySources?.[sourceId] ??
                (sourceId === workbuddyProfiles_1.WORKBUDDY_SOURCE_CN ? nextState?.workbuddy : undefined);
            const existingAuth = existing.auth;
            const auth = existingAuth
                ? (0, workbuddyProfiles_1.normalizeWorkbuddyAuthInfo)(existingAuth)
                : (0, workbuddyProfiles_1.reconcileWorkbuddyAuthForProfile)(profileDir, sourceState?.auth, sourceState?.loggedIn ?? existing.loggedIn);
            const loggedIn = (0, workbuddyProfiles_1.isWorkbuddyAuthLoggedIn)(auth.state);
            const persistedAuth = sourceState?.auth
                ? (0, workbuddyProfiles_1.normalizeWorkbuddyAuthInfo)(sourceState.auth)
                : undefined;
            const authDiffers = !persistedAuth ||
                persistedAuth.state !== auth.state ||
                persistedAuth.verifiedAt !== auth.verifiedAt ||
                persistedAuth.lastAuthError !== auth.lastAuthError ||
                persistedAuth.lastErrorCode !== auth.lastErrorCode;
            if (authDiffers) {
                try {
                    options.store.setWorkbuddyConfig({ auth }, sourceId);
                }
                catch {
                    /* best-effort persistence */
                }
            }
            existing.auth = auth;
            existing.loggedIn = loggedIn;
            const resetTimezone = (0, timezone_1.normalizeResetTimezone)(existing.resetTimezone ?? sourceState?.resetTimezone, sourceId === workbuddyProfiles_1.WORKBUDDY_SOURCE_INTL
                ? timezone_1.DEFAULT_RESET_TIMEZONE_INTL
                : timezone_1.DEFAULT_RESET_TIMEZONE_CN);
            if (nextState && sourceState && (sourceState.loggedIn !== loggedIn || authDiffers)) {
                const updatedSource = { ...sourceState, loggedIn, auth };
                const prevSources = nextState.workbuddySources ?? {};
                nextState = {
                    ...nextState,
                    ...(sourceId === workbuddyProfiles_1.WORKBUDDY_SOURCE_CN ? { workbuddy: updatedSource } : {}),
                    workbuddySources: {
                        ...prevSources,
                        [sourceId]: updatedSource,
                    },
                };
                stateChanged = true;
            }
            const driver = pickWorkbuddyDriver(options, sourceId);
            const manager = pickWorkbuddyModelsManager(options, sourceId);
            let quad;
            try {
                const discoveredQuad = driver?.getQuadState?.(at, { includeLedgerSeen: false });
                quad = discoveredQuad !== undefined ? (0, oauthCredits_1.projectPublicWorkbuddyQuad)(discoveredQuad) : undefined;
                if (quad !== undefined)
                    quadsBySource[sourceId] = quad;
            }
            catch {
                /* WorkBuddy quad telemetry is best-effort */
            }
            let modelsSnapshot;
            try {
                modelsSnapshot = manager?.getSnapshot(at);
                if (modelsSnapshot !== undefined)
                    modelsBySourceSnapshot[sourceId] = modelsSnapshot;
            }
            catch {
                /* WorkBuddy models snapshot is best-effort */
            }
            let freeQuota;
            try {
                freeQuota = driver?.getFreeQuota?.();
            }
            catch {
                freeQuota = existing.freeQuota;
            }
            const quadObj = quad;
            const credentialHealth = quadObj?.credentialHealth ?? existing.credentialHealth ?? sourceState?.credentialHealth;
            nextSources[sourceId] = {
                ...existing,
                providerId: sourceId,
                label: existing.label ?? (0, workbuddyProfiles_1.labelForWorkbuddySource)(sourceId),
                edition: (0, workbuddyProfiles_1.editionForSourceId)(sourceId),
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
        enrichedSources = nextSources;
        enriched = {
            ...enriched,
            ...(stateChanged ? { state: nextState } : {}),
            workbuddySources: enrichedSources,
            workbuddyActiveSource: activeSource,
        };
    }
    let workbuddyQuad = quadsBySource[activeSource] ??
        quadsBySource[workbuddyProfiles_1.WORKBUDDY_SOURCE_CN];
    if (workbuddyQuad === undefined) {
        try {
            const fallbackQuad = pickWorkbuddyDriver(options, activeSource)?.getQuadState(at, {
                includeLedgerSeen: false,
            });
            workbuddyQuad = fallbackQuad !== undefined ? (0, oauthCredits_1.projectPublicWorkbuddyQuad)(fallbackQuad) : undefined;
        }
        catch {
            /* WorkBuddy quad telemetry is best-effort */
        }
    }
    let workbuddyModelsSnapshot = modelsBySourceSnapshot[activeSource] ??
        modelsBySourceSnapshot[workbuddyProfiles_1.WORKBUDDY_SOURCE_CN];
    if (workbuddyModelsSnapshot === undefined) {
        try {
            workbuddyModelsSnapshot = pickWorkbuddyModelsManager(options, activeSource)?.getSnapshot(at);
        }
        catch {
            /* WorkBuddy models snapshot is best-effort */
        }
    }
    if (options.checkinScheduler) {
        const checkinStates = {};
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
        const providerCheckinProjection = (0, providerCheckinSnapshot_1.buildProviderCheckinSnapshot)({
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
    const visualState = activeTracker
        ? activeTracker.update(visualInput, at)
        : (0, hudVisualState_1.deriveHudVisualTelemetry)(visualInput, at);
    const compaction = enriched.compaction ?? resolveCompactionConfig(options);
    let orchestratorSummary = telemetrySnapshot?.orchestratorSummary;
    try {
        const orchestratorService = options.orchestrator ?? exports.lazyOrchestratorServices.get(options.tasks)?.service;
        if (orchestratorService && typeof orchestratorService.getSummary === 'function') {
            const candidate = orchestratorService.getSummary();
            if (candidate && candidate.totalRuns > 0 && Array.isArray(candidate.runs) && candidate.runs.length > 0) {
                orchestratorSummary = candidate;
            }
        }
    }
    catch {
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
function extractSessionIdFromRequest(req, url, body) {
    const headerCandidates = [req.headers['x-agy-session-id'], req.headers['x-session-id']];
    const candidates = [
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
        if (candidate === undefined || candidate === null)
            continue;
        const raw = Array.isArray(candidate) ? candidate[0] : candidate;
        if (raw === undefined || raw === null)
            continue;
        if (typeof raw === 'string' && raw.trim() === '')
            continue;
        return { provided: true, sessionId: (0, types_1.normalizeSessionId)(raw) };
    }
    return { provided: false, sessionId: null };
}
/**
 * Handle a `/_hub/*` request. Returns `true` when the request was handled,
 * `false` when the path is not a hub route (caller should continue).
 */
exports.harnessLedgerCache = new Map();
function harnessHubDir(options) {
    return options.hubDir || path.join(os.homedir(), '.gemini', 'antigravity', 'hub');
}
function getHarnessLedger(options) {
    const file = (0, nativeQuotaLedger_1.defaultNativeLedgerPath)(harnessHubDir(options));
    let ledger = exports.harnessLedgerCache.get(file);
    if (!ledger) {
        ledger = new nativeQuotaLedger_1.NativeQuotaLedger(file);
        exports.harnessLedgerCache.set(file, ledger);
    }
    return ledger;
}
exports.readBody = readJsonBody;
//# sourceMappingURL=routeContext.js.map