/**
 * Qoder / Trae CLI candidate executor (Strangler-Fig split from taskManager.ts).
 * Uses region-isolated binary resolution (CN vs Global) via probeEnv + providerId.
 */
import { randomUUID } from 'node:crypto';
import {
  buildQoderTraeCliProbeEnv,
  qoderTraeFamilyOf,
  QoderTraeCliError,
  resolveQoderTraeCliBinary,
} from '../drivers/qoderTraeCli';
import {
  MODEL_QUARANTINE_COOLDOWN_SEC,
  isModelUnavailableError,
} from '../fallbackRouter';
import { cliAccountLockKey, type WorkbuddyProfileLease } from '../workspaceLock';
import type { ProviderAccountStore } from '../providers/accounts';
import type { TaskResult } from '../taskManager';
import {
  TaskManagerError,
  captureCandidateBaseline,
  defaultCooldownSec,
  guardDirtyWriteBeforeFallback,
  iso,
  metaFooter,
  pickThinking,
  shouldFallback,
  type AllowedPathFingerprint,
  type CandidateAttemptOutcome,
  type CandidateExecutionContext,
} from './fallbackGuard';

export function acquireIdleCliAccountSlot(params: {
  profileLock: CandidateExecutionContext['profileLock'];
  providerAccounts?: ProviderAccountStore;
  providerId: string;
  taskId: string;
  cooldowns?: Record<string, { until?: string }>;
  nowMs?: number;
  excludeAccountKeys?: ReadonlySet<string>;
}):
  | { ok: true; lease: WorkbuddyProfileLease; accountKey?: string; configDir?: string; traeHome?: string }
  | { ok: false; holderTaskId: string; retryAfterMs: number } {
  const { profileLock, providerAccounts, providerId, taskId, cooldowns, nowMs = Date.now(), excludeAccountKeys } = params;
  type Slot = { lockKey: string; accountKey?: string; configDir?: string; traeHome?: string };
  const slots: Slot[] = [];
  const isAccountCoolingDown = (accountKey: string): boolean => {
    if (!cooldowns) return false;
    const entry = cooldowns[`${providerId}:account:${accountKey}`] ?? cooldowns[`${providerId}:${accountKey}`];
    if (!entry || typeof entry.until !== 'string') return false;
    const until = Date.parse(entry.until);
    return Number.isFinite(until) && until > nowMs;
  };
  if (providerAccounts) {
    const pid = providerId as Parameters<ProviderAccountStore['getActiveAccount']>[0];
    const active = providerAccounts.getActiveAccount(pid);
    const all = providerAccounts.listAccounts().filter((a) => a.providerId === pid);
    const ordered = active ? [active, ...all.filter((a) => a.accountKey !== active.accountKey)] : all;
    const healthySlots: Slot[] = [];
    const coolingSlots: Slot[] = [];
    for (const acc of ordered) {
      if (excludeAccountKeys?.has(acc.accountKey)) continue;
      const env = providerAccounts.resolveAccountCliEnv(pid, acc.accountKey);
      if (env.hasProfileAuth) {
        const slot: Slot = {
          lockKey: cliAccountLockKey({ providerId, accountKey: acc.accountKey }),
          accountKey: acc.accountKey,
          ...(env.configDir ? { configDir: env.configDir } : {}),
          ...(env.traeHome ? { traeHome: env.traeHome } : {}),
        };
        if (isAccountCoolingDown(acc.accountKey)) coolingSlots.push(slot);
        else healthySlots.push(slot);
      }
    }
    slots.push(...healthySlots, ...coolingSlots);
  }
  if (slots.length === 0 && (!excludeAccountKeys || excludeAccountKeys.size === 0)) {
    slots.push({ lockKey: cliAccountLockKey({ providerId }) });
  }
  let lastHolder = 'unknown';
  let lastRetryAfter = 30_000;
  for (const slot of slots) {
    const res = profileLock.tryAcquire(slot.lockKey, taskId, {
      retryAfterMs: 30_000,
      providerId,
      ...(slot.accountKey ? { accountKey: slot.accountKey } : {}),
    });
    if (res.ok) {
      return {
        ok: true,
        lease: res as WorkbuddyProfileLease,
        ...(slot.accountKey ? { accountKey: slot.accountKey } : {}),
        ...(slot.configDir ? { configDir: slot.configDir } : {}),
        ...(slot.traeHome ? { traeHome: slot.traeHome } : {}),
      };
    }
    const busyRes = res as { holderTaskId: string; retryAfterMs?: number };
    lastHolder = busyRes.holderTaskId;
    lastRetryAfter = busyRes.retryAfterMs ?? 30_000;
  }
  return { ok: false, holderTaskId: lastHolder, retryAfterMs: lastRetryAfter };
}

