"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.handleAgyOfficialRoutes = handleAgyOfficialRoutes;
exports.handleAgyOfficialPostRoutes = handleAgyOfficialPostRoutes;
/**
 * HTTP routes for `Agy Official` (`/_hub/agy-official/*`).
 *
 * Manages default-disabled state, on-demand dynamic official model discovery
 * (zero background polling), dual-condition advisory ticket issuance,
 * minimal-brief enforcement, and emergency stop / grant revocation.
 */
const routeContext_1 = require("./routeContext");
const agyOfficialCatalog_1 = require("../agyOfficialCatalog");
const agyOfficialCoordinator_1 = require("../agyOfficialCoordinator");
const loopDeadlockDetector_1 = require("../loopDeadlockDetector");
function handleAgyOfficialRoutes(ctx) {
    const { method, pathname, res } = ctx;
    if (method === 'GET' && pathname === '/_hub/agy-official/status') {
        (0, routeContext_1.sendJson)(res, 200, {
            ok: true,
            ...agyOfficialCoordinator_1.sharedAgyOfficialCoordinator.getStatusSnapshot(),
        });
        return true;
    }
    if (method === 'GET' && pathname === '/_hub/agy-official/parity') {
        const statusSnap = agyOfficialCoordinator_1.sharedAgyOfficialCoordinator.getStatusSnapshot();
        (0, routeContext_1.sendJson)(res, 200, {
            ok: true,
            parity: statusSnap.accountParity,
            cliLifecycle: statusSnap.cliLifecycle,
        });
        return true;
    }
    return false;
}
async function handleAgyOfficialPostRoutes(ctx, body) {
    const { pathname, res } = ctx;
    if (pathname === '/_hub/agy-official/toggle') {
        const enabled = Boolean(body.enabled);
        const settings = agyOfficialCoordinator_1.sharedAgyOfficialCoordinator.setEnabled(enabled);
        (0, routeContext_1.sendJson)(res, 200, { ok: true, settings });
        return true;
    }
    if (pathname === '/_hub/agy-official/models/refresh') {
        if (Array.isArray(body.models)) {
            const catalog = agyOfficialCatalog_1.sharedAgyOfficialCatalog.ingestRuntimeSnapshot(body.models);
            (0, routeContext_1.sendJson)(res, 200, { ok: true, catalog });
            return true;
        }
        const catalog = await agyOfficialCatalog_1.sharedAgyOfficialCatalog.refresh({ force: true });
        (0, routeContext_1.sendJson)(res, 200, { ok: true, catalog });
        return true;
    }
    if (pathname === '/_hub/agy-official/config') {
        const settings = agyOfficialCoordinator_1.sharedAgyOfficialCoordinator.updateSettings({
            ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
            ...(body.selectionMode === 'auto_highest' || body.selectionMode === 'pinned'
                ? { selectionMode: body.selectionMode }
                : {}),
            ...(typeof body.pinnedModelSlug === 'string' ? { pinnedModelSlug: body.pinnedModelSlug } : {}),
            ...(typeof body.maxInputTokens === 'number' ? { maxInputTokens: body.maxInputTokens } : {}),
            ...(typeof body.maxPerCommand === 'number' ? { maxPerCommand: body.maxPerCommand } : {}),
            ...(typeof body.maxPerSession === 'number' ? { maxPerSession: body.maxPerSession } : {}),
            ...(typeof body.maxPerDay === 'number' ? { maxPerDay: body.maxPerDay } : {}),
            ...(typeof body.cooldownMinutes === 'number' ? { cooldownMinutes: body.cooldownMinutes } : {}),
        });
        (0, routeContext_1.sendJson)(res, 200, { ok: true, settings });
        return true;
    }
    if (pathname === '/_hub/agy-official/grant/revoke') {
        if (body.clearEmergencyStop === true) {
            agyOfficialCoordinator_1.sharedAgyOfficialCoordinator.clearEmergencyStop();
        }
        else {
            agyOfficialCoordinator_1.sharedAgyOfficialCoordinator.revokeActiveGrantAndStop({
                emergencyStop: body.emergencyStop === true,
            });
        }
        (0, routeContext_1.sendJson)(res, 200, { ok: true, status: agyOfficialCoordinator_1.sharedAgyOfficialCoordinator.getStatusSnapshot() });
        return true;
    }
    if (pathname === '/_hub/agy-official/advisory/record-attempt') {
        const sessionId = String(body.sessionId || 'default').trim();
        const attemptId = String(body.attemptId || `att_${Date.now()}`).trim();
        const worker = String(body.worker || 'unknown').trim();
        const record = loopDeadlockDetector_1.sharedLoopDeadlockDetector.recordAttempt({
            attemptId,
            sessionId,
            ...(typeof body.taskId === 'string' ? { taskId: body.taskId } : {}),
            worker,
            deliveredFaithfully: body.deliveredFaithfully !== false,
            ...(typeof body.errorCodeOrReason === 'string' ? { errorCodeOrReason: body.errorCodeOrReason } : {}),
            ...(typeof body.verifyErrorText === 'string' ? { verifyErrorText: body.verifyErrorText } : {}),
            ...(typeof body.diffHash === 'string' ? { diffHash: body.diffHash } : {}),
            ...(typeof body.summary === 'string' ? { summary: body.summary } : {}),
        });
        (0, routeContext_1.sendJson)(res, 200, { ok: true, record });
        return true;
    }
    if (pathname === '/_hub/agy-official/advisory/request') {
        const sessionId = String(body.sessionId || 'default').trim();
        const trigger = String(body.trigger || '');
        const result = await agyOfficialCoordinator_1.sharedAgyOfficialCoordinator.requestAdvisoryTicket({
            sessionId,
            ...(typeof body.commandId === 'string' ? { commandId: body.commandId } : {}),
            trigger,
            ...(typeof body.userAuthorizationQuote === 'string'
                ? { userAuthorizationQuote: body.userAuthorizationQuote }
                : {}),
            ...(Array.isArray(body.requiredAttemptIds)
                ? { requiredAttemptIds: body.requiredAttemptIds.filter((x) => typeof x === 'string') }
                : {}),
            brief: body.brief,
            allowCatalogRefresh: body.allowCatalogRefresh !== false,
        });
        (0, routeContext_1.sendJson)(res, result.status, result);
        return true;
    }
    if (pathname === '/_hub/agy-official/advisory/settle') {
        const ticketId = String(body.ticketId || '').trim();
        const outcome = typeof body.outcome === 'string' ? body.outcome.trim().toLowerCase() : '';
        const isFailed = body.status === 'failed' ||
            outcome === 'error' ||
            outcome === 'aborted' ||
            outcome === 'rate_limited';
        const status = isFailed ? 'failed' : 'completed';
        const rateLimitedOrForbidden = body.rateLimitedOrForbidden === true || outcome === 'rate_limited';
        const errorText = typeof body.error === 'string' && body.error.trim()
            ? body.error
            : isFailed && typeof body.summary === 'string' && body.summary.trim()
                ? body.summary
                : undefined;
        const settled = agyOfficialCoordinator_1.sharedAgyOfficialCoordinator.settleTicket(ticketId, {
            status,
            ...(typeof body.actualInputTokens === 'number' ? { actualInputTokens: body.actualInputTokens } : {}),
            ...(typeof body.actualOutputTokens === 'number' ? { actualOutputTokens: body.actualOutputTokens } : {}),
            rateLimitedOrForbidden,
            ...(errorText ? { error: errorText } : {}),
        });
        (0, routeContext_1.sendJson)(res, settled.ok ? 200 : 404, settled);
        return true;
    }
    if (pathname === '/_hub/agy-official/parity/check') {
        const resCheck = await agyOfficialCoordinator_1.sharedAgyOfficialCoordinator.checkAccountParity({
            binPath: typeof body.binPath === 'string' ? body.binPath : undefined,
        });
        (0, routeContext_1.sendJson)(res, resCheck.ok ? 200 : 409, {
            ok: resCheck.ok,
            code: resCheck.code,
            appMasked: resCheck.appMasked,
            cliMasked: resCheck.cliMasked,
            switchedFrom: resCheck.switchedFrom,
            detail: resCheck.detail,
            checkedAt: resCheck.checkedAt,
            snapshot: agyOfficialCoordinator_1.sharedAgyOfficialCoordinator.getStatusSnapshot().accountParity,
        });
        return true;
    }
    if (pathname === '/_hub/agy-official/cli/stop') {
        const stopRes = await agyOfficialCoordinator_1.sharedAgyOfficialCoordinator.stopCliProcesses({
            binPath: typeof body.binPath === 'string' ? body.binPath : undefined,
        });
        (0, routeContext_1.sendJson)(res, 200, { ok: true, ...stopRes });
        return true;
    }
    if (pathname === '/_hub/agy-official/advisory/run-cli') {
        const ticketId = String(body.ticketId || '');
        const cwd = String(body.cwd || process.cwd());
        const runRes = await agyOfficialCoordinator_1.sharedAgyOfficialCoordinator.executeAdvisoryViaCli({
            ticketId,
            cwd,
            ...(typeof body.binPath === 'string' ? { binPath: body.binPath } : {}),
            ...(typeof body.timeoutMs === 'number' ? { timeoutMs: body.timeoutMs } : {}),
            ...(typeof body.startupTimeoutMs === 'number' ? { startupTimeoutMs: body.startupTimeoutMs } : {}),
        });
        const status = runRes.ok
            ? 200
            : runRes.code === 'AGY_TICKET_INVALID'
                ? 400
                : runRes.code && runRes.code.startsWith('AGY_') && runRes.code.includes('ACCOUNT')
                    ? 409
                    : 502;
        (0, routeContext_1.sendJson)(res, status, runRes);
        return true;
    }
    return false;
}
//# sourceMappingURL=agyOfficialRoutes.js.map