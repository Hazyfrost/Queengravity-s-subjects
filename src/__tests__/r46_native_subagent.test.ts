import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import {
  buildAgyArgs,
  discoverAgyModels,
  parseAgyStreamJson,
  resolveAgyInvocation,
  runAgyNative,
  runAgyUsage,
} from '../hub/drivers/agyNativeDriver';
import {
  evaluateNativeEscalation,
  type NativeEscalationInput,
} from '../hub/nativeEscalationPolicy';
import {
  NativeQuotaLedger,
  budgetFromHarnessConfig,
  defaultNativeLedgerPath,
} from '../hub/nativeQuotaLedger';
import {
  computeReceiptSha256,
  evaluateBossConstraint,
  verifyWorkerReceipt,
} from '../hub/bossPolicy';
import { readHarnessConfig, normalizeHarnessPathname } from '../hub/harnessConfig';
import { executeNativeSubagent } from '../hub/nativeSubagentExecutor';
import { handleHubRequest } from '../hub/httpRoutes';

const BASE_INPUT: NativeEscalationInput = {
  routingMode: 'external_cheap_first',
  nativeEnabled: true,
  escalationEnabled: true,
  actorRole: 'ag_boss_manager',
  taskId: 'task-1',
  taskKind: 'multi_file',
  complexity: 'high',
  fileCount: 3,
  hasWriteDomain: true,
  hasVerifyCmd: true,
  priorCheapAttempts: 2,
  priorCheapFailures: [{ exitCode: 1 }, { verifyFailed: true }],
  priorExternalMidAttempts: 1,
  nativeAvailable: true,
  nativeCooldown: false,
  nativeConcurrencyBusy: false,
  totalTasksInWindow: 4,
  nativeTasksInWindow: 0,
  quotaShareCap: 0.15,
  maxPerCommand: 1,
  maxPerSession: 2,
  maxPerDay: 5,
  usedPerCommand: 0,
  usedPerSession: 0,
  usedPerDay: 0,
  estimatedTokens: 5000,
  maxTokensPerTask: 120000,
  nowMs: 1_700_000_000_000,
};

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r46-test-'));
  tempDirs.push(dir);
  return dir;
}

function writeFakeAgy(dir: string): string {
  const script = path.join(dir, 'fake-agy.mjs');
  fs.writeFileSync(
    script,
    `import process from 'node:process';
const args = process.argv.slice(2);
if (args[0] === 'models') {
  console.log(JSON.stringify({ models: [{ slug: 'pro', tier: 'pro' }, { slug: 'flash', tier: 'flash' }] }));
  process.exit(0);
}
if (args[0] === 'usage') {
  console.log('remaining 42%');
  process.exit(0);
}
console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'working' }] }, session_id: 'sess-1', model: 'pro' }));
console.log(JSON.stringify({ type: 'result', result: process.env.FAKE_AGY_TEXT || 'done', usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } }));
process.exit(Number(process.env.FAKE_AGY_EXIT || 0));
`,
    'utf8',
  );
  return script;
}

async function callHub(
  hubDir: string,
  method: string,
  pathname: string,
  body?: unknown,
  env: NodeJS.ProcessEnv = {},
): Promise<{ handled: boolean; status: number; json: any; text: string }> {
  const payload = body === undefined ? '' : JSON.stringify(body);
  const req: any = Readable.from(payload ? [Buffer.from(payload)] : []);
  req.method = method;
  req.url = pathname;
  req.headers = { authorization: 'Bearer test-token', 'content-type': 'application/json' };
  let status = 0;
  let text = '';
  const res: any = {
    writableEnded: false,
    destroyed: false,
    writeHead(code: number) {
      status = code;
      return this;
    },
    end(chunk?: unknown) {
      if (chunk !== undefined) text += String(chunk);
      this.writableEnded = true;
    },
    on() {
      return this;
    },
    once() {
      return this;
    },
  };
  const store: any = {
    getState: () => ({ architecture: { mode: 'boss' } }),
    getPublicSnapshot: () => ({}),
  };
  const handled = handleHubRequest(req, res, {
    store,
    tasks: {} as any,
    quota: {} as any,
    token: 'test-token',
    instance: 'test',
    hubDir,
    env,
  } as any);
  const started = Date.now();
  while (!res.writableEnded && Date.now() - started < 4000) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  let json: any;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { handled, status, json, text };
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    try {
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});

