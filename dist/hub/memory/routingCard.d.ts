import type { ProviderConfig } from '../types';
import type { SqliteDbHandle } from './sqliteAdapter';
import type { CapabilityCircuitState, RoutingCardPayload } from './types';
export declare const ROUTING_CARD_CACHE_FILENAME = "routing-card-cache.json";
export declare const ROUTING_CARD_HARD_TOKEN_CAP = 200;
export interface RenderRoutingCardInput {
    db: SqliteDbHandle;
    providers: ProviderConfig[];
    disabledProviders?: string[];
    modeLabel?: string;
    openCircuits?: CapabilityCircuitState[];
    /** Enabled CLI providers requiring re-login (deterministic, zero timestamps, prompt-cache safe). */
    authAlerts?: string[];
    maxEntries?: number;
    maxTokens?: number;
    nowMs?: number;
}
export declare function renderRoutingCard(input: RenderRoutingCardInput): RoutingCardPayload;
/** Atomically write `hub/routing-card-cache.json` (<= 2KB) so PreInvocation hook reads in <5ms. */
export declare function writeRoutingCardCacheAtomic(hubDir: string, payload: RoutingCardPayload): void;
//# sourceMappingURL=routingCard.d.ts.map