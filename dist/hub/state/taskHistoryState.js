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
exports.MAX_TASK_LOG_CHARS = exports.MAX_LOGS_PER_TASK = exports.MAX_TASKS = exports.MAX_PINNED_SLOTS = exports.AVAILABILITY_POLICY_VERSION = void 0;
exports.iso = iso;
exports.createDefaultState = createDefaultState;
exports.isObject = isObject;
exports.normalizeCapsuleMetric = normalizeCapsuleMetric;
exports.throwStateError = throwStateError;
exports.validateCustomArchitectureRulePatch = validateCustomArchitectureRulePatch;
exports.validatePeerReviewPatch = validatePeerReviewPatch;
exports.clampPinned = clampPinned;
exports.isThinkingLevel = isThinkingLevel;
exports.isSubagentDefaultStrategy = isSubagentDefaultStrategy;
exports.sanitizeSubagentOverrides = sanitizeSubagentOverrides;
exports.sanitizeSubagentDefaults = sanitizeSubagentDefaults;
exports.sanitizeDisabledProviders = sanitizeDisabledProviders;
exports.sanitizeLowPrivacyProviders = sanitizeLowPrivacyProviders;
exports.sanitizeProviderPriorityOrder = sanitizeProviderPriorityOrder;
exports.sanitizeProviderPriority = sanitizeProviderPriority;
exports.sanitizeSessionRouting = sanitizeSessionRouting;
exports.sanitizeSessionSettings = sanitizeSessionSettings;
exports.migrateState = migrateState;
exports.boundTaskLogs = boundTaskLogs;
exports.writeJsonAtomic = writeJsonAtomic;
exports.schemaFingerprint = schemaFingerprint;
exports.upsertTaskInState = upsertTaskInState;
exports.findTaskInState = findTaskInState;
exports.appendTaskLogToSnapshot = appendTaskLogToSnapshot;
exports.listSessionSettingsFromState = listSessionSettingsFromState;
exports.getSessionSettingsFromState = getSessionSettingsFromState;
exports.clearSessionSettingsInState = clearSessionSettingsInState;
exports.planSessionSettingsMutation = planSessionSettingsMutation;
exports.setSessionAutoLevelInState = setSessionAutoLevelInState;
exports.applySessionArchitectureOverrideToState = applySessionArchitectureOverrideToState;
exports.applyLowPrivacyDisabledToState = applyLowPrivacyDisabledToState;
exports.readSessionSwarmSettings = readSessionSwarmSettings;
exports.applySessionSwarmSettingsToState = applySessionSwarmSettingsToState;
exports.swarmEnabledSessionIdsFromState = swarmEnabledSessionIdsFromState;
exports.setAgentAutoTuneModeInState = setAgentAutoTuneModeInState;
exports.applyValidatedAutoTuneWithBridge = applyValidatedAutoTuneWithBridge;
exports.proposeOrApplyAutoTuneWithBridge = proposeOrApplyAutoTuneWithBridge;
exports.reviewAutoTuneProposalWithBridge = reviewAutoTuneProposalWithBridge;
exports.rollbackAutoTuneWithBridge = rollbackAutoTuneWithBridge;
exports.applyArchitectureModeToState = applyArchitectureModeToState;
exports.applyCustomArchitectureRuleToState = applyCustomArchitectureRuleToState;
exports.applyPeerReviewPolicyToState = applyPeerReviewPolicyToState;
/**
 * Task-history + hub-state persistence helpers — task snapshot trimming, log
 * bounding, state migration/sanitization and atomic JSON persistence.
 * Re-exported through ../stateStore where they were previously public.
 */
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
const node_crypto_1 = require("node:crypto");
const autoTune_1 = require("../autoTune");
const providerAvailability_1 = require("../providerAvailability");
const routingPlan_1 = require("../routingPlan");
/**
 * Policy epoch for startup self-healing of persisted providerAvailability / cooldowns.
 * Bump whenever failure-classification invariants tighten so stale lockouts from older
 * builds never survive a restart.
 */
