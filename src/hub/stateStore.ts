/**
 * Hub persistent state + runtime discovery file (Contract v1 §1, §3).
 * Node stdlib only; no Electron imports.
 *
 * State slices live in ./state/* (MainAgent, cooldown, task history/persistence,
 * WorkBuddy dual-source). HubStateStore remains the single stateful facade and
 * every previously public symbol is re-exported below.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  acknowledgeProviderAlerts as ackProviderAlertsMap,
  classifyProviderFailure,
  evaluateProviderPreflight,
  isBusyOccupancyError,
  markProviderAvailable as clearProviderUnavailableMap,
  markProviderUnavailable as recordProviderUnavailableMap,
  normalizeProviderKey,
  wasProviderRecentlyHealthy,
} from './providerAvailability';
import {
  addProviderToConfigFile,
  deleteProviderFromConfigFile,
  ensureHubConfigFiles,
  getVisibleProviders,
  HubConfigError,
  loadHubConfigs,
  updateProviderConfigInFile,
  watchHubConfigs,
  type AddProviderInput,
  type CustomModelLike,
  type DeleteProviderOptions,
  type ResolveDeps,
  type UpdateProviderConfigInput,
} from './config';
import {
  normalizeLocalModelIdleConfig,
  type LocalModelIdleConfig,
  type LocalModelLifecyclePublicSnapshot,
} from './localModelLifecycle';
import { DEFAULT_WEB_ACCESS_CONFIG, normalizeWebAccessConfig, type WebAccessConfig } from './webTools';
import {
  canonicalProviderId,
  computeProviderPrioritySnapshot,
  type MemoryCandidateScorer,
} from './routingPlan';
import {
  DEFAULT_TEMP_BOOST_TTL_MS,
  MAX_TEMP_BOOST,
  TEMP_BOOST_LEVEL_VALUES,
  pruneExpiredTemporaryBoosts,
} from './routing/quotaTierResolver';
import {
  createDefaultCompactionConfig,
  normalizeCompactionConfig,
  type ContextCompactionConfig,
} from './contextCompactor';
import {
  CONTRACT_VERSION,
  ContractViolationError,
  resolveArchitecturePolicy,
} from './contractV1';
import {
  createDefaultCustomArchitectureRule,
  isStrictRestrictionsAllowedMode,
  normalizeAgentArchitectureMode,
  normalizeArchitectureState,
  normalizeCustomArchitectureRule,
  normalizePeerReviewPolicy,
  normalizeSessionId,
  resolveEffectiveStateForSession,
  validateRoutingTargetInput,
  type AgentArchitectureMode,
  type ArchitectureState,
  type AutoLevelState,
  type CapsuleMetricId,
  type CooldownEntry,
  type CustomArchitectureRule,
  type HubFlashEvent,
  type HubPublicSnapshot,
  type HubRuntimeInfo,
  type HubState,
  type MainAgentPublicSnapshot,
  type MainAgentState,
  type PeerReviewPolicy,
  type RoutingTargetParseResult,
  type ProviderPriorityConfig,
  type ProviderQuotaSnapshot,
  type ProvidersConfigFile,
  type SessionOverrideSettings,
  type SessionSettingsPatch,
  type SubagentDefaultPolicy,
  type SubagentOverridePolicy,
  type TaskSnapshot,
  type TemporaryPriorityBoost,
  type ThinkingLevel,
  type TiersConfigFile,
  type VisibleProviderSummary,
  type WorkbuddySourceId,
  type WorkbuddySourceState,
  type AgentAutoTuneMode,
  type AgentAutoTuneState,
  type AutoTuneChanges,
} from './types';
import {
  WORKBUDDY_SOURCE_CN,
  WORKBUDDY_SOURCE_INTL,
  migrateLegacyWorkbuddyStateFiles,
  normalizeWorkbuddySourceId,
} from './workbuddyProfiles';
import type { MainAgentHandoffPackage } from './mainAgent';
import { normalizeAgentAutoTuneState } from './autoTune';
import {
  buildMainAgentView,
  collectMainAgentSelectedModels,
  deriveDefaultMainAgentState,
  normalizeMainAgentMaxTokens,
  normalizeMainAgentOperatingMode,
  normalizeMainAgentState,
  parseMainAgentTakeoverRequest,
  planMainAgentTakeover,
} from './state/mainAgentState';
import {
  applyArchitectureModeToState,
  applyCustomArchitectureRuleToState,
  applyLowPrivacyDisabledToState,
  applyPeerReviewPolicyToState,
  applySessionArchitectureOverrideToState,
  applySessionSwarmSettingsToState,
  applyValidatedAutoTuneWithBridge,
  appendTaskLogToSnapshot,
  boundTaskLogs,
  clampPinned,
  clearSessionSettingsInState,
  findTaskInState,
  getSessionSettingsFromState,
  isObject,
  isSubagentDefaultStrategy,
  isThinkingLevel,
  iso,
  listSessionSettingsFromState,
  migrateState,
  normalizeCapsuleMetric,
  planSessionSettingsMutation,
  proposeOrApplyAutoTuneWithBridge,
  readSessionSwarmSettings,
  reviewAutoTuneProposalWithBridge,
  rollbackAutoTuneWithBridge,
  sanitizeDisabledProviders,
  sanitizeLowPrivacyProviders,
  sanitizeProviderPriority,
  sanitizeProviderPriorityOrder,
  sanitizeSessionSettings,
  schemaFingerprint,
  setAgentAutoTuneModeInState,
  setSessionAutoLevelInState,
  swarmEnabledSessionIdsFromState,
  throwStateError,
  upsertTaskInState,
  validateCustomArchitectureRulePatch,
  validatePeerReviewPatch,
  writeJsonAtomic,
  type AutoTuneStoreBridge,
} from './state/taskHistoryState';
import {
  applyWorkbuddyConfigPatch,
  buildWorkbuddySourceSnapshotFor,
  ensureWorkbuddySources,
  getWorkbuddySourceState,
} from './state/workbuddyState';
import {
  clearCooldownsForProviderInState,
  clearExpiredCooldownsInState,
  isCoolingDownInState,
  pruneExpiredCooldownsFromState,
  setCooldownInState,
} from './state/cooldownState';


export interface HubStateStoreOptions {
  dataDir: string;
  now?: () => number;
  loadCustomModels?: () => CustomModelLike[];
  env?: NodeJS.ProcessEnv;
  cliReady?: boolean;
  /** Profile-aware CLI capability projection (Trae/Qoder binary readiness). */
  resolveAccountCliEnv?: ResolveDeps['resolveAccountCliEnv'];
  resolveCliBinary?: ResolveDeps['resolveCliBinary'];
  isCliLoggedIn?: ResolveDeps['isCliLoggedIn'];
  watch?: boolean;
  /** Contract UI v3.6 §1 — optional runtime compaction overrides. */
  compaction?: Partial<ContextCompactionConfig>;
}

/** Result of a provider-state cleanup, surfaced for UI hints (Contract v1 §2.4). */
export interface ProviderStateCleanupResult {
  /** Subagent override keys whose provider target was cleared (reset to inherit). */
  clearedOverrides: string[];
  /** True when an explicit routing lock on the deleted provider was unlocked. */
  unlockedRouting: boolean;
  /** True when the active WorkBuddy source pointed at the deleted id and was reset. */
  switchedWorkbuddyActiveSource: boolean;
}

/** True when a routing/override target equals `providerId` or a `${providerId}:*` model key. */
function providerRefMatches(target: string | undefined, providerId: string): boolean {
  if (typeof target !== 'string') return false;
  const value = target.trim();
  return value === providerId || value.startsWith(`${providerId}:`);
}

/**
 * Remove every reference to `providerId` from a HubState in place (Contract v1 §2.4).
 * Pure state mutation only — no config/IO — so it is safe inside `HubStateStore.commit`.
 * WorkBuddy virtual sources / `deepseek` are built-in and never reference a deletable
 * provider id, so they are intentionally left intact.
 */
