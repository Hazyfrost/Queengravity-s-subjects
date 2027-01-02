/**
 * Task-history + hub-state persistence helpers — task snapshot trimming, log
 * bounding, state migration/sanitization and atomic JSON persistence.
 * Re-exported through ../stateStore where they were previously public.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  createAutoTuneId,
  normalizeAgentAutoTuneState,
  validateAutoTuneChanges,
} from '../autoTune';
import { isPerModelSwitchableLimit, normalizeProviderKey } from '../providerAvailability';
import { isUnsupportedSubagentModel } from '../routingPlan';

/**
 * Policy epoch for startup self-healing of persisted providerAvailability / cooldowns.
 * Bump whenever failure-classification invariants tighten so stale lockouts from older
 * builds never survive a restart.
 */
export const AVAILABILITY_POLICY_VERSION = 2;
const MAX_PERSISTED_LOCKOUT_MS = 24 * 60 * 60 * 1000;
import {
  DEFAULT_LOCAL_MODEL_IDLE_CONFIG,
  normalizeLocalModelIdleConfig,
} from '../localModelLifecycle';
import {
  DEFAULT_WEB_ACCESS_CONFIG,
  normalizeWebAccessConfig,
} from '../webTools';
import {
  createDefaultCustomArchitectureRule,
  createDefaultPeerReviewPolicy,
  FRESH_INSTALL_ARCHITECTURE_MODE,
  isStrictRestrictionsAllowedMode,
  MAX_SESSION_SETTINGS_ENTRIES,
  normalizeAgentArchitectureMode,
  normalizeArchitectureState,
  normalizeAutoLevelState,
  normalizeCustomArchitectureRule,
  normalizePeerReviewPolicy,
  normalizeSessionId,
  PEER_REVIEW_ON_EXHAUSTED,
  PEER_REVIEW_STRATEGIES,
  SESSION_SETTINGS_TTL_MS,
  validateRoutingTargetInput,
} from '../types';
import type {
  AgentArchitectureMode,
  AgentAutoTuneMode,
  AgentAutoTuneState,
  ArchitectureState,
  AutoArchitectureLevel,
  AutoLevelState,
  AutoTuneChanges,
  AutoTuneProposal,
  AutoTuneSnapshot,
  CapsuleMetricId,
  CooldownEntry,
  CustomArchitectureRule,
  HubState,
  PeerReviewPolicy,
  ProviderPriorityConfig,
  ProviderQuotaSnapshot,
  ProviderUnavailableReason,
  RoutingTargetParseResult,
  SessionOverrideSettings,
  SessionRoutingPatch,
  SessionSettingsPatch,
  SubagentDefaultPolicy,
  SubagentDefaultStrategy,
  SubagentOverridePolicy,
  TaskSnapshot,
  ThinkingLevel,
  VisibleProviderSummary,
  WorkbuddySourceId,
  WorkbuddySourceState,
} from '../types';
import {
  WORKBUDDY_SOURCE_CN,
  WORKBUDDY_SOURCE_INTL,
  normalizeWorkbuddySourceId,
} from '../workbuddyProfiles';
import { sanitizeTaskForStorage } from '../taskMetadata';
import { sanitizeHistoryLogLine } from '../contextCompactor';
import {
  applyMigratedWorkbuddyState,
  createDefaultWorkbuddySourceState,
} from './workbuddyState';
import { deriveDefaultMainAgentState, normalizeMainAgentState } from './mainAgentState';
import { pruneExpiredCooldownsFromState } from './cooldownState';

export const MAX_PINNED_SLOTS = 8;
export const MAX_TASKS = 50;
export const MAX_LOGS_PER_TASK = 40;
export const MAX_TASK_LOG_CHARS = 300;

export function iso(ms: number): string {
  return new Date(ms).toISOString();
}

export function createDefaultState(now: number): HubState {
  const cnState = createDefaultWorkbuddySourceState(WORKBUDDY_SOURCE_CN);
  const intlState = createDefaultWorkbuddySourceState(WORKBUDDY_SOURCE_INTL);
  return {
    version: 1,
    updatedAt: iso(now),
    routing: { allowAgentPickEngine: true, lockedTarget: 'auto' },
    deepseek: { selectedModel: 'deepseek-chat', thinkingLevel: 'medium', balanceCny: null },
    workbuddy: cnState,
    workbuddySources: {
      [WORKBUDDY_SOURCE_CN]: cnState,
      [WORKBUDDY_SOURCE_INTL]: intlState,
    },
    workbuddyActiveSource: WORKBUDDY_SOURCE_CN,
    providerSettings: {},
    cooldowns: {},
    quotas: {},
    tasks: [],
    ui: { pinnedSlots: ['deepseek'] },
    subagentOverrides: {},
    disabledProviders: [],
    providerPriority: { enabled: false, order: [] },
    architecture: { mode: FRESH_INSTALL_ARCHITECTURE_MODE },
    peerReview: createDefaultPeerReviewPolicy(),
    localModelLifecycle: { ...DEFAULT_LOCAL_MODEL_IDLE_CONFIG },
  };
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

const CAPSULE_METRIC_IDS: ReadonlySet<CapsuleMetricId> = new Set([
  'auto',
  'rate',
  'quota',
  'today_tokens',
  'today_cost',
  'checkin',
]);

export function normalizeCapsuleMetric(value: unknown): CapsuleMetricId {
  return typeof value === 'string' && CAPSULE_METRIC_IDS.has(value as CapsuleMetricId)
    ? (value as CapsuleMetricId)
    : 'auto';
}

export function throwStateError(code: string, message: string, hint?: string): never {
  const error = new Error(message) as Error & { code?: string; hint?: string };
  error.code = code;
  if (hint) error.hint = hint;
  throw error;
}

export function validateCustomArchitectureRulePatch(raw: unknown): Record<string, unknown> {
  if (!isObject(raw)) {
    throwStateError('invalid_custom_rule', 'customRule must be an object', 'Provide a structured CustomArchitectureRule object.');
  }
  const out: Record<string, unknown> = {};
  if (raw.version !== undefined && raw.version !== 1) {
    throwStateError('invalid_custom_rule_version', 'customRule.version must be 1');
  }
  for (const key of ['allowSubagents', 'allowDagOrchestrator', 'blindMainAgent'] as const) {
    if (raw[key] === undefined) continue;
    if (typeof raw[key] !== 'boolean') {
      throwStateError('invalid_custom_rule', `customRule.${key} must be a boolean`);
    }
    out[key] = raw[key];
  }
  if (raw.maxSubagentTurns !== undefined) {
    if (raw.maxSubagentTurns === null) {
      out.maxSubagentTurns = null;
    } else if (typeof raw.maxSubagentTurns !== 'number' || !Number.isFinite(raw.maxSubagentTurns)) {
      throwStateError('invalid_custom_rule', 'customRule.maxSubagentTurns must be a finite number or null');
    } else {
      out.maxSubagentTurns = Math.min(100, Math.max(1, Math.round(raw.maxSubagentTurns)));
    }
  }
  if (raw.allowedTiers !== undefined) {
    if (raw.allowedTiers === null) {
      out.allowedTiers = null;
    } else if (
      !Array.isArray(raw.allowedTiers) ||
      raw.allowedTiers.some((entry) => typeof entry !== 'string')
    ) {
      throwStateError('invalid_custom_rule', 'customRule.allowedTiers must be an array of strings or null');
    } else {
      out.allowedTiers = raw.allowedTiers;
    }
  }
  if (raw.customPromptSnippet !== undefined) {
    if (raw.customPromptSnippet === null) {
      out.customPromptSnippet = null;
    } else if (typeof raw.customPromptSnippet !== 'string') {
      throwStateError('invalid_custom_rule', 'customRule.customPromptSnippet must be a string or null');
    } else {
      out.customPromptSnippet = raw.customPromptSnippet;
    }
  }
  return out;
}

export function validatePeerReviewPatch(raw: unknown): Partial<PeerReviewPolicy> {
  if (!isObject(raw)) {
    throwStateError('invalid_peer_review_policy', 'peerReview patch must be an object');
  }
  const out: Partial<PeerReviewPolicy> = {};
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
    if (
      typeof raw.reviewerStrategy !== 'string' ||
      !(PEER_REVIEW_STRATEGIES as readonly string[]).includes(raw.reviewerStrategy)
    ) {
      throwStateError(
        'invalid_peer_review_policy',
        `peerReview.reviewerStrategy must be one of: ${PEER_REVIEW_STRATEGIES.join(', ')}`,
      );
    }
    out.reviewerStrategy = raw.reviewerStrategy as PeerReviewPolicy['reviewerStrategy'];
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
    if (
      typeof raw.onExhausted !== 'string' ||
      !(PEER_REVIEW_ON_EXHAUSTED as readonly string[]).includes(raw.onExhausted)
    ) {
      throwStateError(
        'invalid_peer_review_policy',
        `peerReview.onExhausted must be one of: ${PEER_REVIEW_ON_EXHAUSTED.join(', ')}`,
      );
    }
    out.onExhausted = raw.onExhausted as PeerReviewPolicy['onExhausted'];
    touched = true;
  }
  if (!touched) {
    throwStateError('peer_review_fields_required', 'Provide at least one peerReview field to update');
  }
  return out;
}