describe('R46 native agy driver', () => {
  it('builds task-level args and resolves node scripts on Windows/POSIX', () => {
    expect(buildAgyArgs({ prompt: 'hello', modelSlug: 'pro', mode: 'plan' })).toEqual([
      '-p',
      'hello',
      '--output-format',
      'stream-json',
      '--model',
      'pro',
      '--mode',
      'plan',
    ]);
    const dir = makeTempDir();
    const script = writeFakeAgy(dir);
    const inv = resolveAgyInvocation(script, ['models'], {});
    expect(inv.command).toBe(process.execPath);
    expect(inv.args[0]).toBe(script);
  });

  it('parses stream-json and detects quota failure exit code 3', async () => {
    const dir = makeTempDir();
    const script = writeFakeAgy(dir);
    const parsed = parseAgyStreamJson(
      '{"type":"assistant","message":{"content":[{"type":"text","text":"hi"}]}}\n{"type":"result","result":"final","session_id":"s1","usage":{"input_tokens":3,"output_tokens":4,"total_tokens":7}}\n',
    );
    expect(parsed.finalText).toBe('final');
    expect(parsed.sessionId).toBe('s1');
    expect(parsed.tokenUsage.totalTokens).toBe(7);

    const ok = await runAgyNative({ prompt: 'do it', cwd: dir, binPath: script, env: { FAKE_AGY_TEXT: 'finished', AGY_SKIP_PARITY_CHECK: '1' } });
    expect(ok.ok).toBe(true);
    expect(ok.exitCode).toBe(0);
    expect(ok.finalText).toBe('finished');
    expect(ok.billingDomain).toBe('antigravity_native');

    const quota = await runAgyNative({ prompt: 'do it', cwd: dir, binPath: script, env: { FAKE_AGY_EXIT: '3', AGY_SKIP_PARITY_CHECK: '1' } });
    expect(quota.ok).toBe(false);
    expect(quota.quotaExhausted).toBe(true);
    expect(quota.failureKind).toBe('quota_exhausted');
  });

  it('discovers models and usage through headless CLI', async () => {
    const dir = makeTempDir();
    const script = writeFakeAgy(dir);
    const models = await discoverAgyModels(script, {});
    expect(models.available).toBe(true);
    expect(models.models.map((m) => m.slug)).toEqual(['pro', 'flash']);
    const usage = await runAgyUsage(script, {});
    expect(usage.available).toBe(true);
    expect(usage.exhausted).toBe(false);
    const missing = await discoverAgyModels(path.join(dir, 'does-not-exist.mjs'), {});
    expect(missing.available).toBe(false);
    expect(missing.error).toBe('AGY_NOT_FOUND');
  });
});

