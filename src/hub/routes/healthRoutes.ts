/**
 * Health, diagnostics, harness control, telemetry and SSE event routes.
 */

import * as http from 'node:http';
import { normalizeHarnessPathname, readHarnessConfig } from '../harnessConfig';
import { NativeQuotaLedger, budgetFromHarnessConfig, defaultNativeLedgerPath } from '../nativeQuotaLedger';
import { executeNativeSubagent, type NativeRunRequest } from '../nativeSubagentExecutor';
import type { AnalyticsRange, HubFlashEvent, HubPublicSnapshot, SessionArchitecturePatch, SessionRoutingPatch } from '../types';
import {
  createHudVisualStateTracker,
  deriveHudVisualTelemetry,
  type HudVisualSignals,
  type HudVisualStateTracker,
  type HudVisualTelemetry,
} from '../hudVisualState';
import { buildHubHealthReport } from '../autoTune';
import { sharedNodeCircuitBreaker } from '../state/circuitBreaker';
import { sharedPromptCacheTracker } from '../quota/cacheMetrics';
import { sharedAdaptiveRateLimiter } from '../quota/rateLimit';
import { evaluateReadinessAlerts } from '../observability/readinessAlerts';
import { buildPoolCoverageReport } from '../discovery/poolAuditor';
import { ALL_FREE_PROVIDER_BLUEPRINTS } from '../freeProviderCatalog';
import {
  buildFailureDiagnosticsReport,
  evaluateProviderPreflight,
} from '../providerAvailability';
import {
  createDefaultCompactionConfig,
  sanitizeZeroBodyPayload,
  type ContextCompactionConfig,
  type ContextMessage,
} from '../contextCompactor';

import {
  ANALYTICS_RANGES,
  HEARTBEAT_MS,
  MAX_SSE_BUFFERED_BYTES,
  TELEMETRY_PHASES,
  VERIFY_NOTHING_CHANGED,
  enrichSnapshot,
  extractSessionIdFromRequest,
  getActiveWorkbuddySource,
  getAutoMode,
  getHarnessLedger,
  getOrchestratorService,
  harnessHubDir,
  isSameOriginLoopback,
  pickWorkbuddyDriver,
  pickWorkbuddyModelsManager,
  readJsonBody,
  resolveCompactionConfig,
  resolveWorkbuddyRequestSource,
  sendGroupSchedulerError,
  sendHtml,
  sendJson,
  sendOrchestratorRouteError,
  str,
  strArray,
  trackDelegatedChanges,
  verificationHeadline,
  withFailedVerification,
  workbuddySourceMeta,
} from './routeContext';
import type { HubRouteContext, HubRoutesOptions } from './routeContext';

