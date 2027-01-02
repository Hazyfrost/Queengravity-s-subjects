/**
 * Core data contracts for the Unified Subject Harness (Contract v1 §2, v2 §1).
 * Pure types + a few tiny helpers; no I/O, no Electron.
 */
import type {
  HudDegradedReason,
  HudVisualSignals,
  HudVisualTelemetry,
} from './hudVisualState';
import type { ContextCompactionConfig } from './contextCompactor';
import type { ProviderCheckinStatePublic } from './providers/types';
import type { LocalModelIdleConfig, LocalModelLifecyclePublicSnapshot } from './localModelLifecycle';
import type { FreeAuthPublicSession } from './freeProviderAuth';
import type { TraeWorkerPublicStatus } from './ide/types';
import type { VerificationResult } from './verify';
import type { WebAccessConfig } from './webTools';
import type { ProviderBillingProfile, UserBillingTag } from './memory/types';
export type { ProviderBillingProfile, UserBillingTag } from './memory/types';
export type {
  CapsuleVisualPhase,
  HudDegradedReason,
  HudVisualSignals,
  HudVisualTelemetry,
} from './hudVisualState';
export type { ContextCompactionConfig } from './contextCompactor';

export type ThinkingLevel = 'off' | 'low' | 'medium' | 'high';

export type ApiFormat = 'openai' | 'anthropic' | 'google' | 'ollama' | 'auto';

/** REQ-017 §4.2 — price metadata: canonical USD/1M + official display currency. */
export type PriceCurrency = 'USD' | 'CNY';
export type PriceSource = 'manual' | 'provider_api' | 'models_dev' | 'official_web' | 'builtin';
export type ProviderSource = 'builtin' | 'custom_config' | 'custom_models';

export type ThinkingMapping =
  | { kind: 'model_switch'; off: string; low?: string; medium?: string; high: string }
  | { kind: 'field'; field: string; map: Record<ThinkingLevel, unknown> }
  | { kind: 'none' };

export interface ProviderModelSpec {
  id: string;
  context_window: number;
  is_free?: boolean;
  /** Canonical USD per 1M tokens (never display currency). */
  price_per_1m_in?: number;
  price_per_1m_out?: number;
  /** REQ-017 §4.2 — optional additive metadata; all optional for compatibility. */
  price_per_1m_cache_read?: number;
  price_currency?: PriceCurrency;
  price_raw_in?: number;
  price_raw_out?: number;
  price_source?: PriceSource;
  price_source_url?: string;
  price_updated_at?: string;
  /** REQ-032 — false when CLI reports the model is unavailable on current plan. */
  available?: boolean;
  unavailableReason?: string;
  /** Optional per-model user-declared real billing tag (overrides provider billing & catalog is_free). */
  user_billing_tag?: UserBillingTag;
}

export type ProviderDriver = 'api_agent' | 'cli_subagent' | 'ide' | 'agy_official_native';
export type QuotaDriver = 'balance_api' | 'rate_limit' | 'local_ledger' | 'oauth_credits' | 'agy_official_ledger';

export interface ProviderApiKeySlot {
  /** Stable slot identifier within the provider (e.g. "key-1", "work", "backup"). */
  id: string;
  /** Optional user-friendly label (never contains the secret). */
  label?: string;
  /** Legacy/plaintext API key (auto-migrated to apiKeyEnc when safeStorage is available). */
  apiKey?: string;
  /** DPAPI/safeStorage encrypted API key ("dpapi:<base64>"). */
  apiKeyEnc?: string;
  /** Reference string ("inline:...", "env:...", "custom_model:..."). */
  api_key_ref?: string;
  /** Default true; set false to temporarily disable this key slot without deleting it. */
  enabled?: boolean;
}

export interface ProviderApiKeySlotPublic {
  id: string;
  label: string;
  enabled: boolean;
  configured: boolean;
  /** Safe masked preview showing only the first & last few chars (never full secret). */
  maskedKey?: string;
  /** True when projected from legacy top-level provider.apiKey / apiKeyEnc / api_key_ref. */
  isPrimary?: boolean;
}

export interface ProviderConfig {
  id: string;
  label?: string;
  driver: ProviderDriver;
  quota_driver: QuotaDriver;
  api_format?: ApiFormat;
  base_url?: string;
  api_key_ref?: string;
  /** Contract UI v3.7 §1 — legacy plaintext API key (auto-migrated to apiKeyEnc). */
  apiKey?: string;
  /** Contract UI v3.7 §1 — DPAPI/safeStorage encrypted API key ("dpapi:<base64>"). */
  apiKeyEnc?: string;
  /** Multi-API key pool for the same provider (concurrent/failover key slots). */
  apiKeys?: ProviderApiKeySlot[];
  /** Optional custom display name for the legacy primary API key slot. */
  primaryKeyLabel?: string;
  thinking_mapping?: ThinkingMapping;
  /** Default thinking level for this provider (editable in providers.json; overridden by request/HUD). */
  thinking_level?: ThinkingLevel;
  cli_command?: string;
  dynamic_models?: boolean;
  category?: ProviderCategory;
  /** REQ-056 — IDE worker adapter type (`ide` driver), e.g. `trae`. */
  ideType?: string;
  /** Contract v1 §B — WorkBuddy virtual source edition (`cn` | `intl`). */
  workbuddySource?: 'cn' | 'intl';
  /** Contract v1 §B — daily free-quota reset timezone (IANA or UTC). */
  resetTimezone?: string;
  /** Contract v1 §B — optional isolated profile directory name override. */
  profileDirName?: string;
  /** REQ-017 §1.1 — set on providers created via `+ Add Provider` (or promoted). */
  userAdded?: boolean;
  /** Default enabled state for built-in providers (e.g. `agy_official` defaults to false). */
  enabled?: boolean;
  /** When true, provider is permanently excluded from automatic routing pools (auto/free_first/etc.). */
  escalation_only?: boolean;
  /** User-declared real billing profile (overrides catalog is_free & provider-id regex heuristics). */
  billing?: ProviderBillingProfile;
  models: ProviderModelSpec[];
}

export interface ProvidersConfigFile {
  version: 1;
  providers: ProviderConfig[];
}

export interface TierConfig {
  label: string;
  chain: string[];
  fallback_on: string[];
  max_context_pct?: number;
  timeout_ms?: number;
  max_steps?: number;
}

export interface TiersConfigFile {
  version: 1;
  tiers: Record<string, TierConfig>;
}

export interface CooldownEntry {
  until: string;
  reason: string;
  retryAfterSec?: number;
  consecutiveFailures?: number;
  lastFailedAt?: string;
}

export type TaskStatus = 'queued' | 'running' | 'completed' | 'failed' | 'aborted' | 'interrupted';

export type HubToolName = 'offload_fast_task' | 'delegate_heavy_subagent';

export interface TaskMessage {
  role: 'user' | 'assistant';
  text: string;
  at: string;
  truncated?: boolean;
}

export interface TaskContextUsage {
  usedTokens?: number;
  limitTokens?: number;
  pct?: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
  reasoningTokens?: number;
}

export interface TaskFailedAttempt {
  provider: string;
  model?: string;
  error?: string;
  failureKind?: string;
  at: string;
}

export interface TaskChangedFileView {
  path: string;
  insertions: number;
  deletions: number;
  diff?: string;
}

export interface TaskSnapshot {
  taskId: string;
  /** Concise human-readable title; never the raw taskId. */
  title?: string;
  tool: HubToolName;
  status: TaskStatus;
  tier?: string;
  provider?: string;
  model?: string;
  startedAt: string;
  updatedAt: string;
  endedAt?: string;
  spent?: string;
  spentCredits?: number;
  tokens?: { input: number; output: number; cached?: number; reasoning?: number };
  sessionId?: string;
  /** Bounded, redacted task content as received by the subagent. */
  prompt?: string;
  /** Bounded, redacted reasoning text when the provider exposes it. */
  thinking?: string;
  /** Explicit note when the provider/driver did not return reasoning. */
  thinkingUnavailableReason?: string;
  /** Bounded, redacted user/assistant conversation history. */
  messages?: TaskMessage[];
  contextUsage?: TaskContextUsage;
  /** WorkBuddy credit accounting source for this task (P1 §3). */
  creditSource?: 'jsonl_ledger' | 'jsonl_missing' | 'stream_json';
  cwd?: string;
  /** Contract UI v3.6 §1 — context compaction observability. */
  compactionCount?: number;
  savedTokensEst?: number;
  /** The project's verification of this task's changes; `completed` only means the worker stopped. */
  verification?: { status: 'running' | VerificationResult['status']; command?: string; message?: string };
  /** Bounded per-file change summary (path/insertions/deletions + capped diff). */
  changedFiles?: TaskChangedFileView[];
  logs: string[];
  error?: string;
  /** Per-candidate failures followed by a successful fallback attempt. */
  failedAttempts?: TaskFailedAttempt[];
}

export type WorkbuddyFreeQuotaSource = 'local_cache' | 'cli' | 'reconcile' | 'unavailable';