export function cleanupProviderState(
  state: HubState,
  providerId: string,
): ProviderStateCleanupResult {
  const id = typeof providerId === 'string' ? providerId.trim() : '';
  const result: ProviderStateCleanupResult = {
    clearedOverrides: [],
    unlockedRouting: false,
    switchedWorkbuddyActiveSource: false,
  };
  if (!id) return result;

  delete state.providerSettings[id];
  delete state.quotas[id];

  delete state.cooldowns[id];
  for (const key of Object.keys(state.cooldowns)) {
    if (key.startsWith(`${id}:`)) delete state.cooldowns[key];
  }

  state.ui.pinnedSlots = state.ui.pinnedSlots.filter((slot) => slot !== id);

  if (Array.isArray(state.disabledProviders)) {
    state.disabledProviders = state.disabledProviders.filter((entry) => entry !== id);
  }

  if (state.providerPriority && Array.isArray(state.providerPriority.order)) {
    state.providerPriority.order = state.providerPriority.order.filter((entry) => entry !== id);
  }

  if (state.subagentOverrides) {
    for (const [key, policy] of Object.entries(state.subagentOverrides)) {
      if (providerRefMatches(policy.target, id)) {
        delete state.subagentOverrides[key];
        result.clearedOverrides.push(key);
      }
    }
  }

  if (providerRefMatches(state.routing?.lockedTarget, id)) {
    state.routing.lockedTarget = 'auto';
    state.routing.allowAgentPickEngine = true;
    result.unlockedRouting = true;
  }

  if (state.workbuddyActiveSource === id) {
    state.workbuddyActiveSource = WORKBUDDY_SOURCE_CN;
    result.switchedWorkbuddyActiveSource = true;
  }

  return result;
}

export class HubStateStore {
  private readonly hubDir: string;
  private readonly statePath: string;
  private readonly now: () => number;
  private readonly loadCustomModels?: () => CustomModelLike[];
  private readonly env?: NodeJS.ProcessEnv;
  private readonly resolveAccountCliEnv?: ResolveDeps['resolveAccountCliEnv'];
  private readonly resolveCliBinary?: ResolveDeps['resolveCliBinary'];
  private isCliLoggedIn?: ResolveDeps['isCliLoggedIn'];
  private cliReady: boolean;
  private state: HubState;
  private configs: {
    providers: ProvidersConfigFile;
    tiers: TiersConfigFile;
    compaction: ContextCompactionConfig;
  };
  private compaction: ContextCompactionConfig;
  private readonly compactionOverride?: Partial<ContextCompactionConfig>;
  private visible: VisibleProviderSummary[];
  private fingerprint: string;
  private revision = 0;
  private stateListeners = new Set<(snapshot: HubPublicSnapshot) => void>();
  private schemaListeners = new Set<(reason: string, snapshot: HubPublicSnapshot) => void>();
  private flashListeners = new Set<(event: HubFlashEvent) => void>();
  private localModelStatusProvider?: () => LocalModelLifecyclePublicSnapshot | undefined;
  private watcher: { close(): void } | null = null;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private persistDirty = false;
  private disposed = false;
  private lastActiveSessionId: string | null = null;

  constructor(options: HubStateStoreOptions) {
    this.hubDir = path.join(options.dataDir, 'hub');
    this.statePath = path.join(this.hubDir, 'hub-state.json');
    this.now = options.now ?? Date.now;
    this.loadCustomModels = options.loadCustomModels;
    this.env = options.env;
    this.resolveAccountCliEnv = options.resolveAccountCliEnv;
    this.resolveCliBinary = options.resolveCliBinary;
    this.isCliLoggedIn = options.isCliLoggedIn;
    this.cliReady = options.cliReady === true;
    this.compactionOverride = options.compaction;
    ensureHubConfigFiles(this.hubDir);
    try {
      migrateLegacyWorkbuddyStateFiles(this.hubDir);
    } catch {
      /* best-effort legacy per-source file copy */
    }
    this.configs = loadHubConfigs(this.hubDir);
    this.compaction = normalizeCompactionConfig(
      { ...this.configs.compaction, ...(this.compactionOverride ?? {}) },
      createDefaultCompactionConfig(),
    );
    this.state = this.loadState();
    this.visible = this.computeVisible();
    this.fingerprint = schemaFingerprint(this.state, this.visible);
    // Startup hygiene: drop cooldown entries that already expired on disk.
    this.pruneExpiredCooldowns();
    if (options.watch) {
      this.watcher = watchHubConfigs(this.hubDir, () => this.reloadConfigs());
    }
  }

