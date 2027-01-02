export type AccountParityCode = 'PARITY_OK' | 'AGY_APP_ACCOUNT_UNVERIFIED' | 'AGY_CLI_ACCOUNT_UNVERIFIED' | 'AGY_ACCOUNT_MISMATCH' | 'AGY_APP_ACCOUNT_DRIFT';
export interface AppAccountInfo {
    present: boolean;
    email?: string;
    maskedFromSwitcher?: string;
    drift?: boolean;
    detail: string;
    appStoragePath: string;
    lastSwitchResultPath: string;
}
export interface CliAccountInfo {
    signedIn: boolean;
    email?: string;
    exitCode: number | null;
    raw: string;
    error?: string;
}
export interface AccountParityResult {
    ok: boolean;
    code: AccountParityCode;
    appEmail?: string;
    cliEmail?: string;
    appMasked?: string;
    cliMasked?: string;
    switchedFrom?: string;
    detail: string;
    checkedAt: number;
}
export interface AccountSwitchEvent {
    from: string | null;
    to: string | null;
    reason: 'APP_ACCOUNT_SWITCHED' | 'APP_ACCOUNT_DRIFT' | 'ACCOUNT_MISMATCH';
    killedProcesses: number;
    at: number;
}
export interface AccountParitySnapshot {
    ok: boolean;
    locked: boolean;
    lockedReason: string | null;
    lastVerifiedAccountMasked?: string;
    lastCheck: Omit<AccountParityResult, 'appEmail' | 'cliEmail'> | null;
}
export interface ParityCheckOptions {
    appStoragePath?: string;
    lastSwitchResultPath?: string;
    binPath?: string;
    env?: NodeJS.ProcessEnv;
    checkCliStatus?: () => Promise<CliAccountInfo>;
}
export interface AppSwitchNowResult {
    switched: boolean;
    reason?: 'APP_ACCOUNT_SWITCHED' | 'APP_ACCOUNT_DRIFT';
    from?: string | null;
    to?: string | null;
    killedProcesses?: number;
}
export declare function maskEmail(email?: string): string | undefined;
export declare function emailMatchesMasked(email: string, masked: string): boolean;
export declare function sanitizeAgyCliEnv(env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
export declare function resolveDefaultAppStoragePath(platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv): string;
export declare function resolveDefaultLastSwitchResultPath(env?: NodeJS.ProcessEnv): string;
export declare function readAppActiveAccount(options?: {
    appStoragePath?: string;
    lastSwitchResultPath?: string;
    env?: NodeJS.ProcessEnv;
}): AppAccountInfo;
export declare function parseAgyLoginStatusOutput(stdout: string, stderr: string, exitCode: number | null): CliAccountInfo;
export declare class AgyAccountParityGuard {
    private lastVerifiedAccount;
    private locked;
    private lockedReason;
    private lastCheck;
    private killProcessesFn;
    private switchListeners;
    onAccountSwitch(cb: (ev: AccountSwitchEvent) => void): () => void;
    registerKillActiveProcesses(fn: (reason: string) => number): void;
    private killActiveProcesses;
    private notifySwitchListeners;
    private lock;
    checkForAppSwitchNow(options?: {
        appStoragePath?: string;
        lastSwitchResultPath?: string;
        env?: NodeJS.ProcessEnv;
    }): AppSwitchNowResult;
    verifyBeforeCliCall(options?: ParityCheckOptions): Promise<AccountParityResult>;
    getSnapshot(): AccountParitySnapshot;
    resetForTests(): void;
}
export declare const sharedAgyAccountParityGuard: AgyAccountParityGuard;
//# sourceMappingURL=agyAccountParityGuard.d.ts.map