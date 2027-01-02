import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AgyAccountParityGuard,
  emailMatchesMasked,
  maskEmail,
  parseAgyLoginStatusOutput,
  readAppActiveAccount,
  sanitizeAgyCliEnv,
} from '../hub/agyAccountParityGuard';
import { AgyOfficialCatalog, normalizeDiscoveredModels, resolveHighEndOfficialModel } from '../hub/agyOfficialCatalog';
import { AgyOfficialCoordinator } from '../hub/agyOfficialCoordinator';
import { AgyCliLifecycleManager } from '../hub/agyCliLifecycle';
import { buildAgyArgs, discoverAgyModels, parseAgyStreamJson, runAgyNative } from '../hub/drivers/agyNativeDriver';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agy-parity-test-'));
}

function writeJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

describe('AgyAccountParityGuard (P0: App & CLI must never run under different accounts)', () => {
  let tmpDir: string;
  let appStoragePath: string;
  let lastSwitchPath: string;

  beforeEach(() => {
    tmpDir = makeTempDir();
    appStoragePath = path.join(tmpDir, 'app_storage.json');
    lastSwitchPath = path.join(tmpDir, 'last-switch-result.json');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('masks emails and matches switcher masked emails accurately', () => {
    expect(maskEmail('hazyfrimas@gmail.com')).toBe('ha***@gmail.com');
    expect(emailMatchesMasked('hazyfrimas@gmail.com', 'ha***@gmail.com')).toBe(true);
    expect(emailMatchesMasked('otheruser@gmail.com', 'ha***@gmail.com')).toBe(false);
    expect(emailMatchesMasked('hazyfrimas@outlook.com', 'ha***@gmail.com')).toBe(false);
  });

  it('strips ADC, API key, and local proxy overrides from CLI env', () => {
    const clean = sanitizeAgyCliEnv({
      PATH: '/usr/bin',
      AGY_ADC_AUTH: 'true',
      GEMINI_API_KEY: 'secret-key',
      GOOGLE_API_KEY: 'secret-key-2',
      GOOGLE_APPLICATION_CREDENTIALS: '/tmp/creds.json',
      ANTIGRAVITY_API_SERVER_URL: 'http://localhost:50999',
      AGY_API_SERVER_URL: 'http://localhost:50999',
      CLOUD_CODE_ENDPOINT: 'http://localhost:50999',
      INFERENCE_API_SERVER_URL: 'http://localhost:50999',
      AGY_PROXY_URL: 'http://localhost:50999',
    });
    expect(clean.PATH).toBe('/usr/bin');
    expect(clean.AGY_ADC_AUTH).toBeUndefined();
    expect(clean.GEMINI_API_KEY).toBeUndefined();
    expect(clean.GOOGLE_API_KEY).toBeUndefined();
    expect(clean.GOOGLE_APPLICATION_CREDENTIALS).toBeUndefined();
    expect(clean.ANTIGRAVITY_API_SERVER_URL).toBeUndefined();
    expect(clean.AGY_API_SERVER_URL).toBeUndefined();
    expect(clean.CLOUD_CODE_ENDPOINT).toBeUndefined();
    expect(clean.INFERENCE_API_SERVER_URL).toBeUndefined();
    expect(clean.AGY_PROXY_URL).toBeUndefined();
  });

  it('parses real `agy login --status` stdout cleanly', () => {
    const ok = parseAgyLoginStatusOutput('Signed in as hazyfrimas@gmail.com (Google OAuth).\n', '', 0);
    expect(ok.signedIn).toBe(true);
    expect(ok.email).toBe('hazyfrimas@gmail.com');

    const fail = parseAgyLoginStatusOutput('Not signed in.\n', '', 1);
    expect(fail.signedIn).toBe(false);
    expect(fail.email).toBeUndefined();
  });

  it('allows CLI when App email === CLI email and switcher targetMasked agrees', async () => {
    writeJson(appStoragePath, { 'agy.onboarding.lastLoginUsername': 'hazyfrimas@gmail.com' });
    writeJson(lastSwitchPath, { targetMasked: 'ha***@gmail.com' });

    const guard = new AgyAccountParityGuard();
    const res = await guard.verifyBeforeCliCall({
      appStoragePath,
      lastSwitchResultPath: lastSwitchPath,
      checkCliStatus: async () => ({
        signedIn: true,
        email: 'hazyfrimas@gmail.com',
        exitCode: 0,
        raw: 'Signed in as hazyfrimas@gmail.com (Google OAuth).',
      }),
    });

    expect(res.ok).toBe(true);
    expect(res.code).toBe('PARITY_OK');
    expect(res.appMasked).toBe('ha***@gmail.com');
    expect(res.cliMasked).toBe('ha***@gmail.com');
    expect(guard.getSnapshot().locked).toBe(false);
  });

  it('fails closed (AGY_ACCOUNT_MISMATCH) and kills active processes when App !== CLI', async () => {
    writeJson(appStoragePath, { 'agy.onboarding.lastLoginUsername': 'account-a@gmail.com' });
    const guard = new AgyAccountParityGuard();
    const killSpy = vi.fn(() => 2);
    const switchEvents: string[] = [];
    guard.registerKillActiveProcesses(killSpy);
    guard.onAccountSwitch((ev) => switchEvents.push(ev.reason));

    const res = await guard.verifyBeforeCliCall({
      appStoragePath,
      lastSwitchResultPath: lastSwitchPath,
      checkCliStatus: async () => ({
        signedIn: true,
        email: 'account-b@gmail.com',
        exitCode: 0,
        raw: 'Signed in as account-b@gmail.com (Google OAuth).',
      }),
    });

    expect(res.ok).toBe(false);
    expect(res.code).toBe('AGY_ACCOUNT_MISMATCH');
    expect(killSpy).toHaveBeenCalledTimes(1);
    expect(switchEvents).toContain('ACCOUNT_MISMATCH');
    expect(guard.getSnapshot().locked).toBe(true);
    expect(guard.getSnapshot().lockedReason).toBe('AGY_ACCOUNT_MISMATCH');
  });

  it('fails closed (AGY_APP_ACCOUNT_UNVERIFIED) when app_storage.json is missing', async () => {
    const guard = new AgyAccountParityGuard();
    const res = await guard.verifyBeforeCliCall({
      appStoragePath,
      lastSwitchResultPath: lastSwitchPath,
      checkCliStatus: async () => ({
        signedIn: true,
        email: 'hazyfrimas@gmail.com',
        exitCode: 0,
        raw: '',
      }),
    });
    expect(res.ok).toBe(false);
    expect(res.code).toBe('AGY_APP_ACCOUNT_UNVERIFIED');
  });

  it('fails closed (AGY_CLI_ACCOUNT_UNVERIFIED) when CLI is signed out', async () => {
    writeJson(appStoragePath, { 'agy.onboarding.lastLoginUsername': 'hazyfrimas@gmail.com' });
    const guard = new AgyAccountParityGuard();
    const res = await guard.verifyBeforeCliCall({
      appStoragePath,
      lastSwitchResultPath: lastSwitchPath,
      checkCliStatus: async () => ({
        signedIn: false,
        exitCode: 1,
        raw: 'Not signed in.',
      }),
    });
    expect(res.ok).toBe(false);
    expect(res.code).toBe('AGY_CLI_ACCOUNT_UNVERIFIED');
  });

  it('detects drift (AGY_APP_ACCOUNT_DRIFT) when switcher targetMasked disagrees with app_storage.json', async () => {
    writeJson(appStoragePath, { 'agy.onboarding.lastLoginUsername': 'oldaccount@gmail.com' });
    writeJson(lastSwitchPath, { targetMasked: 'ne***@gmail.com' });

    const info = readAppActiveAccount({ appStoragePath, lastSwitchResultPath: lastSwitchPath });
    expect(info.drift).toBe(true);

    const guard = new AgyAccountParityGuard();
    const killSpy = vi.fn(() => 1);
    guard.registerKillActiveProcesses(killSpy);

    const res = await guard.verifyBeforeCliCall({
      appStoragePath,
      lastSwitchResultPath: lastSwitchPath,
      checkCliStatus: async () => ({
        signedIn: true,
        email: 'oldaccount@gmail.com',
        exitCode: 0,
        raw: '',
      }),
    });
    expect(res.ok).toBe(false);
    expect(res.code).toBe('AGY_APP_ACCOUNT_DRIFT');
    expect(killSpy).toHaveBeenCalledTimes(1);
  });

  it('kills active CLI processes and revokes active coordinator ticket when App switches mid-session', async () => {
    writeJson(appStoragePath, { 'agy.onboarding.lastLoginUsername': 'first@gmail.com' });
    const guard = new AgyAccountParityGuard();
    const killSpy = vi.fn(() => 1);
    guard.registerKillActiveProcesses(killSpy);

    const catalog = new AgyOfficialCatalog({
      discoverFn: async () => ({
        available: true,
        models: [{ slug: 'gemini-4-carbon-high', displayName: 'Gemini Carbon (High)', tier: 'pro' }],
      }),
    });
    const coordinator = new AgyOfficialCoordinator({ catalog, parityGuard: guard });
    coordinator.setEnabled(true);

    // First verify on Account A
    const firstCheck = await guard.verifyBeforeCliCall({
      appStoragePath,
      lastSwitchResultPath: lastSwitchPath,
      checkCliStatus: async () => ({ signedIn: true, email: 'first@gmail.com', exitCode: 0, raw: '' }),
    });
    expect(firstCheck.ok).toBe(true);

    // Issue advisory ticket on Account A
    const req = await coordinator.requestAdvisoryTicket({
      sessionId: 'sess-1',
      trigger: 'user_verbal_auth',
      userAuthorizationQuote: '交给 Carbon 诊断',
      brief: {
        goal: 'Diagnose routing issue in Agy Official advisory path',
        acceptanceCriteria: ['CLI routes directly to gemini-4-carbon-high with parity guard'],
        attempts: [
          {
            worker: 'workbuddy-cn',
            hypothesis: 'Desktop pro slot maps to helium',
            actionSummary: 'Inspected main.log and transcript.jsonl',
            verifyErrorSummary: 'pro slot routed to gemini-helium-tiered-xhigh',
          },
        ],
        exactError: 'Model: "pro" routed to gemini-helium-tiered-xhigh instead of gemini-4-carbon-high',
        minimalSnippets: [
          {
            path: 'src/hub/agyOfficialCoordinator.ts',
            lineRange: '1-20',
            code: 'export class AgyOfficialCoordinator {}',
          },
        ],
        question: 'How to wire Carbon CLI safely with fail-closed account parity?',
      },
    });
    expect(req.ok).toBe(true);
    expect(req.ticket?.resolvedModel).toBe('gemini-4-carbon-high');
    expect(coordinator.getStatusSnapshot().activeTicketId).toBe(req.ticket?.ticketId);

    // Now App switches to Account B
    writeJson(appStoragePath, { 'agy.onboarding.lastLoginUsername': 'second@gmail.com' });
    const sw = guard.checkForAppSwitchNow({ appStoragePath, lastSwitchResultPath: lastSwitchPath });
    expect(sw.switched).toBe(true);
    expect(killSpy).toHaveBeenCalledTimes(1);
    expect(coordinator.getStatusSnapshot().activeTicketId).toBeNull();
  });

  it('passes --no-server and --mode plan in buildAgyArgs and parses tab-separated `agy models` output', async () => {
    const args = buildAgyArgs({
      prompt: 'diagnose',
      modelSlug: 'gemini-4-carbon-high',
      mode: 'plan',
      noServer: true,
    });
    expect(args).toEqual([
      '-p',
      'diagnose',
      '--output-format',
      'stream-json',
      '--model',
      'gemini-4-carbon-high',
      '--mode',
      'plan',
      '--no-server',
    ]);

    const fakeAgy = path.join(tmpDir, 'fake-agy.mjs');
    fs.writeFileSync(
      fakeAgy,
      `
const cmd = process.argv[2];
if (cmd === 'models') {
  console.log('Fetching available models...');
  console.log('gemini-4-carbon-high\\tGemini Carbon (High)');
  console.log('gemini-4-neon-high\\tGemini Neon (High)');
  process.exit(0);
}
if (cmd === 'login' && process.argv[3] === '--status') {
  console.log('Signed in as wrong@gmail.com (Google OAuth).');
  process.exit(0);
}
console.log(JSON.stringify({ type: 'result', text: 'SHOULD_NOT_RUN' }));
`,
      'utf8',
    );

    const discovered = await discoverAgyModels(fakeAgy);
    expect(discovered.available).toBe(true);
    expect(discovered.models).toEqual([
      { slug: 'gemini-4-carbon-high', displayName: 'Gemini Carbon (High)' },
      { slug: 'gemini-4-neon-high', displayName: 'Gemini Neon (High)' },
    ]);

    // Verify runAgyNative fails closed when fake-agy reports wrong@gmail.com vs app_storage right@gmail.com
    writeJson(appStoragePath, { 'agy.onboarding.lastLoginUsername': 'right@gmail.com' });
    const blocked = await runAgyNative({
      prompt: 'diagnose',
      cwd: tmpDir,
      modelSlug: 'gemini-4-carbon-high',
      mode: 'plan',
      noServer: true,
      startupTimeoutMs: 0,
      binPath: fakeAgy,
      parityOptions: { appStoragePath, lastSwitchResultPath: lastSwitchPath },
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.failureKind).toBe('AGY_ACCOUNT_MISMATCH');
    expect(blocked.finalText).toBe('');
  });

  it('parses real agy v1.6.7 stream-json events (init.model, step_update.text_delta, result.response & usage)', () => {
    const ndjson = [
      JSON.stringify({
        event: 'init',
        conversation_id: '7cfd84fa-f003-4595-acbe-5b436cabe4e2',
        init: { model: 'gemini-4-carbon-high' },
      }),
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: '7cfd84fa-f003-4595-acbe-5b436cabe4e2',
          step_type: 'agent_response',
          text_delta: 'CARBON_CLI_OK',
        },
      }),
      JSON.stringify({
        event: 'result',
        result: {
          conversation_id: '7cfd84fa-f003-4595-acbe-5b436cabe4e2',
          status: 'SUCCESS',
          response: 'CARBON_CLI_OK\n',
          usage: { input_tokens: 28649, output_tokens: 2902, total_tokens: 31551 },
        },
      }),
    ].join('\n');

    const parsed = parseAgyStreamJson(ndjson);
    expect(parsed.modelSlug).toBe('gemini-4-carbon-high');
    expect(parsed.sessionId).toBe('7cfd84fa-f003-4595-acbe-5b436cabe4e2');
    expect(parsed.finalText).toBe('CARBON_CLI_OK');
    expect(parsed.tokenUsage).toEqual({
      inputTokens: 28649,
      outputTokens: 2902,
      totalTokens: 31551,
    });
  });

  it('ranks native gemini-4-carbon-high above 3P claude-opus-5-5-high, helium-xhigh, and orchestrator in auto_highest', () => {
    const models = normalizeDiscoveredModels(
      [
        { slug: 'claude-opus-5-5-high', displayName: 'Claude Opus 5.5 (High)' },
        { slug: 'gemini-helium-xhigh', displayName: 'Gemini Helium (XHigh)' },
        { slug: 'gemini-4-hydrogen-xhigh', displayName: 'Gemini Hydrogen (XHigh)' },
        { slug: 'gemini-pro-orchestrator', displayName: 'Orchestrator (Carbon)' },
        { slug: 'gemini-4-neon-xhigh', displayName: 'Gemini Neon (XHigh)' },
        { slug: 'gemini-4-carbon-high', displayName: 'Gemini Carbon (High)' },
      ],
      'agy_cli',
    );
    const snapshot = {
      models,
      source: 'agy_cli' as const,
      refreshedAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    };
    const auto = resolveHighEndOfficialModel(snapshot, { mode: 'auto_highest' });
    expect(auto.ok).toBe(true);
    expect(auto.modelSlug).toBe('gemini-4-carbon-high');
    expect(models[0].slug).toBe('gemini-4-carbon-high');
    expect(models[models.length - 1].slug).toBe('claude-opus-5-5-high');
  });

  it('waits patiently through cold-start timeout & keyring sync instead of failing immediately, then returns to stopped when idle', async () => {
    writeJson(appStoragePath, { 'agy.onboarding.lastLoginUsername': 'alice@gmail.com' });
    const guard = new AgyAccountParityGuard();
    const lifecycle = new AgyCliLifecycleManager();
    expect(lifecycle.getSnapshot().state).toBe('stopped');

    let fakeNow = 10_000;
    let probeCount = 0;
    const wake = await lifecycle.ensureReadyForRequest({
      parityGuard: guard,
      parityOptions: { appStoragePath, lastSwitchResultPath: lastSwitchPath },
      startupTimeoutMs: 45_000,
      initialBackoffMs: 500,
      maxBackoffMs: 2_000,
      now: () => fakeNow,
      sleep: async (ms) => {
        fakeNow += ms;
      },
      checkCliStatus: async () => {
        probeCount += 1;
        if (probeCount === 1) {
          fakeNow += 1_500;
          return { signedIn: false, exitCode: null, raw: '', error: 'AGY_LOGIN_STATUS_TIMEOUT' };
        }
        if (probeCount === 2) {
          fakeNow += 800;
          return { signedIn: false, exitCode: 1, raw: 'Not signed in', error: 'Keyring warming up' };
        }
        fakeNow += 300;
        return { signedIn: true, email: 'alice@gmail.com', exitCode: 0, raw: 'Signed in as alice@gmail.com (Google OAuth).' };
      },
    });

    expect(wake.ok).toBe(true);
    expect(wake.attempts).toBe(3);
    expect(wake.startupTimedOut).toBe(false);
    expect(wake.parity.code).toBe('PARITY_OK');
    expect(lifecycle.getSnapshot().state).toBe('ready');

    lifecycle.beginExecution();
    expect(lifecycle.getSnapshot().state).toBe('running');
    expect(lifecycle.getSnapshot().activeRequests).toBe(1);

    await lifecycle.endExecution({ now: () => fakeNow });
    expect(lifecycle.getSnapshot().state).toBe('stopped');
    expect(lifecycle.getSnapshot().activeRequests).toBe(0);
  });

  it('stops stale background agy server on startup account mismatch and succeeds once CLI picks up Antigravity account', async () => {
    writeJson(appStoragePath, { 'agy.onboarding.lastLoginUsername': 'new-account@gmail.com' });
    const guard = new AgyAccountParityGuard();
    const lifecycle = new AgyCliLifecycleManager();

    let fakeNow = 20_000;
    let staleServerStopped = false;
    const stopStaleServer = vi.fn(async () => {
      staleServerStopped = true;
      fakeNow += 400;
      return true;
    });

    const wake = await lifecycle.ensureReadyForRequest({
      parityGuard: guard,
      parityOptions: { appStoragePath, lastSwitchResultPath: lastSwitchPath },
      startupTimeoutMs: 30_000,
      initialBackoffMs: 500,
      now: () => fakeNow,
      sleep: async (ms) => {
        fakeNow += ms;
      },
      stopStaleServer,
      checkCliStatus: async () => {
        fakeNow += 200;
        if (!staleServerStopped) {
          return { signedIn: true, email: 'old-account@gmail.com', exitCode: 0, raw: 'Signed in as old-account@gmail.com' };
        }
        return { signedIn: true, email: 'new-account@gmail.com', exitCode: 0, raw: 'Signed in as new-account@gmail.com' };
      },
    });

    expect(stopStaleServer).toHaveBeenCalledTimes(1);
    expect(wake.ok).toBe(true);
    expect(wake.stoppedStaleServer).toBe(true);
    expect(wake.attempts).toBe(2);
    expect(lifecycle.getSnapshot().stoppedStaleServerCount).toBe(1);
  });

  it('fails closed after startup grace window expires if account mismatch persists, and fast-fails on ENOENT', async () => {
    writeJson(appStoragePath, { 'agy.onboarding.lastLoginUsername': 'alice@gmail.com' });
    const guard = new AgyAccountParityGuard();
    const lifecycle = new AgyCliLifecycleManager();

    let fakeNow = 50_000;
    const timedOutWake = await lifecycle.ensureReadyForRequest({
      parityGuard: guard,
      parityOptions: { appStoragePath, lastSwitchResultPath: lastSwitchPath },
      startupTimeoutMs: 3_000,
      initialBackoffMs: 1_000,
      maxBackoffMs: 1_500,
      now: () => fakeNow,
      sleep: async (ms) => {
        fakeNow += ms;
      },
      checkCliStatus: async () => {
        fakeNow += 500;
        return { signedIn: true, email: 'bob@gmail.com', exitCode: 0, raw: 'Signed in as bob@gmail.com' };
      },
    });

    expect(timedOutWake.ok).toBe(false);
    expect(timedOutWake.startupTimedOut).toBe(true);
    expect(timedOutWake.parity.code).toBe('AGY_ACCOUNT_MISMATCH');
    expect(timedOutWake.attempts).toBeGreaterThanOrEqual(2);
    expect(lifecycle.getSnapshot().state).toBe('stopped');

    // Fast-fail when agy binary is missing (ENOENT) without wasting startup window
    const enoentWake = await lifecycle.ensureReadyForRequest({
      parityGuard: guard,
      parityOptions: { appStoragePath, lastSwitchResultPath: lastSwitchPath },
      startupTimeoutMs: 45_000,
      now: () => fakeNow,
      sleep: async (ms) => {
        fakeNow += ms;
      },
      checkCliStatus: async () => ({
        signedIn: false,
        exitCode: null,
        raw: '',
        error: 'spawn agy ENOENT',
      }),
    });
    expect(enoentWake.ok).toBe(false);
    expect(enoentWake.attempts).toBe(1);
    expect(enoentWake.startupTimedOut).toBe(false);
    expect(lifecycle.getSnapshot().state).toBe('stopped');
  });
});
