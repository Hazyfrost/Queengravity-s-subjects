/**
 * HTTP + SSE routes for `/_hub/*` (Contract v1 §1, §4; v2 §5). Node stdlib only.
 * Security: reject any request carrying a non-loopback Origin header (403); require a
 * Bearer token verified with timingSafeEqual (401).
 *
 * Route domains are split under `./routes/*`; this file is the thin entrypoint.
 */
import * as http from 'node:http';
import { normalizeHarnessPathname } from './harnessConfig';
import type { HubStateStore } from './stateStore';
import type { AdvisorCoordinator } from './bridges/advisorCoordinator';
import type { LocalModelLifecycleManager } from './localModelLifecycle';
import type { TaskManager } from './taskManager';
import type { QuotaManager } from './quota';
import type { WorkbuddyModelsManager } from './workbuddyModels';
import type { WorkbuddyAuthService } from './workbuddyAuthService';
import type { HubAnalyticsStore } from './analytics';
import type { OrchestratorService } from './orchestrator/adapters';
import type { SubagentTelemetry } from './telemetry';
import type { HubPublicSnapshot } from './types';
import type { HudVisualSignals, HudVisualStateTracker } from './hudVisualState';
import type { ContextCompactionConfig } from './contextCompactor';
import type { PricingCatalog } from './pricingCatalog';
import type { FreeProviderAuthManager } from './freeProviderAuth';
import type { WorkbuddyCheckinScheduler } from './workbuddyCheckinScheduler';
import type { ProviderCheckinScheduler } from './providers/providerCheckinScheduler';
import type { ProviderRegistry } from './providers/types';
import type { WorkbuddySourceId } from './workbuddyProfiles';
import type { WorkbuddyProfileLock } from './workspaceLock';
import { renderWorkbuddyLocalUiHtml } from './routes/workbuddyUiHtml';
import {
  authorizeHubRequest,
  isSameOriginLoopback,
  readJsonBody,
  sendHtml,
  sendJson,
  sendUnhandledPostRouteError,
  type HubRouteContext,
} from './routes/routeContext';
import { handleHealthRoutes, handleHealthPostRoutes } from './routes/healthRoutes';
import { handleDispatchRoutes, handleDispatchPostRoutes } from './routes/dispatchRoutes';
import { handleProviderAuthRoutes, handleProviderAuthPostRoutes } from './routes/providerAuthRoutes';
import { handleOrchestratorRoutes, handleOrchestratorPostRoutes } from './routes/orchestratorRoutes';
import { handleBossRoutes, handleBossPostRoutes } from './routes/bossRoutes';
import { handleSwarmRoutes, handleSwarmPostRoutes } from './routes/swarmRoutes';
import { handleAgyOfficialRoutes, handleAgyOfficialPostRoutes } from './routes/agyOfficialRoutes';