describe('R46b cheap-first native escalation', () => {
  it('defaults to external cheap before native when attempts are insufficient', () => {
    const d = evaluateNativeEscalation({ ...BASE_INPUT, priorCheapAttempts: 0, priorCheapFailures: [] });
    expect(d.channel).toBe('external_cheap');
    expect(d.code).toBe('EXTERNAL_CHEAP_FIRST');
    expect(d.allowed).toBe(true);
  });

  it('routes one external mid buffer before native pro', () => {
    const d = evaluateNativeEscalation({ ...BASE_INPUT, priorExternalMidAttempts: 0 });
    expect(d.channel).toBe('external_mid');
    expect(d.billingDomain).toBe('external_mid');
    expect(d.code).toBe('EXTERNAL_MID_BUFFER');
  });

  it('never escalates single-file, format, comments, or no-verify tasks', () => {
    for (const patch of [
      { taskKind: 'single_file' as const },
      { taskKind: 'format' as const },
      { taskKind: 'comments' as const },
      { hasVerifyCmd: false },
      { fileCount: 1 },
    ]) {
      const d = evaluateNativeEscalation({ ...BASE_INPUT, ...patch });
      expect(d.channel).toBe('external_cheap');
      expect(d.code).toMatch(/NOT_ELIGIBLE|NO_VERIFY_CMD/);
    }
  });

  it('requires real non-zero cheap failure evidence', () => {
    const d = evaluateNativeEscalation({
      ...BASE_INPUT,
      priorCheapFailures: [{ reason: 'env/dep' }, { reason: 'api/network' }],
    });
    expect(d.channel).toBe('external_cheap');
    expect(d.code).toBe('PRIOR_FAILURE_EVIDENCE_REQUIRED');
  });

  it('allows native pro only after real failures, mid buffer, and budget checks', () => {
    const d = evaluateNativeEscalation(BASE_INPUT);
    expect(d.allowed).toBe(true);
    expect(d.channel).toBe('antigravity_native');
    expect(d.billingDomain).toBe('antigravity_native');
    expect(d.code).toBe('NATIVE_PRO_ELIGIBLE');
    const cap = evaluateNativeEscalation({ ...BASE_INPUT, totalTasksInWindow: 10, nativeTasksInWindow: 4 });
    expect(cap.channel).toBe('external_mid');
    expect(cap.code).toBe('NATIVE_QUOTA_SHARE_CAP');
    const cooldown = evaluateNativeEscalation({ ...BASE_INPUT, nativeCooldown: true });
    expect(cooldown.channel).toBe('external_cheap');
    expect(cooldown.code).toBe('NATIVE_COOLDOWN_ACTIVE');
    const perDay = evaluateNativeEscalation({ ...BASE_INPUT, usedPerDay: 5 });
    expect(perDay.code).toBe('NATIVE_MAX_PER_DAY');
  });

  it('manual override requires local user confirmation', () => {
    const remote = evaluateNativeEscalation({ ...BASE_INPUT, manualOverride: true, localUserConfirmed: true, actorRole: 'ag_boss_manager' });
    expect(remote.channel).toBe('external_cheap');
    expect(remote.code).toBe('POLICY_OVERRIDE_LOCAL_CONFIRM_REQUIRED');
    const local = evaluateNativeEscalation({ ...BASE_INPUT, manualOverride: true, localUserConfirmed: true, actorRole: 'local_user', priorCheapAttempts: 0 });
    expect(local.channel).toBe('antigravity_native');
  });
});

describe('R46 native quota ledger', () => {
  it('enforces per-command/session/day budgets, cooldown and concurrency', () => {
    const dir = makeTempDir();
    let now = 1_700_000_000_000;
    const ledger = new NativeQuotaLedger(defaultNativeLedgerPath(dir), () => now);
    const cfg = readHarnessConfig({ SUBJECT_HARNESS_NATIVE_SUBAGENT_ENABLED: 'true', SUBJECT_HARNESS_NATIVE_ESCALATION_ENABLED: 'true' });
    const limits = budgetFromHarnessConfig(cfg);
    expect(ledger.canStartNative({ commandId: 'c1', sessionId: 's1' }, limits).allowed).toBe(true);
    ledger.recordExecution({
      taskId: 't1', leadCommandId: 'c1', sessionId: 's1', actorRole: 'ag_boss_manager',
      billingDomain: 'antigravity_native', providerId: 'antigravity_native', tier: 'pro', exitCode: 0, ok: true, durationMs: 10,
    });
    expect(ledger.canStartNative({ commandId: 'c1', sessionId: 's1' }, limits).code).toBe('NATIVE_MAX_PER_COMMAND');
    expect(ledger.canStartNative({ commandId: 'c2', sessionId: 's1' }, limits).allowed).toBe(true);
    const cd = ledger.markFailure('pro', 'quota');
    expect(cd.strikes).toBe(1);
    expect(ledger.isCoolingDown('pro', now)).toBe(true);
    now += 31 * 60_000;
    expect(ledger.isCoolingDown('pro', now)).toBe(false);
    const cd2 = ledger.markFailure('pro', 'quota');
    expect(cd2.strikes).toBe(2);
    expect(cd2.until - now).toBeGreaterThanOrEqual(60 * 60_000);
    ledger.setEmergencyStop(true, 'test');
    expect(ledger.canStartNative({}, limits).code).toBe('HARNESS_EMERGENCY_STOPPED');
  });
});

