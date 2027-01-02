/**
 * Task orchestration (Contract v1 §3-§4): policy -> workspace lock -> context
 * packing -> candidate selection -> fallback execution -> quota accounting.
 * Contract v2 §3-§5: telemetry + analytics wiring.
 * Node stdlib only; no Electron imports.
 *
 * Strangler-Fig split (Wave 2): driver executors, admission tracker and the
 * dirty-write fallback guard live under `./execution/*`; this file keeps the
 * TaskManager class and all existing public exports.
 */
import { randomUUID } from 'node:crypto';
import { packContextFiles } from './drivers/apiAgent';
import { isQoderTraeProviderId, runQoderTraeCliTask } from './drivers/qoderTraeCli';
import {
  runCliSubagentTask,
  CliSubagentError,
  type ResolvedCliBinary,
} from './drivers/cliSubagent';
import type { TraeWorkerManager } from './ide/traeWorkerManager';
import type { CdpBrowserManager } from './browser/cdpBrowser';
import { classifyTaskProfile } from './routing/taskClassifier';
import {
  mapClassifierTaskType,
  type RouterMemoryMiddleware,
} from './memory/middleware';
import { computeSafeInputTokens } from './memory/contextBudgetGuard';
import type { AuthBrowserManager } from './browser/authBrowserManager';
import { estimateRequestTokens, type Candidate } from './fallbackRouter';
import { resolveRoutingPlan } from './routingPlan';
import { architecturePromptSuffix, resolveArchitecturePolicy } from './contractV1';
import { workbuddySourceForProvider } from './costRouter';
import {
  WORKBUDDY_SOURCE_CN,
  normalizeLockedTarget,
  resolveEffectiveStateForSession,
  type HubToolName,
  type ProviderConfig,
  type SubagentCheckpoint,
  type TaskDetailView,
  type TaskSnapshot,
  type ThinkingLevel,
  type WorkbuddyAuthInfo,
  type WorkbuddySourceId,
} from './types';
import {
  getWorkbuddyLocalAuthStamp,
  getWorkbuddyProfileDir,
  normalizeWorkbuddySourceId,
} from './workbuddyProfiles';
import type { ResolveDeps } from './config';
import type { QuotaManager } from './quota';
import type { WorkbuddyModelsManager } from './workbuddyModels';
import type { HubStateStore } from './stateStore';
import type { HubAnalyticsStore } from './analytics';
import type { SubagentTelemetry } from './telemetry';
import {
  THINKING_UNAVAILABLE_REASON,
  TASK_PROMPT_MAX_CHARS,
  appendTaskMessage,
  deriveTaskTitle,
  redactAndBoundTaskText,
} from './taskMetadata';
import {
  WorkspaceLock,
  WorkbuddyProfileLock,
  PathWriteLock,
  type BusyChannelInfo,
  type PathWriteLockLease,
  type PathWriteLockResult,
} from './workspaceLock';
import type { ProviderAccountStore } from './providers/accounts';
import {
  createDefaultCompactionConfig,
  normalizeCompactionConfig,
  type ContextCompactionConfig,
  type ContextMessage,
  type SemanticSummarizer,
} from './contextCompactor';
import {
  TaskManagerError,
  applyFailureCooldown,
  augmentVisibleProviderIdsWithManagedCliAccounts,
  buildMultiAccountCliPlanState,
  captureAllowedPathsBaseline,
  collectAvailableProviders,
  dedupeAndInterleaveCandidates,
  executeCandidateLoop,
  finalizeRunFailure,
  finalizeRunSuccess,
  findDecisionProvider,
  resolveSourceIdForProvider,
  throwPinnedNoFailover,
  throwPlanRejected,
  buildTaskDetailView,
  resolveResumeTargetForTask,
  sendTaskMessageImpl,
  DEFAULT_FALLBACK_ON,
  iso,
  type AllowedPathFingerprint,
  type CandidateLoopState,
  type DecisionLike,
  type DirtyTargetEntry,
  type ExecutorSharedContext,
  type RunRequest,
} from './execution/fallbackGuard';
import {
  DemiurgeAdmissionTracker,
  publishSoloFallbackSignal,
  type DemiurgeAdmissionDecision,
  type DemiurgeCircuitSnapshot,
  type DemiurgeMetrics,
  type DynamicConcurrencyBudgetSnapshot,
} from './execution/admissionTracker';
import {
  getWorkbuddyRoutingModels,
  resolveWorkbuddyDriver,
  runWorkbuddyCliCandidate,
} from './execution/workbuddyExecutor';
import { runQoderTraeCandidate } from './execution/qoderTraeExecutor';
import { runIdeCandidate } from './execution/ideExecutor';
import { resolveRunWebBridge, runApiCandidate } from './execution/apiExecutor';

export { TaskManagerError, computeExponentialCooldownSec } from './execution/fallbackGuard';
export {
  DemiurgeAdmissionTracker,
  type DemiurgeMetrics,
  type DemiurgeCircuitSnapshot,
  type DemiurgeAdmissionTrackerOptions,
  type DemiurgeAdmissionDecision,
} from './execution/admissionTracker';

export interface DeepseekUsageEvent {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheHitTokens?: number;
  cacheMissTokens?: number;
  reasoningTokens?: number;
}

export interface LocalModelActivityEvent {
  phase: 'start' | 'end';
  key: string;
  providerId: string;
  modelId?: string;
  endpoint?: string;
}

export interface TaskManagerOptions {
  store: HubStateStore;
  quota: QuotaManager;
  workbuddyModels?: WorkbuddyModelsManager;
  workbuddyModelsBySource?: Partial<Record<WorkbuddySourceId, WorkbuddyModelsManager>>;
  hubDir?: string;
  lock?: WorkspaceLock;
  profileLock?: WorkbuddyProfileLock;
  providerAccounts?: ProviderAccountStore;
  resolveDeps?: ResolveDeps;
  cliReady?: boolean;
  cliBinary?: ResolvedCliBinary;
  runCliTask?: typeof runCliSubagentTask;
  runQoderTraeTask?: typeof runQoderTraeCliTask;
  /** REQ-056 — TRAE desktop IDE worker (CDP dispatch + local MCP callback). */
  traeWorker?: TraeWorkerManager;
  /** Shared CDP browser manager for interactive browser tools in web-enabled subagents. */
  cdpBrowser?: CdpBrowserManager;
  /** Authenticated browser manager used when webMode === 'auth_browser'. */
  authBrowser?: AuthBrowserManager;
  fetch?: typeof fetch;
  now?: () => number;
  telemetry?: SubagentTelemetry;
  analytics?: HubAnalyticsStore;
  onDeepseekUsage?: (usage: DeepseekUsageEvent) => void;
  /** REQ-011 — notify the Hub when a local-model API request starts/ends. */
  onLocalModelActivity?: (event: LocalModelActivityEvent) => void;
  /** Contract UI v3.6 §1 — context compaction config overrides. */
  compaction?: Partial<ContextCompactionConfig>;
  summarize?: SemanticSummarizer;
  pathLock?: PathWriteLock;
  demiurgeScheduler?: DemiurgeAdmissionTracker;
  maxConcurrentTasks?: number;
  maxConcurrentPerSession?: number;
  dynamicMaxConcurrent?: () => DynamicConcurrencyBudgetSnapshot | number;
  /** Closed-loop SQLite telemetry, EMA/Bandit weighting, L2 circuit, and context budget guard. */
  routerMemory?: RouterMemoryMiddleware;
}

