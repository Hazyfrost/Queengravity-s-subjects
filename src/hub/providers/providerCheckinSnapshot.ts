/**
 * Shared sanitized projection of provider check-in records and account slots
 * for both runtime `getPublicSnapshot` and HTTP/SSE `enrichSnapshot`.
 */
import type { HubPublicSnapshot } from '../types';
import type { ProviderAccountStore } from './accounts';
import type { ProviderCheckinScheduler } from './providerCheckinScheduler';
import {
  providerCapabilities,
  providerFamilyOf,
  providerLabel,
  providerRegionOf,
  type CredentialLoginStatus,
  type CredentialStatus,
  type ProviderRegistry,
} from './types';

export interface ProviderCheckinSnapshotDeps {
  providerCheckinScheduler?: ProviderCheckinScheduler;
  providerRegistry?: ProviderRegistry;
  providerAccounts?: ProviderAccountStore;
}

export function projectProviderCheckins(
  scheduler: ProviderCheckinScheduler,
  registry?: ProviderRegistry,
): NonNullable<HubPublicSnapshot['providerCheckins']> {
  const providerCheckins: NonNullable<HubPublicSnapshot['providerCheckins']> = {};
  for (const rec of scheduler.getRecords()) {
    const driver = registry?.getDriver(rec.providerId) ?? null;
    const adapter = registry?.getCredentialAdapter(rec.providerId) ?? null;
    const accountId = rec.accountKey?.split(':')[2] || 'default';
    const profileId =
      typeof (scheduler as unknown as { profileIdForAccount?: (pid: typeof rec.providerId, aid?: string) => string | undefined })
        .profileIdForAccount === 'function'
        ? (scheduler as unknown as { profileIdForAccount: (pid: typeof rec.providerId, aid?: string) => string | undefined })
            .profileIdForAccount(rec.providerId, accountId)
        : undefined;
    let mtime: number | null = null;
    try {
      const rawMtime = adapter?.getCredentialMtimeMs(profileId);
      mtime = typeof rawMtime === 'number' && Number.isFinite(rawMtime) ? rawMtime : null;
    } catch {
      mtime = null;
    }
    const mtimePresent = mtime !== null;
    let statusKnown = false;
    let credentialStatus: CredentialStatus | null = null;
    try {
      if (typeof adapter?.getCredentialStatus === 'function') {
        const candidate = adapter.getCredentialStatus(profileId);
        if (candidate && typeof candidate.status === 'string') {
          credentialStatus = candidate;
          statusKnown = true;
        }
      }
    } catch {
      statusKnown = false;
    }
    let loggedIn = false;
    let loginStatus: CredentialLoginStatus | 'unverified' = 'missing';
    let credentialPresent = false;
    if (statusKnown && credentialStatus) {
      credentialPresent = credentialStatus.status !== 'missing';
      loggedIn = credentialStatus.loggedIn === true && credentialStatus.status === 'logged_in';
      loginStatus = credentialStatus.status;
    } else {
      credentialPresent = mtimePresent;
      loggedIn = mtimePresent;
      loginStatus = mtimePresent ? 'logged_in' : 'missing';
    }
    if (loginStatus === 'expired' || loginStatus === 'invalid') {
      // Explicit expired/invalid file state is never overridden by scheduler records.
      loggedIn = false;
    } else if (rec.status === 'auth_required') {
      // Decouple HTTP check-in 401/403 from CLI task routing: never overwrite a
      // locally verified `logged_in` credential into `expired`.
      if (!loggedIn && !credentialPresent) {
        loginStatus = 'missing';
      }
    } else if (rec.status === 'signed' || rec.status === 'already_signed') {
      if (credentialPresent) {
        loggedIn = true;
        loginStatus = 'logged_in';
      }
    }
    const capabilities = driver?.capabilities ?? providerCapabilities(rec.providerId);
    providerCheckins[rec.providerId] = {
      providerId: rec.providerId,
      accountKey: rec.accountKey,
      provider: providerFamilyOf(rec.providerId),
      region: providerRegionOf(rec.providerId),
      label: providerLabel(rec.providerId),
      loggedIn,
      loginStatus,
      routable: capabilities.routable,
      capabilities,
      lastBizDate: rec.lastBizDate,
      status: rec.status,
      lastAttemptAt: rec.lastAttemptAt,
      nextRetryAt: rec.nextRetryAt,
      retryCountToday: rec.retryCountToday,
      lastErrorCode: rec.lastErrorCode,
      running: scheduler.isRunning(rec.providerId),
      quota: rec.quota ? { ...rec.quota } : null,
    };
  }
  return providerCheckins;
}

export function projectProviderAccounts(
  store: ProviderAccountStore,
): NonNullable<HubPublicSnapshot['providerAccounts']> {
  const projection: NonNullable<HubPublicSnapshot['providerAccounts']> = {};
  for (const account of store.listAccounts()) {
    const group = projection[account.providerId] ?? (projection[account.providerId] = []);
    const activeKey = store.getActiveAccount(account.providerId)?.accountKey;
    group.push({
      accountKey: account.accountKey,
      providerId: account.providerId,
      accountId: account.accountId,
      label: account.label,
      active: account.accountKey === activeKey,
    });
  }
  return projection;
}

/** Build both projections from the shared runtime dependencies. */
export function buildProviderCheckinSnapshot(deps: ProviderCheckinSnapshotDeps): {
  providerCheckins?: NonNullable<HubPublicSnapshot['providerCheckins']>;
  providerAccounts?: NonNullable<HubPublicSnapshot['providerAccounts']>;
} {
  return {
    ...(deps.providerCheckinScheduler
      ? { providerCheckins: projectProviderCheckins(deps.providerCheckinScheduler, deps.providerRegistry) }
      : {}),
    ...(deps.providerAccounts ? { providerAccounts: projectProviderAccounts(deps.providerAccounts) } : {}),
  };
}
