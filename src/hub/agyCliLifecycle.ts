/**
 * On-demand `agy` CLI lifecycle & cold-start account-sync manager.
 *
 * Design goals:
 * - Idle-off ("平时关闭"): zero background `agy` server or polling when idle;
 *   processes are spawned on demand with `--no-server` and cleaned up on exit.
 * - Cold-start & account-sync grace window ("请求时自动打开并同步登录，不立即报错"):
 *   when a request arrives, waits with bounded backoff (default 45s) for
 *   Antigravity's active account (`app_storage.json` + switcher state) and
 *   `agy login --status` (shared OS keyring) to settle and match before
 *   executing. If a stale `agy server` holds an old account, stops that server
 *   via `agy server stop` (NEVER `agy logout`, which would sign out the App).
 * - Fail-closed P0 invariant: if accounts still do not match after the startup
 *   grace window expires, refuses to execute `agy`.
 */
import {
  sharedAgyAccountParityGuard,
  type AccountParityResult,
  type AgyAccountParityGuard,
  type CliAccountInfo,
  type ParityCheckOptions,
} from './agyAccountParityGuard';

export type AgyCliLifecycleState =
  | 'stopped'
  | 'starting'
  | 'syncing_account'
  | 'ready'
  | 'running'
  | 'stopping';

export interface AgyCliLifecycleSnapshot {
  state: AgyCliLifecycleState;
  activeRequests: number;
  lastWakeAt?: number;
  lastReadyAt?: number;
  lastStoppedAt?: number;
  lastWakeDurationMs?: number;
  lastWakeAttempts?: number;
  lastError?: string;
  stoppedStaleServerCount: number;
}

export interface AgyCliWakeOptions {
  binPath?: string;
  env?: NodeJS.ProcessEnv;
  startupTimeoutMs?: number;
  probeTimeoutMs?: number;
  initialBackoffMs?: number;
  maxBackoffMs?: number;
  parityGuard?: AgyAccountParityGuard;
  parityOptions?: Omit<ParityCheckOptions, 'checkCliStatus'>;
  checkCliStatus?: (timeoutMs: number) => Promise<CliAccountInfo>;
  stopStaleServer?: () => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface AgyCliWakeResult {
  ok: boolean;
  parity: AccountParityResult;
  waitedMs: number;
  attempts: number;
  startupTimedOut: boolean;
  stoppedStaleServer: boolean;
}

export const DEFAULT_AGY_CLI_STARTUP_TIMEOUT_MS = 45_000;
export const DEFAULT_AGY_CLI_PROBE_TIMEOUT_MS = 15_000;
const DEFAULT_INITIAL_BACKOFF_MS = 500;
const DEFAULT_MAX_BACKOFF_MS = 2_000;

const MISSING_BINARY_RE = /(ENOENT|not found|not recognized|is not recognized|Cannot find module|MODULE_NOT_FOUND)/i;

function defaultSleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

export function resolveAgyStartupTimeoutMs(
  explicit?: number,
  env: NodeJS.ProcessEnv = process.env,
): number {
  if (typeof explicit === 'number' && Number.isFinite(explicit) && explicit >= 0) {
    return Math.floor(explicit);
  }
  const raw = env.AGY_CLI_STARTUP_TIMEOUT_MS;
  if (raw && /^\d+$/.test(raw.trim())) {
    const parsed = Number.parseInt(raw.trim(), 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return Math.min(180_000, parsed);
    }
  }
  return DEFAULT_AGY_CLI_STARTUP_TIMEOUT_MS;
}

function isFastFailParityResult(parity: AccountParityResult): boolean {
  if (parity.code === 'AGY_CLI_ACCOUNT_UNVERIFIED' && MISSING_BINARY_RE.test(parity.detail || '')) {
    return true;
  }
  return false;
}

export class AgyCliLifecycleManager {
  private state: AgyCliLifecycleState = 'stopped';
  private activeRequests = 0;
  private lastWakeAt?: number;
  private lastReadyAt?: number;
  private lastStoppedAt?: number;
  private lastWakeDurationMs?: number;
  private lastWakeAttempts?: number;
  private lastError?: string;
  private stoppedStaleServerCount = 0;
  private inFlightWake: Promise<AgyCliWakeResult> | null = null;