export function clampPinned(slots: unknown): string[] {
  if (!Array.isArray(slots)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const slot of slots) {
    if (typeof slot !== 'string' || !slot || seen.has(slot)) continue;
    // The Subject Harness keystone (Overview) is always slot 1 and never counts toward favorites.
    if (slot === 'overview') continue;
    seen.add(slot);
    out.push(slot);
    if (out.length >= MAX_PINNED_SLOTS) break;
  }
  return out;
}

const SUBAGENT_OVERRIDE_MODES: ReadonlyArray<string> = [
  'inherit',
  'lock',
  'fixed',
  'free_then_cheap',
];
const SUBAGENT_DEFAULT_STRATEGIES: ReadonlyArray<string> = [
  'free_first',
  'free_then_cheap',
  'cheap_workhorse',
  'workbuddy_or_workhorse',
];

export function isThinkingLevel(value: unknown): value is ThinkingLevel {
  return value === 'off' || value === 'low' || value === 'medium' || value === 'high';
}

const PROVIDER_UNAVAILABLE_REASON_VALUES: ReadonlySet<string> = new Set<ProviderUnavailableReason>([
  'not_logged_in',
  'membership_required',
  'no_credits',
  'quota_exhausted',
  'rate_limited',
  'model_unavailable',
  'transient_failure',
]);

function isProviderUnavailableReason(value: unknown): value is ProviderUnavailableReason {
  return typeof value === 'string' && PROVIDER_UNAVAILABLE_REASON_VALUES.has(value);
}

export function isSubagentDefaultStrategy(value: unknown): value is SubagentDefaultStrategy {
  return typeof value === 'string' && SUBAGENT_DEFAULT_STRATEGIES.includes(value);
}

/** Sanitize a persisted subagentOverrides map into a clean record. */
export function sanitizeSubagentOverrides(raw: unknown): Record<string, SubagentOverridePolicy> {
  const out: Record<string, SubagentOverridePolicy> = {};
  if (!isObject(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (typeof key !== 'string' || !key || !isObject(value)) continue;
    const mode = value.mode;
    if (typeof mode !== 'string' || !SUBAGENT_OVERRIDE_MODES.includes(mode)) continue;
    const policy: SubagentOverridePolicy = { mode: mode as SubagentOverridePolicy['mode'] };
    if (typeof value.target === 'string') policy.target = value.target;
    if (isThinkingLevel(value.thinkingLevel)) policy.thinkingLevel = value.thinkingLevel;
    out[key] = policy;
  }
  return out;
}

/** Sanitize a persisted subagentDefaults map into a clean record. */
export function sanitizeSubagentDefaults(raw: unknown): Record<string, SubagentDefaultPolicy> {
  const out: Record<string, SubagentDefaultPolicy> = {};
  if (!isObject(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (typeof key !== 'string' || !key || !isObject(value)) continue;
    if (!isSubagentDefaultStrategy(value.strategy)) continue;
    const policy: SubagentDefaultPolicy = { strategy: value.strategy };
    if (isThinkingLevel(value.thinkingLevel)) policy.thinkingLevel = value.thinkingLevel;
    out[key] = policy;
  }
  return out;
}

export function sanitizeDisabledProviders(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) seen.add(item.trim());
  }
  return [...seen].sort();
}

const MAX_LOW_PRIVACY_PROVIDERS = 256;

export function sanitizeLowPrivacyProviders(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (seen.size >= MAX_LOW_PRIVACY_PROVIDERS) break;
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > 128 || /[\u0000-\u001f\u007f]/.test(trimmed)) continue;
    seen.add(trimmed);
  }
  return [...seen].sort();
}

const PROVIDER_PRIORITY_ALIAS_EXPANSIONS: Record<string, ReadonlyArray<string>> = {
  workbuddy: ['workbuddy-cn', 'workbuddy-intl'],
  workbuddy_cli: ['workbuddy-cn', 'workbuddy-intl'],
  'wb-cn': ['workbuddy-cn'],
  cn: ['workbuddy-cn'],
  'wb-intl': ['workbuddy-intl'],
  intl: ['workbuddy-intl'],
};

export function sanitizeProviderPriorityOrder(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (value: string): void => {
    if (!value || seen.has(value)) return;
    seen.add(value);
    out.push(value);
  };
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    const expanded = PROVIDER_PRIORITY_ALIAS_EXPANSIONS[lower];
    if (expanded) {
      for (const key of expanded) push(key);
    } else if (lower === 'workbuddy-cn' || lower === 'workbuddy-intl') {
      push(lower);
    } else {
      push(trimmed);
    }
  }
  return out;
}

export function sanitizeProviderPriority(raw: unknown): ProviderPriorityConfig {
  if (!isObject(raw)) return { enabled: false, order: [] };
  return {
    enabled: raw.enabled === true,
    order: sanitizeProviderPriorityOrder(raw.order),
  };
}

/** Merge a persisted (possibly older) state document onto defaults. */
export function sanitizeSessionRouting(
  raw: unknown,
  base: HubState['routing'],
  targetCtx?: { providers: ReadonlyArray<{ id: string }>; tiers: Record<string, unknown> },
): HubState['routing'] | undefined {
  if (!isObject(raw)) return undefined;
  const out: HubState['routing'] = {
    allowAgentPickEngine: base.allowAgentPickEngine,
    lockedTarget: base.lockedTarget,
    ...(base.paidFamilyOrder ? { paidFamilyOrder: base.paidFamilyOrder } : {}),
    ...(base.nativeTierFallbackMode ? { nativeTierFallbackMode: base.nativeTierFallbackMode } : {}),
  };
  if (typeof raw.allowAgentPickEngine === 'boolean') {
    out.allowAgentPickEngine = raw.allowAgentPickEngine;
  }
  if (typeof raw.lockedTarget === 'string') {
    const parsed = validateRoutingTargetInput(raw.lockedTarget, targetCtx);
    if (parsed.ok) {
      out.lockedTarget = parsed.canonical;
    } else {
      out.lockedTarget = 'auto';
      if (typeof raw.allowAgentPickEngine !== 'boolean') out.allowAgentPickEngine = true;
    }
  }
  if (raw.paidFamilyOrder === 'workbuddy_first' || raw.paidFamilyOrder === 'api_first') {
    out.paidFamilyOrder = raw.paidFamilyOrder;
  }
  if (
    raw.nativeTierFallbackMode === 'passthrough_with_warning' ||
    raw.nativeTierFallbackMode === 'block'
  ) {
    out.nativeTierFallbackMode = raw.nativeTierFallbackMode;
  }
  return out;
}

