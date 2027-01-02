"use strict";
/**
 * Health, diagnostics, harness control, telemetry and SSE event routes.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.handleHealthRoutes = handleHealthRoutes;
exports.handleHealthPostRoutes = handleHealthPostRoutes;
const harnessConfig_1 = require("../harnessConfig");
const nativeQuotaLedger_1 = require("../nativeQuotaLedger");
const nativeSubagentExecutor_1 = require("../nativeSubagentExecutor");
const hudVisualState_1 = require("../hudVisualState");
const autoTune_1 = require("../autoTune");
const circuitBreaker_1 = require("../state/circuitBreaker");
const cacheMetrics_1 = require("../quota/cacheMetrics");
const rateLimit_1 = require("../quota/rateLimit");
const readinessAlerts_1 = require("../observability/readinessAlerts");
const poolAuditor_1 = require("../discovery/poolAuditor");
const freeProviderCatalog_1 = require("../freeProviderCatalog");
const providerAvailability_1 = require("../providerAvailability");
const contextCompactor_1 = require("../contextCompactor");
const routeContext_1 = require("./routeContext");
function handleHealthRoutes(ctx) {
    const { req, res, options, url, pathname, method } = ctx;
    if (method === 'GET' && pathname === '/_hub/health') {
        (0, routeContext_1.sendJson)(res, 200, { ok: true, instance: options.instance, version: 1, name: 'subject-harness', legacyName: 'antigravity-subagent-hub' });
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
        (0, routeContext_1.sendJson)(res, 200, { ok: true, routerMemory: snapshot });
        return true;
    }
    if (method === 'GET' && pathname === '/_hub/health/report') {
        const state = options.store.getState();
        const report = (0, autoTune_1.buildHubHealthReport)(state, options.store.getConfigs());
        const providerStats = readTelemetryProviderStats(options);
        (0, routeContext_1.sendJson)(res, 200, {
            ok: true,
            ...report,
            circuitBreaker: circuitBreaker_1.sharedNodeCircuitBreaker.getSnapshot(),
            promptCache: cacheMetrics_1.sharedPromptCacheTracker.getSnapshot(),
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
                (0, routeContext_1.sendJson)(res, 200, { ok: true, authHealth, authAlerts });
            }
            catch (err) {
                (0, routeContext_1.sendJson)(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
            }
        })();
        return true;
    }
    if (method === 'GET' && pathname === '/_hub/resilience') {
        const now = options.now ? options.now() : Date.now();
        const circuitBreaker = circuitBreaker_1.sharedNodeCircuitBreaker.getSnapshot(now);
        const providerStats = options.telemetry?.getSnapshot()?.providerStats ?? {};
        const state = options.store.getState();
        const readiness = (0, readinessAlerts_1.evaluateReadinessAlerts)({
            state: {
                quotas: state.quotas,
                cooldowns: state.cooldowns,
                ...(Array.isArray(state.disabledProviders) ? { disabledProviders: state.disabledProviders } : {}),
            },
            circuitBreaker,
            providerTelemetry: providerStats,
            limiter: rateLimit_1.sharedAdaptiveRateLimiter,
            now,
        });
        // Lightweight pool coverage summary (Phase 4 / Track 4D). Pure + desensitized
        // (ids / labels / tiers / console URLs only); never blocks the route on failure.
        let poolCoverage;
        try {
            poolCoverage = (0, poolAuditor_1.buildPoolCoverageReport)({
                providers: options.store.getConfigs()?.providers?.providers ?? [],
                state,
                blueprints: freeProviderCatalog_1.ALL_FREE_PROVIDER_BLUEPRINTS,
                now,
            });
        }
        catch {
            poolCoverage = undefined;
        }
        (0, routeContext_1.sendJson)(res, 200, {
            ok: true,
            circuitBreaker,
            promptCache: cacheMetrics_1.sharedPromptCacheTracker.getSnapshot(),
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
        const report = (0, providerAvailability_1.buildFailureDiagnosticsReport)(state, state.tasks || [], { provider, taskId, limit });
        (0, routeContext_1.sendJson)(res, 200, report);
        return true;
    }
    if (method === 'GET' && pathname === '/_hub/harness/status') {
        const cfg = (0, harnessConfig_1.readHarnessConfig)(options.env ?? process.env);
        const ledger = (0, routeContext_1.getHarnessLedger)(options);
        const limits = (0, nativeQuotaLedger_1.budgetFromHarnessConfig)(cfg);
        (0, routeContext_1.sendJson)(res, 200, {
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
        const ledger = (0, routeContext_1.getHarnessLedger)(options);
        const enabled = method === 'DELETE' ? false : true;
        const status = ledger.setEmergencyStop(enabled, reason);
        let advisorStop = null;
        const coordinator = options.advisorCoordinator;
        if (coordinator && enabled) {
            try {
                advisorStop = coordinator.emergencyStop(reason || undefined);
            }
            catch {
                /* best-effort cascade */
            }
        }
        (0, routeContext_1.sendJson)(res, 200, { ok: true, ...status, emergencyStop: enabled, advisorStop });
        return true;
    }
    if (method === 'GET' && pathname === '/_hub/events') {
        handleEvents(req, res, options);
        return true;
    }
    return false;
}
async function handleHealthPostRoutes(ctx, body) {
    const { req, res, options, url, pathname, method } = ctx;
    if (pathname === '/_hub/harness/native-run') {
        const cfg = (0, harnessConfig_1.readHarnessConfig)(options.env ?? process.env);
        const rawReq = body;
        const taskId = (0, routeContext_1.str)(rawReq.taskId) || `task_${Date.now()}`;
        const prompt = (0, routeContext_1.str)(rawReq.prompt);
        const cwd = (0, routeContext_1.str)(rawReq.cwd);
        if (!prompt || !cwd) {
            return (0, routeContext_1.sendJson)(res, 400, { ok: false, error: 'prompt_and_cwd_required' });
        }
        const outcome = await (0, nativeSubagentExecutor_1.executeNativeSubagent)({
            ...rawReq,
            taskId,
            prompt,
            cwd,
        }, { hubDir: (0, routeContext_1.harnessHubDir)(options), env: options.env ?? process.env });
        return (0, routeContext_1.sendJson)(res, outcome.dispatched ? (outcome.ok ? 200 : 502) : 409, {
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
        const phase = (0, routeContext_1.str)(body.phase);
        const id = (0, routeContext_1.str)(body.id);
        if (!phase || !routeContext_1.TELEMETRY_PHASES.includes(phase)) {
            return (0, routeContext_1.sendJson)(res, 400, { ok: false, error: 'invalid_phase' });
        }
        if (!id)
            return (0, routeContext_1.sendJson)(res, 400, { ok: false, error: 'id_required' });
        options.onTelemetryReport?.(body);
        (0, routeContext_1.sendJson)(res, 200, { ok: true });
        return;
    }
    if (pathname === '/_hub/resilience/reset') {
        const key = (0, routeContext_1.str)(body.key) ?? (0, routeContext_1.str)(body.nodeKey);
        circuitBreaker_1.sharedNodeCircuitBreaker.reset(key);
        const now = options.now ? options.now() : Date.now();
        return (0, routeContext_1.sendJson)(res, 200, {
            ok: true,
            resetKey: key ?? 'all',
            circuitBreaker: circuitBreaker_1.sharedNodeCircuitBreaker.getSnapshot(now),
        });
    }
    if (pathname === '/_hub/router-memory/reset') {
        const subagentId = (0, routeContext_1.str)(body.subagentId) ?? (0, routeContext_1.str)(body.nodeKey);
        options.routerMemory?.resetSubagent(subagentId);
        return (0, routeContext_1.sendJson)(res, 200, {
            ok: true,
            resetSubagentId: subagentId ?? 'all',
        });
    }
    return false;
}
/** Best-effort (optional) projection of live telemetry provider stats. */
function readTelemetryProviderStats(options) {
    try {
        const telemetry = options.telemetry;
        if (!telemetry)
            return undefined;
        const direct = telemetry.getProviderStats?.();
        if (direct && typeof direct === 'object')
            return direct;
        const snap = telemetry.getSnapshot?.();
        return snap?.providerStats;
    }
    catch {
        return undefined;
    }
}
function handleEvents(req, res, options) {
    res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-store',
        connection: 'keep-alive',
    });
    let closed = false;
    let unsubState;
    let unsubSchema;
    let unsubFlash;
    let unsubAuthAlert;
    let heartbeat;
    let stateTimer;
    let pendingStateSnapshot;
    let lastStateSentAt = 0;
    const cleanup = () => {
        if (closed)
            return;
        closed = true;
        if (heartbeat)
            clearInterval(heartbeat);
        if (stateTimer)
            clearTimeout(stateTimer);
        stateTimer = undefined;
        pendingStateSnapshot = undefined;
        unsubState?.();
        unsubAuthAlert?.();
        unsubSchema?.();
        unsubFlash?.();
    };
    // Backpressure guard: if the client is slow and the socket buffer exceeds the
    // cap, drop the connection rather than buffering unboundedly in memory.
    const overloaded = () => {
        if (res.writableEnded || res.destroyed)
            return true;
        if (res.writableLength > routeContext_1.MAX_SSE_BUFFERED_BYTES) {
            cleanup();
            try {
                res.end();
            }
            catch {
                /* ignore */
            }
            try {
                res.destroy();
            }
            catch {
                /* ignore */
            }
            return true;
        }
        return false;
    };
    const write = (event, data) => {
        if (closed || overloaded())
            return;
        try {
            const ok = res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
            if (!ok)
                overloaded();
        }
        catch {
            cleanup();
        }
    };
    const tracker = options.visualTracker ?? (0, hudVisualState_1.createHudVisualStateTracker)({ now: options.now });
    const writeState = (snapshot) => {
        lastStateSentAt = Date.now();
        write('state', (0, contextCompactor_1.sanitizeZeroBodyPayload)((0, routeContext_1.enrichSnapshot)(snapshot, options, tracker)));
    };
    const flushPendingState = () => {
        if (stateTimer) {
            clearTimeout(stateTimer);
            stateTimer = undefined;
        }
        if (closed)
            return;
        const next = pendingStateSnapshot;
        pendingStateSnapshot = undefined;
        if (next !== undefined)
            writeState(next);
    };
    // Coalesce bursty store commits (task logs/telemetry) into at most one enriched
    // SSE state event per window; only the latest snapshot is sent.
    const SSE_STATE_COALESCE_MS = 150;
    const scheduleState = (snapshot) => {
        if (closed)
            return;
        pendingStateSnapshot = snapshot;
        const elapsed = Date.now() - lastStateSentAt;
        if (elapsed >= SSE_STATE_COALESCE_MS) {
            flushPendingState();
            return;
        }
        if (stateTimer)
            return;
        stateTimer = setTimeout(flushPendingState, SSE_STATE_COALESCE_MS - elapsed);
        stateTimer.unref?.();
    };
    write('ready', { ok: true });
    if (closed)
        return;
    // Hydrate active CLI auth alerts immediately (unthrottled) and subscribe to edge updates.
    if (options.cliAuthKeepalive) {
        const activeAlerts = options.cliAuthKeepalive.getActiveAuthAlerts();
        if (activeAlerts.length > 0) {
            write('auth_alert', (0, contextCompactor_1.sanitizeZeroBodyPayload)({ alerts: activeAlerts, hydrated: true }));
        }
        unsubAuthAlert = options.cliAuthKeepalive.onAlert((event) => {
            write('auth_alert', (0, contextCompactor_1.sanitizeZeroBodyPayload)({
                event,
                alerts: options.cliAuthKeepalive?.getActiveAuthAlerts() ?? [],
            }));
        });
    }
    const initialSnapshot = options.store.getPublicSnapshot(options.getDeepseekStats?.());
    writeState(initialSnapshot);
    unsubState = options.store.onStateChange((snapshot) => scheduleState(snapshot));
    unsubSchema = options.store.onSchemaDirty((reason) => {
        // Keep schema ordering deterministic relative to any buffered state event.
        flushPendingState();
        write('schema_dirty', (0, contextCompactor_1.sanitizeZeroBodyPayload)({ reason }));
    });
    unsubFlash = options.store.onFlash((event) => write('flash', (0, contextCompactor_1.sanitizeZeroBodyPayload)(event)));
    heartbeat = setInterval(() => {
        if (closed || overloaded())
            return;
        try {
            const ok = res.write(': heartbeat\n\n');
            if (!ok)
                overloaded();
        }
        catch {
            cleanup();
        }
    }, routeContext_1.HEARTBEAT_MS);
    heartbeat.unref?.();
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
}
//# sourceMappingURL=healthRoutes.js.map