export const WORKBUDDY_EDITIONS = ['cn', 'intl', 'cloudhosted', 'selfhosted', 'iOA'] as const;

export type WorkbuddyEdition = (typeof WORKBUDDY_EDITIONS)[number];

/** Contract v1 §A — dual WorkBuddy virtual source ids. */
export const WORKBUDDY_SOURCE_CN = 'workbuddy-cn' as const;
export const WORKBUDDY_SOURCE_INTL = 'workbuddy-intl' as const;
export const WORKBUDDY_SOURCE_IDS = [WORKBUDDY_SOURCE_CN, WORKBUDDY_SOURCE_INTL] as const;
export type WorkbuddySourceId = (typeof WORKBUDDY_SOURCE_IDS)[number];

export const WORKBUDDY_PERMISSION_MODES = [
  'acceptEdits',
  'bypassPermissions',
  'default',
  'plan',
  'dontAsk',
  'auto',
] as const;
export type WorkbuddyPermissionMode = (typeof WORKBUDDY_PERMISSION_MODES)[number];

export function normalizeWorkbuddyEdition(value: unknown): WorkbuddyEdition {
  if (typeof value !== 'string') return 'cn';
  const trimmed = value.trim();
  if (trimmed === 'intl' || trimmed === 'external') return 'intl';
  if (trimmed === 'cloudhosted') return 'cloudhosted';
  if (trimmed === 'selfhosted') return 'selfhosted';
  if (trimmed === 'iOA' || trimmed.toLowerCase() === 'ioa') return 'iOA';
  return 'cn';
}

export interface WorkbuddyFreeQuota {
  remainingPercent: number | null;
  used?: number;
  limit?: number;
  source: WorkbuddyFreeQuotaSource;
}

/** WorkBuddy CLI model routing metadata (Contract UI v3.3 §1.1). */
export type WorkbuddyRoutingBadge = 'free_now' | 'pro_only' | 'beta' | 'new' | null;

export interface WorkbuddyRoutingModel {
  id: string;
  multiplier: number;
  badge?: WorkbuddyRoutingBadge;
  driftDetected?: boolean;
  enabled?: boolean;
  /** Contract UI v3.4 §1.2 — free-quota stoploss fields merged from the quota engine. */
  exhaustedToday?: boolean;
  resetAt?: string;
  nearLimitWarned?: boolean;
  freeQuotaMode?: 'server_exact' | 'learned_estimate' | 'uncalibrated';
}

/** Maximum WorkBuddy multiplier routed through the low-cost Workhorse tier. */
export const WORKBUDDY_LOW_COST_MAX_MULTIPLIER = 0.35;

/**
 * Canonical routing target used across persistence, planning, policy and HUD.
 * `auto`/null/empty explicitly unlock routing; legacy `workbuddy_cli` maps to the
 * `cheap_workhorse` tier. WorkBuddy aliases are canonicalized for matching while
 * the legacy wildcard `workbuddy` stays intact.
 */
export type RoutingTargetErrorCode = 'invalid_locked_target' | 'unknown_locked_target';

export interface RoutingTargetParseResult {
  ok: boolean;
  canonical: string;
  isUnlock: boolean;
  error?: RoutingTargetErrorCode;
  hint?: string;
}

export interface RoutingTargetConfigContext {
  providers?: ReadonlyArray<{ id: string }>;
  tiers?: Record<string, unknown>;
}

const INVALID_ROUTING_TARGET_HINT =
  'Use null, "auto", or an empty string to unlock routing; otherwise pick a tier (free_first | cheap_workhorse), a WorkBuddy selector (workbuddy | workbuddy-cn | workbuddy-intl), or a provider/provider:model target.';

export function normalizeRoutingTarget(target: string | null | undefined): string {
  if (target === null || target === undefined) return 'auto';
  if (typeof target !== 'string') return 'auto';
  const raw = target.trim();
  if (!raw) return 'auto';
  const lower = raw.toLowerCase();
  if (lower === 'auto' || lower === 'unlock' || lower === 'none') return 'auto';
  if (lower === 'workbuddy_cli') return 'cheap_workhorse';
  if (lower === 'tier:free_first') return 'free_first';
  if (lower === 'tier:cheap_workhorse') return 'cheap_workhorse';
  if (lower === 'tier:free_then_cheap') return 'free_then_cheap';
  if (lower === 'free_first' || lower === 'cheap_workhorse' || lower === 'free_then_cheap')
    return lower;
  if (lower === 'wb-cn' || lower === 'workbuddy_cn' || lower === 'workbuddy:cn') return 'workbuddy-cn';
  if (lower === 'wb-intl' || lower === 'workbuddy_intl' || lower === 'workbuddy:intl')
    return 'workbuddy-intl';
  if (lower === 'ds') return 'deepseek';
  if (lower.startsWith('ds:')) return `deepseek:${raw.slice(3)}`;
  return raw;
}

export function parseRoutingTargetInput(input: unknown): RoutingTargetParseResult {
  if (input === null || input === undefined) {
    return { ok: true, canonical: 'auto', isUnlock: true };
  }
  if (typeof input !== 'string') {
    return {
      ok: false,
      canonical: '',
      isUnlock: false,
      error: 'invalid_locked_target',
      hint: 'lockedTarget must be a string or null (null, "", and "auto" unlock routing).',
    };
  }
  const raw = input.trim();
  if (!raw) return { ok: true, canonical: 'auto', isUnlock: true };
  if (raw.length > 200 || /[\u0000-\u001f\u007f]/.test(raw)) {
    return {
      ok: false,
      canonical: '',
      isUnlock: false,
      error: 'invalid_locked_target',
      hint: INVALID_ROUTING_TARGET_HINT,
    };
  }
  const canonical = normalizeRoutingTarget(raw);
  if (canonical === 'auto') return { ok: true, canonical: 'auto', isUnlock: true };
  if (raw.startsWith(':') || raw.endsWith(':') || raw.includes('::')) {
    return {
      ok: false,
      canonical: '',
      isUnlock: false,
      error: 'invalid_locked_target',
      hint: INVALID_ROUTING_TARGET_HINT,
    };
  }
  return { ok: true, canonical, isUnlock: false };
}

/** Validate a routing target against the known provider/tier configs when available. */
export function validateRoutingTargetInput(
  input: unknown,
  ctx?: RoutingTargetConfigContext,
): RoutingTargetParseResult {
  const parsed = parseRoutingTargetInput(input);
  if (!parsed.ok || parsed.isUnlock || !ctx) return parsed;
  const canonical = parsed.canonical;
  const lower = canonical.toLowerCase();
  if (
    lower === 'free_first' ||
    lower === 'cheap_workhorse' ||
    lower === 'free_then_cheap' ||
    lower === 'workbuddy_or_workhorse'
  ) {
    return parsed;
  }
  const tierId = lower.startsWith('tier:') ? canonical.slice('tier:'.length).trim() : canonical;
  if (tierId && ctx.tiers && Object.prototype.hasOwnProperty.call(ctx.tiers, tierId)) {
    return parsed;
  }
  const colon = canonical.indexOf(':');
  const prefix = (colon > 0 ? canonical.slice(0, colon) : canonical).trim();
  const prefixLower = prefix.toLowerCase();
  const knownWorkbuddy =
    prefixLower === 'workbuddy' ||
    prefixLower === 'workbuddy-cn' ||
    prefixLower === 'workbuddy-intl' ||
    prefixLower === 'workbuddy_cn' ||
    prefixLower === 'workbuddy_intl' ||
    prefixLower === 'wb-cn' ||
    prefixLower === 'wb-intl' ||
    prefixLower === 'cn' ||
    prefixLower === 'intl' ||
    prefixLower === 'deepseek' ||
    prefixLower === 'ds';
  if (knownWorkbuddy) return parsed;
  if (canonical.startsWith('models/')) return parsed;
  if (ctx.providers && ctx.providers.length > 0) {
    if (ctx.providers.some((p) => p.id === prefix)) return parsed;
    return {
      ok: false,
      canonical: '',
      isUnlock: false,
      error: 'unknown_locked_target',
      hint: `Unknown routing target "${canonical}". ${INVALID_ROUTING_TARGET_HINT}`,
    };
  }
  return parsed;
}

/**
 * Backward compatibility (Contract UI v3.3 §1.1): the standalone WorkBuddy CLI
 * tier/lock was merged into `cheap_workhorse`.
 */
export function normalizeLockedTarget(target: string): string {
  if (typeof target !== 'string') return target;
  const parsed = parseRoutingTargetInput(target);
  return parsed.ok ? parsed.canonical : target.trim();
}