  private loadState(): HubState {
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
    } catch {
      raw = undefined;
    }
    const state = migrateState(raw, this.now(), {
      providers: this.configs.providers.providers,
      tiers: this.configs.tiers.tiers,
    });
    this.persist(state);
    return state;
  }

  private persist(state: HubState): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    this.persistDirty = false;
    try {
      writeJsonAtomic(this.statePath, state);
    } catch {
      /* persistence failures must not crash the hub */
    }
  }

  /** Coalesce bursty per-line task log writes into a single atomic disk flush. */
  private schedulePersist(delayMs = 250): void {
    if (this.disposed) return;
    this.persistDirty = true;
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      if (this.persistDirty && !this.disposed) {
        this.persist(this.state);
      }
    }, delayMs);
    this.persistTimer.unref?.();
  }

  private flushPendingPersist(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    if (this.persistDirty) {
      this.persist(this.state);
    }
  }

  setCliLoginChecker(checker: ResolveDeps['isCliLoggedIn']): void {
    this.isCliLoggedIn = checker;
    this.visible = this.computeVisible();
  }

  private computeVisible(): VisibleProviderSummary[] {
    return getVisibleProviders(this.configs.providers, {
      env: this.env,
      loadCustomModels: this.loadCustomModels,
      cliReady: this.cliReady,
      ...(this.resolveAccountCliEnv ? { resolveAccountCliEnv: this.resolveAccountCliEnv } : {}),
      ...(this.resolveCliBinary ? { resolveCliBinary: this.resolveCliBinary } : {}),
      ...(this.isCliLoggedIn ? { isCliLoggedIn: this.isCliLoggedIn } : {}),
    });
  }

  private commit(mutate: (state: HubState) => void): HubState {
    mutate(this.state);
    const nowMs = this.now();
    if (isObject(this.state.sessionSettings)) {
      const pruned = sanitizeSessionSettings(
        this.state.sessionSettings,
        nowMs,
        { providers: this.configs.providers.providers, tiers: this.configs.tiers.tiers },
        this.state.routing,
      );
      if (pruned) this.state.sessionSettings = pruned;
      else delete this.state.sessionSettings;
    }
    this.state.updatedAt = iso(nowMs);
    this.persist(this.state);
    this.flush();
    return this.state;
  }

  /** Emit state + schema-dirty notifications synchronously to all listeners. */
  private flush(): void {
    if (this.disposed) return;
    this.revision += 1;
    const snapshot = this.getPublicSnapshot();
    for (const fn of this.stateListeners) {
      try {
        fn(snapshot);
      } catch {
        /* listener errors are isolated */
      }
    }
    const next = schemaFingerprint(this.state, this.visible);
    if (next !== this.fingerprint) {
      this.fingerprint = next;
      for (const fn of this.schemaListeners) {
        try {
          fn('state', snapshot);
        } catch {
          /* isolated */
        }
      }
    }
  }

  getState(): HubState {
    return this.state;
  }

  /** REQ-029 — list non-expired session override entries (newest first). */
  listSessionSettings(nowMs: number = this.now()): Array<{ sessionId: string; settings: SessionOverrideSettings }> {
    return listSessionSettingsFromState(this.state, nowMs);
  }

  getSessionSettings(sessionIdInput?: string | null, nowMs: number = this.now()): SessionOverrideSettings | undefined {
    return getSessionSettingsFromState(this.state, sessionIdInput, nowMs);
  }

  /** REQ-029 — effective state for a session (global values remain fallback). */
  getEffectiveState(sessionIdInput?: string | null): HubState {
    const sessionId = normalizeSessionId(sessionIdInput);
    if (!sessionId) return this.state;
    const entry = this.getSessionSettings(sessionId);
    if (!entry) return this.state;
    return resolveEffectiveStateForSession(this.state, sessionId);
  }


  /** REQ-029 — update per-session architecture and/or routing overrides. */
  setSessionSettings(sessionIdInput: string, patch: SessionSettingsPatch): HubState {
    const nowMs = this.now();
    const sessionId = normalizeSessionId(sessionIdInput);
    const mutate = planSessionSettingsMutation({
      sessionIdInput,
      patch,
      existing: sessionId ? this.getSessionSettings(sessionId, nowMs) : undefined,
      globalArchitecture: this.state.architecture,
      targetCtx: { providers: this.configs.providers.providers, tiers: this.configs.tiers.tiers },
      nowMs,
    });
    return this.commit(mutate);
  }

  /** Record the Auto level of one conversation without touching its other overrides. */
  setSessionAutoLevel(sessionIdInput: string, next: Omit<AutoLevelState, 'at'>): HubState {
    const nowMs = this.now();
    return this.commit((state) => setSessionAutoLevelInState(state, sessionIdInput, next, nowMs));
  }

  /** REQ-029 — drop one session's overrides so it falls back to global defaults. */
  getProviderGroups(): NonNullable<HubState['providerGroups']> {
    return this.state.providerGroups ? { ...this.state.providerGroups } : {};
  }

  setProviderGroups(groups: NonNullable<HubState['providerGroups']>): HubState {
    return this.commit((s) => {
      s.providerGroups = { ...groups };
    });
  }


  clearSessionSettings(sessionIdInput: string): HubState {
    return this.commit((state) => clearSessionSettingsInState(state, sessionIdInput));
  }

  /**
   * REQ-010 — set or clear ONLY one session's architecture override.
   * Preserves routing/disabledProviders/providerPriority overrides and never touches global state.
   */
  setSessionArchitectureOverride(
    sessionIdInput: string,
    architectureInput?: ArchitectureState | null,
  ): HubState {
    const nowMs = this.now();
    return this.commit((state) =>
      applySessionArchitectureOverrideToState(state, sessionIdInput, architectureInput, nowMs),
    );
  }

  getConfigs(): {
    providers: ProvidersConfigFile;
    tiers: TiersConfigFile;
    compaction: ContextCompactionConfig;
  } {
    return this.configs;
  }

  getCompactionConfig(): ContextCompactionConfig {
    return { ...this.compaction };
  }

  setCompactionConfig(patch: Partial<ContextCompactionConfig>): ContextCompactionConfig {
    this.compaction = normalizeCompactionConfig({ ...this.compaction, ...(patch ?? {}) });
    this.flush();
    return { ...this.compaction };
  }

  getVisibleProviders(): VisibleProviderSummary[] {
    return this.visible;
  }

  /** Contract UI v3.6 §2 — refresh CLI readiness after login/re-probe. */
  setCliReady(ready: boolean): boolean {
    const next = Boolean(ready);
    if (next === this.cliReady) return false;
    this.cliReady = next;
    this.visible = this.computeVisible();
    this.flush();
    return true;
  }

  getPublicSnapshot(
    deepseekStats?: unknown,
    priorityOptions?: { memoryScorer?: MemoryCandidateScorer; sessionId?: string; now?: number },
  ): HubPublicSnapshot {
    const localModelsStatus = this.localModelStatusProvider?.();
    const snapshotFor = (sourceId: WorkbuddySourceId) =>
      buildWorkbuddySourceSnapshotFor({
        hubDir: this.hubDir,
        state: this.state,
        sourceId,
        provider: this.configs.providers.providers.find((p) => p.id === sourceId),
      });
    // Live computed priority (best-effort: fall back to raw visible order if data is incomplete).
    let priorityMap: Map<string, NonNullable<VisibleProviderSummary['computedPriority']>> | undefined;
    try {
      priorityMap = computeProviderPrioritySnapshot(this.state, this.configs, {
        cliReady: this.cliReady,
        visibleProviders: this.visible,
        ...(priorityOptions?.now !== undefined ? { now: priorityOptions.now } : {}),
        ...(priorityOptions?.sessionId !== undefined ? { sessionId: priorityOptions.sessionId } : {}),
        ...(priorityOptions?.memoryScorer !== undefined ? { memoryScorer: priorityOptions.memoryScorer } : {}),
      });
    } catch {
      priorityMap = undefined;
    }
    const providers: VisibleProviderSummary[] = this.visible
      .map((p) => {
        const computed = priorityMap?.get(p.id);
        return computed ? { ...p, computedPriority: computed } : { ...p };
      })
      .sort(
        (a, b) =>
          (a.computedPriority?.rank ?? Number.MAX_SAFE_INTEGER) -
          (b.computedPriority?.rank ?? Number.MAX_SAFE_INTEGER),
      );
    return {
      ...(localModelsStatus ? { localModelsStatus } : {}),
      version: 1,
      revision: this.revision,
      state: this.state,
      providers,
      mainAgent: this.getMainAgentView(),
      tiers: this.configs.tiers.tiers,
      cliReady: this.cliReady,
      ...(deepseekStats !== undefined ? { deepseekStats } : {}),
      compaction: { ...this.compaction },
      workbuddyActiveSource:
        normalizeWorkbuddySourceId(this.state.workbuddyActiveSource) ?? WORKBUDDY_SOURCE_CN,
      workbuddySources: {
        [WORKBUDDY_SOURCE_CN]: snapshotFor(WORKBUDDY_SOURCE_CN),
        [WORKBUDDY_SOURCE_INTL]: snapshotFor(WORKBUDDY_SOURCE_INTL),
      },
    };
  }

  setRouting(
    patch: Partial<Omit<HubState['routing'], 'lockedTarget'>> & {
      lockedTarget?: string | null;
      temporaryBoosts?: TemporaryPriorityBoost[];
    },
  ): HubState {
    const hasLockedTarget =
      Object.prototype.hasOwnProperty.call(patch, 'lockedTarget') && patch.lockedTarget !== undefined;
    let parsedLock: RoutingTargetParseResult | undefined;
    if (hasLockedTarget) {
      parsedLock = validateRoutingTargetInput(patch.lockedTarget, {
        providers: this.configs.providers.providers,
        tiers: this.configs.tiers.tiers,
      });
      if (!parsedLock.ok) {
        const error = new Error(
          parsedLock.hint ?? parsedLock.error ?? 'invalid_locked_target',
        ) as Error & { code?: string; hint?: string };
        error.code = parsedLock.error ?? 'invalid_locked_target';
        error.hint = parsedLock.hint;
        throw error;
      }
    }
    return this.commit((state) => {
      if (typeof patch.allowAgentPickEngine === 'boolean')
        state.routing.allowAgentPickEngine = patch.allowAgentPickEngine;
      if (parsedLock) {
        state.routing.lockedTarget = parsedLock.canonical;
        if (parsedLock.isUnlock && typeof patch.allowAgentPickEngine !== 'boolean') {
          state.routing.allowAgentPickEngine = true;
        }
      }
      if (patch.paidFamilyOrder === 'workbuddy_first' || patch.paidFamilyOrder === 'api_first')
        state.routing.paidFamilyOrder = patch.paidFamilyOrder;
      if (
        patch.nativeTierFallbackMode === 'passthrough_with_warning' ||
        patch.nativeTierFallbackMode === 'block'
      )
        state.routing.nativeTierFallbackMode = patch.nativeTierFallbackMode;
      if (patch.temporaryBoosts !== undefined) {
        const active = pruneExpiredTemporaryBoosts(patch.temporaryBoosts, Date.now());
        if (active.length > 0) state.routing.temporaryBoosts = active;
        else delete state.routing.temporaryBoosts;
      }
    });
  }

  /**
   * Set (or refresh) a temporary additive priority boost for a provider.
   * Scoped to one session when `sessionId` is given, otherwise global routing.
   */
  setTemporaryBoost(input: {
    providerId: string;
    level?: 'high' | 'max';
    boost?: number;
    ttlMs?: number;
    reason?: string;
    sessionId?: string;
    now?: number;
  }): TemporaryPriorityBoost[] {
    if (!input.providerId?.trim()) {
      throwStateError(
        'invalid_provider_id',
        'providerId is required',
        'Provide a non-empty provider id for the temporary boost.',
      );
    }
    const now = input.now ?? Date.now();
    const rawBoost =
      typeof input.boost === 'number' && Number.isFinite(input.boost)
        ? input.boost
        : TEMP_BOOST_LEVEL_VALUES[input.level ?? 'high'];
    const boost = Math.max(1, Math.min(MAX_TEMP_BOOST, Math.round(rawBoost)));
    const ttlMs = typeof input.ttlMs === 'number' && input.ttlMs > 0 ? input.ttlMs : DEFAULT_TEMP_BOOST_TTL_MS;
    const entry: TemporaryPriorityBoost = {
      providerId: input.providerId.trim(),
      boost,
      ...(input.level ? { level: input.level } : {}),
      ...(input.reason?.trim() ? { reason: input.reason.trim() } : {}),
      createdAt: now,
      expiresAt: now + ttlMs,
      ...(input.sessionId?.trim() ? { sessionId: input.sessionId.trim() } : {}),
    };
    const sid = normalizeSessionId(input.sessionId);
    let result: TemporaryPriorityBoost[] = [];
    this.commit((state) => {
      if (sid) {
        if (!isObject(state.sessionSettings)) state.sessionSettings = {};
        const existing = isObject(state.sessionSettings[sid])
          ? (state.sessionSettings[sid] as SessionOverrideSettings)
          : undefined;
        const baseRouting: HubState['routing'] = existing?.routing
          ? { ...existing.routing }
          : {
              allowAgentPickEngine: state.routing.allowAgentPickEngine,
              lockedTarget: state.routing.lockedTarget,
              ...(state.routing.paidFamilyOrder ? { paidFamilyOrder: state.routing.paidFamilyOrder } : {}),
              ...(state.routing.nativeTierFallbackMode
                ? { nativeTierFallbackMode: state.routing.nativeTierFallbackMode }
                : {}),
            };
        const pruned = pruneExpiredTemporaryBoosts(baseRouting.temporaryBoosts, now);
        const key = canonicalProviderId(entry.providerId);
        const next = pruned.filter((e) => canonicalProviderId(e.providerId) !== key);
        next.push(entry);
        baseRouting.temporaryBoosts = next;
        state.sessionSettings[sid] = {
          ...(existing ?? {}),
          routing: baseRouting,
          updatedAt: now,
        };
        result = next;
        return;
      }
      const pruned = pruneExpiredTemporaryBoosts(state.routing.temporaryBoosts, now);
      const key = canonicalProviderId(entry.providerId);
      const next = pruned.filter((e) => canonicalProviderId(e.providerId) !== key);
      next.push(entry);
      state.routing.temporaryBoosts = next;
      result = next;
    });
    return result;
  }

  /**
   * Clear temporary boosts for `providerId` (all boosts when omitted), prune expired
   * entries, and drop the property when nothing remains. Scoped to session or global.
   */
  clearTemporaryBoost(
    providerId?: string,
    sessionId?: string,
    now: number = Date.now(),
  ): TemporaryPriorityBoost[] {
    const sid = normalizeSessionId(sessionId);
    const rawId = typeof providerId === 'string' ? providerId.trim() : '';
    let remaining: TemporaryPriorityBoost[] = [];
    this.commit((state) => {
      if (sid) {
        const existing = isObject(state.sessionSettings) && isObject(state.sessionSettings[sid])
          ? (state.sessionSettings[sid] as SessionOverrideSettings)
          : undefined;
        if (!existing?.routing) {
          remaining = [];
          return;
        }
        const pruned = pruneExpiredTemporaryBoosts(existing.routing.temporaryBoosts, now);
        const next = rawId
          ? pruned.filter((e) => canonicalProviderId(e.providerId) !== canonicalProviderId(rawId))
          : [];
        const routing: HubState['routing'] = { ...existing.routing };
        if (next.length > 0) routing.temporaryBoosts = next;
        else delete routing.temporaryBoosts;
        state.sessionSettings[sid] = { ...existing, routing, updatedAt: now };
        remaining = next;
        return;
      }
      const pruned = pruneExpiredTemporaryBoosts(state.routing.temporaryBoosts, now);
      const next = rawId
        ? pruned.filter((e) => canonicalProviderId(e.providerId) !== canonicalProviderId(rawId))
        : [];
      if (next.length > 0) state.routing.temporaryBoosts = next;
      else delete state.routing.temporaryBoosts;
      remaining = next;
    });
    return remaining;
  }

  /** Single source of truth for explicit lock/unlock: null/""/"auto" unlock and clear stale targets. */
  setLockedTarget(rawTarget: string | null | undefined): HubState {
    if (rawTarget === undefined) return this.getState();
    const parsed = validateRoutingTargetInput(rawTarget, {
      providers: this.configs.providers.providers,
      tiers: this.configs.tiers.tiers,
    });
    if (!parsed.ok) {
      const error = new Error(
        parsed.hint ?? parsed.error ?? 'invalid_locked_target',
      ) as Error & { code?: string; hint?: string };
      error.code = parsed.error ?? 'invalid_locked_target';
      error.hint = parsed.hint;
      throw error;
    }
    return this.setRouting({
      allowAgentPickEngine: parsed.isUnlock,
      lockedTarget: parsed.canonical,
    });
  }

  getWorkbuddyActiveSource(): WorkbuddySourceId {
    return normalizeWorkbuddySourceId(this.state.workbuddyActiveSource) ?? WORKBUDDY_SOURCE_CN;
  }

  getWorkbuddySourceState(sourceId?: WorkbuddySourceId | string | null): WorkbuddySourceState {
    return getWorkbuddySourceState(this.state, sourceId);
  }

  setWorkbuddyActiveSource(sourceId: string): HubState {
    return this.commit((state) => {
      ensureWorkbuddySources(state);
      state.workbuddyActiveSource = normalizeWorkbuddySourceId(sourceId) ?? WORKBUDDY_SOURCE_CN;
    });
  }


  setWorkbuddyConfig(
    patch: Partial<WorkbuddySourceState> & { sourceId?: string; providerId?: string; source?: string },
    sourceIdOrOptions?:
      | string
      | { sourceId?: string; providerId?: string; source?: string; edition?: string; setActive?: boolean },
  ): HubState {
    return this.commit((state) => applyWorkbuddyConfigPatch(state, patch, sourceIdOrOptions));
  }

  setProviderSetting(
    providerId: string,
    patch: {
      selectedModel?: string;
      thinkingLevel?: ThinkingLevel;
      enabledFreeModels?: string[];
      modelWhitelist?: string[];
    },
  ): HubState {
    return this.commit((state) => {
      const current = state.providerSettings[providerId] ?? {};
      const next = { ...current, ...patch };
      if (Array.isArray(patch.modelWhitelist)) {
        const cleaned = Array.from(
          new Set(
            patch.modelWhitelist
              .filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
              .map((m) => m.trim()),
          ),
        );
        if (cleaned.length > 0) next.modelWhitelist = cleaned;
        else delete next.modelWhitelist;
      }
      state.providerSettings[providerId] = next;
    });
  }

  setPinnedSlots(slots: string[]): HubState {
    return this.commit((state) => {
      state.ui.pinnedSlots = clampPinned(slots);
    });
  }

  setCapsuleMetric(metric: CapsuleMetricId | string): HubState {
    return this.commit((state) => {
      state.ui.capsuleMetric = normalizeCapsuleMetric(metric);
    });
  }

  getLocalModelLifecycleConfig(): LocalModelIdleConfig {
    return normalizeLocalModelIdleConfig(this.state.localModelLifecycle);
  }

  setLocalModelLifecycleConfig(patch: Partial<LocalModelIdleConfig> | Record<string, unknown>): HubState {
    return this.commit((state) => {
      state.localModelLifecycle = normalizeLocalModelIdleConfig(
        patch,
        normalizeLocalModelIdleConfig(state.localModelLifecycle),
      );
    });
  }

  getWebAccessConfig(): WebAccessConfig {
    return normalizeWebAccessConfig(this.state.webAccess, DEFAULT_WEB_ACCESS_CONFIG);
  }

  setWebAccessConfig(patch: Partial<WebAccessConfig>): HubState {
    return this.commit((state) => {
      state.webAccess = normalizeWebAccessConfig(patch, this.getWebAccessConfig());
    });
  }

  getAgentAutoTuneState(): AgentAutoTuneState {
    return normalizeAgentAutoTuneState(this.state.agentAutoTune);
  }


  /** Local HUD-only mode setter (never exposed to Agent MCP/HTTP). */
  setAgentAutoTuneMode(mode: AgentAutoTuneMode): AgentAutoTuneState {
    const nowMs = this.now();
    this.commit((state) => setAgentAutoTuneModeInState(state, mode, nowMs));
    return this.getAgentAutoTuneState();
  }

  private autoTuneBridge(): AutoTuneStoreBridge {
    return {
      commit: (mutate) => this.commit(mutate),
      nowMs: () => this.now(),
      currentState: () => this.getAgentAutoTuneState(),
    };
  }

  proposeOrApplyAutoTune(input: { reason?: unknown; changes?: unknown; dryRun?: unknown }): {
    ok: boolean;
    status: number;
    code?: string;
    error?: string;
    mode: AgentAutoTuneMode;
    outcome?: 'dry_run' | 'proposed' | 'applied';
    proposalId?: string;
    snapshotId?: string;
    summary?: string;
    changes?: AutoTuneChanges;
  } {
    return proposeOrApplyAutoTuneWithBridge(this.autoTuneBridge(), input);
  }

  reviewAutoTuneProposal(proposalId: string, action: 'apply' | 'reject'): {
    ok: boolean;
    error?: string;
    snapshotId?: string;
    summary?: string;
  } {
    return reviewAutoTuneProposalWithBridge(this.autoTuneBridge(), proposalId, action);
  }

  rollbackAutoTune(snapshotId?: string): { ok: boolean; error?: string; restoredSnapshotId?: string } {
    return rollbackAutoTuneWithBridge(this.autoTuneBridge(), snapshotId);
  }

  setLocalModelStatusProvider(
    provider: (() => LocalModelLifecyclePublicSnapshot | undefined) | undefined,
  ): void {
    this.localModelStatusProvider = provider;
  }

  /** REQ-022 — switch main-agent architecture; Solo remembers the previous non-solo mode for one-click restore. */
  setArchitectureMode(
    modeInput?: AgentArchitectureMode | string | null,
    opts: { restorePrevious?: boolean; customRule?: Record<string, unknown>; strictRestrictions?: boolean } = {},
  ): HubState {
    return this.commit((state) => applyArchitectureModeToState(state, modeInput, opts));
  }

  /** REQ-022 — update the persisted Custom architecture rule without changing mode. */
  setCustomArchitectureRule(patch: Record<string, unknown> | Partial<CustomArchitectureRule>): HubState {
    return this.commit((state) => applyCustomArchitectureRuleToState(state, patch));
  }

  /** REQ-023 — bounded peer-review policy switch (placeholder wired in Batch 1). */
  setPeerReviewPolicy(patch: Partial<PeerReviewPolicy> | Record<string, unknown>): HubState {
    return this.commit((state) => applyPeerReviewPolicyToState(state, patch));
  }

  /** REQ-015 MVP2+ — normalized MainAgent state (derived lazily when not yet persisted). */
  getMainAgentState(): MainAgentState {
    const fallback = deriveDefaultMainAgentState(this.state);
    const current = normalizeMainAgentState(this.state.mainAgent, fallback) ?? fallback;
    return resolveArchitecturePolicy(this.state.architecture).dispatchOnly && current.operatingMode !== 'packet_only'
      ? { ...current, operatingMode: 'packet_only' as const }
      : current;
  }
  /** REQ-015 MVP2+ — public MainAgent view + takeover candidates + guard telemetry. */
  getMainAgentView(): MainAgentPublicSnapshot {
    return buildMainAgentView({ state: this.state, providers: this.visible, env: this.env ?? process.env, now: this.now() });
  }
  /** REQ-015 MVP2+ — switch operating mode (direct | packet_only) and clamp return-token cap. */
  setMainAgentOperatingMode(modeInput: unknown, opts: { maxReturnTokens?: number } = {}): { state: HubState; mainAgent: MainAgentPublicSnapshot } {
    const mode = normalizeMainAgentOperatingMode(modeInput);
    if (!mode) throwStateError('invalid_main_agent_mode', 'MainAgent operating mode must be "direct" or "packet_only".', 'Use one of: direct, packet_only.');
    if (resolveArchitecturePolicy(this.state.architecture).dispatchOnly && mode === 'direct') {
      throw new ContractViolationError(
        'BOSS_IMPLEMENTATION_FORBIDDEN',
        'BOSS architecture is dispatch-and-verify only; direct implementation is forbidden.',
        409,
        { mode: 'boss' },
      );
    }
    const state = this.commit((draft) => {
      const base = this.getMainAgentState();
      const maxReturnTokens = opts.maxReturnTokens !== undefined
        ? normalizeMainAgentMaxTokens(opts.maxReturnTokens, base.maxReturnTokens) : base.maxReturnTokens;
      draft.mainAgent = { ...base, operatingMode: mode, maxReturnTokens };
    });
    return { state, mainAgent: this.getMainAgentView() };
  }
  /** REQ-015 MVP2+ — lossless promote/switch takeover with Solo/DeepSeek guards re-checked. */
  takeoverMainAgent(payload: unknown, opts: { env?: NodeJS.ProcessEnv } = {}): {
    state: HubState; action: 'promote' | 'switch'; handoff: MainAgentHandoffPackage; mainAgent: MainAgentPublicSnapshot;
  } {
    const request = parseMainAgentTakeoverRequest(payload);
    const result = planMainAgentTakeover({
      current: this.getMainAgentState(), request, providers: this.visible, tasks: this.state.tasks, cooldowns: this.state.cooldowns,
      ...(this.state.disabledProviders ? { disabledProviders: this.state.disabledProviders } : {}),
      selectedModels: collectMainAgentSelectedModels(this.state),
      ...(this.state.architecture?.mode ? { architectureMode: this.state.architecture.mode } : {}),
      env: opts.env ?? this.env ?? process.env, now: this.now(),
    });
    const state = this.commit((draft) => { draft.mainAgent = result.nextState; });
    return { state, action: request.action, handoff: result.handoff, mainAgent: this.getMainAgentView() };
  }

  /** Atomically update a provider's credential/endpoint, reload configs, and return the public snapshot. */
  updateProviderConfig(providerId: string, patch: UpdateProviderConfigInput): HubPublicSnapshot {
    updateProviderConfigInFile(this.hubDir, providerId, patch);
    this.reloadConfigs();
    this.markProviderAvailable(providerId);
    return this.getPublicSnapshot();
  }

  /** Record a classified provider failure into the auto-recovering availability ledger. */
  recordProviderFailure(
    providerId: string,
    error: unknown,
    opts?: { fallbackKind?: string; retryAfterSec?: number; taskId?: string; modelId?: string },
  ): import('./types').ProviderAvailabilityRecord | null {
    const key = normalizeProviderKey(providerId);
    if (!key) return null;
    // Concurrent busy/occupancy errors must never trigger long-term unavailability.
    if (isBusyOccupancyError(error, opts?.fallbackKind)) return null;
    const nowMs = this.now();
    const prior = this.state.providerAvailability?.[key];
    const recentlyHealthy = wasProviderRecentlyHealthy(key, this.state.tasks || [], nowMs);
    const classified = classifyProviderFailure(error, {
      providerId: key,
      fallbackKind: opts?.fallbackKind,
      retryAfterSec: opts?.retryAfterSec,
      priorFailureCount: prior?.failureCount ?? 0,
      recentlyHealthy,
    });
    const modelId = typeof opts?.modelId === 'string' ? opts.modelId.trim() : '';
    const recordModelCooldown = (reason: string, sec: number): void => {
      if (!modelId || modelId === '*') return;
      const safeSec = Math.max(60, Math.min(24 * 3600, Math.round(sec)));
      this.setCooldown(`${key}:${modelId}`, {
        until: new Date(nowMs + safeSec * 1000).toISOString(),
        reason,
        retryAfterSec: safeSec,
      });
    };
    // Per-model rate limits (e.g. WorkBuddy daily free limit when credits models exist)
    // must NEVER lock out the entire provider.
    if (classified.unavailable === false) {
      recordModelCooldown(classified.reason, classified.recoverAfterSec ?? 600);
      return null;
    }
    // Hard Invariant: single delisted/404 model MUST NEVER write a provider-wide lockout
    // into providerAvailability; cool down only the specific (providerId:modelId) node.
    if (classified.reason === 'model_unavailable') {
      recordModelCooldown('model_unavailable', classified.recoverAfterSec ?? 6 * 3600);
      return null;
    }
    let saved: import('./types').ProviderAvailabilityRecord | null = null;
    this.commit((draft) => {
      if (!draft.providerAvailability) draft.providerAvailability = {};
      saved = recordProviderUnavailableMap(
        draft.providerAvailability,
        {
          providerId: key,
          reason: classified.reason,
          detail: classified.detail,
          actionHint: classified.actionHint,
          recoverAfterSec: classified.recoverAfterSec,
          errorCode: classified.errorCode,
          taskId: opts?.taskId,
        },
        nowMs,
      );
    });
    return saved;
  }

  /** Mark a provider available again (called on task success, login recovery, or recheck). */
  markProviderAvailable(providerId: string): boolean {
    const key = normalizeProviderKey(providerId);
    if (!key || !this.state.providerAvailability?.[key]) return false;
    let cleared = false;
    this.commit((draft) => {
      cleared = clearProviderUnavailableMap(draft.providerAvailability, key);
      if (draft.providerAvailability && Object.keys(draft.providerAvailability).length === 0) {
        delete draft.providerAvailability;
      }
    });
    return cleared;
  }

  /**
   * Learned per-provider concurrency cap (from `providerConcurrencyCaps`), if any.
   * Returns a sanitized integer >= 1, or undefined when no cap was ever learned.
   */
  getLearnedMaxConcurrency(providerId: string): number | undefined {
    const key = normalizeProviderKey(providerId);
    if (!key) return undefined;
    const rec = this.state.providerConcurrencyCaps?.[key];
    if (!rec) return undefined;
    const raw = rec.maxConcurrency;
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
    return Math.max(1, Math.floor(raw));
  }

  /**
   * Record a concurrency-induced error for a provider using AIMD memory.
   * - Requires `currentConcurrency >= 2` (single-flight RPM 429s never shrink AIMD cap).
   * - Optional `debounceWindowMs` collapses burst 429s into a single reduction.
   * - When in `probing` state, rolls back cleanly to `preProbeCap` (no double penalty)
   *   and exponentially backs off the probe interval (60s -> 30m).
   */
  recordProviderConcurrencyError(
    providerId: string,
    currentConcurrency: number,
    reason?: string,
    options?: { debounceWindowMs?: number },
  ): number {
    const key = normalizeProviderKey(providerId);
    const observedRaw = typeof currentConcurrency === 'number' && Number.isFinite(currentConcurrency)
      ? Math.floor(currentConcurrency)
      : 1;
    const observed = Math.max(1, observedRaw);
    const existingRec = key ? this.state.providerConcurrencyCaps?.[key] : undefined;
    const existing = key ? this.getLearnedMaxConcurrency(key) : undefined;
    // Carbon invariant: single-flight (inFlight <= 1) RPM 429s must NOT shrink AIMD cap.
    if (observed <= 1) {
      return existing ?? 1;
    }
    const now = this.now();
    const debounceWindowMs = Math.max(0, Math.floor(options?.debounceWindowMs ?? 0));
    if (
      debounceWindowMs > 0 &&
      existingRec &&
      typeof existingRec.lastDebounceAt === 'number' &&
      now - existingRec.lastDebounceAt < debounceWindowMs
    ) {
      return existing ?? Math.max(1, observed - 1);
    }

    const prevInterval =
      typeof existingRec?.probeIntervalMs === 'number' && Number.isFinite(existingRec.probeIntervalMs)
        ? Math.max(60_000, existingRec.probeIntervalMs)
        : 60_000;

    let nextCap: number;
    let nextProbeIntervalMs = prevInterval;
    if (existingRec?.state === 'probing' && typeof existingRec.preProbeCap === 'number') {
      // Probe failure: roll back to preProbeCap without double multiplicative penalty.
      nextCap = Math.max(1, Math.floor(existingRec.preProbeCap));
      nextProbeIntervalMs = Math.min(1_800_000, prevInterval * 2);
    } else {
      nextCap = Math.max(1, Math.min(existing ?? observed, observed) - 1);
      if (existingRec?.state === 'backed_off') {
        nextProbeIntervalMs = Math.min(1_800_000, Math.floor(prevInterval * 1.5));
      }
    }
    if (!key) return nextCap;
    const trimmedReason = reason ? String(reason).slice(0, 120) : '';
    this.commit((draft) => {
      if (!draft.providerConcurrencyCaps) draft.providerConcurrencyCaps = {};
      draft.providerConcurrencyCaps[key] = {
        maxConcurrency: nextCap,
        lastReducedAt: now,
        lastDebounceAt: now,
        ...(trimmedReason ? { reason: trimmedReason } : {}),
        consecutiveSuccesses: 0,
        saturatedSuccesses: 0,
        state: 'backed_off',
        nextProbeAt: now + nextProbeIntervalMs,
        probeIntervalMs: nextProbeIntervalMs,
      };
    });
    return nextCap;
  }

  /**
   * Record a successful run and advance AIMD recovery (`backed_off -> probing -> steady`).
   * Uses acquire-time `wasSaturated` stamping (or 60m error-free idle decay) so
   * lowered caps recover automatically instead of staying permanently pinned.
   */
  recordProviderConcurrencySuccess(
    providerId: string,
    options?: { wasSaturated?: boolean; physicalCap?: number },
  ): void {
    const key = normalizeProviderKey(providerId);
    if (!key) return;
    if (!this.state.providerConcurrencyCaps?.[key]) return;
    const now = this.now();
    const physicalCap =
      typeof options?.physicalCap === 'number' && Number.isFinite(options.physicalCap)
        ? Math.max(1, Math.min(16, Math.floor(options.physicalCap)))
        : 4;
    this.commit((draft) => {
      const rec = draft.providerConcurrencyCaps?.[key];
      if (!rec) return;
      const prior = typeof rec.consecutiveSuccesses === 'number' && Number.isFinite(rec.consecutiveSuccesses)
        ? rec.consecutiveSuccesses
        : 0;
      rec.consecutiveSuccesses = prior + 1;
      const priorSat = typeof rec.saturatedSuccesses === 'number' && Number.isFinite(rec.saturatedSuccesses)
        ? rec.saturatedSuccesses
        : 0;
      const idleDecayed = now - (rec.lastReducedAt || 0) >= 3_600_000;
      const nextSat = options?.wasSaturated || idleDecayed ? priorSat + 1 : priorSat;
      rec.saturatedSuccesses = nextSat;

      const state = rec.state ?? 'backed_off';
      const nextProbeAt = typeof rec.nextProbeAt === 'number' ? rec.nextProbeAt : (rec.lastReducedAt || 0) + 60_000;
      if (state === 'backed_off' && rec.maxConcurrency < physicalCap) {
        if ((now >= nextProbeAt && nextSat >= 3) || idleDecayed) {
          rec.preProbeCap = rec.maxConcurrency;
          rec.maxConcurrency = Math.min(physicalCap, rec.maxConcurrency + 1);
          rec.state = 'probing';
          rec.saturatedSuccesses = 0;
        }
      } else if (state === 'probing' && nextSat >= 3) {
        rec.state = 'steady';
        delete rec.preProbeCap;
        rec.probeIntervalMs = 60_000;
        rec.saturatedSuccesses = 0;
        if (rec.maxConcurrency >= physicalCap) {
          delete draft.providerConcurrencyCaps?.[key];
        }
      }
    });
  }

  /** Acknowledge unavailable-provider HUD alerts (clears capsule badge + yellow banner, keeps provider detail notice). */
  acknowledgeProviderAlerts(providerIds?: string[]): { ok: true; acknowledged: number } {
    const nowMs = this.now();
    let acknowledged = 0;
    this.commit((draft) => {
      acknowledged = ackProviderAlertsMap(draft.providerAvailability, providerIds, nowMs);
    });
    return { ok: true, acknowledged };
  }

  /** Re-evaluate a provider's local login/credit preflight and restore it if clear. */
  recheckProviderAvailability(providerId: string): {
    ok: true;
    providerId: string;
    available: boolean;
    record: import('./types').ProviderAvailabilityRecord | null;
  } {
    const key = normalizeProviderKey(providerId);
    const nowMs = this.now();
    const stateWithoutPersisted = { ...this.state, providerAvailability: undefined };
    const preflight = evaluateProviderPreflight(key, stateWithoutPersisted, nowMs);
    if (!preflight.unavailable) {
      this.markProviderAvailable(key);
      return { ok: true, providerId: key, available: true, record: null };
    }
    let rec: import('./types').ProviderAvailabilityRecord | null = null;
    this.commit((draft) => {
      if (!draft.providerAvailability) draft.providerAvailability = {};
      rec = recordProviderUnavailableMap(
        draft.providerAvailability,
        {
          providerId: key,
          reason: preflight.reason ?? 'transient_failure',
          detail: preflight.detail,
          actionHint: preflight.actionHint,
          recoverAt: preflight.recoverAt ?? null,
        },
        nowMs,
      );
    });
    return { ok: true, providerId: key, available: false, record: rec };
  }

  /** Atomically append a new custom provider, reload configs, and return the public snapshot. */
  addProvider(input: AddProviderInput): HubPublicSnapshot {
    addProviderToConfigFile(this.hubDir, input);
    this.reloadConfigs();
    return this.getPublicSnapshot();
  }

  /**
   * Phase 2B — hard-delete a user-created provider and purge all of its references
   * from HubState. Built-in / custom_models / not-found ids are rejected with the
   * coded errors raised by `deleteProviderFromConfigFile` before any state mutation.
   */
  deleteProvider(providerId: string, opts?: DeleteProviderOptions): HubPublicSnapshot {
    const id = typeof providerId === 'string' ? providerId.trim() : '';
    const visible = this.visible.find((entry) => entry.id === id);
    if (visible?.source === 'custom_models') {
      throw new HubConfigError(
        'custom_models_readonly',
        'custom_models providers are read-only; disable in Hub or promote to a Hub provider instead',
        403,
      );
    }
    // Delegates to config: coded errors for builtin (403) / not-found (404) / invalid id (400).
    deleteProviderFromConfigFile(this.hubDir, providerId, opts);
    // Refresh configs from disk without emitting, so the single commit below flushes
    // a consistent snapshot carrying both fresh providers and the cleaned state.
    try {
      this.refreshConfigs();
    } catch {
      /* keep previous configs on reload failure */
    }
    this.commit((state) => {
      cleanupProviderState(state, id);
    });
    return this.getPublicSnapshot();
  }

  /** Enable or disable a provider (globally or scoped to a single session per REQ-039). */
  setProviderDisabled(providerId: string, disabled: boolean, sessionIdInput?: string | null): HubState {
    const id = typeof providerId === 'string' ? providerId.trim() : '';
    if (!id) return this.state;
    const sessionId = normalizeSessionId(sessionIdInput);
    if (sessionId) {
      const nowMs = this.now();
      return this.commit((state) => {
        if (!isObject(state.sessionSettings)) state.sessionSettings = {};
        const existing = isObject(state.sessionSettings[sessionId])
          ? (state.sessionSettings[sessionId] as SessionOverrideSettings)
          : undefined;
        const baseList = existing && Array.isArray(existing.disabledProviders)
          ? existing.disabledProviders
          : (state.disabledProviders ?? []);
        const set = new Set(baseList);
        if (disabled) set.add(id);
        else set.delete(id);
        state.sessionSettings[sessionId] = {
          ...(existing ?? {}),
          disabledProviders: [...set].sort(),
          updatedAt: nowMs,
        };
      });
    }
    return this.commit((state) => {
      const set = new Set(state.disabledProviders ?? []);
      if (disabled) set.add(id);
      else set.delete(id);
      state.disabledProviders = [...set].sort();
    });
  }

  /** REQ-055 — replace the user-defined low-privacy provider group (global list of provider IDs). */
  setLowPrivacyProviders(providerIds: unknown): HubState {
    if (!Array.isArray(providerIds)) {
      throwStateError(
        'invalid_low_privacy_providers',
        'providerIds must be an array',
        'Provide an array of provider IDs to include in the low-privacy group.',
      );
    }
    const normalized = sanitizeLowPrivacyProviders(providerIds);
    return this.commit((state) => {
      if (normalized.length > 0) state.lowPrivacyProviders = normalized;
      else delete state.lowPrivacyProviders;
    });
  }


  /**
   * REQ-055 — one-click disable/enable all low-privacy providers for one session only.
   * Never touches global disabledProviders or other sessions; effective resolution unions
   * the session's disabled list with global lowPrivacyProviders while the flag is true.
   */
  setLowPrivacyDisabled(disabled: boolean, sessionIdInput: string): HubState {
    const nowMs = this.now();
    return this.commit((state) => applyLowPrivacyDisabledToState(state, disabled, sessionIdInput, nowMs));
  }

  /** REQ-059 — Read per-session Swarm settings (defaults: enabled=false, exclusiveWrite=true, allowWorkerSpawn=false). */
  getSessionSwarmSettings(sessionIdInput?: string | null): {
    enabled: boolean;
    exclusiveWrite: boolean;
    allowWorkerSpawn: boolean;
  } {
    return readSessionSwarmSettings(this.state, sessionIdInput);
  }

  /** REQ-059 — Update per-session Swarm toggle / policy switches (HUD / IPC only). */
  setSessionSwarmSettings(
    sessionIdInput: string | null | undefined,
    patch: { enabled?: boolean; exclusiveWrite?: boolean; allowWorkerSpawn?: boolean },
  ): HubState {
    const sessionId = normalizeSessionId(sessionIdInput);
    if (!sessionId) {
      throwStateError(
        'invalid_session_id',
        'Invalid session id',
        'Provide a non-empty sessionId up to 128 characters without control characters or reserved keys.',
      );
    }
    this.lastActiveSessionId = sessionId;
    const nowMs = this.now();
    return this.commit((state) => applySessionSwarmSettingsToState(state, sessionId, patch, nowMs));
  }

  /** REQ-059 — Return the most recently touched Swarm session id (in-memory). */
  getLastActiveSessionId(): string | null {
    return this.lastActiveSessionId;
  }


  /** REQ-059 — Return all session ids that currently have Swarm enabled. */
  getSwarmEnabledSessions(): string[] {
    return swarmEnabledSessionIdsFromState(this.state);
  }

  /** Update the user-defined subagent provider priority order and enabled flag (global or per-session REQ-039). */
  setProviderPriority(patch: Partial<ProviderPriorityConfig>, sessionIdInput?: string | null): HubState {
    const sessionId = normalizeSessionId(sessionIdInput);
    if (sessionId) {
      const nowMs = this.now();
      return this.commit((state) => {
        if (!isObject(state.sessionSettings)) state.sessionSettings = {};
        const existing = isObject(state.sessionSettings[sessionId])
          ? (state.sessionSettings[sessionId] as SessionOverrideSettings)
          : undefined;
        const current = sanitizeProviderPriority(existing?.providerPriority ?? state.providerPriority);
        const nextEnabled = typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled;
        const nextOrder =
          patch.order !== undefined ? sanitizeProviderPriorityOrder(patch.order) : current.order;
        state.sessionSettings[sessionId] = {
          ...(existing ?? {}),
          providerPriority: { enabled: nextEnabled, order: nextOrder },
          updatedAt: nowMs,
        };
      });
    }
    return this.commit((state) => {
      const current = sanitizeProviderPriority(state.providerPriority);
      const nextEnabled = typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled;
      const nextOrder =
        patch.order !== undefined ? sanitizeProviderPriorityOrder(patch.order) : current.order;
      state.providerPriority = { enabled: nextEnabled, order: nextOrder };
    });
  }

  /** Set or clear a per-subagent model override policy. */
  setSubagentOverride(subagentKey: string, policy: SubagentOverridePolicy | null): HubState {
    return this.commit((state) => {
      if (!subagentKey) return;
      if (!state.subagentOverrides) state.subagentOverrides = {};
      if (policy == null || policy.mode === 'inherit') {
        delete state.subagentOverrides[subagentKey];
        if (state.subagentDefaults) {
          delete state.subagentDefaults[subagentKey];
          if (Object.keys(state.subagentDefaults).length === 0) delete state.subagentDefaults;
        }
        return;
      }
      if (policy.mode === 'free_then_cheap') {
        delete state.subagentOverrides[subagentKey];
        const clean: SubagentDefaultPolicy = { strategy: 'free_then_cheap' };
        if (isThinkingLevel(policy.thinkingLevel)) clean.thinkingLevel = policy.thinkingLevel;
        if (!state.subagentDefaults) state.subagentDefaults = {};
        state.subagentDefaults[subagentKey] = clean;
        return;
      }
      if (policy.mode === 'lock' || policy.mode === 'fixed') {
        const clean: SubagentOverridePolicy = { mode: 'lock' };
        if (typeof policy.target === 'string') clean.target = policy.target;
        if (isThinkingLevel(policy.thinkingLevel)) clean.thinkingLevel = policy.thinkingLevel;
        state.subagentOverrides[subagentKey] = clean;
        if (state.subagentDefaults) {
          delete state.subagentDefaults[subagentKey];
          if (Object.keys(state.subagentDefaults).length === 0) delete state.subagentDefaults;
        }
      }
    });
  }

  /** Set or clear a per-subagent default routing strategy. */
  setSubagentDefault(subagentKey: string, policy: SubagentDefaultPolicy | null): HubState {
    return this.commit((state) => {
      if (!subagentKey) return;
      if (policy == null) {
        if (state.subagentDefaults) {
          delete state.subagentDefaults[subagentKey];
          if (Object.keys(state.subagentDefaults).length === 0) delete state.subagentDefaults;
        }
        return;
      }
      if (!isSubagentDefaultStrategy(policy.strategy)) return;
      const clean: SubagentDefaultPolicy = { strategy: policy.strategy };
      if (isThinkingLevel(policy.thinkingLevel)) clean.thinkingLevel = policy.thinkingLevel;
      if (!state.subagentDefaults) state.subagentDefaults = {};
      state.subagentDefaults[subagentKey] = clean;
    });
  }


  /**
   * Prune every expired cooldown (ISO string or legacy numeric timestamp).
   * Called automatically on startup and before every setCooldown write.
   * Returns the number of removed entries.
   */
  pruneExpiredCooldowns(nowMs: number = this.now()): number {
    const removed = pruneExpiredCooldownsFromState(this.state.cooldowns, nowMs);
    if (removed > 0) this.commit(() => undefined);
    return removed;
  }

  setCooldown(nodeKey: string, entry: CooldownEntry): HubState {
    const nowMs = this.now();
    return this.commit((state) => {
      setCooldownInState(state, nodeKey, entry, nowMs, (providerId) => {
        clearProviderUnavailableMap(state.providerAvailability, providerId);
      });
    });
  }

  /** REQ-056 — clear all active cooldowns for a provider / IDE worker node keys. */
  clearCooldownsForProvider(providerId: string): boolean {
    const changed = clearCooldownsForProviderInState(this.state, providerId);
    if (changed) this.commit(() => undefined);
    return changed;
  }

  clearExpiredCooldowns(): boolean {
    const changed = clearExpiredCooldownsInState(this.state, this.now());
    if (changed) this.commit(() => undefined);
    return changed;
  }

  isCoolingDown(nodeKey: string): boolean {
    return isCoolingDownInState(this.state, nodeKey, this.now());
  }

  updateQuota(snapshot: ProviderQuotaSnapshot): HubState {
    return this.commit((state) => {
      state.quotas[snapshot.providerId] = snapshot;
      if (
        snapshot.providerId === 'deepseek' &&
        typeof snapshot.balance === 'number' &&
        Number.isFinite(snapshot.balance)
      ) {
        state.deepseek.balanceCny = snapshot.balance;
      }
    });
  }

  /** Contract UI v3.6 §2 — atomically sync live DeepSeek balance into state + quotas. */
  syncDeepseekBalance(
    balanceCny: number | null,
    patch: Partial<ProviderQuotaSnapshot> = {},
  ): HubState {
    return this.commit((state) => {
      const hasBalance = typeof balanceCny === 'number' && Number.isFinite(balanceCny);
      if (hasBalance) state.deepseek.balanceCny = balanceCny as number;
      if (!hasBalance && patch.balance === undefined) return;
      const prev = state.quotas.deepseek;
      const next: ProviderQuotaSnapshot = {
        ...(prev ?? {}),
        providerId: 'deepseek',
        driver: patch.driver ?? prev?.driver ?? 'balance_api',
        status: patch.status ?? prev?.status ?? 'ok',
        source: patch.source ?? prev?.source ?? 'deepseek_monitor',
        currency: patch.currency ?? prev?.currency ?? 'CNY',
        updatedAt: patch.updatedAt ?? new Date(this.now()).toISOString(),
        ...(hasBalance ? { balance: balanceCny as number } : {}),
        ...(patch.balance !== undefined ? { balance: patch.balance } : {}),
      };
      state.quotas.deepseek = next;
    });
  }


  upsertTask(task: TaskSnapshot): HubState {
    const nowMs = this.now();
    return this.commit((state) => upsertTaskInState(state, task, nowMs));
  }

  findTask(taskId: string): TaskSnapshot | undefined {
    return findTaskInState(this.state, taskId, this.now());
  }

  appendTaskLog(taskId: string, line: string): void {
    const task = this.state.tasks.find((t) => t.taskId === taskId);
    if (!task) return;
    if (!appendTaskLogToSnapshot(task, line, this.now())) return;
    this.schedulePersist();
    this.flush();
  }

  emitFlash(event: Omit<HubFlashEvent, 'timestamp'>): HubFlashEvent {
    const full: HubFlashEvent = { ...event, timestamp: this.now() };
    for (const fn of this.flashListeners) {
      try {
        fn(full);
      } catch {
        /* isolated */
      }
    }
    return full;
  }

  /** Reload config files from disk into memory without emitting events. */
  private refreshConfigs(): void {
    this.configs = loadHubConfigs(this.hubDir);
    this.compaction = normalizeCompactionConfig({
      ...this.configs.compaction,
      ...(this.compactionOverride ?? {}),
    });
    this.visible = this.computeVisible();
  }

  reloadConfigs(): void {
    try {
      this.refreshConfigs();
      this.flush();
    } catch {
      /* keep previous configs on reload failure */
    }
  }

  onStateChange(fn: (snapshot: HubPublicSnapshot) => void): () => void {
    this.stateListeners.add(fn);
    return () => this.stateListeners.delete(fn);
  }

  onSchemaDirty(fn: (reason: string, snapshot: HubPublicSnapshot) => void): () => void {
    this.schemaListeners.add(fn);
    return () => this.schemaListeners.delete(fn);
  }

  onFlash(fn: (event: HubFlashEvent) => void): () => void {
    this.flashListeners.add(fn);
    return () => this.flashListeners.delete(fn);
  }

  dispose(): void {
    this.flushPendingPersist();
    this.disposed = true;
    this.watcher?.close();
    this.watcher = null;
    this.stateListeners.clear();
    this.schemaListeners.clear();
    this.flashListeners.clear();
  }
}