export interface OffloadRequest {
  prompt: string;
  signal?: AbortSignal;
  context?: string;
  files?: string[];
  tier?: string;
  engine?: string;
  workbuddy_model?: string;
  session_id?: string;
  thinking_level?: ThinkingLevel;
  permission_mode?: string;
  cwd?: string;
  messages?: ContextMessage[];
  compaction?: Partial<ContextCompactionConfig>;
  /** Contract v1 / REQ-022 — effective max turns for CLI subagent execution. */
  maxTurns?: number;
  /** Internal: prompt already includes the Custom architecture prompt suffix. */
  architecturePromptApplied?: boolean;
  allowedPaths?: string[];
  deadlineMs?: number;
  stallTimeoutMs?: number;
  routing_session_id?: string;
  acknowledgeDirty?: boolean;
  /** REQ-054 — internal: pin this dispatch to a single provider/source. */
  pinnedProviderId?: string;
  /** REQ-054 — internal: prevent cross-provider failover inside TaskManager. */
  disableInternalFailover?: boolean;
  /** REQ-059 — internal: Swarm board bridge injected into API/CLI workers. */
  swarm?: import('./drivers/apiAgentTools').LocalToolSwarmBridge;
  /** REQ-059 — internal: exclude IDE-type providers from candidate routing. */
  excludeIdeProviders?: boolean;
  /** Enable L1 web search/fetch tools for API-agent workers. */
  webAccess?: boolean;
  webMode?: 'fetch' | 'browser' | 'auth_browser';
  readOnly?: boolean;
  writeDomain?: string;
}

export interface DelegateRequest {
  prompt: string;
  signal?: AbortSignal;
  context?: string;
  files?: string[];
  engine?: string;
  tier?: string;
  workbuddy_model?: string;
  session_id?: string;
  thinking_level?: ThinkingLevel;
  permission_mode?: string;
  cwd?: string;
  messages?: ContextMessage[];
  compaction?: Partial<ContextCompactionConfig>;
  /** Contract v1 / REQ-022 — effective max turns for CLI subagent execution. */
  maxTurns?: number;
  /** Internal: prompt already includes the Custom architecture prompt suffix. */
  architecturePromptApplied?: boolean;
  allowedPaths?: string[];
  deadlineMs?: number;
  stallTimeoutMs?: number;
  routing_session_id?: string;
  acknowledgeDirty?: boolean;
  /** REQ-054 — internal: pin this dispatch to a single provider/source. */
  pinnedProviderId?: string;
  /** REQ-054 — internal: prevent cross-provider failover inside TaskManager. */
  disableInternalFailover?: boolean;
  /** REQ-059 — internal: Swarm board bridge injected into API/CLI workers. */
  swarm?: import('./drivers/apiAgentTools').LocalToolSwarmBridge;
  /** REQ-059 — internal: exclude IDE-type providers from candidate routing. */
  excludeIdeProviders?: boolean;
  /** Enable L1 web search/fetch tools for API-agent workers. */
  webAccess?: boolean;
  webMode?: 'fetch' | 'browser' | 'auth_browser';
  readOnly?: boolean;
  writeDomain?: string;
}

export interface TaskResult {
  taskId: string;
  text: string;
  metaLine: string;
  provider: string;
  model: string;
  spent: string;
  tokens: { input: number; output: number; cached?: number; reasoning?: number };
  sessionId: string;
  /** Set when an explicit HUD lock overrides an exhausted free-quota stoploss. */
  warning?: string;
  /** Contract UI v3.6 §1 — context compaction observability. */
  compactionCount?: number;
  savedTokensEst?: number;
  thinking?: string;
  /** Workspace files written through the Hub's own file tools (API providers only). */
  modifiedFiles?: string[];
}

export interface TaskSendMessageResult {
  ok: boolean;
  httpStatus: number;
  taskId: string;
  code?: string;
  error?: string;
  accepted?: boolean;
  task?: TaskSnapshot;
  canMessage?: boolean;
  messageUnsupportedReason?: string;
}

export class TaskManager {
  private readonly store: HubStateStore;
  private readonly quota: QuotaManager;
  private readonly workbuddyModels?: WorkbuddyModelsManager;
  private readonly workbuddyModelsBySource?: Partial<Record<WorkbuddySourceId, WorkbuddyModelsManager>>;
  private readonly hubDir?: string;
  private readonly lock: WorkspaceLock;
  private readonly profileLock: WorkbuddyProfileLock;
  private readonly pathLock: PathWriteLock;
  private readonly demiurgeScheduler: DemiurgeAdmissionTracker;
  private readonly inflightTargets = new Map<string, string>();
  private readonly dirtyTargets = new Map<string, DirtyTargetEntry>();
  private readonly demiurgeMetrics: DemiurgeMetrics = {
    rejectedTooBroad: 0,
    rejectedPathLocked: 0,
    rejectedSaturated: 0,
    stallAborts: 0,
    circuitOpens: 0,
    soloFallbacks: 0,
  };
  private readonly providerAccounts?: ProviderAccountStore;
  private readonly resolveDeps: ResolveDeps;
  private cliReady: boolean;
  private cliBinary?: ResolvedCliBinary;
  private readonly runCliTask: typeof runCliSubagentTask;
  private readonly runQoderTraeTask: typeof runQoderTraeCliTask;
  private readonly traeWorker?: TraeWorkerManager;
  private readonly cdpBrowser?: CdpBrowserManager;
  private readonly authBrowser?: AuthBrowserManager;
  private readonly fetchImpl?: typeof fetch;
  private readonly now: () => number;
  private readonly telemetry?: SubagentTelemetry;
  private readonly analytics?: HubAnalyticsStore;
  private readonly routerMemory?: RouterMemoryMiddleware;
  private readonly onDeepseekUsage?: (usage: DeepseekUsageEvent) => void;
  private readonly onLocalModelActivity?: (event: LocalModelActivityEvent) => void;
  private readonly compaction?: Partial<ContextCompactionConfig>;
  private readonly summarize?: SemanticSummarizer;
  private readonly controllers = new Map<string, AbortController>();
  private readonly failureStreaks = new Map<string, { count: number; lastFailedAt: number }>();