export interface ProviderQuotaSnapshot {
  providerId: string;
  driver: string;
  status: 'ok' | 'warn' | 'cooldown' | 'unconfigured' | 'cli_missing' | 'unavailable';
  source: string;
  balance?: number;
  currency?: string;
  remainingToday?: number;
  dailyLimit?: number;
  spentTodayUsd?: number;
  spentMonthUsd?: number;
  budgetWarnUsd?: number;
  cooldownUntil?: string;
  cooldownReason?: string;
  updatedAt?: string;
  expiringSoon?: Array<{ amount: number; daysLeft: number }>;
  freeQuota?: WorkbuddyFreeQuota;
  /** Contract UI v3.4 §2.2 — optional rolling 5h quota window telemetry. */
  window5hRemainingPct?: number;
  window5hRemainingPercent?: number;
  window5hRemainingFraction?: number;
  window5hRemaining?: number;
  window5hLimit?: number;
  remainingFraction?: number;
  fiveHourWindow?: {
    remainingPct?: number;
    remainingPercent?: number;
    remainingFraction?: number;
    remaining?: number;
    limit?: number;
  };
  rolling5hWindow?: {
    remainingPct?: number;
    remainingPercent?: number;
    remainingFraction?: number;
    remaining?: number;
    limit?: number;
  };
}

/** Per-subagent model override mode. */
export type SubagentOverrideMode = 'inherit' | 'lock' | 'fixed' | 'free_then_cheap';

/** Per-subagent model override policy. */
export interface SubagentOverridePolicy {
  mode: SubagentOverrideMode;
  target?: string;
  thinkingLevel?: ThinkingLevel;
}

/** Per-subagent default routing strategy. */
export type SubagentDefaultStrategy =
  | 'free_first'
  | 'free_then_cheap'
  | 'cheap_workhorse'
  | 'workbuddy_or_workhorse';

/** Per-subagent default routing policy. */
export interface SubagentDefaultPolicy {
  strategy: SubagentDefaultStrategy;
  thinkingLevel?: ThinkingLevel;
}

/** User-defined subagent provider priority order. */
export interface ProviderPriorityConfig {
  enabled: boolean;
  order: string[];
}

export type QuotaTier =
  | 'daily_allowance'
  | 'free_credits'
  | 'paid_rolling'
  | 'paid_payg'
  | 'unavailable';

export interface TemporaryPriorityBoost {
  providerId: string;
  /** Additive temporary priority boost (capped to [1, 80]). */
  boost: number;
  level?: 'high' | 'max';
  reason?: string;
  createdAt: number;
  expiresAt?: number;
  sessionId?: string;
}

export interface ProviderComputedPriorityBreakdown {
  baseQuotaTierScore: number;
  reliabilityScore: number;
  urgencyBonus: number;
  costScore: number;
  manualPriorityBonus: number;
  modePreferenceBonus: number;
  temporaryBoostBonus: number;
  penalties: number;
}

export interface ProviderComputedPriority {
  /** 1-based rank among visible providers (sorted by routable DESC, score DESC). */
  rank: number;
  /** Current computed routing score (rounded to 1 decimal place). */
  score: number;
  quotaTier: QuotaTier;
  quotaTierLabel: string;
  reliable: boolean;
  routable: boolean;
  /** Net manual boost from Subagents Priority + Free First / Workhorse preference. */
  manualBoost: number;
  temporaryBoost?: number;
  temporaryBoostReason?: string;
  bestModelId?: string;
  breakdown: ProviderComputedPriorityBreakdown;
}

export interface WorkbuddyCredentialManagerConflict {
  risk: boolean;
  targets: number;
}

export interface WorkbuddyCredentialHealth {
  status: 'healthy' | 'paused' | 'unknown' | 'cli_missing';
  cliInstalled: boolean;
  cliVersion?: string;
  lastVerifiedAt?: string;
  pausedReason?: string;
  lastErrorCode?: string | number;
  consecutiveFailures: number;
  /** Contract v1 §A — shared Windows Credential Manager conflict warning. */
  credentialManagerConflict?: WorkbuddyCredentialManagerConflict;
  warning?: string;
}

/** Contract P0 v1 §R3.1 — five-state WorkBuddy auth model. */
export type WorkbuddyAuthState =
  | 'disconnected'
  | 'unverified_local'
  | 'connected_verified'
  | 'auth_expired'
  | 'account_restricted';

export interface WorkbuddyAuthInfo {
  state: WorkbuddyAuthState;
  verifiedAt: string | null;
  lastAuthError?: string;
  lastErrorCode?: string | number;
  lastProbeError?: string;
  localAuthStamp?: string;
}

export interface WorkbuddySourceState {
  enabled: boolean;
  /** Contract UI v3.7 §2 — regional edition selector (default 'cn'). */
  edition?: WorkbuddyEdition;
  /** Persisted WorkBuddy login status (synced with local auth cache). */
  loggedIn?: boolean;
  /** Contract P0 v1 §R3.1 — five-state auth info. */
  auth?: WorkbuddyAuthInfo;
  selectedModel: string;
  allowAutoModelSwitch: boolean;
  autoSwitchScope: 'per_task' | 'overwrite_default';
  allowedAutoModels: string[];
  maxTurns: number;
  creditFuseLimit: number;
  officialCredits: number | null;
  activeTaskSpentCredits: number;
  expiringSoon: Array<{ amount: number; daysLeft: number }>;
  quotaSource: 'oauth' | 'cli_frame' | 'local_ledger' | 'unconfigured';
  lastSyncAt: string | null;
  freeQuota?: WorkbuddyFreeQuota;
  credentialHealth?: WorkbuddyCredentialHealth;
  /** Contract v1 §B — per-source free-quota reset timezone. */
  resetTimezone?: string;
  /** Optional WorkBuddy CLI permission mode override for this source. */
  permissionMode?: WorkbuddyPermissionMode;
}

export type CapsuleMetricId = 'auto' | 'rate' | 'quota' | 'today_tokens' | 'today_cost' | 'checkin';

/** REQ-022 — main-agent architecture control plane (Batch 1 skeleton). */
export type AgentArchitectureMode = 'solo' | 'auto' | 'demiurge' | 'orchestrator' | 'boss' | 'custom';
export type NonSoloArchitectureMode = Exclude<AgentArchitectureMode, 'solo'>;
export const AGENT_ARCHITECTURE_MODES: readonly AgentArchitectureMode[] = [
  'solo',
  'auto',
  'demiurge',
  'orchestrator',
  'boss',
  'custom',
];
/** Fallback for persisted state that has no usable mode. */
export const DEFAULT_ARCHITECTURE_MODE: AgentArchitectureMode = 'demiurge';
/** Mode written into a brand-new hub-state.json. */
export const FRESH_INSTALL_ARCHITECTURE_MODE: AgentArchitectureMode = 'demiurge';

/** Auto mode: `light` lets the main agent work directly, `project` applies the Demiurge gates. */
export type AutoArchitectureLevel = 'light' | 'project';
export type AutoLevelReason = 'files' | 'verify' | 'dag' | 'request' | 'panel';
export const AUTO_LEVEL_REASONS: readonly AutoLevelReason[] = ['files', 'verify', 'dag', 'request', 'panel'];
export const MAX_AUTO_LEVEL_FILES = 32;

/** Per-conversation Auto level. Absent means `light`, not pinned. */
export interface AutoLevelState {
  level: AutoArchitectureLevel;
  /** Chosen by the user, so automatic signals must not change it. */
  pinned: boolean;
  reason: AutoLevelReason;
  at: number;
  /** Files the main agent had already changed; they stay directly editable at project level. */
  files?: string[];
}

export interface CustomArchitectureRule {
  version: 1;
  allowSubagents: boolean;
  allowDagOrchestrator: boolean;
  blindMainAgent: boolean;
  maxSubagentTurns?: number;
  allowedTiers?: string[];
  customPromptSnippet?: string;
}

export interface ArchitectureState {
  mode: AgentArchitectureMode;
  previousNonSoloMode?: NonSoloArchitectureMode;
  customRule?: CustomArchitectureRule;
  /** Derived per conversation when `mode` is `auto`; never persisted here. */
  autoLevel?: AutoArchitectureLevel;
  strictRestrictions?: boolean;
}

export type PeerReviewerStrategy = 'different_provider' | 'higher_tier' | 'any_other_worker';
export type PeerReviewOnExhausted = 'escalate' | 'accept_with_warn' | 'fail';

export interface PeerReviewPolicy {
  enabled: boolean;
  maxRounds: 1 | 2;
  reviewerStrategy: PeerReviewerStrategy;
  maxReviewCostUsd: number;
  stopOnPassOrNoDiff: boolean;
  onExhausted: PeerReviewOnExhausted;
}

export const PEER_REVIEW_STRATEGIES: readonly PeerReviewerStrategy[] = [
  'different_provider',
  'higher_tier',
  'any_other_worker',
];
export const PEER_REVIEW_ON_EXHAUSTED: readonly PeerReviewOnExhausted[] = [
  'escalate',
  'accept_with_warn',
  'fail',
];
export const MAX_CUSTOM_PROMPT_SNIPPET_LENGTH = 2000;

export function normalizeAgentArchitectureMode(value: unknown): AgentArchitectureMode | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return (AGENT_ARCHITECTURE_MODES as readonly string[]).includes(normalized)
    ? (normalized as AgentArchitectureMode)
    : null;
}

