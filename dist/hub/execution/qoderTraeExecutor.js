"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.acquireIdleCliAccountSlot = acquireIdleCliAccountSlot;
exports.runQoderTraeCandidate = runQoderTraeCandidate;
/**
 * Qoder / Trae CLI candidate executor (Strangler-Fig split from taskManager.ts).
 * Uses region-isolated binary resolution (CN vs Global) via probeEnv + providerId.
 */
const node_crypto_1 = require("node:crypto");
const qoderTraeCli_1 = require("../drivers/qoderTraeCli");
const fallbackRouter_1 = require("../fallbackRouter");
const workspaceLock_1 = require("../workspaceLock");
const fallbackGuard_1 = require("./fallbackGuard");
function acquireIdleCliAccountSlot(params) {
    const { profileLock, providerAccounts, providerId, taskId, cooldowns, nowMs = Date.now(), excludeAccountKeys } = params;
    const slots = [];
    const isAccountCoolingDown = (accountKey) => {
        if (!cooldowns)
            return false;
        const entry = cooldowns[`${providerId}:account:${accountKey}`] ?? cooldowns[`${providerId}:${accountKey}`];
        if (!entry || typeof entry.until !== 'string')
            return false;
        const until = Date.parse(entry.until);
        return Number.isFinite(until) && until > nowMs;
    };
    if (providerAccounts) {
        const pid = providerId;
        const active = providerAccounts.getActiveAccount(pid);
        const all = providerAccounts.listAccounts().filter((a) => a.providerId === pid);
        const ordered = active ? [active, ...all.filter((a) => a.accountKey !== active.accountKey)] : all;
        const healthySlots = [];
        const coolingSlots = [];
        for (const acc of ordered) {
            if (excludeAccountKeys?.has(acc.accountKey))
                continue;
            const env = providerAccounts.resolveAccountCliEnv(pid, acc.accountKey);
            if (env.hasProfileAuth) {
                const slot = {
                    lockKey: (0, workspaceLock_1.cliAccountLockKey)({ providerId, accountKey: acc.accountKey }),
                    accountKey: acc.accountKey,
                    ...(env.configDir ? { configDir: env.configDir } : {}),
                    ...(env.traeHome ? { traeHome: env.traeHome } : {}),
                };
                if (isAccountCoolingDown(acc.accountKey))
                    coolingSlots.push(slot);
                else
                    healthySlots.push(slot);
            }
        }
        slots.push(...healthySlots, ...coolingSlots);
    }
    if (slots.length === 0 && (!excludeAccountKeys || excludeAccountKeys.size === 0)) {
        slots.push({ lockKey: (0, workspaceLock_1.cliAccountLockKey)({ providerId }) });
    }
    let lastHolder = 'unknown';
    let lastRetryAfter = 30000;
    for (const slot of slots) {
        const res = profileLock.tryAcquire(slot.lockKey, taskId, {
            retryAfterMs: 30000,
            providerId,
            ...(slot.accountKey ? { accountKey: slot.accountKey } : {}),
        });
        if (res.ok) {
            return {
                ok: true,
                lease: res,
                ...(slot.accountKey ? { accountKey: slot.accountKey } : {}),
                ...(slot.configDir ? { configDir: slot.configDir } : {}),
                ...(slot.traeHome ? { traeHome: slot.traeHome } : {}),
            };
        }
        const busyRes = res;
        lastHolder = busyRes.holderTaskId;
        lastRetryAfter = busyRes.retryAfterMs ?? 30000;
    }
    return { ok: false, holderTaskId: lastHolder, retryAfterMs: lastRetryAfter };
}
async function runQoderTraeCandidate(ctx) {
    const { task, request, candidate, freshProvider, nodeKey, controller } = ctx;
    const loop = ctx.loop;
    const signal = controller.signal;
    const family = (0, qoderTraeCli_1.qoderTraeFamilyOf)(freshProvider.id);
    if (!ctx.explicitSingleTarget && family) {
        // Wave 1: region-isolated CN/Global binary probe (managed-account profile env + providerId).
        const probeEnv = (0, qoderTraeCli_1.buildQoderTraeCliProbeEnv)(family, freshProvider.id, ctx.providerAccounts, process.env);
        if (!(0, qoderTraeCli_1.resolveQoderTraeCliBinary)(family, probeEnv, undefined, freshProvider.id).available) {
            const reason = `skipped: ${nodeKey} (cli_not_configured)`;
            ctx.log(task.taskId, reason);
            loop.skippedReasons.push(reason);
            return { type: 'continue' };
        }
    }
    const slotAcquire = acquireIdleCliAccountSlot({
        profileLock: ctx.profileLock,
        providerAccounts: ctx.providerAccounts,
        providerId: freshProvider.id,
        taskId: task.taskId,
        cooldowns: ctx.freshState?.cooldowns,
        nowMs: ctx.now(),
    });
    if (!slotAcquire.ok) {
        const busySlot = slotAcquire;
        const busyErr = new fallbackGuard_1.TaskManagerError('CLI_PROFILE_BUSY', `${freshProvider.id} CLI account profile is busy (held by task ${busySlot.holderTaskId}); wait, add an isolated account, or route to another idle provider.`, {
            status: 409,
            details: ctx.buildErrorDetails({
                holderTaskId: busySlot.holderTaskId,
                retryAfterMs: busySlot.retryAfterMs,
                providerId: freshProvider.id,
                busyChannels: ctx.profileLock.listBusy(ctx.now()),
            }),
        });
        if (ctx.pinnedMode && ctx.noInternalFailover) {
            ctx.log(task.taskId, `blocked: CLI_PROFILE_BUSY (${freshProvider.id}, holder=${busySlot.holderTaskId})`);
            ctx.throwPinnedNoFailover(busyErr, nodeKey, 'profile_busy', Math.max(1, Math.ceil(busySlot.retryAfterMs / 1000)), 'CLI_PROFILE_BUSY', { providerId: freshProvider.id, holderTaskId: busySlot.holderTaskId });
        }
        if (!ctx.explicitSingleTarget) {
            const reason = `skipped: ${nodeKey} (profile_busy_avoided, holder=${busySlot.holderTaskId})`;
            ctx.log(task.taskId, reason);
            loop.skippedReasons.push(reason);
            loop.lastError = busyErr;
            return { type: 'continue' };
        }
        ctx.log(task.taskId, `blocked: CLI_PROFILE_BUSY (${freshProvider.id}, holder=${busySlot.holderTaskId})`);
        throw busyErr;
    }
    const acquiredSlot = slotAcquire;
    const qtProfileLease = acquiredSlot.lease;
    loop.triedCandidates.push(nodeKey);
    ctx.log(task.taskId, `attempt: ${nodeKey} (${family} cli${acquiredSlot.accountKey ? `, account=${acquiredSlot.accountKey}` : ''})`);
    loop.chosenProviderId = freshProvider.id;
    loop.chosenModelId = candidate.model.id;
    loop.chosenContextWindow = ctx.candidateWindow(candidate) || undefined;
    ctx.patchTask(task.taskId, { provider: freshProvider.id, model: candidate.model.id });
    ctx.beginTelemetry(freshProvider.id, candidate.model.id);
    const qtPermissionMode = (request.permission_mode === 'bypassPermissions' ||
        request.permission_mode === 'default' ||
        request.permission_mode === 'plan' ||
        request.permission_mode === 'dontAsk' ||
        request.permission_mode === 'auto'
        ? request.permission_mode
        : 'acceptEdits');
    let candidateBaseline;
    try {
        candidateBaseline = (0, fallbackGuard_1.captureCandidateBaseline)(ctx.isWriteTask, request.cwd, ctx.allowedPaths);
        const qtResult = await ctx.runQoderTraeTask({
            providerId: freshProvider.id,
            prompt: ctx.effectivePrompt,
            ...(candidate.model.id ? { model: candidate.model.id } : {}),
            ...(request.cwd ? { cwd: request.cwd } : {}),
            ...(request.session_id ? { sessionId: request.session_id } : {}),
            ...(acquiredSlot.configDir ? { configDir: acquiredSlot.configDir } : {}),
            ...(acquiredSlot.traeHome ? { traeHome: acquiredSlot.traeHome } : {}),
            mode: ctx.tool === 'offload_fast_task' ? 'offload' : 'delegate',
            permissionMode: qtPermissionMode,
            ...(ctx.timeoutMs ? { timeoutMs: ctx.timeoutMs } : {}),
            signal,
            onProgress: () => ctx.touchProgress(),
        });
        const resolvedModel = qtResult.model || candidate.model.id;
        const usage = {
            input: qtResult.tokens?.input ?? 0,
            output: qtResult.tokens?.output ?? 0,
        };
        loop.lastUsage = usage;
        loop.lastThinking = (0, fallbackGuard_1.pickThinking)(qtResult);
        const spent = '0';
        const sessionId = qtResult.sessionId || request.session_id || (0, node_crypto_1.randomUUID)();
        ctx.telemetry?.updateActivity(ctx.activityId, {
            inputTokens: usage.input,
            outputTokens: usage.output,
        });
        const final = {
            taskId: task.taskId,
            text: qtResult.text,
            metaLine: '',
            provider: freshProvider.id,
            model: resolvedModel,
            spent,
            tokens: usage,
            sessionId,
            compactionCount: 0,
            savedTokensEst: 0,
        };
        final.metaLine = (0, fallbackGuard_1.metaFooter)(final);
        ctx.patchTask(task.taskId, {
            status: 'completed',
            provider: freshProvider.id,
            model: resolvedModel,
            spent,
            tokens: usage,
            sessionId,
            endedAt: (0, fallbackGuard_1.iso)(ctx.now()),
        });
        ctx.log(task.taskId, `completed: ${nodeKey} (${family} cli)`);
        return { type: 'result', result: final };
    }
    catch (error) {
        if (!signal.aborted) {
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
            });
        }
        const qtErr = error instanceof qoderTraeCli_1.QoderTraeCliError ? error : null;
        const kind = qtErr?.code === 'RATE_LIMITED'
            ? 'rate_limit'
            : qtErr?.code === 'QUOTA_EXHAUSTED'
                ? 'quota_exhausted'
                : qtErr?.code === 'AUTH_REQUIRED'
                    ? 'auth_error'
                    : qtErr?.code === 'CLI_TIMEOUT'
                        ? 'timeout'
                        : 'provider_error';
        if (ctx.pinnedMode && ctx.noInternalFailover) {
            const pinRetryRaw = error?.retryAfterSec;
            const pinRetryAfterSec = typeof pinRetryRaw === 'number' && Number.isFinite(pinRetryRaw) && pinRetryRaw > 0
                ? pinRetryRaw
                : (0, fallbackGuard_1.defaultCooldownSec)(kind);
            const pinCode = qtErr?.code || error?.code;
            ctx.throwPinnedNoFailover(error, nodeKey, kind, pinRetryAfterSec, typeof pinCode === 'string' && pinCode ? pinCode : undefined);
        }
        const modelUnavailable = (0, fallbackRouter_1.isModelUnavailableError)(error);
        const effectiveKind = modelUnavailable ? '503' : kind;
        const authFailover = kind === 'auth_error';
        if (authFailover) {
            try {
                ctx.store.recordProviderFailure(freshProvider.id, error, {
                    fallbackKind: 'auth',
                    taskId: task.taskId,
                });
            }
            catch {
                /* best-effort availability ledger update */
            }
            loop.failedProvidersInTask.add(freshProvider.id);
        }
        if (ctx.explicitSingleTarget || (!authFailover && !(0, fallbackGuard_1.shouldFallback)(effectiveKind, ctx.fallbackOn)))
            throw error;
        loop.lastError = error;
        loop.fallbackFailuresInTask += 1;
        loop.lastFailedKey = nodeKey;
        const { cooldownSec, consecutiveFailures } = ctx.recordFailureCooldown(nodeKey, effectiveKind, modelUnavailable ? fallbackRouter_1.MODEL_QUARANTINE_COOLDOWN_SEC : authFailover ? 3600 : undefined, 
        // Scope AUTH_REQUIRED cooldown to the failing account/nodeKey so other healthy
        // isolated accounts under the same provider remain routable.
        undefined);
        ctx.log(task.taskId, `cooldown: ${nodeKey} (${effectiveKind}, ${cooldownSec}s, streak=${consecutiveFailures})`);
        ctx.telemetry?.updateActivity(ctx.activityId, { retryIncrement: 1 });
        if (ctx.candidates[ctx.index + 1] && !signal.aborted)
            return { type: 'continue' };
        throw error;
    }
    finally {
        qtProfileLease.release();
    }
}
//# sourceMappingURL=qoderTraeExecutor.js.map