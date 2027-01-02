import { type CliAccountInfo, type ParityCheckOptions } from '../agyAccountParityGuard';
export interface AgyNativeModel {
    slug: string;
    tier?: 'pro' | 'flash' | 'flash_lite';
    displayName?: string;
}
export interface AgyNativeRunInput {
    prompt: string;
    cwd: string;
    modelSlug?: string;
    mode?: string;
    timeoutMs?: number;
    startupTimeoutMs?: number;
    env?: NodeJS.ProcessEnv;
    binPath?: string;
    noServer?: boolean;
    skipParityCheck?: boolean;
    parityOptions?: Omit<ParityCheckOptions, 'checkCliStatus'>;
}
export interface AgyNativeRunResult {
    ok: boolean;
    exitCode: number | null;
    signal: string | null;
    timedOut: boolean;
    spawnError?: string;
    sessionId?: string;
    modelSlug?: string;
    finalText: string;
    events: unknown[];
    tokenUsage: {
        inputTokens?: number;
        outputTokens?: number;
        totalTokens?: number;
    };
    durationMs: number;
    startupWaitedMs?: number;
    startupAttempts?: number;
    billingDomain: 'antigravity_native';
    quotaExhausted: boolean;
    rateLimited: boolean;
    failureKind?: string;
    stderr: string;
}
export interface AgyInvocation {
    command: string;
    args: string[];
    shell: boolean;
    display: string;
}
export declare function resolveAgyBin(env?: NodeJS.ProcessEnv, explicit?: string): string;
export declare function buildAgyArgs(input: {
    prompt: string;
    modelSlug?: string;
    mode?: string;
    outputFormat?: string;
    noServer?: boolean;
}): string[];
export declare function resolveAgyInvocation(binPath: string | undefined, args: string[], env?: NodeJS.ProcessEnv): AgyInvocation;
export declare function getActiveAgyProcessCount(): number;
export declare function killAllActiveAgyProcesses(_reason?: string): number;
export declare function parseAgyStreamJson(stdout: string): {
    events: unknown[];
    finalText: string;
    sessionId?: string;
    modelSlug?: string;
    tokenUsage: {
        inputTokens?: number;
        outputTokens?: number;
        totalTokens?: number;
    };
};
export declare function classifyAgyFailure(result: {
    exitCode: number | null;
    timedOut: boolean;
    spawnError?: string;
    stderr: string;
    finalText?: string;
}): {
    quotaExhausted: boolean;
    rateLimited: boolean;
    failureKind?: string;
};
export declare function checkAgyLoginStatus(binPath?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number): Promise<CliAccountInfo>;
/**
 * Stops any lingering shared background `agy server` process so old-account
 * servers do not stay alive when idle or after an account switch.
 * NEVER calls `agy logout` (which would sign out the Antigravity App).
 */
export declare function stopAgyBackgroundServer(binPath?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number): Promise<boolean>;
export declare function runAgyNative(input: AgyNativeRunInput): Promise<AgyNativeRunResult>;
export declare function discoverAgyModels(binPath?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number): Promise<{
    available: boolean;
    models: AgyNativeModel[];
    error?: string;
    raw?: string;
}>;
export declare function runAgyUsage(binPath?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number): Promise<{
    available: boolean;
    raw: string;
    exhausted: boolean;
    error?: string;
}>;
//# sourceMappingURL=agyNativeDriver.d.ts.map