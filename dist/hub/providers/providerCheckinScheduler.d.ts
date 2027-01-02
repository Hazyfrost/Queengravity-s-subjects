import { type ProviderAccountStore } from './accounts';
import { type ProviderCheckinResult, type ProviderCheckinStateRecord, type ProviderFetch, type ProviderId, type ProviderQuota, type ProviderRegistry } from './types';
export type ProviderCheckinRunStatus = 'idle' | 'signed' | 'already_signed' | 'retry_waiting' | 'auth_required' | 'unsupported' | 'fatal';
export interface ProviderCheckinSchedulerOptions {
    hubDir: string;
    registry: ProviderRegistry;
    providerIds?: readonly ProviderId[];
    /** Optional account-slot store; when absent the legacy single default slot is used. */
    accountStore?: ProviderAccountStore;
    fetchFn?: ProviderFetch;
    now?: () => number;
    random?: () => number;
    setTimeoutFn?: typeof setTimeout;
    clearTimeoutFn?: typeof clearTimeout;
    sleepFn?: (ms: number) => Promise<void>;
    onSettled?: (providerId: ProviderId, result: ProviderCheckinResult, record: ProviderCheckinStateRecord) => void;
}
export interface ProviderQuotaRefreshResult {
    ok: boolean;
    providerId: ProviderId | null;
    quota?: ProviderQuota;
    code?: string;
}
/**
 * Hub-main-process singleton for provider quota/check-in scheduling (Trae / Qoder).
 * - All automatic and manual runs share an in-flight promise per account (single-flight).
 * - Automatic scans run serially with a 2-5s random gap; no parallel requests.
 * - Persisted state contains sanitized metadata only (never tokens, uids, or raw responses).
 * - Internal state is keyed by accountKey; without a store only the default slot exists,
 *   preserving the legacy single-account behaviour.
 */
export declare class ProviderCheckinScheduler {
    private readonly opts;
    private readonly records;
    private readonly inFlight;
    private readonly quotaInFlight;
    private readonly providerIds;
    private readonly now;
    private readonly random;
    private readonly stateFile;
    private timer;
    private stopped;
    constructor(opts: ProviderCheckinSchedulerOptions);
    start(): void;
    stop(): void;
    getRecords(): ProviderCheckinStateRecord[];
    isRunning(raw: unknown): boolean;
    /** Manual trigger: bypasses backoff/auth-pause but shares the in-flight promise. */
    trigger(raw: unknown): Promise<ProviderCheckinResult>;
    /** Best-effort quota refresh through the same provider driver; single-flight per account. */
    refreshQuota(raw: unknown): Promise<ProviderQuotaRefreshResult>;
    /** One scan over all providers' active accounts; only due accounts run, serially with a random gap. */
    tick(): Promise<void>;
    private activeTarget;
    /** Resolve a provider id / alias / explicit `family:region:accountId` into a scheduled account. */
    private resolveTarget;
    /** Resolve the authoritative profile directory for any account (including isolated `default`). */
    profileIdForAccount(providerId: ProviderId, accountId?: string): string | undefined;
    private profileIdFor;
    private due;
    private run;
    private execute;
    private apply;
    private executeRefreshQuota;
    private schedule;
    private sleep;
    private authMtime;
    private record;
    private set;
    private load;
    private persist;
}
//# sourceMappingURL=providerCheckinScheduler.d.ts.map