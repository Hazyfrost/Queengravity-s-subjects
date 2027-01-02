"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.pruneExpiredCooldownsFromState = exports.isCooldownActive = exports.cooldownUntilMs = exports.MAX_PINNED_SLOTS = exports.getWorkbuddySourceState = exports.buildMainAgentCompactReturn = exports.assertMainAgentPacketDispatchAllowed = exports.planMainAgentTakeover = exports.parseMainAgentTakeoverRequest = exports.evaluateMainAgentPermissions = exports.buildMainAgentView = exports.listMainAgentCandidates = exports.collectMainAgentSelectedModels = exports.normalizeMainAgentState = exports.deriveDefaultMainAgentState = exports.createDefaultMainAgentState = exports.createDefaultMainAgentPermissions = exports.mainAgentOwnerKey = exports.normalizeMainAgentPath = exports.normalizeMainAgentOperatingMode = exports.normalizeMainAgentMaxTokens = exports.MAIN_AGENT_MAX_RETURN_TOKENS = exports.MAIN_AGENT_MIN_RETURN_TOKENS = exports.DEFAULT_MAIN_AGENT_MAX_RETURN_TOKENS = exports.MAIN_AGENT_STATE_VERSION = exports.isProviderDisabled = exports.createDefaultTiersConfig = exports.createDefaultProvidersConfig = exports.HubStateStore = void 0;
exports.cleanupProviderState = cleanupProviderState;
exports.readRuntimeFile = readRuntimeFile;
exports.writeRuntimeFile = writeRuntimeFile;
exports.removeRuntimeFile = removeRuntimeFile;
/**
 * Hub persistent state + runtime discovery file (Contract v1 §1, §3).
 * Node stdlib only; no Electron imports.
 *
 * State slices live in ./state/* (MainAgent, cooldown, task history/persistence,
 * WorkBuddy dual-source). HubStateStore remains the single stateful facade and
 * every previously public symbol is re-exported below.
 */
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
const node_crypto_1 = require("node:crypto");
const providerAvailability_1 = require("./providerAvailability");
const config_1 = require("./config");
const localModelLifecycle_1 = require("./localModelLifecycle");
const webTools_1 = require("./webTools");
const routingPlan_1 = require("./routingPlan");
const quotaTierResolver_1 = require("./routing/quotaTierResolver");
const contextCompactor_1 = require("./contextCompactor");
const contractV1_1 = require("./contractV1");
const types_1 = require("./types");
const workbuddyProfiles_1 = require("./workbuddyProfiles");
const autoTune_1 = require("./autoTune");
const mainAgentState_1 = require("./state/mainAgentState");
const taskHistoryState_1 = require("./state/taskHistoryState");
const workbuddyState_1 = require("./state/workbuddyState");
const cooldownState_1 = require("./state/cooldownState");
/** True when a routing/override target equals `providerId` or a `${providerId}:*` model key. */
function providerRefMatches(target, providerId) {
    if (typeof target !== 'string')
        return false;
    const value = target.trim();
    return value === providerId || value.startsWith(`${providerId}:`);
}
/**
 * Remove every reference to `providerId` from a HubState in place (Contract v1 §2.4).
 * Pure state mutation only — no config/IO — so it is safe inside `HubStateStore.commit`.
 * WorkBuddy virtual sources / `deepseek` are built-in and never reference a deletable
 * provider id, so they are intentionally left intact.
 */