export interface HubRoutesOptions {
  store: HubStateStore;
  env?: NodeJS.ProcessEnv;
  tasks: TaskManager;
  quota: QuotaManager;
  workbuddyModels?: WorkbuddyModelsManager;
  workbuddyModelsBySource?: Partial<Record<WorkbuddySourceId, WorkbuddyModelsManager>>;
  workbuddyAuth?: WorkbuddyAuthService;
  checkinScheduler?: WorkbuddyCheckinScheduler;
  providerCheckinScheduler?: ProviderCheckinScheduler;
  cliAuthKeepalive?: import('./providers/cliAuthKeepalive').CliAuthKeepaliveService;
  providerRegistry?: ProviderRegistry;
  openExternal?: (url: string) => Promise<boolean> | boolean;
  hubDir?: string;
  orchestrator?: OrchestratorService;
  profileLock?: WorkbuddyProfileLock;
  cliReady?: boolean;
  token: string;
  instance: string;
  getDeepseekStats?: () => unknown;
  analytics?: HubAnalyticsStore;
  telemetry?: SubagentTelemetry;
  onTelemetryReport?: (payload: Record<string, unknown>) => void;
  visualTracker?: HudVisualStateTracker;
  getHudSignals?: (snapshot: HubPublicSnapshot, nowMs: number) => HudVisualSignals;
  getCompactionConfig?: () => ContextCompactionConfig;
  compaction?: ContextCompactionConfig;
  providerAccounts?: import('./providers/accounts').ProviderAccountStore;
  localModelLifecycle?: LocalModelLifecycleManager;
  advisorCoordinator?: AdvisorCoordinator;
  allowDeepseekWorker?: boolean;
  accountKeysByProvider?: Record<string, string[]>;
  broadcastState?: () => void;
  pricingCatalog?: PricingCatalog;
  providerDiscoveryDeps?: import('./providerDiscovery').ProviderDiscoveryDeps;
  /** REQ-054 — Hub-wide singleton group scheduler (falls back to local manager if omitted). */
  groupScheduler?: import('./providerGroupScheduler').ProviderGroupScheduler;
  /** REQ-056 — TRAE desktop IDE worker (CDP dispatch + local MCP callback). */
  traeWorker?: import('./ide/traeWorkerManager').TraeWorkerManager;
  authBrowser?: import('./browser/authBrowserManager').AuthBrowserManager;
  /** REQ-059 — Subject Harness Swarm coordinator. */
  swarm?: import('./swarm/coordinator').SwarmService;
  providerPricingDeps?: import('./providerPricing').ProviderPricingDeps;
  freeProviderAuth?: FreeProviderAuthManager | null;
  /** Closed-loop SQLite router memory, telemetry, and routing card middleware. */
  routerMemory?: import('./memory/middleware').RouterMemoryMiddleware;
  now?: () => number;
}

export { renderWorkbuddyLocalUiHtml };

/**
 * Handle a `/_hub/*` request. Returns `true` when the request was handled,
 * `false` when the path is not a hub route (caller should continue).
 */
export function handleHubRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  options: HubRoutesOptions,
): boolean {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const normalizedPath = normalizeHarnessPathname(url.pathname);
  if (!normalizedPath) return false;
  const pathname = normalizedPath;
  const method = req.method ?? 'GET';

  // Lightweight local HTML page: browser navigation GET without Bearer token.
  // The proxy's loopback guard enforces loopback-only Host/Origin before this point.
  if (method === 'GET' && pathname === '/_hub/ui') {
    if (
      req.headers.origin !== undefined &&
      !isSameOriginLoopback(req.headers.origin, req.headers.host)
    ) {
      sendJson(res, 403, { ok: false, error: 'origin_not_allowed' });
      return true;
    }
    sendHtml(res, 200, renderWorkbuddyLocalUiHtml(options.token));
    return true;
  }

  if (!authorizeHubRequest(req, res, options, pathname)) return true;

  const ctx: HubRouteContext = { req, res, options, url, pathname, method };

  if (handleHealthRoutes(ctx)) return true;
  if (handleProviderAuthRoutes(ctx)) return true;
  if (handleOrchestratorRoutes(ctx)) return true;
  if (handleBossRoutes(ctx)) return true;
  if (handleDispatchRoutes(ctx)) return true;
  if (handleSwarmRoutes(ctx)) return true;
  if (handleAgyOfficialRoutes(ctx)) return true;

  if (method === 'POST') {
    const controller = new AbortController();
    // Node 22 fires `req.on('close')` as soon as the request body is fully read,
    // which would abort every POST prematurely. Abort only when the *response*
    // closes before it finished writing (i.e. the client actually disconnected).
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });
    void (async () => {
      try {
        const body = await readJsonBody(req, controller.signal);
        if ((await handleHealthPostRoutes(ctx, body)) !== false) return;
        if ((await handleProviderAuthPostRoutes(ctx, body)) !== false) return;
        if ((await handleOrchestratorPostRoutes(ctx, body)) !== false) return;
        if ((await handleBossPostRoutes(ctx, body)) !== false) return;
        if ((await handleDispatchPostRoutes(ctx, body)) !== false) return;
        if ((await handleSwarmPostRoutes(ctx, body)) !== false) return;
        if ((await handleAgyOfficialPostRoutes(ctx, body)) !== false) return;
        sendJson(res, 404, { ok: false, error: 'not_found' });
      } catch (error) {
        sendUnhandledPostRouteError(res, error);
      }
    })();
    return true;
  }

  sendJson(res, 404, { ok: false, error: 'not_found' });
  return true;
}
