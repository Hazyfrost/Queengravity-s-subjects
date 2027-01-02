/**
 * HTTP routes for `Agy Official` (`/_hub/agy-official/*`).
 *
 * Manages default-disabled state, on-demand dynamic official model discovery
 * (zero background polling), dual-condition advisory ticket issuance,
 * minimal-brief enforcement, and emergency stop / grant revocation.
 */
import { sendJson, type HubRouteContext } from './routeContext';
import { sharedAgyOfficialCatalog } from '../agyOfficialCatalog';
import {
  sharedAgyOfficialCoordinator,
  type AgyOfficialTrigger,
} from '../agyOfficialCoordinator';
import { sharedLoopDeadlockDetector } from '../loopDeadlockDetector';
import type { EscalationBriefV1 } from '../agyOfficialBrief';

export function handleAgyOfficialRoutes(ctx: HubRouteContext): boolean {
  const { method, pathname, res } = ctx;
  if (method === 'GET' && pathname === '/_hub/agy-official/status') {
    sendJson(res, 200, {
      ok: true,
      ...sharedAgyOfficialCoordinator.getStatusSnapshot(),
    });
    return true;
  }
  if (method === 'GET' && pathname === '/_hub/agy-official/parity') {
    const statusSnap = sharedAgyOfficialCoordinator.getStatusSnapshot();
    sendJson(res, 200, {
      ok: true,
      parity: statusSnap.accountParity,
      cliLifecycle: statusSnap.cliLifecycle,
    });
    return true;
  }
  return false;
}

export async function handleAgyOfficialPostRoutes(
  ctx: HubRouteContext,
  body: Record<string, unknown>,
): Promise<boolean> {
  const { pathname, res } = ctx;

  if (pathname === '/_hub/agy-official/toggle') {
    const enabled = Boolean(body.enabled);
    const settings = sharedAgyOfficialCoordinator.setEnabled(enabled);
    sendJson(res, 200, { ok: true, settings });
    return true;
  }

  if (pathname === '/_hub/agy-official/models/refresh') {
    if (Array.isArray(body.models)) {
      const catalog = sharedAgyOfficialCatalog.ingestRuntimeSnapshot(
        body.models as Array<{ slug: string; displayName?: string; tier?: 'pro' | 'flash' | 'flash_lite' }>,
      );
      sendJson(res, 200, { ok: true, catalog });
      return true;
    }
    const catalog = await sharedAgyOfficialCatalog.refresh({ force: true });
    sendJson(res, 200, { ok: true, catalog });
    return true;
  }

  if (pathname === '/_hub/agy-official/config') {
    const settings = sharedAgyOfficialCoordinator.updateSettings({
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
    sendJson(res, 200, { ok: true, settings });
    return true;
  }

  if (pathname === '/_hub/agy-official/grant/revoke') {
    if (body.clearEmergencyStop === true) {
      sharedAgyOfficialCoordinator.clearEmergencyStop();
    } else {
      sharedAgyOfficialCoordinator.revokeActiveGrantAndStop({
        emergencyStop: body.emergencyStop === true,
      });
    }
    sendJson(res, 200, { ok: true, status: sharedAgyOfficialCoordinator.getStatusSnapshot() });
    return true;
  }

  if (pathname === '/_hub/agy-official/advisory/record-attempt') {
    const sessionId = String(body.sessionId || 'default').trim();
    const attemptId = String(body.attemptId || `att_${Date.now()}`).trim();
    const worker = String(body.worker || 'unknown').trim();
    const record = sharedLoopDeadlockDetector.recordAttempt({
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
    sendJson(res, 200, { ok: true, record });
    return true;
  }

  if (pathname === '/_hub/agy-official/advisory/request') {
    const sessionId = String(body.sessionId || 'default').trim();
    const trigger = String(body.trigger || '') as AgyOfficialTrigger;
    const result = await sharedAgyOfficialCoordinator.requestAdvisoryTicket({
      sessionId,
      ...(typeof body.commandId === 'string' ? { commandId: body.commandId } : {}),
      trigger,
      ...(typeof body.userAuthorizationQuote === 'string'
        ? { userAuthorizationQuote: body.userAuthorizationQuote }
        : {}),
      ...(Array.isArray(body.requiredAttemptIds)
        ? { requiredAttemptIds: body.requiredAttemptIds.filter((x): x is string => typeof x === 'string') }
        : {}),
      brief: body.brief as EscalationBriefV1,
      allowCatalogRefresh: body.allowCatalogRefresh !== false,
    });
    sendJson(res, result.status, result);
    return true;
  }

  if (pathname === '/_hub/agy-official/advisory/settle') {
    const ticketId = String(body.ticketId || '').trim();
    const outcome = typeof body.outcome === 'string' ? body.outcome.trim().toLowerCase() : '';
    const isFailed =
      body.status === 'failed' ||
      outcome === 'error' ||
      outcome === 'aborted' ||
      outcome === 'rate_limited';
    const status = isFailed ? 'failed' : 'completed';
    const rateLimitedOrForbidden =
      body.rateLimitedOrForbidden === true || outcome === 'rate_limited';
    const errorText =
      typeof body.error === 'string' && body.error.trim()
        ? body.error
        : isFailed && typeof body.summary === 'string' && body.summary.trim()
          ? body.summary
          : undefined;
    const settled = sharedAgyOfficialCoordinator.settleTicket(ticketId, {
      status,
      ...(typeof body.actualInputTokens === 'number' ? { actualInputTokens: body.actualInputTokens } : {}),
      ...(typeof body.actualOutputTokens === 'number' ? { actualOutputTokens: body.actualOutputTokens } : {}),
      rateLimitedOrForbidden,
      ...(errorText ? { error: errorText } : {}),
    });
    sendJson(res, settled.ok ? 200 : 404, settled);
    return true;
  }

  if (pathname === '/_hub/agy-official/parity/check') {
    const resCheck = await sharedAgyOfficialCoordinator.checkAccountParity({
      binPath: typeof body.binPath === 'string' ? body.binPath : undefined,
    });
    sendJson(res, resCheck.ok ? 200 : 409, {
      ok: resCheck.ok,
      code: resCheck.code,
      appMasked: resCheck.appMasked,
      cliMasked: resCheck.cliMasked,
      switchedFrom: resCheck.switchedFrom,
      detail: resCheck.detail,
      checkedAt: resCheck.checkedAt,
      snapshot: sharedAgyOfficialCoordinator.getStatusSnapshot().accountParity,
    });
    return true;
  }

  if (pathname === '/_hub/agy-official/cli/stop') {
    const stopRes = await sharedAgyOfficialCoordinator.stopCliProcesses({
      binPath: typeof body.binPath === 'string' ? body.binPath : undefined,
    });
    sendJson(res, 200, { ok: true, ...stopRes });
    return true;
  }

  if (pathname === '/_hub/agy-official/advisory/run-cli') {
    const ticketId = String(body.ticketId || '');
    const cwd = String(body.cwd || process.cwd());
    const runRes = await sharedAgyOfficialCoordinator.executeAdvisoryViaCli({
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
    sendJson(res, status, runRes);
    return true;
  }

  return false;
}