export function sanitizeSessionSettings(
  raw: unknown,
  now: number,
  targetCtx?: { providers: ReadonlyArray<{ id: string }>; tiers: Record<string, unknown> },
  baseRouting?: HubState['routing'],
): Record<string, SessionOverrideSettings> | undefined {
  if (!isObject(raw)) return undefined;
  const fallbackRouting = baseRouting ?? { allowAgentPickEngine: true, lockedTarget: 'auto' };
  const entries: Array<[string, SessionOverrideSettings]> = [];
  for (const [rawKey, rawEntry] of Object.entries(raw)) {
    const sessionId = normalizeSessionId(rawKey);
    if (!sessionId || !isObject(rawEntry)) continue;
    const updatedAt =
      typeof rawEntry.updatedAt === 'number' && Number.isFinite(rawEntry.updatedAt)
        ? rawEntry.updatedAt
        : 0;
    if (updatedAt <= 0 || now - updatedAt > SESSION_SETTINGS_TTL_MS) continue;
    const entry: SessionOverrideSettings = { updatedAt };
    if (rawEntry.architecture !== undefined && rawEntry.architecture !== null) {
      if (isObject(rawEntry.architecture)) {
        entry.architecture = normalizeArchitectureState(rawEntry.architecture);
      }
    }
    const auto = normalizeAutoLevelState(rawEntry.auto);
    if (auto) entry.auto = auto;
    if (rawEntry.routing !== undefined && rawEntry.routing !== null) {
      const routing = sanitizeSessionRouting(rawEntry.routing, fallbackRouting, targetCtx);
      if (routing) entry.routing = routing;
    }
    if (Array.isArray(rawEntry.disabledProviders)) {
      entry.disabledProviders = Array.from(
        new Set(
          rawEntry.disabledProviders
            .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
            .map((v) => v.trim()),
        ),
      ).sort();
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
    if (
      !entry.architecture &&
      !entry.auto &&
      !entry.routing &&
      !entry.disabledProviders &&
      !entry.providerPriority &&
      entry.lowPrivacyDisabled !== true &&
      entry.swarmEnabled !== true &&
      typeof entry.swarmExclusiveWrite !== 'boolean' &&
      typeof entry.swarmAllowWorkerSpawn !== 'boolean'
    ) continue;
    entries.push([sessionId, entry]);
  }
  if (entries.length === 0) return undefined;
  entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  const out: Record<string, SessionOverrideSettings> = {};
  for (const [sessionId, entry] of entries.slice(0, MAX_SESSION_SETTINGS_ENTRIES)) {
    out[sessionId] = entry;
  }
  return out;
}

export function migrateState(
  raw: unknown,
  now: number,
  targetCtx?: { providers: ReadonlyArray<{ id: string }>; tiers: Record<string, unknown> },
): HubState {
  const base = createDefaultState(now);
  if (!isObject(raw)) return base;
  const state = base;
  if (isObject(raw.routing)) {
    if (typeof raw.routing.allowAgentPickEngine === 'boolean')
      state.routing.allowAgentPickEngine = raw.routing.allowAgentPickEngine;
    if (typeof raw.routing.lockedTarget === 'string') {
      const parsed = validateRoutingTargetInput(raw.routing.lockedTarget, targetCtx);
      if (parsed.ok) {
        state.routing.lockedTarget = parsed.canonical;
      } else {
        // Invalid persisted lock (stale alias/typo): self-heal to an unlocked state.
        state.routing.lockedTarget = 'auto';
        state.routing.allowAgentPickEngine = true;
      }
    }
    if (raw.routing.paidFamilyOrder === 'workbuddy_first' || raw.routing.paidFamilyOrder === 'api_first')
      state.routing.paidFamilyOrder = raw.routing.paidFamilyOrder;
    if (
      raw.routing.nativeTierFallbackMode === 'passthrough_with_warning' ||
      raw.routing.nativeTierFallbackMode === 'block'
    )
      state.routing.nativeTierFallbackMode = raw.routing.nativeTierFallbackMode;
  }
  if (isObject(raw.deepseek)) {
    if (typeof raw.deepseek.selectedModel === 'string') state.deepseek.selectedModel = raw.deepseek.selectedModel;
    if (typeof raw.deepseek.thinkingLevel === 'string')
      state.deepseek.thinkingLevel = raw.deepseek.thinkingLevel as ThinkingLevel;
    if (typeof raw.deepseek.balanceCny === 'number' || raw.deepseek.balanceCny === null)
      state.deepseek.balanceCny = raw.deepseek.balanceCny as number | null;
  }
  applyMigratedWorkbuddyState(state, raw);
  const prevPolicyVersion =
    typeof raw.availabilityPolicyVersion === 'number' && Number.isFinite(raw.availabilityPolicyVersion)
      ? Math.floor(raw.availabilityPolicyVersion)
      : 1;
  state.availabilityPolicyVersion = AVAILABILITY_POLICY_VERSION;
  if (isObject(raw.providerSettings)) {
    const cleanedSettings: HubState['providerSettings'] = {};
    for (const [pid, rawEntry] of Object.entries(raw.providerSettings as Record<string, unknown>)) {
      if (!isObject(rawEntry)) continue;
      const entry = { ...(rawEntry as Record<string, unknown>) };
      if (typeof entry.selectedModel === 'string' && entry.selectedModel.trim()) {
        const sel = entry.selectedModel.trim();
        if (
          sel === 'deepseek/deepseek-r1:free' ||
          isUnsupportedSubagentModel(pid, { id: sel }) !== null
        ) {
          delete entry.selectedModel;
        }
      }
      cleanedSettings[pid] = entry as NonNullable<HubState['providerSettings']>[string];
    }
    state.providerSettings = cleanedSettings;
  }
  if (isObject(raw.cooldowns)) {
    const cleanedCooldowns: Record<string, CooldownEntry> = {};
    for (const [ck, cv] of Object.entries(raw.cooldowns as Record<string, unknown>)) {
      if (!isObject(cv) || typeof cv.until !== 'string') continue;
      const untilMs = Date.parse(cv.until);
      if (Number.isFinite(untilMs) && untilMs <= now) continue;
      if (prevPolicyVersion < AVAILABILITY_POLICY_VERSION && /deepseek\/deepseek-r1:free/i.test(ck)) continue;
      cleanedCooldowns[ck] = cv as unknown as CooldownEntry;
    }
    state.cooldowns = cleanedCooldowns;
  }
  if (isObject(raw.quotas)) state.quotas = raw.quotas as Record<string, ProviderQuotaSnapshot>;
  if (Array.isArray(raw.tasks)) {
    let recoveredOrphan = false;
    state.tasks = (raw.tasks as TaskSnapshot[])
      .filter((task) => isObject(task) && typeof task.taskId === 'string')
      .map((task): TaskSnapshot => {
        // Boot recovery: anything still queued/running was orphaned by the previous process.
        let recovered: TaskSnapshot = task;
        if (task.status === 'queued' || task.status === 'running') {
          recoveredOrphan = true;
          recovered = { ...task, status: 'interrupted', updatedAt: iso(now), endedAt: iso(now) };
        }
        // Zero-body history guard + bounded/reducted metadata + legacy-safe fallbacks.
        const sanitizedTask = sanitizeTaskForStorage(recovered, { nowIso: iso(now) });
        return Array.isArray(sanitizedTask.logs)
          ? { ...sanitizedTask, logs: boundTaskLogs(sanitizedTask.logs) }
          : sanitizedTask;
      })
      .slice(-MAX_TASKS);
    // Crashed tasks must not leave stale deducted credits behind.
    if (recoveredOrphan) {
      state.workbuddySources![WORKBUDDY_SOURCE_CN].activeTaskSpentCredits = 0;
      state.workbuddySources![WORKBUDDY_SOURCE_INTL].activeTaskSpentCredits = 0;
      state.workbuddy = state.workbuddySources![WORKBUDDY_SOURCE_CN];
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
      const def: SubagentDefaultPolicy = { strategy: 'free_then_cheap' };
      if (policy.thinkingLevel) def.thinkingLevel = policy.thinkingLevel;
      migratedDefaults[key] = def;
      delete migratedOverrides[key];
    } else if (policy.mode === 'fixed') {
      const normalized: SubagentOverridePolicy = { mode: 'lock' };
      if (policy.target !== undefined) normalized.target = policy.target;
      if (policy.thinkingLevel !== undefined) normalized.thinkingLevel = policy.thinkingLevel;
      migratedOverrides[key] = normalized;
    }
  }
  state.subagentOverrides = migratedOverrides;
  if (Object.keys(migratedDefaults).length > 0) state.subagentDefaults = migratedDefaults;
  else delete state.subagentDefaults;
  state.disabledProviders = sanitizeDisabledProviders(raw.disabledProviders);
  const migratedLowPrivacyProviders = sanitizeLowPrivacyProviders(raw.lowPrivacyProviders);
  if (migratedLowPrivacyProviders.length > 0) state.lowPrivacyProviders = migratedLowPrivacyProviders;
  state.providerPriority = sanitizeProviderPriority(raw.providerPriority);
  state.architecture = normalizeArchitectureState(raw.architecture);
  state.peerReview = normalizePeerReviewPolicy(raw.peerReview);
  state.localModelLifecycle = normalizeLocalModelIdleConfig(raw.localModelLifecycle);
  if (raw.webAccess !== undefined) {
    state.webAccess = normalizeWebAccessConfig(raw.webAccess, DEFAULT_WEB_ACCESS_CONFIG);
  }
  if (raw.agentAutoTune !== undefined) {
    state.agentAutoTune = normalizeAgentAutoTuneState(raw.agentAutoTune);
  }
  if (raw.providerAvailability && typeof raw.providerAvailability === 'object' && !Array.isArray(raw.providerAvailability)) {
    const cleanAvail: Record<string, import('../types').ProviderAvailabilityRecord> = {};
    for (const [k, v] of Object.entries(raw.providerAvailability as Record<string, unknown>)) {
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
      const rec = v as Record<string, unknown>;
      const pid = normalizeProviderKey(typeof rec.providerId === 'string' ? rec.providerId : k);
      if (!pid || rec.status !== 'unavailable') continue;
      const reason = isProviderUnavailableReason(rec.reason) ? rec.reason : 'transient_failure';
      const detail = typeof rec.detail === 'string' ? rec.detail : '';
      // Hard Invariant: single-model 404 (model_unavailable) MUST NEVER persist as a provider-wide lockout.
      if (reason === 'model_unavailable') continue;
      // Policy upgrade self-heal: clear legacy WorkBuddy per-model daily free limits that blocked credits models.
      if (
        prevPolicyVersion < AVAILABILITY_POLICY_VERSION &&
        isPerModelSwitchableLimit(pid, detail, reason)
      ) {
        continue;
      }
      let recoverAt: string | null = typeof rec.recoverAt === 'string' ? rec.recoverAt : null;
      if (recoverAt) {
        const recoverMs = Date.parse(recoverAt);
        if (Number.isFinite(recoverMs)) {
          if (recoverMs <= now) continue;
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
        nextProbeAt: typeof rec.nextProbeAt === 'string' ? rec.nextProbeAt : iso(now + 1800_000),
        failureCount: typeof rec.failureCount === 'number' && Number.isFinite(rec.failureCount) ? Math.max(1, Math.floor(rec.failureCount)) : 1,
        ...(typeof rec.lastErrorCode === 'string' ? { lastErrorCode: rec.lastErrorCode } : {}),
        ...(typeof rec.lastTaskId === 'string' ? { lastTaskId: rec.lastTaskId } : {}),
        acknowledgedByUserAt: typeof rec.acknowledgedByUserAt === 'string' ? rec.acknowledgedByUserAt : null,
      };
    }
    if (Object.keys(cleanAvail).length > 0) state.providerAvailability = cleanAvail;
  }
  if (raw.providerConcurrencyCaps && typeof raw.providerConcurrencyCaps === 'object' && !Array.isArray(raw.providerConcurrencyCaps)) {
    const cleanCaps: Record<string, import('../types').ProviderConcurrencyMemoryRecord> = {};
    for (const [k, v] of Object.entries(raw.providerConcurrencyCaps as Record<string, unknown>)) {
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
      const rec = v as Record<string, unknown>;
      const pid = normalizeProviderKey(k);
      const maxC = typeof rec.maxConcurrency === 'number' && Number.isFinite(rec.maxConcurrency)
        ? Math.max(1, Math.floor(rec.maxConcurrency))
        : 0;
      if (!pid || maxC < 1) continue;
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
          ? { probeIntervalMs: Math.max(10_000, Math.floor(rec.probeIntervalMs)) }
          : {}),
        ...(typeof rec.saturatedSuccesses === 'number' && Number.isFinite(rec.saturatedSuccesses)
          ? { saturatedSuccesses: Math.max(0, Math.floor(rec.saturatedSuccesses)) }
          : {}),
        ...(typeof rec.lastDebounceAt === 'number' && Number.isFinite(rec.lastDebounceAt)
          ? { lastDebounceAt: Math.floor(rec.lastDebounceAt) }
          : {}),
      };
    }
    if (Object.keys(cleanCaps).length > 0) state.providerConcurrencyCaps = cleanCaps;
  }
  const migratedSessionSettings = sanitizeSessionSettings(
    raw.sessionSettings,
    now,
    targetCtx,
    state.routing,
  );
  if (migratedSessionSettings) state.sessionSettings = migratedSessionSettings;
  else delete state.sessionSettings;
  const migratedMainAgent = normalizeMainAgentState(raw.mainAgent);
  if (migratedMainAgent) state.mainAgent = migratedMainAgent;
  else delete state.mainAgent;
  state.updatedAt = iso(now);
  return state;
}

