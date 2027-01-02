import type { ProviderId, ProviderRegistry } from './types';
export type CliAuthHealthState = 'unknown' | 'unverified_local' | 'healthy_verified' | 'expiring_soon' | 'transient_degraded' | 'relogin_required' | 'missing';
export interface CliAuthAccountHealth {
    providerId: string;
    accountId: string;
    accountKey: string;
    state: CliAuthHealthState;
    credFingerprint: string | null;
    expiresAt?: number;
    lastCheckedAt: number;
    detail?: string;
}
export interface CliAuthAlertEvent {
    providerId: string;
    accountId: string;
    accountKey: string;
    state: 'relogin_required' | 'healthy_verified';
    credFingerprint: string | null;
    detail?: string;
    timestamp: number;
}
export interface CliAuthKeepaliveOptions {
    hubDir: string;
    registry?: ProviderRegistry;
    /** Optional list of CLI provider IDs to monitor. Defaults to qoder/trae CN+Global. */
    providerIds?: readonly ProviderId[];
    /** Optional check whether a provider is currently disabled in Hub state. */
    isProviderDisabled?: (providerId: string) => boolean;
    /** Optional non-blocking check whether a profile directory is currently busy. */
    isProfileBusy?: (providerId: string, profileDir?: string) => boolean;
    /** Optional live WorkBuddy source snapshot reader. */
    getWorkbuddySources?: () => Record<string, {
        enabled?: boolean;
        auth?: {
            state?: string;
            lastAuthError?: string;
        };
    }>;
    /** Edge-triggered alert callback (deduplicated by accountKey + state + credFingerprint). */
    onAuthAlert?: (event: CliAuthAlertEvent) => void;
    /** Base keepalive interval in ms (default 30 minutes). */
    intervalMs?: number;
    /** Clock override for deterministic tests. */
    now?: () => number;
}
/**
 * Compute a deterministic fingerprint of the credential files inside a profile
 * directory (handles atomic `rename()` inode swaps via mtime/size/content hash).
 */
export declare function computeProfileCredentialFingerprint(profileDir?: string): string | null;
export declare class CliAuthKeepaliveService {
    private readonly hubDir;
    private readonly registry?;
    private readonly providerIds;
    private readonly isProviderDisabled?;
    private readonly isProfileBusy?;
    private readonly getWorkbuddySources?;
    private readonly onAuthAlert?;
    private readonly intervalMs;
    private readonly now;
    private timer;
    private stopped;
    private inFlightTick;
    private readonly healthByAccount;
    /** Revoked `(accountKey -> credFingerprint)` watermark preventing static refresh-expiry flapping. */
    private readonly revokedFingerprints;
    /** Deduplication edge key `(accountKey -> state|credFingerprint)`. */
    private readonly lastEmittedEdge;
    private readonly listeners;
    onAlert(listener: (event: CliAuthAlertEvent) => void): () => void;
    constructor(options: CliAuthKeepaliveOptions);
    start(): void;
    stop(): void;
    private scheduleNext;
    /**
     * Record a confirmed live-execution `AUTH_REQUIRED` failure for an account.
     * Watermarks the current `credFingerprint` so static local `refresh_token_expire_time`
     * cannot re-promote this revoked credential back to `healthy_verified`.
     */
    markAuthFailure(providerId: string, accountId?: string, detail?: string): void;
    /** Clear any revoked watermark after an interactive re-login succeeds. */
    markReloginSuccess(providerId: string, accountId?: string): void;
    /** SingleFlight keepalive & re-verification sweep (non-blocking when busy). */
    tick(targetProviderId?: string): Promise<CliAuthAccountHealth[]>;
    /** On-demand re-verification (e.g. HUD Re-verify button or POST /_hub/providers/cli/reverify). */
    reverify(providerId?: string): Promise<CliAuthAccountHealth[]>;
    getAuthHealth(): CliAuthAccountHealth[];
    /** Active, deterministic list of enabled CLI accounts requiring re-login (prompt-cache safe). */
    getActiveAuthAlerts(): CliAuthAccountHealth[];
    private emitEdgeIfChanged;
}
//# sourceMappingURL=cliAuthKeepalive.d.ts.map