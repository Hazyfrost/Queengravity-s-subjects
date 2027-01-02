"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.TaskManager = exports.DemiurgeAdmissionTracker = exports.computeExponentialCooldownSec = exports.TaskManagerError = void 0;
/**
 * Task orchestration (Contract v1 §3-§4): policy -> workspace lock -> context
 * packing -> candidate selection -> fallback execution -> quota accounting.
 * Contract v2 §3-§5: telemetry + analytics wiring.
 * Node stdlib only; no Electron imports.
 *
 * Strangler-Fig split (Wave 2): driver executors, admission tracker and the
 * dirty-write fallback guard live under `./execution/*`; this file keeps the
 * TaskManager class and all existing public exports.
 */
const node_crypto_1 = require("node:crypto");
const apiAgent_1 = require("./drivers/apiAgent");
const qoderTraeCli_1 = require("./drivers/qoderTraeCli");
const cliSubagent_1 = require("./drivers/cliSubagent");
const taskClassifier_1 = require("./routing/taskClassifier");
const middleware_1 = require("./memory/middleware");
const contextBudgetGuard_1 = require("./memory/contextBudgetGuard");
const fallbackRouter_1 = require("./fallbackRouter");
const routingPlan_1 = require("./routingPlan");
const contractV1_1 = require("./contractV1");
const types_1 = require("./types");
const workbuddyProfiles_1 = require("./workbuddyProfiles");
const taskMetadata_1 = require("./taskMetadata");
const workspaceLock_1 = require("./workspaceLock");
const contextCompactor_1 = require("./contextCompactor");
const fallbackGuard_1 = require("./execution/fallbackGuard");
const admissionTracker_1 = require("./execution/admissionTracker");
const workbuddyExecutor_1 = require("./execution/workbuddyExecutor");
const qoderTraeExecutor_1 = require("./execution/qoderTraeExecutor");
const ideExecutor_1 = require("./execution/ideExecutor");
const apiExecutor_1 = require("./execution/apiExecutor");
var fallbackGuard_2 = require("./execution/fallbackGuard");
Object.defineProperty(exports, "TaskManagerError", { enumerable: true, get: function () { return fallbackGuard_2.TaskManagerError; } });
Object.defineProperty(exports, "computeExponentialCooldownSec", { enumerable: true, get: function () { return fallbackGuard_2.computeExponentialCooldownSec; } });
var admissionTracker_2 = require("./execution/admissionTracker");
Object.defineProperty(exports, "DemiurgeAdmissionTracker", { enumerable: true, get: function () { return admissionTracker_2.DemiurgeAdmissionTracker; } });
class TaskManager {
    constructor(options) {
        this.inflightTargets = new Map();
        this.dirtyTargets = new Map();
        this.demiurgeMetrics = {
            rejectedTooBroad: 0,
            rejectedPathLocked: 0,
            rejectedSaturated: 0,
            stallAborts: 0,
            circuitOpens: 0,
            soloFallbacks: 0,
        };
        this.controllers = new Map();
        this.failureStreaks = new Map();
        this.store = options.store;
        this.quota = options.quota;
        this.workbuddyModels = options.workbuddyModels;
        this.workbuddyModelsBySource = options.workbuddyModelsBySource;
        this.hubDir = options.hubDir;
        this.lock = options.lock ?? new workspaceLock_1.WorkspaceLock();
        this.profileLock = options.profileLock ?? new workspaceLock_1.WorkbuddyProfileLock();
        this.pathLock = options.pathLock ?? new workspaceLock_1.PathWriteLock({ now: options.now });
        this.demiurgeScheduler =
            options.demiurgeScheduler ??
                new admissionTracker_1.DemiurgeAdmissionTracker({
                    ...(options.now ? { now: options.now } : {}),
                    ...(options.maxConcurrentTasks !== undefined ? { maxConcurrent: options.maxConcurrentTasks } : {}),
                    ...(options.maxConcurrentPerSession !== undefined ? { maxPerSession: options.maxConcurrentPerSession } : {}),
                    ...(options.dynamicMaxConcurrent ? { dynamicMaxConcurrent: options.dynamicMaxConcurrent } : {}),
                });
        this.providerAccounts = options.providerAccounts;
        this.resolveDeps = options.resolveDeps ?? {};
        this.cliReady = options.cliReady === true;
        this.cliBinary = options.cliBinary;
        this.runCliTask = options.runCliTask ?? cliSubagent_1.runCliSubagentTask;
        this.runQoderTraeTask = options.runQoderTraeTask ?? qoderTraeCli_1.runQoderTraeCliTask;
        this.traeWorker = options.traeWorker;
        this.cdpBrowser = options.cdpBrowser;
        this.authBrowser = options.authBrowser;
        this.fetchImpl = options.fetch;
        this.now = options.now ?? Date.now;
        this.telemetry = options.telemetry;
        this.analytics = options.analytics;
        this.routerMemory = options.routerMemory;
        this.onDeepseekUsage = options.onDeepseekUsage;
        this.onLocalModelActivity = options.onLocalModelActivity;
    }
    /** Contract UI v3.6 §2 — update CLI readiness after a fresh login/re-probe. */
    setCliReady(ready) {
        this.cliReady = Boolean(ready);
    }
    /** Contract UI v3.6 §2 — update the resolved CLI binary after a fresh re-probe. */
    setCliBinary(binary) {
        this.cliBinary = binary;
    }
    /** REQ-028: Read-only snapshot of busy non-concurrent CLI channels (zero secrets). */
    getBusyChannels(nowMs) {
        return this.profileLock.listBusy(nowMs ?? this.now());
    }
    getDemiurgeMetrics() {
        return { ...this.demiurgeMetrics };
    }
    recordDemiurgeMetric(metric, delta = 1) {
        const amount = Number.isFinite(delta) ? delta : 0;
        if (amount === 0)
            return;
        const next = Math.max(0, this.demiurgeMetrics[metric] + amount);
        const applied = next - this.demiurgeMetrics[metric];
        this.demiurgeMetrics[metric] = next;
        if (applied > 0)
            this.telemetry?.recordDemiurgeMetric?.(metric, applied);
    }
    checkDemiurgeAdmission(options = {}) {
        const sessionId = options.sessionId || 'default';
        const decision = this.demiurgeScheduler.check(sessionId, options.architectureMode ?? 'demiurge', options.nowMs ?? this.now(), this.getBusyChannels());
        if (!decision.ok) {
            const denied = decision;
            if (denied.code === 'HUB_SATURATED')
                this.recordDemiurgeMetric('rejectedSaturated');
            else
                this.recordDemiurgeMetric('soloFallbacks');
            return denied;
        }
        return decision;
    }
    getSessionCircuit(sessionId, nowMs) {
        return this.demiurgeScheduler.getCircuit(sessionId || 'default', nowMs ?? this.now());
    }
    resetSessionCircuit(sessionId) {
        this.demiurgeScheduler.reset(sessionId || 'default');
        this.publishSoloFallback(sessionId || 'default');
    }
    /**
     * An open circuit tells the main agent to work solo, but `.agents/hooks.json`
     * blocks its direct I/O in Demiurge mode. Publish the open window next to
     * runtime.json so that hook lets the session through until the circuit closes.
     */
    publishSoloFallback(sessionId) {
        (0, admissionTracker_1.publishSoloFallbackSignal)(this.demiurgeScheduler, this.hubDir, sessionId, this.now());
    }
    /** Record a failed Demiurge dispatch and open the Solo window when it trips the circuit. */
    recordDemiurgeFailure(sessionId) {
        const outcome = this.demiurgeScheduler.recordOutcome(sessionId, false);
        if (outcome.circuitOpened)
            this.recordDemiurgeMetric('circuitOpens');
        this.publishSoloFallback(sessionId);
    }
    getEffectiveCompaction(override) {
        const storeGetter = this.store
            .getCompactionConfig;
        const stored = typeof storeGetter === 'function' ? storeGetter.call(this.store) : undefined;
        return (0, contextCompactor_1.normalizeCompactionConfig)({
            ...(stored ?? (0, contextCompactor_1.createDefaultCompactionConfig)()),
            ...(this.compaction ?? {}),
            ...(override ?? {}),
        });
    }
    createTask(tool, request) {
        const now = (0, fallbackGuard_1.iso)(this.now());
        const promptInfo = request.prompt
            ? (0, taskMetadata_1.redactAndBoundTaskText)(request.prompt, taskMetadata_1.TASK_PROMPT_MAX_CHARS)
            : undefined;
        const messages = promptInfo?.text
            ? (0, taskMetadata_1.appendTaskMessage)(undefined, 'user', promptInfo.text, now)
            : undefined;
        const task = {
            taskId: (0, node_crypto_1.randomUUID)(),
            title: (0, taskMetadata_1.deriveTaskTitle)({
                explicitTitle: (typeof request.toolSummary === 'string' &&
                    request.toolSummary.trim()) ||
                    (typeof request.title === 'string' &&
                        request.title.trim()) ||
                    (typeof request.packet?.title === 'string' &&
                        request.packet.title.trim()) ||
                    undefined,
                prompt: request.prompt,
            }),
            tool,
            status: 'queued',
            startedAt: now,
            updatedAt: now,
            logs: [],
            ...(promptInfo?.text ? { prompt: promptInfo.text } : {}),
            ...(messages ? { messages } : {}),
            thinkingUnavailableReason: taskMetadata_1.THINKING_UNAVAILABLE_REASON,
            ...(request.tier ? { tier: request.tier } : {}),
            ...(request.cwd ? { cwd: request.cwd } : {}),
            ...(request.session_id ? { sessionId: request.session_id } : {}),
        };
        this.store.upsertTask(task);
        return task;
    }
    patchTask(taskId, patch) {
        const current = this.store.getState().tasks.find((t) => t.taskId === taskId);
        if (!current)
            return;
        this.store.upsertTask({ ...current, ...patch, updatedAt: (0, fallbackGuard_1.iso)(this.now()) });
    }
    /** Record how the project's verification of a finished task is going. */
    setTaskVerification(taskId, verification) {
        this.patchTask(taskId, { verification });
    }
    log(taskId, line) {
        this.store.appendTaskLog(taskId, line);
    }
    /**
     * Contract P0 v1 §R2.3 — persist the failing source's auth state. The store
     * commit derives `loggedIn:false` and notifies state listeners (hub broadcast).
     */
    recordWorkbuddyAuthFailure(sourceId, auth) {
        try {
            const profileDir = this.hubDir ? (0, workbuddyProfiles_1.getWorkbuddyProfileDir)(this.hubDir, sourceId) : undefined;
            const localAuthStamp = profileDir ? (0, workbuddyProfiles_1.getWorkbuddyLocalAuthStamp)(profileDir) : undefined;
            const nextAuth = {
                ...auth,
                ...(localAuthStamp ? { localAuthStamp } : {}),
            };
            this.store.setWorkbuddyConfig({ auth: nextAuth, loggedIn: false }, sourceId);
        }
        catch {
            /* best-effort persistence */
        }
    }
    /** Synchronously mark a task aborted in the store (before aborting its controller). */
    markAborted(taskId) {
        const current = this.store.getState().tasks.find((t) => t.taskId === taskId);
        if (!current)
            return;
        if (current.status === 'completed' || current.status === 'failed' || current.status === 'aborted')
            return;
        const now = (0, fallbackGuard_1.iso)(this.now());
        this.store.upsertTask({ ...current, status: 'aborted', endedAt: now, updatedAt: now });
        this.store.appendTaskLog(taskId, 'aborted: user requested');
    }
    async run(tool, request) {
        const initialState = this.store.getState();
        const pinnedProviderId = typeof request.pinnedProviderId === 'string' && request.pinnedProviderId.trim()
            ? request.pinnedProviderId.trim()
            : undefined;
        const pinnedMode = pinnedProviderId !== undefined;
        const noInternalFailover = pinnedMode && request.disableInternalFailover !== false;
        const routingSessionId = request.routing_session_id ?? request.session_id;
        const sessionKey = routingSessionId ?? 'default';
        const effectiveInitialState = (0, types_1.resolveEffectiveStateForSession)(initialState, routingSessionId);
        const architecturePolicy = (0, contractV1_1.resolveArchitecturePolicy)(effectiveInitialState.architecture);
        const architectureSnippetSuffix = architecturePolicy.customPromptSnippet
            ? (0, contractV1_1.architecturePromptSuffix)(architecturePolicy.customPromptSnippet)
            : '';
        const effectivePrompt = !request.architecturePromptApplied &&
            architectureSnippetSuffix &&
            !request.prompt.includes(architectureSnippetSuffix)
            ? `${request.prompt}${architectureSnippetSuffix}`
            : request.prompt;
        const requestedMaxTurns = typeof request.maxTurns === 'number' && Number.isFinite(request.maxTurns) && request.maxTurns >= 1
            ? Math.floor(request.maxTurns)
            : undefined;
        const maxTurnCandidates = [requestedMaxTurns, architecturePolicy.maxSubagentTurns, architecturePolicy.maxTurnsCap].filter((value) => typeof value === 'number' && Number.isFinite(value) && value >= 1);
        const effectiveMaxTurns = maxTurnCandidates.length > 0 ? Math.min(...maxTurnCandidates) : undefined;
        const demiurgeMode = architecturePolicy.mode === 'demiurge';
        const effectiveDeadlineMs = typeof request.deadlineMs === 'number' && Number.isFinite(request.deadlineMs) && request.deadlineMs > 0
            ? (demiurgeMode ? Math.min(request.deadlineMs, architecturePolicy.maxDeadlineMs ?? 180000) : request.deadlineMs)
            : (demiurgeMode ? 150000 : undefined);
        const effectiveStallTimeoutMs = typeof request.stallTimeoutMs === 'number' && Number.isFinite(request.stallTimeoutMs) && request.stallTimeoutMs > 0
            ? request.stallTimeoutMs
            : (demiurgeMode
                ? (effectiveDeadlineMs !== undefined ? Math.min(135000, effectiveDeadlineMs) : 135000)
                : undefined);
        let watchdogReason;
        let deadlineTimer;
        let stallTimer;
        let watchdogsArmed = false;
        let touchProgress = () => undefined;
        const initialConfigs = this.store.getConfigs();
        const initialNow = this.now();
        const isWriteTask = tool === 'delegate_heavy_subagent' && request.readOnly !== true;
        const loop = {
            triedCandidates: [],
            skippedReasons: [],
            lastError: undefined,
            failedProvidersInTask: new Set(),
            fallbackFailuresInTask: 0,
            failedAttempts: [],
        };
        const candidateWindow = (candidate) => {
            const raw = Number(candidate.model?.context_window);
            return Number.isFinite(raw) ? raw : 0;
        };
        const buildErrorDetails = (extra = {}) => {
            const state = (0, types_1.resolveEffectiveStateForSession)(this.store.getState(), routingSessionId);
            const disabled = Array.isArray(state.disabledProviders) ? [...state.disabledProviders] : [];
            return {
                tried_candidates: [...new Set(loop.triedCandidates)],
                available_providers: (0, fallbackGuard_1.collectAvailableProviders)({
                    store: this.store,
                    cliReady: this.cliReady,
                    resolveSourceIdForProvider: (provider, providerId) => (0, fallbackGuard_1.resolveSourceIdForProvider)(provider, providerId),
                }),
                routing: {
                    locked: !state.routing.allowAgentPickEngine,
                    locked_target: state.routing.lockedTarget,
                },
                ...(disabled.length ? { disabled_providers: disabled } : {}),
                ...(loop.skippedReasons.length ? { skipped_candidates: [...new Set(loop.skippedReasons)] } : {}),
                ...extra,
            };
        };
        const contextTooLargeError = (failure) => new fallbackGuard_1.TaskManagerError('CONTEXT_TOO_LARGE', `Request exceeds the context window of ${failure.nodeKey} (${failure.contextWindow} tokens) and no larger-window candidate is available.`, {
            status: 422,
            details: buildErrorDetails({
                failed_candidate: failure.nodeKey,
                context_window: failure.contextWindow,
                failure_kind: 'context_too_large',
            }),
        });
        const initialRoutingModels = (0, workbuddyExecutor_1.getWorkbuddyRoutingModels)(this.workbuddyModelsBySource, this.workbuddyModels, initialNow);
        const packed = request.files?.length ? (0, apiAgent_1.packContextFiles)(request.files, { cwd: request.cwd }) : '';
        const context = [request.context, packed].filter(Boolean).join('\n\n') || undefined;
        const estimatedTokens = (0, fallbackRouter_1.estimateRequestTokens)(effectivePrompt, context);
        const taskProfile = (0, taskClassifier_1.classifyTaskProfile)({
            prompt: effectivePrompt,
            ...(context ? { context } : {}),
            readOnly: !isWriteTask,
            ...(request.allowedPaths ? { allowedPaths: request.allowedPaths } : {}),
            webAccess: request.webAccess === true,
            estimatedTokens,
            toolName: tool,
        });
        const routerTaskType = (0, middleware_1.mapClassifierTaskType)(taskProfile.taskType, !isWriteTask);
        if (this.routerMemory?.isAvailable()) {
            this.routerMemory.observeMainAgentFollowUp(sessionKey, effectivePrompt, request.allowedPaths);
        }
        let visibleProviderIds;
        try {
            visibleProviderIds = new Set(this.store
                .getVisibleProviders()
                .filter((p) => p.configured ||
                (p.driver === 'cli_subagent' && !(0, qoderTraeCli_1.isQoderTraeProviderId)(p.id)))
                .map((p) => p.id));
        }
        catch {
            visibleProviderIds = new Set(initialConfigs.providers.providers.map((p) => p.id));
        }
        visibleProviderIds = (0, fallbackGuard_1.augmentVisibleProviderIdsWithManagedCliAccounts)({
            visibleProviderIds,
            providers: initialConfigs.providers.providers,
            ...(this.providerAccounts ? { providerAccounts: this.providerAccounts } : {}),
            cliReady: this.cliReady,
        });
        const webBridge = (0, apiExecutor_1.resolveRunWebBridge)({
            webAccess: request.webAccess,
            webMode: request.webMode,
            store: this.store,
            resolveDeps: this.resolveDeps,
            cdpBrowser: this.cdpBrowser,
            authBrowser: this.authBrowser,
        });
        const planState = (0, fallbackGuard_1.buildMultiAccountCliPlanState)(initialState, initialConfigs.providers.providers, this.providerAccounts);
        const plan = (0, routingPlan_1.resolveRoutingPlan)({
            channel: 'hub_mcp',
            tool,
            ...(request.engine ? { engine: request.engine } : {}),
            ...(request.tier ? { tier: request.tier } : {}),
            ...(request.workbuddy_model ? { workbuddyModel: request.workbuddy_model } : {}),
            estimatedTokens,
            visibleProviderIds,
            cliReady: this.cliReady,
            ...(initialRoutingModels ? { workbuddyModels: initialRoutingModels } : {}),
            now: initialNow,
            ...(routingSessionId ? { sessionId: routingSessionId } : {}),
            ...(pinnedProviderId ? { pinnedProviderId, disableInternalFailover: noInternalFailover } : {}),
            requiresLocalFiles: Boolean(request.files && request.files.length > 0),
            ...(request.webAccess === true ? { webAccess: true } : {}),
            prompt: effectivePrompt,
            readOnly: !isWriteTask,
            ...(this.routerMemory?.isAvailable() && this.routerMemory.getConfig().routingMode === 'active'
                ? {
                    memoryScorer: (node) => this.routerMemory.scoreCandidate({
                        provider: node.provider,
                        model: node.model,
                        taskType: routerTaskType,
                        complexity: taskProfile.complexity,
                        estInputTokens: estimatedTokens,
                        fileCount: request.allowedPaths?.length ?? request.files?.length ?? 0,
                        isWriteTask,
                        requiresWeb: request.webAccess === true,
                        strategy: effectiveInitialState.routing?.lockedTarget === 'free_first'
                            ? 'free_first'
                            : 'balanced',
                    }),
                }
                : {}),
        }, planState, initialConfigs);
        const decision = plan.decisionMeta;
        for (const entry of plan.decisionMeta.skipped) {
            loop.skippedReasons.push(`skipped: ${entry.nodeKey} (${entry.reason})`);
        }
        if (!plan.allowed) {
            (0, fallbackGuard_1.throwPlanRejected)({ decision, buildErrorDetails });
        }
        const target = decision.target;
        const explicitSingleTarget = plan.scope.isExplicitSingleTarget || pinnedMode;
        const explicitLock = plan.scope.isExplicitLock;
        const cliSingleLock = plan.scope.isCliSingleLock;
        let task;
        if (request.resumeTaskId) {
            const existing = this.store.getState().tasks.find((t) => t.taskId === request.resumeTaskId);
            if (!existing) {
                throw new fallbackGuard_1.TaskManagerError('TASK_NOT_FOUND', `Task ${request.resumeTaskId} was not found.`, { status: 404 });
            }
            if (this.controllers.has(existing.taskId)) {
                throw new fallbackGuard_1.TaskManagerError('TASK_BUSY', 'Task is already running.', { status: 409 });
            }
            const resumeNow = (0, fallbackGuard_1.iso)(this.now());
            const { endedAt: _endedAt, error: _error, thinking: _thinking, ...rest } = existing;
            task = {
                ...rest,
                status: 'queued',
                updatedAt: resumeNow,
                title: (0, taskMetadata_1.deriveTaskTitle)({ explicitTitle: existing.title, prompt: existing.prompt, isFollowUp: true }),
                thinkingUnavailableReason: taskMetadata_1.THINKING_UNAVAILABLE_REASON,
            };
            this.store.upsertTask(task);
        }
        else {
            task = this.createTask(tool, {
                prompt: effectivePrompt,
                ...(request.tier ? { tier: request.tier } : {}),
                ...(request.cwd ? { cwd: request.cwd } : {}),
                ...(request.session_id ? { sessionId: request.session_id } : {}),
            });
        }
        const controller = new AbortController();
        const externalSignal = request.signal;
        const onExternalAbort = () => controller.abort();
        if (externalSignal) {
            if (externalSignal.aborted)
                controller.abort();
            else
                externalSignal.addEventListener('abort', onExternalAbort, { once: true });
        }
        this.controllers.set(task.taskId, controller);
        const armStallTimer = () => {
            if (effectiveStallTimeoutMs === undefined)
                return;
            if (stallTimer)
                clearTimeout(stallTimer);
            stallTimer = setTimeout(() => {
                if (controller.signal.aborted)
                    return;
                watchdogReason = 'STALL_TIMEOUT';
                controller.abort();
            }, effectiveStallTimeoutMs);
            stallTimer.unref?.();
        };
        touchProgress = () => {
            if (!watchdogsArmed || controller.signal.aborted)
                return;
            armStallTimer();
        };
        const armWatchdogs = () => {
            watchdogsArmed = true;
            if (effectiveDeadlineMs !== undefined) {
                deadlineTimer = setTimeout(() => {
                    if (controller.signal.aborted)
                        return;
                    watchdogReason = 'DEADLINE_EXCEEDED';
                    controller.abort();
                }, effectiveDeadlineMs);
                deadlineTimer.unref?.();
            }
            touchProgress();
        };
        this.patchTask(task.taskId, {
            status: 'running',
            ...(decision.providerId ? { provider: decision.providerId } : {}),
            ...(decision.modelId ? { model: decision.modelId } : {}),
        });
        this.log(task.taskId, `policy: ${decision.reason} (${decision.displayBadge})`);
        // Telemetry activity id mirrors the task id so abort/recover can be routed.
        const activityId = task.taskId;
        let activityStarted = false;
        const beginTelemetry = (providerId, modelId) => {
            if (!this.telemetry || activityStarted)
                return;
            const checkpoint = {
                providerId,
                modelId,
                ...(request.thinking_level ? { thinkingLevel: request.thinking_level } : {}),
                ...(request.session_id ? { sessionId: request.session_id } : {}),
                prompt: effectivePrompt,
                ...(request.cwd ? { cwd: request.cwd } : {}),
                savedAt: this.now(),
            };
            this.telemetry.beginActivity({
                id: activityId,
                source: 'hub_mcp',
                providerId,
                modelId,
                checkpoint,
            });
            activityStarted = true;
        };
        let pathLockLease;
        let inflightKey;
        let taskTracked = false;
        let allowedPathsBaseline;
        let trackedAllowedPaths = [];
        const runBody = async () => {
            const effectiveTierId = request.tier ?? decision.tier;
            const tierConfig = (effectiveTierId ? initialConfigs.tiers.tiers[effectiveTierId] : undefined) ??
                (effectiveTierId
                    ? initialConfigs.tiers.tiers[(0, types_1.normalizeLockedTarget)(effectiveTierId)]
                    : undefined);
            const fallbackOn = tierConfig?.fallback_on ?? fallbackGuard_1.DEFAULT_FALLBACK_ON;
            const timeoutMs = tierConfig?.timeout_ms;
            const selected = plan.candidates.map((c) => ({
                nodeKey: c.nodeKey,
                provider: c.provider,
                model: c.model,
                ...(c.warning ? { warning: c.warning } : {}),
                ...(c.workbuddySource ? { workbuddySource: c.workbuddySource } : {}),
            }));
            let candidates = (0, fallbackGuard_1.dedupeAndInterleaveCandidates)(selected, (provider, providerId) => (0, fallbackGuard_1.resolveSourceIdForProvider)(provider, providerId));
            if (!candidates.length) {
                throw new fallbackGuard_1.TaskManagerError('NO_CANDIDATES', `No eligible provider for target "${target}".`, {
                    status: 422,
                    details: buildErrorDetails({ target }),
                });
            }
            // Pre-dispatch Context Budget Guard (predicts multi-turn peak via historical expansion EMA)
            let guardedMaxTurns = effectiveMaxTurns;
            let guardedMaxToolOutputChars;
            if (this.routerMemory?.isAvailable() && candidates.length > 0) {
                const primary = candidates[0];
                let budgetDecision = this.routerMemory.evaluatePreDispatch({
                    provider: primary.provider,
                    model: primary.model,
                    taskType: routerTaskType,
                    estInputTokens: estimatedTokens,
                    ...(effectiveMaxTurns !== undefined ? { policyMaxTurnsCap: effectiveMaxTurns } : {}),
                });
                if (budgetDecision.action === 'reject_budget' && !explicitSingleTarget && candidates.length > 1) {
                    const safeIdx = candidates.findIndex((c, idx) => {
                        if (idx === 0)
                            return false;
                        const alt = this.routerMemory.evaluatePreDispatch({
                            provider: c.provider,
                            model: c.model,
                            taskType: routerTaskType,
                            estInputTokens: estimatedTokens,
                            ...(effectiveMaxTurns !== undefined ? { policyMaxTurnsCap: effectiveMaxTurns } : {}),
                        });
                        return alt.action !== 'reject_budget';
                    });
                    if (safeIdx > 0) {
                        const promoted = candidates[safeIdx];
                        candidates = [promoted, ...candidates.slice(0, safeIdx), ...candidates.slice(safeIdx + 1)];
                        budgetDecision = this.routerMemory.evaluatePreDispatch({
                            provider: promoted.provider,
                            model: promoted.model,
                            taskType: routerTaskType,
                            estInputTokens: estimatedTokens,
                            ...(effectiveMaxTurns !== undefined ? { policyMaxTurnsCap: effectiveMaxTurns } : {}),
                        });
                    }
                }
                this.routerMemory.recordRoutingDecision({
                    runId: task.taskId,
                    sessionId: sessionKey,
                    taskType: routerTaskType,
                    estInputTokens: estimatedTokens,
                    policyName: this.routerMemory.getConfig().policy,
                    selectedSubagentId: candidates[0].nodeKey,
                    selectedWeight: plan.candidates[0]?.scoreBreakdown?.totalScore ?? 0,
                    propensityScore: 1.0,
                    candidatesSnapshotJson: JSON.stringify(candidates.slice(0, 5).map((c) => ({ nodeKey: c.nodeKey, ctx: c.model.context_window }))),
                    budgetGuardAction: budgetDecision.action,
                });
                if (budgetDecision.action === 'reject_budget' && budgetDecision.rejection) {
                    const largestAlt = candidates
                        .slice(1)
                        .sort((a, b) => (b.model.context_window || 0) - (a.model.context_window || 0))[0];
                    const rejection = largestAlt
                        ? this.routerMemory.evaluatePreDispatch({
                            provider: candidates[0].provider,
                            model: candidates[0].model,
                            taskType: routerTaskType,
                            estInputTokens: estimatedTokens,
                            largerAlternativeHint: {
                                subagentId: largestAlt.nodeKey,
                                safeInputTokens: (0, contextBudgetGuard_1.computeSafeInputTokens)(largestAlt.model.context_window || 0, largestAlt.provider.driver, budgetDecision.expansionRatioUsed),
                            },
                        }).rejection ?? budgetDecision.rejection
                        : budgetDecision.rejection;
                    throw new fallbackGuard_1.TaskManagerError('PRECHECK_CONTEXT_OVERFLOW_RISK', rejection.suggested_actions[0]?.detail || 'Predicted peak context exceeds safety threshold.', {
                        status: 422,
                        details: rejection,
                    });
                }
                if (budgetDecision.maxTurnsBudget > 0) {
                    guardedMaxTurns =
                        effectiveMaxTurns !== undefined
                            ? Math.min(effectiveMaxTurns, budgetDecision.maxTurnsBudget)
                            : budgetDecision.maxTurnsBudget;
                }
                if (budgetDecision.maxToolOutputChars > 0) {
                    guardedMaxToolOutputChars = budgetDecision.maxToolOutputChars;
                }
            }
            const shared = {
                store: this.store,
                quota: this.quota,
                profileLock: this.profileLock,
                ...(this.hubDir !== undefined ? { hubDir: this.hubDir } : {}),
                cliReady: this.cliReady,
                ...(this.cliBinary ? { cliBinary: this.cliBinary } : {}),
                runCliTask: this.runCliTask,
                runQoderTraeTask: this.runQoderTraeTask,
                ...(this.traeWorker ? { traeWorker: this.traeWorker } : {}),
                ...(this.providerAccounts ? { providerAccounts: this.providerAccounts } : {}),
                resolveDeps: this.resolveDeps,
                ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
                ...(this.summarize ? { summarize: this.summarize } : {}),
                ...(this.compaction ? { compaction: this.compaction } : {}),
                ...(this.telemetry ? { telemetry: this.telemetry } : {}),
                now: () => this.now(),
                ...(this.workbuddyModels ? { workbuddyModels: this.workbuddyModels } : {}),
                ...(this.workbuddyModelsBySource ? { workbuddyModelsBySource: this.workbuddyModelsBySource } : {}),
                failureStreaks: this.failureStreaks,
                dirtyTargets: this.dirtyTargets,
                getEffectiveCompaction: (override) => this.getEffectiveCompaction(override),
                log: (taskId, line) => this.log(taskId, line),
                patchTask: (taskId, patch) => this.patchTask(taskId, patch),
                recordWorkbuddyAuthFailure: (sourceId, auth) => this.recordWorkbuddyAuthFailure(sourceId, auth),
                ...(this.onLocalModelActivity ? { onLocalModelActivity: this.onLocalModelActivity } : {}),
                resolveSourceIdForProvider: (provider, providerId) => (0, fallbackGuard_1.resolveSourceIdForProvider)(provider, providerId),
                tool,
                task,
                request,
                effectivePrompt,
                ...(context ? { context } : {}),
                ...(guardedMaxTurns !== undefined ? { effectiveMaxTurns: guardedMaxTurns } : {}),
                ...(guardedMaxToolOutputChars !== undefined ? { maxToolOutputChars: guardedMaxToolOutputChars } : {}),
                ...(timeoutMs !== undefined ? { timeoutMs } : {}),
                fallbackOn,
                pinnedMode,
                noInternalFailover,
                explicitSingleTarget,
                explicitLock,
                cliSingleLock,
                controller,
                decision: decision,
                activityId,
                beginTelemetry,
                touchProgress: () => touchProgress(),
                candidateWindow,
                buildErrorDetails,
                contextTooLargeError,
                throwPinnedNoFailover: (error, nodeKey, kind, overrideRetryAfterSec, overrideCode, extraDetails) => (0, fallbackGuard_1.throwPinnedNoFailover)({
                    store: this.store,
                    log: (id, line) => this.log(id, line),
                    ...(this.telemetry ? { telemetry: this.telemetry } : {}),
                    taskId: task.taskId,
                    activityId,
                    now: () => this.now(),
                    buildErrorDetails,
                    error,
                    nodeKey,
                    kind,
                    ...(overrideRetryAfterSec !== undefined ? { overrideRetryAfterSec } : {}),
                    ...(overrideCode !== undefined ? { overrideCode } : {}),
                    ...(extraDetails !== undefined ? { extraDetails } : {}),
                }),
                recordFailureCooldown: (key, kind, overrideRetryAfterSec, providerScopeId) => (0, fallbackGuard_1.applyFailureCooldown)({
                    store: this.store,
                    failureStreaks: this.failureStreaks,
                    now: () => this.now(),
                    taskId: task.taskId,
                    getLastError: () => loop.lastError,
                    key,
                    kind,
                    ...(overrideRetryAfterSec !== undefined ? { overrideRetryAfterSec } : {}),
                    ...(providerScopeId !== undefined ? { providerScopeId } : {}),
                }),
                loop,
                isWriteTask,
                ...(inflightKey !== undefined ? { inflightKey } : {}),
                allowedPaths: trackedAllowedPaths,
                ...(webBridge ? { webBridge } : {}),
            };
            return (0, fallbackGuard_1.executeCandidateLoop)({
                shared,
                candidates,
                target,
                ...(effectiveDeadlineMs !== undefined ? { effectiveDeadlineMs } : {}),
                initialNow,
                findDecisionProvider: (providers, providerId) => (0, fallbackGuard_1.findDecisionProvider)(providers, providerId),
                getRoutingModels: (nowMs) => (0, workbuddyExecutor_1.getWorkbuddyRoutingModels)(this.workbuddyModelsBySource, this.workbuddyModels, nowMs),
                getDriver: (sourceId) => (0, workbuddyExecutor_1.resolveWorkbuddyDriver)(this.quota, sourceId),
                runWorkbuddyCli: workbuddyExecutor_1.runWorkbuddyCliCandidate,
                runQoderTrae: qoderTraeExecutor_1.runQoderTraeCandidate,
                runIde: ideExecutor_1.runIdeCandidate,
                runApi: apiExecutor_1.runApiCandidate,
            });
        };
        try {
            armWatchdogs();
            this.demiurgeScheduler.start(sessionKey, task.taskId);
            taskTracked = true;
            const allowedPaths = Array.isArray(request.allowedPaths)
                ? request.allowedPaths.filter((p) => typeof p === 'string' && p.trim() !== '')
                : [];
            if (allowedPaths.length > 0) {
                const lockCwd = request.cwd || '';
                inflightKey = `${sessionKey}|${lockCwd.toLowerCase()}|${[...allowedPaths].sort().join(',')}`;
                const holderTaskId = this.inflightTargets.get(inflightKey);
                if (holderTaskId && holderTaskId !== task.taskId) {
                    throw new fallbackGuard_1.TaskManagerError('DUPLICATE_INFLIGHT', `Same session/workspace target already has an in-flight task (${holderTaskId}).`, {
                        status: 409,
                        details: {
                            holderTaskId,
                            allowedPaths,
                            hint: 'Wait for the in-flight task or abort_subagent before re-dispatching the same target.',
                        },
                    });
                }
                const dirty = this.dirtyTargets.get(inflightKey);
                if (dirty && request.acknowledgeDirty !== true) {
                    throw new fallbackGuard_1.TaskManagerError('DIRTY_PATHS_UNVERIFIED', `Previous task (${dirty.taskId}) on the same paths ended with unverified dirty writes.`, {
                        status: 409,
                        details: {
                            holderTaskId: dirty.taskId,
                            dirtyPaths: dirty.dirtyPaths,
                            partialWriteState: 'dirty_unverified',
                            hint: 'Verify/clean the files or pass acknowledgeDirty=true to proceed.',
                        },
                    });
                }
                if (dirty && request.acknowledgeDirty === true)
                    this.dirtyTargets.delete(inflightKey);
                const acquired = this.pathLock.tryAcquire(lockCwd, allowedPaths, {
                    taskId: task.taskId,
                    sessionId: sessionKey,
                });
                if (!acquired.ok) {
                    const conflict = acquired;
                    this.recordDemiurgeMetric('rejectedPathLocked');
                    throw new fallbackGuard_1.TaskManagerError('PATH_LOCKED', `Allowed paths are locked by another task: ${conflict.conflictPath}`, {
                        status: 409,
                        details: {
                            conflictPath: conflict.conflictPath,
                            holderTaskId: conflict.holderTaskId,
                            elapsedMs: conflict.elapsedMs,
                            suggestedAction: 'wait_or_disjoint_paths',
                        },
                    });
                }
                pathLockLease = acquired.lease;
                this.inflightTargets.set(inflightKey, task.taskId);
                trackedAllowedPaths = allowedPaths;
                if (request.cwd) {
                    allowedPathsBaseline = (0, fallbackGuard_1.captureAllowedPathsBaseline)(request.cwd, allowedPaths);
                }
            }
            const result = request.cwd && !pathLockLease
                ? await this.lock.withLock(request.cwd, runBody, { signal: controller.signal })
                : await runBody();
            (0, fallbackGuard_1.finalizeRunSuccess)({
                result,
                store: this.store,
                ...(this.telemetry ? { telemetry: this.telemetry } : {}),
                ...(this.analytics ? { analytics: this.analytics } : {}),
                ...(this.onDeepseekUsage ? { onDeepseekUsage: this.onDeepseekUsage } : {}),
                failureStreaks: this.failureStreaks,
                patchTask: (taskId, patch) => this.patchTask(taskId, patch),
                now: () => this.now(),
                task,
                loop,
                activityId,
            });
            if (inflightKey)
                this.dirtyTargets.delete(inflightKey);
            if (demiurgeMode)
                this.demiurgeScheduler.recordOutcome(sessionKey, true);
            if (this.routerMemory?.isAvailable()) {
                const chosenProvider = initialConfigs.providers.providers.find((p) => p.id === (loop.chosenProviderId ?? result.provider)) ??
                    plan.candidates[0]?.provider;
                const chosenModel = chosenProvider?.models?.find((m) => m.id === (loop.chosenModelId ?? result.model)) ??
                    plan.candidates[0]?.model;
                if (chosenProvider && chosenModel) {
                    this.routerMemory.onRunCompleted({
                        runId: task.taskId,
                        sessionId: sessionKey,
                        provider: chosenProvider,
                        model: chosenModel,
                        toolName: tool,
                        prompt: effectivePrompt,
                        readOnly: !isWriteTask,
                        ...(trackedAllowedPaths.length ? { allowedPaths: trackedAllowedPaths } : {}),
                        ...(request.thinking_level ? { thinkingLevel: request.thinking_level } : {}),
                        inputTokens: loop.initialInputTokens || estimatedTokens,
                        peakContextTokens: loop.peakContextTokens || loop.lastUsage?.input || estimatedTokens,
                        totalInputTokens: loop.lastUsage?.input || estimatedTokens,
                        totalOutputTokens: loop.lastUsage?.output || 0,
                        cachedInputTokens: loop.lastUsage?.cached || 0,
                        turnsUsed: loop.turnsUsed || 1,
                        ...(effectiveMaxTurns !== undefined ? { maxTurnsBudget: effectiveMaxTurns } : {}),
                        toolCalls: loop.toolCallsCount || 0,
                        toolErrorCount: loop.toolErrorCount || 0,
                        toolSchemaErrorCount: loop.toolSchemaErrorCount || 0,
                        emptySearchCount: loop.emptySearchCount || 0,
                        repeatedCallCount: loop.repeatedCallCount || 0,
                        compactionCount: loop.compactionCount || 0,
                        toolTruncationCount: loop.toolTruncationCount || 0,
                        ok: true,
                        outputText: result.text,
                        modifiedFilesCount: loop.modifiedFilesCount || 0,
                        allModifiedWithinScope: true,
                        ...(loop.lastCostUsd !== undefined ? { estimatedCostUsd: loop.lastCostUsd } : {}),
                        latencyMs: Math.max(0, this.now() - initialNow),
                        providersForCard: initialConfigs.providers.providers,
                        disabledProviders: initialState.disabledProviders,
                        modeLabel: architecturePolicy.mode,
                    });
                }
            }
            return result;
        }
        catch (error) {
            if (this.routerMemory?.isAvailable()) {
                const failedProvider = initialConfigs.providers.providers.find((p) => p.id === loop.chosenProviderId) ??
                    plan.candidates[0]?.provider;
                const failedModel = failedProvider?.models?.find((m) => m.id === loop.chosenModelId) ??
                    plan.candidates[0]?.model;
                if (failedProvider && failedModel) {
                    this.routerMemory.onRunCompleted({
                        runId: task.taskId,
                        sessionId: sessionKey,
                        provider: failedProvider,
                        model: failedModel,
                        toolName: tool,
                        prompt: effectivePrompt,
                        readOnly: !isWriteTask,
                        ...(trackedAllowedPaths.length ? { allowedPaths: trackedAllowedPaths } : {}),
                        ...(request.thinking_level ? { thinkingLevel: request.thinking_level } : {}),
                        inputTokens: loop.initialInputTokens || estimatedTokens,
                        peakContextTokens: loop.peakContextTokens || loop.lastUsage?.input || estimatedTokens,
                        totalInputTokens: loop.lastUsage?.input || estimatedTokens,
                        totalOutputTokens: loop.lastUsage?.output || 0,
                        cachedInputTokens: loop.lastUsage?.cached || 0,
                        turnsUsed: loop.turnsUsed || 1,
                        toolCalls: loop.toolCallsCount || 0,
                        toolErrorCount: loop.toolErrorCount || 0,
                        toolSchemaErrorCount: loop.toolSchemaErrorCount || 0,
                        emptySearchCount: loop.emptySearchCount || 0,
                        repeatedCallCount: loop.repeatedCallCount || 0,
                        compactionCount: loop.compactionCount || 0,
                        toolTruncationCount: loop.toolTruncationCount || 0,
                        ok: false,
                        aborted: controller.signal.aborted,
                        error,
                        latencyMs: Math.max(0, this.now() - initialNow),
                        providersForCard: initialConfigs.providers.providers,
                        disabledProviders: initialState.disabledProviders,
                        modeLabel: architecturePolicy.mode,
                    });
                }
            }
            (0, fallbackGuard_1.finalizeRunFailure)({
                error,
                store: this.store,
                ...(this.telemetry ? { telemetry: this.telemetry } : {}),
                task,
                patchTask: (taskId, patch) => this.patchTask(taskId, patch),
                log: (taskId, line) => this.log(taskId, line),
                now: () => this.now(),
                aborted: controller.signal.aborted,
                ...(watchdogReason !== undefined ? { watchdogReason } : {}),
                ...(effectiveDeadlineMs !== undefined ? { effectiveDeadlineMs } : {}),
                ...(effectiveStallTimeoutMs !== undefined ? { effectiveStallTimeoutMs } : {}),
                ...(allowedPathsBaseline ? { allowedPathsBaseline } : {}),
                trackedAllowedPaths,
                ...(request.cwd ? { requestCwd: request.cwd } : {}),
                ...(pathLockLease ? { pathLockLease } : {}),
                ...(inflightKey !== undefined ? { inflightKey } : {}),
                dirtyTargets: this.dirtyTargets,
                activityStarted,
                activityId,
                ...(loop.lastUsage ? { lastUsage: loop.lastUsage } : {}),
                ...(loop.chosenContextWindow !== undefined ? { chosenContextWindow: loop.chosenContextWindow } : {}),
                ...(loop.lastFailedKey !== undefined ? { lastFailedKey: loop.lastFailedKey } : {}),
                demiurgeMode,
                sessionKey,
                recordDemiurgeFailure: (sessionId) => this.recordDemiurgeFailure(sessionId),
                recordDemiurgeMetric: (metric, delta) => this.recordDemiurgeMetric(metric, delta),
                buildErrorDetails,
            });
        }
        finally {
            watchdogsArmed = false;
            if (deadlineTimer)
                clearTimeout(deadlineTimer);
            if (stallTimer)
                clearTimeout(stallTimer);
            pathLockLease?.release();
            if (inflightKey && this.inflightTargets.get(inflightKey) === task.taskId) {
                this.inflightTargets.delete(inflightKey);
            }
            if (taskTracked)
                this.demiurgeScheduler.finish(sessionKey, task.taskId);
            externalSignal?.removeEventListener('abort', onExternalAbort);
            this.controllers.delete(task.taskId);
        }
    }
    runOffload(request) {
        return this.run('offload_fast_task', request);
    }
    runDelegate(request) {
        return this.run('delegate_heavy_subagent', request);
    }
    resolveResumeTarget(task) {
        return (0, fallbackGuard_1.resolveResumeTargetForTask)(this.store, task);
    }
    getTaskDetail(taskId) {
        return (0, fallbackGuard_1.buildTaskDetailView)({
            store: this.store,
            taskId,
            now: () => this.now(),
            isActive: (id) => this.controllers.has(id),
        });
    }
    async sendTaskMessage(taskId, rawMessage, options = {}) {
        return (0, fallbackGuard_1.sendTaskMessageImpl)({
            store: this.store,
            taskId,
            rawMessage,
            options,
            now: () => this.now(),
            isActive: (id) => this.controllers.has(id),
            patchTask: (id, patch) => this.patchTask(id, patch),
            runTask: (tool, request) => this.run(tool, request),
            getDetail: (id) => this.getTaskDetail(id),
        });
    }
    abortTask(taskId) {
        const controller = this.controllers.get(taskId);
        const task = this.store.getState().tasks.find((t) => t.taskId === taskId);
        if (!task)
            return { ok: false, taskId, status: 'unknown' };
        if (controller) {
            // Update the snapshot synchronously first so immediate reads never see 'running'.
            this.markAborted(taskId);
            controller.abort();
            return { ok: true, taskId, status: 'aborted' };
        }
        return { ok: false, taskId, status: task.status };
    }
    abortAll() {
        for (const [taskId, controller] of this.controllers) {
            this.markAborted(taskId);
            controller.abort();
        }
        this.controllers.clear();
    }
}
exports.TaskManager = TaskManager;
//# sourceMappingURL=taskManager.js.map