  constructor(options: TaskManagerOptions) {
    this.store = options.store;
    this.quota = options.quota;
    this.workbuddyModels = options.workbuddyModels;
    this.workbuddyModelsBySource = options.workbuddyModelsBySource;
    this.hubDir = options.hubDir;
    this.lock = options.lock ?? new WorkspaceLock();
    this.profileLock = options.profileLock ?? new WorkbuddyProfileLock();
    this.pathLock = options.pathLock ?? new PathWriteLock({ now: options.now });
    this.demiurgeScheduler =
      options.demiurgeScheduler ??
      new DemiurgeAdmissionTracker({
        ...(options.now ? { now: options.now } : {}),
        ...(options.maxConcurrentTasks !== undefined ? { maxConcurrent: options.maxConcurrentTasks } : {}),
        ...(options.maxConcurrentPerSession !== undefined ? { maxPerSession: options.maxConcurrentPerSession } : {}),
        ...(options.dynamicMaxConcurrent ? { dynamicMaxConcurrent: options.dynamicMaxConcurrent } : {}),
      });
    this.providerAccounts = options.providerAccounts;
    this.resolveDeps = options.resolveDeps ?? {};
    this.cliReady = options.cliReady === true;
    this.cliBinary = options.cliBinary;
    this.runCliTask = options.runCliTask ?? runCliSubagentTask;
    this.runQoderTraeTask = options.runQoderTraeTask ?? runQoderTraeCliTask;
    this.traeWorker = options.traeWorker;
    this.cdpBrowser = options.cdpBrowser;
    this.authBrowser = options.authBrowser;
    this.fetchImpl = options.fetch;
    this.now = options.now ?? Date.now;
    this.telemetry = options.telemetry;
    this.analytics = options.analytics;
    this.routerMemory = options.routerMemory;
    this.onDeepseekUsage = options.onDeepseekUsage;
    this.onLocalModelActivity = options.onLocalModelActivity;
  }

  /** Contract UI v3.6 §2 — update CLI readiness after a fresh login/re-probe. */
  setCliReady(ready: boolean): void {
    this.cliReady = Boolean(ready);
  }

  /** Contract UI v3.6 §2 — update the resolved CLI binary after a fresh re-probe. */
  setCliBinary(binary: ResolvedCliBinary | undefined): void {
    this.cliBinary = binary;
  }

  /** REQ-028: Read-only snapshot of busy non-concurrent CLI channels (zero secrets). */
  getBusyChannels(nowMs?: number): BusyChannelInfo[] {
    return this.profileLock.listBusy(nowMs ?? this.now());
  }

  getDemiurgeMetrics(): DemiurgeMetrics {
    return { ...this.demiurgeMetrics };
  }

  recordDemiurgeMetric(metric: keyof DemiurgeMetrics, delta = 1): void {
    const amount = Number.isFinite(delta) ? delta : 0;
    if (amount === 0) return;
    const next = Math.max(0, this.demiurgeMetrics[metric] + amount);
    const applied = next - this.demiurgeMetrics[metric];
    this.demiurgeMetrics[metric] = next;
    if (applied > 0) this.telemetry?.recordDemiurgeMetric?.(metric, applied);
  }

  checkDemiurgeAdmission(
    options: { sessionId?: string; architectureMode?: string | null; nowMs?: number } = {},
  ): DemiurgeAdmissionDecision {
    const sessionId = options.sessionId || 'default';
    const decision = this.demiurgeScheduler.check(
      sessionId,
      options.architectureMode ?? 'demiurge',
      options.nowMs ?? this.now(),
      this.getBusyChannels(),
    );
    if (!decision.ok) {
      const denied = decision as Extract<DemiurgeAdmissionDecision, { ok: false }>;
      if (denied.code === 'HUB_SATURATED') this.recordDemiurgeMetric('rejectedSaturated');
      else this.recordDemiurgeMetric('soloFallbacks');
      return denied;
    }
    return decision;
  }

  getSessionCircuit(sessionId: string, nowMs?: number): DemiurgeCircuitSnapshot {
    return this.demiurgeScheduler.getCircuit(sessionId || 'default', nowMs ?? this.now());
  }

  resetSessionCircuit(sessionId: string): void {
    this.demiurgeScheduler.reset(sessionId || 'default');
    this.publishSoloFallback(sessionId || 'default');
  }

  /**
   * An open circuit tells the main agent to work solo, but `.agents/hooks.json`
   * blocks its direct I/O in Demiurge mode. Publish the open window next to
   * runtime.json so that hook lets the session through until the circuit closes.
   */
  private publishSoloFallback(sessionId: string): void {
    publishSoloFallbackSignal(this.demiurgeScheduler, this.hubDir, sessionId, this.now());
  }

  /** Record a failed Demiurge dispatch and open the Solo window when it trips the circuit. */
  private recordDemiurgeFailure(sessionId: string): void {
    const outcome = this.demiurgeScheduler.recordOutcome(sessionId, false);
    if (outcome.circuitOpened) this.recordDemiurgeMetric('circuitOpens');
    this.publishSoloFallback(sessionId);
  }

  private getEffectiveCompaction(override?: Partial<ContextCompactionConfig>): ContextCompactionConfig {
    const storeGetter = (this.store as unknown as { getCompactionConfig?: () => ContextCompactionConfig })
      .getCompactionConfig;
    const stored = typeof storeGetter === 'function' ? storeGetter.call(this.store) : undefined;
    return normalizeCompactionConfig({
      ...(stored ?? createDefaultCompactionConfig()),
      ...(this.compaction ?? {}),
      ...(override ?? {}),
    });
  }

  private createTask(tool: HubToolName, request: { tier?: string; cwd?: string; session_id?: string; prompt?: string }): TaskSnapshot {
    const now = iso(this.now());
    const promptInfo = request.prompt
      ? redactAndBoundTaskText(request.prompt, TASK_PROMPT_MAX_CHARS)
      : undefined;
    const messages = promptInfo?.text
      ? appendTaskMessage(undefined, 'user', promptInfo.text, now)
      : undefined;
    const task: TaskSnapshot = {
      taskId: randomUUID(),
      title: deriveTaskTitle({
        explicitTitle:
          (typeof (request as { toolSummary?: unknown }).toolSummary === 'string' &&
            (request as { toolSummary: string }).toolSummary.trim()) ||
          (typeof (request as { title?: unknown }).title === 'string' &&
            (request as { title: string }).title.trim()) ||
          (typeof (request as { packet?: { title?: unknown } }).packet?.title === 'string' &&
            (request as { packet: { title: string } }).packet.title.trim()) ||
          undefined,
        prompt: request.prompt,
      }),
      tool,
      status: 'queued',
      startedAt: now,
      updatedAt: now,
      logs: [],
      ...(promptInfo?.text ? { prompt: promptInfo.text } : {}),
      ...(messages ? { messages } : {}),
      thinkingUnavailableReason: THINKING_UNAVAILABLE_REASON,
      ...(request.tier ? { tier: request.tier } : {}),
      ...(request.cwd ? { cwd: request.cwd } : {}),
      ...(request.session_id ? { sessionId: request.session_id } : {}),
    };
    this.store.upsertTask(task);
    return task;
  }

  private patchTask(taskId: string, patch: Partial<TaskSnapshot>): void {
    const current = this.store.getState().tasks.find((t) => t.taskId === taskId);
    if (!current) return;
    this.store.upsertTask({ ...current, ...patch, updatedAt: iso(this.now()) });
  }

  /** Record how the project's verification of a finished task is going. */
  setTaskVerification(taskId: string, verification: NonNullable<TaskSnapshot['verification']>): void {
    this.patchTask(taskId, { verification });
  }

  private log(taskId: string, line: string): void {
    this.store.appendTaskLog(taskId, line);
  }

