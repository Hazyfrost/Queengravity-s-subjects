/**
 * Dynamic official model catalog for `Agy Official` (`agy_official`).
 *
 * Anti-ban & zero-hardcoding guarantees:
 * - Never hardcodes official model codenames (e.g. "carbon", "neon", etc.).
 * - Discovers available official models on-demand via official `agy models`
 *   CLI (`discoverAgyModels`) or caller-supplied runtime model snapshots.
 * - Zero background polling (`setInterval` is never used); relies on TTL cache
 *   plus explicit user refresh from the HUD `Agy Official` tab.
 * - Fail-closed when no models are discovered: never guesses a model slug.
 */
import { discoverAgyModels, type AgyNativeModel } from './drivers/agyNativeDriver';
export declare const AGY_OFFICIAL_PROVIDER_ID: "agy_official";
export declare const DEFAULT_CATALOG_TTL_MS: number;
export declare const DEFAULT_FALLBACK_TTL_MS: number;
export declare function isDesktopFallbackSnapshot(snap: AgyOfficialCatalogSnapshot | null | undefined): boolean;
export type AgyOfficialSelectionMode = 'auto_highest' | 'pinned';
export type AgyDiscoveredModelInput = AgyNativeModel;
/**
 * Antigravity Desktop native model slots, used when the standalone `agy` CLI
 * is absent (`AGY_NOT_FOUND`). `pro` is the high-end read-only advisor;
 * `flash_lite`/`flash` are the low-end official slots toggled from the HUD.
 */
export declare const DESKTOP_NATIVE_OFFICIAL_MODELS: AgyDiscoveredModelInput[];
export interface AgyOfficialDiscoveredModel {
    slug: string;
    displayName?: string;
    tier?: 'pro' | 'flash' | 'flash_lite' | 'unknown';
    /** Dynamic rank score computed from metadata (higher = stronger advisor). */
    advisorScore: number;
    source: 'agy_cli' | 'runtime_snapshot';
}
export type AgyOfficialModel = AgyOfficialDiscoveredModel;
export interface AgyOfficialCatalogSnapshot {
    available: boolean;
    models: AgyOfficialDiscoveredModel[];
    fetchedAt: number;
    source: 'agy_cli' | 'runtime_snapshot' | 'none';
    error?: string;
}
export interface AgyOfficialResolveConfig {
    mode?: AgyOfficialSelectionMode;
    pinnedModelSlug?: string;
}
export interface AgyOfficialModelResolution {
    ok: boolean;
    modelSlug?: string;
    displayName?: string;
    modeUsed?: 'pinned' | 'auto_highest';
    fallbackNotice?: string;
    code?: 'AGY_OFFICIAL_MODEL_UNRESOLVED';
    reason?: string;
}
export type AgyModelsDiscoverFn = typeof discoverAgyModels;
/**
 * Score a discovered official model for high-end advisory duty using generic
 * capability/tier signals only (no hardcoded release codenames).
 */
export declare function scoreOfficialModelForAdvisor(model: AgyNativeModel, index?: number): number;
export declare function normalizeDiscoveredModels(rawModels: AgyNativeModel[], source: 'agy_cli' | 'runtime_snapshot'): AgyOfficialDiscoveredModel[];
/**
 * Resolve the target high-end official model dynamically from the discovered
 * catalog. Fail-closed if no models are available (never guesses a codename).
 */
export declare function resolveHighEndOfficialModel(snapshot: AgyOfficialCatalogSnapshot | null | undefined, config?: AgyOfficialResolveConfig): AgyOfficialModelResolution;
/**
 * Resolve low-end official model slots (`flash_lite`/`flash`) from the
 * discovered catalog, falling back to Desktop native low-end slots when empty.
 */
export declare function resolveLowEndOfficialModels(snapshot?: AgyOfficialCatalogSnapshot | null): AgyOfficialModel[];
/**
 * Compliance guard: `agy_official` must NEVER enter multi-account Google Pool
 * failover (`googlePoolFailover.ts`) or private token extraction paths.
 */
export declare function assertNotAgyOfficialPoolTarget(providerId: string | undefined | null): void;
export declare class AgyOfficialCatalog {
    private snapshot;
    private readonly ttlMs;
    private readonly discoverFn;
    private readonly now;
    constructor(options?: {
        ttlMs?: number;
        discoverFn?: AgyModelsDiscoverFn;
        now?: () => number;
    });
    getCachedSnapshot(): AgyOfficialCatalogSnapshot | null;
    isFresh(): boolean;
    /** Allow the IDE host / main agent to supply a runtime official model list. */
    ingestRuntimeSnapshot(rawModels: AgyNativeModel[]): AgyOfficialCatalogSnapshot;
    /** On-demand discovery (never called on a background timer). */
    refresh(options?: {
        force?: boolean;
        binPath?: string;
        env?: NodeJS.ProcessEnv;
        timeoutMs?: number;
    }): Promise<AgyOfficialCatalogSnapshot>;
    resolveHighEndModel(config?: AgyOfficialResolveConfig, options?: {
        binPath?: string;
        env?: NodeJS.ProcessEnv;
        allowRefresh?: boolean;
    }): Promise<AgyOfficialModelResolution>;
}
export declare const sharedAgyOfficialCatalog: AgyOfficialCatalog;
//# sourceMappingURL=agyOfficialCatalog.d.ts.map