export function boundTaskLogs(logs: unknown): string[] {
  if (!Array.isArray(logs)) return [];
  const lines = logs.filter((line): line is string => typeof line === 'string');
  const headChars = Math.floor(MAX_TASK_LOG_CHARS * 0.4);
  const tailChars = MAX_TASK_LOG_CHARS - headChars - 1;
  return lines
    .slice(-MAX_LOGS_PER_TASK)
    .map((line) =>
      line.length > MAX_TASK_LOG_CHARS
        ? `${line.slice(0, headChars)}…${line.slice(-tailChars)}`
        : line,
    );
}

function renameSyncWithRetry(src: string, dst: string): void {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      fs.renameSync(src, dst);
      return;
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') throw err;
    }
  }
  throw lastErr;
}

export function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    // Persist compact JSON: hub-state.json is internal machine state and can be
    // written on every task/log update, so indentation only adds CPU/disk I/O.
    fs.writeFileSync(temporary, JSON.stringify(value) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    renameSyncWithRetry(temporary, file);
  } finally {
    try {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    } catch {
      /* best-effort temp cleanup */
    }
  }
}

function normalizedSubagentOverrides(
  raw: Record<string, SubagentOverridePolicy> | undefined,
): Array<[string, SubagentOverridePolicy]> {
  const clean = sanitizeSubagentOverrides(raw ?? {});
  return Object.keys(clean)
    .sort()
    .map((key) => [key, clean[key]]);
}

function normalizedSubagentDefaults(
  raw: Record<string, SubagentDefaultPolicy> | undefined,
): Array<[string, SubagentDefaultPolicy]> {
  const clean = sanitizeSubagentDefaults(raw ?? {});
  return Object.keys(clean)
    .sort()
    .map((key) => [key, clean[key]]);
}

