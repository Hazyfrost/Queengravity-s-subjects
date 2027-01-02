"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.projectProviderCheckins = projectProviderCheckins;
exports.projectProviderAccounts = projectProviderAccounts;
exports.buildProviderCheckinSnapshot = buildProviderCheckinSnapshot;
const types_1 = require("./types");
function projectProviderCheckins(scheduler, registry) {
    const providerCheckins = {};
    for (const rec of scheduler.getRecords()) {
        const driver = registry?.getDriver(rec.providerId) ?? null;
        const adapter = registry?.getCredentialAdapter(rec.providerId) ?? null;
        const accountId = rec.accountKey?.split(':')[2] || 'default';
        const profileId = typeof scheduler
            .profileIdForAccount === 'function'
            ? scheduler
                .profileIdForAccount(rec.providerId, accountId)
            : undefined;
        let mtime = null;
        try {
            const rawMtime = adapter?.getCredentialMtimeMs(profileId);
            mtime = typeof rawMtime === 'number' && Number.isFinite(rawMtime) ? rawMtime : null;
        }
        catch {
            mtime = null;
        }
        const mtimePresent = mtime !== null;
        let statusKnown = false;
        let credentialStatus = null;
        try {
            if (typeof adapter?.getCredentialStatus === 'function') {
                const candidate = adapter.getCredentialStatus(profileId);
                if (candidate && typeof candidate.status === 'string') {
                    credentialStatus = candidate;
                    statusKnown = true;
                }
            }
        }
        catch {
            statusKnown = false;
        }
        let loggedIn = false;
        let loginStatus = 'missing';
        let credentialPresent = false;
        if (statusKnown && credentialStatus) {
            credentialPresent = credentialStatus.status !== 'missing';
            loggedIn = credentialStatus.loggedIn === true && credentialStatus.status === 'logged_in';
            loginStatus = credentialStatus.status;
        }
        else {
            credentialPresent = mtimePresent;
            loggedIn = mtimePresent;
            loginStatus = mtimePresent ? 'logged_in' : 'missing';
        }
        if (loginStatus === 'expired' || loginStatus === 'invalid') {
            // Explicit expired/invalid file state is never overridden by scheduler records.
            loggedIn = false;
        }
        else if (rec.status === 'auth_required') {
            // Decouple HTTP check-in 401/403 from CLI task routing: never overwrite a
            // locally verified `logged_in` credential into `expired`.
            if (!loggedIn && !credentialPresent) {
                loginStatus = 'missing';
            }
        }
        else if (rec.status === 'signed' || rec.status === 'already_signed') {
            if (credentialPresent) {
                loggedIn = true;
                loginStatus = 'logged_in';
            }
        }
        const capabilities = driver?.capabilities ?? (0, types_1.providerCapabilities)(rec.providerId);
        providerCheckins[rec.providerId] = {
            providerId: rec.providerId,
            accountKey: rec.accountKey,
            provider: (0, types_1.providerFamilyOf)(rec.providerId),
            region: (0, types_1.providerRegionOf)(rec.providerId),
            label: (0, types_1.providerLabel)(rec.providerId),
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
function projectProviderAccounts(store) {
    const projection = {};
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
function buildProviderCheckinSnapshot(deps) {
    return {
        ...(deps.providerCheckinScheduler
            ? { providerCheckins: projectProviderCheckins(deps.providerCheckinScheduler, deps.providerRegistry) }
            : {}),
        ...(deps.providerAccounts ? { providerAccounts: projectProviderAccounts(deps.providerAccounts) } : {}),
    };
}
//# sourceMappingURL=providerCheckinSnapshot.js.map