exports.AVAILABILITY_POLICY_VERSION = 2;
const MAX_PERSISTED_LOCKOUT_MS = 24 * 60 * 60 * 1000;
const localModelLifecycle_1 = require("../localModelLifecycle");
const webTools_1 = require("../webTools");
const types_1 = require("../types");
const workbuddyProfiles_1 = require("../workbuddyProfiles");
const taskMetadata_1 = require("../taskMetadata");
const contextCompactor_1 = require("../contextCompactor");
const workbuddyState_1 = require("./workbuddyState");
const mainAgentState_1 = require("./mainAgentState");
const cooldownState_1 = require("./cooldownState");
exports.MAX_PINNED_SLOTS = 8;
exports.MAX_TASKS = 50;
exports.MAX_LOGS_PER_TASK = 40;
exports.MAX_TASK_LOG_CHARS = 300;
function iso(ms) {
    return new Date(ms).toISOString();
}
function createDefaultState(now) {
    const cnState = (0, workbuddyState_1.createDefaultWorkbuddySourceState)(workbuddyProfiles_1.WORKBUDDY_SOURCE_CN);
    const intlState = (0, workbuddyState_1.createDefaultWorkbuddySourceState)(workbuddyProfiles_1.WORKBUDDY_SOURCE_INTL);
    return {
        version: 1,
        updatedAt: iso(now),
        routing: { allowAgentPickEngine: true, lockedTarget: 'auto' },
        deepseek: { selectedModel: 'deepseek-chat', thinkingLevel: 'medium', balanceCny: null },
        workbuddy: cnState,
        workbuddySources: {
            [workbuddyProfiles_1.WORKBUDDY_SOURCE_CN]: cnState,
            [workbuddyProfiles_1.WORKBUDDY_SOURCE_INTL]: intlState,
        },
        workbuddyActiveSource: workbuddyProfiles_1.WORKBUDDY_SOURCE_CN,
        providerSettings: {},
        cooldowns: {},
        quotas: {},
        tasks: [],
        ui: { pinnedSlots: ['deepseek'] },
        subagentOverrides: {},
        disabledProviders: [],
        providerPriority: { enabled: false, order: [] },
        architecture: { mode: types_1.FRESH_INSTALL_ARCHITECTURE_MODE },
        peerReview: (0, types_1.createDefaultPeerReviewPolicy)(),
        localModelLifecycle: { ...localModelLifecycle_1.DEFAULT_LOCAL_MODEL_IDLE_CONFIG },
    };
}
function isObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}
const CAPSULE_METRIC_IDS = new Set([
    'auto',
    'rate',
    'quota',
    'today_tokens',
    'today_cost',
    'checkin',
]);
function normalizeCapsuleMetric(value) {
    return typeof value === 'string' && CAPSULE_METRIC_IDS.has(value)
        ? value
        : 'auto';
}
function throwStateError(code, message, hint) {
    const error = new Error(message);
    error.code = code;
    if (hint)
        error.hint = hint;
    throw error;
}
function validateCustomArchitectureRulePatch(raw) {
    if (!isObject(raw)) {
        throwStateError('invalid_custom_rule', 'customRule must be an object', 'Provide a structured CustomArchitectureRule object.');
    }
    const out = {};
    if (raw.version !== undefined && raw.version !== 1) {
        throwStateError('invalid_custom_rule_version', 'customRule.version must be 1');
    }
    for (const key of ['allowSubagents', 'allowDagOrchestrator', 'blindMainAgent']) {
        if (raw[key] === undefined)
            continue;
        if (typeof raw[key] !== 'boolean') {
            throwStateError('invalid_custom_rule', `customRule.${key} must be a boolean`);
        }
        out[key] = raw[key];
    }
    if (raw.maxSubagentTurns !== undefined) {
        if (raw.maxSubagentTurns === null) {
            out.maxSubagentTurns = null;
        }
        else if (typeof raw.maxSubagentTurns !== 'number' || !Number.isFinite(raw.maxSubagentTurns)) {
            throwStateError('invalid_custom_rule', 'customRule.maxSubagentTurns must be a finite number or null');
        }
        else {
            out.maxSubagentTurns = Math.min(100, Math.max(1, Math.round(raw.maxSubagentTurns)));
        }
    }
    if (raw.allowedTiers !== undefined) {
        if (raw.allowedTiers === null) {
            out.allowedTiers = null;
        }
        else if (!Array.isArray(raw.allowedTiers) ||
            raw.allowedTiers.some((entry) => typeof entry !== 'string')) {
            throwStateError('invalid_custom_rule', 'customRule.allowedTiers must be an array of strings or null');
        }
        else {
            out.allowedTiers = raw.allowedTiers;
        }
    }
    if (raw.customPromptSnippet !== undefined) {
        if (raw.customPromptSnippet === null) {
            out.customPromptSnippet = null;
        }
        else if (typeof raw.customPromptSnippet !== 'string') {
            throwStateError('invalid_custom_rule', 'customRule.customPromptSnippet must be a string or null');
        }
        else {
            out.customPromptSnippet = raw.customPromptSnippet;
        }
    }
    return out;
}
function validatePeerReviewPatch(raw) {
    if (!isObject(raw)) {
        throwStateError('invalid_peer_review_policy', 'peerReview patch must be an object');
    }
    const out = {};
    let touched = false;
    if (raw.enabled !== undefined) {
        if (typeof raw.enabled !== 'boolean') {
            throwStateError('invalid_peer_review_policy', 'peerReview.enabled must be a boolean');
        }
        out.enabled = raw.enabled;
        touched = true;
    }
    if (raw.maxRounds !== undefined) {
        if (typeof raw.maxRounds !== 'number' || !Number.isFinite(raw.maxRounds)) {
            throwStateError('invalid_peer_review_policy', 'peerReview.maxRounds must be a finite number (1 or 2)');
        }
        const rounded = Math.min(2, Math.max(1, Math.round(raw.maxRounds)));
        out.maxRounds = rounded === 2 ? 2 : 1;
        touched = true;
    }
    if (raw.reviewerStrategy !== undefined) {
        if (typeof raw.reviewerStrategy !== 'string' ||
            !types_1.PEER_REVIEW_STRATEGIES.includes(raw.reviewerStrategy)) {
            throwStateError('invalid_peer_review_policy', `peerReview.reviewerStrategy must be one of: ${types_1.PEER_REVIEW_STRATEGIES.join(', ')}`);
        }
        out.reviewerStrategy = raw.reviewerStrategy;
        touched = true;
    }
    if (raw.maxReviewCostUsd !== undefined) {
        if (typeof raw.maxReviewCostUsd !== 'number' || !Number.isFinite(raw.maxReviewCostUsd)) {
            throwStateError('invalid_peer_review_policy', 'peerReview.maxReviewCostUsd must be a finite number');
        }
        out.maxReviewCostUsd = Math.max(0, Math.min(1000, raw.maxReviewCostUsd));
        touched = true;
    }
    if (raw.stopOnPassOrNoDiff !== undefined) {
        if (typeof raw.stopOnPassOrNoDiff !== 'boolean') {
            throwStateError('invalid_peer_review_policy', 'peerReview.stopOnPassOrNoDiff must be a boolean');
        }
        out.stopOnPassOrNoDiff = raw.stopOnPassOrNoDiff;
        touched = true;
    }
    if (raw.onExhausted !== undefined) {
        if (typeof raw.onExhausted !== 'string' ||
            !types_1.PEER_REVIEW_ON_EXHAUSTED.includes(raw.onExhausted)) {
            throwStateError('invalid_peer_review_policy', `peerReview.onExhausted must be one of: ${types_1.PEER_REVIEW_ON_EXHAUSTED.join(', ')}`);
        }
        out.onExhausted = raw.onExhausted;
        touched = true;
    }
    if (!touched) {
        throwStateError('peer_review_fields_required', 'Provide at least one peerReview field to update');
    }
    return out;
}
function clampPinned(slots) {
    if (!Array.isArray(slots))
        return [];
    const seen = new Set();
    const out = [];
    for (const slot of slots) {
        if (typeof slot !== 'string' || !slot || seen.has(slot))
            continue;
        // The Subject Harness keystone (Overview) is always slot 1 and never counts toward favorites.
        if (slot === 'overview')
            continue;
        seen.add(slot);
        out.push(slot);
        if (out.length >= exports.MAX_PINNED_SLOTS)
            break;
    }
    return out;
}
const SUBAGENT_OVERRIDE_MODES = [
    'inherit',
    'lock',
    'fixed',
    'free_then_cheap',
];
const SUBAGENT_DEFAULT_STRATEGIES = [
    'free_first',
    'free_then_cheap',
    'cheap_workhorse',
    'workbuddy_or_workhorse',
];
function isThinkingLevel(value) {
    return value === 'off' || value === 'low' || value === 'medium' || value === 'high';
}
const PROVIDER_UNAVAILABLE_REASON_VALUES = new Set([
    'not_logged_in',
    'membership_required',
    'no_credits',
    'quota_exhausted',
    'rate_limited',
    'model_unavailable',
    'transient_failure',
]);
function isProviderUnavailableReason(value) {
    return typeof value === 'string' && PROVIDER_UNAVAILABLE_REASON_VALUES.has(value);
}
function isSubagentDefaultStrategy(value) {
    return typeof value === 'string' && SUBAGENT_DEFAULT_STRATEGIES.includes(value);
}
/** Sanitize a persisted subagentOverrides map into a clean record. */
function sanitizeSubagentOverrides(raw) {
    const out = {};
    if (!isObject(raw))
        return out;
    for (const [key, value] of Object.entries(raw)) {
        if (typeof key !== 'string' || !key || !isObject(value))
            continue;
        const mode = value.mode;
        if (typeof mode !== 'string' || !SUBAGENT_OVERRIDE_MODES.includes(mode))
            continue;
        const policy = { mode: mode };
        if (typeof value.target === 'string')
            policy.target = value.target;
        if (isThinkingLevel(value.thinkingLevel))
            policy.thinkingLevel = value.thinkingLevel;
        out[key] = policy;
    }
    return out;
}
/** Sanitize a persisted subagentDefaults map into a clean record. */
function sanitizeSubagentDefaults(raw) {
    const out = {};
    if (!isObject(raw))
        return out;
    for (const [key, value] of Object.entries(raw)) {
        if (typeof key !== 'string' || !key || !isObject(value))
            continue;
        if (!isSubagentDefaultStrategy(value.strategy))
            continue;
        const policy = { strategy: value.strategy };
        if (isThinkingLevel(value.thinkingLevel))
            policy.thinkingLevel = value.thinkingLevel;
        out[key] = policy;
    }
    return out;
}
function sanitizeDisabledProviders(raw) {
    if (!Array.isArray(raw))
        return [];
    const seen = new Set();
    for (const item of raw) {
        if (typeof item === 'string' && item.trim())
            seen.add(item.trim());
    }
    return [...seen].sort();
}
const MAX_LOW_PRIVACY_PROVIDERS = 256;
function sanitizeLowPrivacyProviders(raw) {
    if (!Array.isArray(raw))
        return [];
    const seen = new Set();
    for (const item of raw) {
        if (seen.size >= MAX_LOW_PRIVACY_PROVIDERS)
            break;
        if (typeof item !== 'string')
            continue;
        const trimmed = item.trim();
        if (!trimmed || trimmed.length > 128 || /[\u0000-\u001f\u007f]/.test(trimmed))
            continue;
        seen.add(trimmed);
    }
    return [...seen].sort();
}
const PROVIDER_PRIORITY_ALIAS_EXPANSIONS = {
    workbuddy: ['workbuddy-cn', 'workbuddy-intl'],
    workbuddy_cli: ['workbuddy-cn', 'workbuddy-intl'],
    'wb-cn': ['workbuddy-cn'],
    cn: ['workbuddy-cn'],
    'wb-intl': ['workbuddy-intl'],
    intl: ['workbuddy-intl'],
};
function sanitizeProviderPriorityOrder(raw) {
    if (!Array.isArray(raw))
        return [];
    const seen = new Set();
    const out = [];
    const push = (value) => {
        if (!value || seen.has(value))
            return;
        seen.add(value);
        out.push(value);
    };
    for (const item of raw) {
        if (typeof item !== 'string')
            continue;
        const trimmed = item.trim();
        if (!trimmed)
            continue;
        const lower = trimmed.toLowerCase();
        const expanded = PROVIDER_PRIORITY_ALIAS_EXPANSIONS[lower];
        if (expanded) {
            for (const key of expanded)
                push(key);
        }
        else if (lower === 'workbuddy-cn' || lower === 'workbuddy-intl') {
            push(lower);
        }
        else {
            push(trimmed);
        }
    }
    return out;
}
function sanitizeProviderPriority(raw) {
    if (!isObject(raw))
        return { enabled: false, order: [] };
    return {
        enabled: raw.enabled === true,
        order: sanitizeProviderPriorityOrder(raw.order),
    };
}
/** Merge a persisted (possibly older) state document onto defaults. */
function sanitizeSessionRouting(raw, base, targetCtx) {
    if (!isObject(raw))
        return undefined;
    const out = {
        allowAgentPickEngine: base.allowAgentPickEngine,
        lockedTarget: base.lockedTarget,
        ...(base.paidFamilyOrder ? { paidFamilyOrder: base.paidFamilyOrder } : {}),
        ...(base.nativeTierFallbackMode ? { nativeTierFallbackMode: base.nativeTierFallbackMode } : {}),
    };
    if (typeof raw.allowAgentPickEngine === 'boolean') {
        out.allowAgentPickEngine = raw.allowAgentPickEngine;
    }
    if (typeof raw.lockedTarget === 'string') {
        const parsed = (0, types_1.validateRoutingTargetInput)(raw.lockedTarget, targetCtx);
        if (parsed.ok) {
            out.lockedTarget = parsed.canonical;
        }
        else {
            out.lockedTarget = 'auto';
            if (typeof raw.allowAgentPickEngine !== 'boolean')
                out.allowAgentPickEngine = true;
        }
    }
    if (raw.paidFamilyOrder === 'workbuddy_first' || raw.paidFamilyOrder === 'api_first') {
        out.paidFamilyOrder = raw.paidFamilyOrder;
    }
    if (raw.nativeTierFallbackMode === 'passthrough_with_warning' ||
        raw.nativeTierFallbackMode === 'block') {
        out.nativeTierFallbackMode = raw.nativeTierFallbackMode;
    }
    return out;
}
function sanitizeSessionSettings(raw, now, targetCtx, baseRouting) {
    if (!isObject(raw))
        return undefined;
    const fallbackRouting = baseRouting ?? { allowAgentPickEngine: true, lockedTarget: 'auto' };
    const entries = [];
    for (const [rawKey, rawEntry] of Object.entries(raw)) {
        const sessionId = (0, types_1.normalizeSessionId)(rawKey);
        if (!sessionId || !isObject(rawEntry))
            continue;
        const updatedAt = typeof rawEntry.updatedAt === 'number' && Number.isFinite(rawEntry.updatedAt)
            ? rawEntry.updatedAt
            : 0;
        if (updatedAt <= 0 || now - updatedAt > types_1.SESSION_SETTINGS_TTL_MS)
            continue;
        const entry = { updatedAt };
        if (rawEntry.architecture !== undefined && rawEntry.architecture !== null) {
            if (isObject(rawEntry.architecture)) {
                entry.architecture = (0, types_1.normalizeArchitectureState)(rawEntry.architecture);
            }
        }
        const auto = (0, types_1.normalizeAutoLevelState)(rawEntry.auto);
        if (auto)
            entry.auto = auto;
        if (rawEntry.routing !== undefined && rawEntry.routing !== null) {
            const routing = sanitizeSessionRouting(rawEntry.routing, fallbackRouting, targetCtx);
            if (routing)
                entry.routing = routing;
        }
        if (Array.isArray(rawEntry.disabledProviders)) {
            entry.disabledProviders = Array.from(new Set(rawEntry.disabledProviders
                .filter((v) => typeof v === 'string' && v.trim().length > 0)
                .map((v) => v.trim()))).sort();
        }
        if (rawEntry.providerPriority !== undefined && rawEntry.providerPriority !== null && isObject(rawEntry.providerPriority)) {
            entry.providerPriority = sanitizeProviderPriority(rawEntry.providerPriority);
        }
        if (rawEntry.lowPrivacyDisabled === true) {
            entry.lowPrivacyDisabled = true;
        }
        if (rawEntry.swarmEnabled === true) {
            entry.swarmEnabled = true;
        }
        if (typeof rawEntry.swarmExclusiveWrite === 'boolean') {
            entry.swarmExclusiveWrite = rawEntry.swarmExclusiveWrite;
        }
        if (typeof rawEntry.swarmAllowWorkerSpawn === 'boolean') {
            entry.swarmAllowWorkerSpawn = rawEntry.swarmAllowWorkerSpawn;
        }
        if (!entry.architecture &&
            !entry.auto &&
            !entry.routing &&
            !entry.disabledProviders &&
            !entry.providerPriority &&
            entry.lowPrivacyDisabled !== true &&
            entry.swarmEnabled !== true &&
            typeof entry.swarmExclusiveWrite !== 'boolean' &&
            typeof entry.swarmAllowWorkerSpawn !== 'boolean')
            continue;
        entries.push([sessionId, entry]);
    }
    if (entries.length === 0)
        return undefined;
    entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
    const out = {};
    for (const [sessionId, entry] of entries.slice(0, types_1.MAX_SESSION_SETTINGS_ENTRIES)) {
        out[sessionId] = entry;
    }
    return out;
}
function migrateState(raw, now, targetCtx) {
    const base = createDefaultState(now);
    if (!isObject(raw))
        return base;
    const state = base;
    if (isObject(raw.routing)) {
        if (typeof raw.routing.allowAgentPickEngine === 'boolean')
            state.routing.allowAgentPickEngine = raw.routing.allowAgentPickEngine;
        if (typeof raw.routing.lockedTarget === 'string') {
            const parsed = (0, types_1.validateRoutingTargetInput)(raw.routing.lockedTarget, targetCtx);
            if (parsed.ok) {
                state.routing.lockedTarget = parsed.canonical;
            }
            else {
                // Invalid persisted lock (stale alias/typo): self-heal to an unlocked state.
                state.routing.lockedTarget = 'auto';
                state.routing.allowAgentPickEngine = true;
            }
        }
        if (raw.routing.paidFamilyOrder === 'workbuddy_first' || raw.routing.paidFamilyOrder === 'api_first')
            state.routing.paidFamilyOrder = raw.routing.paidFamilyOrder;
        if (raw.routing.nativeTierFallbackMode === 'passthrough_with_warning' ||
            raw.routing.nativeTierFallbackMode === 'block')
            state.routing.nativeTierFallbackMode = raw.routing.nativeTierFallbackMode;
    }
    if (isObject(raw.deepseek)) {
        if (typeof raw.deepseek.selectedModel === 'string')
            state.deepseek.selectedModel = raw.deepseek.selectedModel;
        if (typeof raw.deepseek.thinkingLevel === 'string')
            state.deepseek.thinkingLevel = raw.deepseek.thinkingLevel;
        if (typeof raw.deepseek.balanceCny === 'number' || raw.deepseek.balanceCny === null)
            state.deepseek.balanceCny = raw.deepseek.balanceCny;
    }
    (0, workbuddyState_1.applyMigratedWorkbuddyState)(state, raw);
    const prevPolicyVersion = typeof raw.availabilityPolicyVersion === 'number' && Number.isFinite(raw.availabilityPolicyVersion)
        ? Math.floor(raw.availabilityPolicyVersion)
        : 1;
    state.availabilityPolicyVersion = exports.AVAILABILITY_POLICY_VERSION;
    if (isObject(raw.providerSettings)) {
        const cleanedSettings = {};
        for (const [pid, rawEntry] of Object.entries(raw.providerSettings)) {
            if (!isObject(rawEntry))
                continue;
            const entry = { ...rawEntry };
            if (typeof entry.selectedModel === 'string' && entry.selectedModel.trim()) {
                const sel = entry.selectedModel.trim();
                if (sel === 'deepseek/deepseek-r1:free' ||
                    (0, routingPlan_1.isUnsupportedSubagentModel)(pid, { id: sel }) !== null) {
                    delete entry.selectedModel;
                }
            }
            cleanedSettings[pid] = entry;
        }
        state.providerSettings = cleanedSettings;
    }
    if (isObject(raw.cooldowns)) {
        const cleanedCooldowns = {};
        for (const [ck, cv] of Object.entries(raw.cooldowns)) {
            if (!isObject(cv) || typeof cv.until !== 'string')
                continue;
            const untilMs = Date.parse(cv.until);
            if (Number.isFinite(untilMs) && untilMs <= now)
                continue;
            if (prevPolicyVersion < exports.AVAILABILITY_POLICY_VERSION && /deepseek\/deepseek-r1:free/i.test(ck))
                continue;
            cleanedCooldowns[ck] = cv;
        }
        state.cooldowns = cleanedCooldowns;
    }
    if (isObject(raw.quotas))
        state.quotas = raw.quotas;
    if (Array.isArray(raw.tasks)) {
        let recoveredOrphan = false;
        state.tasks = raw.tasks
            .filter((task) => isObject(task) && typeof task.taskId === 'string')
            .map((task) => {
            // Boot recovery: anything still queued/running was orphaned by the previous process.
            let recovered = task;
            if (task.status === 'queued' || task.status === 'running') {
                recoveredOrphan = true;
                recovered = { ...task, status: 'interrupted', updatedAt: iso(now), endedAt: iso(now) };
            }
            // Zero-body history guard + bounded/reducted metadata + legacy-safe fallbacks.
            const sanitizedTask = (0, taskMetadata_1.sanitizeTaskForStorage)(recovered, { nowIso: iso(now) });
            return Array.isArray(sanitizedTask.logs)
                ? { ...sanitizedTask, logs: boundTaskLogs(sanitizedTask.logs) }
                : sanitizedTask;
        })
            .slice(-exports.MAX_TASKS);
        // Crashed tasks must not leave stale deducted credits behind.
        if (recoveredOrphan) {
            state.workbuddySources[workbuddyProfiles_1.WORKBUDDY_SOURCE_CN].activeTaskSpentCredits = 0;
            state.workbuddySources[workbuddyProfiles_1.WORKBUDDY_SOURCE_INTL].activeTaskSpentCredits = 0;
            state.workbuddy = state.workbuddySources[workbuddyProfiles_1.WORKBUDDY_SOURCE_CN];
        }
    }
    if (isObject(raw.ui) && Array.isArray(raw.ui.pinnedSlots)) {
        state.ui.pinnedSlots = clampPinned(raw.ui.pinnedSlots);
    }
    if (isObject(raw.ui) && raw.ui.capsuleMetric !== undefined) {
        state.ui.capsuleMetric = normalizeCapsuleMetric(raw.ui.capsuleMetric);
    }
    const migratedOverrides = sanitizeSubagentOverrides(raw.subagentOverrides);
    const migratedDefaults = sanitizeSubagentDefaults(raw.subagentDefaults);
    for (const [key, policy] of Object.entries(migratedOverrides)) {
        if (policy.mode === 'free_then_cheap') {
            const def = { strategy: 'free_then_cheap' };
            if (policy.thinkingLevel)
                def.thinkingLevel = policy.thinkingLevel;
            migratedDefaults[key] = def;
            delete migratedOverrides[key];
        }
        else if (policy.mode === 'fixed') {
            const normalized = { mode: 'lock' };
            if (policy.target !== undefined)
                normalized.target = policy.target;
            if (policy.thinkingLevel !== undefined)
                normalized.thinkingLevel = policy.thinkingLevel;
            migratedOverrides[key] = normalized;
        }
    }
    state.subagentOverrides = migratedOverrides;
    if (Object.keys(migratedDefaults).length > 0)
        state.subagentDefaults = migratedDefaults;
    else
        delete state.subagentDefaults;
    state.disabledProviders = sanitizeDisabledProviders(raw.disabledProviders);
    const migratedLowPrivacyProviders = sanitizeLowPrivacyProviders(raw.lowPrivacyProviders);
    if (migratedLowPrivacyProviders.length > 0)
        state.lowPrivacyProviders = migratedLowPrivacyProviders;
    state.providerPriority = sanitizeProviderPriority(raw.providerPriority);
    state.architecture = (0, types_1.normalizeArchitectureState)(raw.architecture);
    state.peerReview = (0, types_1.normalizePeerReviewPolicy)(raw.peerReview);
    state.localModelLifecycle = (0, localModelLifecycle_1.normalizeLocalModelIdleConfig)(raw.localModelLifecycle);
    if (raw.webAccess !== undefined) {
        state.webAccess = (0, webTools_1.normalizeWebAccessConfig)(raw.webAccess, webTools_1.DEFAULT_WEB_ACCESS_CONFIG);
    }
    if (raw.agentAutoTune !== undefined) {
        state.agentAutoTune = (0, autoTune_1.normalizeAgentAutoTuneState)(raw.agentAutoTune);
    }
    if (raw.providerAvailability && typeof raw.providerAvailability === 'object' && !Array.isArray(raw.providerAvailability)) {
        const cleanAvail = {};
        for (const [k, v] of Object.entries(raw.providerAvailability)) {
            if (!v || typeof v !== 'object' || Array.isArray(v))
                continue;
            const rec = v;
            const pid = (0, providerAvailability_1.normalizeProviderKey)(typeof rec.providerId === 'string' ? rec.providerId : k);
            if (!pid || rec.status !== 'unavailable')
                continue;
            const reason = isProviderUnavailableReason(rec.reason) ? rec.reason : 'transient_failure';
            const detail = typeof rec.detail === 'string' ? rec.detail : '';
            // Hard Invariant: single-model 404 (model_unavailable) MUST NEVER persist as a provider-wide lockout.
            if (reason === 'model_unavailable')
                continue;
            // Policy upgrade self-heal: clear legacy WorkBuddy per-model daily free limits that blocked credits models.
            if (prevPolicyVersion < exports.AVAILABILITY_POLICY_VERSION &&
                (0, providerAvailability_1.isPerModelSwitchableLimit)(pid, detail, reason)) {
                continue;
            }
            let recoverAt = typeof rec.recoverAt === 'string' ? rec.recoverAt : null;
            if (recoverAt) {
                const recoverMs = Date.parse(recoverAt);
                if (Number.isFinite(recoverMs)) {
                    if (recoverMs <= now)
                        continue;
                    if (recoverMs > now + MAX_PERSISTED_LOCKOUT_MS) {
                        recoverAt = iso(now + MAX_PERSISTED_LOCKOUT_MS);
                    }
                }
            }
            cleanAvail[pid] = {
                providerId: pid,
                status: 'unavailable',
                reason,
                detail,
                actionHint: typeof rec.actionHint === 'string' ? rec.actionHint : '',
                since: typeof rec.since === 'string' ? rec.since : iso(now),
                recoverAt,
                nextProbeAt: typeof rec.nextProbeAt === 'string' ? rec.nextProbeAt : iso(now + 1800000),
                failureCount: typeof rec.failureCount === 'number' && Number.isFinite(rec.failureCount) ? Math.max(1, Math.floor(rec.failureCount)) : 1,
                ...(typeof rec.lastErrorCode === 'string' ? { lastErrorCode: rec.lastErrorCode } : {}),
                ...(typeof rec.lastTaskId === 'string' ? { lastTaskId: rec.lastTaskId } : {}),
                acknowledgedByUserAt: typeof rec.acknowledgedByUserAt === 'string' ? rec.acknowledgedByUserAt : null,
            };
        }
        if (Object.keys(cleanAvail).length > 0)
            state.providerAvailability = cleanAvail;
    }
    if (raw.providerConcurrencyCaps && typeof raw.providerConcurrencyCaps === 'object' && !Array.isArray(raw.providerConcurrencyCaps)) {
        const cleanCaps = {};
        for (const [k, v] of Object.entries(raw.providerConcurrencyCaps)) {
            if (!v || typeof v !== 'object' || Array.isArray(v))
                continue;
            const rec = v;
            const pid = (0, providerAvailability_1.normalizeProviderKey)(k);
            const maxC = typeof rec.maxConcurrency === 'number' && Number.isFinite(rec.maxConcurrency)
                ? Math.max(1, Math.floor(rec.maxConcurrency))
                : 0;
            if (!pid || maxC < 1)
                continue;
            cleanCaps[pid] = {
                maxConcurrency: maxC,
                lastReducedAt: typeof rec.lastReducedAt === 'number' && Number.isFinite(rec.lastReducedAt) ? rec.lastReducedAt : now,
                ...(typeof rec.reason === 'string' && rec.reason.trim() ? { reason: rec.reason.trim().slice(0, 120) } : {}),
                ...(typeof rec.consecutiveSuccesses === 'number' && Number.isFinite(rec.consecutiveSuccesses)
                    ? { consecutiveSuccesses: Math.max(0, Math.floor(rec.consecutiveSuccesses)) }
                    : {}),
                ...(rec.state === 'steady' || rec.state === 'backed_off' || rec.state === 'probing'
                    ? { state: rec.state }
                    : {}),
                ...(typeof rec.preProbeCap === 'number' && Number.isFinite(rec.preProbeCap)
                    ? { preProbeCap: Math.max(1, Math.floor(rec.preProbeCap)) }
                    : {}),
                ...(typeof rec.nextProbeAt === 'number' && Number.isFinite(rec.nextProbeAt)
                    ? { nextProbeAt: Math.floor(rec.nextProbeAt) }
                    : {}),
                ...(typeof rec.probeIntervalMs === 'number' && Number.isFinite(rec.probeIntervalMs)
                    ? { probeIntervalMs: Math.max(10000, Math.floor(rec.probeIntervalMs)) }
                    : {}),
                ...(typeof rec.saturatedSuccesses === 'number' && Number.isFinite(rec.saturatedSuccesses)
                    ? { saturatedSuccesses: Math.max(0, Math.floor(rec.saturatedSuccesses)) }
                    : {}),
                ...(typeof rec.lastDebounceAt === 'number' && Number.isFinite(rec.lastDebounceAt)
                    ? { lastDebounceAt: Math.floor(rec.lastDebounceAt) }
                    : {}),
            };
        }
        if (Object.keys(cleanCaps).length > 0)
            state.providerConcurrencyCaps = cleanCaps;
    }
    const migratedSessionSettings = sanitizeSessionSettings(raw.sessionSettings, now, targetCtx, state.routing);
    if (migratedSessionSettings)
        state.sessionSettings = migratedSessionSettings;
    else
        delete state.sessionSettings;
    const migratedMainAgent = (0, mainAgentState_1.normalizeMainAgentState)(raw.mainAgent);
    if (migratedMainAgent)
        state.mainAgent = migratedMainAgent;
    else
        delete state.mainAgent;
    state.updatedAt = iso(now);
    return state;
}
function boundTaskLogs(logs) {
    if (!Array.isArray(logs))
        return [];
    const lines = logs.filter((line) => typeof line === 'string');
    const headChars = Math.floor(exports.MAX_TASK_LOG_CHARS * 0.4);
    const tailChars = exports.MAX_TASK_LOG_CHARS - headChars - 1;
    return lines
        .slice(-exports.MAX_LOGS_PER_TASK)
        .map((line) => line.length > exports.MAX_TASK_LOG_CHARS
        ? `${line.slice(0, headChars)}…${line.slice(-tailChars)}`
        : line);
}
function renameSyncWithRetry(src, dst) {
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
            fs.renameSync(src, dst);
            return;
        }
        catch (err) {
            lastErr = err;
            const code = err?.code;
            if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')
                throw err;
        }
    }
    throw lastErr;
}
function writeJsonAtomic(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${process.pid}.${(0, node_crypto_1.randomUUID)()}.tmp`;
    try {
        // Persist compact JSON: hub-state.json is internal machine state and can be
        // written on every task/log update, so indentation only adds CPU/disk I/O.
        fs.writeFileSync(temporary, JSON.stringify(value) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        renameSyncWithRetry(temporary, file);
    }
    finally {
        try {
            if (fs.existsSync(temporary))
                fs.unlinkSync(temporary);
        }
        catch {
            /* best-effort temp cleanup */
        }
    }
}
function normalizedSubagentOverrides(raw) {
    const clean = sanitizeSubagentOverrides(raw ?? {});
    return Object.keys(clean)
        .sort()
        .map((key) => [key, clean[key]]);
}
function normalizedSubagentDefaults(raw) {
    const clean = sanitizeSubagentDefaults(raw ?? {});
    return Object.keys(clean)
        .sort()
        .map((key) => [key, clean[key]]);
}
/** Canonical fingerprint of the schema-relevant slice of state. */
function schemaFingerprint(state, providers) {
    return JSON.stringify({
        routing: state.routing,
        workbuddy: {
            enabled: state.workbuddy.enabled,
            selectedModel: state.workbuddy.selectedModel,
            allowAutoModelSwitch: state.workbuddy.allowAutoModelSwitch,
            allowedAutoModels: state.workbuddy.allowedAutoModels,
        },
        workbuddySources: state.workbuddySources
            ? {
                [workbuddyProfiles_1.WORKBUDDY_SOURCE_CN]: {
                    enabled: state.workbuddySources[workbuddyProfiles_1.WORKBUDDY_SOURCE_CN].enabled,
                    selectedModel: state.workbuddySources[workbuddyProfiles_1.WORKBUDDY_SOURCE_CN].selectedModel,
                    allowAutoModelSwitch: state.workbuddySources[workbuddyProfiles_1.WORKBUDDY_SOURCE_CN].allowAutoModelSwitch,
                    allowedAutoModels: state.workbuddySources[workbuddyProfiles_1.WORKBUDDY_SOURCE_CN].allowedAutoModels,
                },
                [workbuddyProfiles_1.WORKBUDDY_SOURCE_INTL]: {
                    enabled: state.workbuddySources[workbuddyProfiles_1.WORKBUDDY_SOURCE_INTL].enabled,
                    selectedModel: state.workbuddySources[workbuddyProfiles_1.WORKBUDDY_SOURCE_INTL].selectedModel,
                    allowAutoModelSwitch: state.workbuddySources[workbuddyProfiles_1.WORKBUDDY_SOURCE_INTL].allowAutoModelSwitch,
                    allowedAutoModels: state.workbuddySources[workbuddyProfiles_1.WORKBUDDY_SOURCE_INTL].allowedAutoModels,
                },
            }
            : undefined,
        cooldowns: Object.keys(state.cooldowns).sort(),
        providers: providers.map((p) => `${p.id}:${p.configured ? 1 : 0}`).sort(),
        subagentOverrides: normalizedSubagentOverrides(state.subagentOverrides),
        subagentDefaults: normalizedSubagentDefaults(state.subagentDefaults),
        disabledProviders: [...(state.disabledProviders ?? [])].sort(),
        architecture: state.architecture,
        autoProjectSessions: Object.entries(state.sessionSettings ?? {})
            .filter(([, entry]) => entry?.auto?.level === 'project')
            .map(([sessionId]) => sessionId)
            .sort(),
        peerReview: state.peerReview,
    });
}
// ─────────────────────────── task persistence helpers ───────────────────────────
function upsertTaskInState(state, task, nowMs) {
    const index = state.tasks.findIndex((t) => t.taskId === task.taskId);
    // Zero-body guard + bounded/redacted prompt/thinking/messages for persistence.
    const sanitized = (0, taskMetadata_1.sanitizeTaskForStorage)(task, { nowIso: iso(nowMs) });
    const trimmed = { ...sanitized, logs: boundTaskLogs(sanitized.logs) };
    if (index < 0)
        state.tasks.push(trimmed);
    else
        state.tasks[index] = trimmed;
    if (state.tasks.length > exports.MAX_TASKS)
        state.tasks = state.tasks.slice(-exports.MAX_TASKS);
}
function findTaskInState(state, taskId, nowMs) {
    const task = state.tasks.find((t) => t.taskId === taskId);
    return task ? (0, taskMetadata_1.sanitizeTaskForStorage)(task, { nowIso: iso(nowMs) }) : undefined;
}
function appendTaskLogToSnapshot(task, line, nowMs) {
    const sanitizedLine = (0, contextCompactor_1.sanitizeHistoryLogLine)(line);
    if (sanitizedLine === null)
        return false;
    task.logs = boundTaskLogs([...task.logs, sanitizedLine]);
    task.updatedAt = iso(nowMs);
    return true;
}
// ─────────────────────────── session settings helpers ───────────────────────────
function listSessionSettingsFromState(state, nowMs) {
    const entries = state.sessionSettings;
    if (!isObject(entries))
        return [];
    const out = [];
    for (const [sessionId, entry] of Object.entries(entries)) {
        if (!(0, types_1.normalizeSessionId)(sessionId) || !isObject(entry))
            continue;
        const updatedAt = typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0;
        if (updatedAt <= 0 || nowMs - updatedAt > types_1.SESSION_SETTINGS_TTL_MS)
            continue;
        out.push({ sessionId, settings: entry });
    }
    out.sort((a, b) => b.settings.updatedAt - a.settings.updatedAt);
    return out;
}
function getSessionSettingsFromState(state, sessionIdInput, nowMs = Date.now()) {
    const sessionId = (0, types_1.normalizeSessionId)(sessionIdInput);
    if (!sessionId)
        return undefined;
    const entries = state.sessionSettings;
    if (!isObject(entries) || !Object.prototype.hasOwnProperty.call(entries, sessionId))
        return undefined;
    const entry = entries[sessionId];
    if (!isObject(entry))
        return undefined;
    const updatedAt = typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0;
    if (updatedAt <= 0 || nowMs - updatedAt > types_1.SESSION_SETTINGS_TTL_MS)
        return undefined;
    return entry;
}
function clearSessionSettingsInState(state, sessionIdInput) {
    const sessionId = (0, types_1.normalizeSessionId)(sessionIdInput);
    if (!sessionId) {
        throwStateError('invalid_session_id', 'Invalid session id');
    }
    const entries = state.sessionSettings;
    if (!isObject(entries))
        return;
    if (Object.prototype.hasOwnProperty.call(entries, sessionId))
        delete entries[sessionId];
    if (Object.keys(entries).length === 0)
        delete state.sessionSettings;
}
function planSessionSettingsMutation(input) {
    const sessionId = (0, types_1.normalizeSessionId)(input.sessionIdInput);
    if (!sessionId) {
        throwStateError('invalid_session_id', 'Invalid session id', 'Provide a non-empty sessionId up to 128 characters without control characters or reserved keys.');
    }
    const patch = input.patch;
    if (!isObject(patch)) {
        throwStateError('invalid_session_settings', 'Session settings patch must be an object');
    }
    const hasArchitecture = patch.architecture !== undefined;
    const hasRouting = patch.routing !== undefined;
    if (!hasArchitecture && !hasRouting) {
        throwStateError('session_settings_fields_required', 'Session settings patch is empty', 'Provide architecture and/or routing overrides.');
    }
    const targetCtx = input.targetCtx;
    let nextArchitecture;
    let nextAutoLevel;
    if (hasArchitecture) {
        if (!isObject(patch.architecture)) {
            throwStateError('invalid_architecture', 'architecture must be an object');
        }
        const archPatch = patch.architecture;
        const hasMode = archPatch.mode !== undefined &&
            archPatch.mode !== null &&
            String(archPatch.mode).trim() !== '';
        const parsedMode = hasMode ? (0, types_1.normalizeAgentArchitectureMode)(archPatch.mode) : null;
        if (hasMode && !parsedMode) {
            throwStateError('invalid_architecture_mode', `Unknown architecture mode: ${String(archPatch.mode)}`, 'Use one of: solo, auto, demiurge, orchestrator, boss, custom.');
        }
        if (archPatch.restorePrevious !== undefined && typeof archPatch.restorePrevious !== 'boolean') {
            throwStateError('invalid_restore_previous', 'restorePrevious must be a boolean');
        }
        const restorePrevious = archPatch.restorePrevious === true;
        const hasStrict = archPatch.strictRestrictions !== undefined;
        if (hasStrict && typeof archPatch.strictRestrictions !== 'boolean') {
            throwStateError('invalid_strict_restrictions', 'strictRestrictions must be a boolean');
        }
        const rulePatch = archPatch.customRule !== undefined
            ? validateCustomArchitectureRulePatch(archPatch.customRule)
            : undefined;
        if (archPatch.autoLevel !== undefined) {
            if (archPatch.autoLevel !== 'light' && archPatch.autoLevel !== 'project') {
                throwStateError('invalid_auto_level', 'autoLevel must be light or project');
            }
            nextAutoLevel = archPatch.autoLevel;
        }
        const changesArchitecture = Boolean(parsedMode) || restorePrevious || rulePatch !== undefined || hasStrict;
        if (!changesArchitecture && nextAutoLevel === undefined) {
            throwStateError('architecture_mode_required', 'Architecture mode is required', 'Provide mode (solo|auto|demiurge|orchestrator|boss|custom), restorePrevious: true, customRule, strictRestrictions, or autoLevel.');
        }
        const existing = input.existing;
        const current = (0, types_1.normalizeArchitectureState)(existing?.architecture ?? input.globalArchitecture);
        let nextMode = current.mode;
        if (restorePrevious) {
            nextMode =
                current.mode === 'solo' ? current.previousNonSoloMode ?? 'demiurge' : parsedMode ?? current.mode;
        }
        else if (parsedMode) {
            nextMode = parsedMode;
        }
        if (nextMode === 'solo') {
            if (current.mode !== 'solo') {
                current.previousNonSoloMode = current.mode;
            }
            else if (!current.previousNonSoloMode) {
                current.previousNonSoloMode = 'demiurge';
            }
        }
        else {
            delete current.previousNonSoloMode;
        }
        current.mode = nextMode;
        if (hasStrict && archPatch.strictRestrictions === true && !(0, types_1.isStrictRestrictionsAllowedMode)(nextMode)) {
            throwStateError('strict_restrictions_not_allowed', 'Strict restrictions cannot be enabled in Solo or Custom architecture mode.');
        }
        if (hasStrict) {
            if (archPatch.strictRestrictions === true && (0, types_1.isStrictRestrictionsAllowedMode)(nextMode)) {
                current.strictRestrictions = true;
            }
            else {
                delete current.strictRestrictions;
            }
        }
        else if (!(0, types_1.isStrictRestrictionsAllowedMode)(nextMode)) {
            delete current.strictRestrictions;
        }
        if (rulePatch !== undefined) {
            const baseRule = (0, types_1.normalizeCustomArchitectureRule)(current.customRule, (0, types_1.createDefaultCustomArchitectureRule)());
            current.customRule = (0, types_1.normalizeCustomArchitectureRule)(rulePatch, baseRule);
        }
        else if (nextMode === 'custom' && !current.customRule) {
            current.customRule = (0, types_1.createDefaultCustomArchitectureRule)();
        }
        if (nextAutoLevel !== undefined && nextMode !== 'auto') {
            throwStateError('auto_level_requires_auto_mode', 'autoLevel can only be set while the conversation is in Auto mode', 'Switch the conversation to Auto first.');
        }
        if (changesArchitecture)
            nextArchitecture = (0, types_1.normalizeArchitectureState)(current);
    }
    let routingPatch;
    let parsedLock;
    if (hasRouting) {
        if (!isObject(patch.routing)) {
            throwStateError('invalid_routing', 'routing must be an object');
        }
        const rp = patch.routing;
        const hasAllow = rp.allowAgentPickEngine !== undefined;
        const hasLock = rp.lockedTarget !== undefined;
        const hasPaid = rp.paidFamilyOrder !== undefined;
        const hasNative = rp.nativeTierFallbackMode !== undefined;
        if (hasAllow && typeof rp.allowAgentPickEngine !== 'boolean') {
            throwStateError('invalid_allow_agent_pick_engine', 'allowAgentPickEngine must be a boolean');
        }
        if (hasLock) {
            if (rp.lockedTarget !== null && typeof rp.lockedTarget !== 'string') {
                throwStateError('invalid_locked_target', 'lockedTarget must be a string or null', 'Use null, "", or "auto" to unlock routing.');
            }
            parsedLock = (0, types_1.validateRoutingTargetInput)(rp.lockedTarget, targetCtx);
            if (!parsedLock.ok) {
                const error = new Error(parsedLock.hint ?? parsedLock.error ?? 'invalid_locked_target');
                error.code = parsedLock.error ?? 'invalid_locked_target';
                error.hint = parsedLock.hint;
                throw error;
            }
        }
        if (hasPaid && rp.paidFamilyOrder !== 'workbuddy_first' && rp.paidFamilyOrder !== 'api_first') {
            throwStateError('invalid_paid_family_order', 'paidFamilyOrder must be workbuddy_first or api_first');
        }
        if (hasNative &&
            rp.nativeTierFallbackMode !== 'passthrough_with_warning' &&
            rp.nativeTierFallbackMode !== 'block') {
            throwStateError('invalid_native_tier_fallback_mode', 'nativeTierFallbackMode must be passthrough_with_warning or block');
        }
        if (!hasAllow && !hasLock && !hasPaid && !hasNative) {
            throwStateError('routing_fields_required', 'Routing patch is empty', 'Provide allowAgentPickEngine, lockedTarget, paidFamilyOrder, or nativeTierFallbackMode.');
        }
        routingPatch = rp;
    }
    const nowMs = input.nowMs;
    return (state) => {
        const entries = isObject(state.sessionSettings) ? state.sessionSettings : {};
        const existing = entries[sessionId];
        const entry = {
            ...(isObject(existing) ? existing : {}),
            updatedAt: nowMs,
        };
        if (nextArchitecture) {
            entry.architecture = nextArchitecture;
            // Choosing a mode starts the conversation over at the light level.
            delete entry.auto;
        }
        if (nextAutoLevel) {
            entry.auto = {
                level: nextAutoLevel,
                pinned: true,
                reason: 'panel',
                at: nowMs,
                ...(existing?.auto?.files ? { files: existing.auto.files } : {}),
            };
        }
        if (routingPatch) {
            const baseRouting = isObject(existing) && isObject(existing.routing) ? existing.routing : state.routing;
            const nextRouting = {
                allowAgentPickEngine: baseRouting.allowAgentPickEngine,
                lockedTarget: baseRouting.lockedTarget,
                ...(baseRouting.paidFamilyOrder ? { paidFamilyOrder: baseRouting.paidFamilyOrder } : {}),
                ...(baseRouting.nativeTierFallbackMode
                    ? { nativeTierFallbackMode: baseRouting.nativeTierFallbackMode }
                    : {}),
            };
            if (typeof routingPatch.allowAgentPickEngine === 'boolean') {
                nextRouting.allowAgentPickEngine = routingPatch.allowAgentPickEngine;
            }
            if (parsedLock) {
                nextRouting.lockedTarget = parsedLock.canonical;
                if (parsedLock.isUnlock && typeof routingPatch.allowAgentPickEngine !== 'boolean') {
                    nextRouting.allowAgentPickEngine = true;
                }
            }
            if (routingPatch.paidFamilyOrder === 'workbuddy_first' || routingPatch.paidFamilyOrder === 'api_first') {
                nextRouting.paidFamilyOrder = routingPatch.paidFamilyOrder;
            }
            if (routingPatch.nativeTierFallbackMode === 'passthrough_with_warning' ||
                routingPatch.nativeTierFallbackMode === 'block') {
                nextRouting.nativeTierFallbackMode = routingPatch.nativeTierFallbackMode;
            }
            entry.routing = nextRouting;
        }
        if (!isObject(state.sessionSettings))
            state.sessionSettings = {};
        state.sessionSettings[sessionId] = entry;
    };
}
function setSessionAutoLevelInState(state, sessionIdInput, next, nowMs) {
    const sessionId = (0, types_1.normalizeSessionId)(sessionIdInput);
    if (!sessionId)
        throwStateError('invalid_session_id', 'Invalid session id');
    const auto = (0, types_1.normalizeAutoLevelState)({ ...next, at: nowMs });
    if (!auto)
        throwStateError('invalid_auto_level', 'autoLevel must be light or project');
    if (!isObject(state.sessionSettings))
        state.sessionSettings = {};
    const existing = state.sessionSettings[sessionId];
    state.sessionSettings[sessionId] = {
        ...(isObject(existing) ? existing : {}),
        auto,
        updatedAt: nowMs,
    };
}
function applySessionArchitectureOverrideToState(state, sessionIdInput, architectureInput, nowMs) {
    const sessionId = (0, types_1.normalizeSessionId)(sessionIdInput);
    if (!sessionId) {
        throwStateError('invalid_session_id', 'Invalid session id');
    }
    if (architectureInput === undefined || architectureInput === null) {
        const entries = state.sessionSettings;
        if (!isObject(entries) || !Object.prototype.hasOwnProperty.call(entries, sessionId))
            return;
        const raw = entries[sessionId];
        if (!isObject(raw))
            return;
        const entry = raw;
        if (entry.architecture !== undefined)
            delete entry.architecture;
        const hasRouting = entry.routing !== undefined && entry.routing !== null;
        const hasDisabled = Array.isArray(entry.disabledProviders);
        const hasPriority = entry.providerPriority !== undefined && entry.providerPriority !== null;
        if (!hasRouting && !hasDisabled && !hasPriority && !entry.auto) {
            delete entries[sessionId];
            if (Object.keys(entries).length === 0)
                delete state.sessionSettings;
        }
        else {
            entry.updatedAt = nowMs;
        }
        return;
    }
    const nextArchitecture = (0, types_1.normalizeArchitectureState)(architectureInput);
    const entries = isObject(state.sessionSettings) ? state.sessionSettings : {};
    const existing = entries[sessionId];
    const entry = {
        ...(isObject(existing) ? existing : {}),
        updatedAt: nowMs,
        architecture: nextArchitecture,
    };
    if (!isObject(state.sessionSettings))
        state.sessionSettings = {};
    state.sessionSettings[sessionId] = entry;
}
function applyLowPrivacyDisabledToState(state, disabled, sessionIdInput, nowMs) {
    const sessionId = (0, types_1.normalizeSessionId)(sessionIdInput);
    if (!sessionId) {
        throwStateError('invalid_session_id', 'Invalid session id', 'Provide a non-empty sessionId up to 128 characters without control characters or reserved keys.');
    }
    if (typeof disabled !== 'boolean') {
        throwStateError('invalid_low_privacy_disabled', 'disabled must be a boolean');
    }
    if (!isObject(state.sessionSettings)) {
        if (!disabled)
            return;
        state.sessionSettings = {};
    }
    const entries = state.sessionSettings;
    const existing = isObject(entries[sessionId])
        ? entries[sessionId]
        : undefined;
    if (disabled) {
        entries[sessionId] = {
            ...(existing ?? {}),
            lowPrivacyDisabled: true,
            updatedAt: nowMs,
        };
        return;
    }
    if (!existing)
        return;
    const entry = { ...existing, updatedAt: nowMs };
    delete entry.lowPrivacyDisabled;
    const hasArch = entry.architecture !== undefined && entry.architecture !== null;
    const hasRouting = entry.routing !== undefined && entry.routing !== null;
    const hasDisabled = Array.isArray(entry.disabledProviders);
    const hasPriority = entry.providerPriority !== undefined && entry.providerPriority !== null;
    const hasSwarm = entry.swarmEnabled === true ||
        typeof entry.swarmExclusiveWrite === 'boolean' ||
        typeof entry.swarmAllowWorkerSpawn === 'boolean';
    if (!hasArch && !entry.auto && !hasRouting && !hasDisabled && !hasPriority && !hasSwarm) {
        delete entries[sessionId];
        if (Object.keys(entries).length === 0)
            delete state.sessionSettings;
    }
    else {
        entries[sessionId] = entry;
    }
}
function readSessionSwarmSettings(state, sessionIdInput) {
    const sessionId = (0, types_1.normalizeSessionId)(sessionIdInput);
    const entry = sessionId && isObject(state.sessionSettings)
        ? state.sessionSettings[sessionId]
        : undefined;
    return {
        enabled: entry?.swarmEnabled === true,
        exclusiveWrite: typeof entry?.swarmExclusiveWrite === 'boolean' ? entry.swarmExclusiveWrite : true,
        allowWorkerSpawn: entry?.swarmAllowWorkerSpawn === true,
    };
}
function applySessionSwarmSettingsToState(state, sessionId, patch, nowMs) {
    if (!isObject(state.sessionSettings))
        state.sessionSettings = {};
    const entries = state.sessionSettings;
    const existing = isObject(entries[sessionId])
        ? entries[sessionId]
        : undefined;
    const entry = { ...(existing ?? {}), updatedAt: nowMs };
    if (typeof patch.enabled === 'boolean') {
        if (patch.enabled)
            entry.swarmEnabled = true;
        else
            delete entry.swarmEnabled;
    }
    if (typeof patch.exclusiveWrite === 'boolean') {
        if (patch.exclusiveWrite === false)
            entry.swarmExclusiveWrite = false;
        else
            delete entry.swarmExclusiveWrite;
    }
    if (typeof patch.allowWorkerSpawn === 'boolean') {
        if (patch.allowWorkerSpawn)
            entry.swarmAllowWorkerSpawn = true;
        else
            delete entry.swarmAllowWorkerSpawn;
    }
    const hasAny = (entry.architecture !== undefined && entry.architecture !== null) ||
        entry.auto !== undefined ||
        (entry.routing !== undefined && entry.routing !== null) ||
        Array.isArray(entry.disabledProviders) ||
        (entry.providerPriority !== undefined && entry.providerPriority !== null) ||
        entry.lowPrivacyDisabled === true ||
        entry.swarmEnabled === true ||
        typeof entry.swarmExclusiveWrite === 'boolean' ||
        typeof entry.swarmAllowWorkerSpawn === 'boolean';
    if (!hasAny) {
        delete entries[sessionId];
        if (Object.keys(entries).length === 0)
            delete state.sessionSettings;
    }
    else {
        entries[sessionId] = entry;
    }
}
function swarmEnabledSessionIdsFromState(state) {
    const entries = isObject(state.sessionSettings) ? state.sessionSettings : null;
    if (!entries)
        return [];
    const out = [];
    for (const [sid, raw] of Object.entries(entries)) {
        if (isObject(raw) && raw.swarmEnabled === true) {
            out.push(sid);
        }
    }
    return out;
}
function setAgentAutoTuneModeInState(state, mode, nowMs) {
    const cleanMode = mode === 'approve' || mode === 'auto_safe' ? mode : 'off';
    const cur = (0, autoTune_1.normalizeAgentAutoTuneState)(state.agentAutoTune);
    const nowIso = new Date(nowMs).toISOString();
    cur.mode = cleanMode;
    cur.auditLog = [
        { at: nowIso, action: 'set_mode', summary: `Mode set to ${cleanMode}`, actor: 'user' },
        ...cur.auditLog,
    ].slice(0, 30);
    state.agentAutoTune = cur;
}
function applyValidatedAutoTuneWithBridge(bridge, changes, reason, actor, proposalId) {
    const nowMs = bridge.nowMs();
    const nowIso = new Date(nowMs).toISOString();
    const snapshotId = (0, autoTune_1.createAutoTuneId)('snap');
    const summaryParts = [];
    bridge.commit((state) => {
        const cur = (0, autoTune_1.normalizeAgentAutoTuneState)(state.agentAutoTune);
        const snap = {
            snapshotId,
            createdAt: nowIso,
            reason: reason.slice(0, 200),
            providerPriority: state.providerPriority ? JSON.parse(JSON.stringify(state.providerPriority)) : undefined,
            disabledProviders: Array.isArray(state.disabledProviders) ? [...state.disabledProviders] : [],
            cooldowns: state.cooldowns ? JSON.parse(JSON.stringify(state.cooldowns)) : {},
            localModelLifecycle: state.localModelLifecycle ? JSON.parse(JSON.stringify(state.localModelLifecycle)) : undefined,
        };
        cur.snapshots = [snap, ...cur.snapshots].slice(0, 10);
        if (changes.providerPriorityOrder && changes.providerPriorityOrder.length > 0) {
            state.providerPriority = {
                enabled: true,
                order: [...changes.providerPriorityOrder],
            };
            summaryParts.push(`priority(${changes.providerPriorityOrder.slice(0, 3).join('>')})`);
        }
        if (changes.clearStaleCooldowns) {
            state.cooldowns = state.cooldowns ?? {};
            const cleared = (0, cooldownState_1.pruneExpiredCooldownsFromState)(state.cooldowns, nowMs);
            summaryParts.push(`cleared_stale_cd(${cleared})`);
        }
        if (changes.quarantineModels && changes.quarantineModels.length > 0) {
            if (!state.cooldowns)
                state.cooldowns = {};
            for (const item of changes.quarantineModels) {
                const dur = item.durationSec ?? 3600;
                state.cooldowns[item.nodeKey] = {
                    until: new Date(nowMs + dur * 1000).toISOString(),
                    reason: item.reason || 'auto_tune_quarantine',
                    retryAfterSec: dur,
                    lastFailedAt: nowIso,
                };
            }
            summaryParts.push(`quarantined(${changes.quarantineModels.length})`);
        }
        if (changes.enableProviders && changes.enableProviders.length > 0) {
            const enableSet = new Set(changes.enableProviders);
            state.disabledProviders = (state.disabledProviders || []).filter((id) => !enableSet.has(id));
            summaryParts.push(`enabled(${changes.enableProviders.join(',')})`);
        }
        if (changes.disableProviders && changes.disableProviders.length > 0) {
            const curDisabled = new Set(state.disabledProviders || []);
            for (const id of changes.disableProviders)
                curDisabled.add(id);
            state.disabledProviders = [...curDisabled];
            summaryParts.push(`disabled(${changes.disableProviders.join(',')})`);
        }
        if (changes.idleShutdownMinutes) {
            const curIdle = (0, localModelLifecycle_1.normalizeLocalModelIdleConfig)(state.localModelLifecycle);
            if (changes.idleShutdownMinutes.local !== undefined) {
                curIdle.idleTimeoutMs = changes.idleShutdownMinutes.local * 60000;
            }
            if (changes.idleShutdownMinutes.cli !== undefined) {
                curIdle.cliIdleTimeoutMs = changes.idleShutdownMinutes.cli * 60000;
            }
            if (changes.idleShutdownMinutes.ide !== undefined) {
                curIdle.ideIdleTimeoutMs = changes.idleShutdownMinutes.ide * 60000;
            }
            state.localModelLifecycle = curIdle;
            summaryParts.push('idle_ttl');
        }
        if (proposalId) {
            cur.proposals = cur.proposals.map((p) => p.proposalId === proposalId
                ? { ...p, status: 'applied', appliedAt: nowIso, snapshotId }
                : p);
        }
        const summary = summaryParts.join(', ') || 'no-op';
        cur.auditLog = [
            { at: nowIso, action: 'apply', summary: `${reason.slice(0, 80)} [${summary}]`, actor },
            ...cur.auditLog,
        ].slice(0, 30);
        state.agentAutoTune = cur;
    });
    return { snapshotId, summary: summaryParts.join(', ') || 'no-op' };
}
function proposeOrApplyAutoTuneWithBridge(bridge, input) {
    const cur = bridge.currentState();
    const validated = (0, autoTune_1.validateAutoTuneChanges)(input.changes);
    if (validated.ok === false) {
        return {
            ok: false,
            status: validated.status,
            code: validated.code,
            error: validated.error,
            mode: cur.mode,
        };
    }
    const reason = typeof input.reason === 'string' && input.reason.trim()
        ? input.reason.trim().slice(0, 200)
        : 'Agent optimization proposal';
    if (input.dryRun === true) {
        return {
            ok: true,
            status: 200,
            mode: cur.mode,
            outcome: 'dry_run',
            changes: validated.changes,
        };
    }
    if (cur.mode === 'off') {
        return {
            ok: false,
            status: 403,
            code: 'AUTO_TUNE_DISABLED',
            error: 'Agent Auto-Tune is OFF. Enable APPROVE or AUTO_SAFE in the Subject Harness HUD first.',
            mode: cur.mode,
        };
    }
    if (cur.mode === 'approve') {
        const proposalId = (0, autoTune_1.createAutoTuneId)('prop');
        const nowIso = new Date(bridge.nowMs()).toISOString();
        const proposal = {
            proposalId,
            createdAt: nowIso,
            reason,
            changes: validated.changes,
            status: 'pending',
        };
        bridge.commit((state) => {
            const next = (0, autoTune_1.normalizeAgentAutoTuneState)(state.agentAutoTune);
            next.proposals = [proposal, ...next.proposals].slice(0, 10);
            next.auditLog = [
                { at: nowIso, action: 'propose', summary: reason.slice(0, 120), actor: 'agent' },
                ...next.auditLog,
            ].slice(0, 30);
            state.agentAutoTune = next;
        });
        return {
            ok: true,
            status: 200,
            mode: cur.mode,
            outcome: 'proposed',
            proposalId,
            changes: validated.changes,
        };
    }
    const applied = applyValidatedAutoTuneWithBridge(bridge, validated.changes, reason, 'agent');
    return {
        ok: true,
        status: 200,
        mode: cur.mode,
        outcome: 'applied',
        snapshotId: applied.snapshotId,
        summary: applied.summary,
        changes: validated.changes,
    };
}
function reviewAutoTuneProposalWithBridge(bridge, proposalId, action) {
    const cur = bridge.currentState();
    const target = cur.proposals.find((p) => p.proposalId === proposalId && p.status === 'pending');
    if (!target)
        return { ok: false, error: 'proposal_not_found' };
    if (action === 'reject') {
        const nowIso = new Date(bridge.nowMs()).toISOString();
        bridge.commit((state) => {
            const next = (0, autoTune_1.normalizeAgentAutoTuneState)(state.agentAutoTune);
            next.proposals = next.proposals.map((p) => p.proposalId === proposalId ? { ...p, status: 'rejected' } : p);
            next.auditLog = [
                { at: nowIso, action: 'reject', summary: `Rejected ${proposalId}`, actor: 'user' },
                ...next.auditLog,
            ].slice(0, 30);
            state.agentAutoTune = next;
        });
        return { ok: true };
    }
    const res = applyValidatedAutoTuneWithBridge(bridge, target.changes, target.reason, 'user', proposalId);
    return { ok: true, snapshotId: res.snapshotId, summary: res.summary };
}
function rollbackAutoTuneWithBridge(bridge, snapshotId) {
    const cur = bridge.currentState();
    const target = snapshotId
        ? cur.snapshots.find((s) => s.snapshotId === snapshotId)
        : cur.snapshots[0];
    if (!target)
        return { ok: false, error: 'snapshot_not_found' };
    const nowIso = new Date(bridge.nowMs()).toISOString();
    bridge.commit((state) => {
        if (target.providerPriority)
            state.providerPriority = JSON.parse(JSON.stringify(target.providerPriority));
        if (Array.isArray(target.disabledProviders))
            state.disabledProviders = [...target.disabledProviders];
        if (target.cooldowns)
            state.cooldowns = JSON.parse(JSON.stringify(target.cooldowns));
        if (target.localModelLifecycle)
            state.localModelLifecycle = JSON.parse(JSON.stringify(target.localModelLifecycle));
        const next = (0, autoTune_1.normalizeAgentAutoTuneState)(state.agentAutoTune);
        next.snapshots = next.snapshots.filter((s) => s.snapshotId !== target.snapshotId);
        next.auditLog = [
            { at: nowIso, action: 'rollback', summary: `Rolled back ${target.snapshotId}`, actor: 'user' },
            ...next.auditLog,
        ].slice(0, 30);
        state.agentAutoTune = next;
    });
    return { ok: true, restoredSnapshotId: target.snapshotId };
}
// ─────────────────────────── architecture / peer-review helpers ───────────────────────────
function applyArchitectureModeToState(state, modeInput, opts = {}) {
    const hasMode = modeInput !== undefined && modeInput !== null && String(modeInput).trim() !== '';
    const parsedMode = hasMode ? (0, types_1.normalizeAgentArchitectureMode)(modeInput) : null;
    if (hasMode && !parsedMode) {
        throwStateError('invalid_architecture_mode', `Unknown architecture mode: ${String(modeInput)}`, 'Use one of: solo, auto, demiurge, orchestrator, boss, custom.');
    }
    const hasStrict = opts.strictRestrictions !== undefined;
    if (hasStrict && typeof opts.strictRestrictions !== 'boolean') {
        throwStateError('invalid_strict_restrictions', 'strictRestrictions must be a boolean');
    }
    if (!parsedMode && opts.restorePrevious !== true && opts.customRule === undefined && !hasStrict) {
        throwStateError('architecture_mode_required', 'Architecture mode is required', 'Provide mode (solo|auto|demiurge|orchestrator|boss|custom), restorePrevious: true, customRule, or strictRestrictions.');
    }
    const rulePatch = opts.customRule !== undefined ? validateCustomArchitectureRulePatch(opts.customRule) : undefined;
    const current = (0, types_1.normalizeArchitectureState)(state.architecture);
    let nextMode = current.mode;
    if (opts.restorePrevious === true) {
        nextMode = current.mode === 'solo' ? current.previousNonSoloMode ?? 'demiurge' : parsedMode ?? current.mode;
    }
    else if (parsedMode) {
        nextMode = parsedMode;
    }
    if (opts.strictRestrictions === true && !(0, types_1.isStrictRestrictionsAllowedMode)(nextMode)) {
        throwStateError('strict_restrictions_not_allowed', 'Strict restrictions cannot be enabled in Solo or Custom architecture mode.');
    }
    if (nextMode === 'solo') {
        if (current.mode !== 'solo') {
            current.previousNonSoloMode = current.mode;
        }
        else if (!current.previousNonSoloMode) {
            current.previousNonSoloMode = 'demiurge';
        }
    }
    else {
        delete current.previousNonSoloMode;
    }
    current.mode = nextMode;
    if (hasStrict) {
        if (opts.strictRestrictions === true && (0, types_1.isStrictRestrictionsAllowedMode)(nextMode)) {
            current.strictRestrictions = true;
        }
        else {
            delete current.strictRestrictions;
        }
    }
    else if (!(0, types_1.isStrictRestrictionsAllowedMode)(nextMode)) {
        delete current.strictRestrictions;
    }
    if (rulePatch !== undefined) {
        const baseRule = (0, types_1.normalizeCustomArchitectureRule)(current.customRule, (0, types_1.createDefaultCustomArchitectureRule)());
        current.customRule = (0, types_1.normalizeCustomArchitectureRule)(rulePatch, baseRule);
    }
    else if (nextMode === 'custom' && !current.customRule) {
        current.customRule = (0, types_1.createDefaultCustomArchitectureRule)();
    }
    state.architecture = (0, types_1.normalizeArchitectureState)(current);
    if (nextMode === 'boss') {
        const fallbackMain = (0, mainAgentState_1.deriveDefaultMainAgentState)(state);
        const currentMain = (0, mainAgentState_1.normalizeMainAgentState)(state.mainAgent, fallbackMain) ?? fallbackMain;
        state.mainAgent = { ...currentMain, operatingMode: 'packet_only' };
    }
    state.peerReview = (0, types_1.normalizePeerReviewPolicy)(state.peerReview);
}
function applyCustomArchitectureRuleToState(state, patch) {
    const rulePatch = validateCustomArchitectureRulePatch(patch);
    const current = (0, types_1.normalizeArchitectureState)(state.architecture);
    const baseRule = (0, types_1.normalizeCustomArchitectureRule)(current.customRule, (0, types_1.createDefaultCustomArchitectureRule)());
    current.customRule = (0, types_1.normalizeCustomArchitectureRule)(rulePatch, baseRule);
    state.architecture = current;
}
function applyPeerReviewPolicyToState(state, patch) {
    const nextPatch = validatePeerReviewPatch(patch);
    const base = (0, types_1.normalizePeerReviewPolicy)(state.peerReview);
    state.peerReview = (0, types_1.normalizePeerReviewPolicy)(nextPatch, base);
}
//# sourceMappingURL=taskHistoryState.js.map