export async function runQoderTraeCandidate(
  ctx: CandidateExecutionContext,
): Promise<CandidateAttemptOutcome> {
  const { task, request, candidate, freshProvider, nodeKey, controller } = ctx;
  const loop = ctx.loop;
  const signal = controller.signal;
  const family = qoderTraeFamilyOf(freshProvider.id);

  if (!ctx.explicitSingleTarget && family) {
    // Wave 1: region-isolated CN/Global binary probe (managed-account profile env + providerId).
    const probeEnv = buildQoderTraeCliProbeEnv(
      family,
      freshProvider.id,
      ctx.providerAccounts,
      process.env,
    );
    if (!resolveQoderTraeCliBinary(family, probeEnv, undefined, freshProvider.id).available) {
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
    const busySlot = slotAcquire as { holderTaskId: string; retryAfterMs: number };
    const busyErr = new TaskManagerError(
      'CLI_PROFILE_BUSY',
      `${freshProvider.id} CLI account profile is busy (held by task ${busySlot.holderTaskId}); wait, add an isolated account, or route to another idle provider.`,
      {
        status: 409,
        details: ctx.buildErrorDetails({
          holderTaskId: busySlot.holderTaskId,
          retryAfterMs: busySlot.retryAfterMs,
          providerId: freshProvider.id,
          busyChannels: ctx.profileLock.listBusy(ctx.now()),
        }),
      },
    );
    if (ctx.pinnedMode && ctx.noInternalFailover) {
      ctx.log(
        task.taskId,
        `blocked: CLI_PROFILE_BUSY (${freshProvider.id}, holder=${busySlot.holderTaskId})`,
      );
      ctx.throwPinnedNoFailover(
        busyErr,
        nodeKey,
        'profile_busy',
        Math.max(1, Math.ceil(busySlot.retryAfterMs / 1000)),
        'CLI_PROFILE_BUSY',
        { providerId: freshProvider.id, holderTaskId: busySlot.holderTaskId },
      );
    }
    if (!ctx.explicitSingleTarget) {
      const reason = `skipped: ${nodeKey} (profile_busy_avoided, holder=${busySlot.holderTaskId})`;
      ctx.log(task.taskId, reason);
      loop.skippedReasons.push(reason);
      loop.lastError = busyErr;
      return { type: 'continue' };
    }
    ctx.log(
      task.taskId,
      `blocked: CLI_PROFILE_BUSY (${freshProvider.id}, holder=${busySlot.holderTaskId})`,
    );
    throw busyErr;
  }
  const acquiredSlot = slotAcquire as {
    ok: true;
    lease: WorkbuddyProfileLease;
    accountKey?: string;
    configDir?: string;
    traeHome?: string;
  };
  const qtProfileLease = acquiredSlot.lease;
  loop.triedCandidates.push(nodeKey);
  ctx.log(
    task.taskId,
    `attempt: ${nodeKey} (${family} cli${acquiredSlot.accountKey ? `, account=${acquiredSlot.accountKey}` : ''})`,
  );
  loop.chosenProviderId = freshProvider.id;
  loop.chosenModelId = candidate.model.id;
  loop.chosenContextWindow = ctx.candidateWindow(candidate) || undefined;
  ctx.patchTask(task.taskId, { provider: freshProvider.id, model: candidate.model.id });
  ctx.beginTelemetry(freshProvider.id, candidate.model.id);
  const qtPermissionMode = (
    request.permission_mode === 'bypassPermissions' ||
    request.permission_mode === 'default' ||
    request.permission_mode === 'plan' ||
    request.permission_mode === 'dontAsk' ||
    request.permission_mode === 'auto'
      ? request.permission_mode
      : 'acceptEdits'
  );
  let candidateBaseline: Map<string, AllowedPathFingerprint> | undefined;
  try {
    candidateBaseline = captureCandidateBaseline(ctx.isWriteTask, request.cwd, ctx.allowedPaths);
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
    loop.lastThinking = pickThinking(qtResult);
    const spent = '0';
    const sessionId = qtResult.sessionId || request.session_id || randomUUID();
    ctx.telemetry?.updateActivity(ctx.activityId, {
      inputTokens: usage.input,
      outputTokens: usage.output,
    });
    const final: TaskResult = {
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
    final.metaLine = metaFooter(final);
    ctx.patchTask(task.taskId, {
      status: 'completed',
      provider: freshProvider.id,
      model: resolvedModel,
      spent,
      tokens: usage,
      sessionId,
      endedAt: iso(ctx.now()),
    });
    ctx.log(task.taskId, `completed: ${nodeKey} (${family} cli)`);
    return { type: 'result', result: final };
  } catch (error) {
    if (!signal.aborted) {
      guardDirtyWriteBeforeFallback({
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
    const qtErr = error instanceof QoderTraeCliError ? error : null;
    const kind =
      qtErr?.code === 'RATE_LIMITED'
        ? 'rate_limit'
        : qtErr?.code === 'QUOTA_EXHAUSTED'
          ? 'quota_exhausted'
          : qtErr?.code === 'AUTH_REQUIRED'
            ? 'auth_error'
            : qtErr?.code === 'CLI_TIMEOUT'
              ? 'timeout'
              : 'provider_error';
    if (ctx.pinnedMode && ctx.noInternalFailover) {
      const pinRetryRaw = (error as { retryAfterSec?: unknown } | null)?.retryAfterSec;
      const pinRetryAfterSec =
        typeof pinRetryRaw === 'number' && Number.isFinite(pinRetryRaw) && pinRetryRaw > 0
          ? pinRetryRaw
          : defaultCooldownSec(kind);
      const pinCode = qtErr?.code || (error as { code?: unknown } | null)?.code;
      ctx.throwPinnedNoFailover(
        error,
        nodeKey,
        kind,
        pinRetryAfterSec,
        typeof pinCode === 'string' && pinCode ? pinCode : undefined,
      );
    }
    const modelUnavailable = isModelUnavailableError(error);
    const effectiveKind = modelUnavailable ? '503' : kind;
    const authFailover = kind === 'auth_error';
    if (authFailover) {
      try {
        ctx.store.recordProviderFailure(freshProvider.id, error, {
          fallbackKind: 'auth',
          taskId: task.taskId,
        });
      } catch {
        /* best-effort availability ledger update */
      }
      loop.failedProvidersInTask.add(freshProvider.id);
    }
    if (ctx.explicitSingleTarget || (!authFailover && !shouldFallback(effectiveKind, ctx.fallbackOn))) throw error;
    loop.lastError = error;
    loop.fallbackFailuresInTask += 1;
    loop.lastFailedKey = nodeKey;
    const { cooldownSec, consecutiveFailures } = ctx.recordFailureCooldown(
      nodeKey,
      effectiveKind,
      modelUnavailable ? MODEL_QUARANTINE_COOLDOWN_SEC : authFailover ? 3600 : undefined,
      // Scope AUTH_REQUIRED cooldown to the failing account/nodeKey so other healthy
      // isolated accounts under the same provider remain routable.
      undefined,
    );
    ctx.log(task.taskId, `cooldown: ${nodeKey} (${effectiveKind}, ${cooldownSec}s, streak=${consecutiveFailures})`);
    ctx.telemetry?.updateActivity(ctx.activityId, { retryIncrement: 1 });
    if (ctx.candidates[ctx.index + 1] && !signal.aborted) return { type: 'continue' };
    throw error;
  } finally {
    qtProfileLease.release();
  }
}