export function handleHealthRoutes(ctx: HubRouteContext): boolean {
  const { req, res, options, url, pathname, method } = ctx;
  if (method === 'GET' && pathname === '/_hub/health') {
    sendJson(res, 200, { ok: true, instance: options.instance, version: 1, name: 'subject-harness', legacyName: 'antigravity-subagent-hub' });
    return true;
  }

  if (method === 'GET' && pathname === '/_hub/router-memory/snapshot') {
    const cfg = options.store.getConfigs();
    const state = options.store.getState();
    const snapshot = options.routerMemory
      ? options.routerMemory.getSnapshot({
          providers: cfg.providers.providers,
          disabledProviders: state.disabledProviders,
          modeLabel: state.architecture?.mode ?? 'orchestrator',
        })
      : { available: false, error: 'RouterMemoryMiddleware not initialized' };
    sendJson(res, 200, { ok: true, routerMemory: snapshot });
    return true;
  }

  if (method === 'GET' && pathname === '/_hub/health/report') {
    const state = options.store.getState();
    const report = buildHubHealthReport(state, options.store.getConfigs());
    const providerStats = readTelemetryProviderStats(options);
    sendJson(res, 200, {
      ok: true,
      ...report,
      circuitBreaker: sharedNodeCircuitBreaker.getSnapshot(),
      promptCache: sharedPromptCacheTracker.getSnapshot(),
      ...(providerStats ? { telemetry: { providerStats } } : {}),
      ...(options.cliAuthKeepalive
        ? {
            authHealth: options.cliAuthKeepalive.getAuthHealth(),
            authAlerts: options.cliAuthKeepalive.getActiveAuthAlerts(),
          }
        : {}),
      concurrencyHealth: {
        learnedCaps: state.providerConcurrencyCaps ?? {},
      },
    });
    return true;
  }

  if (method === 'POST' && pathname === '/_hub/providers/cli/reverify') {
    void (async () => {
      try {
        const providerId = url.searchParams.get('providerId') || undefined;
        const authHealth = options.cliAuthKeepalive
          ? await options.cliAuthKeepalive.reverify(providerId)
          : [];
        const authAlerts = options.cliAuthKeepalive
          ? options.cliAuthKeepalive.getActiveAuthAlerts()
          : [];
        options.broadcastState?.();
        sendJson(res, 200, { ok: true, authHealth, authAlerts });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
    return true;
  }

  if (method === 'GET' && pathname === '/_hub/resilience') {
    const now = options.now ? options.now() : Date.now();
    const circuitBreaker = sharedNodeCircuitBreaker.getSnapshot(now);
    const providerStats = options.telemetry?.getSnapshot()?.providerStats ?? {};
    const state = options.store.getState();
    const readiness = evaluateReadinessAlerts({
      state: {
        quotas: state.quotas,
        cooldowns: state.cooldowns,
        ...(Array.isArray(state.disabledProviders) ? { disabledProviders: state.disabledProviders } : {}),
      },
      circuitBreaker,
      providerTelemetry: providerStats as never,
      limiter: sharedAdaptiveRateLimiter,
      now,
    });
    // Lightweight pool coverage summary (Phase 4 / Track 4D). Pure + desensitized
    // (ids / labels / tiers / console URLs only); never blocks the route on failure.
    let poolCoverage: ReturnType<typeof buildPoolCoverageReport> | undefined;
    try {
      poolCoverage = buildPoolCoverageReport({
        providers: options.store.getConfigs()?.providers?.providers ?? [],
        state,
        blueprints: ALL_FREE_PROVIDER_BLUEPRINTS,
        now,
      });
    } catch {
      poolCoverage = undefined;
    }
    sendJson(res, 200, {
      ok: true,
      circuitBreaker,
      promptCache: sharedPromptCacheTracker.getSnapshot(),
      providerStats,
      readiness,
      ...(poolCoverage ? { poolCoverage } : {}),
    });
    return true;
  }

  if (method === 'GET' && pathname === '/_hub/diagnostics/failures') {
    const state = options.store.getState();
    const provider = url.searchParams.get('provider') || undefined;
    const taskId = url.searchParams.get('taskId') || url.searchParams.get('task_id') || undefined;
    const rawLimit = Number(url.searchParams.get('limit'));
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 10;
    const report = buildFailureDiagnosticsReport(state, state.tasks || [], { provider, taskId, limit });
    sendJson(res, 200, report);
    return true;
  }

  if (method === 'GET' && pathname === '/_hub/harness/status') {
    const cfg = readHarnessConfig(options.env ?? process.env);
    const ledger = getHarnessLedger(options);
    const limits = budgetFromHarnessConfig(cfg);
    sendJson(res, 200, {
      ok: true,
      name: 'subject-harness',
      legacyName: 'antigravity-subagent-hub',
      version: 'r46',
      ...ledger.getStatus(limits),
      config: {
        ...limits,
        nativeSubagentEnabled: cfg.nativeSubagentEnabled,
        nativeRoutingMode: cfg.nativeRoutingMode,
        nativeEscalationEnabled: cfg.nativeEscalationEnabled,
        nativeRequirePriorFailure: cfg.nativeRequirePriorFailure,
        nativeMinCheapAttempts: cfg.nativeMinCheapAttempts,
        nativeTryExternalMidBeforeNative: cfg.nativeTryExternalMidBeforeNative,
        nativeAllowedTier: cfg.nativeAllowedTier,
        bossStrictMode: cfg.bossStrictMode,
        bossAllowGeminiException: cfg.bossAllowGeminiException,
        turboEnabled: cfg.turboEnabled,
        turboScope: cfg.turboScope,
        turboMaxTtlMin: cfg.turboMaxTtlMin,
        turboRequireShadowSandbox: cfg.turboRequireShadowSandbox,
        turboRequireLocalConfirm: cfg.turboRequireLocalConfirm,
        agyBinPathConfigured: Boolean(cfg.agyBinPath),
        receiptSecretConfigured: Boolean(cfg.receiptSecret),
        receiptSecretSource: cfg.receiptSecretSource,
      },
      architecture: options.store.getState().architecture ?? null,
    });
    return true;
  }

  if ((method === 'POST' || method === 'DELETE') && pathname === '/_hub/harness/emergency-stop') {
    const reason = url.searchParams.get('reason') || '';
    const ledger = getHarnessLedger(options);
    const enabled = method === 'DELETE' ? false : true;
    const status = ledger.setEmergencyStop(enabled, reason);
    let advisorStop: unknown = null;
    const coordinator = options.advisorCoordinator;
    if (coordinator && enabled) {
      try {
        advisorStop = coordinator.emergencyStop(reason || undefined);
      } catch {
        /* best-effort cascade */
      }
    }
    sendJson(res, 200, { ok: true, ...status, emergencyStop: enabled, advisorStop });
    return true;
  }

  if (method === 'GET' && pathname === '/_hub/events') {
    handleEvents(req, res, options);
    return true;
  }
  return false;
}

export async function handleHealthPostRoutes(
  ctx: HubRouteContext,
  body: Record<string, unknown>,
): Promise<boolean | void> {
  const { req, res, options, url, pathname, method } = ctx;
        if (pathname === '/_hub/harness/native-run') {
          const cfg = readHarnessConfig(options.env ?? process.env);
          const rawReq = body as unknown as Partial<NativeRunRequest>;
          const taskId = str(rawReq.taskId) || `task_${Date.now()}`;
          const prompt = str(rawReq.prompt);
          const cwd = str(rawReq.cwd);
          if (!prompt || !cwd) {
            return sendJson(res, 400, { ok: false, error: 'prompt_and_cwd_required' });
          }
          const outcome = await executeNativeSubagent(
            {
              ...(rawReq as NativeRunRequest),
              taskId,
              prompt,
              cwd,
            },
            { hubDir: harnessHubDir(options), env: options.env ?? process.env },
          );
          return sendJson(res, outcome.dispatched ? (outcome.ok ? 200 : 502) : 409, {
            ...outcome,
            config: {
              nativeSubagentEnabled: cfg.nativeSubagentEnabled,
              nativeRoutingMode: cfg.nativeRoutingMode,
              nativeEscalationEnabled: cfg.nativeEscalationEnabled,
              bossStrictMode: cfg.bossStrictMode,
            },
          });
        }

        if (pathname === '/_hub/telemetry/report') {
          const phase = str(body.phase);
          const id = str(body.id);
          if (!phase || !TELEMETRY_PHASES.includes(phase)) {
            return sendJson(res, 400, { ok: false, error: 'invalid_phase' });
          }
          if (!id) return sendJson(res, 400, { ok: false, error: 'id_required' });
          options.onTelemetryReport?.(body);
          sendJson(res, 200, { ok: true });
          return;
        }

        if (pathname === '/_hub/resilience/reset') {
          const key = str(body.key) ?? str(body.nodeKey);
          sharedNodeCircuitBreaker.reset(key);
          const now = options.now ? options.now() : Date.now();
          return sendJson(res, 200, {
            ok: true,
            resetKey: key ?? 'all',
            circuitBreaker: sharedNodeCircuitBreaker.getSnapshot(now),
          });
        }

        if (pathname === '/_hub/router-memory/reset') {
          const subagentId = str(body.subagentId) ?? str(body.nodeKey);
          options.routerMemory?.resetSubagent(subagentId);
          return sendJson(res, 200, {
            ok: true,
            resetSubagentId: subagentId ?? 'all',
          });
        }
  return false;
}

/** Best-effort (optional) projection of live telemetry provider stats. */
function readTelemetryProviderStats(
  options: HubRoutesOptions,
): Record<string, unknown> | undefined {
  try {
    const telemetry = (
      options as unknown as {
        telemetry?: {
          getProviderStats?: () => Record<string, unknown>;
          getSnapshot?: () => { providerStats?: Record<string, unknown> };
        };
      }
    ).telemetry;
    if (!telemetry) return undefined;
    const direct = telemetry.getProviderStats?.();
    if (direct && typeof direct === 'object') return direct;
    const snap = telemetry.getSnapshot?.();
    return snap?.providerStats;
  } catch {
    return undefined;
  }
}

function handleEvents(req: http.IncomingMessage, res: http.ServerResponse, options: HubRoutesOptions): void {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-store',
    connection: 'keep-alive',
  });

  let closed = false;
  let unsubState: (() => void) | undefined;
  let unsubSchema: (() => void) | undefined;
  let unsubFlash: (() => void) | undefined;
  let unsubAuthAlert: (() => void) | undefined;
  let heartbeat: NodeJS.Timeout | undefined;
  let stateTimer: NodeJS.Timeout | undefined;
  let pendingStateSnapshot: HubPublicSnapshot | undefined;
  let lastStateSentAt = 0;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (heartbeat) clearInterval(heartbeat);
    if (stateTimer) clearTimeout(stateTimer);
    stateTimer = undefined;
    pendingStateSnapshot = undefined;
    unsubState?.();
    unsubAuthAlert?.();
    unsubSchema?.();
    unsubFlash?.();
  };

  // Backpressure guard: if the client is slow and the socket buffer exceeds the
  // cap, drop the connection rather than buffering unboundedly in memory.
  const overloaded = (): boolean => {
    if (res.writableEnded || res.destroyed) return true;
    if (res.writableLength > MAX_SSE_BUFFERED_BYTES) {
      cleanup();
      try {
        res.end();
      } catch {
        /* ignore */
      }
      try {
        res.destroy();
      } catch {
        /* ignore */
      }
      return true;
    }
    return false;
  };

  const write = (event: string, data: unknown): void => {
    if (closed || overloaded()) return;
    try {
      const ok = res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      if (!ok) overloaded();
    } catch {
      cleanup();
    }
  };

  const tracker = options.visualTracker ?? createHudVisualStateTracker({ now: options.now });
  const writeState = (snapshot: HubPublicSnapshot): void => {
    lastStateSentAt = Date.now();
    write('state', sanitizeZeroBodyPayload(enrichSnapshot(snapshot, options, tracker)));
  };
  const flushPendingState = (): void => {
    if (stateTimer) {
      clearTimeout(stateTimer);
      stateTimer = undefined;
    }
    if (closed) return;
    const next = pendingStateSnapshot;
    pendingStateSnapshot = undefined;
    if (next !== undefined) writeState(next);
  };
  // Coalesce bursty store commits (task logs/telemetry) into at most one enriched
  // SSE state event per window; only the latest snapshot is sent.
  const SSE_STATE_COALESCE_MS = 150;
  const scheduleState = (snapshot: HubPublicSnapshot): void => {
    if (closed) return;
    pendingStateSnapshot = snapshot;
    const elapsed = Date.now() - lastStateSentAt;
    if (elapsed >= SSE_STATE_COALESCE_MS) {
      flushPendingState();
      return;
    }
    if (stateTimer) return;
    stateTimer = setTimeout(flushPendingState, SSE_STATE_COALESCE_MS - elapsed);
    stateTimer.unref?.();
  };

  write('ready', { ok: true });
  if (closed) return;

  // Hydrate active CLI auth alerts immediately (unthrottled) and subscribe to edge updates.
  if (options.cliAuthKeepalive) {
    const activeAlerts = options.cliAuthKeepalive.getActiveAuthAlerts();
    if (activeAlerts.length > 0) {
      write('auth_alert', sanitizeZeroBodyPayload({ alerts: activeAlerts, hydrated: true }));
    }
    unsubAuthAlert = options.cliAuthKeepalive.onAlert((event) => {
      write(
        'auth_alert',
        sanitizeZeroBodyPayload({
          event,
          alerts: options.cliAuthKeepalive?.getActiveAuthAlerts() ?? [],
        }),
      );
    });
  }

  const initialSnapshot = options.store.getPublicSnapshot(options.getDeepseekStats?.());
  writeState(initialSnapshot);
  unsubState = options.store.onStateChange((snapshot: HubPublicSnapshot) => scheduleState(snapshot));
  unsubSchema = options.store.onSchemaDirty((reason: string) => {
    // Keep schema ordering deterministic relative to any buffered state event.
    flushPendingState();
    write('schema_dirty', sanitizeZeroBodyPayload({ reason }));
  });
  unsubFlash = options.store.onFlash((event: HubFlashEvent) =>
    write('flash', sanitizeZeroBodyPayload(event)),
  );

  heartbeat = setInterval(() => {
    if (closed || overloaded()) return;
    try {
      const ok = res.write(': heartbeat\n\n');
      if (!ok) overloaded();
    } catch {
      cleanup();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref?.();

  req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);
}
