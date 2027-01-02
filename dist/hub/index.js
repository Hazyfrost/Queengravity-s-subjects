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
exports.HudVisualStateTracker = exports.deriveHudVisualTelemetry = exports.createHudVisualTracker = exports.createHudVisualStateTracker = void 0;
exports.createHubRuntime = createHubRuntime;
exports.initHubRuntime = initHubRuntime;
exports.getHubRuntime = getHubRuntime;
exports.stopHubRuntime = stopHubRuntime;
/**
 * Hub runtime factory + singleton lifecycle (Contract v1 §1, §4, §5; v2 §2-§5).
 * Node stdlib only; no Electron imports.
 */
const http = __importStar(require("node:http"));
const path = __importStar(require("node:path"));
const node_crypto_1 = require("node:crypto");
const stateStore_1 = require("./stateStore");
const advisorCoordinator_1 = require("./bridges/advisorCoordinator");
const index_1 = require("./quota/index");
const providerPricing_1 = require("./providerPricing");
const oauthCredits_1 = require("./quota/oauthCredits");
const taskManager_1 = require("./taskManager");
const cdpBrowser_1 = require("./browser/cdpBrowser");
const authBrowserManager_1 = require("./browser/authBrowserManager");
const workspaceLock_1 = require("./workspaceLock");
const localModelLifecycle_1 = require("./localModelLifecycle");
const httpRoutes_1 = require("./httpRoutes");
const middleware_1 = require("./memory/middleware");
const freeProviderAuth_1 = require("./freeProviderAuth");
const freeProviderCatalog_1 = require("./freeProviderCatalog");
const freeProviderOnboarding_1 = require("./freeProviderOnboarding");
const providerDiscovery_1 = require("./providerDiscovery");
const providerGroupScheduler_1 = require("./providerGroupScheduler");
const traeWorkerManager_1 = require("./ide/traeWorkerManager");
const swarm_1 = require("./swarm");
const contractV1_1 = require("./contractV1");
const hudVisualState_1 = require("./hudVisualState");
const agyOfficialCoordinator_1 = require("./agyOfficialCoordinator");
const IDLE_CLI_PROVIDER_IDS = new Set([
    'workbuddy-cn',
    'workbuddy-intl',
    'qoder-cn',
    'qoder-global',
    'trae-cn',
    'trae-global',
    'opencode',
]);
function classifyIdleShutdownCategory(providerId, driver, providerCategory) {
    const id = String(providerId || '').trim().toLowerCase();
    const drv = typeof driver === 'string' ? driver.trim().toLowerCase() : '';
    const cat = typeof providerCategory === 'string' ? providerCategory.trim().toLowerCase() : '';
    if (id === 'trae_local' || drv === 'ide' || drv === 'ide_cdp' || cat === 'ide')
        return 'ide';
    if (drv === 'cli_subagent' || cat === 'cli' || IDLE_CLI_PROVIDER_IDS.has(id))
        return 'cli';
    return 'local';
}
function isTrackableIdleProvider(providerId, driver, providerCategory) {
    const id = String(providerId || '').trim().toLowerCase();
    const drv = typeof driver === 'string' ? driver.trim().toLowerCase() : '';
    if (id === 'trae_local' || IDLE_CLI_PROVIDER_IDS.has(id))
        return true;
    if (drv === 'ide' || drv === 'ide_cdp' || drv === 'cli_subagent')
        return true;
    return providerCategory === 'local' || providerCategory === 'cli' || providerCategory === 'ide';
}
var hudVisualState_2 = require("./hudVisualState");
Object.defineProperty(exports, "createHudVisualStateTracker", { enumerable: true, get: function () { return hudVisualState_2.createHudVisualStateTracker; } });
Object.defineProperty(exports, "createHudVisualTracker", { enumerable: true, get: function () { return hudVisualState_2.createHudVisualTracker; } });
Object.defineProperty(exports, "deriveHudVisualTelemetry", { enumerable: true, get: function () { return hudVisualState_2.deriveHudVisualTelemetry; } });
Object.defineProperty(exports, "HudVisualStateTracker", { enumerable: true, get: function () { return hudVisualState_2.HudVisualStateTracker; } });
const analytics_1 = require("./analytics");
const telemetry_1 = require("./telemetry");
const workbuddyModels_1 = require("./workbuddyModels");
const cliSubagent_1 = require("./drivers/cliSubagent");
const workbuddyAuthService_1 = require("./workbuddyAuthService");
const workbuddyCheckinScheduler_1 = require("./workbuddyCheckinScheduler");
const providerCheckinScheduler_1 = require("./providers/providerCheckinScheduler");
const cliAuthKeepalive_1 = require("./providers/cliAuthKeepalive");
const accounts_1 = require("./providers/accounts");
const providerCheckinSnapshot_1 = require("./providers/providerCheckinSnapshot");
const types_1 = require("./providers/types");
const trae_1 = require("./providers/trae");
const qoder_1 = require("./providers/qoder");
const workbuddy_1 = require("./providers/workbuddy");
const workbuddyProfiles_1 = require("./workbuddyProfiles");
const timezone_1 = require("./timezone");
function generateToken() {
    return (0, node_crypto_1.randomBytes)(32).toString('hex');
}
function num(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
function numberOrZero(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
function providerStatsEquals(a, b) {
    return (a.runTokens === b.runTokens &&
        a.todayTokens === b.todayTokens &&
        a.tokensPerSec === b.tokensPerSec &&
        a.activeCount === b.activeCount &&
        a.cacheHitRate === b.cacheHitRate);
}
function anomalyEquals(a, b) {
    if (a === b)
        return true;
    if (!a || !b)
        return false;
    return (a.kind === b.kind &&
        a.severity === b.severity &&
        a.message === b.message &&
        a.detectedAt === b.detectedAt &&
        a.flashUntil === b.flashUntil &&
        a.displayUntil === b.displayUntil);
}
function checkpointEquals(a, b) {
    if (a === b)
        return true;
    if (!a || !b)
        return false;
    return (a.providerId === b.providerId &&
        a.modelId === b.modelId &&
        a.thinkingLevel === b.thinkingLevel &&
        a.sessionId === b.sessionId &&
        a.prompt === b.prompt &&
        a.cwd === b.cwd &&
        a.savedAt === b.savedAt);
}
function activityEquals(a, b) {
    if (a === b)
        return true;
    return (a.id === b.id &&
        a.source === b.source &&
        a.providerId === b.providerId &&
        a.modelId === b.modelId &&
        a.status === b.status &&
        a.startedAt === b.startedAt &&
        a.lastActivityAt === b.lastActivityAt &&
        a.endedAt === b.endedAt &&
        a.inputTokens === b.inputTokens &&
        a.outputTokens === b.outputTokens &&
        a.cacheHitTokens === b.cacheHitTokens &&
        a.cacheMissTokens === b.cacheMissTokens &&
        a.totalTokens === b.totalTokens &&
        a.tokensPerSec === b.tokensPerSec &&
        a.contextUsagePct === b.contextUsagePct &&
        a.retryCount === b.retryCount &&
        anomalyEquals(a.anomaly, b.anomaly) &&
        checkpointEquals(a.checkpoint, b.checkpoint));
}
function activeSubagentsEqual(a, b) {
    if (a === b)
        return true;
    if (a.length !== b.length)
        return false;
    for (let i = 0; i < a.length; i += 1) {
        if (!activityEquals(a[i], b[i]))
            return false;
    }
    return true;
}
function hudVisualStateEquals(a, b) {
    if (a === b)
        return true;
    if (!a || !b)
        return false;
    return (a.phase === b.phase &&
        a.activeCount === b.activeCount &&
        a.anomalyLevel === b.anomalyLevel &&
        a.anomalyCount === b.anomalyCount &&
        a.routingLocked === b.routingLocked &&
        a.hasPendingTodo === b.hasPendingTodo &&
        a.degradedReason === b.degradedReason &&
        a.waitingSinceMs === b.waitingSinceMs &&
        a.settledSeq === b.settledSeq);
}
function hudSignalsEquals(a, b) {
    if (a === b)
        return true;
    return (a?.fallbackActive === b?.fallbackActive &&
        a?.fallbackAtMs === b?.fallbackAtMs &&
        a?.modelCooldown === b?.modelCooldown &&
        a?.multiplierDrift === b?.multiplierDrift &&
        a?.multiplierDriftAtMs === b?.multiplierDriftAtMs &&
        a?.credentialPaused === b?.credentialPaused &&
        a?.checkinPending === b?.checkinPending &&
        a?.expiringSoon === b?.expiringSoon &&
        a?.hasPendingTodo === b?.hasPendingTodo &&
        a?.cliColdStart === b?.cliColdStart &&
        a?.anomalyLevel === b?.anomalyLevel &&
        a?.anomalyCount === b?.anomalyCount);
}
function topBurnEquals(a, b) {
    if (a === b)
        return true;
    if (!a || !b)
        return false;
    return (a.providerId === b.providerId &&
        a.modelId === b.modelId &&
        a.totalTokens === b.totalTokens &&
        a.endedAt === b.endedAt);
}
function taskTotalTokens(task) {
    const tokens = task.tokens;
    if (!tokens)
        return 0;
    return (numberOrZero(tokens.input) + numberOrZero(tokens.output) + numberOrZero(tokens.cached) + numberOrZero(tokens.reasoning));
}
function buildTaskSummary(task) {
    const out = { taskId: task.taskId, status: task.status };
    if (task.title !== undefined)
        out.title = task.title;
    if (task.tool !== undefined)
        out.tool = task.tool;
    if (task.provider !== undefined)
        out.provider = task.provider;
    if (task.model !== undefined)
        out.model = task.model;
    if (task.startedAt !== undefined)
        out.startedAt = task.startedAt;
    if (task.updatedAt !== undefined)
        out.updatedAt = task.updatedAt;
    if (task.endedAt !== undefined)
        out.endedAt = task.endedAt;
    if (task.tokens)
        out.totalTokens = taskTotalTokens(task);
    if (task.spent !== undefined)
        out.spent = task.spent;
    if (task.spentCredits !== undefined)
        out.spentCredits = task.spentCredits;
    if (task.error !== undefined)
        out.error = task.error;
    return out;
}
function taskSummaryMatches(task, summary) {
    return (task.taskId === summary.taskId &&
        task.status === summary.status &&
        task.title === summary.title &&
        task.tool === summary.tool &&
        task.provider === summary.provider &&
        task.model === summary.model &&
        task.startedAt === summary.startedAt &&
        task.updatedAt === summary.updatedAt &&
        task.endedAt === summary.endedAt &&
        (task.tokens ? taskTotalTokens(task) : undefined) === summary.totalTokens &&
        task.spent === summary.spent &&
        task.spentCredits === summary.spentCredits &&
        task.error === summary.error);
}
function cooldownEntryEquals(a, b) {
    return a.until === b.until && a.reason === b.reason && a.retryAfterSec === b.retryAfterSec;
}
function cooldownMapMatches(current, baseline) {
    if (!current)
        return Object.keys(baseline).length === 0;
    for (const key in current) {
        if (!Object.prototype.hasOwnProperty.call(current, key))
            continue;
        const entry = current[key];
        const prev = baseline[key];
        if (!entry || !prev || !cooldownEntryEquals(entry, prev))
            return false;
    }
    for (const key in baseline) {
        if (!Object.prototype.hasOwnProperty.call(baseline, key))
            continue;
        if (!Object.prototype.hasOwnProperty.call(current, key))
            return false;
    }
    return true;
}
function copyCooldownMap(map) {
    const out = {};
    for (const key in map) {
        if (!Object.prototype.hasOwnProperty.call(map, key))
            continue;
        const entry = map[key];
        out[key] = { ...entry };
    }
    return out;
}
const EMPTY_ACTIVITIES = [];
const EMPTY_TASKS = [];
const EMPTY_COOLDOWNS = {};
function writeCounterIfChanged(patch, baseline, key, value) {
    const prev = baseline[key];
    if (prev === value)
        return false;
    patch[key] = value;
    baseline[key] = value;
    return true;
}
function extractDeepseekBalanceFromStats(stats) {
    if (!stats || typeof stats !== 'object' || Array.isArray(stats))
        return null;
    const root = stats;
    const summary = root.balance && typeof root.balance === 'object' && !Array.isArray(root.balance)
        ? root.balance
        : root;
    const rawTotal = summary.totalBalance ?? summary.total_balance ?? summary.balance;
    const balance = typeof rawTotal === 'number'
        ? Number.isFinite(rawTotal)
            ? rawTotal
            : NaN
        : typeof rawTotal === 'string' && rawTotal.trim() !== ''
            ? Number(rawTotal)
            : NaN;
    if (!Number.isFinite(balance))
        return null;
    const currency = typeof summary.currency === 'string' && summary.currency.trim()
        ? summary.currency.trim().toUpperCase()
        : 'CNY';
    const isAvailable = summary.isAvailable !== false;
    const fetchedAt = num(summary.fetchedAt);
    const updatedAt = fetchedAt !== undefined && fetchedAt > 0
        ? new Date(fetchedAt).toISOString()
        : typeof summary.updatedAt === 'string' && summary.updatedAt
            ? summary.updatedAt
            : undefined;
    return { balance, currency, isAvailable, ...(updatedAt ? { updatedAt } : {}) };
}
async function createHubRuntime(options) {
    const instance = (0, node_crypto_1.randomUUID)();
    const token = generateToken();
    const hubDir = path.join(options.dataDir, 'hub');
    const detectedCli = options.cliReady === undefined ? (0, cliSubagent_1.resolveCliBinary)({ env: options.env }) : undefined;
    let cliReady = options.cliReady !== undefined ? options.cliReady : Boolean(detectedCli?.available);
    const providerAccountStore = new accounts_1.ProviderAccountStore({ hubDir });
    const store = new stateStore_1.HubStateStore({
        dataDir: options.dataDir,
        ...(options.loadCustomModels ? { loadCustomModels: options.loadCustomModels } : {}),
        ...(options.env ? { env: options.env } : {}),
        cliReady,
        resolveAccountCliEnv: (providerId, accountKey) => providerAccountStore.resolveAccountCliEnv(providerId, accountKey),
        ...(options.watch !== undefined ? { watch: options.watch } : {}),
        ...(options.compaction ? { compaction: options.compaction } : {}),
    });
    const envAllowWriteRaw = String((options.env ?? process.env).SUBJECT_HARNESS_ADVISOR_ALLOW_WRITE_EDITS ?? '')
        .trim()
        .toLowerCase();
    const envAllowWrite = envAllowWriteRaw === '1' || envAllowWriteRaw === 'true'
        ? true
        : envAllowWriteRaw === '0' || envAllowWriteRaw === 'false'
            ? false
            : undefined;
    const resolvedAllowWriteEdits = typeof options.advisor?.allowWriteEdits === 'boolean' ? options.advisor.allowWriteEdits : envAllowWrite;
    const advisorCoordinator = new advisorCoordinator_1.AdvisorCoordinator({
        store,
        hubDir,
        instance,
        ...(options.advisor?.workspacePath ? { workspacePath: options.advisor.workspacePath } : {}),
        ...(options.env ? { env: options.env } : {}),
        ...(options.advisor?.fetch ? { fetch: options.advisor.fetch } : {}),
        ...(options.advisor?.now ? { now: options.advisor.now } : {}),
        ...(resolvedAllowWriteEdits !== undefined ? { allowWriteEdits: resolvedAllowWriteEdits } : {}),
        allowUnattendedExecutor: options.advisor?.allowUnattendedExecutor === true,
        allowDirectSimpleTasks: true,
        ...(options.advisor?.runtimeFilePath ? { runtimeFilePath: options.advisor.runtimeFilePath } : {}),
        ...(options.advisor?.managerStoreFilePath
            ? { managerStoreFilePath: options.advisor.managerStoreFilePath }
            : {}),
        ...(options.advisor?.processedFilePath ? { processedFilePath: options.advisor.processedFilePath } : {}),
    });
    const reconcileWorkbuddyAuthSource = (sourceId) => {
        const current = store.getWorkbuddySourceState(sourceId);
        const profileDir = (0, workbuddyProfiles_1.getWorkbuddyProfileDir)(hubDir, sourceId);
        const nextAuth = (0, workbuddyProfiles_1.reconcileWorkbuddyAuthForProfile)(profileDir, current?.auth, current?.loggedIn);
        const currentAuth = (0, workbuddyProfiles_1.normalizeWorkbuddyAuthInfo)(current?.auth);
        const nextLoggedIn = (0, workbuddyProfiles_1.isWorkbuddyAuthLoggedIn)(nextAuth.state);
        const authChanged = !current?.auth ||
            currentAuth.state !== nextAuth.state ||
            currentAuth.verifiedAt !== nextAuth.verifiedAt ||
            currentAuth.lastAuthError !== nextAuth.lastAuthError ||
            currentAuth.lastErrorCode !== nextAuth.lastErrorCode ||
            (current?.loggedIn === true) !== nextLoggedIn;
        const patch = {};
        if (authChanged) {
            patch.auth = nextAuth;
        }
        if (nextAuth.state !== 'connected_verified' &&
            current?.credentialHealth?.status === 'healthy') {
            patch.credentialHealth = { ...current.credentialHealth, status: 'unknown' };
        }
        if (Object.keys(patch).length > 0) {
            store.setWorkbuddyConfig(patch, sourceId);
        }
    };
    try {
        for (const sourceId of workbuddyProfiles_1.WORKBUDDY_SOURCE_IDS) {
            try {
                (0, workbuddyProfiles_1.ensureWorkbuddyProfileDirs)(hubDir, sourceId);
            }
            catch {
                /* profile directory creation is best-effort */
            }
        }
        const legacyEdition = store.getState().workbuddy?.edition;
        const legacySource = (0, workbuddyProfiles_1.sourceIdForEdition)(legacyEdition);
        try {
            (0, workbuddyProfiles_1.migrateLegacyWorkbuddyProfile)({
                hubDir,
                sourceId: legacySource,
                ...(legacyEdition ? { edition: legacyEdition } : {}),
            });
        }
        catch {
            /* one-time legacy profile migration is best-effort */
        }
        for (const sourceId of workbuddyProfiles_1.WORKBUDDY_SOURCE_IDS) {
            try {
                reconcileWorkbuddyAuthSource(sourceId);
            }
            catch {
                /* best-effort per-profile login status sync */
            }
        }
    }
    catch {
        /* best-effort initial login status sync */
    }
    const resolveDeps = {
        ...(options.loadCustomModels ? { loadCustomModels: options.loadCustomModels } : {}),
        ...(options.env ? { env: options.env } : {}),
    };
    const analytics = new analytics_1.HubAnalyticsStore(hubDir);
    // Throttled state broadcast: coalesce telemetry-driven updates to <= 1 per 250ms.
    let lastBroadcastAt = 0;
    let lastFullBroadcastRevision = -1;
    let pendingBroadcast = null;
    let coalesceTimer = null;
    let settledTimer = null;
    let suppressTelemetryBroadcast = false;
    let hubStopped = false;
    let snapshotRevision = 0;
    let hasSnapshotFingerprint = false;
    let lastFingerprintFirst = 0;
    let lastFingerprintSecond = 0;
    const snapshotHasher = new telemetry_1.SnapshotFingerprint();
    let lastSnapshotNowMs = 0;
    let lastComputedHudSignals;
    const hasBroadcastSink = Boolean(options.onStateBroadcast || options.onLiveDeltaBroadcast);
    let liveDeltaRevision = 0;
    const deltaFrame = {};
    const deltaKeys = [];
    const changedProviderIds = [];
    const removedProviderIds = [];
    let prevVisualState;
    let prevHudSignals;
    let prevTokensPerSec;
    let prevErrorAgentCount;
    let prevTopBurn = null;
    const prevProviderStats = {};
    let prevActiveSubagents = [];
    let prevTasks = [];
    let prevCooldowns = {};
    const prevTokenCounters = {};
    const visualInputHasher = new telemetry_1.SnapshotFingerprint();
    const visualInputScratch = {};
    let hasVisualCache = false;
    let lastVisualHashFirst = 0;
    let lastVisualHashSecond = 0;
    let lastVisualNowMs = 0;
    let lastVisualState;
    let lastVisualStaticIdle = false;
    const cachedProviderIds = [];
    let currencyMap = {};
    const windowStatsOptions = { currencyByProvider: currencyMap, providerIds: cachedProviderIds, deepseekStats: undefined };
    const refreshCurrencyMap = (quotas) => {
        let changed = false;
        let nextCount = 0;
        if (quotas && typeof quotas === 'object') {
            const record = quotas;
            for (const providerId in record) {
                if (!Object.prototype.hasOwnProperty.call(record, providerId))
                    continue;
                const snapshot = record[providerId];
                if (!snapshot || typeof snapshot.currency !== 'string' || !snapshot.currency)
                    continue;
                nextCount += 1;
                if (currencyMap[providerId] !== snapshot.currency)
                    changed = true;
            }
        }
        let prevCount = 0;
        for (const key in currencyMap) {
            if (Object.prototype.hasOwnProperty.call(currencyMap, key))
                prevCount += 1;
        }
        if (!changed && nextCount === prevCount)
            return currencyMap;
        const next = {};
        if (quotas && typeof quotas === 'object') {
            const record = quotas;
            for (const providerId in record) {
                if (!Object.prototype.hasOwnProperty.call(record, providerId))
                    continue;
                const snapshot = record[providerId];
                if (!snapshot || typeof snapshot.currency !== 'string' || !snapshot.currency)
                    continue;
                next[providerId] = snapshot.currency;
            }
        }
        currencyMap = next;
        return currencyMap;
    };
    const buildLiveDelta = (snapshot) => {
        deltaKeys.length = 0;
        changedProviderIds.length = 0;
        removedProviderIds.length = 0;
        const vs = snapshot.visualState;
        if (vs && !hudVisualStateEquals(prevVisualState, vs)) {
            const prev = prevVisualState;
            const copy = {
                phase: vs.phase,
                activeCount: vs.activeCount,
                anomalyLevel: vs.anomalyLevel,
                anomalyCount: vs.anomalyCount,
                routingLocked: vs.routingLocked,
                hasPendingTodo: vs.hasPendingTodo,
            };
            if (vs.degradedReason !== undefined)
                copy.degradedReason = vs.degradedReason;
            if (vs.waitingSinceMs !== undefined)
                copy.waitingSinceMs = vs.waitingSinceMs;
            if (vs.settledSeq !== undefined)
                copy.settledSeq = vs.settledSeq;
            deltaFrame.visualState = copy;
            deltaKeys.push('visualState');
            if (!prev || prev.phase !== vs.phase) {
                deltaFrame.phase = vs.phase;
                deltaKeys.push('phase');
            }
            if (!prev || prev.activeCount !== vs.activeCount) {
                deltaFrame.activeCount = vs.activeCount;
                deltaKeys.push('activeCount');
            }
            if (!prev || prev.anomalyLevel !== vs.anomalyLevel) {
                deltaFrame.anomalyLevel = vs.anomalyLevel;
                deltaKeys.push('anomalyLevel');
            }
            if (!prev || prev.anomalyCount !== vs.anomalyCount) {
                deltaFrame.anomalyCount = vs.anomalyCount;
                deltaKeys.push('anomalyCount');
            }
            if (!prev || prev.routingLocked !== vs.routingLocked) {
                deltaFrame.routingLocked = vs.routingLocked;
                deltaKeys.push('routingLocked');
            }
            if (!prev || prev.hasPendingTodo !== vs.hasPendingTodo) {
                deltaFrame.hasPendingTodo = vs.hasPendingTodo;
                deltaKeys.push('hasPendingTodo');
            }
            if (!prev || prev.degradedReason !== vs.degradedReason) {
                deltaFrame.degradedReason = vs.degradedReason ?? null;
                deltaKeys.push('degradedReason');
            }
            if (!prev || prev.waitingSinceMs !== vs.waitingSinceMs) {
                deltaFrame.waitingSinceMs = vs.waitingSinceMs ?? null;
                deltaKeys.push('waitingSinceMs');
            }
            if (!prev || prev.settledSeq !== vs.settledSeq) {
                deltaFrame.settledSeq = vs.settledSeq ?? 0;
                deltaKeys.push('settledSeq');
            }
            prevVisualState = { ...copy };
        }
        const signals = lastComputedHudSignals ?? {};
        if (!hudSignalsEquals(prevHudSignals, signals)) {
            deltaFrame.hudSignals = { ...signals };
            deltaKeys.push('hudSignals');
            prevHudSignals = { ...signals };
        }
        const tokensPerSec = snapshot.tokensPerSec ?? 0;
        if (prevTokensPerSec !== tokensPerSec) {
            deltaFrame.tokensPerSec = tokensPerSec;
            deltaKeys.push('tokensPerSec');
            prevTokensPerSec = tokensPerSec;
        }
        const errorAgentCount = snapshot.errorAgentCount ?? 0;
        if (prevErrorAgentCount !== errorAgentCount) {
            deltaFrame.errorAgentCount = errorAgentCount;
            deltaKeys.push('errorAgentCount');
            prevErrorAgentCount = errorAgentCount;
        }
        const nextTopBurn = snapshot.lastSessionTopBurn;
        if (nextTopBurn) {
            if (!prevTopBurn || !topBurnEquals(prevTopBurn, nextTopBurn)) {
                const copy = {
                    providerId: nextTopBurn.providerId,
                    modelId: nextTopBurn.modelId,
                    totalTokens: nextTopBurn.totalTokens,
                    endedAt: nextTopBurn.endedAt,
                };
                deltaFrame.lastSessionTopBurn = copy;
                deltaKeys.push('lastSessionTopBurn');
                prevTopBurn = copy;
            }
        }
        else if (prevTopBurn !== null) {
            deltaFrame.lastSessionTopBurn = null;
            deltaKeys.push('lastSessionTopBurn');
            prevTopBurn = null;
        }
        const nextStats = snapshot.providerStats;
        let runTokens = 0;
        if (nextStats) {
            for (const id in nextStats) {
                if (!Object.prototype.hasOwnProperty.call(nextStats, id))
                    continue;
                const stat = nextStats[id];
                runTokens += stat.runTokens;
                const prev = Object.prototype.hasOwnProperty.call(prevProviderStats, id)
                    ? prevProviderStats[id]
                    : undefined;
                if (!prev || !providerStatsEquals(prev, stat))
                    changedProviderIds.push(id);
            }
            for (const id in prevProviderStats) {
                if (!Object.prototype.hasOwnProperty.call(prevProviderStats, id))
                    continue;
                if (!Object.prototype.hasOwnProperty.call(nextStats, id))
                    removedProviderIds.push(id);
            }
        }
        else {
            for (const id in prevProviderStats) {
                if (Object.prototype.hasOwnProperty.call(prevProviderStats, id))
                    removedProviderIds.push(id);
            }
        }
        if (changedProviderIds.length > 0 || removedProviderIds.length > 0) {
            if (changedProviderIds.length > 0) {
                const patch = {};
                for (let i = 0; i < changedProviderIds.length; i += 1) {
                    const id = changedProviderIds[i];
                    const stat = nextStats[id];
                    const copy = {
                        runTokens: stat.runTokens,
                        todayTokens: stat.todayTokens,
                        tokensPerSec: stat.tokensPerSec,
                        activeCount: stat.activeCount,
                    };
                    if (stat.cacheHitRate !== undefined)
                        copy.cacheHitRate = stat.cacheHitRate;
                    patch[id] = copy;
                }
                deltaFrame.providerStats = patch;
                deltaKeys.push('providerStats');
            }
            if (removedProviderIds.length > 0) {
                deltaFrame.removedProviders = removedProviderIds.slice();
                deltaKeys.push('removedProviders');
            }
            for (let i = 0; i < removedProviderIds.length; i += 1)
                delete prevProviderStats[removedProviderIds[i]];
            for (let i = 0; i < changedProviderIds.length; i += 1) {
                const id = changedProviderIds[i];
                const stat = nextStats[id];
                const copy = {
                    runTokens: stat.runTokens,
                    todayTokens: stat.todayTokens,
                    tokensPerSec: stat.tokensPerSec,
                    activeCount: stat.activeCount,
                };
                if (stat.cacheHitRate !== undefined)
                    copy.cacheHitRate = stat.cacheHitRate;
                prevProviderStats[id] = copy;
            }
        }
        const nextActivities = snapshot.activeSubagents ?? EMPTY_ACTIVITIES;
        if (!activeSubagentsEqual(prevActiveSubagents, nextActivities)) {
            deltaFrame.activeSubagents = nextActivities;
            deltaKeys.push('activeSubagents');
            prevActiveSubagents = nextActivities;
        }
        const nextTasksRaw = snapshot.state?.tasks ?? EMPTY_TASKS;
        let tasksChanged = nextTasksRaw.length !== prevTasks.length;
        if (!tasksChanged) {
            for (let i = 0; i < nextTasksRaw.length; i += 1) {
                if (!taskSummaryMatches(nextTasksRaw[i], prevTasks[i])) {
                    tasksChanged = true;
                    break;
                }
            }
        }
        if (tasksChanged) {
            const summaries = new Array(nextTasksRaw.length);
            for (let i = 0; i < nextTasksRaw.length; i += 1)
                summaries[i] = buildTaskSummary(nextTasksRaw[i]);
            deltaFrame.tasks = summaries;
            deltaKeys.push('tasks');
            prevTasks = summaries;
        }
        const nextCooldowns = snapshot.state?.cooldowns;
        if (!cooldownMapMatches(nextCooldowns, prevCooldowns)) {
            deltaFrame.cooldowns = copyCooldownMap(nextCooldowns ?? EMPTY_COOLDOWNS);
            deltaKeys.push('cooldowns');
            prevCooldowns = copyCooldownMap(nextCooldowns ?? EMPTY_COOLDOWNS);
        }
        const overallToday = snapshot.windowStats?.overall?.today;
        const ds = snapshot.deepseekStats;
        let cooldownCount = 0;
        let cooldownUntilMs = 0;
        if (nextCooldowns) {
            for (const key in nextCooldowns) {
                if (!Object.prototype.hasOwnProperty.call(nextCooldowns, key))
                    continue;
                const entry = nextCooldowns[key];
                if (!entry)
                    continue;
                const untilMs = Date.parse(entry.until);
                if (Number.isFinite(untilMs) && untilMs > lastSnapshotNowMs) {
                    cooldownCount += 1;
                    if (untilMs > cooldownUntilMs)
                        cooldownUntilMs = untilMs;
                }
            }
        }
        const stateDeepseek = snapshot.state?.deepseek;
        const balanceCny = typeof stateDeepseek?.balanceCny === 'number' && Number.isFinite(stateDeepseek.balanceCny)
            ? stateDeepseek.balanceCny
            : null;
        const wbCreditsRaw = snapshot.state?.workbuddy?.officialCredits;
        const workbuddyCredits = typeof wbCreditsRaw === 'number' && Number.isFinite(wbCreditsRaw) ? wbCreditsRaw : null;
        const counterPatch = {};
        let counterChanged = false;
        counterChanged = writeCounterIfChanged(counterPatch, prevTokenCounters, 'runTokens', runTokens) || counterChanged;
        counterChanged = writeCounterIfChanged(counterPatch, prevTokenCounters, 'todayTokens', numberOrZero(overallToday?.tokens)) || counterChanged;
        counterChanged = writeCounterIfChanged(counterPatch, prevTokenCounters, 'sessionTokens', numberOrZero(ds?.session?.totalTokens)) || counterChanged;
        counterChanged = writeCounterIfChanged(counterPatch, prevTokenCounters, 'deepseekTodayTokens', numberOrZero(ds?.today?.totalTokens)) || counterChanged;
        counterChanged = writeCounterIfChanged(counterPatch, prevTokenCounters, 'costCnyToday', numberOrZero(overallToday?.costCny)) || counterChanged;
        counterChanged = writeCounterIfChanged(counterPatch, prevTokenCounters, 'costUsdToday', numberOrZero(overallToday?.costUsd)) || counterChanged;
        counterChanged = writeCounterIfChanged(counterPatch, prevTokenCounters, 'creditsSpentToday', numberOrZero(overallToday?.creditsSpent)) || counterChanged;
        counterChanged = writeCounterIfChanged(counterPatch, prevTokenCounters, 'window5hUnitsToday', numberOrZero(overallToday?.window5hUnits)) || counterChanged;
        counterChanged = writeCounterIfChanged(counterPatch, prevTokenCounters, 'balanceCny', balanceCny) || counterChanged;
        counterChanged = writeCounterIfChanged(counterPatch, prevTokenCounters, 'workbuddyCredits', workbuddyCredits) || counterChanged;
        counterChanged = writeCounterIfChanged(counterPatch, prevTokenCounters, 'cooldownCount', cooldownCount) || counterChanged;
        counterChanged = writeCounterIfChanged(counterPatch, prevTokenCounters, 'cooldownUntilMs', cooldownUntilMs) || counterChanged;
        if (counterChanged) {
            deltaFrame.tokenCounters = counterPatch;
            deltaKeys.push('tokenCounters');
        }
        if (deltaKeys.length === 0)
            return undefined;
        const delta = {
            version: 1,
            revision: liveDeltaRevision + 1,
        };
        if (snapshot.revision !== undefined)
            delta.snapshotRevision = snapshot.revision;
        for (let i = 0; i < deltaKeys.length; i += 1) {
            const key = deltaKeys[i];
            delta[key] = deltaFrame[key];
        }
        for (let i = 0; i < deltaKeys.length; i += 1) {
            delete deltaFrame[deltaKeys[i]];
        }
        liveDeltaRevision += 1;
        return delta;
    };
    const clearCoalesceTimer = () => {
        if (coalesceTimer) {
            clearTimeout(coalesceTimer);
            coalesceTimer = null;
        }
    };
    const clearSettledTimer = () => {
        if (settledTimer) {
            clearTimeout(settledTimer);
            settledTimer = null;
        }
    };
    const emitEnrichedState = (forceFull = true) => {
        if (hubStopped || !hasBroadcastSink)
            return;
        let snapshot;
        try {
            snapshot = runtime.getPublicSnapshot();
        }
        catch {
            return;
        }
        if (options.onStateBroadcast) {
            const snapshotRevision = typeof snapshot.revision === 'number' ? snapshot.revision : -1;
            if (forceFull || snapshotRevision !== lastFullBroadcastRevision) {
                lastFullBroadcastRevision = snapshotRevision;
                try {
                    options.onStateBroadcast(snapshot);
                }
                catch {
                    /* broadcast listeners must not break the hub */
                }
            }
        }
        if (options.onLiveDeltaBroadcast) {
            try {
                const delta = buildLiveDelta(snapshot);
                if (delta)
                    options.onLiveDeltaBroadcast(delta);
            }
            catch {
                /* live delta listeners must not break the hub */
            }
        }
        // Push the one-shot settled -> idle transition without polling.
        if (snapshot.visualState?.phase === 'settled') {
            if (!settledTimer) {
                settledTimer = setTimeout(() => {
                    settledTimer = null;
                    emitEnrichedState(true);
                }, hudVisualState_1.SETTLED_DURATION_MS + 25);
                settledTimer.unref?.();
            }
        }
        else {
            clearSettledTimer();
        }
    };
    const emitImmediateState = () => {
        if (hubStopped)
            return;
        lastBroadcastAt = Date.now();
        clearCoalesceTimer();
        if (pendingBroadcast) {
            clearTimeout(pendingBroadcast);
            pendingBroadcast = null;
        }
        emitEnrichedState(true);
    };
    const throttledBroadcast = () => {
        if (suppressTelemetryBroadcast || hubStopped)
            return;
        if (!hasBroadcastSink)
            return;
        const now = Date.now();
        const elapsed = now - lastBroadcastAt;
        if (elapsed >= 250) {
            lastBroadcastAt = now;
            clearCoalesceTimer();
            if (pendingBroadcast) {
                clearTimeout(pendingBroadcast);
                pendingBroadcast = null;
            }
            emitEnrichedState(false);
            return;
        }
        if (pendingBroadcast)
            return;
        pendingBroadcast = setTimeout(() => {
            pendingBroadcast = null;
            lastBroadcastAt = Date.now();
            emitEnrichedState(false);
        }, 250 - elapsed);
        pendingBroadcast.unref?.();
    };
    // v28 T2 — coalesce store-driven state changes (50-250ms) instead of
    // broadcasting synchronously on every commit.
    const STATE_BROADCAST_COALESCE_MS = 100;
    const scheduleBroadcast = () => {
        if (hubStopped || !hasBroadcastSink)
            return;
        const now = Date.now();
        // Leading-edge immediate when the broadcast window is clear; bursts within
        // the window coalesce into one trailing broadcast (bounded <= 250ms).
        if (!coalesceTimer && !pendingBroadcast && now - lastBroadcastAt >= STATE_BROADCAST_COALESCE_MS) {
            lastBroadcastAt = now;
            emitEnrichedState(false);
            return;
        }
        if (coalesceTimer || pendingBroadcast)
            return;
        coalesceTimer = setTimeout(() => {
            coalesceTimer = null;
            throttledBroadcast();
        }, STATE_BROADCAST_COALESCE_MS);
        coalesceTimer.unref?.();
    };
    const freeProviderAuth = new freeProviderAuth_1.FreeProviderAuthManager({
        verifyKey: async (input) => {
            const blueprint = (0, freeProviderCatalog_1.findFreeProviderBlueprint)(input.providerId);
            if (!blueprint)
                return { ok: false, errorCode: 'unknown_provider' };
            try {
                const result = await (0, providerDiscovery_1.discoverProviderModelsForHub)({
                    store,
                    baseUrl: input.baseUrl,
                    apiFormat: input.apiFormat,
                    apiKey: input.apiKey,
                    providerHint: blueprint.id,
                    kind: 'api',
                }, {
                    ...(options.providerDiscoveryDeps ?? {}),
                    ...(options.env ? { env: options.env } : {}),
                    providerAccounts: providerAccountStore,
                });
                if (!result.ok)
                    return { ok: false, errorCode: 'verify_failed' };
                return {
                    ok: true,
                    models: result.models.map((m) => ({
                        id: m.id,
                        contextWindow: m.context_window,
                        isFree: m.is_free,
                    })),
                };
            }
            catch {
                return { ok: false, errorCode: 'verify_failed' };
            }
        },
        enroll: async (input) => {
            const blueprint = (0, freeProviderCatalog_1.findFreeProviderBlueprint)(input.providerId);
            if (!blueprint)
                return { ok: false, errorCode: 'unknown_provider' };
            const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
            const baseUrl = typeof input.baseUrl === 'string' ? input.baseUrl.trim() : '';
            if (!apiKey || !baseUrl)
                return { ok: false, errorCode: 'invalid_request' };
            try {
                const mappedModels = (input.models ?? [])
                    .filter((m) => Boolean(m && typeof m.id === 'string' && m.id))
                    .map((m) => ({
                    id: m.id,
                    context_window: m.contextWindow ?? 131072,
                    is_free: m.isFree ?? true,
                }));
                const result = (0, freeProviderOnboarding_1.enrollFreeProviderConfig)({
                    store,
                    blueprint,
                    apiKey,
                    baseUrl,
                    apiFormat: blueprint.apiFormat,
                    ...(mappedModels.length > 0 ? { models: mappedModels } : {}),
                });
                if (!result.ok)
                    return { ok: false, errorCode: result.errorCode || 'enroll_failed' };
                return { ok: true };
            }
            catch {
                return { ok: false, errorCode: 'enroll_failed' };
            }
        },
        onChange: () => {
            try {
                emitImmediateState();
            }
            catch {
                /* state broadcast is best-effort */
            }
        },
    });
    const telemetry = new telemetry_1.SubagentTelemetry({
        onUpdate: throttledBroadcast,
        onAbort: (id) => {
            try {
                return Boolean(tasks.abortTask(id));
            }
            catch {
                return false;
            }
        },
        onRecover: (activity) => {
            const checkpoint = activity.checkpoint;
            if (!checkpoint)
                return;
            try {
                store.setProviderSetting(checkpoint.providerId, {
                    selectedModel: checkpoint.modelId,
                    ...(checkpoint.thinkingLevel ? { thinkingLevel: checkpoint.thinkingLevel } : {}),
                });
            }
            catch {
                /* recovery best-effort */
            }
        },
    });
    let workbuddyModelsRef;
    let workbuddyModelsRefs = [];
    const quota = new index_1.QuotaManager({
        store,
        hubDir,
        resolveDeps,
        onFreeQuotaAlert: (alert) => {
            try {
                store.emitFlash({
                    kind: alert.code === 'free_quota_exhausted_fallback' ? 'fallback' : 'warning',
                    text: `${alert.code}: ${alert.message}`,
                    provider: 'workbuddy',
                    model: alert.modelId,
                });
            }
            catch {
                /* flash broadcast errors must not break the quota engine */
            }
        },
        onMultiplierDrift: (modelId, creditsUsed) => {
            for (const manager of workbuddyModelsRefs) {
                try {
                    manager.verifyMultiplierDrift(modelId, creditsUsed);
                }
                catch {
                    /* drift strip is best-effort */
                }
            }
        },
    });
    const getWbConfigSourceProvider = (sourceId) => {
        const providers = store.getConfigs().providers.providers;
        return (providers.find((provider) => provider.id === sourceId) ??
            (sourceId === workbuddyProfiles_1.WORKBUDDY_SOURCE_CN
                ? providers.find((provider) => provider.id === 'workbuddy')
                : undefined));
    };
    const buildWorkbuddyModelsManager = (sourceId) => {
        const sourceState = store.getWorkbuddySourceState(sourceId);
        const provider = getWbConfigSourceProvider(sourceId);
        const fallbackTimezone = sourceId === workbuddyProfiles_1.WORKBUDDY_SOURCE_INTL
            ? timezone_1.DEFAULT_RESET_TIMEZONE_INTL
            : timezone_1.DEFAULT_RESET_TIMEZONE_CN;
        const resetTimezone = (0, timezone_1.normalizeResetTimezone)(sourceState?.resetTimezone ?? provider?.resetTimezone, fallbackTimezone);
        let probeFn;
        if (options.workbuddyModelsProbe !== undefined) {
            probeFn = options.workbuddyModelsProbe(sourceId);
        }
        else if (options.cliReady === undefined && detectedCli?.available) {
            const binary = detectedCli;
            probeFn = () => (0, cliSubagent_1.probeWorkbuddyCliModels)({
                binary,
                sourceId,
                env: options.env,
            });
        }
        return new workbuddyModels_1.WorkbuddyModelsManager(hubDir, Date.now, undefined, {
            sourceId,
            resetTimezone,
            profileDir: (0, workbuddyProfiles_1.getWorkbuddyProfileDir)(hubDir, sourceId),
            ...(probeFn ? { probeFn } : {}),
            getFreeQuotas: (nowMs) => quota.getOAuthCredits(sourceId).getFreeQuotas(nowMs),
            onCatalogServerQuota: (snapshot, nowMs) => {
                try {
                    quota.getOAuthCredits(sourceId).scanCatalogFreeQuota(snapshot, { source: 'local_cache', nowMs });
                }
                catch {
                    /* passive catalog scan must never break runtime startup */
                }
            },
        });
    };
    const workbuddyModels = buildWorkbuddyModelsManager(workbuddyProfiles_1.WORKBUDDY_SOURCE_CN);
    const workbuddyModelsBySource = {
        [workbuddyProfiles_1.WORKBUDDY_SOURCE_CN]: workbuddyModels,
        [workbuddyProfiles_1.WORKBUDDY_SOURCE_INTL]: buildWorkbuddyModelsManager(workbuddyProfiles_1.WORKBUDDY_SOURCE_INTL),
    };
    workbuddyModelsRef = workbuddyModels;
    workbuddyModelsRefs = [workbuddyModelsBySource[workbuddyProfiles_1.WORKBUDDY_SOURCE_CN], workbuddyModelsBySource[workbuddyProfiles_1.WORKBUDDY_SOURCE_INTL]];
    const workbuddyAuth = options.workbuddyAuth ??
        (0, workbuddyAuthService_1.createWorkbuddyAuthService)({
            hubDir,
            store,
            quota,
            resolveBinary: () => (0, cliSubagent_1.resolveCliBinary)({ env: options.env }),
            ...(options.openExternal
                ? { openExternal: options.openExternal }
                : {}),
            onBroadcast: () => scheduleBroadcast(),
        });
    const refreshWorkbuddySummaryAfterCheckin = (sourceId) => {
        if (hubStopped)
            return;
        void quota
            .refreshWorkbuddyResourceSummary(sourceId, options.checkinFetch)
            .then((res) => {
            if (res.ok) {
                try {
                    emitImmediateState();
                }
                catch {
                    /* best-effort */
                }
            }
        })
            .catch(() => {
            /* best-effort */
        });
    };
    const checkinScheduler = new workbuddyCheckinScheduler_1.WorkbuddyCheckinScheduler({
        hubDir,
        sourceIds: workbuddyProfiles_1.WORKBUDDY_SOURCE_IDS,
        ...(options.checkinFetch ? { fetchFn: options.checkinFetch } : {}),
        onSettled: (sourceId, result) => {
            if (result.ok) {
                try {
                    quota.getOAuthCredits(sourceId).dismissCheckinToday();
                }
                catch {
                    /* local check-in marker is best-effort */
                }
                refreshWorkbuddySummaryAfterCheckin(sourceId);
            }
            else if (result.outcome === 'unsupported') {
                refreshWorkbuddySummaryAfterCheckin(sourceId);
            }
            try {
                emitImmediateState();
            }
            catch {
                /* state broadcast is best-effort */
            }
        },
    });
    const providerCheckinEnv = options.env ?? process.env;
    const providerRegistry = new types_1.ProviderRegistry()
        .registerCredentialAdapter((0, workbuddy_1.createWorkbuddyCredentialAdapter)('cn', { hubDir }))
        .registerCredentialAdapter((0, workbuddy_1.createWorkbuddyCredentialAdapter)('global', { hubDir }))
        .registerCredentialAdapter((0, trae_1.createTraeCredentialAdapter)('cn', { env: providerCheckinEnv }))
        .registerCredentialAdapter((0, trae_1.createTraeCredentialAdapter)('global', { env: providerCheckinEnv }))
        .registerCredentialAdapter((0, qoder_1.createQoderCredentialAdapter)('cn', {
        env: providerCheckinEnv,
        onDesktopCredentialResolved: () => {
            try {
                emitImmediateState();
            }
            catch {
                /* state refresh must not break credential reads */
            }
        },
    }))
        .registerCredentialAdapter((0, qoder_1.createQoderCredentialAdapter)('global', {
        env: providerCheckinEnv,
        onDesktopCredentialResolved: () => {
            try {
                emitImmediateState();
            }
            catch {
                /* state refresh must not break credential reads */
            }
        },
    }))
        .registerDriver((0, workbuddy_1.createWorkbuddyDriver)('cn'))
        .registerDriver((0, workbuddy_1.createWorkbuddyDriver)('global'))
        .registerDriver((0, trae_1.createTraeDriver)('cn'))
        .registerDriver((0, trae_1.createTraeDriver)('global'))
        .registerDriver((0, qoder_1.createQoderDriver)('cn', { env: providerCheckinEnv }))
        .registerDriver((0, qoder_1.createQoderDriver)('global', { env: providerCheckinEnv }));
    for (const adapter of Object.values(options.providerCheckinAdapters ?? {})) {
        if (adapter)
            providerRegistry.registerCredentialAdapter(adapter);
    }
    for (const driver of Object.values(options.providerCheckinDrivers ?? {})) {
        if (driver)
            providerRegistry.registerDriver(driver);
    }
    const providerCheckinScheduler = new providerCheckinScheduler_1.ProviderCheckinScheduler({
        hubDir,
        registry: providerRegistry,
        providerIds: types_1.SCHEDULED_PROVIDER_IDS,
        accountStore: providerAccountStore,
        ...(options.providerCheckinFetch ? { fetchFn: options.providerCheckinFetch } : {}),
        onSettled: () => {
            try {
                emitImmediateState();
            }
            catch {
                /* state broadcast is best-effort */
            }
        },
    });
    const cliAuthKeepalive = new cliAuthKeepalive_1.CliAuthKeepaliveService({
        hubDir,
        registry: providerRegistry,
        providerIds: types_1.SCHEDULED_PROVIDER_IDS,
        isProviderDisabled: (pid) => {
            const disabled = store.getState().disabledProviders ?? [];
            return disabled.some((d) => d.trim().toLowerCase() === pid.trim().toLowerCase());
        },
        getWorkbuddySources: () => {
            try {
                const snap = store.getPublicSnapshot();
                return (snap.workbuddySources ?? {});
            }
            catch {
                return {};
            }
        },
        onAuthAlert: () => {
            try {
                const cfg = store.getConfigs();
                const st = store.getState();
                const labels = cliAuthKeepalive
                    .getActiveAuthAlerts()
                    .map((a) => (a.accountId && a.accountId !== 'default' ? `${a.providerId}(${a.accountId})` : a.providerId));
                routerMemory.refreshRoutingCardCache({
                    providers: cfg.providers.providers,
                    disabledProviders: st.disabledProviders,
                    modeLabel: st.architecture?.mode ?? 'orchestrator',
                    authAlerts: labels,
                });
                emitImmediateState();
            }
            catch {
                /* best-effort routing card & HUD auth alert refresh */
            }
        },
    });
    store.setCliLoginChecker((providerId) => {
        try {
            const checkins = (0, providerCheckinSnapshot_1.buildProviderCheckinSnapshot)({
                providerCheckinScheduler,
                providerRegistry,
                providerAccounts: providerAccountStore,
            }).providerCheckins;
            const rec = checkins?.[providerId];
            if (!rec)
                return false;
            return rec.loggedIn === true;
        }
        catch {
            return false;
        }
    });
    const visualTracker = (0, hudVisualState_1.createHudVisualStateTracker)();
    let lastFallbackAtMs;
    let lastWarningAtMs;
    let lastWarningText = '';
    const buildHudSignals = (snapshot, nowMs, precomputedQuad, precomputedModels, precomputedQuadsBySource, precomputedModelsBySource) => {
        const signals = {};
        const processQuad = (quad, wbState) => {
            if (!quad)
                return;
            const wbEnabled = Boolean(wbState?.enabled) ||
                (typeof wbState?.quotaSource === 'string' && wbState.quotaSource !== 'unconfigured');
            try {
                if (quad.credentialHealth?.status === 'paused')
                    signals.credentialPaused = true;
                if (wbEnabled &&
                    Array.isArray(quad.actionAlerts) &&
                    quad.actionAlerts.some((alert) => alert && (alert.code === 'checkin_unclaimed' || alert.code === 'checkin_pending'))) {
                    signals.checkinPending = true;
                }
                if (typeof quad.expiringSoonCredits === 'number' && quad.expiringSoonCredits > 0) {
                    signals.expiringSoon = true;
                }
                const modelCooldowns = quad.modelCooldowns;
                if (modelCooldowns && typeof modelCooldowns === 'object') {
                    for (const entry of Object.values(modelCooldowns)) {
                        if (entry && typeof entry.untilMs === 'number' && entry.untilMs > nowMs) {
                            signals.modelCooldown = true;
                            break;
                        }
                    }
                }
                // Amber todo dot only for >=85% free-quota near-limit; no red anomaly glow.
                if (Array.isArray(quad.actionAlerts) &&
                    quad.actionAlerts.some((alert) => alert && alert.code === 'free_quota_near_limit')) {
                    signals.hasPendingTodo = true;
                }
            }
            catch {
                /* WorkBuddy quad telemetry is best-effort */
            }
        };
        const processModels = (models) => {
            try {
                if (Array.isArray(models?.models) &&
                    models.models.some((model) => model.driftDetected === true)) {
                    signals.multiplierDrift = true;
                }
            }
            catch {
                /* multiplier drift check is best-effort */
            }
        };
        for (const sourceId of workbuddyProfiles_1.WORKBUDDY_SOURCE_IDS) {
            const wbState = sourceId === workbuddyProfiles_1.WORKBUDDY_SOURCE_CN
                ? (snapshot.state?.workbuddySources?.[sourceId] ?? snapshot.state?.workbuddy)
                : snapshot.state?.workbuddySources?.[sourceId];
            let quad = precomputedQuadsBySource?.[sourceId];
            if (quad === undefined) {
                try {
                    quad = quota.getOAuthCredits(sourceId).getQuadState(nowMs);
                }
                catch {
                    quad = undefined;
                }
            }
            if (quad === undefined &&
                sourceId === workbuddyProfiles_1.WORKBUDDY_SOURCE_CN &&
                precomputedQuad !== undefined) {
                quad = precomputedQuad;
            }
            processQuad(quad, wbState);
            let models = precomputedModelsBySource?.[sourceId];
            if (models === undefined) {
                try {
                    models = workbuddyModelsBySource[sourceId].getSnapshot(nowMs);
                }
                catch {
                    models = undefined;
                }
            }
            if (models === undefined &&
                sourceId === workbuddyProfiles_1.WORKBUDDY_SOURCE_CN &&
                precomputedModels !== undefined) {
                models = precomputedModels;
            }
            processModels(models);
        }
        if (typeof lastFallbackAtMs === 'number' &&
            nowMs - lastFallbackAtMs >= 0 &&
            nowMs - lastFallbackAtMs < hudVisualState_1.FALLBACK_SIGNAL_TTL_MS) {
            signals.fallbackActive = true;
        }
        if (typeof lastWarningAtMs === 'number' &&
            nowMs - lastWarningAtMs >= 0 &&
            nowMs - lastWarningAtMs < hudVisualState_1.FALLBACK_SIGNAL_TTL_MS &&
            /drift|multiplier/i.test(lastWarningText)) {
            signals.multiplierDrift = true;
        }
        return signals;
    };
    const workbuddyProfileLock = new workspaceLock_1.WorkbuddyProfileLock();
    const localModelLifecycle = new localModelLifecycle_1.LocalModelLifecycleManager({
        config: (0, localModelLifecycle_1.normalizeLocalModelIdleConfig)(store.getState().localModelLifecycle),
        ...(options.localModelLifecycle?.fetch ? { fetch: options.localModelLifecycle.fetch } : {}),
        ...(options.localModelLifecycle?.now ? { now: options.localModelLifecycle.now } : {}),
        ...(options.localModelLifecycle?.checkIntervalMs !== undefined
            ? { checkIntervalMs: options.localModelLifecycle.checkIntervalMs }
            : {}),
        resolveEndpoint: (providerId) => {
            const provider = store.getVisibleProviders().find((entry) => entry.id === providerId);
            return provider?.category === 'local' ? provider.baseUrl || provider.endpoint : undefined;
        },
        onStateChange: () => {
            try {
                if (!hubStopped)
                    scheduleBroadcast();
            }
            catch {
                /* lifecycle state updates must not break the hub */
            }
        },
    });
    store.setLocalModelStatusProvider(() => localModelLifecycle.getStatus());
    const traeWorkerOverrides = options.traeWorker ?? {};
    const traeWorker = new traeWorkerManager_1.TraeWorkerManager({
        ...traeWorkerOverrides,
        hubDir,
        now: traeWorkerOverrides.now ?? (() => Date.now()),
        onStatusChange: () => {
            try {
                if (!hubStopped)
                    emitImmediateState();
            }
            catch {
                /* TRAE worker status broadcast must not break the worker */
            }
        },
        onCooldown: ({ until, reason, retryAfterSec }) => {
            try {
                for (const provider of store.getConfigs().providers.providers) {
                    if (provider.driver !== 'ide')
                        continue;
                    for (const model of provider.models ?? []) {
                        store.setCooldown(`${provider.id}:${model.id}`, {
                            until,
                            reason,
                            ...(Number.isFinite(retryAfterSec) ? { retryAfterSec } : {}),
                        });
                    }
                }
            }
            catch {
                /* cooldown mirror must not break the worker */
            }
        },
    });
    localModelLifecycle.registerManagedStopper('trae_local', () => traeWorker.stop(), 'ide');
    const cdpBrowser = new cdpBrowser_1.CdpBrowserManager({
        hubDir,
        onActivity: (phase) => {
            try {
                if (phase === 'start') {
                    localModelLifecycle.markStart('browser_cdp:active', 'browser_cdp', 'edge/chrome', undefined, 'ide');
                }
                else {
                    localModelLifecycle.markEnd('browser_cdp:active');
                }
            }
            catch {
                /* browser lifecycle tracking must never break task execution */
            }
        },
    });
    localModelLifecycle.registerManagedStopper('browser_cdp', () => cdpBrowser.stop(), 'ide');
    const authBrowser = new authBrowserManager_1.AuthBrowserManager({
        hubDir,
        onActivity: (phase) => {
            try {
                if (phase === 'start') {
                    localModelLifecycle.markStart('browser_auth:active', 'browser_auth', 'edge/chrome (auth)', undefined, 'ide');
                }
                else {
                    localModelLifecycle.markEnd('browser_auth:active');
                }
            }
            catch {
                /* browser lifecycle tracking must never break task execution */
            }
        },
    });
    localModelLifecycle.registerManagedStopper('browser_auth', () => authBrowser.stop(), 'ide');
    const routerMemory = new middleware_1.RouterMemoryMiddleware({ hubDir });
    try {
        const initialCfg = store.getConfigs();
        const initialHubState = store.getState();
        routerMemory.refreshRoutingCardCache({
            providers: initialCfg.providers.providers,
            disabledProviders: initialHubState.disabledProviders,
            modeLabel: initialHubState.architecture?.mode ?? 'orchestrator',
        });
    }
    catch {
        /* initial routing card cache refresh is best-effort */
    }
    const tasks = new taskManager_1.TaskManager({
        store,
        quota,
        workbuddyModels,
        workbuddyModelsBySource,
        hubDir,
        telemetry,
        analytics,
        routerMemory,
        profileLock: workbuddyProfileLock,
        providerAccounts: providerAccountStore,
        traeWorker,
        cdpBrowser,
        authBrowser,
        dynamicMaxConcurrent: () => {
            try {
                const nowMs = Date.now();
                const cfg = store.getConfigs();
                const st = store.getState();
                const disabled = new Set((st.disabledProviders ?? []).map((id) => id.trim().toLowerCase()));
                const runningByProvider = new Map();
                for (const t of st.tasks ?? []) {
                    if (t && t.status === 'running' && t.provider) {
                        const pid = String(t.provider).trim().toLowerCase();
                        runningByProvider.set(pid, (runningByProvider.get(pid) ?? 0) + 1);
                    }
                }
                let globalCap = 0;
                let globalFree = 0;
                let routableProviders = 0;
                for (const p of cfg.providers.providers ?? []) {
                    const pid = String(p.id ?? '').trim().toLowerCase();
                    if (!pid || p.enabled === false || disabled.has(pid))
                        continue;
                    if (pid === 'agy_official' || pid === 'deepseek' || pid.startsWith('deepseek-') || pid.startsWith('deepseek_'))
                        continue;
                    const provCooldown = st.cooldowns?.[p.id] ?? st.cooldowns?.[`${p.id}:*`] ?? st.cooldowns?.[`prov:${p.id}`];
                    if (provCooldown?.until && Date.parse(provCooldown.until) > nowMs)
                        continue;
                    const isLocal = p.category === 'local' || pid.includes('ollama') || pid.includes('localai');
                    const drv = String(p.driver ?? '').trim().toLowerCase();
                    const isCli = drv === 'workbuddy_cli' ||
                        drv === 'qoder_cli' ||
                        drv === 'trae_cli' ||
                        drv === 'cli' ||
                        pid.startsWith('workbuddy') ||
                        pid.startsWith('qoder') ||
                        pid.startsWith('trae');
                    let baseCap = isLocal ? 1 : isCli ? 1 : 4;
                    if (isCli && providerAccountStore) {
                        try {
                            const accts = providerAccountStore.listAccounts(p.id);
                            if (accts.length > 0)
                                baseCap = accts.length;
                        }
                        catch {
                            /* fallback to 1 */
                        }
                    }
                    const learned = store.getLearnedMaxConcurrency?.(p.id);
                    const effectiveCap = typeof learned === 'number' && Number.isFinite(learned)
                        ? Math.max(1, Math.min(baseCap, learned))
                        : baseCap;
                    const inFlight = runningByProvider.get(pid) ?? 0;
                    routableProviders += 1;
                    globalCap += effectiveCap;
                    globalFree += Math.max(0, effectiveCap - inFlight);
                }
                return {
                    globalCap: Math.min(64, globalCap),
                    globalFree: Math.min(64, globalFree),
                    routableProviders,
                };
            }
            catch {
                return { globalCap: 4 };
            }
        },
        ...(options.onDeepseekUsage ? { onDeepseekUsage: options.onDeepseekUsage } : {}),
        onLocalModelActivity: (activity) => {
            try {
                const provider = store.getVisibleProviders().find((entry) => entry.id === activity.providerId);
                if (!isTrackableIdleProvider(activity.providerId, provider?.driver, provider?.category))
                    return;
                const category = classifyIdleShutdownCategory(activity.providerId, provider?.driver, provider?.category);
                const endpoint = activity.endpoint || provider?.baseUrl || provider?.endpoint;
                if (activity.phase === 'start') {
                    localModelLifecycle.markStart(activity.key, activity.providerId, activity.modelId, endpoint, category);
                }
                else {
                    localModelLifecycle.markEnd(activity.key);
                }
            }
            catch {
                /* local model lifecycle must never break task execution */
            }
        },
        ...(options.loadCustomModels ? { resolveDeps } : {}),
        cliReady,
        ...(detectedCli?.available ? { cliBinary: detectedCli } : {}),
        ...(options.compaction ? { compaction: options.compaction } : {}),
    });
    const groupScheduler = new providerGroupScheduler_1.ProviderGroupScheduler({
        store,
        tasks,
        providerCheckins: () => (0, providerCheckinSnapshot_1.buildProviderCheckinSnapshot)({
            providerCheckinScheduler,
            providerRegistry,
            providerAccounts: providerAccountStore,
        }).providerCheckins,
        onChange: () => {
            try {
                emitImmediateState();
            }
            catch {
                /* broadcast listeners must never break scheduling */
            }
        },
    });
    let lastArchSolo = (0, contractV1_1.resolveArchitecturePolicy)(store.getState().architecture).mode === 'solo';
    const unsubGroupSoloGuard = store.onStateChange(() => {
        try {
            const soloNow = (0, contractV1_1.resolveArchitecturePolicy)(store.getState().architecture).mode === 'solo';
            if (soloNow && !lastArchSolo)
                groupScheduler.abortActiveJobs();
            lastArchSolo = soloNow;
        }
        catch {
            /* architecture guard is best-effort */
        }
    });
    const unsubState = hasBroadcastSink
        ? store.onStateChange(() => {
            scheduleBroadcast();
        })
        : () => undefined;
    const unsubFlash = store.onFlash((event) => {
        if (event.kind === 'fallback') {
            lastFallbackAtMs = event.timestamp;
        }
        else if (event.kind === 'warning') {
            lastWarningAtMs = event.timestamp;
            lastWarningText = event.text || '';
        }
        try {
            options.onFlashBroadcast?.(event);
        }
        catch {
            /* flash listeners must not break the hub */
        }
    });
    /**
     * Handle a `POST /_hub/telemetry/report` payload from external workers
     * (e.g. ds_job.py). Feeds telemetry, analytics, and deepseek usage.
     */
    const lookupModelPricing = (providerId, modelId) => {
        try {
            const cfg = store.getConfigs();
            const providers = cfg?.providers?.providers || [];
            const provider = providers.find((p) => p.id === providerId) ||
                providers.find((p) => p.id === providerId.split(':')[0]);
            const model = provider?.models?.find((m) => m.id === modelId) ||
                provider?.models?.find((m) => modelId.endsWith(':' + m.id)) ||
                provider?.models?.[0];
            if (!model)
                return undefined;
            return {
                ...(model.is_free !== undefined ? { is_free: model.is_free } : {}),
                ...(model.price_per_1m_in !== undefined ? { price_per_1m_in: model.price_per_1m_in } : {}),
                ...(model.price_per_1m_out !== undefined ? { price_per_1m_out: model.price_per_1m_out } : {}),
                ...(model.price_per_1m_cache_read !== undefined ? { price_per_1m_cache_read: model.price_per_1m_cache_read } : {}),
                ...(model.price_currency !== undefined ? { price_currency: model.price_currency } : {}),
            };
        }
        catch {
            return undefined;
        }
    };
    const onTelemetryReport = (payload) => {
        const id = typeof payload.id === 'string' ? payload.id : '';
        if (!id)
            return;
        const phase = payload.phase;
        const providerId = typeof payload.providerId === 'string' && payload.providerId ? payload.providerId : 'deepseek';
        const modelId = typeof payload.modelId === 'string' && payload.modelId ? payload.modelId : providerId;
        if (phase === 'start') {
            telemetry.beginActivity({
                id,
                source: payload.source || 'hub_mcp',
                providerId,
                modelId,
            });
            emitImmediateState();
            return;
        }
        if (phase === 'error') {
            const message = String(payload.errorMessage || 'Worker error');
            telemetry.recordProviderError(id, {
                status: typeof payload.status === 'number' ? payload.status : undefined,
                message,
                fatal: true,
            });
            telemetry.endActivity(id, { status: 'failed', errorMessage: message });
            emitImmediateState();
            return;
        }
        if (phase === 'end') {
            const inputTokens = num(payload.inputTokens);
            const outputTokens = num(payload.outputTokens);
            const cacheHitTokens = num(payload.cacheHitTokens);
            const cacheMissTokens = num(payload.cacheMissTokens);
            const reasoningTokens = num(payload.reasoningTokens);
            const totalTokens = num(payload.totalTokens);
            const elapsedSec = num(payload.elapsedSec);
            const tokensPerSec = elapsedSec !== undefined && elapsedSec > 0
                ? Math.round(((outputTokens || totalTokens || 0) / elapsedSec) * 10) / 10
                : undefined;
            const status = payload.status === 'failed' ? 'failed' : payload.status === 'aborted' ? 'aborted' : 'completed';
            const costUsd = num(payload.costUsd);
            const costCny = num(payload.costCny);
            const creditsSpent = num(payload.creditsSpent) ?? num(payload.creditsUsed);
            const window5hUnits = num(payload.window5hUnits);
            telemetry.endActivity(id, {
                status,
                ...(inputTokens !== undefined ? { inputTokens } : {}),
                ...(outputTokens !== undefined ? { outputTokens } : {}),
                ...(cacheHitTokens !== undefined ? { cacheHitTokens } : {}),
                ...(cacheMissTokens !== undefined ? { cacheMissTokens } : {}),
                ...(totalTokens !== undefined ? { totalTokens } : {}),
            });
            const modelPricing = lookupModelPricing(providerId, modelId);
            analytics.record({
                providerId,
                ...(modelPricing ? { modelPricing } : {}),
                ...(cacheHitTokens !== undefined ? { inputCacheHit: cacheHitTokens } : {}),
                ...(cacheMissTokens !== undefined ? { inputCacheMiss: cacheMissTokens } : {}),
                ...(inputTokens !== undefined ? { inputTokens } : {}),
                ...(outputTokens !== undefined ? { outputTokens } : {}),
                ...(tokensPerSec !== undefined ? { tokensPerSec } : {}),
                ...(costUsd !== undefined ? { costUsd } : {}),
                ...(costCny !== undefined ? { costCny } : {}),
                ...(creditsSpent !== undefined ? { creditsSpent } : {}),
                ...(window5hUnits !== undefined ? { window5hUnits } : {}),
            });
            if (providerId === 'deepseek' && (inputTokens || outputTokens || totalTokens)) {
                const prevSuppress = suppressTelemetryBroadcast;
                suppressTelemetryBroadcast = true;
                try {
                    options.onDeepseekUsage?.({
                        model: modelId,
                        inputTokens: inputTokens || 0,
                        outputTokens: outputTokens || 0,
                        ...(cacheHitTokens !== undefined ? { cacheHitTokens } : {}),
                        ...(cacheMissTokens !== undefined ? { cacheMissTokens } : {}),
                        ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
                    });
                }
                catch {
                    /* usage listeners must not break telemetry */
                }
                finally {
                    suppressTelemetryBroadcast = prevSuppress;
                }
            }
            emitImmediateState();
        }
    };
    const swarm = new swarm_1.SwarmService({
        hubDir,
        isSwarmEnabled: (sid) => store.getSessionSwarmSettings(sid).enabled,
        getSwarmPolicy: (sid) => {
            const s = store.getSessionSwarmSettings(sid);
            return {
                exclusiveWrite: s.exclusiveWrite,
                allowWorkerSpawn: s.allowWorkerSpawn,
            };
        },
        getArchitectureMode: (sid) => {
            const st = store.getState();
            return st.sessionSettings?.[sid]?.architecture?.mode ?? st.architecture?.mode ?? 'orchestrator';
        },
        isIdeProvider: (providerId) => {
            const cfg = store.getConfigs().providers.providers.find((p) => p.id === providerId);
            return (0, swarm_1.isSwarmExcludedDriver)(cfg?.driver, cfg?.category);
        },
        executeMember: async (ctx) => {
            const request = {
                prompt: ctx.prompt,
                signal: ctx.signal,
                ...(ctx.cwd ? { cwd: ctx.cwd } : {}),
                ...(ctx.member.provider ? { engine: ctx.member.provider } : {}),
                ...(ctx.member.sessionId ? { session_id: ctx.member.sessionId } : {}),
                ...(ctx.member.writeDomain ? { writeDomain: ctx.member.writeDomain } : {}),
                ...(ctx.member.allowedPaths.length > 0 ? { allowedPaths: ctx.member.allowedPaths } : {}),
                ...(ctx.member.readOnly ? { readOnly: true } : { permissionMode: 'acceptEdits' }),
                excludeIdeProviders: true,
                swarm: {
                    runId: ctx.runId,
                    memberName: ctx.member.name,
                    postMessage: ctx.postMessage,
                    readMessages: ctx.readMessages,
                    ...(ctx.spawnHelper ? { spawnHelper: ctx.spawnHelper } : {}),
                },
            };
            const fn = ctx.member.tier === 'tier_fast' ? tasks.runOffload : tasks.runDelegate;
            const res = await fn.call(tasks, request);
            return {
                text: res.text,
                sessionId: res.sessionId,
                provider: res.provider,
                modifiedFiles: res.modifiedFiles,
            };
        },
        onChange: () => throttledBroadcast(),
    });
    const handleHttpRequest = (req, res) => (0, httpRoutes_1.handleHubRequest)(req, res, {
        store,
        tasks,
        quota,
        profileLock: workbuddyProfileLock,
        workbuddyModels,
        workbuddyModelsBySource,
        workbuddyAuth,
        checkinScheduler,
        providerCheckinScheduler,
        cliAuthKeepalive,
        providerAccounts: providerAccountStore,
        freeProviderAuth,
        broadcastState: () => emitImmediateState(),
        providerRegistry,
        localModelLifecycle,
        groupScheduler,
        traeWorker,
        swarm,
        authBrowser,
        ...(options.openExternal ? { openExternal: options.openExternal } : {}),
        hubDir,
        cliReady,
        token,
        instance,
        advisorCoordinator,
        telemetry,
        analytics,
        routerMemory,
        onTelemetryReport,
        visualTracker,
        getHudSignals: buildHudSignals,
        getCompactionConfig: () => store.getCompactionConfig(),
        ...(options.env ? { env: options.env } : {}),
        ...(options.getDeepseekStats ? { getDeepseekStats: options.getDeepseekStats } : {}),
        ...(options.pricingCatalog ? { pricingCatalog: options.pricingCatalog } : {}),
        ...(options.providerPricingDeps ? { providerPricingDeps: options.providerPricingDeps } : {}),
        ...(options.providerDiscoveryDeps ? { providerDiscoveryDeps: options.providerDiscoveryDeps } : {}),
    });
    const attachToExternalServer = options.attachToExternalServer === true;
    let server;
    if (attachToExternalServer) {
        // External server (e.g. the proxy) owns the socket; we only expose handleHttpRequest.
        server = undefined;
    }
    else {
        server = http.createServer((req, res) => {
            const handled = handleHttpRequest(req, res);
            if (!handled) {
                res.writeHead(404, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: 'not_found' }));
            }
        });
    }
    let boundPort = 0;
    const host = options.host ?? '127.0.0.1';
    // Declared with `let` so `stop()` can clear and null them without a
    // "Assignment to constant variable" TypeError.
    let hangingTimer = null;
    const runtime = {
        instance,
        get port() {
            return boundPort;
        },
        token,
        store,
        tasks,
        quota,
        analytics,
        telemetry,
        workbuddyModels,
        workbuddyAuth,
        groupScheduler,
        traeWorker,
        swarm,
        checkinScheduler,
        providerRegistry,
        providerCheckinScheduler,
        providerAccounts: providerAccountStore,
        freeProviderAuth,
        localModelLifecycle,
        authBrowser,
        hubDir,
        workbuddyModelsBySource,
        server,
        advisorCoordinator,
        ...(options.pricingCatalog ? { pricingCatalog: options.pricingCatalog } : {}),
        ...(options.providerPricingDeps ? { providerPricingDeps: options.providerPricingDeps } : {}),
        ...(options.providerDiscoveryDeps ? { providerDiscoveryDeps: options.providerDiscoveryDeps } : {}),
        ...(options.env ? { env: options.env } : {}),
        handleHttpRequest,
        bindRuntimePort(port) {
            boundPort = port;
            const owner = attachToExternalServer ? 'desktop' : 'daemon';
            const prev = (0, stateStore_1.readRuntimeFile)(hubDir);
            if (owner === 'desktop') {
                // Desktop built-in Hub is the single authority for HUD + MCP:
                // gracefully retire any standalone background daemon that started first.
                if (prev && prev.pid > 0 && prev.pid !== process.pid && prev.owner !== 'desktop') {
                    try {
                        process.kill(prev.pid, 'SIGTERM');
                    }
                    catch {
                        /* already exited or EPERM */
                    }
                }
            }
            else if (prev && prev.owner === 'desktop' && prev.pid > 0 && prev.pid !== process.pid) {
                let desktopAlive = false;
                try {
                    process.kill(prev.pid, 0);
                    desktopAlive = true;
                }
                catch (err) {
                    desktopAlive = err?.code === 'EPERM';
                }
                if (desktopAlive) {
                    // Do not steal runtime.json from a live Desktop built-in Hub.
                    return prev;
                }
            }
            const info = { version: 1, port, pid: process.pid, instance, token, owner };
            (0, stateStore_1.writeRuntimeFile)(hubDir, info);
            return info;
        },
        getPublicSnapshot() {
            const nowMs = Date.now();
            lastSnapshotNowMs = nowMs;
            const deepseekStats = options.getDeepseekStats ? options.getDeepseekStats() : undefined;
            const liveDeepseek = extractDeepseekBalanceFromStats(deepseekStats);
            const memoryScorer = (node, taskProfile) => {
                try {
                    const profile = taskProfile;
                    const locked = store.getState().routing?.lockedTarget;
                    return routerMemory.scoreCandidate({
                        provider: node.provider,
                        model: node.model,
                        taskType: (0, middleware_1.mapClassifierTaskType)(profile?.taskType),
                        complexity: (profile?.complexity ?? 'medium'),
                        estInputTokens: 2000,
                        strategy: typeof locked === 'string' && locked.includes('free') ? 'free_first' : 'balanced',
                    });
                }
                catch {
                    return null;
                }
            };
            const base = store.getPublicSnapshot(deepseekStats, { memoryScorer });
            base.advisor = advisorCoordinator.getSnapshotSummary();
            if (liveDeepseek) {
                const prevState = base.state;
                const prevQuota = prevState.quotas?.deepseek;
                if (prevState.deepseek?.balanceCny !== liveDeepseek.balance ||
                    prevQuota?.balance !== liveDeepseek.balance ||
                    prevQuota?.currency !== liveDeepseek.currency) {
                    base.state = {
                        ...prevState,
                        deepseek: { ...prevState.deepseek, balanceCny: liveDeepseek.balance },
                        quotas: {
                            ...(prevState.quotas ?? {}),
                            deepseek: {
                                ...(prevQuota ?? {
                                    providerId: 'deepseek',
                                    driver: 'balance_api',
                                    source: 'deepseek_monitor',
                                }),
                                providerId: 'deepseek',
                                driver: prevQuota?.driver || 'balance_api',
                                source: prevQuota?.source || 'deepseek_monitor',
                                status: liveDeepseek.isAvailable ? 'ok' : 'warn',
                                balance: liveDeepseek.balance,
                                currency: liveDeepseek.currency,
                                updatedAt: liveDeepseek.updatedAt || prevQuota?.updatedAt || new Date(nowMs).toISOString(),
                            },
                        },
                    };
                }
            }
            const telemetrySnapshot = telemetry.getSnapshot(nowMs);
            const dailyStats = analytics.getProviderDailyStats(nowMs);
            const providers = base.providers;
            let providerIdsValid = cachedProviderIds.length === providers.length;
            if (providerIdsValid) {
                for (let i = 0; i < providers.length; i += 1) {
                    if (providers[i].id !== cachedProviderIds[i]) {
                        providerIdsValid = false;
                        break;
                    }
                }
            }
            if (!providerIdsValid) {
                cachedProviderIds.length = providers.length;
                for (let i = 0; i < providers.length; i += 1)
                    cachedProviderIds[i] = providers[i].id;
            }
            const providerStats = (0, telemetry_1.applyDeepseekStatsFallback)((0, telemetry_1.buildProviderStats)(telemetrySnapshot.providerStats, dailyStats, cachedProviderIds), deepseekStats);
            const currencyByProvider = refreshCurrencyMap(base.state?.quotas);
            windowStatsOptions.currencyByProvider = currencyByProvider;
            windowStatsOptions.providerIds = cachedProviderIds;
            windowStatsOptions.deepseekStats = deepseekStats;
            const windowStats = analytics.getWindowStats(nowMs, windowStatsOptions);
            base.activeSubagents = telemetrySnapshot.activeSubagents;
            base.errorAgentCount = telemetrySnapshot.errorAgentCount;
            base.tokensPerSec = telemetrySnapshot.tokensPerSec;
            base.providerStats = providerStats;
            base.windowStats = windowStats;
            if (telemetrySnapshot.lastSessionTopBurn) {
                base.lastSessionTopBurn = telemetrySnapshot.lastSessionTopBurn;
            }
            else {
                delete base.lastSessionTopBurn;
            }
            if (telemetrySnapshot.demiurgeMetrics) {
                base.demiurgeMetrics = telemetrySnapshot.demiurgeMetrics;
            }
            else {
                delete base.demiurgeMetrics;
            }
            const activeSource = (0, workbuddyProfiles_1.normalizeWorkbuddySourceId)(base.workbuddyActiveSource) ??
                store.getWorkbuddyActiveSource?.() ??
                workbuddyProfiles_1.WORKBUDDY_SOURCE_CN;
            const quadsBySource = {};
            const modelsBySource = {};
            const enrichedSources = {};
            let cnLoggedIn;
            let intlLoggedIn;
            let cnAuth;
            let intlAuth;
            const authEquals = (a, b) => a.state === b.state &&
                a.verifiedAt === b.verifiedAt &&
                a.lastAuthError === b.lastAuthError &&
                a.lastErrorCode === b.lastErrorCode;
            for (const sourceId of workbuddyProfiles_1.WORKBUDDY_SOURCE_IDS) {
                const baseSource = base.workbuddySources?.[sourceId];
                const sourceState = base.state?.workbuddySources?.[sourceId] ??
                    (sourceId === workbuddyProfiles_1.WORKBUDDY_SOURCE_CN ? base.state?.workbuddy : undefined) ??
                    store.getWorkbuddySourceState(sourceId);
                const profileDir = baseSource?.profileDir || (0, workbuddyProfiles_1.getWorkbuddyProfileDir)(hubDir, sourceId);
                const persistedAuth = sourceState?.auth
                    ? (0, workbuddyProfiles_1.normalizeWorkbuddyAuthInfo)(sourceState.auth)
                    : undefined;
                const auth = persistedAuth
                    ? persistedAuth
                    : (0, workbuddyProfiles_1.reconcileWorkbuddyAuthForProfile)(profileDir, undefined, sourceState?.loggedIn ?? baseSource?.loggedIn);
                if (!persistedAuth || !authEquals(persistedAuth, auth)) {
                    try {
                        store.setWorkbuddyConfig({ auth }, sourceId);
                    }
                    catch {
                        /* best-effort persistence */
                    }
                }
                const loggedIn = (0, workbuddyProfiles_1.isWorkbuddyAuthLoggedIn)(auth.state);
                if (sourceId === workbuddyProfiles_1.WORKBUDDY_SOURCE_CN) {
                    cnLoggedIn = loggedIn;
                    cnAuth = auth;
                }
                else {
                    intlLoggedIn = loggedIn;
                    intlAuth = auth;
                }
                const provider = getWbConfigSourceProvider(sourceId);
                const resetTimezone = (0, timezone_1.normalizeResetTimezone)(sourceState?.resetTimezone ?? baseSource?.resetTimezone ?? provider?.resetTimezone, sourceId === workbuddyProfiles_1.WORKBUDDY_SOURCE_INTL
                    ? timezone_1.DEFAULT_RESET_TIMEZONE_INTL
                    : timezone_1.DEFAULT_RESET_TIMEZONE_CN);
                let quad;
                try {
                    quad = (0, oauthCredits_1.projectPublicWorkbuddyQuad)(quota.getOAuthCredits(sourceId).getQuadState(nowMs, { includeLedgerSeen: false }));
                    quadsBySource[sourceId] = quad;
                }
                catch {
                    /* WorkBuddy quad telemetry is best-effort */
                }
                let modelsSnapshot;
                try {
                    modelsSnapshot = workbuddyModelsBySource[sourceId].getSnapshot(nowMs);
                    modelsBySource[sourceId] = modelsSnapshot;
                }
                catch {
                    /* WorkBuddy models snapshot is best-effort */
                }
                let freeQuota;
                try {
                    freeQuota = quota.getOAuthCredits(sourceId).getFreeQuota();
                }
                catch {
                    freeQuota = baseSource?.freeQuota;
                }
                const credentialHealth = quad?.credentialHealth ?? sourceState?.credentialHealth ?? baseSource?.credentialHealth;
                enrichedSources[sourceId] = {
                    ...(baseSource ?? {
                        providerId: sourceId,
                        label: provider?.label ?? (0, workbuddyProfiles_1.labelForWorkbuddySource)(sourceId),
                        edition: (0, workbuddyProfiles_1.editionForSourceId)(sourceId),
                        loggedIn,
                        auth,
                        profileDir,
                        profileIsolated: true,
                        resetTimezone,
                        selectedModel: sourceState?.selectedModel ?? 'workbuddy-default',
                    }),
                    providerId: sourceId,
                    label: baseSource?.label ?? provider?.label ?? (0, workbuddyProfiles_1.labelForWorkbuddySource)(sourceId),
                    edition: (0, workbuddyProfiles_1.editionForSourceId)(sourceId),
                    loggedIn,
                    auth,
                    profileDir,
                    profileIsolated: true,
                    resetTimezone,
                    selectedModel: sourceState?.selectedModel ?? baseSource?.selectedModel ?? 'workbuddy-default',
                    ...(baseSource?.config ? { config: baseSource.config } : {}),
                    ...(quad !== undefined ? { quad } : {}),
                    ...(modelsSnapshot !== undefined ? { models: modelsSnapshot } : {}),
                    ...(freeQuota !== undefined ? { freeQuota } : {}),
                    ...(credentialHealth !== undefined ? { credentialHealth } : {}),
                };
            }
            const prevState = base.state;
            const prevSources = prevState.workbuddySources;
            const cnAuthChanged = cnAuth !== undefined &&
                (prevState.workbuddy === undefined ||
                    prevState.workbuddy.loggedIn !== cnLoggedIn ||
                    !prevState.workbuddy.auth ||
                    !authEquals((0, workbuddyProfiles_1.normalizeWorkbuddyAuthInfo)(prevState.workbuddy.auth), cnAuth));
            const nextCnState = cnAuthChanged
                ? {
                    ...prevState.workbuddy,
                    ...(cnAuth !== undefined ? { auth: cnAuth } : {}),
                    ...(cnLoggedIn !== undefined ? { loggedIn: cnLoggedIn } : {}),
                }
                : prevState.workbuddy;
            const prevIntlState = prevSources?.[workbuddyProfiles_1.WORKBUDDY_SOURCE_INTL];
            const intlAuthChanged = prevIntlState !== undefined &&
                intlAuth !== undefined &&
                (prevIntlState.loggedIn !== intlLoggedIn ||
                    !prevIntlState.auth ||
                    !authEquals((0, workbuddyProfiles_1.normalizeWorkbuddyAuthInfo)(prevIntlState.auth), intlAuth));
            const nextIntlState = intlAuthChanged
                ? {
                    ...prevIntlState,
                    ...(intlAuth !== undefined ? { auth: intlAuth } : {}),
                    ...(intlLoggedIn !== undefined ? { loggedIn: intlLoggedIn } : {}),
                }
                : prevIntlState;
            if (nextCnState !== prevState.workbuddy || nextIntlState !== prevIntlState) {
                const nextSources = {
                    ...(prevSources ?? {}),
                    [workbuddyProfiles_1.WORKBUDDY_SOURCE_CN]: nextCnState ?? prevSources?.[workbuddyProfiles_1.WORKBUDDY_SOURCE_CN] ?? prevState.workbuddy,
                    ...(nextIntlState ? { [workbuddyProfiles_1.WORKBUDDY_SOURCE_INTL]: nextIntlState } : {}),
                };
                base.state = {
                    ...prevState,
                    workbuddy: nextSources[workbuddyProfiles_1.WORKBUDDY_SOURCE_CN] ?? prevState.workbuddy,
                    workbuddySources: nextSources,
                };
            }
            base.workbuddySources = enrichedSources;
            base.workbuddyActiveSource = activeSource;
            const checkinStates = {};
            for (const rec of checkinScheduler.getRecords()) {
                checkinStates[rec.sourceId] = {
                    sourceId: rec.sourceId,
                    lastBizDate: rec.lastBizDate,
                    status: rec.status,
                    lastAttemptAt: rec.lastAttemptAt,
                    nextRetryAt: rec.nextRetryAt,
                    retryCountToday: rec.retryCountToday,
                    lastErrorCode: rec.lastErrorCode,
                    running: checkinScheduler.isRunning(rec.sourceId),
                };
            }
            base.workbuddyCheckinStates = checkinStates;
            Object.assign(base, (0, providerCheckinSnapshot_1.buildProviderCheckinSnapshot)({
                providerCheckinScheduler,
                providerRegistry,
                providerAccounts: providerAccountStore,
            }));
            base.busyChannels = workbuddyProfileLock.listBusy(nowMs);
            base.providerGroupRuntime = groupScheduler.getRuntimeSnapshot();
            const workbuddyQuad = quadsBySource[activeSource] ?? quadsBySource[workbuddyProfiles_1.WORKBUDDY_SOURCE_CN];
            const workbuddyModelsSnapshot = modelsBySource[activeSource] ?? modelsBySource[workbuddyProfiles_1.WORKBUDDY_SOURCE_CN];
            if (workbuddyQuad !== undefined)
                base.workbuddyQuad = workbuddyQuad;
            if (workbuddyModelsSnapshot !== undefined)
                base.workbuddyModels = workbuddyModelsSnapshot;
            const hudSignals = buildHudSignals(base, nowMs, workbuddyQuad, workbuddyModelsSnapshot, quadsBySource, modelsBySource);
            lastComputedHudSignals = hudSignals;
            visualInputScratch.version = 1;
            visualInputScratch.state = base.state;
            visualInputScratch.providers = base.providers;
            visualInputScratch.deepseekStats = deepseekStats;
            visualInputScratch.activeSubagents = base.activeSubagents;
            visualInputScratch.errorAgentCount = base.errorAgentCount;
            visualInputScratch.hudSignals = hudSignals;
            visualInputScratch.workbuddyQuad = workbuddyQuad;
            visualInputScratch.workbuddyModels = workbuddyModelsSnapshot;
            visualInputScratch.workbuddySources = base.workbuddySources;
            visualInputScratch.workbuddyActiveSource = base.workbuddyActiveSource;
            visualInputHasher.writeObjectExcludingKey(visualInputScratch);
            const visualHashFirst = visualInputHasher.first;
            const visualHashSecond = visualInputHasher.second;
            let visualState;
            const canReuseVisual = hasVisualCache &&
                lastVisualState !== undefined &&
                visualHashFirst === lastVisualHashFirst &&
                visualHashSecond === lastVisualHashSecond &&
                (nowMs === lastVisualNowMs || lastVisualStaticIdle);
            if (canReuseVisual) {
                visualState = lastVisualState;
                lastVisualNowMs = nowMs;
            }
            else {
                visualState = visualTracker.update(visualInputScratch, nowMs);
                hasVisualCache = true;
                lastVisualHashFirst = visualHashFirst;
                lastVisualHashSecond = visualHashSecond;
                lastVisualNowMs = nowMs;
                lastVisualState = visualState;
                lastVisualStaticIdle =
                    visualState.phase === 'idle' &&
                        visualState.activeCount === 0 &&
                        visualState.anomalyLevel === 0 &&
                        visualState.anomalyCount === 0 &&
                        visualState.degradedReason === undefined &&
                        visualState.waitingSinceMs === undefined;
            }
            base.visualState = visualState;
            const freeAuthSession = freeProviderAuth.getPublicSession();
            if (freeAuthSession)
                base.freeAuthSession = freeAuthSession;
            base.traeWorker = traeWorker.getPublicStatus();
            base.swarm = swarm.getPublicSnapshot();
            const agySnap = agyOfficialCoordinator_1.sharedAgyOfficialCoordinator.getStatusSnapshot();
            base.state.agyOfficial = {
                ...agySnap.settings,
                activeGrant: agySnap.activeGrant,
                emergencyStop: agySnap.emergencyStop,
                discoveredModels: agySnap.catalog?.models ?? [],
                resolvedModelPreview: agySnap.resolvedPreviewModel,
                resolvedPreviewModel: agySnap.resolvedPreviewModel,
                accountParity: agySnap.accountParity,
            };
            let snapshotChanged = false;
            try {
                snapshotHasher.writeObjectExcludingKey(base, 'revision');
                const fpFirst = snapshotHasher.first;
                const fpSecond = snapshotHasher.second;
                if (!hasSnapshotFingerprint ||
                    fpFirst !== lastFingerprintFirst ||
                    fpSecond !== lastFingerprintSecond) {
                    hasSnapshotFingerprint = true;
                    lastFingerprintFirst = fpFirst;
                    lastFingerprintSecond = fpSecond;
                    snapshotChanged = true;
                }
            }
            catch {
                snapshotChanged = true;
            }
            if (snapshotChanged)
                snapshotRevision += 1;
            base.revision = snapshotRevision;
            return base;
        },
        handleProxyActivity(event) {
            if (!event || typeof event.id !== 'string' || !event.id)
                return;
            const phase = event.phase;
            const immediate = phase === 'start' || phase === 'end' || phase === 'error';
            const providerId = typeof event.providerId === 'string' && event.providerId ? event.providerId : 'custom';
            const modelId = typeof event.modelId === 'string' && event.modelId ? event.modelId : providerId;
            try {
                const provider = store.getVisibleProviders().find((entry) => entry.id === providerId);
                if (isTrackableIdleProvider(providerId, provider?.driver, provider?.category)) {
                    const category = classifyIdleShutdownCategory(providerId, provider?.driver, provider?.category);
                    const endpoint = provider?.baseUrl || provider?.endpoint;
                    if (phase === 'start') {
                        localModelLifecycle.markStart(`proxy:${event.id}`, providerId, modelId, endpoint, category);
                    }
                    else if (phase === 'end' || phase === 'error') {
                        localModelLifecycle.markEnd(`proxy:${event.id}`);
                    }
                }
            }
            catch {
                /* local model lifecycle must never break the proxy path */
            }
            const cacheHitTokens = typeof event.cacheHitTokens === 'number'
                ? event.cacheHitTokens
                : typeof event.cachedTokens === 'number'
                    ? event.cachedTokens
                    : undefined;
            let changed = false;
            const prevSuppress = suppressTelemetryBroadcast;
            suppressTelemetryBroadcast = true;
            try {
                switch (phase) {
                    case 'start': {
                        telemetry.beginActivity({
                            id: event.id,
                            source: event.source ?? 'hub_mcp',
                            providerId,
                            modelId,
                            ...(typeof event.contextUsagePct === 'number' ? { contextUsagePct: event.contextUsagePct } : {}),
                            ...(event.checkpoint ? { checkpoint: event.checkpoint } : {}),
                        });
                        changed = true;
                        break;
                    }
                    case 'chunk':
                    case 'update': {
                        const updated = telemetry.updateActivity(event.id, {
                            ...(typeof event.inputTokens === 'number' ? { inputTokens: event.inputTokens } : {}),
                            ...(typeof event.outputTokens === 'number' ? { outputTokens: event.outputTokens } : {}),
                            ...(typeof cacheHitTokens === 'number' ? { cacheHitTokens } : {}),
                            ...(typeof event.cacheMissTokens === 'number' ? { cacheMissTokens: event.cacheMissTokens } : {}),
                            ...(typeof event.totalTokens === 'number' ? { totalTokens: event.totalTokens } : {}),
                            ...(typeof event.contextUsagePct === 'number' ? { contextUsagePct: event.contextUsagePct } : {}),
                            ...(event.status ? { status: event.status } : {}),
                            ...(event.toolFailure !== undefined ? { toolFailure: event.toolFailure } : {}),
                            ...(typeof event.retryIncrement === 'number' ? { retryIncrement: event.retryIncrement } : {}),
                            ...(event.awaitingApproval !== undefined ? { awaitingApproval: event.awaitingApproval } : {}),
                            ...(typeof event.tokensPerSec === 'number' ? { tokensPerSec: event.tokensPerSec } : {}),
                        });
                        changed = Boolean(updated);
                        break;
                    }
                    case 'error': {
                        const raw = event;
                        const errorInput = event.error ??
                            (typeof event.errorMessage === 'string' && event.errorMessage
                                ? { message: event.errorMessage, fatal: true }
                                : typeof raw.message === 'string' && raw.message
                                    ? {
                                        message: raw.message,
                                        ...(typeof raw.status === 'number' ? { status: raw.status } : {}),
                                    }
                                    : undefined);
                        if (errorInput) {
                            changed = Boolean(telemetry.recordProviderError(event.id, errorInput));
                        }
                        break;
                    }
                    case 'end': {
                        const raw = event;
                        const outcome = event.outcome ??
                            (raw.status === 'failed' || raw.status === 'aborted' ? raw.status : 'completed');
                        const ended = telemetry.endActivity(event.id, {
                            status: outcome,
                            ...(typeof event.inputTokens === 'number' ? { inputTokens: event.inputTokens } : {}),
                            ...(typeof event.outputTokens === 'number' ? { outputTokens: event.outputTokens } : {}),
                            ...(typeof cacheHitTokens === 'number' ? { cacheHitTokens } : {}),
                            ...(typeof event.cacheMissTokens === 'number' ? { cacheMissTokens: event.cacheMissTokens } : {}),
                            ...(typeof event.totalTokens === 'number' ? { totalTokens: event.totalTokens } : {}),
                            ...(typeof event.tokensPerSec === 'number' ? { tokensPerSec: event.tokensPerSec } : {}),
                            ...(event.errorMessage ? { errorMessage: event.errorMessage } : {}),
                        });
                        changed = true;
                        const total = ended?.totalTokens ?? event.totalTokens ?? 0;
                        const costUsd = num(event.costUsd);
                        const costCny = num(event.costCny);
                        const creditsSpent = num(event.creditsSpent) ?? num(event.creditsUsed);
                        const window5hUnits = num(event.window5hUnits);
                        const hasSpend = (costUsd ?? 0) > 0 ||
                            (costCny ?? 0) > 0 ||
                            (creditsSpent ?? 0) > 0 ||
                            (window5hUnits ?? 0) > 0;
                        if (total > 0 || event.requests || hasSpend) {
                            const modelPricing = lookupModelPricing(providerId, modelId);
                            analytics.record({
                                providerId,
                                ...(modelPricing ? { modelPricing } : {}),
                                ...(typeof event.inputTokens === 'number' ? { inputTokens: event.inputTokens } : {}),
                                ...(typeof event.outputTokens === 'number' ? { outputTokens: event.outputTokens } : {}),
                                ...(typeof cacheHitTokens === 'number' ? { inputCacheHit: cacheHitTokens } : {}),
                                ...(typeof event.cacheMissTokens === 'number' ? { inputCacheMiss: event.cacheMissTokens } : {}),
                                ...(typeof event.tokensPerSec === 'number' ? { tokensPerSec: event.tokensPerSec } : {}),
                                ...(costUsd !== undefined ? { costUsd } : {}),
                                ...(costCny !== undefined ? { costCny } : {}),
                                ...(creditsSpent !== undefined ? { creditsSpent } : {}),
                                ...(window5hUnits !== undefined ? { window5hUnits } : {}),
                                requests: event.requests ?? 1,
                            });
                        }
                        break;
                    }
                    default:
                        break;
                }
            }
            catch {
                /* telemetry/analytics must never throw into the proxy path */
            }
            finally {
                suppressTelemetryBroadcast = prevSuppress;
            }
            if (immediate) {
                emitImmediateState();
            }
            else if ((phase === 'chunk' || phase === 'update') && changed) {
                throttledBroadcast();
            }
        },
        reportProxyActivity(event) {
            runtime.handleProxyActivity(event);
        },
        broadcastState(immediate = false) {
            if (immediate)
                emitImmediateState();
            else
                throttledBroadcast();
        },
        emitFlash(event) {
            return store.emitFlash(event);
        },
        syncDeepseekBalance(stats) {
            const source = stats !== undefined ? stats : options.getDeepseekStats ? options.getDeepseekStats() : undefined;
            const live = extractDeepseekBalanceFromStats(source);
            if (!live)
                return undefined;
            store.syncDeepseekBalance(live.balance, {
                driver: 'balance_api',
                status: live.isAvailable ? 'ok' : 'warn',
                source: 'deepseek_monitor',
                currency: live.currency,
                ...(live.updatedAt ? { updatedAt: live.updatedAt } : {}),
            });
            emitImmediateState();
            return live.balance;
        },
        reprobeCli() {
            const detected = (0, cliSubagent_1.resolveCliBinary)({ env: options.env });
            const nextReady = options.cliReady !== undefined ? Boolean(options.cliReady) : Boolean(detected.available);
            if (nextReady !== cliReady) {
                cliReady = nextReady;
                store.setCliReady(cliReady);
                tasks.setCliReady(cliReady);
            }
            if (detected.available) {
                tasks.setCliBinary(detected);
            }
            else {
                tasks.setCliBinary(undefined);
            }
            for (const sourceId of workbuddyProfiles_1.WORKBUDDY_SOURCE_IDS) {
                try {
                    const driver = quota.getOAuthCredits(sourceId);
                    if (detected.version) {
                        driver.resetCredentialHealth(detected.available, detected.version);
                    }
                    else {
                        driver.resetCredentialHealth(detected.available);
                    }
                }
                catch {
                    /* credential health re-probe is best-effort */
                }
                try {
                    reconcileWorkbuddyAuthSource(sourceId);
                }
                catch {
                    /* best-effort login status sync */
                }
            }
            emitImmediateState();
            return detected;
        },
        async stop() {
            hubStopped = true;
            try {
                swarm.dispose();
            }
            catch {
                /* best-effort swarm shutdown */
            }
            try {
                await traeWorker.stop();
            }
            catch {
                /* TRAE worker bridge shutdown is best-effort */
            }
            try {
                routerMemory.close();
            }
            catch {
                /* best-effort router memory sqlite close */
            }
            await cdpBrowser.stop().catch(() => undefined);
            await authBrowser.stop().catch(() => undefined);
            freeProviderAuth.dispose();
            advisorCoordinator.stop();
            groupScheduler.dispose();
            unsubGroupSoloGuard();
            localModelLifecycle.stop();
            checkinScheduler.stop();
            providerCheckinScheduler.stop();
            cliAuthKeepalive.stop();
            if (hangingTimer) {
                clearInterval(hangingTimer);
                hangingTimer = null;
            }
            if (pendingBroadcast) {
                clearTimeout(pendingBroadcast);
                pendingBroadcast = null;
            }
            clearCoalesceTimer();
            clearSettledTimer();
            unsubState();
            unsubFlash();
            tasks.abortAll();
            store.dispose();
            (0, stateStore_1.removeRuntimeFile)(hubDir, instance);
            if (attachToExternalServer)
                return;
            await new Promise((resolve) => {
                server.close(() => resolve());
                server.closeAllConnections?.();
            });
        },
    };
    // Periodic hang detection (5s). `.unref()` so it never keeps the process alive.
    hangingTimer = setInterval(() => {
        try {
            if (telemetry.checkHanging())
                emitImmediateState();
        }
        catch {
            /* ignore */
        }
    }, 5000);
    hangingTimer.unref?.();
    if (!attachToExternalServer) {
        await new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen(options.port ?? 0, host, () => {
                server.removeListener('error', reject);
                const address = server.address();
                boundPort = typeof address === 'object' && address ? address.port : 0;
                resolve();
            });
        });
        runtime.bindRuntimePort(boundPort);
    }
    try {
        await traeWorker.start();
    }
    catch {
        /* TRAE MCP bridge startup failure is surfaced via status.bridgeError */
    }
    checkinScheduler.start();
    providerCheckinScheduler.start();
    cliAuthKeepalive.start();
    void cliAuthKeepalive.tick().catch(() => undefined);
    // Defer the best-effort startup refresh so it never competes with immediate manual check-ins.
    const startupSummaryTimer = setTimeout(() => {
        for (const sourceId of workbuddyProfiles_1.WORKBUDDY_SOURCE_IDS) {
            refreshWorkbuddySummaryAfterCheckin(sourceId);
        }
    }, 100);
    startupSummaryTimer.unref?.();
    localModelLifecycle.start();
    const autoPricingDeps = {
        ...(options.env ? { env: options.env } : {}),
        ...(options.providerPricingDeps ?? {}),
        ...(options.pricingCatalog ? { pricingCatalog: options.pricingCatalog } : {}),
        ...(options.autoPricingRefresh === false ? { allowAutoRefresh: false } : {}),
    };
    void (0, providerPricing_1.autoRefreshProviderPricingForHub)({ store, hubDir, trigger: 'startup' }, autoPricingDeps)
        .then((result) => {
        if (!result.attempted)
            return;
        if (result.updatedModels > 0) {
            try {
                emitImmediateState();
            }
            catch {
                /* startup pricing broadcast is best-effort */
            }
        }
        if (result.warnings.length > 0) {
            try {
                store.emitFlash({ kind: 'warning', text: `pricing: ${result.warnings[0]}`, provider: 'hub' });
            }
            catch {
                /* flash broadcast must not break startup */
            }
        }
    })
        .catch(() => {
        /* automatic pricing refresh is best-effort */
    });
    return runtime;
}
let current = null;
async function initHubRuntime(options) {
    if (current)
        return current;
    current = await createHubRuntime(options);
    return current;
}
function getHubRuntime() {
    return current;
}
async function stopHubRuntime() {
    const runtime = current;
    current = null;
    if (runtime)
        await runtime.stop();
}
//# sourceMappingURL=index.js.map