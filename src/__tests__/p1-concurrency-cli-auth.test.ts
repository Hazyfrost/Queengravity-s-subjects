import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DemiurgeAdmissionTracker } from '../hub/execution/admissionTracker';
import { isProviderScopedFailure } from '../hub/fallbackRouter';
import { openRouterMemoryDb, CURRENT_SCHEMA_VERSION } from '../hub/memory/sqliteAdapter';
import { renderRoutingCard } from '../hub/memory/routingCard';
import { evaluateReadinessAlerts } from '../hub/observability/readinessAlerts';
import { buildOrchestratorWorkerSlots } from '../hub/orchestrator/adapters';
import { CliAuthKeepaliveService } from '../hub/providers/cliAuthKeepalive';
import { ProviderRegistry } from '../hub/providers/types';
import { HubStateStore } from '../hub/stateStore';
import { ensureHubConfigFiles, updateProviderConfigInFile } from '../hub/config';

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore cleanup errors */
    }
  }
});

describe('P0/P1 Concurrency Admission, AIMD Recovery & Cooldown Isolation', () => {
  it('allows single session 100% dynamic globalCap, handles overhang, and returns NO_ELIGIBLE_PROVIDER when 0', () => {
    let budget = { globalCap: 12, globalFree: 12, routableProviders: 3 };
    const tracker = new DemiurgeAdmissionTracker({
      dynamicMaxConcurrent: () => budget,
    });

    // Single session can use >2 slots (no artificial 4/2 choke)
    for (let i = 1; i <= 6; i++) {
      expect(tracker.check('s1', 'demiurge')).toEqual({ ok: true });
      tracker.start('s1', `t${i}`);
      budget = { globalCap: 12, globalFree: 12 - i, routableProviders: 3 };
    }
    expect(tracker.check('s1', 'demiurge')).toEqual({ ok: true });

    // Multi-session fair share + work-conserving borrow when globalFree >= 2
    expect(tracker.check('s2', 'demiurge')).toEqual({ ok: true });
    tracker.start('s2', 't7');
    budget = { globalCap: 12, globalFree: 5, routableProviders: 3 };
    expect(tracker.check('s1', 'demiurge')).toEqual({ ok: true }); // borrow allowed (globalFree=5 >= 2)

    // Zero routable providers returns NO_ELIGIBLE_PROVIDER (never HUB_SATURATED)
    budget = { globalCap: 0, globalFree: 0, routableProviders: 0 };
    expect(tracker.check('s2', 'demiurge')).toMatchObject({
      ok: false,
      code: 'NO_ELIGIBLE_PROVIDER',
      status: 503,
    });
  });

  it('enforces AIMD inFlight>=2 floor, 10s burst debounce, canary +1 probe, and preProbeCap rollback', () => {
    let now = 1_000_000;
    const dataDir = makeTempDir('hub-aimd-');
    const hubDir = path.join(dataDir, 'hub');
    ensureHubConfigFiles(hubDir);
    const store = new HubStateStore({ dataDir, now: () => now });

    // Single-flight RPM 429 (inFlight=1) must NOT shrink cap
    expect(store.recordProviderConcurrencyError('openrouter_free', 1, '429', { debounceWindowMs: 10_000 })).toBe(1);
    expect(store.getLearnedMaxConcurrency('openrouter_free')).toBeUndefined();

    // Burst of 429s at inFlight=4 within 10s debounce window reduces ONLY once (4 -> 3)
    expect(store.recordProviderConcurrencyError('openrouter_free', 4, '429', { debounceWindowMs: 10_000 })).toBe(3);
    now += 2_000;
    expect(store.recordProviderConcurrencyError('openrouter_free', 3, '429', { debounceWindowMs: 10_000 })).toBe(3);

    // After cooldown + 3 acquire-stamped saturated successes -> enters probing (3 -> 4)
    now += 65_000;
    store.recordProviderConcurrencySuccess('openrouter_free', { wasSaturated: true, physicalCap: 4 });
    store.recordProviderConcurrencySuccess('openrouter_free', { wasSaturated: true, physicalCap: 4 });
    store.recordProviderConcurrencySuccess('openrouter_free', { wasSaturated: true, physicalCap: 4 });
    expect(store.getLearnedMaxConcurrency('openrouter_free')).toBe(4);
    expect(store.getState().providerConcurrencyCaps?.openrouter_free?.state).toBe('probing');

    // Probe failure rolls back cleanly to preProbeCap (3), not double-penalized
    now += 15_000;
    expect(store.recordProviderConcurrencyError('openrouter_free', 4, '429', { debounceWindowMs: 10_000 })).toBe(3);
    expect(store.getState().providerConcurrencyCaps?.openrouter_free?.state).toBe('backed_off');
  });

  it('isolates single-model colon cooldowns and generic 403s from poisoning entire provider', () => {
    // Generic 403 (region/Pro model) is NOT provider-scoped
    expect(isProviderScopedFailure({ status: 403, message: 'Region not supported for this model' }, '403')).toBe(false);
    // Explicit invalid API key / suspended account 403 IS provider-scoped
    expect(isProviderScopedFailure({ status: 403, message: 'Invalid API key provided' }, '403')).toBe(true);

    const dataDir = makeTempDir('hub-cooldown-iso-');
    const hubDir = path.join(dataDir, 'hub');
    ensureHubConfigFiles(hubDir);
    updateProviderConfigInFile(hubDir, 'openrouter_free', { apiKey: 'sk-or-iso-1' });
    const store = new HubStateStore({ dataDir });
    const future = new Date(Date.now() + 300_000).toISOString();
    store.commit((draft) => {
      draft.cooldowns['openrouter_free:deepseek/deepseek-r1:free'] = {
        until: future,
        reason: '429',
      };
    });

    const slots = buildOrchestratorWorkerSlots({ store });
    const orSlot = slots.find((s) => s.providerId === 'openrouter_free');
    expect(orSlot).toBeDefined();
    expect(orSlot?.state).toBe('IDLE');
    expect(orSlot?.maxConcurrency).toBe(4);
  });
});

