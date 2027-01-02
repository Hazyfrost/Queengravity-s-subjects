import { type ProviderFamily, type ProviderId, type ProviderRegion } from './types';
export interface ProviderAccountRecord {
    accountKey: string;
    providerId: ProviderId;
    family: ProviderFamily;
    region: ProviderRegion;
    accountId: string;
    label: string;
    createdAt: number;
    updatedAt: number;
}
/** Sanitized, transport-safe account slot: no credentials, tokens or absolute paths. */
export interface ProviderAccountPublic {
    accountKey: string;
    providerId: ProviderId;
    accountId: string;
    label: string;
    active: boolean;
    /** Whether the isolated profile currently holds real provider auth (never exposes the token). */
    hasAuth?: boolean;
}
/** Project a stored account into its public form (never exposes profileDir or secrets). */
export declare function toProviderAccountPublic(account: ProviderAccountRecord, activeAccountKey?: string, hasAuth?: boolean): ProviderAccountPublic;
export declare class ProviderAccountError extends Error {
    readonly code: string;
    constructor(code: string, message: string);
}
export interface ProviderAccountStoreOptions {
    hubDir: string;
    now?: () => number;
    managedProviderIds?: readonly ProviderId[];
}
/** Private on-disk profile directory for one provider account. */
export declare function getProfileDir(hubDir: string, providerId: ProviderId, accountId: string): string;
/**
 * Authoritative profile directory resolver shared across execution, check-in,
 * snapshot projection, and keepalive. For `default`, returns the isolated
 * `<hubDir>/profiles/<providerId>/default` dir when present on disk so all
 * subsystems read the same credentials instead of split-braining with host dirs.
 */
export declare function resolveAuthoritativeProfileDir(hubDir: string | undefined, providerId: ProviderId, accountId?: string): string | undefined;
/** Parse a canonical account key (`family:region:accountId`), with `intl` -> `global`. */
export declare function parseProviderAccountKey(raw: unknown): {
    family: ProviderFamily;
    region: ProviderRegion;
    providerId: ProviderId;
    accountId: string;
    accountKey: string;
} | null;
/** Qoder path overrides that pin every read to a profile, never to host credentials. */
export interface QoderProfilePathOverrides {
    cliAuthFile: string;
    cliMachineIdFile: string;
    desktopAuthFile: string;
    desktopLocalStateFile: string;
}
export declare function getQoderProfilePathOverrides(profileDir: string): QoderProfilePathOverrides;
export interface ProviderLaunchDescriptor {
    accountKey: string;
    providerId: ProviderId;
    profileDir: string;
    commandHint: string;
    args: string[];
    env: Record<string, string>;
}
export declare function buildProviderLaunchDescriptor(account: ProviderAccountRecord, hubDir: string): ProviderLaunchDescriptor;
export declare class ProviderAccountStore {
    private readonly hubDir;
    private readonly now;
    private readonly managedProviderIds;
    private readonly filePath;
    private state;
    constructor(opts: ProviderAccountStoreOptions);
    private load;
    /** Seed a default slot for each managed provider; return whether anything changed. */
    private ensureDefaults;
    private persist;
    private findByKey;
    listAccounts(providerId?: ProviderId): ProviderAccountRecord[];
    getAccount(accountKey: string): ProviderAccountRecord | null;
    getLaunchDescriptor(accountKey: string): ProviderLaunchDescriptor | null;
    getActiveAccount(providerId: ProviderId): ProviderAccountRecord | null;
    private isAllowedProvider;
    addAccount(input: {
        providerId: ProviderId;
        accountId: string;
        label?: string;
    }): ProviderAccountRecord;
    /**
     * Create a fresh isolated account slot (`acct-N`) for a provider so an existing
     * default CLI login is preserved and never overwritten.
     */
    createIsolatedAccount(input: {
        providerId: string;
        label?: string;
        accountId?: string;
        activate?: boolean;
    }): ProviderAccountRecord;
    /**
     * Rename an existing account slot (metadata only; never touches profile credentials).
     * Accepts either `{ accountKey | providerId+accountId, label }` or the legacy
     * positional `(accountKey, label)` form.
     */
    renameAccount(inputOrKey: {
        accountKey?: string;
        providerId?: string;
        accountId?: string;
        label: string;
    } | string, maybeLabel?: string): ProviderAccountRecord;
    setActive(providerId: ProviderId, accountId: string): ProviderAccountRecord;
    removeAccount(accountKey: string): void;
    /**
     * REQ-025 — Safe read-only snapshot import from live local Qoder/Trae client login files
     * into an isolated managed account profile dir (copy -> atomic temp -> SHA-256 verify).
     */
    importLocalLoginSnapshot(providerId: ProviderId, opts?: {
        accountId?: string;
        label?: string;
        env?: NodeJS.ProcessEnv;
    }): {
        account: ProviderAccountRecord;
        copiedFiles: string[];
        profileDir: string;
    };
    /** Read-only auth probe for one account profile (never returns credential material). */
    private hasProfileAuthFor;
    /** Transport-safe account list with per-profile `hasAuth` (never exposes profileDir or secrets). */
    listAccountsPublic(providerId?: ProviderId): ProviderAccountPublic[];
    /** Resolve isolated CLI execution directory (`--config-dir` / `TRAE_HOME`) if the active account has a synced snapshot. */
    resolveAccountCliEnv(providerId: ProviderId, accountKey?: string): {
        profileDir?: string;
        configDir?: string;
        traeHome?: string;
        hasProfileAuth: boolean;
        accountKey?: string;
    };
}
//# sourceMappingURL=accounts.d.ts.map