  /**
   * Contract P0 v1 §R2.3 — persist the failing source's auth state. The store
   * commit derives `loggedIn:false` and notifies state listeners (hub broadcast).
   */
  private recordWorkbuddyAuthFailure(sourceId: WorkbuddySourceId, auth: WorkbuddyAuthInfo): void {
    try {
      const profileDir = this.hubDir ? getWorkbuddyProfileDir(this.hubDir, sourceId) : undefined;
      const localAuthStamp = profileDir ? getWorkbuddyLocalAuthStamp(profileDir) : undefined;
      const nextAuth: WorkbuddyAuthInfo = {
        ...auth,
        ...(localAuthStamp ? { localAuthStamp } : {}),
      };
      this.store.setWorkbuddyConfig({ auth: nextAuth, loggedIn: false }, sourceId);
    } catch {
      /* best-effort persistence */
    }
  }

  /** Synchronously mark a task aborted in the store (before aborting its controller). */
  private markAborted(taskId: string): void {
    const current = this.store.getState().tasks.find((t) => t.taskId === taskId);
    if (!current) return;
    if (current.status === 'completed' || current.status === 'failed' || current.status === 'aborted') return;
    const now = iso(this.now());
    this.store.upsertTask({ ...current, status: 'aborted', endedAt: now, updatedAt: now });
    this.store.appendTaskLog(taskId, 'aborted: user requested');
  }