describe('P1 CliAuthKeepaliveService, Proactive Alerting & SQLite v2', () => {
  it('prevents revoked refresh-token flapping via credFingerprint and self-heals on atomic rename', async () => {
    const hubDir = makeTempDir('hub-keepalive-');
    const profileDir = path.join(hubDir, 'profiles', 'qoder-cn', 'default');
    fs.mkdirSync(path.join(profileDir, '.auth'), { recursive: true });
    const authFile = path.join(profileDir, '.auth', 'user');
    fs.writeFileSync(authFile, 'revoked-token-blob-v1', 'utf8');

    const registry = new ProviderRegistry();
    registry.registerCredentialAdapter({
      providerId: 'qoder-cn',
      region: 'cn',
      async getAccessCredential() {
        return null;
      },
      getCredentialMtimeMs() {
        return fs.statSync(authFile).mtimeMs;
      },
      getCredentialStatus() {
        // Simulates static refresh_token_expire_time > now even though server revoked it
        return { loggedIn: true, status: 'logged_in', expiresAt: Date.now() + 86_400_000 * 29 };
      },
    });

    const alerts: Array<{ state: string; providerId: string }> = [];
    const keepalive = new CliAuthKeepaliveService({
      hubDir,
      registry,
      providerIds: ['qoder-cn'],
      onAuthAlert: (ev) => alerts.push({ state: ev.state, providerId: ev.providerId }),
    });

    // Live execution confirms AUTH_REQUIRED -> watermarks current credFingerprint
    keepalive.markAuthFailure('qoder-cn', 'default', '401 invalid_grant');
    expect(keepalive.getActiveAuthAlerts()).toHaveLength(1);
    expect(alerts[0]).toEqual({ state: 'relogin_required', providerId: 'qoder-cn' });

    // Next keepalive tick MUST NOT flap back to healthy_verified on unchanged file
    await keepalive.tick();
    expect(keepalive.getActiveAuthAlerts()).toHaveLength(1);

    // Atomic rename replaces file inode with fresh login -> immediately self-heals!
    const tmp = `${authFile}.new`;
    fs.writeFileSync(tmp, 'fresh-login-blob-v2-longer', 'utf8');
    fs.renameSync(tmp, authFile);

    await keepalive.tick();
    expect(keepalive.getActiveAuthAlerts()).toHaveLength(0);
    expect(alerts[alerts.length - 1]).toEqual({ state: 'healthy_verified', providerId: 'qoder-cn' });
  });

  it('emits zero-false-positive readiness auth alerts, cache-safe !AUTH: routing card, and SQLite v2 schema', () => {
    const res = evaluateReadinessAlerts({
      state: { disabledProviders: ['trae-cn'] },
      providerCheckins: {
        'qoder-cn': { providerId: 'qoder-cn', loggedIn: false, loginStatus: 'expired' },
        'qoder-global': { providerId: 'qoder-global', loggedIn: false, loginStatus: 'unverified' },
        'trae-cn': { providerId: 'trae-cn', loggedIn: false, loginStatus: 'expired' },
      },
    });
    expect(res.alerts.filter((a) => a.category === 'auth')).toHaveLength(1);
    expect(res.alerts[0].providerId).toBe('qoder-cn');

    const opened = openRouterMemoryDb(makeTempDir('hub-sqlite-v2-'), { dbPathOverride: ':memory:' });
    expect(opened.db).not.toBeNull();
    const db = opened.db!;
    const v2 = db.prepare('SELECT version FROM schema_migrations WHERE version = ?').get(CURRENT_SCHEMA_VERSION);
    expect(v2?.version).toBe(2);

    const card = renderRoutingCard({
      db,
      providers: [],
      disabledProviders: ['trae-cn'],
      authAlerts: ['qoder-cn', 'trae-cn'],
    });
    expect(card.text).toContain('!AUTH: qoder-cn 需重登');
    expect(card.text).not.toContain('trae-cn');
    db.close();
  });
});