  getSnapshot(): AgyCliLifecycleSnapshot {
    return {
      state: this.state,
      activeRequests: this.activeRequests,
      ...(this.lastWakeAt !== undefined ? { lastWakeAt: this.lastWakeAt } : {}),
      ...(this.lastReadyAt !== undefined ? { lastReadyAt: this.lastReadyAt } : {}),
      ...(this.lastStoppedAt !== undefined ? { lastStoppedAt: this.lastStoppedAt } : {}),
      ...(this.lastWakeDurationMs !== undefined ? { lastWakeDurationMs: this.lastWakeDurationMs } : {}),
      ...(this.lastWakeAttempts !== undefined ? { lastWakeAttempts: this.lastWakeAttempts } : {}),
      ...(this.lastError ? { lastError: this.lastError } : {}),
      stoppedStaleServerCount: this.stoppedStaleServerCount,
    };
  }

  async ensureReadyForRequest(options: AgyCliWakeOptions = {}): Promise<AgyCliWakeResult> {
    if (this.inFlightWake) {
      return this.inFlightWake;
    }
    const wakePromise = this.runWakeLoop(options).finally(() => {
      if (this.inFlightWake === wakePromise) {
        this.inFlightWake = null;
      }
    });
    this.inFlightWake = wakePromise;
    return wakePromise;
  }