export function normalizeNonSoloArchitectureMode(value: unknown): NonSoloArchitectureMode | null {
  const mode = normalizeAgentArchitectureMode(value);
  return mode && mode !== 'solo' ? mode : null;
}

export function isStrictRestrictionsAllowedMode(mode: AgentArchitectureMode): boolean {
  return mode !== 'solo' && mode !== 'custom';
}

export function createDefaultCustomArchitectureRule(): CustomArchitectureRule {
  return { version: 1, allowSubagents: true, allowDagOrchestrator: true, blindMainAgent: false };
}

export function normalizeCustomArchitectureRule(
  raw: unknown,
  base: CustomArchitectureRule = createDefaultCustomArchitectureRule(),
): CustomArchitectureRule {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: CustomArchitectureRule = {
    version: 1,
    allowSubagents: typeof obj.allowSubagents === 'boolean' ? obj.allowSubagents : base.allowSubagents,
    allowDagOrchestrator:
      typeof obj.allowDagOrchestrator === 'boolean' ? obj.allowDagOrchestrator : base.allowDagOrchestrator,
    blindMainAgent: typeof obj.blindMainAgent === 'boolean' ? obj.blindMainAgent : base.blindMainAgent,
  };
  if (obj.maxSubagentTurns === null) {
    /* explicit clear */
  } else if (obj.maxSubagentTurns !== undefined) {
    if (typeof obj.maxSubagentTurns === 'number' && Number.isFinite(obj.maxSubagentTurns)) {
      out.maxSubagentTurns = Math.min(100, Math.max(1, Math.round(obj.maxSubagentTurns)));
    } else if (base.maxSubagentTurns !== undefined) {
      out.maxSubagentTurns = base.maxSubagentTurns;
    }
  } else if (base.maxSubagentTurns !== undefined) {
    out.maxSubagentTurns = base.maxSubagentTurns;
  }
  if (Array.isArray(obj.allowedTiers)) {
    const tiers = Array.from(
      new Set(
        obj.allowedTiers
          .filter((entry): entry is string => typeof entry === 'string')
          .map((entry) => entry.trim().slice(0, 64))
          .filter(Boolean),
      ),
    ).slice(0, 16);
    if (tiers.length > 0) out.allowedTiers = tiers;
  } else if (obj.allowedTiers === null || obj.allowedTiers === '') {
    /* explicit clear */
  } else if (base.allowedTiers && base.allowedTiers.length > 0) {
    out.allowedTiers = [...base.allowedTiers];
  }
  if (typeof obj.customPromptSnippet === 'string') {
    const snippet = obj.customPromptSnippet.trim().slice(0, MAX_CUSTOM_PROMPT_SNIPPET_LENGTH);
    if (snippet) out.customPromptSnippet = snippet;
  } else if (obj.customPromptSnippet === null) {
    /* explicit clear */
  } else if (typeof base.customPromptSnippet === 'string' && base.customPromptSnippet) {
    out.customPromptSnippet = base.customPromptSnippet;
  }
  return out;
}

export function createDefaultArchitectureState(): ArchitectureState {
  return { mode: DEFAULT_ARCHITECTURE_MODE };
}

export function normalizeArchitectureState(raw: unknown, base?: ArchitectureState): ArchitectureState {
  const fallback = base ?? createDefaultArchitectureState();
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const mode = normalizeAgentArchitectureMode(obj.mode) ?? fallback.mode;
  const out: ArchitectureState = { mode };
  if (mode === 'solo') {
    out.previousNonSoloMode =
      normalizeNonSoloArchitectureMode(obj.previousNonSoloMode) ??
      (fallback.previousNonSoloMode
        ? (fallback.previousNonSoloMode as NonSoloArchitectureMode)
        : 'demiurge');
  }
  const baseRule = fallback.customRule ?? (mode === 'custom' ? createDefaultCustomArchitectureRule() : undefined);
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && Object.prototype.hasOwnProperty.call(obj, 'customRule')) {
    if (obj.customRule !== undefined && obj.customRule !== null) {
      out.customRule = normalizeCustomArchitectureRule(obj.customRule, baseRule);
    }
  } else if (baseRule) {
    out.customRule = normalizeCustomArchitectureRule(baseRule, baseRule);
  }
  if (mode === 'custom' && !out.customRule) out.customRule = createDefaultCustomArchitectureRule();
  const strictValue =
    typeof obj.strictRestrictions === 'boolean' ? obj.strictRestrictions : fallback.strictRestrictions;
  if (isStrictRestrictionsAllowedMode(mode) && strictValue === true) {
    out.strictRestrictions = true;
  }
  return out;
}

export const MAX_SESSION_ID_LENGTH = 128;
export const SESSION_SETTINGS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_SESSION_SETTINGS_ENTRIES = 64;
const RESERVED_SESSION_IDS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** REQ-029 — normalize a conversation/session identifier; null when invalid. */
export function normalizeSessionId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_SESSION_ID_LENGTH) return null;
  if (RESERVED_SESSION_IDS.has(trimmed)) return null;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  return trimmed;
}

export interface SessionOverrideSettings {
  architecture?: ArchitectureState;
  /** Auto mode level for this conversation; ignored in every other mode. */
  auto?: AutoLevelState;
  routing?: HubState['routing'];
  /** REQ-039 — per-session disabled providers override (replaces global list when present). */
  disabledProviders?: string[];
  /** REQ-039 — per-session provider selection priority override. */
  providerPriority?: ProviderPriorityConfig;
  /** REQ-055 — per-session one-click disable of all low-privacy providers. */
  lowPrivacyDisabled?: boolean;
  /** REQ-059 — per-session Swarm mode toggle (default false; user-controlled via HUD only). */
  swarmEnabled?: boolean;
  /** REQ-059 — per-session Swarm exclusive write-domain guard (default true). */
  swarmExclusiveWrite?: boolean;
  /** REQ-059 — per-session Swarm allow subagent helper spawning (default false). */
  swarmAllowWorkerSpawn?: boolean;
  updatedAt: number;
}

export interface SessionArchitecturePatch {
  mode?: AgentArchitectureMode | string | null;
  restorePrevious?: boolean;
  customRule?: Record<string, unknown>;
  /** User-chosen Auto level; only valid while the conversation is in Auto mode. */
  autoLevel?: AutoArchitectureLevel | string;
  strictRestrictions?: boolean;
}

export interface SessionRoutingPatch {
  allowAgentPickEngine?: boolean;
  lockedTarget?: string | null;
  paidFamilyOrder?: 'workbuddy_first' | 'api_first';
  nativeTierFallbackMode?: 'passthrough_with_warning' | 'block';
  temporaryBoosts?: TemporaryPriorityBoost[];
}

export interface SessionSettingsPatch {
  architecture?: SessionArchitecturePatch;
  routing?: SessionRoutingPatch;
  disabledProviders?: string[];
  providerPriority?: Partial<ProviderPriorityConfig>;
}

export function normalizeAutoLevelState(raw: unknown): AutoLevelState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.level !== 'light' && obj.level !== 'project') return null;
  const reason = AUTO_LEVEL_REASONS.find((value) => value === obj.reason);
  if (!reason) return null;
  const files = Array.isArray(obj.files)
    ? obj.files
        .filter((value): value is string => typeof value === 'string' && value.length > 0 && value.length <= 4096)
        .slice(0, MAX_AUTO_LEVEL_FILES)
    : [];
  return {
    level: obj.level,
    pinned: obj.pinned === true,
    reason,
    at: typeof obj.at === 'number' && Number.isFinite(obj.at) ? obj.at : 0,
    ...(files.length > 0 ? { files } : {}),
  };
}

