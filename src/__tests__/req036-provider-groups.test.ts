import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ProviderGroupManager } from '../hub/providerGroups';
import { HubStateStore } from '../hub/stateStore';

const tempDirs: string[] = [];
function makeState() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-req036-'));
  tempDirs.push(dir);
  return new HubStateStore({ dataDir: dir });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('REQ-036: AI provider group manager & free-quota concurrent dispatch engine', () => {
  it('enforces anti-ban concurrency bounds, task scope, and Solo guard', () => {
    const store = makeState();
    const mgr = new ProviderGroupManager();
    const group = mgr.upsertGroup({
      id: 'free-pool',
      name: 'Free Pool',
      providerIds: ['groq_free', 'cerebras_free', 'modelscope_free'],
      maxConcurrencyPerProvider: 99,
      maxGroupConcurrency: 100,
      taskScope: 'readonly_and_simple',
    });
    expect(group.maxConcurrencyPerProvider).toBe(16);
    expect(group.maxGroupConcurrency).toBe(64);

    expect(
      mgr.selectCandidate('free-pool', { hubState: store.getState(), taskKind: 'readonly' }),
    ).toBe('groq_free');
    expect(
      mgr.selectCandidate('free-pool', { hubState: store.getState(), taskKind: 'complex' }),
    ).toBeNull();

    store.setArchitectureMode('solo');
    expect(
      mgr.selectCandidate('free-pool', { hubState: store.getState(), taskKind: 'readonly' }),
    ).toBeNull();
  });

  it('probes on demand, applies reconnect backoff, and pauses provider after 3 consecutive failures', async () => {
    let nowMs = 1_000_000;
    const store = makeState();
    const mgr = new ProviderGroupManager({}, () => nowMs);
    mgr.upsertGroup({
      id: 'free-pool',
      providerIds: ['groq_free', 'nvidia_nim'],
      reconnectBackoffSec: [30, 120, 600],
    });

    const probe = async (pid: string) =>
      pid === 'groq_free' ? { ok: true } : { ok: false, error: 'HTTP 429', retryAfterSec: 15 };

    const s1 = await mgr.probeGroup('free-pool', probe, store.getState());
    expect(s1?.healthyCount).toBe(1);
    expect(s1?.cooldownCount).toBe(1);

    nowMs += 20_000;
    await mgr.probeGroup('free-pool', probe, store.getState());
    nowMs += 20_000;
    const s3 = await mgr.probeGroup('free-pool', probe, store.getState());
    expect(s3?.pausedCount).toBe(1);
  });

  it('dispatches batch concurrently across healthy providers and fails over automatically on 429', async () => {
    const store = makeState();
    const mgr = new ProviderGroupManager();
    mgr.upsertGroup({
      id: 'free-pool',
      providerIds: ['groq_free', 'cerebras_free', 'ovh_ai_endpoints'],
      maxConcurrencyPerProvider: 1,
      maxGroupConcurrency: 3,
    });

    const results = await mgr.dispatchBatch(
      'free-pool',
      [
        { id: 't1', input: 'scan a', taskKind: 'readonly' },
        { id: 't2', input: 'scan b', taskKind: 'readonly' },
        { id: 't3', input: 'scan c', taskKind: 'simple' },
      ],
      async (pid, task) => {
        if (pid === 'groq_free') {
          return { ok: false, error: 'HTTP 429 rate limited', retryAfterSec: 60 };
        }
        return { ok: true, output: `${pid}:${task.input}` };
      },
      { hubState: store.getState() },
    );

    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.every((r) => r.providerId !== 'groq_free')).toBe(true);
  });
});
