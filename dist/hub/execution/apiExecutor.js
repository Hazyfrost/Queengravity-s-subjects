"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.LOCAL_NO_AUTH_PLACEHOLDER = void 0;
exports.resolveRunWebBridge = resolveRunWebBridge;
exports.runApiCandidate = runApiCandidate;
/**
 * API provider candidate executor (Strangler-Fig split from taskManager.ts).
 * Also hosts the web-bridge factory used by API-agent workers.
 * Preserves API_MAX_TURNS_NO_CHANGES / TOOLS_UNSUPPORTED error codes so 0-change
 * write runs fall back safely (when the dirty guard is clean) or fail explicitly.
 */
const node_crypto_1 = require("node:crypto");
const apiAgent_1 = require("../drivers/apiAgent");
const config_1 = require("../config");
const types_1 = require("../types");
const cdpBrowser_1 = require("../browser/cdpBrowser");
const authBrowserManager_1 = require("../browser/authBrowserManager");
const webTools_1 = require("../webTools");
const fallbackRouter_1 = require("../fallbackRouter");
const circuitBreaker_1 = require("../state/circuitBreaker");
const cacheMetrics_1 = require("../quota/cacheMetrics");
const rateLimit_1 = require("../quota/rateLimit");
const modelFamilyFallback_1 = require("./modelFamilyFallback");
const contextHandoff_1 = require("./contextHandoff");
const analytics_1 = require("../analytics");
const fallbackGuard_1 = require("./fallbackGuard");
/** Placeholder API key used for local no-auth providers (no key required). */
exports.LOCAL_NO_AUTH_PLACEHOLDER = 'local';
// ───────────────────────────── Web bridge factory ─────────────────────────────
function resolveRunWebBridge(params) {
    const { webAccess, webMode: requestedWebMode, store, resolveDeps, cdpBrowser, authBrowser } = params;
    if (webAccess !== true)
        return undefined;
    const webConfig = store.getWebAccessConfig();
    if (!webConfig.enabled) {
        throw new fallbackGuard_1.TaskManagerError('WEB_ACCESS_DISABLED', 'Web access for subagents is disabled in Subject Harness HUD.', { status: 403 });
    }
    let googleApiKey;
    try {
        const state = store.getState();
        const providers = store.getConfigs().providers.providers || [];
        for (const id of ['google_ai_studio', 'google_gemini']) {
            if ((0, types_1.isProviderDisabled)(state, id))
                continue;
            const provider = providers.find((p) => p.id === id);
            if (!provider)
                continue;
            try {
                const key = (0, config_1.resolveProviderApiKey)(provider, resolveDeps);
                if (key) {
                    googleApiKey = key;
                    break;
                }
            }
            catch {
                /* provider unconfigured */
            }
        }
    }
    catch {
        googleApiKey = undefined;
    }
    const baseWebBridge = (0, webTools_1.createLocalWebBridge)({ config: webConfig, googleApiKey });
    const webMode = requestedWebMode ?? 'browser';
    let browserBridge;
    if (webMode === 'auth_browser' && authBrowser) {
        browserBridge = (0, authBrowserManager_1.createAuthBrowserBridge)(authBrowser, {
            allowLocalhost: webConfig.allowLocalhost,
        });
    }
    else if (webMode !== 'fetch' && cdpBrowser) {
        browserBridge = (0, cdpBrowser_1.createLocalBrowserBridge)(cdpBrowser, {
            allowLocalhost: webConfig.allowLocalhost,
        });
    }
    if (browserBridge) {
        const activeBridge = browserBridge;
        return {
            ...baseWebBridge,
            ...activeBridge,
            browserAct: (input) => activeBridge.browserAct({
                action: input.action,
                ...(input.ref !== undefined ? { ref: input.ref } : {}),
                ...(input.value !== undefined ? { value: input.value } : {}),
            }),
            browserExtract: (selector, maxChars, format) => activeBridge.browserExtract({
                ...(selector ? { selector } : {}),
                ...(maxChars !== undefined ? { maxChars } : {}),
                ...(format !== undefined ? { format } : {}),
            }),
        };
    }
    return baseWebBridge;
}
// ───────────────────────────── API candidate execution ─────────────────────────────
// Round-robin cursor per provider so multi-API key pools distribute load evenly.
const apiKeyRoundRobinCursor = new Map();
function isKeySlotCoolingDown(cooldowns, providerId, slotId, nowMs) {
    if (!cooldowns)
        return false;
    const entry = cooldowns[`${providerId}:key:${slotId}`];
    if (!entry || typeof entry.until !== 'string')
        return false;
    const untilMs = Date.parse(entry.until);
    return Number.isFinite(untilMs) && untilMs > nowMs;
}
function orderAvailableApiKeySlots(slots, providerId, cooldowns, nowMs) {
    if (slots.length <= 1)
        return slots;
    const ready = slots.filter((s) => !isKeySlotCoolingDown(cooldowns, providerId, s.id, nowMs));
    const pool = ready.length > 0 ? ready : slots;
    const cursor = apiKeyRoundRobinCursor.get(providerId) ?? 0;
    apiKeyRoundRobinCursor.set(providerId, (cursor + 1) % pool.length);
    const start = cursor % pool.length;
    return [...pool.slice(start), ...pool.slice(0, start)];
}
async function runApiCandidate(ctx) {
    const { task, request, candidate, freshProvider, freshState, nodeKey, controller } = ctx;
    const loop = ctx.loop;
    const signal = controller.signal;
    const breakerState = circuitBreaker_1.sharedNodeCircuitBreaker.getState(nodeKey, ctx.now());
    let acquiredProbe = false;
    if (breakerState === 'HALF_OPEN') {
        if (!circuitBreaker_1.sharedNodeCircuitBreaker.tryAcquireProbe(nodeKey, ctx.now())) {
            ctx.log(task.taskId, `circuit_probe_busy: ${nodeKey}`);
            return { type: 'continue' };
        }
        acquiredProbe = true;
    }
    loop.triedCandidates.push(nodeKey);
    ctx.log(task.taskId, `attempt: ${nodeKey}`);
    loop.chosenProviderId = freshProvider.id;
    loop.chosenModelId = candidate.model.id;
    loop.chosenContextWindow = ctx.candidateWindow(candidate) || undefined;
    ctx.patchTask(task.taskId, { provider: freshProvider.id, model: candidate.model.id });
    if (candidate.warning) {
        ctx.log(task.taskId, `warning: ${candidate.warning} ${nodeKey}`);
        ctx.store.emitFlash({
            kind: 'warning',
            text: `WorkBuddy explicit lock warning (${candidate.warning}) for ${nodeKey}`,
            provider: freshProvider.id,
            model: candidate.model.id,
        });
    }
    ctx.beginTelemetry(freshProvider.id, candidate.model.id);
    const compactionConfig = ctx.getEffectiveCompaction(request.compaction);
    const localActivityKey = `task:${task.taskId}:${ctx.index}:${freshProvider.id}`;
    const notifyLocalModelActivity = (phase) => {
        try {
            ctx.onLocalModelActivity?.({
                phase,
                key: localActivityKey,
                providerId: freshProvider.id,
                ...(candidate.model.id ? { modelId: candidate.model.id } : {}),
                ...(freshProvider.base_url ? { endpoint: freshProvider.base_url } : {}),
            });
        }
        catch {
            /* local lifecycle notifications must not break task dispatch */
        }
    };
    notifyLocalModelActivity('start');
    let candidateBaseline;
    let lastLimiterKey;
    const attemptStartedAt = ctx.now();
    const normPidForAcquire = freshProvider.id.trim().toLowerCase();
    // Stamp in-flight count at acquire time (ONLY actively running tasks, never queued)
    // so AIMD decrease & saturation-recovery counters are immune to completion-time races.
    const inFlightAtAcquire = Math.max(1, (freshState.tasks ?? []).filter((t) => t &&
        t.status === 'running' &&
        String(t.provider || '').trim().toLowerCase() === normPidForAcquire).length);
    const learnedCapAtAcquire = ctx.store.getLearnedMaxConcurrency?.(freshProvider.id);
    const wasSaturatedAtAcquire = typeof learnedCapAtAcquire === 'number' && inFlightAtAcquire >= learnedCapAtAcquire;
    // Cross-provider context handoff: reuse a prior provider's deterministic
    // handoff (when present) so this candidate resumes seamlessly, and key new
    // handoffs by the session id (falling back to a per-task key).
    const handoffKey = request.session_id ?? `task:${task.taskId}`;
    const incomingHandoff = contextHandoff_1.sharedContextHandoffStore.get(handoffKey);
    const crossProviderHandoff = incomingHandoff && incomingHandoff.fromProvider !== freshProvider.id ? incomingHandoff : undefined;
    const handoffBlock = crossProviderHandoff ? (0, contextHandoff_1.formatHandoffPromptBlock)(crossProviderHandoff) : undefined;
    const effectiveContext = [ctx.context, handoffBlock]
        .filter((part) => typeof part === 'string' && part.trim().length > 0)
        .join('\n\n');
    try {
        const allKeySlots = (0, config_1.resolveProviderApiKeys)(freshProvider, ctx.resolveDeps);
        const isLocalNoKey = allKeySlots.length === 0 &&
            (freshProvider.category === 'local' ||
                /^(?:https?:\/\/)?(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[?::1\]?)(?::|\/|$)/i.test(String(freshProvider.base_url || '').trim()));
        if (allKeySlots.length === 0 && !isLocalNoKey) {
            const missingKeyErr = new apiAgent_1.ApiAgentError('config', `Provider ${freshProvider.id} has no API key.`);
            try {
                ctx.store.recordProviderFailure(freshProvider.id, missingKeyErr, {
                    fallbackKind: 'auth',
                    taskId: task.taskId,
                });
            }
            catch {
                /* best-effort availability ledger update */
            }
            throw missingKeyErr;
        }
        const localPlaceholder = 'local';
        const effectiveKeySlots = allKeySlots.length > 0
            ? allKeySlots
            : [
                {
                    id: exports.LOCAL_NO_AUTH_PLACEHOLDER,
                    label: 'Local',
                    apiKey: localPlaceholder,
                },
            ];
        const orderedSlots = orderAvailableApiKeySlots(effectiveKeySlots, freshProvider.id, freshState.cooldowns, ctx.now());
        let apiResult;
        let lastSlotError;
        for (let slotIdx = 0; slotIdx < orderedSlots.length; slotIdx += 1) {
            const slot = orderedSlots[slotIdx];
            if (orderedSlots.length > 1) {
                ctx.log(task.taskId, `api_key_slot: ${freshProvider.id} slot=${slot.id} (${slotIdx + 1}/${orderedSlots.length})`);
            }
            const limiterKey = `${freshProvider.id}:${slot.id}`;
            lastLimiterKey = limiterKey;
            candidateBaseline = (0, fallbackGuard_1.captureCandidateBaseline)(ctx.isWriteTask, request.cwd, ctx.allowedPaths);
            try {
                const slotLease = await rateLimit_1.sharedAdaptiveRateLimiter.acquireSlot(limiterKey, {
                    maxWaitMs: 5000,
                    signal,
                });
                if (slotLease.acquired === false) {
                    if (signal.aborted || slotLease.reason === 'aborted') {
                        throw new apiAgent_1.ApiAgentError('aborted', `Aborted while waiting for rate-limit slot on ${limiterKey}`);
                    }
                    throw new apiAgent_1.ApiAgentError('rate_limit', `Rate-limit queue wait exceeded for ${limiterKey}`, {
                        status: 429,
                        retryAfterSec: Math.max(1, Math.ceil(slotLease.retryAfterMs / 1000)),
                    });
                }
                try {
                    apiResult = await (0, apiAgent_1.runApiAgentTask)({
                        provider: freshProvider,
                        model: candidate.model,
                        apiKey: slot.apiKey,
                        prompt: ctx.effectivePrompt,
                        ...(effectiveContext ? { context: effectiveContext } : {}),
                        ...(request.messages ? { messages: request.messages } : {}),
                        compaction: compactionConfig,
                        ...(ctx.summarize ? { summarize: ctx.summarize } : {}),
                        injectReturnDirective: true,
                        onProgress: () => ctx.touchProgress(),
                        ...(() => {
                            const resolved = request.thinking_level ??
                                freshState.providerSettings?.[freshProvider.id]?.thinkingLevel ??
                                freshProvider.thinking_level;
                            return resolved ? { thinkingLevel: resolved } : {};
                        })(),
                        ...((ctx.tool === 'delegate_heavy_subagent' && request.cwd) || request.swarm
                            ? {
                                enableLocalTools: true,
                                cwd: request.cwd ?? process.cwd(),
                                permissionMode: request.permission_mode ?? 'acceptEdits',
                                ...(request.readOnly ? { readOnly: true } : {}),
                                ...(request.writeDomain ? { writeDomain: request.writeDomain } : {}),
                                ...(request.allowedPaths?.length ? { allowedWritePaths: request.allowedPaths } : {}),
                                ...(request.swarm ? { swarm: request.swarm } : {}),
                                ...(ctx.effectiveMaxTurns !== undefined ? { maxTurns: ctx.effectiveMaxTurns } : {}),
                                ...(ctx.maxToolOutputChars !== undefined ? { maxToolOutputChars: ctx.maxToolOutputChars } : {}),
                            }
                            : {}),
                        signal,
                        ...(ctx.timeoutMs ? { timeoutMs: ctx.timeoutMs } : {}),
                        ...(ctx.webBridge ? { web: ctx.webBridge, readOnly: true } : {}),
                        fetch: ((...args) => {
                            ctx.touchProgress();
                            return (ctx.fetchImpl ?? fetch)(...args);
                        }),
                    });
                }
                finally {
                    slotLease.release();
                }
                if (apiResult.rateLimit) {
                    rateLimit_1.sharedAdaptiveRateLimiter.observeHeaders(limiterKey, apiResult.rateLimit, ctx.now());
                }
                break;
            }
            catch (slotError) {
                lastSlotError = slotError;
                if (signal.aborted || slotIdx >= orderedSlots.length - 1) {
                    throw slotError;
                }
                const slotTerminal = (0, fallbackGuard_1.classifyTerminalTaskError)(slotError);
                (0, fallbackGuard_1.guardDirtyWriteBeforeFallback)({
                    isWriteTask: ctx.isWriteTask,
                    cwd: request.cwd,
                    allowedPaths: ctx.allowedPaths,
                    baseline: candidateBaseline,
                    inflightKey: ctx.inflightKey,
                    taskId: task.taskId,
                    nodeKey,
                    dirtyTargets: ctx.dirtyTargets,
                    log: (line) => ctx.log(task.taskId, line),
                    now: ctx.now,
                    autoRollback: !slotTerminal,
                });
                const { kind: slotKind, retryAfterSec: slotRetryAfter } = (0, fallbackGuard_1.classifyFallbackError)(slotError);
                const slotFailoverEligible = slotKind === '429' ||
                    slotKind === 'rate_limit' ||
                    slotKind === 'quota_exhausted' ||
                    slotKind === 'auth' ||
                    slotKind === '5xx' ||
                    slotKind === 'timeout' ||
                    (0, fallbackRouter_1.isProviderScopedFailure)(slotError, slotKind);
                if (!slotFailoverEligible) {
                    throw slotError;
                }
                const keyCooldownNode = `${freshProvider.id}:key:${slot.id}`;
                const { cooldownSec: slotCdSec } = ctx.recordFailureCooldown(keyCooldownNode, slotKind, slotRetryAfter ?? 300);
                ctx.log(task.taskId, `api_key_failover: ${keyCooldownNode} (${slotKind}, ${slotCdSec}s) -> ${orderedSlots[slotIdx + 1].id}`);
            }
        }
        if (!apiResult) {
            throw lastSlotError ?? new apiAgent_1.ApiAgentError('config', `Provider ${freshProvider.id} failed across all API keys.`);
        }
        circuitBreaker_1.sharedNodeCircuitBreaker.recordSuccess(nodeKey);
        ctx.telemetry?.recordLatency(freshProvider.id, candidate.model.id, Math.max(0, ctx.now() - attemptStartedAt), true);
        if (apiResult.modifiedFiles?.length) {
            ctx.log(task.taskId, `modified_files: ${apiResult.modifiedFiles.join(', ')}`);
        }
        const usage = apiResult.usage ?? { input: 0, output: 0 };
        loop.lastUsage = usage;
        loop.lastThinking = (0, fallbackGuard_1.pickThinking)(apiResult);
        loop.initialInputTokens = apiResult.initialInputTokens ?? usage.input;
        loop.peakContextTokens = apiResult.peakContextTokens ?? usage.input;
        loop.turnsUsed = apiResult.turnsUsed ?? 1;
        loop.toolCallsCount = apiResult.executedToolCallsCount ?? 0;
        loop.toolErrorCount = apiResult.toolErrorCount ?? 0;
        loop.toolSchemaErrorCount = apiResult.toolSchemaErrorCount ?? 0;
        loop.emptySearchCount = apiResult.emptySearchCount ?? 0;
        loop.repeatedCallCount = apiResult.repeatedCallCount ?? 0;
        loop.compactionCount = apiResult.compactionCount ?? 0;
        loop.toolTruncationCount = apiResult.toolTruncationCount ?? 0;
        loop.modifiedFilesCount = apiResult.modifiedFiles?.length ?? 0;
        const spent = (0, fallbackGuard_1.formatSpent)(freshProvider.id, candidate.model, usage.input, usage.output);
        const rawCostUsd = ((candidate.model.price_per_1m_in ?? 0) * usage.input +
            (candidate.model.price_per_1m_out ?? 0) * usage.output) /
            1000000;
        if (Number.isFinite(rawCostUsd) && rawCostUsd > 0 && candidate.model.is_free !== true) {
            const quotaCurrency = freshState.quotas[freshProvider.id]?.currency?.toUpperCase();
            const providerIdLower = freshProvider.id.toLowerCase();
            const isCny = quotaCurrency === 'CNY' || quotaCurrency === 'RMB'
                ? true
                : quotaCurrency === 'USD'
                    ? false
                    : providerIdLower === 'deepseek' || providerIdLower.startsWith('deepseek');
            if (isCny)
                loop.lastCostCny = rawCostUsd * analytics_1.USD_TO_CNY;
            else
                loop.lastCostUsd = rawCostUsd;
        }
        ctx.quota.recordUsage(freshProvider.id, candidate.model, usage.input, usage.output);
        const cacheHit = typeof usage.cached === 'number' ? usage.cached : undefined;
        try {
            cacheMetrics_1.sharedPromptCacheTracker.record({
                providerId: freshProvider.id,
                modelId: candidate.model.id,
                inputTokens: usage.input,
                cachedTokens: cacheHit ?? 0,
                ...(candidate.model.price_per_1m_in !== undefined
                    ? { pricePer1mIn: candidate.model.price_per_1m_in }
                    : {}),
            });
        }
        catch {
            /* cache savings ledger must never break task dispatch */
        }
        const cacheMiss = cacheHit !== undefined ? Math.max(0, usage.input - cacheHit) : undefined;
        ctx.telemetry?.updateActivity(ctx.activityId, {
            inputTokens: usage.input,
            outputTokens: usage.output,
            ...(cacheHit !== undefined ? { cacheHitTokens: cacheHit } : {}),
            ...(cacheMiss !== undefined ? { cacheMissTokens: cacheMiss } : {}),
        });
        const sessionId = request.session_id ?? (0, node_crypto_1.randomUUID)();
        // Clear any consumed handoff for this session now that a provider succeeded.
        if (contextHandoff_1.sharedContextHandoffStore.has(handoffKey))
            contextHandoff_1.sharedContextHandoffStore.delete(handoffKey);
        const compactionCount = Math.max(0, Math.floor(apiResult.compactionCount ?? 0));
        const savedTokensEst = Math.max(0, Math.floor(apiResult.savedTokensEst ?? 0));
        if (compactionCount > 0) {
            ctx.log(task.taskId, `compaction: count=${compactionCount} saved~${savedTokensEst} tokens`);
        }
        const final = {
            taskId: task.taskId,
            text: apiResult.text,
            metaLine: '',
            provider: freshProvider.id,
            model: apiResult.model,
            spent,
            tokens: usage,
            sessionId,
            compactionCount,
            savedTokensEst,
            ...(apiResult.modifiedFiles?.length ? { modifiedFiles: [...apiResult.modifiedFiles] } : {}),
        };
        final.metaLine = (0, fallbackGuard_1.metaFooter)(final);
        ctx.patchTask(task.taskId, {
            status: 'completed',
            provider: freshProvider.id,
            model: apiResult.model,
            spent,
            tokens: usage,
            sessionId,
            compactionCount,
            savedTokensEst,
            endedAt: (0, fallbackGuard_1.iso)(ctx.now()),
        });
        try {
            ctx.store.recordProviderConcurrencySuccess?.(freshProvider.id, {
                wasSaturated: wasSaturatedAtAcquire,
            });
        }
        catch {
            /* best-effort concurrency memory update */
        }
        ctx.log(task.taskId, `completed: ${nodeKey} spent=${spent}`);
        return { type: 'result', result: final };
    }
    catch (error) {
        loop.lastFailedKey = nodeKey;
        ctx.telemetry?.recordLatency(freshProvider.id, candidate.model.id, Math.max(0, ctx.now() - attemptStartedAt), false);
        const status = (0, fallbackGuard_1.errorStatus)(error);
        ctx.telemetry?.recordProviderError(ctx.activityId, {
            ...(status !== undefined ? { status } : {}),
            message: error instanceof Error ? error.message : String(error),
            ...((0, fallbackGuard_1.isFatalError)(error) ? { fatal: true } : {}),
        });
        if (signal.aborted) {
            if (acquiredProbe)
                circuitBreaker_1.sharedNodeCircuitBreaker.cancelProbe(nodeKey);
            throw error;
        }
        const terminal = (0, fallbackGuard_1.classifyTerminalTaskError)(error);
        // P0 dirty-write guard: auto-rollback partial writes when a restorable
        // snapshot exists so failover stays seamless; otherwise abort with 409.
        (0, fallbackGuard_1.guardDirtyWriteBeforeFallback)({
            isWriteTask: ctx.isWriteTask,
            cwd: request.cwd,
            allowedPaths: ctx.allowedPaths,
            baseline: candidateBaseline,
            inflightKey: ctx.inflightKey,
            taskId: task.taskId,
            nodeKey,
            dirtyTargets: ctx.dirtyTargets,
            log: (line) => ctx.log(task.taskId, line),
            now: ctx.now,
            autoRollback: !terminal,
        });
        if (terminal) {
            ctx.log(task.taskId, `fail-fast: ${terminal.kind} (${nodeKey})`);
            throw new fallbackGuard_1.TaskManagerError(terminal.code, terminal.message, {
                status: 422,
                details: ctx.buildErrorDetails({
                    failed_candidate: nodeKey,
                    failure_kind: terminal.kind,
                }),
            });
        }
        const { kind, retryAfterSec } = (0, fallbackGuard_1.classifyFallbackError)(error);
        const errMsg = error instanceof Error ? error.message : String(error ?? '');
        const isOverloaded503 = (kind === '503' || status === 503 || status === 529) &&
            /overload|concurr|capacity|busy|too many/i.test(errMsg);
        const concurrencySensitiveError = kind === '429' ||
            kind === 'rate_limit' ||
            kind === 'busy' ||
            isOverloaded503;
        if (concurrencySensitiveError && inFlightAtAcquire >= 2) {
            try {
                const reducedCap = ctx.store.recordProviderConcurrencyError?.(freshProvider.id, inFlightAtAcquire, kind, { debounceWindowMs: 10000 });
                if (reducedCap !== undefined) {
                    ctx.log(task.taskId, `concurrency_memory: reduced ${freshProvider.id} maxConcurrency to ${reducedCap} (inFlightAtAcquire=${inFlightAtAcquire}, kind=${kind})`);
                }
            }
            catch {
                /* best-effort concurrency memory update */
            }
        }
        if (kind === 'context') {
            const failedWindow = ctx.candidateWindow(candidate);
            loop.contextWindowFloor = Math.max(loop.contextWindowFloor ?? 0, failedWindow);
            loop.contextFailure = { nodeKey, contextWindow: failedWindow };
            loop.lastError = error;
            const hasLarger = ctx.candidates
                .slice(ctx.index + 1)
                .some((next) => ctx.candidateWindow(next) > loop.contextWindowFloor);
            if (!hasLarger) {
                ctx.log(task.taskId, `fail-fast: context_too_large (${nodeKey}, window=${failedWindow})`);
                throw ctx.contextTooLargeError(loop.contextFailure);
            }
            ctx.log(task.taskId, `context escalation: ${nodeKey} (window=${failedWindow}) -> larger window only`);
            ctx.telemetry?.updateActivity(ctx.activityId, { retryIncrement: 1 });
            return { type: 'continue' };
        }
        if (ctx.pinnedMode && ctx.noInternalFailover) {
            const pinStatus = error?.status;
            ctx.throwPinnedNoFailover(error, nodeKey, kind, retryAfterSec, typeof pinStatus === 'number' && pinStatus >= 400 ? `UPSTREAM_HTTP_${pinStatus}` : undefined);
        }
        // Wave 1 API write-convergence codes: preserve them and allow a safe fallback
        // (dirty guard already verified 0 on-disk changes) to the next tool-capable candidate.
        const rawCode = typeof error?.code === 'string'
            ? error.code.trim()
            : '';
        const apiWriteConvergence = rawCode === 'API_MAX_TURNS_NO_CHANGES' || rawCode === 'TOOLS_UNSUPPORTED';
        const authOrMissingKey = kind === 'auth' ||
            (error instanceof apiAgent_1.ApiAgentError && error.code === 'config' && /no API key/i.test(error.message));
        if (!apiWriteConvergence && !authOrMissingKey && !(0, fallbackGuard_1.shouldFallback)(kind, ctx.fallbackOn))
            throw error;
        loop.lastError = error;
        loop.fallbackFailuresInTask += 1;
        const skipCooldown = rawCode === 'API_MAX_TURNS_NO_CHANGES';
        const providerScoped = (0, fallbackRouter_1.isProviderScopedFailure)(error, kind);
        const explicitOverrideSec = providerScoped
            ? (retryAfterSec ?? ((0, fallbackRouter_1.isTransientInFlightBudgetError)(error) ? undefined : 900))
            : retryAfterSec;
        const cooldownKey = providerScoped ? `${freshProvider.id}:*` : nodeKey;
        if (skipCooldown) {
            // Healthy provider: no cooldown, no cooldown flash. Still allow candidate fallback below.
            if (acquiredProbe)
                circuitBreaker_1.sharedNodeCircuitBreaker.cancelProbe(nodeKey);
            ctx.log(task.taskId, `skip-cooldown: ${nodeKey} (${rawCode})`);
        }
        else {
            if ((kind === '429' || kind === 'rate_limit') && lastLimiterKey) {
                rateLimit_1.sharedAdaptiveRateLimiter.markRateLimited(lastLimiterKey, (retryAfterSec ?? 15) * 1000, ctx.now());
            }
            circuitBreaker_1.sharedNodeCircuitBreaker.recordFailure(nodeKey, kind, ctx.now());
            const { cooldownSec: effectiveCooldownSec, consecutiveFailures } = ctx.recordFailureCooldown(nodeKey, kind, explicitOverrideSec, providerScoped ? freshProvider.id : undefined);
            if (providerScoped) {
                loop.failedProvidersInTask.add(freshProvider.id);
            }
            ctx.store.emitFlash({
                kind: 'fallback',
                text: `Cooling down ${cooldownKey} (${kind}, ${effectiveCooldownSec}s, #${consecutiveFailures})`,
                provider: freshProvider.id,
            });
            ctx.log(task.taskId, `cooldown: ${cooldownKey} (${kind}, ${effectiveCooldownSec}s, streak=${consecutiveFailures})`);
            ctx.telemetry?.updateActivity(ctx.activityId, { retryIncrement: 1 });
        }
        if ((0, fallbackRouter_1.isModelUnavailableError)(error) && !ctx.pinnedMode) {
            const siblings = (0, modelFamilyFallback_1.findSiblingModelsInProvider)(freshProvider, candidate.model.id);
            const existingKeys = new Set([
                ...loop.triedCandidates,
                ...ctx.candidates.map((c) => c.nodeKey),
            ]);
            const sibling = siblings.find((m) => !existingKeys.has(`${freshProvider.id}:${m.id}`));
            if (sibling) {
                const siblingKey = `${freshProvider.id}:${sibling.id}`;
                ctx.candidates.splice(ctx.index + 1, 0, {
                    ...candidate,
                    nodeKey: siblingKey,
                    model: sibling,
                });
                ctx.log(task.taskId, `model_family_fallback: ${nodeKey} -> ${siblingKey}`);
            }
        }
        const next = ctx.candidates.slice(ctx.index + 1).find((c) => !loop.failedProvidersInTask.has(c.provider.id));
        if (next && !signal.aborted) {
            if (next.provider.id !== freshProvider.id) {
                contextHandoff_1.sharedContextHandoffStore.put((0, contextHandoff_1.buildDeterministicHandoff)({
                    sessionId: handoffKey,
                    fromProvider: freshProvider.id,
                    fromModel: candidate.model.id,
                    reason: kind,
                    prompt: ctx.effectivePrompt,
                    messages: request.messages,
                }));
            }
            ctx.store.emitFlash({
                kind: 'fallback',
                text: `Fallback ${cooldownKey} -> ${next.nodeKey} (${kind})`,
                provider: next.provider.id,
                model: next.model.id,
            });
            ctx.log(task.taskId, `fallback: ${cooldownKey} -> ${next.nodeKey} (${kind})`);
            ctx.telemetry?.updateActivity(ctx.activityId, { retryIncrement: 1 });
            return { type: 'continue' };
        }
        throw error;
    }
    finally {
        notifyLocalModelActivity('end');
    }
}
//# sourceMappingURL=apiExecutor.js.map