/** REQ-029 — pure session overlay resolver: missing/invalid session returns global state unchanged. */
export function resolveEffectiveStateForSession(
  state: HubState,
  sessionId?: string | null,
  now?: number,
): HubState {
  const sessionKey = normalizeSessionId(sessionId);
  if (!sessionKey) return state;
  const entries = state.sessionSettings;
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) return state;
  if (!Object.prototype.hasOwnProperty.call(entries, sessionKey)) return state;
  const entry = entries[sessionKey];
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return state;
  const updatedAt =
    typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0;
  if (updatedAt <= 0) return state;
  if (now !== undefined && now - updatedAt > SESSION_SETTINGS_TTL_MS) return state;
  const hasArch =
    entry.architecture !== undefined &&
    entry.architecture !== null &&
    typeof entry.architecture === 'object' &&
    !Array.isArray(entry.architecture);
  const hasRouting =
    entry.routing !== undefined &&
    entry.routing !== null &&
    typeof entry.routing === 'object' &&
    !Array.isArray(entry.routing);
  const hasDisabled = Array.isArray(entry.disabledProviders);
  const hasPriority =
    entry.providerPriority !== undefined &&
    entry.providerPriority !== null &&
    typeof entry.providerPriority === 'object' &&
    !Array.isArray(entry.providerPriority);
  const hasLowPrivacy = entry.lowPrivacyDisabled === true;
  const auto = normalizeAutoLevelState(entry.auto);
  if (!hasArch && !hasRouting && !hasDisabled && !hasPriority && !hasLowPrivacy && !auto) return state;
  const out: HubState = { ...state };
  if (hasArch) {
    out.architecture = normalizeArchitectureState(
      entry.architecture,
      normalizeArchitectureState(state.architecture),
    );
  }
  if (auto && out.architecture?.mode === 'auto') {
    out.architecture = { ...out.architecture, autoLevel: auto.level };
  }
  if (hasRouting) {
    const routing = entry.routing as HubState['routing'];
    const merged: HubState['routing'] = { ...state.routing };
    if (typeof routing.allowAgentPickEngine === 'boolean') {
      merged.allowAgentPickEngine = routing.allowAgentPickEngine;
    }
    if (typeof routing.lockedTarget === 'string') {
      merged.lockedTarget = routing.lockedTarget;
    }
    if (routing.paidFamilyOrder === 'workbuddy_first' || routing.paidFamilyOrder === 'api_first') {
      merged.paidFamilyOrder = routing.paidFamilyOrder;
    }
    if (
      routing.nativeTierFallbackMode === 'passthrough_with_warning' ||
      routing.nativeTierFallbackMode === 'block'
    ) {
      merged.nativeTierFallbackMode = routing.nativeTierFallbackMode;
    }
    const globalBoosts = Array.isArray(state.routing.temporaryBoosts)
      ? state.routing.temporaryBoosts
      : [];
    const sessionBoosts = Array.isArray(routing.temporaryBoosts) ? routing.temporaryBoosts : [];
    if (globalBoosts.length > 0 || sessionBoosts.length > 0) {
      merged.temporaryBoosts = [...globalBoosts, ...sessionBoosts];
    } else {
      delete merged.temporaryBoosts;
    }
    out.routing = merged;
  }
  if (hasLowPrivacy) out.lowPrivacyDisabledForSession = true;
  if (hasDisabled || hasLowPrivacy) {
    const baseDisabled: string[] = hasDisabled
      ? (entry.disabledProviders as unknown[])
          .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
          .map((v) => v.trim())
      : Array.isArray(state.disabledProviders)
        ? state.disabledProviders
            .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
            .map((v) => v.trim())
        : [];
    const lowPrivacy =
      hasLowPrivacy && Array.isArray(state.lowPrivacyProviders)
        ? state.lowPrivacyProviders
            .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
            .map((v) => v.trim())
        : [];
    const mergedDisabled = Array.from(new Set([...baseDisabled, ...lowPrivacy])).sort();
    if (mergedDisabled.length > 0 || hasDisabled) out.disabledProviders = mergedDisabled;
  }
  if (hasPriority) {
    const p = entry.providerPriority as ProviderPriorityConfig;
    out.providerPriority = {
      enabled: p.enabled === true,
      order: Array.isArray(p.order)
        ? Array.from(new Set(p.order.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)))
        : [],
    };
  }
  return out;
}

export function createDefaultPeerReviewPolicy(): PeerReviewPolicy {
  return {
    enabled: false,
    maxRounds: 1,
    reviewerStrategy: 'different_provider',
    maxReviewCostUsd: 0.1,
    stopOnPassOrNoDiff: true,
    onExhausted: 'escalate',
  };
}

export function normalizePeerReviewPolicy(
  raw: unknown,
  base: PeerReviewPolicy = createDefaultPeerReviewPolicy(),
): PeerReviewPolicy {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const rawRounds = typeof obj.maxRounds === 'number' && Number.isFinite(obj.maxRounds) ? obj.maxRounds : base.maxRounds;
  const maxRounds: 1 | 2 = Math.min(2, Math.max(1, Math.round(rawRounds))) === 2 ? 2 : 1;
  const rawCost =
    typeof obj.maxReviewCostUsd === 'number' && Number.isFinite(obj.maxReviewCostUsd)
      ? obj.maxReviewCostUsd
      : base.maxReviewCostUsd;
  const maxReviewCostUsd = Math.max(0, Math.min(1000, rawCost));
  const strategy =
    typeof obj.reviewerStrategy === 'string' &&
    (PEER_REVIEW_STRATEGIES as readonly string[]).includes(obj.reviewerStrategy)
      ? (obj.reviewerStrategy as PeerReviewerStrategy)
      : base.reviewerStrategy;
  const onExhausted =
    typeof obj.onExhausted === 'string' &&
    (PEER_REVIEW_ON_EXHAUSTED as readonly string[]).includes(obj.onExhausted)
      ? (obj.onExhausted as PeerReviewOnExhausted)
      : base.onExhausted;
  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : base.enabled,
    maxRounds,
    reviewerStrategy: strategy,
    maxReviewCostUsd,
    stopOnPassOrNoDiff:
      typeof obj.stopOnPassOrNoDiff === 'boolean' ? obj.stopOnPassOrNoDiff : base.stopOnPassOrNoDiff,
    onExhausted,
  };
}

export type MainAgentOperatingMode = 'direct' | 'packet_only';
export type MainAgentIdentityRole = 'main' | 'subagent' | 'standby';
/** Unified MainAgent identity (any configured non-DeepSeek subagent may take this role). */
export interface MainAgentIdentity {
  role: MainAgentIdentityRole; providerId: string; modelId: string; label?: string;
  driver?: ProviderDriver | 'native' | 'orchestrator'; thinkingLevel?: ThinkingLevel;
  sessionId?: string; cwd?: string; updatedAt?: number;
}
export interface MainAgentTaskBinding {
  taskId: string; packetId?: string; title?: string; status?: string; providerId?: string; modelId?: string;
  sessionId?: string; writeDomain?: string; tool?: HubToolName; tier?: string; updatedAt?: number;
}
export interface MainAgentWriteDomainLease {
  cwd: string; lockOwner: string; state: 'held' | 'frozen' | 'released'; previousOwner?: string; transferredAt?: number;
}
export interface MainAgentPermissions { mode: WorkbuddyPermissionMode; grantedPaths: string[]; bypassReauthorized: boolean }
export interface MainAgentStandby { identity: MainAgentIdentity; dispatchableAsSubagent: boolean; parkedAt: number }
export interface MainAgentHandoffSummary {
  handoffId: string; action: 'promote' | 'switch'; fromProviderId: string; fromModelId: string;
  toProviderId: string; toModelId: string; sessionId?: string; openTaskIds: string[]; writeDomains: string[];
  permissionMode: WorkbuddyPermissionMode; soloGuardActive: boolean; deepseekGuardPassed: boolean;
  compactedTokens: number; createdAt: number;
}
export interface MainAgentState {
  version: 1; operatingMode: MainAgentOperatingMode; active: MainAgentIdentity; standby?: MainAgentStandby;
  sessionSnapshot?: SubagentCheckpoint; openTasks: MainAgentTaskBinding[]; decisions: string[];
  writeDomains: MainAgentWriteDomainLease[]; permissions: MainAgentPermissions;
  compactedSummary: string; compactedTokens: number; maxReturnTokens: number; handoffCount: number;
  lastHandoffAt?: number; lastHandoff?: MainAgentHandoffSummary;
}
export interface MainAgentCandidateView {
  providerId: string; modelId: string; providerLabel: string; driver: ProviderDriver;
  available: boolean; reason?: string; isCurrentMain: boolean;
}
export interface MainAgentPublicSnapshot {
  state: MainAgentState; activeOwner: string; candidates: MainAgentCandidateView[];
  soloGuard: { active: boolean; architectureMode: AgentArchitectureMode };
  contractVersion: string; updatedAt: string;
}

export type AgentAutoTuneMode = 'off' | 'approve' | 'auto_safe';

export interface AutoTuneChanges {
  providerPriorityOrder?: string[];
  clearStaleCooldowns?: boolean;
  quarantineModels?: Array<{ nodeKey: string; reason?: string; durationSec?: number }>;
  enableProviders?: string[];
  disableProviders?: string[];
  idleShutdownMinutes?: { local?: number; cli?: number; ide?: number };
}

export interface AutoTuneProposal {
  proposalId: string;
  createdAt: string;
  reason: string;
  changes: AutoTuneChanges;
  status: 'pending' | 'applied' | 'rejected' | 'rolled_back';
  appliedAt?: string;
  snapshotId?: string;
}

export interface AutoTuneSnapshot {
  snapshotId: string;
  createdAt: string;
  reason: string;
  providerPriority?: ProviderPriorityConfig;
  disabledProviders?: string[];
  cooldowns?: Record<string, CooldownEntry>;
  localModelLifecycle?: LocalModelIdleConfig;
}

export interface AgentAutoTuneState {
  mode: AgentAutoTuneMode;
  proposals: AutoTuneProposal[];
  snapshots: AutoTuneSnapshot[];
  auditLog: Array<{ at: string; action: string; summary: string; actor: 'user' | 'agent' }>;
}

export type ProviderUnavailableReason =
  | 'not_logged_in'
  | 'membership_required'
  | 'no_credits'
  | 'quota_exhausted'
  | 'rate_limited'
  | 'model_unavailable'
  | 'transient_failure';