describe('R46 BOSS constraint and receipts', () => {
  it('blocks main-agent implementation while allowing read and dispatch', () => {
    const implement = evaluateBossConstraint({
      architectureMode: 'boss', collabMode: 'gemini_lead', actorRole: 'ag_boss_manager', toolName: 'apply_edits',
    });
    expect(implement.allowed).toBe(false);
    expect(implement.code).toBe('BOSS_MAIN_AGENT_IMPLEMENTATION_FORBIDDEN');
    const read = evaluateBossConstraint({
      architectureMode: 'boss', collabMode: 'gemini_lead', actorRole: 'ag_boss_manager', toolName: 'read_file',
    });
    expect(read.allowed).toBe(true);
    const dispatch = evaluateBossConstraint({
      architectureMode: 'boss', collabMode: 'gemini_lead', actorRole: 'ag_boss_manager', toolName: 'delegate_heavy_subagent',
    });
    expect(dispatch.allowed).toBe(true);
    expect(dispatch.actionClass).toBe('dispatch');
    const gemini = evaluateBossConstraint({
      architectureMode: 'boss', collabMode: 'gemini_lead', actorRole: 'gemini_lead', toolName: 'apply_edits',
    });
    expect(gemini.allowed).toBe(true);
    const exception = evaluateBossConstraint({
      architectureMode: 'boss', collabMode: 'gemini_lead', actorRole: 'ag_boss_manager', toolName: 'apply_edits', allowGeminiException: true,
    });
    expect(exception.allowed).toBe(true);
  });

  it('verifies worker receipt sha256 and rejects tampering', () => {
    const parts = {
      taskId: 't1', workerId: 'w1', billingDomain: 'antigravity_native',
      postSnapshotHash: 'abc123', verifyExitCode: 0, daemonSecret: 'secret-x',
    };
    const receipt = computeReceiptSha256(parts);
    expect(verifyWorkerReceipt(parts, receipt).ok).toBe(true);
    expect(verifyWorkerReceipt(parts, '0'.repeat(64)).code).toBe('RECEIPT_MISMATCH');
    expect(verifyWorkerReceipt(parts, undefined).code).toBe('RECEIPT_MISSING');
  });
});