// ───────────────────────────── runtime.json ─────────────────────────────

function lstatOrNull(file: string): fs.Stats | null {
  try {
    return fs.lstatSync(file);
  } catch {
    return null;
  }
}

/** Read runtime.json safely (returns null if missing, symlink, or invalid). */
export function readRuntimeFile(hubDir: string): HubRuntimeInfo | null {
  const file = path.join(hubDir, 'runtime.json');
  const stat = lstatOrNull(file);
  if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.size > 8192) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<HubRuntimeInfo>;
    if (
      parsed?.version !== 1 ||
      typeof parsed.port !== 'number' ||
      typeof parsed.pid !== 'number' ||
      typeof parsed.instance !== 'string' ||
      typeof parsed.token !== 'string'
    ) {
      return null;
    }
    return parsed as HubRuntimeInfo;
  } catch {
    return null;
  }
}

/** Atomically write runtime.json (mode 0o600). Rejects symlinked targets. */
export function writeRuntimeFile(hubDir: string, info: HubRuntimeInfo): string {
  const file = path.join(hubDir, 'runtime.json');
  fs.mkdirSync(hubDir, { recursive: true, mode: 0o700 });
  const existing = lstatOrNull(file);
  if (existing && existing.isSymbolicLink()) throw new Error('Refusing to write runtime.json: symlink detected');
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(info, null, 2) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, file);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
  return file;
}

