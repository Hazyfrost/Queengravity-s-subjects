/**
 * HTTP + SSE routes for `/_hub/*` (Contract v1 §1, §4; v2 §5). Node stdlib only.
 * Security: reject any request carrying a non-loopback Origin header (403); require a
 * Bearer token verified with timingSafeEqual (401).
 *
 * Route domains are split under `./routes/*`; this file is the thin entrypoint.
 */
import * as http from 'node:http';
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
export declare function handleHubRequest(req: http.IncomingMessage, res: http.ServerResponse, options: HubRoutesOptions): boolean;
//# sourceMappingURL=httpRoutes.d.ts.map