/** Canonical fingerprint of the schema-relevant slice of state. */
export function schemaFingerprint(state: HubState, providers: VisibleProviderSummary[]): string {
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
          [WORKBUDDY_SOURCE_CN]: {
            enabled: state.workbuddySources[WORKBUDDY_SOURCE_CN].enabled,
            selectedModel: state.workbuddySources[WORKBUDDY_SOURCE_CN].selectedModel,
            allowAutoModelSwitch: state.workbuddySources[WORKBUDDY_SOURCE_CN].allowAutoModelSwitch,
            allowedAutoModels: state.workbuddySources[WORKBUDDY_SOURCE_CN].allowedAutoModels,
          },
          [WORKBUDDY_SOURCE_INTL]: {
            enabled: state.workbuddySources[WORKBUDDY_SOURCE_INTL].enabled,
            selectedModel: state.workbuddySources[WORKBUDDY_SOURCE_INTL].selectedModel,
            allowAutoModelSwitch: state.workbuddySources[WORKBUDDY_SOURCE_INTL].allowAutoModelSwitch,
            allowedAutoModels: state.workbuddySources[WORKBUDDY_SOURCE_INTL].allowedAutoModels,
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

export function upsertTaskInState(state: HubState, task: TaskSnapshot, nowMs: number): void {
  const index = state.tasks.findIndex((t) => t.taskId === task.taskId);
  // Zero-body guard + bounded/redacted prompt/thinking/messages for persistence.
  const sanitized = sanitizeTaskForStorage(task, { nowIso: iso(nowMs) });
  const trimmed: TaskSnapshot = { ...sanitized, logs: boundTaskLogs(sanitized.logs) };
  if (index < 0) state.tasks.push(trimmed);
  else state.tasks[index] = trimmed;
  if (state.tasks.length > MAX_TASKS) state.tasks = state.tasks.slice(-MAX_TASKS);
}

export function findTaskInState(state: HubState, taskId: string, nowMs: number): TaskSnapshot | undefined {
  const task = state.tasks.find((t) => t.taskId === taskId);
  return task ? sanitizeTaskForStorage(task, { nowIso: iso(nowMs) }) : undefined;
}

export function appendTaskLogToSnapshot(task: TaskSnapshot, line: string, nowMs: number): boolean {
  const sanitizedLine = sanitizeHistoryLogLine(line);
  if (sanitizedLine === null) return false;
  task.logs = boundTaskLogs([...task.logs, sanitizedLine]);
  task.updatedAt = iso(nowMs);
  return true;
}

// ─────────────────────────── session settings helpers ───────────────────────────

export function listSessionSettingsFromState(
  state: HubState,
  nowMs: number,
): Array<{ sessionId: string; settings: SessionOverrideSettings }> {
  const entries = state.sessionSettings;
  if (!isObject(entries)) return [];
  const out: Array<{ sessionId: string; settings: SessionOverrideSettings }> = [];
  for (const [sessionId, entry] of Object.entries(entries)) {
    if (!normalizeSessionId(sessionId) || !isObject(entry)) continue;
    const updatedAt =
      typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0;
    if (updatedAt <= 0 || nowMs - updatedAt > SESSION_SETTINGS_TTL_MS) continue;
    out.push({ sessionId, settings: entry as SessionOverrideSettings });
  }
  out.sort((a, b) => b.settings.updatedAt - a.settings.updatedAt);
  return out;
}

export function getSessionSettingsFromState(
  state: HubState,
  sessionIdInput?: string | null,
  nowMs: number = Date.now(),
): SessionOverrideSettings | undefined {
  const sessionId = normalizeSessionId(sessionIdInput);
  if (!sessionId) return undefined;
  const entries = state.sessionSettings;
  if (!isObject(entries) || !Object.prototype.hasOwnProperty.call(entries, sessionId)) return undefined;
  const entry = entries[sessionId];
  if (!isObject(entry)) return undefined;
  const updatedAt =
    typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0;
  if (updatedAt <= 0 || nowMs - updatedAt > SESSION_SETTINGS_TTL_MS) return undefined;
  return entry as SessionOverrideSettings;
}

export function clearSessionSettingsInState(state: HubState, sessionIdInput: string): void {
  const sessionId = normalizeSessionId(sessionIdInput);
  if (!sessionId) {
    throwStateError('invalid_session_id', 'Invalid session id');
  }
  const entries = state.sessionSettings;
  if (!isObject(entries)) return;
  if (Object.prototype.hasOwnProperty.call(entries, sessionId)) delete entries[sessionId];
  if (Object.keys(entries).length === 0) delete state.sessionSettings;
}

export function planSessionSettingsMutation(input: {
  sessionIdInput: string;
  patch: SessionSettingsPatch;
  existing?: SessionOverrideSettings;
  globalArchitecture: ArchitectureState;
  targetCtx: { providers: ReadonlyArray<{ id: string }>; tiers: Record<string, unknown> };
  nowMs: number;
}): (state: HubState) => void {
  const sessionId = normalizeSessionId(input.sessionIdInput);
  if (!sessionId) {
    throwStateError(
      'invalid_session_id',
      'Invalid session id',
      'Provide a non-empty sessionId up to 128 characters without control characters or reserved keys.',
    );
  }
  const patch = input.patch;
  if (!isObject(patch)) {
    throwStateError('invalid_session_settings', 'Session settings patch must be an object');
  }
  const hasArchitecture = patch.architecture !== undefined;
  const hasRouting = patch.routing !== undefined;
  if (!hasArchitecture && !hasRouting) {
    throwStateError(
      'session_settings_fields_required',
      'Session settings patch is empty',
      'Provide architecture and/or routing overrides.',
    );
  }
  const targetCtx = input.targetCtx;
  let nextArchitecture: ArchitectureState | undefined;
  let nextAutoLevel: AutoArchitectureLevel | undefined;
  if (hasArchitecture) {
    if (!isObject(patch.architecture)) {
      throwStateError('invalid_architecture', 'architecture must be an object');
    }
    const archPatch = patch.architecture;
    const hasMode =
      archPatch.mode !== undefined &&
      archPatch.mode !== null &&
      String(archPatch.mode).trim() !== '';
    const parsedMode = hasMode ? normalizeAgentArchitectureMode(archPatch.mode) : null;
    if (hasMode && !parsedMode) {
      throwStateError(
        'invalid_architecture_mode',
        `Unknown architecture mode: ${String(archPatch.mode)}`,
        'Use one of: solo, auto, demiurge, orchestrator, boss, custom.',
      );
    }
    if (archPatch.restorePrevious !== undefined && typeof archPatch.restorePrevious !== 'boolean') {
      throwStateError('invalid_restore_previous', 'restorePrevious must be a boolean');
    }
    const restorePrevious = archPatch.restorePrevious === true;
    const hasStrict = archPatch.strictRestrictions !== undefined;
    if (hasStrict && typeof archPatch.strictRestrictions !== 'boolean') {
      throwStateError('invalid_strict_restrictions', 'strictRestrictions must be a boolean');
    }
    const rulePatch =
      archPatch.customRule !== undefined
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
      throwStateError(
        'architecture_mode_required',
        'Architecture mode is required',
        'Provide mode (solo|auto|demiurge|orchestrator|boss|custom), restorePrevious: true, customRule, strictRestrictions, or autoLevel.',
      );
    }
    const existing = input.existing;
    const current = normalizeArchitectureState(existing?.architecture ?? input.globalArchitecture);
    let nextMode: AgentArchitectureMode = current.mode;
    if (restorePrevious) {
      nextMode =
        current.mode === 'solo' ? current.previousNonSoloMode ?? 'demiurge' : parsedMode ?? current.mode;
    } else if (parsedMode) {
      nextMode = parsedMode;
    }
    if (nextMode === 'solo') {
      if (current.mode !== 'solo') {
        current.previousNonSoloMode = current.mode as Exclude<AgentArchitectureMode, 'solo'>;
      } else if (!current.previousNonSoloMode) {
        current.previousNonSoloMode = 'demiurge';
      }
    } else {
      delete current.previousNonSoloMode;
    }
    current.mode = nextMode;
    if (hasStrict && archPatch.strictRestrictions === true && !isStrictRestrictionsAllowedMode(nextMode)) {
      throwStateError(
        'strict_restrictions_not_allowed',
        'Strict restrictions cannot be enabled in Solo or Custom architecture mode.',
      );
    }
    if (hasStrict) {
      if (archPatch.strictRestrictions === true && isStrictRestrictionsAllowedMode(nextMode)) {
        current.strictRestrictions = true;
      } else {
        delete current.strictRestrictions;
      }
    } else if (!isStrictRestrictionsAllowedMode(nextMode)) {
      delete current.strictRestrictions;
    }
    if (rulePatch !== undefined) {
      const baseRule = normalizeCustomArchitectureRule(
        current.customRule,
        createDefaultCustomArchitectureRule(),
      );
      current.customRule = normalizeCustomArchitectureRule(rulePatch, baseRule);
    } else if (nextMode === 'custom' && !current.customRule) {
      current.customRule = createDefaultCustomArchitectureRule();
    }
    if (nextAutoLevel !== undefined && nextMode !== 'auto') {
      throwStateError(
        'auto_level_requires_auto_mode',
        'autoLevel can only be set while the conversation is in Auto mode',
        'Switch the conversation to Auto first.',
      );
    }
    if (changesArchitecture) nextArchitecture = normalizeArchitectureState(current);
  }

  let routingPatch: SessionRoutingPatch | undefined;
  let parsedLock: RoutingTargetParseResult | undefined;
  if (hasRouting) {
    if (!isObject(patch.routing)) {
      throwStateError('invalid_routing', 'routing must be an object');
    }
    const rp = patch.routing as SessionRoutingPatch;
    const hasAllow = rp.allowAgentPickEngine !== undefined;
    const hasLock = rp.lockedTarget !== undefined;
    const hasPaid = rp.paidFamilyOrder !== undefined;
    const hasNative = rp.nativeTierFallbackMode !== undefined;
    if (hasAllow && typeof rp.allowAgentPickEngine !== 'boolean') {
      throwStateError('invalid_allow_agent_pick_engine', 'allowAgentPickEngine must be a boolean');
    }
    if (hasLock) {
      if (rp.lockedTarget !== null && typeof rp.lockedTarget !== 'string') {
        throwStateError(
          'invalid_locked_target',
          'lockedTarget must be a string or null',
          'Use null, "", or "auto" to unlock routing.',
        );
      }
      parsedLock = validateRoutingTargetInput(rp.lockedTarget, targetCtx);
      if (!parsedLock.ok) {
        const error = new Error(
          parsedLock.hint ?? parsedLock.error ?? 'invalid_locked_target',
        ) as Error & { code?: string; hint?: string };
        error.code = parsedLock.error ?? 'invalid_locked_target';
        error.hint = parsedLock.hint;
        throw error;
      }
    }
    if (hasPaid && rp.paidFamilyOrder !== 'workbuddy_first' && rp.paidFamilyOrder !== 'api_first') {
      throwStateError('invalid_paid_family_order', 'paidFamilyOrder must be workbuddy_first or api_first');
    }
    if (
      hasNative &&
      rp.nativeTierFallbackMode !== 'passthrough_with_warning' &&
      rp.nativeTierFallbackMode !== 'block'
    ) {
      throwStateError(
        'invalid_native_tier_fallback_mode',
        'nativeTierFallbackMode must be passthrough_with_warning or block',
      );
    }
    if (!hasAllow && !hasLock && !hasPaid && !hasNative) {
      throwStateError(
        'routing_fields_required',
        'Routing patch is empty',
        'Provide allowAgentPickEngine, lockedTarget, paidFamilyOrder, or nativeTierFallbackMode.',
      );
    }
    routingPatch = rp;
  }

  const nowMs = input.nowMs;
  return (state: HubState) => {
    const entries = isObject(state.sessionSettings) ? state.sessionSettings : {};
    const existing = entries[sessionId];
    const entry: SessionOverrideSettings = {
      ...(isObject(existing) ? (existing as SessionOverrideSettings) : {}),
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
      const baseRouting =
        isObject(existing) && isObject(existing.routing) ? existing.routing : state.routing;
      const nextRouting: HubState['routing'] = {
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
      if (
        routingPatch.nativeTierFallbackMode === 'passthrough_with_warning' ||
        routingPatch.nativeTierFallbackMode === 'block'
      ) {
        nextRouting.nativeTierFallbackMode = routingPatch.nativeTierFallbackMode;
      }
      entry.routing = nextRouting;
    }
    if (!isObject(state.sessionSettings)) state.sessionSettings = {};
    state.sessionSettings[sessionId] = entry;
  };
}

export function setSessionAutoLevelInState(
  state: HubState,
  sessionIdInput: string,
  next: Omit<AutoLevelState, 'at'>,
  nowMs: number,
): void {
  const sessionId = normalizeSessionId(sessionIdInput);
  if (!sessionId) throwStateError('invalid_session_id', 'Invalid session id');
  const auto = normalizeAutoLevelState({ ...next, at: nowMs });
  if (!auto) throwStateError('invalid_auto_level', 'autoLevel must be light or project');
  if (!isObject(state.sessionSettings)) state.sessionSettings = {};
  const existing = state.sessionSettings[sessionId];
  state.sessionSettings[sessionId] = {
    ...(isObject(existing) ? (existing as SessionOverrideSettings) : {}),
    auto,
    updatedAt: nowMs,
  };
}

export function applySessionArchitectureOverrideToState(
  state: HubState,
  sessionIdInput: string,
  architectureInput: ArchitectureState | null | undefined,
  nowMs: number,
): void {
  const sessionId = normalizeSessionId(sessionIdInput);
  if (!sessionId) {
    throwStateError('invalid_session_id', 'Invalid session id');
  }
  if (architectureInput === undefined || architectureInput === null) {
    const entries = state.sessionSettings;
    if (!isObject(entries) || !Object.prototype.hasOwnProperty.call(entries, sessionId)) return;
    const raw = entries[sessionId];
    if (!isObject(raw)) return;
    const entry = raw as SessionOverrideSettings;
    if (entry.architecture !== undefined) delete entry.architecture;
    const hasRouting = entry.routing !== undefined && entry.routing !== null;
    const hasDisabled = Array.isArray(entry.disabledProviders);
    const hasPriority = entry.providerPriority !== undefined && entry.providerPriority !== null;
    if (!hasRouting && !hasDisabled && !hasPriority && !entry.auto) {
      delete entries[sessionId];
      if (Object.keys(entries).length === 0) delete state.sessionSettings;
    } else {
      entry.updatedAt = nowMs;
    }
    return;
  }
  const nextArchitecture = normalizeArchitectureState(architectureInput);
  const entries = isObject(state.sessionSettings) ? state.sessionSettings : {};
  const existing = entries[sessionId];
  const entry: SessionOverrideSettings = {
    ...(isObject(existing) ? (existing as SessionOverrideSettings) : {}),
    updatedAt: nowMs,
    architecture: nextArchitecture,
  };
  if (!isObject(state.sessionSettings)) state.sessionSettings = {};
  state.sessionSettings[sessionId] = entry;
}

export function applyLowPrivacyDisabledToState(
  state: HubState,
  disabled: boolean,
  sessionIdInput: string,
  nowMs: number,
): void {
  const sessionId = normalizeSessionId(sessionIdInput);
  if (!sessionId) {
    throwStateError(
      'invalid_session_id',
      'Invalid session id',
      'Provide a non-empty sessionId up to 128 characters without control characters or reserved keys.',
    );
  }
  if (typeof disabled !== 'boolean') {
    throwStateError('invalid_low_privacy_disabled', 'disabled must be a boolean');
  }
  if (!isObject(state.sessionSettings)) {
    if (!disabled) return;
    state.sessionSettings = {};
  }
  const entries = state.sessionSettings;
  const existing = isObject(entries[sessionId])
    ? (entries[sessionId] as SessionOverrideSettings)
    : undefined;
  if (disabled) {
    entries[sessionId] = {
      ...(existing ?? {}),
      lowPrivacyDisabled: true,
      updatedAt: nowMs,
    };
    return;
  }
  if (!existing) return;
  const entry: SessionOverrideSettings = { ...existing, updatedAt: nowMs };
  delete entry.lowPrivacyDisabled;
  const hasArch = entry.architecture !== undefined && entry.architecture !== null;
  const hasRouting = entry.routing !== undefined && entry.routing !== null;
  const hasDisabled = Array.isArray(entry.disabledProviders);
  const hasPriority = entry.providerPriority !== undefined && entry.providerPriority !== null;
  const hasSwarm =
    entry.swarmEnabled === true ||
    typeof entry.swarmExclusiveWrite === 'boolean' ||
    typeof entry.swarmAllowWorkerSpawn === 'boolean';
  if (!hasArch && !entry.auto && !hasRouting && !hasDisabled && !hasPriority && !hasSwarm) {
    delete entries[sessionId];
    if (Object.keys(entries).length === 0) delete state.sessionSettings;
  } else {
    entries[sessionId] = entry;
  }
}

export function readSessionSwarmSettings(
  state: HubState,
  sessionIdInput?: string | null,
): { enabled: boolean; exclusiveWrite: boolean; allowWorkerSpawn: boolean } {
  const sessionId = normalizeSessionId(sessionIdInput);
  const entry =
    sessionId && isObject(state.sessionSettings)
      ? (state.sessionSettings[sessionId] as SessionOverrideSettings | undefined)
      : undefined;
  return {
    enabled: entry?.swarmEnabled === true,
    exclusiveWrite: typeof entry?.swarmExclusiveWrite === 'boolean' ? entry.swarmExclusiveWrite : true,
    allowWorkerSpawn: entry?.swarmAllowWorkerSpawn === true,
  };
}

export function applySessionSwarmSettingsToState(
  state: HubState,
  sessionId: string,
  patch: { enabled?: boolean; exclusiveWrite?: boolean; allowWorkerSpawn?: boolean },
  nowMs: number,
): void {
  if (!isObject(state.sessionSettings)) state.sessionSettings = {};
  const entries = state.sessionSettings;
  const existing = isObject(entries[sessionId])
    ? (entries[sessionId] as SessionOverrideSettings)
    : undefined;
  const entry: SessionOverrideSettings = { ...(existing ?? {}), updatedAt: nowMs };
  if (typeof patch.enabled === 'boolean') {
    if (patch.enabled) entry.swarmEnabled = true;
    else delete entry.swarmEnabled;
  }
  if (typeof patch.exclusiveWrite === 'boolean') {
    if (patch.exclusiveWrite === false) entry.swarmExclusiveWrite = false;
    else delete entry.swarmExclusiveWrite;
  }
  if (typeof patch.allowWorkerSpawn === 'boolean') {
    if (patch.allowWorkerSpawn) entry.swarmAllowWorkerSpawn = true;
    else delete entry.swarmAllowWorkerSpawn;
  }
  const hasAny =
    (entry.architecture !== undefined && entry.architecture !== null) ||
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
    if (Object.keys(entries).length === 0) delete state.sessionSettings;
  } else {
    entries[sessionId] = entry;
  }
}

export function swarmEnabledSessionIdsFromState(state: HubState): string[] {
  const entries = isObject(state.sessionSettings) ? state.sessionSettings : null;
  if (!entries) return [];
  const out: string[] = [];
  for (const [sid, raw] of Object.entries(entries)) {
    if (isObject(raw) && (raw as SessionOverrideSettings).swarmEnabled === true) {
      out.push(sid);
    }
  }
  return out;
}

// ─────────────────────────── auto-tune state helpers ───────────────────────────

export interface AutoTuneStoreBridge {
  commit: (mutate: (state: HubState) => void) => unknown;
  nowMs: () => number;
  currentState: () => AgentAutoTuneState;
}

export function setAgentAutoTuneModeInState(
  state: HubState,
  mode: AgentAutoTuneMode,
  nowMs: number,
): void {
  const cleanMode: AgentAutoTuneMode = mode === 'approve' || mode === 'auto_safe' ? mode : 'off';
  const cur = normalizeAgentAutoTuneState(state.agentAutoTune);
  const nowIso = new Date(nowMs).toISOString();
  cur.mode = cleanMode;
  cur.auditLog = [
    { at: nowIso, action: 'set_mode', summary: `Mode set to ${cleanMode}`, actor: 'user' as const },
    ...cur.auditLog,
  ].slice(0, 30);
  state.agentAutoTune = cur;
}

export function applyValidatedAutoTuneWithBridge(
  bridge: AutoTuneStoreBridge,
  changes: AutoTuneChanges,
  reason: string,
  actor: 'user' | 'agent',
  proposalId?: string,
): { snapshotId: string; summary: string } {
  const nowMs = bridge.nowMs();
  const nowIso = new Date(nowMs).toISOString();
  const snapshotId = createAutoTuneId('snap');
  const summaryParts: string[] = [];

  bridge.commit((state) => {
    const cur = normalizeAgentAutoTuneState(state.agentAutoTune);
    const snap: AutoTuneSnapshot = {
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
      const cleared = pruneExpiredCooldownsFromState(state.cooldowns, nowMs);
      summaryParts.push(`cleared_stale_cd(${cleared})`);
    }

    if (changes.quarantineModels && changes.quarantineModels.length > 0) {
      if (!state.cooldowns) state.cooldowns = {};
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
      for (const id of changes.disableProviders) curDisabled.add(id);
      state.disabledProviders = [...curDisabled];
      summaryParts.push(`disabled(${changes.disableProviders.join(',')})`);
    }

    if (changes.idleShutdownMinutes) {
      const curIdle = normalizeLocalModelIdleConfig(state.localModelLifecycle);
      if (changes.idleShutdownMinutes.local !== undefined) {
        curIdle.idleTimeoutMs = changes.idleShutdownMinutes.local * 60_000;
      }
      if (changes.idleShutdownMinutes.cli !== undefined) {
        curIdle.cliIdleTimeoutMs = changes.idleShutdownMinutes.cli * 60_000;
      }
      if (changes.idleShutdownMinutes.ide !== undefined) {
        curIdle.ideIdleTimeoutMs = changes.idleShutdownMinutes.ide * 60_000;
      }
      state.localModelLifecycle = curIdle;
      summaryParts.push('idle_ttl');
    }

    if (proposalId) {
      cur.proposals = cur.proposals.map((p) =>
        p.proposalId === proposalId
          ? { ...p, status: 'applied' as const, appliedAt: nowIso, snapshotId }
          : p,
      );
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

export function proposeOrApplyAutoTuneWithBridge(
  bridge: AutoTuneStoreBridge,
  input: { reason?: unknown; changes?: unknown; dryRun?: unknown },
): {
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
  const cur = bridge.currentState();
  const validated = validateAutoTuneChanges(input.changes);
  if (validated.ok === false) {
    return {
      ok: false,
      status: validated.status,
      code: validated.code,
      error: validated.error,
      mode: cur.mode,
    };
  }
  const reason =
    typeof input.reason === 'string' && input.reason.trim()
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
    const proposalId = createAutoTuneId('prop');
    const nowIso = new Date(bridge.nowMs()).toISOString();
    const proposal: AutoTuneProposal = {
      proposalId,
      createdAt: nowIso,
      reason,
      changes: validated.changes,
      status: 'pending',
    };
    bridge.commit((state) => {
      const next = normalizeAgentAutoTuneState(state.agentAutoTune);
      next.proposals = [proposal, ...next.proposals].slice(0, 10);
      next.auditLog = [
        { at: nowIso, action: 'propose', summary: reason.slice(0, 120), actor: 'agent' as const },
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

export function reviewAutoTuneProposalWithBridge(
  bridge: AutoTuneStoreBridge,
  proposalId: string,
  action: 'apply' | 'reject',
): { ok: boolean; error?: string; snapshotId?: string; summary?: string } {
  const cur = bridge.currentState();
  const target = cur.proposals.find((p) => p.proposalId === proposalId && p.status === 'pending');
  if (!target) return { ok: false, error: 'proposal_not_found' };
  if (action === 'reject') {
    const nowIso = new Date(bridge.nowMs()).toISOString();
    bridge.commit((state) => {
      const next = normalizeAgentAutoTuneState(state.agentAutoTune);
      next.proposals = next.proposals.map((p) =>
        p.proposalId === proposalId ? { ...p, status: 'rejected' as const } : p,
      );
      next.auditLog = [
        { at: nowIso, action: 'reject', summary: `Rejected ${proposalId}`, actor: 'user' as const },
        ...next.auditLog,
      ].slice(0, 30);
      state.agentAutoTune = next;
    });
    return { ok: true };
  }
  const res = applyValidatedAutoTuneWithBridge(bridge, target.changes, target.reason, 'user', proposalId);
  return { ok: true, snapshotId: res.snapshotId, summary: res.summary };
}

export function rollbackAutoTuneWithBridge(
  bridge: AutoTuneStoreBridge,
  snapshotId?: string,
): { ok: boolean; error?: string; restoredSnapshotId?: string } {
  const cur = bridge.currentState();
  const target = snapshotId
    ? cur.snapshots.find((s) => s.snapshotId === snapshotId)
    : cur.snapshots[0];
  if (!target) return { ok: false, error: 'snapshot_not_found' };
  const nowIso = new Date(bridge.nowMs()).toISOString();
  bridge.commit((state) => {
    if (target.providerPriority) state.providerPriority = JSON.parse(JSON.stringify(target.providerPriority));
    if (Array.isArray(target.disabledProviders)) state.disabledProviders = [...target.disabledProviders];
    if (target.cooldowns) state.cooldowns = JSON.parse(JSON.stringify(target.cooldowns));
    if (target.localModelLifecycle) state.localModelLifecycle = JSON.parse(JSON.stringify(target.localModelLifecycle));
    const next = normalizeAgentAutoTuneState(state.agentAutoTune);
    next.snapshots = next.snapshots.filter((s) => s.snapshotId !== target.snapshotId);
    next.auditLog = [
      { at: nowIso, action: 'rollback', summary: `Rolled back ${target.snapshotId}`, actor: 'user' as const },
      ...next.auditLog,
    ].slice(0, 30);
    state.agentAutoTune = next;
  });
  return { ok: true, restoredSnapshotId: target.snapshotId };
}

// ─────────────────────────── architecture / peer-review helpers ───────────────────────────

export function applyArchitectureModeToState(
  state: HubState,
  modeInput?: AgentArchitectureMode | string | null,
  opts: { restorePrevious?: boolean; customRule?: Record<string, unknown>; strictRestrictions?: boolean } = {},
): void {
  const hasMode = modeInput !== undefined && modeInput !== null && String(modeInput).trim() !== '';
  const parsedMode = hasMode ? normalizeAgentArchitectureMode(modeInput) : null;
  if (hasMode && !parsedMode) {
    throwStateError(
      'invalid_architecture_mode',
      `Unknown architecture mode: ${String(modeInput)}`,
      'Use one of: solo, auto, demiurge, orchestrator, boss, custom.',
    );
  }
  const hasStrict = opts.strictRestrictions !== undefined;
  if (hasStrict && typeof opts.strictRestrictions !== 'boolean') {
    throwStateError('invalid_strict_restrictions', 'strictRestrictions must be a boolean');
  }
  if (!parsedMode && opts.restorePrevious !== true && opts.customRule === undefined && !hasStrict) {
    throwStateError(
      'architecture_mode_required',
      'Architecture mode is required',
      'Provide mode (solo|auto|demiurge|orchestrator|boss|custom), restorePrevious: true, customRule, or strictRestrictions.',
    );
  }
  const rulePatch = opts.customRule !== undefined ? validateCustomArchitectureRulePatch(opts.customRule) : undefined;
  const current = normalizeArchitectureState(state.architecture);
  let nextMode: AgentArchitectureMode = current.mode;
  if (opts.restorePrevious === true) {
    nextMode = current.mode === 'solo' ? current.previousNonSoloMode ?? 'demiurge' : parsedMode ?? current.mode;
  } else if (parsedMode) {
    nextMode = parsedMode;
  }
  if (opts.strictRestrictions === true && !isStrictRestrictionsAllowedMode(nextMode)) {
    throwStateError(
      'strict_restrictions_not_allowed',
      'Strict restrictions cannot be enabled in Solo or Custom architecture mode.',
    );
  }
  if (nextMode === 'solo') {
    if (current.mode !== 'solo') {
      current.previousNonSoloMode = current.mode as Exclude<AgentArchitectureMode, 'solo'>;
    } else if (!current.previousNonSoloMode) {
      current.previousNonSoloMode = 'demiurge';
    }
  } else {
    delete current.previousNonSoloMode;
  }
  current.mode = nextMode;
  if (hasStrict) {
    if (opts.strictRestrictions === true && isStrictRestrictionsAllowedMode(nextMode)) {
      current.strictRestrictions = true;
    } else {
      delete current.strictRestrictions;
    }
  } else if (!isStrictRestrictionsAllowedMode(nextMode)) {
    delete current.strictRestrictions;
  }
  if (rulePatch !== undefined) {
    const baseRule = normalizeCustomArchitectureRule(
      current.customRule,
      createDefaultCustomArchitectureRule(),
    );
    current.customRule = normalizeCustomArchitectureRule(rulePatch, baseRule);
  } else if (nextMode === 'custom' && !current.customRule) {
    current.customRule = createDefaultCustomArchitectureRule();
  }
  state.architecture = normalizeArchitectureState(current);
  if (nextMode === 'boss') {
    const fallbackMain = deriveDefaultMainAgentState(state);
    const currentMain = normalizeMainAgentState(state.mainAgent, fallbackMain) ?? fallbackMain;
    state.mainAgent = { ...currentMain, operatingMode: 'packet_only' };
  }
  state.peerReview = normalizePeerReviewPolicy(state.peerReview);
}

export function applyCustomArchitectureRuleToState(
  state: HubState,
  patch: Record<string, unknown> | Partial<CustomArchitectureRule>,
): void {
  const rulePatch = validateCustomArchitectureRulePatch(patch);
  const current = normalizeArchitectureState(state.architecture);
  const baseRule = normalizeCustomArchitectureRule(current.customRule, createDefaultCustomArchitectureRule());
  current.customRule = normalizeCustomArchitectureRule(rulePatch, baseRule);
  state.architecture = current;
}

export function applyPeerReviewPolicyToState(
  state: HubState,
  patch: Partial<PeerReviewPolicy> | Record<string, unknown>,
): void {
  const nextPatch = validatePeerReviewPatch(patch);
  const base = normalizePeerReviewPolicy(state.peerReview);
  state.peerReview = normalizePeerReviewPolicy(nextPatch, base);
}
