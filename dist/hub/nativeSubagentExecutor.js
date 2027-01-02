"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getOrCreateLedger = getOrCreateLedger;
exports.executeNativeSubagent = executeNativeSubagent;
const harnessConfig_1 = require("./harnessConfig");
const nativeEscalationPolicy_1 = require("./nativeEscalationPolicy");
const nativeQuotaLedger_1 = require("./nativeQuotaLedger");
const agyNativeDriver_1 = require("./drivers/agyNativeDriver");
const bossPolicy_1 = require("./bossPolicy");
function ledgerDirFromOptions(options) {
    return options.hubDir || (0, nativeQuotaLedger_1.defaultNativeLedgerPath)().replace(/[\\/]native-ledger\.json$/i, '');
}
function getOrCreateLedger(deps) {
    if (deps.ledger)
        return deps.ledger;
    const file = (0, nativeQuotaLedger_1.defaultNativeLedgerPath)(deps.hubDir || ledgerDirFromOptions({}));
    return new nativeQuotaLedger_1.NativeQuotaLedger(file, deps.now ?? Date.now);
}
async function executeNativeSubagent(req, deps = {}) {
    const env = deps.env ?? process.env;
    const cfg = (0, harnessConfig_1.readHarnessConfig)(env);
    const now = deps.now ?? Date.now;
    const ledger = getOrCreateLedger({ ...deps, now });
    const limits = (0, nativeQuotaLedger_1.budgetFromHarnessConfig)(cfg);
    const snap = ledger.debugSnapshot();
    const nowMs = now();
    const today = new Date(nowMs).toISOString().slice(0, 10);
    const nativeRecs = snap.records.filter((r) => r.billingDomain === 'antigravity_native');
    const usedPerCommand = req.commandId ? nativeRecs.filter((r) => r.leadCommandId === req.commandId).length : 0;
    const usedPerSession = req.sessionId ? nativeRecs.filter((r) => r.sessionId === req.sessionId).length : 0;
    const usedPerDay = snap.records.filter((r) => r.billingDomain === 'antigravity_native' && String(r.createdAt ?? '').slice(0, 10) === today).length;
    const usage = ledger.getUsageBreakdown(nowMs);
    const turboActive = Boolean(req.turboGrant?.active && (!req.turboGrant.expiresAt || req.turboGrant.expiresAt > nowMs));
    const decision = (0, nativeEscalationPolicy_1.evaluateNativeEscalation)({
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
    const budget = ledger.canStartNative({
        ...(req.commandId ? { commandId: req.commandId } : {}),
        ...(req.sessionId ? { sessionId: req.sessionId } : {}),
        estimatedTokens: req.estimatedTokens,
        now: nowMs,
    }, limits, { ignoreShareCap: turboActive });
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
    let runResult;
    try {
        const runner = deps.runAgy ?? agyNativeDriver_1.runAgyNative;
        runResult = await runner({
            prompt: req.prompt,
            cwd: req.cwd,
            modelSlug: req.modelSlug ?? 'pro',
            mode: req.mode,
            noServer: true,
            timeoutMs: req.timeoutMs ?? 300000,
            env,
            binPath: cfg.agyBinPath || undefined,
        });
    }
    catch (err) {
        runResult = {
            ok: false,
            exitCode: null,
            signal: null,
            timedOut: false,
            spawnError: String(err?.message ?? err),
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
    }
    finally {
        ledger.endRun(req.taskId);
    }
    const postSnapshotHash = typeof req.postSnapshotHash === 'string' ? req.postSnapshotHash : '';
    const verifyExitCode = typeof req.verifyExitCode === 'number' && Number.isSafeInteger(req.verifyExitCode)
        ? req.verifyExitCode
        : runResult.ok
            ? 0
            : 1;
    const workerId = `native_subagent:${runResult.modelSlug ?? req.modelSlug ?? 'pro'}`;
    // Without the shared secret nothing is signed: an unkeyed hash would prove nothing.
    const receipt = cfg.receiptSecret
        ? (0, bossPolicy_1.computeReceiptSha256)({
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
        ledgerRecord: record,
        result: runResult,
        receipt_sha256: receipt,
        receipt_version: bossPolicy_1.RECEIPT_VERSION,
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
//# sourceMappingURL=nativeSubagentExecutor.js.map