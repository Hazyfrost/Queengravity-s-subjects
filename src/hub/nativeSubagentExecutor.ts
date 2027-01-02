import type { HubRoutesOptions } from './httpRoutes';
import type { HarnessRuntimeConfig } from './harnessConfig';
import { readHarnessConfig } from './harnessConfig';
import type { NativeEscalationDecision, NativeEscalationInput } from './nativeEscalationPolicy';
import { evaluateNativeEscalation } from './nativeEscalationPolicy';
import {
  NativeQuotaLedger,
  budgetFromHarnessConfig,
  defaultNativeLedgerPath,
  type LedgerBillingDomain,
} from './nativeQuotaLedger';
import { runAgyNative, type AgyNativeRunResult } from './drivers/agyNativeDriver';
import { RECEIPT_VERSION, computeReceiptSha256 } from './bossPolicy';

export interface NativeRunRequest {
  taskId: string;
  prompt: string;
  cwd: string;
  commandId?: string;
  sessionId?: string;
  actorRole?: string;
  taskKind?: NativeEscalationInput['taskKind'];
  complexity?: NativeEscalationInput['complexity'];
  fileCount?: number;
  hasWriteDomain?: boolean;
  hasVerifyCmd?: boolean;
  priorCheapAttempts?: number;
  priorCheapFailures?: NativeEscalationInput['priorCheapFailures'];
  priorCheapFailureCount?: number;
  priorExternalMidAttempts?: number;
  estimatedTokens?: number;
  modelSlug?: string;
  mode?: string;
  timeoutMs?: number;
  postSnapshotHash?: string;
  verifyExitCode?: number;
  manualOverride?: boolean;
  localUserConfirmed?: boolean;
  turboGrant?: NativeEscalationInput['turboGrant'];
}

export interface NativeRunOutcome {
  ok: boolean;
  dispatched: boolean;
  code: string;
  decision: NativeEscalationDecision;
  ledgerRecord?: Record<string, unknown>;
  result?: AgyNativeRunResult;
  receipt_sha256?: string;
  /** Receipt contract version; see bossPolicy.computeReceiptSha256. */
  receipt_version?: string;
  /** False when no receipt secret is configured: receipt_sha256 is then empty. */
  receipt_signed?: boolean;
  receipt_error?: string;
  /** The signed execution facts, so Ask-Neon can recompute the receipt. */
  task_id?: string;
  worker_id?: string;
  post_snapshot_hash?: string;
  verify_exit_code?: number;
  billing_domain: LedgerBillingDomain;
  error?: string;
}

export type AgyRunner = typeof runAgyNative;

export interface NativeExecutorDeps {
  hubDir?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  ledger?: NativeQuotaLedger;
  runAgy?: AgyRunner;
}

function ledgerDirFromOptions(options: Pick<HubRoutesOptions, 'hubDir'>): string {
  return options.hubDir || defaultNativeLedgerPath().replace(/[\\/]native-ledger\.json$/i, '');
}

export function getOrCreateLedger(deps: NativeExecutorDeps): NativeQuotaLedger {
  if (deps.ledger) return deps.ledger;
  const file = defaultNativeLedgerPath(deps.hubDir || ledgerDirFromOptions({}));
  return new NativeQuotaLedger(file, deps.now ?? Date.now);
}