  private async run(tool: HubToolName, request: RunRequest): Promise<TaskResult> {
    const initialState = this.store.getState();
    const pinnedProviderId =
      typeof request.pinnedProviderId === 'string' && request.pinnedProviderId.trim()
        ? request.pinnedProviderId.trim()
        : undefined;
    const pinnedMode = pinnedProviderId !== undefined;
    const noInternalFailover = pinnedMode && request.disableInternalFailover !== false;
    const routingSessionId = request.routing_session_id ?? request.session_id;
    const sessionKey = routingSessionId ?? 'default';
    const effectiveInitialState = resolveEffectiveStateForSession(initialState, routingSessionId);
    const architecturePolicy = resolveArchitecturePolicy(effectiveInitialState.architecture);
    const architectureSnippetSuffix = architecturePolicy.customPromptSnippet
      ? architecturePromptSuffix(architecturePolicy.customPromptSnippet)
      : '';
    const effectivePrompt =
      !request.architecturePromptApplied &&
      architectureSnippetSuffix &&
      !request.prompt.includes(architectureSnippetSuffix)
        ? `${request.prompt}${architectureSnippetSuffix}`
        : request.prompt;
    const requestedMaxTurns =
      typeof request.maxTurns === 'number' && Number.isFinite(request.maxTurns) && request.maxTurns >= 1
        ? Math.floor(request.maxTurns)
        : undefined;
    const maxTurnCandidates = [requestedMaxTurns, architecturePolicy.maxSubagentTurns, architecturePolicy.maxTurnsCap].filter(
      (value): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 1,
    );
    const effectiveMaxTurns = maxTurnCandidates.length > 0 ? Math.min(...maxTurnCandidates) : undefined;
    const demiurgeMode = architecturePolicy.mode === 'demiurge';
    const effectiveDeadlineMs =
      typeof request.deadlineMs === 'number' && Number.isFinite(request.deadlineMs) && request.deadlineMs > 0
        ? (demiurgeMode ? Math.min(request.deadlineMs, architecturePolicy.maxDeadlineMs ?? 180_000) : request.deadlineMs)
        : (demiurgeMode ? 150_000 : undefined);
    const effectiveStallTimeoutMs =
      typeof request.stallTimeoutMs === 'number' && Number.isFinite(request.stallTimeoutMs) && request.stallTimeoutMs > 0
        ? request.stallTimeoutMs
        : (demiurgeMode
            ? (effectiveDeadlineMs !== undefined ? Math.min(135_000, effectiveDeadlineMs) : 135_000)
            : undefined);
    let watchdogReason: 'DEADLINE_EXCEEDED' | 'STALL_TIMEOUT' | undefined;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    let stallTimer: ReturnType<typeof setTimeout> | undefined;
    let watchdogsArmed = false;
    let touchProgress: () => void = () => undefined;
    const initialConfigs = this.store.getConfigs();
    const initialNow = this.now();
    const isWriteTask = tool === 'delegate_heavy_subagent' && request.readOnly !== true;
    const loop: CandidateLoopState = {
      triedCandidates: [],
      skippedReasons: [],
      lastError: undefined,
      failedProvidersInTask: new Set<string>(),
      fallbackFailuresInTask: 0,
      failedAttempts: [],
    };
    const candidateWindow = (candidate: Candidate): number => {
      const raw = Number(
        (candidate.model as { context_window?: unknown } | undefined)?.context_window,
      );
      return Number.isFinite(raw) ? raw : 0;
    };
    const buildErrorDetails = (extra: Record<string, unknown> = {}): Record<string, unknown> => {
      const state = resolveEffectiveStateForSession(this.store.getState(), routingSessionId);
      const disabled = Array.isArray(state.disabledProviders) ? [...state.disabledProviders] : [];
      return {
        tried_candidates: [...new Set(loop.triedCandidates)],
        available_providers: collectAvailableProviders({
          store: this.store,
          cliReady: this.cliReady,
          resolveSourceIdForProvider: (provider, providerId) =>
            resolveSourceIdForProvider(provider, providerId),
        }),
        routing: {
          locked: !state.routing.allowAgentPickEngine,
          locked_target: state.routing.lockedTarget,
        },
        ...(disabled.length ? { disabled_providers: disabled } : {}),
        ...(loop.skippedReasons.length ? { skipped_candidates: [...new Set(loop.skippedReasons)] } : {}),
        ...extra,
      };
    };
    const contextTooLargeError = (
      failure: { nodeKey: string; contextWindow: number },
    ): TaskManagerError =>
      new TaskManagerError(
        'CONTEXT_TOO_LARGE',
        `Request exceeds the context window of ${failure.nodeKey} (${failure.contextWindow} tokens) and no larger-window candidate is available.`,
        {
          status: 422,
          details: buildErrorDetails({
            failed_candidate: failure.nodeKey,
            context_window: failure.contextWindow,
            failure_kind: 'context_too_large',
          }),
        },
      );
    const initialRoutingModels = getWorkbuddyRoutingModels(
      this.workbuddyModelsBySource,
      this.workbuddyModels,
      initialNow,
    );
    const packed = request.files?.length ? packContextFiles(request.files, { cwd: request.cwd }) : '';
    const context = [request.context, packed].filter(Boolean).join('\n\n') || undefined;
    const estimatedTokens = estimateRequestTokens(effectivePrompt, context);
    const taskProfile = classifyTaskProfile({
      prompt: effectivePrompt,
      ...(context ? { context } : {}),
      readOnly: !isWriteTask,
      ...(request.allowedPaths ? { allowedPaths: request.allowedPaths } : {}),
      webAccess: request.webAccess === true,
      estimatedTokens,
      toolName: tool,
    });
    const routerTaskType = mapClassifierTaskType(taskProfile.taskType, !isWriteTask);
    if (this.routerMemory?.isAvailable()) {
      this.routerMemory.observeMainAgentFollowUp(sessionKey, effectivePrompt, request.allowedPaths);
    }
    let visibleProviderIds: Set<string>;
    try {
      visibleProviderIds = new Set(
        this.store
          .getVisibleProviders()
          .filter(
            (p) =>
              p.configured ||
              (p.driver === 'cli_subagent' && !isQoderTraeProviderId(p.id)),
          )
          .map((p) => p.id),
      );
    } catch {
      visibleProviderIds = new Set(initialConfigs.providers.providers.map((p) => p.id));
    }
    visibleProviderIds = augmentVisibleProviderIdsWithManagedCliAccounts({
      visibleProviderIds,
      providers: initialConfigs.providers.providers,
      ...(this.providerAccounts ? { providerAccounts: this.providerAccounts } : {}),
      cliReady: this.cliReady,
    });
    const webBridge = resolveRunWebBridge({
      webAccess: request.webAccess,
      webMode: request.webMode,
      store: this.store,
      resolveDeps: this.resolveDeps,
      cdpBrowser: this.cdpBrowser,
      authBrowser: this.authBrowser,
    });
    const planState = buildMultiAccountCliPlanState(
      initialState,
      initialConfigs.providers.providers,
      this.providerAccounts,
    );
    const plan = resolveRoutingPlan(
      {
        channel: 'hub_mcp',
        tool,
        ...(request.engine ? { engine: request.engine } : {}),
        ...(request.tier ? { tier: request.tier } : {}),
        ...(request.workbuddy_model ? { workbuddyModel: request.workbuddy_model } : {}),
        estimatedTokens,
        visibleProviderIds,
        cliReady: this.cliReady,
        ...(initialRoutingModels ? { workbuddyModels: initialRoutingModels } : {}),
        now: initialNow,
        ...(routingSessionId ? { sessionId: routingSessionId } : {}),
        ...(pinnedProviderId ? { pinnedProviderId, disableInternalFailover: noInternalFailover } : {}),
        requiresLocalFiles: Boolean(request.files && request.files.length > 0),
        ...(request.webAccess === true ? { webAccess: true } : {}),
        prompt: effectivePrompt,
        readOnly: !isWriteTask,
        ...(this.routerMemory?.isAvailable() && this.routerMemory.getConfig().routingMode === 'active'
          ? {
              memoryScorer: (node) =>
                this.routerMemory!.scoreCandidate({
                  provider: node.provider,
                  model: node.model,
                  taskType: routerTaskType,
                  complexity: taskProfile.complexity,
                  estInputTokens: estimatedTokens,
                  fileCount: request.allowedPaths?.length ?? request.files?.length ?? 0,
                  isWriteTask,
                  requiresWeb: request.webAccess === true,
                  strategy:
                    effectiveInitialState.routing?.lockedTarget === 'free_first'
                      ? 'free_first'
                      : 'balanced',
                }),
            }
          : {}),
      },
      planState,
      initialConfigs,
    );
    const decision = plan.decisionMeta;
    for (const entry of plan.decisionMeta.skipped) {
      loop.skippedReasons.push(`skipped: ${entry.nodeKey} (${entry.reason})`);
    }
    if (!plan.allowed) {
      throwPlanRejected({ decision, buildErrorDetails });
    }

    const target = decision.target;
    const explicitSingleTarget = plan.scope.isExplicitSingleTarget || pinnedMode;
    const explicitLock = plan.scope.isExplicitLock;
    const cliSingleLock = plan.scope.isCliSingleLock;

    let task: TaskSnapshot;
    if (request.resumeTaskId) {
      const existing = this.store.getState().tasks.find((t) => t.taskId === request.resumeTaskId);
      if (!existing) {
        throw new TaskManagerError('TASK_NOT_FOUND', `Task ${request.resumeTaskId} was not found.`, { status: 404 });
      }
      if (this.controllers.has(existing.taskId)) {
        throw new TaskManagerError('TASK_BUSY', 'Task is already running.', { status: 409 });
      }
      const resumeNow = iso(this.now());
      const { endedAt: _endedAt, error: _error, thinking: _thinking, ...rest } = existing;
      task = {
        ...rest,
        status: 'queued',
        updatedAt: resumeNow,
        title: deriveTaskTitle({ explicitTitle: existing.title, prompt: existing.prompt, isFollowUp: true }),
        thinkingUnavailableReason: THINKING_UNAVAILABLE_REASON,
      };
      this.store.upsertTask(task);
    } else {
      task = this.createTask(tool, {
        prompt: effectivePrompt,
        ...(request.tier ? { tier: request.tier } : {}),
        ...(request.cwd ? { cwd: request.cwd } : {}),
        ...(request.session_id ? { sessionId: request.session_id } : {}),
      });
    }
    const controller = new AbortController();
    const externalSignal = request.signal;
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort();
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    this.controllers.set(task.taskId, controller);
    const armStallTimer = (): void => {
      if (effectiveStallTimeoutMs === undefined) return;
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        if (controller.signal.aborted) return;
        watchdogReason = 'STALL_TIMEOUT';
        controller.abort();
      }, effectiveStallTimeoutMs);
      stallTimer.unref?.();
    };
    touchProgress = () => {
      if (!watchdogsArmed || controller.signal.aborted) return;
      armStallTimer();
    };
    const armWatchdogs = (): void => {
      watchdogsArmed = true;
      if (effectiveDeadlineMs !== undefined) {
        deadlineTimer = setTimeout(() => {
          if (controller.signal.aborted) return;
          watchdogReason = 'DEADLINE_EXCEEDED';
          controller.abort();
        }, effectiveDeadlineMs);
        deadlineTimer.unref?.();
      }
      touchProgress();
    };
    this.patchTask(task.taskId, {
      status: 'running',
      ...(decision.providerId ? { provider: decision.providerId } : {}),
      ...(decision.modelId ? { model: decision.modelId } : {}),
    });
    this.log(task.taskId, `policy: ${decision.reason} (${decision.displayBadge})`);

    // Telemetry activity id mirrors the task id so abort/recover can be routed.
    const activityId = task.taskId;
    let activityStarted = false;
    const beginTelemetry = (providerId: string, modelId: string): void => {
      if (!this.telemetry || activityStarted) return;
      const checkpoint: SubagentCheckpoint = {
        providerId,
        modelId,
        ...(request.thinking_level ? { thinkingLevel: request.thinking_level } : {}),
        ...(request.session_id ? { sessionId: request.session_id } : {}),
        prompt: effectivePrompt,
        ...(request.cwd ? { cwd: request.cwd } : {}),
        savedAt: this.now(),
      };
      this.telemetry.beginActivity({
        id: activityId,
        source: 'hub_mcp',
        providerId,
        modelId,
        checkpoint,
      });
      activityStarted = true;
    };

    let pathLockLease: PathWriteLockLease | undefined;
    let inflightKey: string | undefined;
    let taskTracked = false;
    let allowedPathsBaseline: Map<string, AllowedPathFingerprint> | undefined;
    let trackedAllowedPaths: string[] = [];

    const runBody = async (): Promise<TaskResult> => {
      const effectiveTierId = request.tier ?? decision.tier;
      const tierConfig =
        (effectiveTierId ? initialConfigs.tiers.tiers[effectiveTierId] : undefined) ??
        (effectiveTierId
          ? initialConfigs.tiers.tiers[normalizeLockedTarget(effectiveTierId)]
          : undefined);
      const fallbackOn = tierConfig?.fallback_on ?? DEFAULT_FALLBACK_ON;
      const timeoutMs = tierConfig?.timeout_ms;

      const selected: Candidate[] = plan.candidates.map((c) => ({
        nodeKey: c.nodeKey,
        provider: c.provider,
        model: c.model,
        ...(c.warning ? { warning: c.warning } : {}),
        ...(c.workbuddySource ? { workbuddySource: c.workbuddySource } : {}),
      }));
      let candidates = dedupeAndInterleaveCandidates(selected, (provider, providerId) =>
        resolveSourceIdForProvider(provider, providerId),
      );
      if (!candidates.length) {
        throw new TaskManagerError('NO_CANDIDATES', `No eligible provider for target "${target}".`, {
          status: 422,
          details: buildErrorDetails({ target }),
        });
      }

      // Pre-dispatch Context Budget Guard (predicts multi-turn peak via historical expansion EMA)
      let guardedMaxTurns = effectiveMaxTurns;
      let guardedMaxToolOutputChars: number | undefined;
      if (this.routerMemory?.isAvailable() && candidates.length > 0) {
        const primary = candidates[0];
        let budgetDecision = this.routerMemory.evaluatePreDispatch({
          provider: primary.provider,
          model: primary.model,
          taskType: routerTaskType,
          estInputTokens: estimatedTokens,
          ...(effectiveMaxTurns !== undefined ? { policyMaxTurnsCap: effectiveMaxTurns } : {}),
        });
        if (budgetDecision.action === 'reject_budget' && !explicitSingleTarget && candidates.length > 1) {
          const safeIdx = candidates.findIndex((c, idx) => {
            if (idx === 0) return false;
            const alt = this.routerMemory!.evaluatePreDispatch({
              provider: c.provider,
              model: c.model,
              taskType: routerTaskType,
              estInputTokens: estimatedTokens,
              ...(effectiveMaxTurns !== undefined ? { policyMaxTurnsCap: effectiveMaxTurns } : {}),
            });
            return alt.action !== 'reject_budget';
          });
          if (safeIdx > 0) {
            const promoted = candidates[safeIdx];
            candidates = [promoted, ...candidates.slice(0, safeIdx), ...candidates.slice(safeIdx + 1)];
            budgetDecision = this.routerMemory.evaluatePreDispatch({
              provider: promoted.provider,
              model: promoted.model,
              taskType: routerTaskType,
              estInputTokens: estimatedTokens,
              ...(effectiveMaxTurns !== undefined ? { policyMaxTurnsCap: effectiveMaxTurns } : {}),
            });
          }
        }
        this.routerMemory.recordRoutingDecision({
          runId: task.taskId,
          sessionId: sessionKey,
          taskType: routerTaskType,
          estInputTokens: estimatedTokens,
          policyName: this.routerMemory.getConfig().policy,
          selectedSubagentId: candidates[0].nodeKey,
          selectedWeight: plan.candidates[0]?.scoreBreakdown?.totalScore ?? 0,
          propensityScore: 1.0,
          candidatesSnapshotJson: JSON.stringify(
            candidates.slice(0, 5).map((c) => ({ nodeKey: c.nodeKey, ctx: c.model.context_window })),
          ),
          budgetGuardAction: budgetDecision.action,
        });
        if (budgetDecision.action === 'reject_budget' && budgetDecision.rejection) {
          const largestAlt = candidates
            .slice(1)
            .sort((a, b) => (b.model.context_window || 0) - (a.model.context_window || 0))[0];
          const rejection = largestAlt
            ? this.routerMemory.evaluatePreDispatch({
                provider: candidates[0].provider,
                model: candidates[0].model,
                taskType: routerTaskType,
                estInputTokens: estimatedTokens,
                largerAlternativeHint: {
                  subagentId: largestAlt.nodeKey,
                  safeInputTokens: computeSafeInputTokens(
                    largestAlt.model.context_window || 0,
                    largestAlt.provider.driver,
                    budgetDecision.expansionRatioUsed,
                  ),
                },
              }).rejection ?? budgetDecision.rejection
            : budgetDecision.rejection;
          throw new TaskManagerError(
            'PRECHECK_CONTEXT_OVERFLOW_RISK',
            rejection.suggested_actions[0]?.detail || 'Predicted peak context exceeds safety threshold.',
            {
              status: 422,
              details: rejection as unknown as Record<string, unknown>,
            },
          );
        }
        if (budgetDecision.maxTurnsBudget > 0) {
          guardedMaxTurns =
            effectiveMaxTurns !== undefined
              ? Math.min(effectiveMaxTurns, budgetDecision.maxTurnsBudget)
              : budgetDecision.maxTurnsBudget;
        }
        if (budgetDecision.maxToolOutputChars > 0) {
          guardedMaxToolOutputChars = budgetDecision.maxToolOutputChars;
        }
      }

      const shared: ExecutorSharedContext = {
        store: this.store,
        quota: this.quota,
        profileLock: this.profileLock,
        ...(this.hubDir !== undefined ? { hubDir: this.hubDir } : {}),
        cliReady: this.cliReady,
        ...(this.cliBinary ? { cliBinary: this.cliBinary } : {}),
        runCliTask: this.runCliTask,
        runQoderTraeTask: this.runQoderTraeTask,
        ...(this.traeWorker ? { traeWorker: this.traeWorker } : {}),
        ...(this.providerAccounts ? { providerAccounts: this.providerAccounts } : {}),
        resolveDeps: this.resolveDeps,
        ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
        ...(this.summarize ? { summarize: this.summarize } : {}),
        ...(this.compaction ? { compaction: this.compaction } : {}),
        ...(this.telemetry ? { telemetry: this.telemetry } : {}),
        now: () => this.now(),
        ...(this.workbuddyModels ? { workbuddyModels: this.workbuddyModels } : {}),
        ...(this.workbuddyModelsBySource ? { workbuddyModelsBySource: this.workbuddyModelsBySource } : {}),
        failureStreaks: this.failureStreaks,
        dirtyTargets: this.dirtyTargets,
        getEffectiveCompaction: (override) => this.getEffectiveCompaction(override),
        log: (taskId, line) => this.log(taskId, line),
        patchTask: (taskId, patch) => this.patchTask(taskId, patch),
        recordWorkbuddyAuthFailure: (sourceId, auth) => this.recordWorkbuddyAuthFailure(sourceId, auth),
        ...(this.onLocalModelActivity ? { onLocalModelActivity: this.onLocalModelActivity } : {}),
        resolveSourceIdForProvider: (provider, providerId) =>
          resolveSourceIdForProvider(provider, providerId),
        tool,
        task,
        request,
        effectivePrompt,
        ...(context ? { context } : {}),
        ...(guardedMaxTurns !== undefined ? { effectiveMaxTurns: guardedMaxTurns } : {}),
        ...(guardedMaxToolOutputChars !== undefined ? { maxToolOutputChars: guardedMaxToolOutputChars } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        fallbackOn,
        pinnedMode,
        noInternalFailover,
        explicitSingleTarget,
        explicitLock,
        cliSingleLock,
        controller,
        decision: decision as unknown as DecisionLike,
        activityId,
        beginTelemetry,
        touchProgress: () => touchProgress(),
        candidateWindow,
        buildErrorDetails,
        contextTooLargeError,
        throwPinnedNoFailover: (error, nodeKey, kind, overrideRetryAfterSec, overrideCode, extraDetails) =>
          throwPinnedNoFailover({
            store: this.store,
            log: (id, line) => this.log(id, line),
            ...(this.telemetry ? { telemetry: this.telemetry } : {}),
            taskId: task.taskId,
            activityId,
            now: () => this.now(),
            buildErrorDetails,
            error,
            nodeKey,
            kind,
            ...(overrideRetryAfterSec !== undefined ? { overrideRetryAfterSec } : {}),
            ...(overrideCode !== undefined ? { overrideCode } : {}),
            ...(extraDetails !== undefined ? { extraDetails } : {}),
          }),
        recordFailureCooldown: (key, kind, overrideRetryAfterSec, providerScopeId) =>
          applyFailureCooldown({
            store: this.store,
            failureStreaks: this.failureStreaks,
            now: () => this.now(),
            taskId: task.taskId,
            getLastError: () => loop.lastError,
            key,
            kind,
            ...(overrideRetryAfterSec !== undefined ? { overrideRetryAfterSec } : {}),
            ...(providerScopeId !== undefined ? { providerScopeId } : {}),
          }),
        loop,
        isWriteTask,
        ...(inflightKey !== undefined ? { inflightKey } : {}),
        allowedPaths: trackedAllowedPaths,
        ...(webBridge ? { webBridge } : {}),
      };

      return executeCandidateLoop({
        shared,
        candidates,
        target,
        ...(effectiveDeadlineMs !== undefined ? { effectiveDeadlineMs } : {}),
        initialNow,
        findDecisionProvider: (providers, providerId) => findDecisionProvider(providers, providerId),
        getRoutingModels: (nowMs) =>
          getWorkbuddyRoutingModels(this.workbuddyModelsBySource, this.workbuddyModels, nowMs),
        getDriver: (sourceId) => resolveWorkbuddyDriver(this.quota, sourceId),
        runWorkbuddyCli: runWorkbuddyCliCandidate,
        runQoderTrae: runQoderTraeCandidate,
        runIde: runIdeCandidate,
        runApi: runApiCandidate,
      });
    };

    try {
      armWatchdogs();
      this.demiurgeScheduler.start(sessionKey, task.taskId);
      taskTracked = true;
      const allowedPaths = Array.isArray(request.allowedPaths)
        ? request.allowedPaths.filter((p): p is string => typeof p === 'string' && p.trim() !== '')
        : [];
      if (allowedPaths.length > 0) {
        const lockCwd = request.cwd || '';
        inflightKey = `${sessionKey}|${lockCwd.toLowerCase()}|${[...allowedPaths].sort().join(',')}`;
        const holderTaskId = this.inflightTargets.get(inflightKey);
        if (holderTaskId && holderTaskId !== task.taskId) {
          throw new TaskManagerError(
            'DUPLICATE_INFLIGHT',
            `Same session/workspace target already has an in-flight task (${holderTaskId}).`,
            {
              status: 409,
              details: {
                holderTaskId,
                allowedPaths,
                hint: 'Wait for the in-flight task or abort_subagent before re-dispatching the same target.',
              },
            },
          );
        }
        const dirty = this.dirtyTargets.get(inflightKey);
        if (dirty && request.acknowledgeDirty !== true) {
          throw new TaskManagerError(
            'DIRTY_PATHS_UNVERIFIED',
            `Previous task (${dirty.taskId}) on the same paths ended with unverified dirty writes.`,
            {
              status: 409,
              details: {
                holderTaskId: dirty.taskId,
                dirtyPaths: dirty.dirtyPaths,
                partialWriteState: 'dirty_unverified',
                hint: 'Verify/clean the files or pass acknowledgeDirty=true to proceed.',
              },
            },
          );
        }
        if (dirty && request.acknowledgeDirty === true) this.dirtyTargets.delete(inflightKey);
        const acquired = this.pathLock.tryAcquire(lockCwd, allowedPaths, {
          taskId: task.taskId,
          sessionId: sessionKey,
        });
        if (!acquired.ok) {
          const conflict = acquired as Extract<PathWriteLockResult, { ok: false }>;
          this.recordDemiurgeMetric('rejectedPathLocked');
          throw new TaskManagerError(
            'PATH_LOCKED',
            `Allowed paths are locked by another task: ${conflict.conflictPath}`,
            {
              status: 409,
              details: {
                conflictPath: conflict.conflictPath,
                holderTaskId: conflict.holderTaskId,
                elapsedMs: conflict.elapsedMs,
                suggestedAction: 'wait_or_disjoint_paths',
              },
            },
          );
        }
        pathLockLease = acquired.lease;
        this.inflightTargets.set(inflightKey, task.taskId);
        trackedAllowedPaths = allowedPaths;
        if (request.cwd) {
          allowedPathsBaseline = captureAllowedPathsBaseline(request.cwd, allowedPaths);
        }
      }
      const result =
        request.cwd && !pathLockLease
          ? await this.lock.withLock(request.cwd, runBody, { signal: controller.signal })
          : await runBody();

      finalizeRunSuccess({
        result,
        store: this.store,
        ...(this.telemetry ? { telemetry: this.telemetry } : {}),
        ...(this.analytics ? { analytics: this.analytics } : {}),
        ...(this.onDeepseekUsage ? { onDeepseekUsage: this.onDeepseekUsage } : {}),
        failureStreaks: this.failureStreaks,
        patchTask: (taskId, patch) => this.patchTask(taskId, patch),
        now: () => this.now(),
        task,
        loop,
        activityId,
      });

      if (inflightKey) this.dirtyTargets.delete(inflightKey);
      if (demiurgeMode) this.demiurgeScheduler.recordOutcome(sessionKey, true);
      if (this.routerMemory?.isAvailable()) {
        const chosenProvider =
          initialConfigs.providers.providers.find((p) => p.id === (loop.chosenProviderId ?? result.provider)) ??
          plan.candidates[0]?.provider;
        const chosenModel =
          chosenProvider?.models?.find((m) => m.id === (loop.chosenModelId ?? result.model)) ??
          plan.candidates[0]?.model;
        if (chosenProvider && chosenModel) {
          this.routerMemory.onRunCompleted({
            runId: task.taskId,
            sessionId: sessionKey,
            provider: chosenProvider,
            model: chosenModel,
            toolName: tool,
            prompt: effectivePrompt,
            readOnly: !isWriteTask,
            ...(trackedAllowedPaths.length ? { allowedPaths: trackedAllowedPaths } : {}),
            ...(request.thinking_level ? { thinkingLevel: request.thinking_level } : {}),
            inputTokens: loop.initialInputTokens || estimatedTokens,
            peakContextTokens: loop.peakContextTokens || loop.lastUsage?.input || estimatedTokens,
            totalInputTokens: loop.lastUsage?.input || estimatedTokens,
            totalOutputTokens: loop.lastUsage?.output || 0,
            cachedInputTokens: loop.lastUsage?.cached || 0,
            turnsUsed: loop.turnsUsed || 1,
            ...(effectiveMaxTurns !== undefined ? { maxTurnsBudget: effectiveMaxTurns } : {}),
            toolCalls: loop.toolCallsCount || 0,
            toolErrorCount: loop.toolErrorCount || 0,
            toolSchemaErrorCount: loop.toolSchemaErrorCount || 0,
            emptySearchCount: loop.emptySearchCount || 0,
            repeatedCallCount: loop.repeatedCallCount || 0,
            compactionCount: loop.compactionCount || 0,
            toolTruncationCount: loop.toolTruncationCount || 0,
            ok: true,
            outputText: result.text,
            modifiedFilesCount: loop.modifiedFilesCount || 0,
            allModifiedWithinScope: true,
            ...(loop.lastCostUsd !== undefined ? { estimatedCostUsd: loop.lastCostUsd } : {}),
            latencyMs: Math.max(0, this.now() - initialNow),
            providersForCard: initialConfigs.providers.providers,
            disabledProviders: initialState.disabledProviders,
            modeLabel: architecturePolicy.mode,
          });
        }
      }
      return result;
    } catch (error) {
      if (this.routerMemory?.isAvailable()) {
        const failedProvider =
          initialConfigs.providers.providers.find((p) => p.id === loop.chosenProviderId) ??
          plan.candidates[0]?.provider;
        const failedModel =
          failedProvider?.models?.find((m) => m.id === loop.chosenModelId) ??
          plan.candidates[0]?.model;
        if (failedProvider && failedModel) {
          this.routerMemory.onRunCompleted({
            runId: task.taskId,
            sessionId: sessionKey,
            provider: failedProvider,
            model: failedModel,
            toolName: tool,
            prompt: effectivePrompt,
            readOnly: !isWriteTask,
            ...(trackedAllowedPaths.length ? { allowedPaths: trackedAllowedPaths } : {}),
            ...(request.thinking_level ? { thinkingLevel: request.thinking_level } : {}),
            inputTokens: loop.initialInputTokens || estimatedTokens,
            peakContextTokens: loop.peakContextTokens || loop.lastUsage?.input || estimatedTokens,
            totalInputTokens: loop.lastUsage?.input || estimatedTokens,
            totalOutputTokens: loop.lastUsage?.output || 0,
            cachedInputTokens: loop.lastUsage?.cached || 0,
            turnsUsed: loop.turnsUsed || 1,
            toolCalls: loop.toolCallsCount || 0,
            toolErrorCount: loop.toolErrorCount || 0,
            toolSchemaErrorCount: loop.toolSchemaErrorCount || 0,
            emptySearchCount: loop.emptySearchCount || 0,
            repeatedCallCount: loop.repeatedCallCount || 0,
            compactionCount: loop.compactionCount || 0,
            toolTruncationCount: loop.toolTruncationCount || 0,
            ok: false,
            aborted: controller.signal.aborted,
            error,
            latencyMs: Math.max(0, this.now() - initialNow),
            providersForCard: initialConfigs.providers.providers,
            disabledProviders: initialState.disabledProviders,
            modeLabel: architecturePolicy.mode,
          });
        }
      }
      finalizeRunFailure({
        error,
        store: this.store,
        ...(this.telemetry ? { telemetry: this.telemetry } : {}),
        task,
        patchTask: (taskId, patch) => this.patchTask(taskId, patch),
        log: (taskId, line) => this.log(taskId, line),
        now: () => this.now(),
        aborted: controller.signal.aborted,
        ...(watchdogReason !== undefined ? { watchdogReason } : {}),
        ...(effectiveDeadlineMs !== undefined ? { effectiveDeadlineMs } : {}),
        ...(effectiveStallTimeoutMs !== undefined ? { effectiveStallTimeoutMs } : {}),
        ...(allowedPathsBaseline ? { allowedPathsBaseline } : {}),
        trackedAllowedPaths,
        ...(request.cwd ? { requestCwd: request.cwd } : {}),
        ...(pathLockLease ? { pathLockLease } : {}),
        ...(inflightKey !== undefined ? { inflightKey } : {}),
        dirtyTargets: this.dirtyTargets,
        activityStarted,
        activityId,
        ...(loop.lastUsage ? { lastUsage: loop.lastUsage } : {}),
        ...(loop.chosenContextWindow !== undefined ? { chosenContextWindow: loop.chosenContextWindow } : {}),
        ...(loop.lastFailedKey !== undefined ? { lastFailedKey: loop.lastFailedKey } : {}),
        demiurgeMode,
        sessionKey,
        recordDemiurgeFailure: (sessionId) => this.recordDemiurgeFailure(sessionId),
        recordDemiurgeMetric: (metric, delta) => this.recordDemiurgeMetric(metric, delta),
        buildErrorDetails,
      });
    } finally {
      watchdogsArmed = false;
      if (deadlineTimer) clearTimeout(deadlineTimer);
      if (stallTimer) clearTimeout(stallTimer);
      pathLockLease?.release();
      if (inflightKey && this.inflightTargets.get(inflightKey) === task.taskId) {
        this.inflightTargets.delete(inflightKey);
      }
      if (taskTracked) this.demiurgeScheduler.finish(sessionKey, task.taskId);
      externalSignal?.removeEventListener('abort', onExternalAbort);
      this.controllers.delete(task.taskId);
    }
  }

  runOffload(request: OffloadRequest): Promise<TaskResult> {
    return this.run('offload_fast_task', request);
  }

  runDelegate(request: DelegateRequest): Promise<TaskResult> {
    return this.run('delegate_heavy_subagent', request);
  }

  private resolveResumeTarget(
    task: TaskSnapshot,
  ): { ok: true; sessionId: string } | { ok: false; reason: string } {
    return resolveResumeTargetForTask(this.store, task);
  }

  getTaskDetail(taskId: string): TaskDetailView | undefined {
    return buildTaskDetailView({
      store: this.store,
      taskId,
      now: () => this.now(),
      isActive: (id) => this.controllers.has(id),
    });
  }

  async sendTaskMessage(
    taskId: string,
    rawMessage: string,
    options: { wait?: boolean } = {},
  ): Promise<TaskSendMessageResult> {
    return sendTaskMessageImpl({
      store: this.store,
      taskId,
      rawMessage,
      options,
      now: () => this.now(),
      isActive: (id) => this.controllers.has(id),
      patchTask: (id, patch) => this.patchTask(id, patch),
      runTask: (tool, request) => this.run(tool, request),
      getDetail: (id) => this.getTaskDetail(id),
    });
  }

  abortTask(taskId: string): { ok: boolean; taskId: string; status: string } {
    const controller = this.controllers.get(taskId);
    const task = this.store.getState().tasks.find((t) => t.taskId === taskId);
    if (!task) return { ok: false, taskId, status: 'unknown' };
    if (controller) {
      // Update the snapshot synchronously first so immediate reads never see 'running'.
      this.markAborted(taskId);
      controller.abort();
      return { ok: true, taskId, status: 'aborted' };
    }
    return { ok: false, taskId, status: task.status };
  }

  abortAll(): void {
    for (const [taskId, controller] of this.controllers) {
      this.markAborted(taskId);
      controller.abort();
    }
    this.controllers.clear();
  }
}