  private async runWakeLoop(options: AgyCliWakeOptions): Promise<AgyCliWakeResult> {
    const now = options.now ?? Date.now;
    const sleep = options.sleep ?? defaultSleep;
    const guard = options.parityGuard ?? sharedAgyAccountParityGuard;
    const startupTimeoutMs = resolveAgyStartupTimeoutMs(options.startupTimeoutMs, options.env);
    const probeTimeoutMs = Math.max(1_000, options.probeTimeoutMs ?? DEFAULT_AGY_CLI_PROBE_TIMEOUT_MS);
    const initialBackoffMs = Math.max(0, options.initialBackoffMs ?? DEFAULT_INITIAL_BACKOFF_MS);
    const maxBackoffMs = Math.max(initialBackoffMs, options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS);

    const startedAt = now();
    const deadline = startedAt + startupTimeoutMs;
    this.lastWakeAt = startedAt;
    this.lastError = undefined;
    if (this.activeRequests === 0) {
      this.state = 'starting';
    }

    let attempts = 0;
    let stoppedStaleServer = false;
    let lastParity: AccountParityResult | null = null;

    while (true) {
      attempts += 1;
      if (this.activeRequests === 0) {
        this.state = attempts === 1 ? 'starting' : 'syncing_account';
      }

      const remainingBeforeProbe = Math.max(1_000, deadline - now());
      const effectiveProbeTimeout =
        startupTimeoutMs === 0 ? probeTimeoutMs : Math.min(probeTimeoutMs, remainingBeforeProbe);

      const parity = await guard.verifyBeforeCliCall({
        ...options.parityOptions,
        binPath: options.binPath,
        env: options.env,
        ...(options.checkCliStatus
          ? { checkCliStatus: () => options.checkCliStatus!(effectiveProbeTimeout) }
          : {}),
      });
      lastParity = parity;

      if (parity.ok) {
        const finishedAt = now();
        const waitedMs = Math.max(0, finishedAt - startedAt);
        this.lastReadyAt = finishedAt;
        this.lastWakeDurationMs = waitedMs;
        this.lastWakeAttempts = attempts;
        this.lastError = undefined;
        if (this.activeRequests === 0) {
          this.state = 'ready';
        }
        return {
          ok: true,
          parity,
          waitedMs,
          attempts,
          startupTimedOut: false,
          stoppedStaleServer,
        };
      }

      if (isFastFailParityResult(parity)) {
        const waitedMs = Math.max(0, now() - startedAt);
        this.lastWakeDurationMs = waitedMs;
        this.lastWakeAttempts = attempts;
        this.lastError = parity.detail;
        if (this.activeRequests === 0) {
          this.state = 'stopped';
          this.lastStoppedAt = now();
        }
        return {
          ok: false,
          parity,
          waitedMs,
          attempts,
          startupTimedOut: false,
          stoppedStaleServer,
        };
      }

      // If CLI reported a mismatched account during startup, stop any stale background
      // `agy server` once (safe: never calls `agy logout`) so a fresh CLI process picks up
      // Antigravity App's current shared keyring account.
      if (
        parity.code === 'AGY_ACCOUNT_MISMATCH' &&
        !stoppedStaleServer &&
        options.stopStaleServer
      ) {
        stoppedStaleServer = true;
        try {
          const stopped = await options.stopStaleServer();
          if (stopped) {
            this.stoppedStaleServerCount += 1;
          }
        } catch {
          // Best effort; parity check remains fail-closed.
        }
      }

      const remainingAfterProbe = deadline - now();
      if (remainingAfterProbe <= 0) {
        const waitedMs = Math.max(0, now() - startedAt);
        const detail =
          startupTimeoutMs > 0
            ? `${parity.detail} (waited ${waitedMs}ms across ${attempts} startup attempt(s); limit=${startupTimeoutMs}ms)`
            : parity.detail;
        const finalParity: AccountParityResult = {
          ...parity,
          detail,
        };
        this.lastWakeDurationMs = waitedMs;
        this.lastWakeAttempts = attempts;
        this.lastError = detail;
        if (this.activeRequests === 0) {
          this.state = 'stopped';
          this.lastStoppedAt = now();
        }
        return {
          ok: false,
          parity: finalParity,
          waitedMs,
          attempts,
          startupTimedOut: startupTimeoutMs > 0,
          stoppedStaleServer,
        };
      }

      const backoffMs = Math.min(maxBackoffMs, initialBackoffMs * attempts);
      const waitMs = Math.min(backoffMs, remainingAfterProbe);
      await sleep(waitMs);
    }
  }

  beginExecution(): void {
    this.activeRequests += 1;
    this.state = 'running';
  }

  async endExecution(options?: {
    stopServerOnIdle?: boolean;
    stopStaleServer?: () => Promise<boolean>;
    now?: () => number;
  }): Promise<void> {
    const now = options?.now ?? Date.now;
    this.activeRequests = Math.max(0, this.activeRequests - 1);
    if (this.activeRequests > 0) {
      this.state = 'running';
      return;
    }
    this.state = 'stopping';
    if (options?.stopServerOnIdle && options?.stopStaleServer) {
      try {
        const stopped = await options.stopStaleServer();
        if (stopped) {
          this.stoppedStaleServerCount += 1;
        }
      } catch {
        // Best-effort cleanup on idle.
      }
    }
    this.state = 'stopped';
    this.lastStoppedAt = now();
  }

  forceStop(now: () => number = Date.now): void {
    this.activeRequests = 0;
    this.state = 'stopped';
    this.lastStoppedAt = now();
  }

  resetForTests(): void {
    this.state = 'stopped';
    this.activeRequests = 0;
    this.lastWakeAt = undefined;
    this.lastReadyAt = undefined;
    this.lastStoppedAt = undefined;
    this.lastWakeDurationMs = undefined;
    this.lastWakeAttempts = undefined;
    this.lastError = undefined;
    this.stoppedStaleServerCount = 0;
    this.inFlightWake = null;
  }
}

export const sharedAgyCliLifecycle = new AgyCliLifecycleManager();
