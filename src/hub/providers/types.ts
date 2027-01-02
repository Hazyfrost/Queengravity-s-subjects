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
export type ProviderId =
  | 'workbuddy-cn'
  | 'workbuddy-intl'
  | 'trae-cn'
  | 'trae-global'
  | 'qoder-cn'
  | 'qoder-global';

export const PROVIDER_IDS: readonly ProviderId[] = [
  'workbuddy-cn',
  'workbuddy-intl',
  'trae-cn',
  'trae-global',
  'qoder-cn',
  'qoder-global',
];

/** Providers managed by the generic ProviderCheckinScheduler (WorkBuddy keeps its dedicated scheduler). */
export const SCHEDULED_PROVIDER_IDS: readonly ProviderId[] = [
  'trae-cn',
  'trae-global',
  'qoder-cn',
  'qoder-global',
];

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

export type ProviderFetch = (
  url: string,
  init: ProviderFetchInit,
) => Promise<ProviderFetchResponse>;

export const defaultProviderFetch: ProviderFetch = (url, init) =>
  fetch(url, init as unknown as RequestInit) as unknown as Promise<ProviderFetchResponse>;

export type ProviderCheckinOutcome =
  | 'checked_in_now'
  | 'already_checked_in'
  | 'auth_required'
  | 'unsupported'
  | 'retryable'
  | 'fatal';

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
  fetchQuota(
    cred: EphemeralCredential,
    fetchFn?: ProviderFetch,
    nowMs?: number,
  ): Promise<ProviderQuota>;
  checkin(
    cred: EphemeralCredential,
    fetchFn?: ProviderFetch,
    nowMs?: number,
  ): Promise<ProviderCheckinResult>;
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

export function bizDateIn(timeZone: string, nowMs: number = Date.now()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(nowMs));
  } catch {
    return new Date(nowMs).toISOString().slice(0, 10);
  }
}

export function providerFamilyOf(id: ProviderId): ProviderFamily {
  if (id.startsWith('workbuddy')) return 'workbuddy';
  if (id.startsWith('trae')) return 'trae';
  return 'qoder';
}

export function providerRegionOf(id: ProviderId): ProviderRegion {
  if (id === 'workbuddy-intl') return 'global';
  if (id.endsWith('-global')) return 'global';
  return 'cn';
}

export function accountRegionToken(id: ProviderId): string {
  if (id === 'workbuddy-intl') return 'intl';
  return providerRegionOf(id);
}

export function accountKeyForProvider(id: ProviderId, accountId = 'default'): string {
  const suffix = accountId || 'default';
  return `${providerFamilyOf(id)}:${accountRegionToken(id)}:${suffix}`;
}

export function providerLabel(id: ProviderId): string {
  switch (id) {
    case 'workbuddy-cn':
      return 'WorkBuddy CN';
    case 'workbuddy-intl':
      return 'WorkBuddy INTL';
    case 'trae-cn':
      return 'Trae CN';
    case 'trae-global':
      return 'Trae Global';
    case 'qoder-cn':
      return 'Qoder CN';
    case 'qoder-global':
      return 'Qoder Global';
    default:
      return String(id);
  }
}

export function providerCapabilities(id: ProviderId): ProviderCapabilities {
  if (id.startsWith('workbuddy')) {
    return { supportsQuota: true, supportsCheckin: true, routable: true, engineKind: 'cli' };
  }
  // Trae/Qoder execute via the headless CLI driver (`runQoderTraeTask`), so they
  // are routable CLI engines as well as quota/check-in sources.
  return { supportsQuota: true, supportsCheckin: true, routable: true, engineKind: 'cli' };
}

/** Canonicalize user/API input (`trae`, `wb-cn`, `qoder:global`, account keys) to a ProviderId. */
export function parseProviderId(raw: unknown): ProviderId | null {
  if (typeof raw !== 'string') return null;
  const token = raw.trim().toLowerCase();
  if (!token) return null;
  if (token.includes(':')) {
    const parts = token.split(':').map((p) => p.trim());
    if (parts.length >= 2) {
      const family = parts[0];
      const region = parts[1];
      if (family === 'workbuddy' || family === 'wb') {
        if (region === 'cn' || region === 'default' || region === 'active')
          return 'workbuddy-cn';
        if (region === 'intl' || region === 'global' || region === 'external')
          return 'workbuddy-intl';
      }
      if (family === 'trae' || family === 'trae_work' || family === 'trae-work') {
        if (region === 'cn' || region === 'default') return 'trae-cn';
        if (region === 'global' || region === 'intl' || region === 'intl' || region === 'en')
          return 'trae-global';
      }
      if (family === 'qoder') {
        if (region === 'cn' || region === 'default') return 'qoder-cn';
        if (region === 'global' || region === 'intl') return 'qoder-global';
      }
    }
  }
  switch (token) {
    case 'workbuddy':
    case 'workbuddy-cn':
    case 'workbuddy_cn':
    case 'wb-cn':
    case 'workbuddy_cli':
      return 'workbuddy-cn';
    case 'workbuddy-intl':
    case 'workbuddy_intl':
    case 'wb-intl':
      return 'workbuddy-intl';
    case 'trae':
    case 'trae-cn':
    case 'trae_cn':
    case 'trae-work':
    case 'trae_work':
      return 'trae-cn';
    case 'trae-global':
    case 'trae_global':
    case 'trae-intl':
    case 'trae_intl':
      return 'trae-global';
    case 'qoder':
    case 'qoder-cn':
    case 'qoder_cn':
      return 'qoder-cn';
    case 'qoder-global':
    case 'qoder_global':
    case 'qoder-intl':
    case 'qoder_intl':
      return 'qoder-global';
    default:
      return null;
  }
}

export class ProviderRegistry {
  private readonly drivers = new Map<ProviderId, QuotaCheckinDriver>();
  private readonly credentialAdapters = new Map<ProviderId, CredentialAdapter>();

  registerDriver(driver: QuotaCheckinDriver): this {
    this.drivers.set(driver.id, driver);
    return this;
  }

  registerCredentialAdapter(adapter: CredentialAdapter): this {
    this.credentialAdapters.set(adapter.providerId, adapter);
    return this;
  }

  getDriver(id: unknown): QuotaCheckinDriver | null {
    const pid = typeof id === 'string' && (PROVIDER_IDS as readonly string[]).includes(id)
      ? (id as ProviderId)
      : parseProviderId(id);
    return pid ? this.drivers.get(pid) ?? null : null;
  }

  getCredentialAdapter(id: unknown): CredentialAdapter | null {
    const pid = typeof id === 'string' && (PROVIDER_IDS as readonly string[]).includes(id)
      ? (id as ProviderId)
      : parseProviderId(id);
    return pid ? this.credentialAdapters.get(pid) ?? null : null;
  }

  getCapabilities(id: unknown): ProviderCapabilities | null {
    const driver = this.getDriver(id);
    if (driver) return driver.capabilities;
    const pid =
      typeof id === 'string' && (PROVIDER_IDS as readonly string[]).includes(id)
        ? (id as ProviderId)
        : parseProviderId(id);
    return pid ? providerCapabilities(pid) : null;
  }

  listDrivers(): QuotaCheckinDriver[] {
    return [...this.drivers.values()];
  }

  listCredentialAdapters(): CredentialAdapter[] {
    return [...this.credentialAdapters.values()];
  }
}