export interface ProviderAvailabilityRecord {
  providerId: string;
  status: 'available' | 'unavailable' | 'probing';
  reason: ProviderUnavailableReason;
  detail: string;
  actionHint: string;
  since: string;
  recoverAt: string | null;
  nextProbeAt: string;
  failureCount: number;
  lastErrorCode?: string;
  lastTaskId?: string;
  acknowledgedByUserAt?: string | null;
}

export interface ProviderConcurrencyMemoryRecord {
  maxConcurrency: number;
  lastReducedAt: number;
  reason?: string;
  consecutiveSuccesses?: number;
  state?: 'steady' | 'backed_off' | 'probing';
  preProbeCap?: number;
  nextProbeAt?: number;
  probeIntervalMs?: number;
  saturatedSuccesses?: number;
  lastDebounceAt?: number;
}

export interface HubState {
  version: 1;
  /** Policy epoch for providerAvailability / cooldown self-healing on startup. */
  availabilityPolicyVersion?: number;
  updatedAt: string;
  routing: {
    allowAgentPickEngine: boolean;
    lockedTarget: string;
    paidFamilyOrder?: 'workbuddy_first' | 'api_first';
    nativeTierFallbackMode?: 'passthrough_with_warning' | 'block';
    /** Temporary additive priority boosts (auto-expire via `expiresAt`). */
    temporaryBoosts?: TemporaryPriorityBoost[];
  };
  deepseek: { selectedModel: string; thinkingLevel: ThinkingLevel; balanceCny: number | null };
  /** Legacy CN mirror kept in sync with `workbuddySources['workbuddy-cn']`. */
  workbuddy: WorkbuddySourceState;
  /** Contract v1 §B — per-source WorkBuddy state (optional until integrated). */
  workbuddySources?: Record<WorkbuddySourceId, WorkbuddySourceState>;
  workbuddyActiveSource?: WorkbuddySourceId;
  providerSettings: Record<
    string,
    {
      selectedModel?: string;
      thinkingLevel?: ThinkingLevel;
      enabledFreeModels?: string[];
      /** Explicit per-provider model whitelist; when non-empty, only listed models may be routed. */
      modelWhitelist?: string[];
    }
  >;
  cooldowns: Record<string, CooldownEntry>;
  quotas: Record<string, ProviderQuotaSnapshot>;
  tasks: TaskSnapshot[];
  ui: { pinnedSlots: string[]; capsuleMetric?: CapsuleMetricId };
  subagentOverrides?: Record<string, SubagentOverridePolicy>;
  subagentDefaults?: Record<string, SubagentDefaultPolicy>;
  disabledProviders?: string[];
  /** REQ-055 — user-configured low-privacy provider IDs (one-click disable group). */
  lowPrivacyProviders?: string[];
  /** REQ-055 — effective-state marker: true when low-privacy providers are auto-disabled for this session. */
  lowPrivacyDisabledForSession?: boolean;
  providerPriority?: ProviderPriorityConfig;
  /** REQ-022 — main-agent architecture (optional for legacy persisted state). */
  architecture?: ArchitectureState;
  /** REQ-023 — bounded peer-review policy (optional for legacy persisted state). */
  peerReview?: PeerReviewPolicy;
  /** REQ-015 MVP2+ — unified MainAgent identity, takeover and packet-only state (optional). */
  mainAgent?: MainAgentState;
  /** REQ-011 — local model idle auto-unload config (optional for legacy persisted state). */
  localModelLifecycle?: LocalModelIdleConfig;
  /** Persisted web access configuration (optional for legacy persisted state). */
  webAccess?: WebAccessConfig;
  /** Authorized Agent Self-Tuning state (mode defaults to 'off'; HUD-only mode control). */
  agentAutoTune?: AgentAutoTuneState;
  /** Temporary provider unavailability ledger (auto-recovers on expiry, events, or passive probe). */
  providerAvailability?: Record<string, ProviderAvailabilityRecord>;
  /** Learned per-provider concurrency caps persisted after concurrent errors. */
  providerConcurrencyCaps?: Record<string, ProviderConcurrencyMemoryRecord>;
  /** REQ-029 — per-session architecture/routing overrides; global values remain fallback. */
  sessionSettings?: Record<string, SessionOverrideSettings>;
  /** REQ-036 — AI-managed provider groups for free-quota concurrent dispatch (no raw keys). */
  providerGroups?: Record<string, {
    id: string;
    name: string;
    providerIds: string[];
    enabled: boolean;
    taskScope: 'simple_only' | 'readonly_and_simple' | 'all_non_critical';
    maxConcurrencyPerProvider: number;
    maxGroupConcurrency: number;
    autoBalance: boolean;
    reconnectBackoffSec: number[];
    updatedAt: number;
  }>;
}

export interface VisibleProviderSummary {
  id: string;
  label: string;
  driver: ProviderDriver;
  quota_driver: string;
  configured: boolean;
  models: ProviderModelSpec[];
  thinkingKinds: 'none' | 'model_switch' | 'field';
  /** Default thinking level configured in providers.json (if set). */
  defaultThinkingLevel?: ThinkingLevel;
  category?: ProviderCategory;
  /** REQ-056 — IDE worker adapter type (`trae` for CDP + MCP callback worker). */
  ideType?: string;
  endpoint?: string;
  hasApiKey: boolean;
  /** Sanitized multi-API key slot metadata (never contains raw keys). */
  apiKeySlots?: ProviderApiKeySlotPublic[];
  baseUrl?: string;
  workbuddySource?: 'cn' | 'intl';
  resetTimezone?: string;
  profileDirName?: string;
  /** REQ-017 §1.1 — dual-source projection; optional for config back-compat. */
  source?: ProviderSource;
  /** Only `custom_config` providers may be hard-deleted. */
  deletable?: boolean;
  /** True for user-added (or promoted) providers in `providers.json`. */
  userAdded?: boolean;
  /** User-declared real billing profile for cost-aware routing. */
  billing?: ProviderBillingProfile;
  /** Live computed routing priority (rank/score/quota tier + breakdown). */
  computedPriority?: ProviderComputedPriority;
}

export interface ProviderStats {
  runTokens: number;
  todayTokens: number;
  tokensPerSec: number;
  cacheHitRate?: number;
  activeCount: number;
}

/** Contract UI v3.4 §2.1 — HUD cumulative metric ranges (Asia/Shanghai dates). */
export type HudMetricRange = 'today' | 'yesterday' | '7d' | '30d';

export interface RangeMetricSummary {
  tokens: number;
  spendLabel: string;
  costUsd?: number;
  costCny?: number;
  creditsSpent?: number;
  window5hUnits?: number;
}

export interface HubWindowStats {
  overall: Record<HudMetricRange, RangeMetricSummary>;
  byProvider: Record<string, Record<HudMetricRange, RangeMetricSummary>>;
}

export type WindowStats = HubWindowStats;

export interface WorkbuddySourcePublicSnapshot {
  providerId: WorkbuddySourceId;
  label: string;
  edition: 'cn' | 'intl';
  loggedIn: boolean;
  profileDir: string;
  profileIsolated: boolean;
  resetTimezone: string;
  selectedModel: string;
  config?: unknown;
  quad?: unknown;
  models?: unknown;
  freeQuota?: WorkbuddyFreeQuota;
  credentialHealth?: WorkbuddyCredentialHealth;
  /** Contract P0 v1 §R3.1 — five-state auth info. */
  auth?: WorkbuddyAuthInfo;
}

export interface WorkbuddyCheckinStatePublic {
  sourceId: string;
  lastBizDate: string | null;
  status: string;
  lastAttemptAt: number | null;
  nextRetryAt: number | null;
  retryCountToday: number;
  lastErrorCode: string | null;
  running?: boolean;
}

/** Sanitized provider account slot exposed on the snapshot (no credentials/paths). */
export interface ProviderAccountPublic {
  accountKey: string;
  providerId: string;
  accountId: string;
  label: string;
  active: boolean;
}

/** REQ-010 — sanitized public projection for Gemini-Advisor bridge / Gemini-lead state. */
export interface AdvisorPublicLeadScope {
  primarySessionId: string;
  allowedSessionIds: string[];
  enteredAt: string;
  workspaceId: string;
}

export interface AdvisorPublicManagerCounts {
  pending: number;
  claimed: number;
  terminal: number;
}

export interface AdvisorPublicManagerItem {
  itemId: string;
  directiveId: string;
  chainId: string;
  sessionId?: string;
  workspaceId: string;
  kind: 'task_packet';
  objective: string;
  acceptanceCriteria: string[];
  writeDomain: string;
  allowedPaths: string[];
  permissionMode: 'plan' | 'acceptEdits';
  snapshotHash: string;
  hopCount: number;
  maxHops: number;
  budget?: { maxCostUsd?: number; maxWallTimeMs?: number };
  targetDriver?: 'api_agent' | 'cli_subagent';
  status: 'pending' | 'claimed' | 'completed' | 'failed' | 'aborted';
  createdAt: string;
  updatedAt: string;
  claimedBy: string | null;
  claimedAt: string | null;
  factsSha256?: string | null;
  report?: {
    status: 'COMPLETED' | 'FAILED' | 'ABORTED';
    code?: string;
    summary: string;
    modifiedPaths?: string[];
    reportedAt: string;
  } | null;
  instructions: string[];
}