function cleanupProviderState(state, providerId) {
    const id = typeof providerId === 'string' ? providerId.trim() : '';
    const result = {
        clearedOverrides: [],
        unlockedRouting: false,
        switchedWorkbuddyActiveSource: false,
    };
    if (!id)
        return result;
    delete state.providerSettings[id];
    delete state.quotas[id];
    delete state.cooldowns[id];
    for (const key of Object.keys(state.cooldowns)) {
        if (key.startsWith(`${id}:`))
            delete state.cooldowns[key];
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
        state.workbuddyActiveSource = workbuddyProfiles_1.WORKBUDDY_SOURCE_CN;
        result.switchedWorkbuddyActiveSource = true;
    }
    return result;
}
class HubStateStore {
    constructor(options) {
        this.revision = 0;
        this.stateListeners = new Set();
        this.schemaListeners = new Set();
        this.flashListeners = new Set();
        this.watcher = null;
        this.persistTimer = null;
        this.persistDirty = false;
        this.disposed = false;
        this.lastActiveSessionId = null;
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
        (0, config_1.ensureHubConfigFiles)(this.hubDir);
        try {
            (0, workbuddyProfiles_1.migrateLegacyWorkbuddyStateFiles)(this.hubDir);
        }
        catch {
            /* best-effort legacy per-source file copy */
        }
        this.configs = (0, config_1.loadHubConfigs)(this.hubDir);
        this.compaction = (0, contextCompactor_1.normalizeCompactionConfig)({ ...this.configs.compaction, ...(this.compactionOverride ?? {}) }, (0, contextCompactor_1.createDefaultCompactionConfig)());
        this.state = this.loadState();
        this.visible = this.computeVisible();
        this.fingerprint = (0, taskHistoryState_1.schemaFingerprint)(this.state, this.visible);
        // Startup hygiene: drop cooldown entries that already expired on disk.
        this.pruneExpiredCooldowns();
        if (options.watch) {
            this.watcher = (0, config_1.watchHubConfigs)(this.hubDir, () => this.reloadConfigs());
        }
    }
    loadState() {
        let raw;
        try {
            raw = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
        }
        catch {
            raw = undefined;
        }
        const state = (0, taskHistoryState_1.migrateState)(raw, this.now(), {
            providers: this.configs.providers.providers,
            tiers: this.configs.tiers.tiers,
        });
        this.persist(state);
        return state;
    }
    persist(state) {
        if (this.persistTimer) {
            clearTimeout(this.persistTimer);
            this.persistTimer = null;
        }
        this.persistDirty = false;
        try {
            (0, taskHistoryState_1.writeJsonAtomic)(this.statePath, state);
        }
        catch {
            /* persistence failures must not crash the hub */
        }
    }
    /** Coalesce bursty per-line task log writes into a single atomic disk flush. */
    schedulePersist(delayMs = 250) {
        if (this.disposed)
            return;
        this.persistDirty = true;
        if (this.persistTimer)
            return;
        this.persistTimer = setTimeout(() => {
            this.persistTimer = null;
            if (this.persistDirty && !this.disposed) {
                this.persist(this.state);
            }
        }, delayMs);
        this.persistTimer.unref?.();
    }
    flushPendingPersist() {
        if (this.persistTimer) {
            clearTimeout(this.persistTimer);
            this.persistTimer = null;
        }
        if (this.persistDirty) {
            this.persist(this.state);
        }
    }
    setCliLoginChecker(checker) {
        this.isCliLoggedIn = checker;
        this.visible = this.computeVisible();
    }
    computeVisible() {
        return (0, config_1.getVisibleProviders)(this.configs.providers, {
            env: this.env,
            loadCustomModels: this.loadCustomModels,
            cliReady: this.cliReady,
            ...(this.resolveAccountCliEnv ? { resolveAccountCliEnv: this.resolveAccountCliEnv } : {}),
            ...(this.resolveCliBinary ? { resolveCliBinary: this.resolveCliBinary } : {}),
            ...(this.isCliLoggedIn ? { isCliLoggedIn: this.isCliLoggedIn } : {}),
        });
    }
    commit(mutate) {
        mutate(this.state);
        const nowMs = this.now();
        if ((0, taskHistoryState_1.isObject)(this.state.sessionSettings)) {
            const pruned = (0, taskHistoryState_1.sanitizeSessionSettings)(this.state.sessionSettings, nowMs, { providers: this.configs.providers.providers, tiers: this.configs.tiers.tiers }, this.state.routing);
            if (pruned)
                this.state.sessionSettings = pruned;
            else
                delete this.state.sessionSettings;
        }
        this.state.updatedAt = (0, taskHistoryState_1.iso)(nowMs);
        this.persist(this.state);
        this.flush();
        return this.state;
    }
    /** Emit state + schema-dirty notifications synchronously to all listeners. */
    flush() {
        if (this.disposed)
            return;
        this.revision += 1;
        const snapshot = this.getPublicSnapshot();
        for (const fn of this.stateListeners) {
            try {
                fn(snapshot);
            }
            catch {
                /* listener errors are isolated */
            }
        }
        const next = (0, taskHistoryState_1.schemaFingerprint)(this.state, this.visible);
        if (next !== this.fingerprint) {
            this.fingerprint = next;
            for (const fn of this.schemaListeners) {
                try {
                    fn('state', snapshot);
                }
                catch {
                    /* isolated */
                }
            }
        }
    }
    getState() {
        return this.state;
    }
    /** REQ-029 — list non-expired session override entries (newest first). */
    listSessionSettings(nowMs = this.now()) {
        return (0, taskHistoryState_1.listSessionSettingsFromState)(this.state, nowMs);
    }
    getSessionSettings(sessionIdInput, nowMs = this.now()) {
        return (0, taskHistoryState_1.getSessionSettingsFromState)(this.state, sessionIdInput, nowMs);
    }
    /** REQ-029 — effective state for a session (global values remain fallback). */
    getEffectiveState(sessionIdInput) {
        const sessionId = (0, types_1.normalizeSessionId)(sessionIdInput);
        if (!sessionId)
            return this.state;
        const entry = this.getSessionSettings(sessionId);
        if (!entry)
            return this.state;
        return (0, types_1.resolveEffectiveStateForSession)(this.state, sessionId);
    }
    /** REQ-029 — update per-session architecture and/or routing overrides. */
    setSessionSettings(sessionIdInput, patch) {
        const nowMs = this.now();
        const sessionId = (0, types_1.normalizeSessionId)(sessionIdInput);
        const mutate = (0, taskHistoryState_1.planSessionSettingsMutation)({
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
    setSessionAutoLevel(sessionIdInput, next) {
        const nowMs = this.now();
        return this.commit((state) => (0, taskHistoryState_1.setSessionAutoLevelInState)(state, sessionIdInput, next, nowMs));
    }
    /** REQ-029 — drop one session's overrides so it falls back to global defaults. */
    getProviderGroups() {
        return this.state.providerGroups ? { ...this.state.providerGroups } : {};
    }
    setProviderGroups(groups) {
        return this.commit((s) => {
            s.providerGroups = { ...groups };
        });
    }
    clearSessionSettings(sessionIdInput) {
        return this.commit((state) => (0, taskHistoryState_1.clearSessionSettingsInState)(state, sessionIdInput));
    }
    /**
     * REQ-010 — set or clear ONLY one session's architecture override.
     * Preserves routing/disabledProviders/providerPriority overrides and never touches global state.
     */
    setSessionArchitectureOverride(sessionIdInput, architectureInput) {
        const nowMs = this.now();
        return this.commit((state) => (0, taskHistoryState_1.applySessionArchitectureOverrideToState)(state, sessionIdInput, architectureInput, nowMs));
    }
    getConfigs() {
        return this.configs;
    }
    getCompactionConfig() {
        return { ...this.compaction };
    }
    setCompactionConfig(patch) {
        this.compaction = (0, contextCompactor_1.normalizeCompactionConfig)({ ...this.compaction, ...(patch ?? {}) });
        this.flush();
        return { ...this.compaction };
    }
    getVisibleProviders() {
        return this.visible;
    }
    /** Contract UI v3.6 §2 — refresh CLI readiness after login/re-probe. */
    setCliReady(ready) {
        const next = Boolean(ready);
        if (next === this.cliReady)
            return false;
        this.cliReady = next;
        this.visible = this.computeVisible();
        this.flush();
        return true;
    }
    getPublicSnapshot(deepseekStats, priorityOptions) {
        const localModelsStatus = this.localModelStatusProvider?.();
        const snapshotFor = (sourceId) => (0, workbuddyState_1.buildWorkbuddySourceSnapshotFor)({
            hubDir: this.hubDir,
            state: this.state,
            sourceId,
            provider: this.configs.providers.providers.find((p) => p.id === sourceId),
        });
        // Live computed priority (best-effort: fall back to raw visible order if data is incomplete).
        let priorityMap;
        try {
            priorityMap = (0, routingPlan_1.computeProviderPrioritySnapshot)(this.state, this.configs, {
                cliReady: this.cliReady,
                visibleProviders: this.visible,
                ...(priorityOptions?.now !== undefined ? { now: priorityOptions.now } : {}),
                ...(priorityOptions?.sessionId !== undefined ? { sessionId: priorityOptions.sessionId } : {}),
                ...(priorityOptions?.memoryScorer !== undefined ? { memoryScorer: priorityOptions.memoryScorer } : {}),
            });
        }
        catch {
            priorityMap = undefined;
        }
        const providers = this.visible
            .map((p) => {
            const computed = priorityMap?.get(p.id);
            return computed ? { ...p, computedPriority: computed } : { ...p };
        })
            .sort((a, b) => (a.computedPriority?.rank ?? Number.MAX_SAFE_INTEGER) -
            (b.computedPriority?.rank ?? Number.MAX_SAFE_INTEGER));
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
            workbuddyActiveSource: (0, workbuddyProfiles_1.normalizeWorkbuddySourceId)(this.state.workbuddyActiveSource) ?? workbuddyProfiles_1.WORKBUDDY_SOURCE_CN,
            workbuddySources: {
                [workbuddyProfiles_1.WORKBUDDY_SOURCE_CN]: snapshotFor(workbuddyProfiles_1.WORKBUDDY_SOURCE_CN),
                [workbuddyProfiles_1.WORKBUDDY_SOURCE_INTL]: snapshotFor(workbuddyProfiles_1.WORKBUDDY_SOURCE_INTL),
            },
        };
    }
    setRouting(patch) {
        const hasLockedTarget = Object.prototype.hasOwnProperty.call(patch, 'lockedTarget') && patch.lockedTarget !== undefined;
        let parsedLock;
        if (hasLockedTarget) {
            parsedLock = (0, types_1.validateRoutingTargetInput)(patch.lockedTarget, {
                providers: this.configs.providers.providers,
                tiers: this.configs.tiers.tiers,
            });
            if (!parsedLock.ok) {
                const error = new Error(parsedLock.hint ?? parsedLock.error ?? 'invalid_locked_target');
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
            if (patch.nativeTierFallbackMode === 'passthrough_with_warning' ||
                patch.nativeTierFallbackMode === 'block')
                state.routing.nativeTierFallbackMode = patch.nativeTierFallbackMode;
            if (patch.temporaryBoosts !== undefined) {
                const active = (0, quotaTierResolver_1.pruneExpiredTemporaryBoosts)(patch.temporaryBoosts, Date.now());
                if (active.length > 0)
                    state.routing.temporaryBoosts = active;
                else
                    delete state.routing.temporaryBoosts;
            }
        });
    }
    /**
     * Set (or refresh) a temporary additive priority boost for a provider.
     * Scoped to one session when `sessionId` is given, otherwise global routing.
     */
    setTemporaryBoost(input) {
        if (!input.providerId?.trim()) {
            (0, taskHistoryState_1.throwStateError)('invalid_provider_id', 'providerId is required', 'Provide a non-empty provider id for the temporary boost.');
        }
        const now = input.now ?? Date.now();
        const rawBoost = typeof input.boost === 'number' && Number.isFinite(input.boost)
            ? input.boost
            : quotaTierResolver_1.TEMP_BOOST_LEVEL_VALUES[input.level ?? 'high'];
        const boost = Math.max(1, Math.min(quotaTierResolver_1.MAX_TEMP_BOOST, Math.round(rawBoost)));
        const ttlMs = typeof input.ttlMs === 'number' && input.ttlMs > 0 ? input.ttlMs : quotaTierResolver_1.DEFAULT_TEMP_BOOST_TTL_MS;
        const entry = {
            providerId: input.providerId.trim(),
            boost,
            ...(input.level ? { level: input.level } : {}),
            ...(input.reason?.trim() ? { reason: input.reason.trim() } : {}),
            createdAt: now,
            expiresAt: now + ttlMs,
            ...(input.sessionId?.trim() ? { sessionId: input.sessionId.trim() } : {}),
        };
        const sid = (0, types_1.normalizeSessionId)(input.sessionId);
        let result = [];
        this.commit((state) => {
            if (sid) {
                if (!(0, taskHistoryState_1.isObject)(state.sessionSettings))
                    state.sessionSettings = {};
                const existing = (0, taskHistoryState_1.isObject)(state.sessionSettings[sid])
                    ? state.sessionSettings[sid]
                    : undefined;
                const baseRouting = existing?.routing
                    ? { ...existing.routing }
                    : {
                        allowAgentPickEngine: state.routing.allowAgentPickEngine,
                        lockedTarget: state.routing.lockedTarget,
                        ...(state.routing.paidFamilyOrder ? { paidFamilyOrder: state.routing.paidFamilyOrder } : {}),
                        ...(state.routing.nativeTierFallbackMode
                            ? { nativeTierFallbackMode: state.routing.nativeTierFallbackMode }
                            : {}),
                    };
                const pruned = (0, quotaTierResolver_1.pruneExpiredTemporaryBoosts)(baseRouting.temporaryBoosts, now);
                const key = (0, routingPlan_1.canonicalProviderId)(entry.providerId);
                const next = pruned.filter((e) => (0, routingPlan_1.canonicalProviderId)(e.providerId) !== key);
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
            const pruned = (0, quotaTierResolver_1.pruneExpiredTemporaryBoosts)(state.routing.temporaryBoosts, now);
            const key = (0, routingPlan_1.canonicalProviderId)(entry.providerId);
            const next = pruned.filter((e) => (0, routingPlan_1.canonicalProviderId)(e.providerId) !== key);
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
    clearTemporaryBoost(providerId, sessionId, now = Date.now()) {
        const sid = (0, types_1.normalizeSessionId)(sessionId);
        const rawId = typeof providerId === 'string' ? providerId.trim() : '';
        let remaining = [];
        this.commit((state) => {
            if (sid) {
                const existing = (0, taskHistoryState_1.isObject)(state.sessionSettings) && (0, taskHistoryState_1.isObject)(state.sessionSettings[sid])
                    ? state.sessionSettings[sid]
                    : undefined;
                if (!existing?.routing) {
                    remaining = [];
                    return;
                }
                const pruned = (0, quotaTierResolver_1.pruneExpiredTemporaryBoosts)(existing.routing.temporaryBoosts, now);
                const next = rawId
                    ? pruned.filter((e) => (0, routingPlan_1.canonicalProviderId)(e.providerId) !== (0, routingPlan_1.canonicalProviderId)(rawId))
                    : [];
                const routing = { ...existing.routing };
                if (next.length > 0)
                    routing.temporaryBoosts = next;
                else
                    delete routing.temporaryBoosts;
                state.sessionSettings[sid] = { ...existing, routing, updatedAt: now };
                remaining = next;
                return;
            }
            const pruned = (0, quotaTierResolver_1.pruneExpiredTemporaryBoosts)(state.routing.temporaryBoosts, now);
            const next = rawId
                ? pruned.filter((e) => (0, routingPlan_1.canonicalProviderId)(e.providerId) !== (0, routingPlan_1.canonicalProviderId)(rawId))
                : [];
            if (next.length > 0)
                state.routing.temporaryBoosts = next;
            else
                delete state.routing.temporaryBoosts;
            remaining = next;
        });
        return remaining;
    }
    /** Single source of truth for explicit lock/unlock: null/""/"auto" unlock and clear stale targets. */
    setLockedTarget(rawTarget) {
        if (rawTarget === undefined)
            return this.getState();
        const parsed = (0, types_1.validateRoutingTargetInput)(rawTarget, {
            providers: this.configs.providers.providers,
            tiers: this.configs.tiers.tiers,
        });
        if (!parsed.ok) {
            const error = new Error(parsed.hint ?? parsed.error ?? 'invalid_locked_target');
            error.code = parsed.error ?? 'invalid_locked_target';
            error.hint = parsed.hint;
            throw error;
        }
        return this.setRouting({
            allowAgentPickEngine: parsed.isUnlock,
            lockedTarget: parsed.canonical,
        });
    }
    getWorkbuddyActiveSource() {
        return (0, workbuddyProfiles_1.normalizeWorkbuddySourceId)(this.state.workbuddyActiveSource) ?? workbuddyProfiles_1.WORKBUDDY_SOURCE_CN;
    }
    getWorkbuddySourceState(sourceId) {
        return (0, workbuddyState_1.getWorkbuddySourceState)(this.state, sourceId);
    }
    setWorkbuddyActiveSource(sourceId) {
        return this.commit((state) => {
            (0, workbuddyState_1.ensureWorkbuddySources)(state);
            state.workbuddyActiveSource = (0, workbuddyProfiles_1.normalizeWorkbuddySourceId)(sourceId) ?? workbuddyProfiles_1.WORKBUDDY_SOURCE_CN;
        });
    }
    setWorkbuddyConfig(patch, sourceIdOrOptions) {
        return this.commit((state) => (0, workbuddyState_1.applyWorkbuddyConfigPatch)(state, patch, sourceIdOrOptions));
    }
    setProviderSetting(providerId, patch) {
        return this.commit((state) => {
            const current = state.providerSettings[providerId] ?? {};
            const next = { ...current, ...patch };
            if (Array.isArray(patch.modelWhitelist)) {
                const cleaned = Array.from(new Set(patch.modelWhitelist
                    .filter((m) => typeof m === 'string' && m.trim().length > 0)
                    .map((m) => m.trim())));
                if (cleaned.length > 0)
                    next.modelWhitelist = cleaned;
                else
                    delete next.modelWhitelist;
            }
            state.providerSettings[providerId] = next;
        });
    }
    setPinnedSlots(slots) {
        return this.commit((state) => {
            state.ui.pinnedSlots = (0, taskHistoryState_1.clampPinned)(slots);
        });
    }
    setCapsuleMetric(metric) {
        return this.commit((state) => {
            state.ui.capsuleMetric = (0, taskHistoryState_1.normalizeCapsuleMetric)(metric);
        });
    }
    getLocalModelLifecycleConfig() {
        return (0, localModelLifecycle_1.normalizeLocalModelIdleConfig)(this.state.localModelLifecycle);
    }
    setLocalModelLifecycleConfig(patch) {
        return this.commit((state) => {
            state.localModelLifecycle = (0, localModelLifecycle_1.normalizeLocalModelIdleConfig)(patch, (0, localModelLifecycle_1.normalizeLocalModelIdleConfig)(state.localModelLifecycle));
        });
    }
    getWebAccessConfig() {
        return (0, webTools_1.normalizeWebAccessConfig)(this.state.webAccess, webTools_1.DEFAULT_WEB_ACCESS_CONFIG);
    }
    setWebAccessConfig(patch) {
        return this.commit((state) => {
            state.webAccess = (0, webTools_1.normalizeWebAccessConfig)(patch, this.getWebAccessConfig());
        });
    }
    getAgentAutoTuneState() {
        return (0, autoTune_1.normalizeAgentAutoTuneState)(this.state.agentAutoTune);
    }
    /** Local HUD-only mode setter (never exposed to Agent MCP/HTTP). */
    setAgentAutoTuneMode(mode) {
        const nowMs = this.now();
        this.commit((state) => (0, taskHistoryState_1.setAgentAutoTuneModeInState)(state, mode, nowMs));
        return this.getAgentAutoTuneState();
    }
    autoTuneBridge() {
        return {
            commit: (mutate) => this.commit(mutate),
            nowMs: () => this.now(),
            currentState: () => this.getAgentAutoTuneState(),
        };
    }
    proposeOrApplyAutoTune(input) {
        return (0, taskHistoryState_1.proposeOrApplyAutoTuneWithBridge)(this.autoTuneBridge(), input);
    }
    reviewAutoTuneProposal(proposalId, action) {
        return (0, taskHistoryState_1.reviewAutoTuneProposalWithBridge)(this.autoTuneBridge(), proposalId, action);
    }
    rollbackAutoTune(snapshotId) {
        return (0, taskHistoryState_1.rollbackAutoTuneWithBridge)(this.autoTuneBridge(), snapshotId);
    }
    setLocalModelStatusProvider(provider) {
        this.localModelStatusProvider = provider;
    }
    /** REQ-022 — switch main-agent architecture; Solo remembers the previous non-solo mode for one-click restore. */
    setArchitectureMode(modeInput, opts = {}) {
        return this.commit((state) => (0, taskHistoryState_1.applyArchitectureModeToState)(state, modeInput, opts));
    }
    /** REQ-022 — update the persisted Custom architecture rule without changing mode. */
    setCustomArchitectureRule(patch) {
        return this.commit((state) => (0, taskHistoryState_1.applyCustomArchitectureRuleToState)(state, patch));
    }
    /** REQ-023 — bounded peer-review policy switch (placeholder wired in Batch 1). */
    setPeerReviewPolicy(patch) {
        return this.commit((state) => (0, taskHistoryState_1.applyPeerReviewPolicyToState)(state, patch));
    }
    /** REQ-015 MVP2+ — normalized MainAgent state (derived lazily when not yet persisted). */
    getMainAgentState() {
        const fallback = (0, mainAgentState_1.deriveDefaultMainAgentState)(this.state);
        const current = (0, mainAgentState_1.normalizeMainAgentState)(this.state.mainAgent, fallback) ?? fallback;
        return (0, contractV1_1.resolveArchitecturePolicy)(this.state.architecture).dispatchOnly && current.operatingMode !== 'packet_only'
            ? { ...current, operatingMode: 'packet_only' }
            : current;
    }
    /** REQ-015 MVP2+ — public MainAgent view + takeover candidates + guard telemetry. */
    getMainAgentView() {
        return (0, mainAgentState_1.buildMainAgentView)({ state: this.state, providers: this.visible, env: this.env ?? process.env, now: this.now() });
    }
    /** REQ-015 MVP2+ — switch operating mode (direct | packet_only) and clamp return-token cap. */
    setMainAgentOperatingMode(modeInput, opts = {}) {
        const mode = (0, mainAgentState_1.normalizeMainAgentOperatingMode)(modeInput);
        if (!mode)
            (0, taskHistoryState_1.throwStateError)('invalid_main_agent_mode', 'MainAgent operating mode must be "direct" or "packet_only".', 'Use one of: direct, packet_only.');
        if ((0, contractV1_1.resolveArchitecturePolicy)(this.state.architecture).dispatchOnly && mode === 'direct') {
            throw new contractV1_1.ContractViolationError('BOSS_IMPLEMENTATION_FORBIDDEN', 'BOSS architecture is dispatch-and-verify only; direct implementation is forbidden.', 409, { mode: 'boss' });
        }
        const state = this.commit((draft) => {
            const base = this.getMainAgentState();
            const maxReturnTokens = opts.maxReturnTokens !== undefined
                ? (0, mainAgentState_1.normalizeMainAgentMaxTokens)(opts.maxReturnTokens, base.maxReturnTokens) : base.maxReturnTokens;
            draft.mainAgent = { ...base, operatingMode: mode, maxReturnTokens };
        });
        return { state, mainAgent: this.getMainAgentView() };
    }
    /** REQ-015 MVP2+ — lossless promote/switch takeover with Solo/DeepSeek guards re-checked. */
    takeoverMainAgent(payload, opts = {}) {
        const request = (0, mainAgentState_1.parseMainAgentTakeoverRequest)(payload);
        const result = (0, mainAgentState_1.planMainAgentTakeover)({
            current: this.getMainAgentState(), request, providers: this.visible, tasks: this.state.tasks, cooldowns: this.state.cooldowns,
            ...(this.state.disabledProviders ? { disabledProviders: this.state.disabledProviders } : {}),
            selectedModels: (0, mainAgentState_1.collectMainAgentSelectedModels)(this.state),
            ...(this.state.architecture?.mode ? { architectureMode: this.state.architecture.mode } : {}),
            env: opts.env ?? this.env ?? process.env, now: this.now(),
        });
        const state = this.commit((draft) => { draft.mainAgent = result.nextState; });
        return { state, action: request.action, handoff: result.handoff, mainAgent: this.getMainAgentView() };
    }
    /** Atomically update a provider's credential/endpoint, reload configs, and return the public snapshot. */
    updateProviderConfig(providerId, patch) {
        (0, config_1.updateProviderConfigInFile)(this.hubDir, providerId, patch);
        this.reloadConfigs();
        this.markProviderAvailable(providerId);
        return this.getPublicSnapshot();
    }
    /** Record a classified provider failure into the auto-recovering availability ledger. */
    recordProviderFailure(providerId, error, opts) {
        const key = (0, providerAvailability_1.normalizeProviderKey)(providerId);
        if (!key)
            return null;
        // Concurrent busy/occupancy errors must never trigger long-term unavailability.
        if ((0, providerAvailability_1.isBusyOccupancyError)(error, opts?.fallbackKind))
            return null;
        const nowMs = this.now();
        const prior = this.state.providerAvailability?.[key];
        const recentlyHealthy = (0, providerAvailability_1.wasProviderRecentlyHealthy)(key, this.state.tasks || [], nowMs);
        const classified = (0, providerAvailability_1.classifyProviderFailure)(error, {
            providerId: key,
            fallbackKind: opts?.fallbackKind,
            retryAfterSec: opts?.retryAfterSec,
            priorFailureCount: prior?.failureCount ?? 0,
            recentlyHealthy,
        });
        const modelId = typeof opts?.modelId === 'string' ? opts.modelId.trim() : '';
        const recordModelCooldown = (reason, sec) => {
            if (!modelId || modelId === '*')
                return;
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
        let saved = null;
        this.commit((draft) => {
            if (!draft.providerAvailability)
                draft.providerAvailability = {};
            saved = (0, providerAvailability_1.markProviderUnavailable)(draft.providerAvailability, {
                providerId: key,
                reason: classified.reason,
                detail: classified.detail,
                actionHint: classified.actionHint,
                recoverAfterSec: classified.recoverAfterSec,
                errorCode: classified.errorCode,
                taskId: opts?.taskId,
            }, nowMs);
        });
        return saved;
    }
    /** Mark a provider available again (called on task success, login recovery, or recheck). */
    markProviderAvailable(providerId) {
        const key = (0, providerAvailability_1.normalizeProviderKey)(providerId);
        if (!key || !this.state.providerAvailability?.[key])
            return false;
        let cleared = false;
        this.commit((draft) => {
            cleared = (0, providerAvailability_1.markProviderAvailable)(draft.providerAvailability, key);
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
    getLearnedMaxConcurrency(providerId) {
        const key = (0, providerAvailability_1.normalizeProviderKey)(providerId);
        if (!key)
            return undefined;
        const rec = this.state.providerConcurrencyCaps?.[key];
        if (!rec)
            return undefined;
        const raw = rec.maxConcurrency;
        if (typeof raw !== 'number' || !Number.isFinite(raw))
            return undefined;
        return Math.max(1, Math.floor(raw));
    }
    /**
     * Record a concurrency-induced error for a provider using AIMD memory.
     * - Requires `currentConcurrency >= 2` (single-flight RPM 429s never shrink AIMD cap).
     * - Optional `debounceWindowMs` collapses burst 429s into a single reduction.
     * - When in `probing` state, rolls back cleanly to `preProbeCap` (no double penalty)
     *   and exponentially backs off the probe interval (60s -> 30m).
     */
    recordProviderConcurrencyError(providerId, currentConcurrency, reason, options) {
        const key = (0, providerAvailability_1.normalizeProviderKey)(providerId);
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
        if (debounceWindowMs > 0 &&
            existingRec &&
            typeof existingRec.lastDebounceAt === 'number' &&
            now - existingRec.lastDebounceAt < debounceWindowMs) {
            return existing ?? Math.max(1, observed - 1);
        }
        const prevInterval = typeof existingRec?.probeIntervalMs === 'number' && Number.isFinite(existingRec.probeIntervalMs)
            ? Math.max(60000, existingRec.probeIntervalMs)
            : 60000;
        let nextCap;
        let nextProbeIntervalMs = prevInterval;
        if (existingRec?.state === 'probing' && typeof existingRec.preProbeCap === 'number') {
            // Probe failure: roll back to preProbeCap without double multiplicative penalty.
            nextCap = Math.max(1, Math.floor(existingRec.preProbeCap));
            nextProbeIntervalMs = Math.min(1800000, prevInterval * 2);
        }
        else {
            nextCap = Math.max(1, Math.min(existing ?? observed, observed) - 1);
            if (existingRec?.state === 'backed_off') {
                nextProbeIntervalMs = Math.min(1800000, Math.floor(prevInterval * 1.5));
            }
        }
        if (!key)
            return nextCap;
        const trimmedReason = reason ? String(reason).slice(0, 120) : '';
        this.commit((draft) => {
            if (!draft.providerConcurrencyCaps)
                draft.providerConcurrencyCaps = {};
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
    recordProviderConcurrencySuccess(providerId, options) {
        const key = (0, providerAvailability_1.normalizeProviderKey)(providerId);
        if (!key)
            return;
        if (!this.state.providerConcurrencyCaps?.[key])
            return;
        const now = this.now();
        const physicalCap = typeof options?.physicalCap === 'number' && Number.isFinite(options.physicalCap)
            ? Math.max(1, Math.min(16, Math.floor(options.physicalCap)))
            : 4;
        this.commit((draft) => {
            const rec = draft.providerConcurrencyCaps?.[key];
            if (!rec)
                return;
            const prior = typeof rec.consecutiveSuccesses === 'number' && Number.isFinite(rec.consecutiveSuccesses)
                ? rec.consecutiveSuccesses
                : 0;
            rec.consecutiveSuccesses = prior + 1;
            const priorSat = typeof rec.saturatedSuccesses === 'number' && Number.isFinite(rec.saturatedSuccesses)
                ? rec.saturatedSuccesses
                : 0;
            const idleDecayed = now - (rec.lastReducedAt || 0) >= 3600000;
            const nextSat = options?.wasSaturated || idleDecayed ? priorSat + 1 : priorSat;
            rec.saturatedSuccesses = nextSat;
            const state = rec.state ?? 'backed_off';
            const nextProbeAt = typeof rec.nextProbeAt === 'number' ? rec.nextProbeAt : (rec.lastReducedAt || 0) + 60000;
            if (state === 'backed_off' && rec.maxConcurrency < physicalCap) {
                if ((now >= nextProbeAt && nextSat >= 3) || idleDecayed) {
                    rec.preProbeCap = rec.maxConcurrency;
                    rec.maxConcurrency = Math.min(physicalCap, rec.maxConcurrency + 1);
                    rec.state = 'probing';
                    rec.saturatedSuccesses = 0;
                }
            }
            else if (state === 'probing' && nextSat >= 3) {
                rec.state = 'steady';
                delete rec.preProbeCap;
                rec.probeIntervalMs = 60000;
                rec.saturatedSuccesses = 0;
                if (rec.maxConcurrency >= physicalCap) {
                    delete draft.providerConcurrencyCaps?.[key];
                }
            }
        });
    }
    /** Acknowledge unavailable-provider HUD alerts (clears capsule badge + yellow banner, keeps provider detail notice). */
    acknowledgeProviderAlerts(providerIds) {
        const nowMs = this.now();
        let acknowledged = 0;
        this.commit((draft) => {
            acknowledged = (0, providerAvailability_1.acknowledgeProviderAlerts)(draft.providerAvailability, providerIds, nowMs);
        });
        return { ok: true, acknowledged };
    }
    /** Re-evaluate a provider's local login/credit preflight and restore it if clear. */
    recheckProviderAvailability(providerId) {
        const key = (0, providerAvailability_1.normalizeProviderKey)(providerId);
        const nowMs = this.now();
        const stateWithoutPersisted = { ...this.state, providerAvailability: undefined };
        const preflight = (0, providerAvailability_1.evaluateProviderPreflight)(key, stateWithoutPersisted, nowMs);
        if (!preflight.unavailable) {
            this.markProviderAvailable(key);
            return { ok: true, providerId: key, available: true, record: null };
        }
        let rec = null;
        this.commit((draft) => {
            if (!draft.providerAvailability)
                draft.providerAvailability = {};
            rec = (0, providerAvailability_1.markProviderUnavailable)(draft.providerAvailability, {
                providerId: key,
                reason: preflight.reason ?? 'transient_failure',
                detail: preflight.detail,
                actionHint: preflight.actionHint,
                recoverAt: preflight.recoverAt ?? null,
            }, nowMs);
        });
        return { ok: true, providerId: key, available: false, record: rec };
    }
    /** Atomically append a new custom provider, reload configs, and return the public snapshot. */
    addProvider(input) {
        (0, config_1.addProviderToConfigFile)(this.hubDir, input);
        this.reloadConfigs();
        return this.getPublicSnapshot();
    }
    /**
     * Phase 2B — hard-delete a user-created provider and purge all of its references
     * from HubState. Built-in / custom_models / not-found ids are rejected with the
     * coded errors raised by `deleteProviderFromConfigFile` before any state mutation.
     */
    deleteProvider(providerId, opts) {
        const id = typeof providerId === 'string' ? providerId.trim() : '';
        const visible = this.visible.find((entry) => entry.id === id);
        if (visible?.source === 'custom_models') {
            throw new config_1.HubConfigError('custom_models_readonly', 'custom_models providers are read-only; disable in Hub or promote to a Hub provider instead', 403);
        }
        // Delegates to config: coded errors for builtin (403) / not-found (404) / invalid id (400).
        (0, config_1.deleteProviderFromConfigFile)(this.hubDir, providerId, opts);
        // Refresh configs from disk without emitting, so the single commit below flushes
        // a consistent snapshot carrying both fresh providers and the cleaned state.
        try {
            this.refreshConfigs();
        }
        catch {
            /* keep previous configs on reload failure */
        }
        this.commit((state) => {
            cleanupProviderState(state, id);
        });
        return this.getPublicSnapshot();
    }
    /** Enable or disable a provider (globally or scoped to a single session per REQ-039). */
    setProviderDisabled(providerId, disabled, sessionIdInput) {
        const id = typeof providerId === 'string' ? providerId.trim() : '';
        if (!id)
            return this.state;
        const sessionId = (0, types_1.normalizeSessionId)(sessionIdInput);
        if (sessionId) {
            const nowMs = this.now();
            return this.commit((state) => {
                if (!(0, taskHistoryState_1.isObject)(state.sessionSettings))
                    state.sessionSettings = {};
                const existing = (0, taskHistoryState_1.isObject)(state.sessionSettings[sessionId])
                    ? state.sessionSettings[sessionId]
                    : undefined;
                const baseList = existing && Array.isArray(existing.disabledProviders)
                    ? existing.disabledProviders
                    : (state.disabledProviders ?? []);
                const set = new Set(baseList);
                if (disabled)
                    set.add(id);
                else
                    set.delete(id);
                state.sessionSettings[sessionId] = {
                    ...(existing ?? {}),
                    disabledProviders: [...set].sort(),
                    updatedAt: nowMs,
                };
            });
        }
        return this.commit((state) => {
            const set = new Set(state.disabledProviders ?? []);
            if (disabled)
                set.add(id);
            else
                set.delete(id);
            state.disabledProviders = [...set].sort();
        });
    }
    /** REQ-055 — replace the user-defined low-privacy provider group (global list of provider IDs). */
    setLowPrivacyProviders(providerIds) {
        if (!Array.isArray(providerIds)) {
            (0, taskHistoryState_1.throwStateError)('invalid_low_privacy_providers', 'providerIds must be an array', 'Provide an array of provider IDs to include in the low-privacy group.');
        }
        const normalized = (0, taskHistoryState_1.sanitizeLowPrivacyProviders)(providerIds);
        return this.commit((state) => {
            if (normalized.length > 0)
                state.lowPrivacyProviders = normalized;
            else
                delete state.lowPrivacyProviders;
        });
    }
    /**
     * REQ-055 — one-click disable/enable all low-privacy providers for one session only.
     * Never touches global disabledProviders or other sessions; effective resolution unions
     * the session's disabled list with global lowPrivacyProviders while the flag is true.
     */
    setLowPrivacyDisabled(disabled, sessionIdInput) {
        const nowMs = this.now();
        return this.commit((state) => (0, taskHistoryState_1.applyLowPrivacyDisabledToState)(state, disabled, sessionIdInput, nowMs));
    }
    /** REQ-059 — Read per-session Swarm settings (defaults: enabled=false, exclusiveWrite=true, allowWorkerSpawn=false). */
    getSessionSwarmSettings(sessionIdInput) {
        return (0, taskHistoryState_1.readSessionSwarmSettings)(this.state, sessionIdInput);
    }
    /** REQ-059 — Update per-session Swarm toggle / policy switches (HUD / IPC only). */
    setSessionSwarmSettings(sessionIdInput, patch) {
        const sessionId = (0, types_1.normalizeSessionId)(sessionIdInput);
        if (!sessionId) {
            (0, taskHistoryState_1.throwStateError)('invalid_session_id', 'Invalid session id', 'Provide a non-empty sessionId up to 128 characters without control characters or reserved keys.');
        }
        this.lastActiveSessionId = sessionId;
        const nowMs = this.now();
        return this.commit((state) => (0, taskHistoryState_1.applySessionSwarmSettingsToState)(state, sessionId, patch, nowMs));
    }
    /** REQ-059 — Return the most recently touched Swarm session id (in-memory). */
    getLastActiveSessionId() {
        return this.lastActiveSessionId;
    }
    /** REQ-059 — Return all session ids that currently have Swarm enabled. */
    getSwarmEnabledSessions() {
        return (0, taskHistoryState_1.swarmEnabledSessionIdsFromState)(this.state);
    }
    /** Update the user-defined subagent provider priority order and enabled flag (global or per-session REQ-039). */
    setProviderPriority(patch, sessionIdInput) {
        const sessionId = (0, types_1.normalizeSessionId)(sessionIdInput);
        if (sessionId) {
            const nowMs = this.now();
            return this.commit((state) => {
                if (!(0, taskHistoryState_1.isObject)(state.sessionSettings))
                    state.sessionSettings = {};
                const existing = (0, taskHistoryState_1.isObject)(state.sessionSettings[sessionId])
                    ? state.sessionSettings[sessionId]
                    : undefined;
                const current = (0, taskHistoryState_1.sanitizeProviderPriority)(existing?.providerPriority ?? state.providerPriority);
                const nextEnabled = typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled;
                const nextOrder = patch.order !== undefined ? (0, taskHistoryState_1.sanitizeProviderPriorityOrder)(patch.order) : current.order;
                state.sessionSettings[sessionId] = {
                    ...(existing ?? {}),
                    providerPriority: { enabled: nextEnabled, order: nextOrder },
                    updatedAt: nowMs,
                };
            });
        }
        return this.commit((state) => {
            const current = (0, taskHistoryState_1.sanitizeProviderPriority)(state.providerPriority);
            const nextEnabled = typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled;
            const nextOrder = patch.order !== undefined ? (0, taskHistoryState_1.sanitizeProviderPriorityOrder)(patch.order) : current.order;
            state.providerPriority = { enabled: nextEnabled, order: nextOrder };
        });
    }
    /** Set or clear a per-subagent model override policy. */
    setSubagentOverride(subagentKey, policy) {
        return this.commit((state) => {
            if (!subagentKey)
                return;
            if (!state.subagentOverrides)
                state.subagentOverrides = {};
            if (policy == null || policy.mode === 'inherit') {
                delete state.subagentOverrides[subagentKey];
                if (state.subagentDefaults) {
                    delete state.subagentDefaults[subagentKey];
                    if (Object.keys(state.subagentDefaults).length === 0)
                        delete state.subagentDefaults;
                }
                return;
            }
            if (policy.mode === 'free_then_cheap') {
                delete state.subagentOverrides[subagentKey];
                const clean = { strategy: 'free_then_cheap' };
                if ((0, taskHistoryState_1.isThinkingLevel)(policy.thinkingLevel))
                    clean.thinkingLevel = policy.thinkingLevel;
                if (!state.subagentDefaults)
                    state.subagentDefaults = {};
                state.subagentDefaults[subagentKey] = clean;
                return;
            }
            if (policy.mode === 'lock' || policy.mode === 'fixed') {
                const clean = { mode: 'lock' };
                if (typeof policy.target === 'string')
                    clean.target = policy.target;
                if ((0, taskHistoryState_1.isThinkingLevel)(policy.thinkingLevel))
                    clean.thinkingLevel = policy.thinkingLevel;
                state.subagentOverrides[subagentKey] = clean;
                if (state.subagentDefaults) {
                    delete state.subagentDefaults[subagentKey];
                    if (Object.keys(state.subagentDefaults).length === 0)
                        delete state.subagentDefaults;
                }
            }
        });
    }
    /** Set or clear a per-subagent default routing strategy. */
    setSubagentDefault(subagentKey, policy) {
        return this.commit((state) => {
            if (!subagentKey)
                return;
            if (policy == null) {
                if (state.subagentDefaults) {
                    delete state.subagentDefaults[subagentKey];
                    if (Object.keys(state.subagentDefaults).length === 0)
                        delete state.subagentDefaults;
                }
                return;
            }
            if (!(0, taskHistoryState_1.isSubagentDefaultStrategy)(policy.strategy))
                return;
            const clean = { strategy: policy.strategy };
            if ((0, taskHistoryState_1.isThinkingLevel)(policy.thinkingLevel))
                clean.thinkingLevel = policy.thinkingLevel;
            if (!state.subagentDefaults)
                state.subagentDefaults = {};
            state.subagentDefaults[subagentKey] = clean;
        });
    }
    /**
     * Prune every expired cooldown (ISO string or legacy numeric timestamp).
     * Called automatically on startup and before every setCooldown write.
     * Returns the number of removed entries.
     */
    pruneExpiredCooldowns(nowMs = this.now()) {
        const removed = (0, cooldownState_1.pruneExpiredCooldownsFromState)(this.state.cooldowns, nowMs);
        if (removed > 0)
            this.commit(() => undefined);
        return removed;
    }
    setCooldown(nodeKey, entry) {
        const nowMs = this.now();
        return this.commit((state) => {
            (0, cooldownState_1.setCooldownInState)(state, nodeKey, entry, nowMs, (providerId) => {
                (0, providerAvailability_1.markProviderAvailable)(state.providerAvailability, providerId);
            });
        });
    }
    /** REQ-056 — clear all active cooldowns for a provider / IDE worker node keys. */
    clearCooldownsForProvider(providerId) {
        const changed = (0, cooldownState_1.clearCooldownsForProviderInState)(this.state, providerId);
        if (changed)
            this.commit(() => undefined);
        return changed;
    }
    clearExpiredCooldowns() {
        const changed = (0, cooldownState_1.clearExpiredCooldownsInState)(this.state, this.now());
        if (changed)
            this.commit(() => undefined);
        return changed;
    }
    isCoolingDown(nodeKey) {
        return (0, cooldownState_1.isCoolingDownInState)(this.state, nodeKey, this.now());
    }
    updateQuota(snapshot) {
        return this.commit((state) => {
            state.quotas[snapshot.providerId] = snapshot;
            if (snapshot.providerId === 'deepseek' &&
                typeof snapshot.balance === 'number' &&
                Number.isFinite(snapshot.balance)) {
                state.deepseek.balanceCny = snapshot.balance;
            }
        });
    }
    /** Contract UI v3.6 §2 — atomically sync live DeepSeek balance into state + quotas. */
    syncDeepseekBalance(balanceCny, patch = {}) {
        return this.commit((state) => {
            const hasBalance = typeof balanceCny === 'number' && Number.isFinite(balanceCny);
            if (hasBalance)
                state.deepseek.balanceCny = balanceCny;
            if (!hasBalance && patch.balance === undefined)
                return;
            const prev = state.quotas.deepseek;
            const next = {
                ...(prev ?? {}),
                providerId: 'deepseek',
                driver: patch.driver ?? prev?.driver ?? 'balance_api',
                status: patch.status ?? prev?.status ?? 'ok',
                source: patch.source ?? prev?.source ?? 'deepseek_monitor',
                currency: patch.currency ?? prev?.currency ?? 'CNY',
                updatedAt: patch.updatedAt ?? new Date(this.now()).toISOString(),
                ...(hasBalance ? { balance: balanceCny } : {}),
                ...(patch.balance !== undefined ? { balance: patch.balance } : {}),
            };
            state.quotas.deepseek = next;
        });
    }
    upsertTask(task) {
        const nowMs = this.now();
        return this.commit((state) => (0, taskHistoryState_1.upsertTaskInState)(state, task, nowMs));
    }
    findTask(taskId) {
        return (0, taskHistoryState_1.findTaskInState)(this.state, taskId, this.now());
    }
    appendTaskLog(taskId, line) {
        const task = this.state.tasks.find((t) => t.taskId === taskId);
        if (!task)
            return;
        if (!(0, taskHistoryState_1.appendTaskLogToSnapshot)(task, line, this.now()))
            return;
        this.schedulePersist();
        this.flush();
    }
    emitFlash(event) {
        const full = { ...event, timestamp: this.now() };
        for (const fn of this.flashListeners) {
            try {
                fn(full);
            }
            catch {
                /* isolated */
            }
        }
        return full;
    }
    /** Reload config files from disk into memory without emitting events. */
    refreshConfigs() {
        this.configs = (0, config_1.loadHubConfigs)(this.hubDir);
        this.compaction = (0, contextCompactor_1.normalizeCompactionConfig)({
            ...this.configs.compaction,
            ...(this.compactionOverride ?? {}),
        });
        this.visible = this.computeVisible();
    }
    reloadConfigs() {
        try {
            this.refreshConfigs();
            this.flush();
        }
        catch {
            /* keep previous configs on reload failure */
        }
    }
    onStateChange(fn) {
        this.stateListeners.add(fn);
        return () => this.stateListeners.delete(fn);
    }
    onSchemaDirty(fn) {
        this.schemaListeners.add(fn);
        return () => this.schemaListeners.delete(fn);
    }
    onFlash(fn) {
        this.flashListeners.add(fn);
        return () => this.flashListeners.delete(fn);
    }
    dispose() {
        this.flushPendingPersist();
        this.disposed = true;
        this.watcher?.close();
        this.watcher = null;
        this.stateListeners.clear();
        this.schemaListeners.clear();
        this.flashListeners.clear();
    }
}
exports.HubStateStore = HubStateStore;
// ───────────────────────────── runtime.json ─────────────────────────────
function lstatOrNull(file) {
    try {
        return fs.lstatSync(file);
    }
    catch {
        return null;
    }
}
/** Read runtime.json safely (returns null if missing, symlink, or invalid). */
function readRuntimeFile(hubDir) {
    const file = path.join(hubDir, 'runtime.json');
    const stat = lstatOrNull(file);
    if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.size > 8192)
        return null;
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (parsed?.version !== 1 ||
            typeof parsed.port !== 'number' ||
            typeof parsed.pid !== 'number' ||
            typeof parsed.instance !== 'string' ||
            typeof parsed.token !== 'string') {
            return null;
        }
        return parsed;
    }
    catch {
        return null;
    }
}
/** Atomically write runtime.json (mode 0o600). Rejects symlinked targets. */
function writeRuntimeFile(hubDir, info) {
    const file = path.join(hubDir, 'runtime.json');
    fs.mkdirSync(hubDir, { recursive: true, mode: 0o700 });
    const existing = lstatOrNull(file);
    if (existing && existing.isSymbolicLink())
        throw new Error('Refusing to write runtime.json: symlink detected');
    const temporary = `${file}.${process.pid}.${(0, node_crypto_1.randomUUID)()}.tmp`;
    try {
        fs.writeFileSync(temporary, JSON.stringify(info, null, 2) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        fs.renameSync(temporary, file);
    }
    finally {
        if (fs.existsSync(temporary))
            fs.unlinkSync(temporary);
    }
    return file;
}
/** Remove runtime.json only when it belongs to `instance` (or when no instance is given). */
function removeRuntimeFile(hubDir, instance) {
    const file = path.join(hubDir, 'runtime.json');
    const stat = lstatOrNull(file);
    if (!stat || stat.isSymbolicLink())
        return;
    if (instance) {
        try {
            const current = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (current.instance && current.instance !== instance)
                return;
        }
        catch {
            return;
        }
    }
    try {
        fs.unlinkSync(file);
    }
    catch {
        /* already gone */
    }
}
var config_2 = require("./config");
Object.defineProperty(exports, "createDefaultProvidersConfig", { enumerable: true, get: function () { return config_2.createDefaultProvidersConfig; } });
Object.defineProperty(exports, "createDefaultTiersConfig", { enumerable: true, get: function () { return config_2.createDefaultTiersConfig; } });
var types_2 = require("./types");
Object.defineProperty(exports, "isProviderDisabled", { enumerable: true, get: function () { return types_2.isProviderDisabled; } });
var mainAgentState_2 = require("./state/mainAgentState");
Object.defineProperty(exports, "MAIN_AGENT_STATE_VERSION", { enumerable: true, get: function () { return mainAgentState_2.MAIN_AGENT_STATE_VERSION; } });
Object.defineProperty(exports, "DEFAULT_MAIN_AGENT_MAX_RETURN_TOKENS", { enumerable: true, get: function () { return mainAgentState_2.DEFAULT_MAIN_AGENT_MAX_RETURN_TOKENS; } });
Object.defineProperty(exports, "MAIN_AGENT_MIN_RETURN_TOKENS", { enumerable: true, get: function () { return mainAgentState_2.MAIN_AGENT_MIN_RETURN_TOKENS; } });
Object.defineProperty(exports, "MAIN_AGENT_MAX_RETURN_TOKENS", { enumerable: true, get: function () { return mainAgentState_2.MAIN_AGENT_MAX_RETURN_TOKENS; } });
Object.defineProperty(exports, "normalizeMainAgentMaxTokens", { enumerable: true, get: function () { return mainAgentState_2.normalizeMainAgentMaxTokens; } });
Object.defineProperty(exports, "normalizeMainAgentOperatingMode", { enumerable: true, get: function () { return mainAgentState_2.normalizeMainAgentOperatingMode; } });
Object.defineProperty(exports, "normalizeMainAgentPath", { enumerable: true, get: function () { return mainAgentState_2.normalizeMainAgentPath; } });
Object.defineProperty(exports, "mainAgentOwnerKey", { enumerable: true, get: function () { return mainAgentState_2.mainAgentOwnerKey; } });
Object.defineProperty(exports, "createDefaultMainAgentPermissions", { enumerable: true, get: function () { return mainAgentState_2.createDefaultMainAgentPermissions; } });
Object.defineProperty(exports, "createDefaultMainAgentState", { enumerable: true, get: function () { return mainAgentState_2.createDefaultMainAgentState; } });
Object.defineProperty(exports, "deriveDefaultMainAgentState", { enumerable: true, get: function () { return mainAgentState_2.deriveDefaultMainAgentState; } });
Object.defineProperty(exports, "normalizeMainAgentState", { enumerable: true, get: function () { return mainAgentState_2.normalizeMainAgentState; } });
Object.defineProperty(exports, "collectMainAgentSelectedModels", { enumerable: true, get: function () { return mainAgentState_2.collectMainAgentSelectedModels; } });
Object.defineProperty(exports, "listMainAgentCandidates", { enumerable: true, get: function () { return mainAgentState_2.listMainAgentCandidates; } });
Object.defineProperty(exports, "buildMainAgentView", { enumerable: true, get: function () { return mainAgentState_2.buildMainAgentView; } });
Object.defineProperty(exports, "evaluateMainAgentPermissions", { enumerable: true, get: function () { return mainAgentState_2.evaluateMainAgentPermissions; } });
Object.defineProperty(exports, "parseMainAgentTakeoverRequest", { enumerable: true, get: function () { return mainAgentState_2.parseMainAgentTakeoverRequest; } });
Object.defineProperty(exports, "planMainAgentTakeover", { enumerable: true, get: function () { return mainAgentState_2.planMainAgentTakeover; } });
Object.defineProperty(exports, "assertMainAgentPacketDispatchAllowed", { enumerable: true, get: function () { return mainAgentState_2.assertMainAgentPacketDispatchAllowed; } });
Object.defineProperty(exports, "buildMainAgentCompactReturn", { enumerable: true, get: function () { return mainAgentState_2.buildMainAgentCompactReturn; } });
var workbuddyState_2 = require("./state/workbuddyState");
Object.defineProperty(exports, "getWorkbuddySourceState", { enumerable: true, get: function () { return workbuddyState_2.getWorkbuddySourceState; } });
var taskHistoryState_2 = require("./state/taskHistoryState");
Object.defineProperty(exports, "MAX_PINNED_SLOTS", { enumerable: true, get: function () { return taskHistoryState_2.MAX_PINNED_SLOTS; } });
var cooldownState_2 = require("./state/cooldownState");
Object.defineProperty(exports, "cooldownUntilMs", { enumerable: true, get: function () { return cooldownState_2.cooldownUntilMs; } });
Object.defineProperty(exports, "isCooldownActive", { enumerable: true, get: function () { return cooldownState_2.isCooldownActive; } });
Object.defineProperty(exports, "pruneExpiredCooldownsFromState", { enumerable: true, get: function () { return cooldownState_2.pruneExpiredCooldownsFromState; } });
//# sourceMappingURL=stateStore.js.map