export async function executeNativeSubagent(
  req: NativeRunRequest,
  deps: NativeExecutorDeps = {},
): Promise<NativeRunOutcome> {
  const env = deps.env ?? process.env;
  const cfg: HarnessRuntimeConfig = readHarnessConfig(env);
  const now = deps.now ?? Date.now;
  const ledger = getOrCreateLedger({ ...deps, now });
  const limits = budgetFromHarnessConfig(cfg);
  const snap = ledger.debugSnapshot();
  const nowMs = now();
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const nativeRecs = snap.records.filter((r) => r.billingDomain === 'antigravity_native');
  const usedPerCommand = req.commandId ? nativeRecs.filter((r) => r.leadCommandId === req.commandId).length : 0;
  const usedPerSession = req.sessionId ? nativeRecs.filter((r) => r.sessionId === req.sessionId).length : 0;
  const usedPerDay = snap.records.filter(
    (r) => r.billingDomain === 'antigravity_native' && String(r.createdAt ?? '').slice(0, 10) === today,
  ).length;
  const usage = ledger.getUsageBreakdown(nowMs);
  const turboActive = Boolean(
    req.turboGrant?.active && (!req.turboGrant.expiresAt || req.turboGrant.expiresAt > nowMs),
  );
  const decision = evaluateNativeEscalation({
    routingMode: cfg.nativeRoutingMode,
    nativeEnabled: cfg.nativeSubagentEnabled,
    escalationEnabled: cfg.nativeEscalationEnabled,
    actorRole: req.actorRole ?? 'ag_boss_manager',
    taskId: req.taskId,
    ...(req.commandId ? { commandId: req.commandId } : {}),
    ...(req.sessionId ? { sessionId: req.sessionId } : {}),
    taskKind: req.taskKind ?? 'unknown',
    complexity: req.complexity ?? 'medium',
    fileCount: req.fileCount ?? 0,
    hasWriteDomain: req.hasWriteDomain,
    hasVerifyCmd: req.hasVerifyCmd === true,
    priorCheapAttempts: req.priorCheapAttempts ?? 0,
    priorCheapFailures: req.priorCheapFailures ?? [],
    priorCheapFailureCount: req.priorCheapFailureCount,
    minCheapAttempts: cfg.nativeMinCheapAttempts,
    requirePriorFailure: cfg.nativeRequirePriorFailure,
    priorExternalMidAttempts: req.priorExternalMidAttempts ?? 0,
    tryExternalMidBeforeNative: cfg.nativeTryExternalMidBeforeNative,
    nativeAvailable: true,
    nativeCooldown: ledger.isCoolingDown('pro', nowMs),
    nativeConcurrencyBusy: ledger.activeCount() >= limits.maxConcurrency,
    totalTasksInWindow: usage.totalTasks,
    nativeTasksInWindow: usage.nativeTasks,
    quotaShareCap: limits.quotaShareCap,
    maxPerCommand: limits.maxPerCommand,
    maxPerSession: limits.maxPerSession,
    maxPerDay: limits.maxPerDay,
    usedPerCommand,
    usedPerSession,
    usedPerDay,
    maxTokensPerTask: limits.maxTokensPerTask,
    estimatedTokens: req.estimatedTokens,
    turboGrant: req.turboGrant,
    nowMs,
    localUserConfirmed: req.localUserConfirmed === true,
    manualOverride: req.manualOverride === true,
  });

  if (decision.channel !== 'antigravity_native') {
    return {
      ok: true,
      dispatched: false,
      code: decision.code,
      decision,
      billing_domain: decision.billingDomain,
      error: decision.reason,
    };
  }

  const budget = ledger.canStartNative(
    {
      ...(req.commandId ? { commandId: req.commandId } : {}),
      ...(req.sessionId ? { sessionId: req.sessionId } : {}),
      estimatedTokens: req.estimatedTokens,
      now: nowMs,
    },
    limits,
    { ignoreShareCap: turboActive },
  );
  if (!budget.allowed) {
    return {
      ok: false,
      dispatched: false,
      code: budget.code ?? 'NATIVE_BUDGET_BLOCKED',
      decision,
      billing_domain: 'antigravity_native',
      error: budget.reason,
    };
  }

  const begin = ledger.beginRun(req.taskId, req.modelSlug ?? 'pro');
  if (!begin.ok) {
    return {
      ok: false,
      dispatched: false,
      code: begin.code ?? 'NATIVE_CONCURRENCY_BUSY',
      decision,
      billing_domain: 'antigravity_native',
      error: begin.code ?? 'native concurrency busy',
    };
  }
  let runResult: AgyNativeRunResult;
  try {
    const runner = deps.runAgy ?? runAgyNative;
    runResult = await runner({
      prompt: req.prompt,
      cwd: req.cwd,
      modelSlug: req.modelSlug ?? 'pro',
      mode: req.mode,
      noServer: true,
      timeoutMs: req.timeoutMs ?? 300_000,
      env,
      binPath: cfg.agyBinPath || undefined,
    });
  } catch (err) {
    runResult = {
      ok: false,
      exitCode: null,
      signal: null,
      timedOut: false,
      spawnError: String((err as Error)?.message ?? err),
      modelSlug: req.modelSlug ?? 'pro',
      finalText: '',
      events: [],
      tokenUsage: {},
      durationMs: 0,
      billingDomain: 'antigravity_native',
      quotaExhausted: false,
      rateLimited: false,
      failureKind: 'spawn_error',
      stderr: '',
    };
  } finally {
    ledger.endRun(req.taskId);
  }
  const postSnapshotHash = typeof req.postSnapshotHash === 'string' ? req.postSnapshotHash : '';
  const verifyExitCode =
    typeof req.verifyExitCode === 'number' && Number.isSafeInteger(req.verifyExitCode)
      ? req.verifyExitCode
      : runResult.ok
        ? 0
        : 1;
  const workerId = `native_subagent:${runResult.modelSlug ?? req.modelSlug ?? 'pro'}`;
  // Without the shared secret nothing is signed: an unkeyed hash would prove nothing.
  const receipt = cfg.receiptSecret
    ? computeReceiptSha256({
        taskId: req.taskId,
        workerId,
        billingDomain: 'antigravity_native',
        postSnapshotHash,
        verifyExitCode,
        daemonSecret: cfg.receiptSecret,
      })
    : '';
  const record = ledger.recordExecution({
    taskId: req.taskId,
    ...(req.commandId ? { leadCommandId: req.commandId } : {}),
    ...(req.sessionId ? { sessionId: req.sessionId } : {}),
    actorRole: req.actorRole ?? 'ag_boss_manager',
    billingDomain: 'antigravity_native',
    providerId: 'antigravity_native',
    workerId,
    modelSlug: runResult.modelSlug ?? req.modelSlug ?? 'pro',
    tier: 'pro',
    exitCode: runResult.exitCode,
    ok: runResult.ok,
    tokenUsage: runResult.tokenUsage,
    receiptSha256: receipt,
    ...(runResult.failureKind ? { failureKind: runResult.failureKind } : {}),
    durationMs: runResult.durationMs,
  });
  return {
    ok: runResult.ok,
    dispatched: true,
    code: runResult.ok ? 'NATIVE_PRO_COMPLETED' : `NATIVE_PRO_${(runResult.failureKind ?? 'failed').toUpperCase()}`,
    decision,
    ledgerRecord: record as unknown as Record<string, unknown>,
    result: runResult,
    receipt_sha256: receipt,
    receipt_version: RECEIPT_VERSION,
    receipt_signed: Boolean(receipt),
    ...(receipt ? {} : { receipt_error: 'RECEIPT_KEY_MISSING' }),
    task_id: req.taskId,
    worker_id: workerId,
    post_snapshot_hash: postSnapshotHash,
    verify_exit_code: verifyExitCode,
    billing_domain: 'antigravity_native',
    ...(runResult.ok ? {} : { error: runResult.failureKind ?? 'native execution failed' }),
  };
}