export interface AdvisorPendingConfirmationItem {
  directiveId: string;
  status: string;
  objective: string;
  writeDomain?: string;
  expiresAt?: string;
}

export interface AdvisorPublicSnapshot {
  initialized: boolean;
  enabled: boolean;
  connected: boolean;
  state: 'off' | 'idle' | 'running' | 'paused_kill_switch' | 'paused_circuit_breaker';
  workspaceId: string | null;
  allowWriteEdits: boolean;
  maxHops: number;
  allowUnattendedExecutor: boolean;
  managerMode: 'main_agent_required' | 'unattended_executor';
  consecutiveFailures: number;
  processedCount: number;
  activeDirectiveId: string | null;
  lastError: string | null;
  lastSnapshotDriftWarning: string | null;
  lastReport: { directiveId: string; status: string; at: string } | null;
  lastFactsPushAt: string | null;
  lastFactsPushError: string | null;
  facts: { factsId: string; factsSha256: string; generatedAt: string; ttlSec: number } | null;
  leadActive: boolean;
  leadScopes: AdvisorPublicLeadScope[];
  manager: AdvisorPublicManagerCounts;
  pendingManagerItems: AdvisorPublicManagerItem[];
  pendingManagerCount: number;
  /** REQ-047 — local proposals awaiting one-click user confirmation in HUD. */
  pendingConfirmationItems?: AdvisorPendingConfirmationItem[];
}

/* REQ-054 — provider group eligibility & runtime snapshot (sanitized; no keys, tokens, or prompt text). */
export type ProviderEligibilityReason =
  | 'READY'
  | 'DISABLED'
  | 'DEEPSEEK_FORBIDDEN'
  | 'AUTH_REQUIRED'
  | 'UNCONFIGURED'
  | 'QUOTA_EXHAUSTED'
  | 'COOLDOWN_ACTIVE'
  | 'PAUSED';

export interface ProviderEligibility {
  providerId: string;
  eligible: boolean;
  reason: ProviderEligibilityReason;
  tierTag?: 'free_api' | 'free_cli_credits' | 'local';
  remainingRatio?: number;
  expiringCredit?: boolean;
  effectiveMaxConcurrency: number;
}

export type GroupJobStatus = 'queued' | 'running' | 'completed' | 'partial' | 'exhausted' | 'cancelled' | 'failed';

export interface GroupJobSnapshot {
  jobId: string;
  groupId: string;
  sessionId?: string;
  status: GroupJobStatus;
  total: number;
  done: number;
  failed: number;
  /** Successful task count per provider id. */
  byProvider: Record<string, number>;
  /** In-flight task count per provider id at snapshot time. */
  inFlightByProvider?: Record<string, number>;
  createdAt: number;
  updatedAt: number;
}

export interface ProviderGroupRuntimeSnapshot {
  groupsHealth: Record<string, Record<string, { state: string; inFlight: number; cooldownUntil?: number }>>;
  eligibility: Record<string, ProviderEligibility>;
  activeJobs: GroupJobSnapshot[];
  recentJobs: GroupJobSnapshot[];
}

export interface HubPublicSnapshot {
  version: 1;
  /** Monotonic snapshot revision for push-driven HUD render deduplication (v28). */
  revision?: number;
  state: HubState;
  providers: VisibleProviderSummary[];
  tiers: Record<string, TierConfig>;
  cliReady: boolean;
  deepseekStats?: unknown;
  providerStats?: Record<string, ProviderStats>;
  /** Contract UI v3.4 §2.1 — multi-range cumulative tokens + spend summary. */
  windowStats?: HubWindowStats;
  activeSubagents?: SubagentActivity[];
  errorAgentCount?: number;
  tokensPerSec?: number;
  lastSessionTopBurn?: { providerId: string; modelId: string; totalTokens: number; endedAt: number };
  /** Demiurge admission/path-lock/stall/circuit counters (monotonic, sanitized). */
  demiurgeMetrics?: {
    rejectedTooBroad: number;
    rejectedPathLocked: number;
    rejectedSaturated: number;
    stallAborts: number;
    circuitOpens: number;
    soloFallbacks: number;
  };
  /** Contract UI v3.2 — HUD visual state arbitration telemetry. */
  visualState?: HudVisualTelemetry;
  /** Contract UI v3.6 §1 — 4-layer context compactor configuration. */
  compaction?: ContextCompactionConfig;
  /** Contract v1 §E — per-source WorkBuddy snapshot (optional until integrated). */
  workbuddySources?: Record<WorkbuddySourceId, WorkbuddySourcePublicSnapshot>;
  workbuddyActiveSource?: WorkbuddySourceId;
  /** Legacy active-source mirrors for back-compat. */
  workbuddyQuad?: unknown;
  workbuddyModels?: unknown;
  /** Check-in scheduler status (sanitized metadata only, never tokens). */
  workbuddyCheckinStates?: Record<string, WorkbuddyCheckinStatePublic>;
  /** Trae/Qoder provider quota + check-in status (sanitized metadata only, never tokens). */
  providerCheckins?: Record<string, ProviderCheckinStatePublic>;
  /** Provider account slots grouped by providerId (sanitized metadata only). */
  providerAccounts?: Record<string, ProviderAccountPublic[]>;
  /** REQ-015 MVP2+ — read-only MainAgent state/candidates/guards projection. */
  mainAgent?: MainAgentPublicSnapshot;
  /** REQ-028 — cross-session busy non-concurrent CLI channels (zero secrets). */
  busyChannels?: Array<{
    key: string;
    holderTaskId: string;
    acquiredAtMs: number;
    elapsedMs: number;
    providerId?: string;
    accountKey?: string;
    retryAfterMs?: number;
  }>;
  /** REQ-011 — read-only local model idle lifecycle status (config, activity, unload countdown). */
  localModelsStatus?: LocalModelLifecyclePublicSnapshot;
  /** REQ-010 — Gemini-Advisor bridge / Gemini-lead sanitized status (nil until wired). */
  advisor?: AdvisorPublicSnapshot;
  /** REQ-052 — active free-provider auth session (sanitized metadata only, never secrets). */
  freeAuthSession?: FreeAuthPublicSession | null;
  /** REQ-054 — sanitized provider group runtime projection (eligibility + jobs). */
  providerGroupRuntime?: ProviderGroupRuntimeSnapshot;
  /** REQ-056 — TRAE IDE worker status (sanitized, never the local token). */
  traeWorker?: TraeWorkerPublicStatus;
  /** REQ-059 — Subject Harness Swarm active/recent runs snapshot. */
  swarm?: import('./swarm/types').SwarmPublicSnapshot;
}

/** IPC channel for the lightweight live-delta channel (additive; `hub:state` stays authoritative). */
export const HUB_LIVE_DELTA_CHANNEL = 'hub:live-delta';

/** Lightweight changed-only task summary for delta IPC (HUD leaf updates). */
export interface HubLiveTaskSummary {
  taskId: string;
  status: string;
  title?: string;
  tool?: string;
  provider?: string;
  model?: string;
  startedAt?: string;
  updatedAt?: string;
  endedAt?: string;
  totalTokens?: number;
  spent?: string;
  spentCredits?: number;
  error?: string;
}

export interface TaskDetailView {
  task: TaskSnapshot;
  /** Bounded per-file change summary, mirrored for detail-view consumers. */
  changedFiles?: TaskChangedFileView[];
  canMessage: boolean;
  messageUnsupportedReason?: string;
  thinkingUnavailableReason: string;
}

/** Live token/cost/balance/cooldown counters projected for the HUD leaves. */
export interface HubLiveTokenCounters {
  runTokens?: number;
  todayTokens?: number;
  sessionTokens?: number;
  deepseekTodayTokens?: number;
  costCnyToday?: number;
  costUsdToday?: number;
  creditsSpentToday?: number;
  window5hUnitsToday?: number;
  balanceCny?: number | null;
  workbuddyCredits?: number | null;
  cooldownCount?: number;
  cooldownUntilMs?: number;
}

/**
 * Additive live-delta payload (Contract v1 §A.3). Only fields whose values
 * changed since the previously emitted delta are present; unchanged nested
 * objects/arrays are omitted. `revision` is monotonic per emitted delta and
 * `snapshotRevision` identifies the full `hub:state` snapshot it is based on
 * (full snapshot/pull is the fallback when a delta cannot be applied).
 */
