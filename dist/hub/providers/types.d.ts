/**
 * Minimal provider abstraction for quota + check-in sources (Trae / Qoder / WorkBuddy).
 *
 * Design goals (P2/P3):
 * - Credential extraction is read-only and ephemeral (never persisted, logged, or sent over IPC/HTTP).
 * - Quota/check-in drivers are decoupled from subagent execution; only providers with an official
 *   headless CLI (`routable: true && engineKind === 'cli'`) may enter the routing candidate pool.
 * - Region endpoints/credentials are strictly isolated by profile lookup (never fallback across regions).
 */
export type ProviderFamily = 'workbuddy' | 'trae' | 'qoder';
export type ProviderRegion = 'cn' | 'global';
export type ProviderId = 'workbuddy-cn' | 'workbuddy-intl' | 'trae-cn' | 'trae-global' | 'qoder-cn' | 'qoder-global';
export declare const PROVIDER_IDS: readonly ProviderId[];
/** Providers managed by the generic ProviderCheckinScheduler (WorkBuddy keeps its dedicated scheduler). */
export declare const SCHEDULED_PROVIDER_IDS: readonly ProviderId[];
export interface ProviderCapabilities {
    supportsQuota: boolean;
    supportsCheckin: boolean;
    /** Whether this provider may enter the subagent routing candidate pool. */
    routable: boolean;
    engineKind?: 'cli' | 'none';
}
export interface EphemeralCredential {
    readonly providerId: ProviderId;
    readonly region: ProviderRegion;
    /** Stable in-memory account identifier used for request headers; never persisted or exposed. */
    readonly uid: string;
    readonly accessToken: string;
    readonly refreshToken?: string;
    /** Epoch milliseconds. */
    readonly expiresAt?: number;
    /** Provider-specific ephemeral metadata (e.g. Trae device/JWT hints). Never persisted/exported. */
    readonly meta?: Readonly<Record<string, string>>;
}
export type CredentialLoginStatus = 'logged_in' | 'expired' | 'invalid' | 'missing' | 'unverified';
export interface CredentialStatus {
    loggedIn: boolean;
    status: CredentialLoginStatus;
    /** Epoch milliseconds when known from the credential record/JWT. Never exposed publicly. */
    expiresAt?: number;
}
export interface CredentialAdapter {
    readonly providerId: ProviderId;
    readonly region: ProviderRegion;
    /** Read-only snapshot of the local client credential. Returns null when no usable login exists. */
    getAccessCredential(profileId?: string): Promise<EphemeralCredential | null>;
    refreshCredential?(profileId?: string): Promise<EphemeralCredential | null>;
    /** mtime of the backing credential source (used to re-arm manual action after re-login). */
    getCredentialMtimeMs(profileId?: string): number | null;
    /** Synchronous real login-state check (expiry/token validity) without network probes. */
    getCredentialStatus?(profileId?: string): CredentialStatus;
}
export interface ProviderFetchResponse {
    status: number;
    text(): Promise<string>;
}
export interface ProviderFetchInit {
    method: string;
    headers: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
}
export type ProviderFetch = (url: string, init: ProviderFetchInit) => Promise<ProviderFetchResponse>;
export declare const defaultProviderFetch: ProviderFetch;
export type ProviderCheckinOutcome = 'checked_in_now' | 'already_checked_in' | 'auth_required' | 'unsupported' | 'retryable' | 'fatal';
export interface ProviderQuota {
    remaining: number;
    total: number;
    used?: number;
    planName?: string;
    /** Epoch milliseconds of the quota reading. */
    updatedAt?: number;
}
export interface ProviderCheckinResult {
    ok: boolean;
    outcome: ProviderCheckinOutcome;
    providerId: ProviderId;
    region: ProviderRegion;
    /** Short, sanitized machine-readable reason code (never raw upstream bodies or headers). */
    code?: string;
    message?: string;
    dailyCredit?: number;
    todayCredit?: number;
    totalCredits?: number;
    quota?: ProviderQuota;
}
export interface QuotaCheckinDriver {
    readonly id: ProviderId;
    readonly provider: ProviderFamily;
    readonly region: ProviderRegion;
    readonly capabilities: ProviderCapabilities;
    /** Business-day boundary for idempotency: "YYYY-MM-DD" in the provider region timezone. */
    getBizDate(nowMs?: number): string;
    fetchQuota(cred: EphemeralCredential, fetchFn?: ProviderFetch, nowMs?: number): Promise<ProviderQuota>;
    checkin(cred: EphemeralCredential, fetchFn?: ProviderFetch, nowMs?: number): Promise<ProviderCheckinResult>;
}
/** Sanitized scheduler record shape (no tokens / uids / raw responses). */
export interface ProviderCheckinStateRecord {
    providerId: ProviderId;
    accountKey: string;
    lastBizDate: string | null;
    status: string;
    lastAttemptAt: number | null;
    nextRetryAt: number | null;
    retryCountToday: number;
    lastErrorCode: string | null;
    authMtimeMs: number | null;
    quota: ProviderQuota | null;
}
/** Public snapshot projection consumed by the HUD (strictly sanitized). */
export interface ProviderCheckinStatePublic {
    providerId: ProviderId;
    accountKey: string;
    provider: ProviderFamily;
    region: ProviderRegion;
    label: string;
    loggedIn: boolean;
    /** Derived real login state (sanitized; never includes token/uid/expiresAt). */
    loginStatus?: CredentialLoginStatus | 'unverified';
    routable: boolean;
    capabilities: ProviderCapabilities;
    lastBizDate: string | null;
    status: string;
    lastAttemptAt: number | null;
    nextRetryAt: number | null;
    retryCountToday: number;
    lastErrorCode: string | null;
    running: boolean;
    quota: ProviderQuota | null;
}
export declare function bizDateIn(timeZone: string, nowMs?: number): string;
export declare function providerFamilyOf(id: ProviderId): ProviderFamily;
export declare function providerRegionOf(id: ProviderId): ProviderRegion;
export declare function accountRegionToken(id: ProviderId): string;
export declare function accountKeyForProvider(id: ProviderId, accountId?: string): string;
export declare function providerLabel(id: ProviderId): string;
export declare function providerCapabilities(id: ProviderId): ProviderCapabilities;
/** Canonicalize user/API input (`trae`, `wb-cn`, `qoder:global`, account keys) to a ProviderId. */
export declare function parseProviderId(raw: unknown): ProviderId | null;
export declare class ProviderRegistry {
    private readonly drivers;
    private readonly credentialAdapters;
    registerDriver(driver: QuotaCheckinDriver): this;
    registerCredentialAdapter(adapter: CredentialAdapter): this;
    getDriver(id: unknown): QuotaCheckinDriver | null;
    getCredentialAdapter(id: unknown): CredentialAdapter | null;
    getCapabilities(id: unknown): ProviderCapabilities | null;
    listDrivers(): QuotaCheckinDriver[];
    listCredentialAdapters(): CredentialAdapter[];
}
//# sourceMappingURL=types.d.ts.map