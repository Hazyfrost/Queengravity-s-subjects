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
import { type AccountParityResult, type AgyAccountParityGuard, type CliAccountInfo, type ParityCheckOptions } from './agyAccountParityGuard';
export type AgyCliLifecycleState = 'stopped' | 'starting' | 'syncing_account' | 'ready' | 'running' | 'stopping';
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
export declare const DEFAULT_AGY_CLI_STARTUP_TIMEOUT_MS = 45000;
export declare const DEFAULT_AGY_CLI_PROBE_TIMEOUT_MS = 15000;
export declare function resolveAgyStartupTimeoutMs(explicit?: number, env?: NodeJS.ProcessEnv): number;
export declare class AgyCliLifecycleManager {
    private state;
    private activeRequests;
    private lastWakeAt?;
    private lastReadyAt?;
    private lastStoppedAt?;
    private lastWakeDurationMs?;
    private lastWakeAttempts?;
    private lastError?;
    private stoppedStaleServerCount;
    private inFlightWake;
    getSnapshot(): AgyCliLifecycleSnapshot;
    ensureReadyForRequest(options?: AgyCliWakeOptions): Promise<AgyCliWakeResult>;
    private runWakeLoop;
    beginExecution(): void;
    endExecution(options?: {
        stopServerOnIdle?: boolean;
        stopStaleServer?: () => Promise<boolean>;
        now?: () => number;
    }): Promise<void>;
    forceStop(now?: () => number): void;
    resetForTests(): void;
}
export declare const sharedAgyCliLifecycle: AgyCliLifecycleManager;
//# sourceMappingURL=agyCliLifecycle.d.ts.map