/** Remove runtime.json only when it belongs to `instance` (or when no instance is given). */
export function removeRuntimeFile(hubDir: string, instance?: string): void {
  const file = path.join(hubDir, 'runtime.json');
  const stat = lstatOrNull(file);
  if (!stat || stat.isSymbolicLink()) return;
  if (instance) {
    try {
      const current = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<HubRuntimeInfo>;
      if (current.instance && current.instance !== instance) return;
    } catch {
      return;
    }
  }
  try {
    fs.unlinkSync(file);
  } catch {
    /* already gone */
  }
}


export { createDefaultProvidersConfig, createDefaultTiersConfig } from './config';
export { isProviderDisabled } from './types';
export {
  MAIN_AGENT_STATE_VERSION,
  DEFAULT_MAIN_AGENT_MAX_RETURN_TOKENS,
  MAIN_AGENT_MIN_RETURN_TOKENS,
  MAIN_AGENT_MAX_RETURN_TOKENS,
  normalizeMainAgentMaxTokens,
  normalizeMainAgentOperatingMode,
  normalizeMainAgentPath,
  mainAgentOwnerKey,
  createDefaultMainAgentPermissions,
  createDefaultMainAgentState,
  deriveDefaultMainAgentState,
  normalizeMainAgentState,
  collectMainAgentSelectedModels,
  listMainAgentCandidates,
  buildMainAgentView,
  evaluateMainAgentPermissions,
  parseMainAgentTakeoverRequest,
  planMainAgentTakeover,
  assertMainAgentPacketDispatchAllowed,
  buildMainAgentCompactReturn,
} from './state/mainAgentState';
export { getWorkbuddySourceState } from './state/workbuddyState';
export { MAX_PINNED_SLOTS } from './state/taskHistoryState';
export {
  cooldownUntilMs,
  isCooldownActive,
  pruneExpiredCooldownsFromState,
} from './state/cooldownState';