describe('R46 harness routes and executor', () => {
  it('normalizes /api/harness and /_harness aliases to canonical hub routes', () => {
    expect(normalizeHarnessPathname('/api/harness/status')).toBe('/_hub/harness/status');
    expect(normalizeHarnessPathname('/_harness/emergency-stop')).toBe('/_hub/harness/emergency-stop');
    expect(normalizeHarnessPathname('/api/harness/delegate')).toBe('/_hub/delegate');
    expect(normalizeHarnessPathname('/api/hub/state')).toBe('/_hub/state');
    expect(normalizeHarnessPathname('/_hub/health')).toBe('/_hub/health');
    expect(normalizeHarnessPathname('/other')).toBeNull();
  });

  it('serves harness status and emergency-stop over legacy and new paths', async () => {
    const dir = makeTempDir();
    const status = await callHub(dir, 'GET', '/api/harness/status');
    expect(status.status).toBe(200);
    expect(status.json.name).toBe('subject-harness');
    expect(status.json.halted).toBe(false);
    expect(status.json.config.nativeRoutingMode).toBe('external_cheap_first');
    const stop = await callHub(dir, 'POST', '/_harness/emergency-stop?reason=manual');
    expect(stop.status).toBe(200);
    expect(stop.json.halted).toBe(true);
    const status2 = await callHub(dir, 'GET', '/_hub/harness/status');
    expect(status2.json.halted).toBe(true);
    const resume = await callHub(dir, 'DELETE', '/_hub/harness/emergency-stop');
    expect(resume.json.halted).toBe(false);
  });

  it('executes native run through HTTP only after escalation gates and records receipt', async () => {
    const dir = makeTempDir();
    const script = writeFakeAgy(dir);
    const env: NodeJS.ProcessEnv = {
      SUBJECT_HARNESS_NATIVE_SUBAGENT_ENABLED: 'true',
      SUBJECT_HARNESS_NATIVE_ESCALATION_ENABLED: 'true',
      SUBJECT_HARNESS_AGY_BIN_PATH: script,
      SUBJECT_HARNESS_RECEIPT_SECRET: 's3cr3t',
      AGY_SKIP_PARITY_CHECK: '1',
    };
    const denied = await callHub(dir, 'POST', '/owl', {}, env);
    expect(denied.handled).toBe(false);
    const blocked = await callHub(
      dir,
      'POST',
      '/_hub/harness/native-run',
      { taskId: 't0', prompt: 'p', cwd: dir, taskKind: 'single_file', complexity: 'low', fileCount: 1, hasVerifyCmd: false },
      env,
    );
    expect(blocked.status).toBe(409);
    expect(blocked.json.dispatched).toBe(false);
    const allowed = await callHub(
      dir,
      'POST',
      '/api/harness/native-run',
      {
        taskId: 't1', prompt: 'fix multi-file bug', cwd: dir, commandId: 'cmd-1', sessionId: 'sess-1',
        taskKind: 'multi_file', complexity: 'high', fileCount: 3, hasVerifyCmd: true,
        priorCheapAttempts: 2, priorCheapFailures: [{ exitCode: 1 }, { verifyFailed: true }],
        priorExternalMidAttempts: 1,
      },
      env,
    );
    expect(allowed.status).toBe(200);
    expect(allowed.json.dispatched).toBe(true);
    expect(allowed.json.billing_domain).toBe('antigravity_native');
    expect(allowed.json.receipt_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(allowed.json.result.finalText).toBe('done');
    const replay = await callHub(
      dir,
      'POST',
      '/_hub/harness/native-run',
      {
        taskId: 't2', prompt: 'again', cwd: dir, commandId: 'cmd-1', sessionId: 'sess-1',
        taskKind: 'multi_file', complexity: 'high', fileCount: 3, hasVerifyCmd: true,
        priorCheapAttempts: 2, priorCheapFailures: [{ exitCode: 1 }, { verifyFailed: true }],
        priorExternalMidAttempts: 1,
      },
      env,
    );
    expect(replay.status).toBe(409);
    expect(replay.json.code).toBe('NATIVE_MAX_PER_COMMAND');
  });

  it('native executor supports injected agy runner and records cooldown on quota exit', async () => {
    const dir = makeTempDir();
    const ledger = new NativeQuotaLedger(path.join(dir, 'ledger.json'));
    const runAgy = vi.fn(async () => ({
      ok: false, exitCode: 3, signal: null, timedOut: false, modelSlug: 'pro', finalText: '',
      events: [], tokenUsage: {}, durationMs: 12, billingDomain: 'antigravity_native' as const,
      quotaExhausted: true, rateLimited: false, failureKind: 'quota_exhausted', stderr: 'quota',
    }));
    const out = await executeNativeSubagent(
      {
        taskId: 't9', prompt: 'p', cwd: dir, taskKind: 'multi_file', complexity: 'high', fileCount: 2,
        hasVerifyCmd: true, priorCheapAttempts: 2, priorCheapFailures: [{ exitCode: 1 }, { exitCode: 2 }],
        priorExternalMidAttempts: 1,
      },
      {
        hubDir: dir,
        ledger,
        runAgy: runAgy as any,
        env: { SUBJECT_HARNESS_NATIVE_SUBAGENT_ENABLED: 'true', SUBJECT_HARNESS_NATIVE_ESCALATION_ENABLED: 'true' },
      },
    );
    expect(out.dispatched).toBe(true);
    expect(out.ok).toBe(false);
    expect(out.code).toBe('NATIVE_PRO_QUOTA_EXHAUSTED');
    expect(ledger.isCoolingDown('pro')).toBe(true);
  });
});