export interface HubLiveDelta {
  version: 1;
  /** Monotonic live-delta revision. */
  revision: number;
  /** Full-snapshot revision at emit time (full fallback / stale detection). */
  snapshotRevision?: number;
  phase?: HudVisualTelemetry['phase'];
  activeCount?: number;
  anomalyLevel?: HudVisualTelemetry['anomalyLevel'];
  anomalyCount?: number;
  routingLocked?: boolean;
  hasPendingTodo?: boolean;
  degradedReason?: HudDegradedReason | null;
  waitingSinceMs?: number | null;
  settledSeq?: number;
  tokensPerSec?: number;
  errorAgentCount?: number;
  lastSessionTopBurn?: {
    providerId: string;
    modelId: string;
    totalTokens: number;
    endedAt: number;
  } | null;
  visualState?: HudVisualTelemetry;
  hudSignals?: HudVisualSignals;
  /** Only providers whose stats changed since the last emitted delta. */
  providerStats?: Record<string, ProviderStats>;
  /** Providers removed since the last emitted delta. */
  removedProviders?: string[];
  /** Full fresh activity array, only when any activity changed. */
  activeSubagents?: SubagentActivity[];
  /** Changed task status/id summaries (full list whenever anything changed). */
  tasks?: HubLiveTaskSummary[];
  tokenCounters?: HubLiveTokenCounters;
  /** Live cooldown map, only when changed. */
  cooldowns?: Record<string, CooldownEntry>;
}

export type HubLiveDeltaListener = (delta: HubLiveDelta) => void;

/** Additive preload-world subscription API exposed as `window.__agyHubPreload`. */
export interface AgyHubPreloadApi {
  onHubLiveDelta(listener: HubLiveDeltaListener): () => void;
}

export interface HubFlashEvent {
  kind: 'fallback' | 'auto_model' | 'fuse' | 'warning' | 'login_success' | 'login_status';
  text: string;
  provider?: string;
  providerId?: string;
  sourceId?: WorkbuddySourceId;
  edition?: WorkbuddyEdition;
  status?: 'pending' | 'success' | 'error';
  message?: string;
  model?: string;
  timestamp: number;
}

export interface PolicyDecision {
  allowed: boolean;
  target: string;
  providerId: string;
  modelId: string;
  tier?: string;
  reason: string;
  displayBadge: string;
  autoSwitched?: boolean;
  overwriteDefault?: boolean;
  rejectedReason?: string;
  /** Set when an explicit HUD lock overrides an exhausted free-quota stoploss. */
  warning?: string;
  rejectedCode?: string;
  hint?: string;
  suggestedAction?: 'unlock_auto';
}

export interface HubRuntimeInfo {
  version: 1;
  port: number;
  pid: number;
  instance: string;
  token: string;
  /** Single-authority owner: Antigravity desktop built-in Hub always takes precedence over standalone daemon. */
  owner?: 'desktop' | 'daemon';
}

/* ------------------------------------------------------------------ *
 * Contract v2 §1 — Telemetry, anomalies, analytics
 * ------------------------------------------------------------------ */

export type ProviderCategory = 'native' | 'official' | 'cli' | 'relay' | 'local' | 'ide';

export type AnomalyKind =
  | 'tool_loop'
  | 'retry_storm'
  | 'hanging'
  | 'awaiting_approval'
  | 'provider_auth_401'
  | 'provider_billing_402'
  | 'provider_rate_limit_429'
  | 'context_high'
  | 'fatal'
  | 'circuit_broken';

export type AnomalySeverity = 'urgent_loop' | 'blocking' | 'hanging' | 'context' | 'fatal_transient';

export interface SubagentAnomaly {
  kind: AnomalyKind;
  severity: AnomalySeverity;
  message: string;
  detectedAt: number;
  flashUntil?: number;
  displayUntil?: number;
}

export interface SubagentCheckpoint {
  providerId: string;
  modelId: string;
  thinkingLevel?: ThinkingLevel;
  sessionId?: string;
  prompt?: string;
  cwd?: string;
  savedAt: number;
}

export interface SubagentActivity {
  id: string;
  source: 'native_subagent' | 'hub_mcp' | 'orchestrator';
  providerId: string;
  modelId: string;
  status: 'running' | 'waiting' | 'completed' | 'failed' | 'aborted' | 'recovered';
  startedAt: number;
  lastActivityAt: number;
  endedAt?: number;
  inputTokens: number;
  outputTokens: number;
  cacheHitTokens: number;
  cacheMissTokens: number;
  totalTokens: number;
  tokensPerSec?: number;
  contextUsagePct?: number;
  retryCount: number;
  anomaly?: SubagentAnomaly;
  checkpoint?: SubagentCheckpoint;
}

export type AnalyticsRange = 'hour' | 'week' | 'month' | 'year';

export interface AnalyticsBucket {
  key: string;
  label: string;
  inputCacheHit: number;
  inputCacheMiss: number;
  output: number;
  totalTokens: number;
  requests: number;
  avgSpeed?: number;
}

export interface AnalyticsSeries {
  providerId: string;
  range: AnalyticsRange;
  totalTokens: number;
  totalRequests: number;
  avgSpeed?: number;
  hasCacheData: boolean;
  hasSpeedData: boolean;
  buckets: AnalyticsBucket[];
}

/** Node key used for cooldowns / candidate identity: `<providerId>:<modelId>`. */
export function nodeKey(providerId: string, modelId: string): string {
  return `${providerId}:${modelId}`;
}

/** Split a node key back into provider/model. Model ids may contain `:`. */
export function splitNodeKey(key: string): { providerId: string; modelId: string } {
  const index = key.indexOf(':');
  if (index < 0) return { providerId: key, modelId: '' };
  return { providerId: key.slice(0, index), modelId: key.slice(index + 1) };
}

export const THINKING_LEVELS: readonly ThinkingLevel[] = ['off', 'low', 'medium', 'high'];

export function isThinkingLevel(value: unknown): value is ThinkingLevel {
  return typeof value === 'string' && (THINKING_LEVELS as readonly string[]).includes(value);
}

function canonicalDisabledProviderId(providerId: string): string {
  if (!providerId) return '';
  const id = providerId.trim().toLowerCase();
  if (!id) return '';
  if (
    id === WORKBUDDY_SOURCE_CN ||
    id === 'workbuddy' ||
    id === 'workbuddy_cli' ||
    id === 'workbuddy:active' ||
    id === 'workbuddy_cn' ||
    id === 'wb-cn' ||
    id.startsWith('wb-cn:')
  ) {
    return WORKBUDDY_SOURCE_CN;
  }
  if (
    id === WORKBUDDY_SOURCE_INTL ||
    id === 'workbuddy_intl' ||
    id === 'wb-intl' ||
    id.startsWith('wb-intl:')
  ) {
    return WORKBUDDY_SOURCE_INTL;
  }
  if (id === 'qoder' || id === 'qoder_cn' || id === 'qoder-cn') return 'qoder-cn';
  if (id === 'qoder_global' || id === 'qoder-global' || id === 'qoder-intl' || id === 'qoder_intl') {
    return 'qoder-global';
  }
  if (id === 'trae' || id === 'trae_cn' || id === 'trae-cn') return 'trae-cn';
  if (id === 'trae_global' || id === 'trae-global' || id === 'trae-intl' || id === 'trae_intl') {
    return 'trae-global';
  }
  if (id === 'ds') return 'deepseek';
  return id;
}

/** True when the user has explicitly disabled `providerId` in HubState. */
export function isProviderDisabled(state: HubState, providerId: string): boolean {
  if (!providerId || !Array.isArray(state.disabledProviders) || state.disabledProviders.length === 0) {
    return false;
  }
  const targetRaw = providerId.trim().toLowerCase();
  const targetCanonical = canonicalDisabledProviderId(providerId);
  for (const entry of state.disabledProviders) {
    if (typeof entry !== 'string') continue;
    const entryRaw = entry.trim().toLowerCase();
    if (!entryRaw) continue;
    if (entryRaw === targetRaw) return true;
    const entryCanonical = canonicalDisabledProviderId(entry);
    if (entryCanonical && entryCanonical === targetCanonical) return true;
  }
  return false;
}

/** Resolve effective model whitelist for a provider (empty array = allow all available models). */
export function getProviderModelWhitelist(state: HubState | undefined, providerId: string): string[] {
  if (!state?.providerSettings || !providerId) return [];
  const norm = providerId.trim().toLowerCase();
  const settings =
    state.providerSettings[providerId] ??
    Object.entries(state.providerSettings).find(([k]) => k.trim().toLowerCase() === norm)?.[1];
  if (!settings) return [];
  const raw = Array.isArray(settings.modelWhitelist)
    ? settings.modelWhitelist
    : Array.isArray(settings.enabledFreeModels)
      ? settings.enabledFreeModels
      : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(trimmed);
  }
  return out;
}

/** True when `modelId` is permitted by the provider's model whitelist (always true if whitelist is empty). */
export function isModelAllowedByWhitelist(
  state: HubState | undefined,
  providerId: string,
  modelId: string,
): boolean {
  const whitelist = getProviderModelWhitelist(state, providerId);
  if (whitelist.length === 0) return true;
  const target = String(modelId || '').trim().toLowerCase();
  if (!target) return false;
  return whitelist.some((entry) => entry.toLowerCase() === target);
}
