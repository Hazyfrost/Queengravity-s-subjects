/**
 * RouterMemoryMiddleware: unified non-invasive facade mounting Telemetry,
 * SQLite Dual-Layer Memory, L2 Capability Circuit Breaker, Dynamic Weighting,
 * Context Budget Guard, Pitfall Extraction, and Routing Card Materialization
 * onto Subject Harness (`TaskManager`, `routingPlan`, `WorkerPool`, `PreInvocation`).
 */
import { createHash, randomUUID } from 'node:crypto';
import type { ProviderConfig, ProviderModelSpec } from '../types';
import { classifyTaskProfile, type TaskType } from '../routing/taskClassifier';
import { openRouterMemoryDb, type SqliteDbHandle } from './sqliteAdapter';
import { classifyRunFault } from './faultTaxonomy';
import { resolveEffectiveBilling, resolveEffectiveBillingTag } from './billingResolver';
import { evaluateContextBudget } from './contextBudgetGuard';
import { extractRetrievalAnchors, scoreRunImmediately } from './qualityScorer';
import {
  applyDelayedQualityDelta,
  computeConfigFingerprint,
  createDefaultProfile,
  getTotalSamplesForTask,
  listAllProfiles,
  loadProfile,
  updateProfileEma,
} from './profileUpdater';
import { CapabilityCircuitBreaker } from './capabilityCircuit';
import { EmaUcbPolicy, LinUcbPolicy, type WeightPolicy } from './weightPolicy';
import { decayExpiredPitfalls, extractOrUpdatePitfall, listActivePitfalls } from './pitfallExtractor';
import { renderRoutingCard, writeRoutingCardCacheAtomic } from './routingCard';
import {
  DEFAULT_ROUTER_MEMORY_CONFIG,
  type ContextBudgetDecision,
  type PolicyScoreResult,
  type RouterMemoryConfig,
  type RouterTaskComplexity,
  type RouterTaskType,
  type RouterWeightStrategy,
  type RoutingCardPayload,
  type RoutingDecisionRecord,
  type RoutingFeatureContext,
  type RunOutcomeKind,
  type RunTelemetryRecord,
} from './types';

const REWORK_WINDOW_MS = 5 * 60 * 1000;   // 5 minutes
const CITATION_WINDOW_MS = 10 * 60 * 1000; // 10 minutes

export function mapClassifierTaskType(raw: TaskType | string | undefined, readOnly?: boolean): RouterTaskType {
  switch (raw) {
    case 'coding':
      return 'coding';
    case 'debug_refactor':
      return 'refactoring';
    case 'read_summarize':
      return readOnly ? 'retrieval' : 'analysis';
    case 'reasoning':
      return 'reasoning';
    case 'web_research':
      return 'web_research';
    case 'retrieval':
    case 'refactoring':
    case 'analysis':
      return raw;
    default:
      return readOnly ? 'retrieval' : 'general';
  }
}

export function computePromptFingerprint(
  prompt: string,
  allowedPaths?: string[],
): string {
  const pathKey = Array.isArray(allowedPaths) && allowedPaths.length > 0
    ? [...allowedPaths].sort().join(',')
    : '';
  const normPrompt = (prompt || '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 160);
  return createHash('sha256').update(`${pathKey}|${normPrompt}`).digest('hex').slice(0, 12);
}

export interface RouterMemoryMiddlewareOptions {
  hubDir: string;
  dbPathOverride?: string;
  config?: Partial<RouterMemoryConfig>;
  now?: () => number;
}

export interface RecordRunCompletionInput {
  runId?: string;
  traceId?: string;
  sessionId: string;
  provider: ProviderConfig;
  model: ProviderModelSpec;
  toolName: string;
  prompt: string;
  readOnly?: boolean;
  allowedPaths?: string[];
  thinkingLevel?: string;
  inputTokens: number;
  peakContextTokens?: number;
  totalInputTokens?: number;
  totalOutputTokens?: number;
  cachedInputTokens?: number;
  turnsUsed?: number;
  maxTurnsBudget?: number;
  toolCalls?: number;
  toolErrorCount?: number;
  toolSchemaErrorCount?: number;
  emptySearchCount?: number;
  repeatedCallCount?: number;
  compactionCount?: number;
  toolTruncationCount?: number;
  ok: boolean;
  aborted?: boolean;
  error?: unknown;
  outputText?: string;
  modifiedFilesCount?: number;
  allModifiedWithinScope?: boolean;
  verifyStatus?: 'passed' | 'failed' | 'skipped' | null;
  estimatedCostUsd?: number;
  latencyMs: number;
  providersForCard?: ProviderConfig[];
  disabledProviders?: string[];
  modeLabel?: string;
}

interface PendingRetrievalAnchor {
  runId: string;
  subagentId: string;
  taskType: RouterTaskType;
  sessionId: string;
  anchors: string[];
  createdAtMs: number;
  credited: boolean;
}

export class RouterMemoryMiddleware {
  private readonly db: SqliteDbHandle | null;
  private readonly dbInitError?: string;
  private readonly hubDir: string;
  private readonly config: RouterMemoryConfig;
  private readonly now: () => number;
  private readonly circuit: CapabilityCircuitBreaker | null;
  private readonly policy: WeightPolicy;
  private readonly recentRetrievals: PendingRetrievalAnchor[] = [];
  private lastCardWriteAtMs = 0;

  constructor(options: RouterMemoryMiddlewareOptions) {
    this.hubDir = options.hubDir;
    this.now = options.now ?? Date.now;
    this.config = { ...DEFAULT_ROUTER_MEMORY_CONFIG, ...(options.config ?? {}) };
    const opened = openRouterMemoryDb(options.hubDir, {
      ...(options.dbPathOverride ? { dbPathOverride: options.dbPathOverride } : {}),
      nowMs: this.now(),
    });
    this.db = opened.db;
    this.dbInitError = opened.error;
    this.circuit = this.db ? new CapabilityCircuitBreaker(this.db) : null;
    this.policy = this.config.policy === 'linucb_v1' ? new LinUcbPolicy() : new EmaUcbPolicy();
  }

  isAvailable(): boolean {
    return this.config.enabled && this.db !== null;
  }

  getConfig(): RouterMemoryConfig {
    return { ...this.config };
  }

  close(): void {
    try {
      this.db?.close();
    } catch {
      /* ignore close errors */
    }
  }

  /** Score a candidate node using EMA/Bandit + real billing + latency + L2 circuit. */
  scoreCandidate(input: {
    provider: ProviderConfig;
    model: ProviderModelSpec;
    taskType: RouterTaskType;
    complexity?: RouterTaskComplexity;
    estInputTokens: number;
    fileCount?: number;
    isWriteTask?: boolean;
    requiresWeb?: boolean;
    strategy?: RouterWeightStrategy;
    cacheHitRate?: number;
    quotaBurnPressure?: number;
  }): PolicyScoreResult | null {
    if (!this.isAvailable() || !this.db || !this.circuit) return null;
    const nowMs = this.now();
    const subagentId = `${input.provider.id}:${input.model.id}`;
    const existing = loadProfile(this.db, subagentId, input.taskType);
    const profile =
      existing ??
      createDefaultProfile(subagentId, input.taskType, input.provider.id, input.model.id, 'default', nowMs);
    const circuitState = this.circuit.evaluate(subagentId, input.taskType, nowMs);
    const billing = resolveEffectiveBilling({
      provider: input.provider,
      model: input.model,
      taskType: input.taskType,
      estInputTokens: input.estInputTokens,
      expansionRatio: profile.expansionEma,
      ...(input.cacheHitRate !== undefined ? { cacheHitRate: input.cacheHitRate } : {}),
      ...(input.quotaBurnPressure !== undefined ? { quotaBurnPressure: input.quotaBurnPressure } : {}),
    });
    const ctx: RoutingFeatureContext = {
      taskType: input.taskType,
      complexity: input.complexity ?? 'medium',
      estInputTokens: input.estInputTokens,
      fileCount: input.fileCount ?? 0,
      isWriteTask: input.isWriteTask === true,
      requiresWeb: input.requiresWeb === true,
      strategy: input.strategy ?? 'balanced',
    };
    const totalTaskSamples = getTotalSamplesForTask(this.db, input.taskType);
    return this.policy.score(
      ctx,
      profile,
      Number(input.model.context_window) || 0,
      billing,
      circuitState,
      { totalTaskSamples, nowMs },
    );
  }

  /** Pre-dispatch Context Budget Guard using historical expansion EMA & p90. */
  evaluatePreDispatch(input: {
    provider: ProviderConfig;
    model: ProviderModelSpec;
    taskType: RouterTaskType;
    estInputTokens: number;
    policyMaxTurnsCap?: number;
    largerAlternativeHint?: { subagentId: string; safeInputTokens: number };
  }): ContextBudgetDecision {
    const subagentId = `${input.provider.id}:${input.model.id}`;
    const profile = this.db ? loadProfile(this.db, subagentId, input.taskType) : null;
    const decision = evaluateContextBudget({
      subagentId,
      taskType: input.taskType,
      driver: input.provider.driver,
      estInputTokens: input.estInputTokens,
      contextLimit: Number(input.model.context_window) || 0,
      ...(profile ? { expansionEma: profile.expansionEma, expansionP90Est: profile.expansionP90Est } : {}),
      ...(input.policyMaxTurnsCap !== undefined ? { policyMaxTurnsCap: input.policyMaxTurnsCap } : {}),
      safeContextRatio: this.config.safeContextRatio,
      clampContextRatio: this.config.clampContextRatio,
      ...(input.largerAlternativeHint ? { largerAlternativeHint: input.largerAlternativeHint } : {}),
    });

    if (this.config.precheckGuardMode === 'off' && decision.action === 'reject_budget') {
      return { ...decision, action: 'allow_clamped', maxTurnsBudget: Math.min(6, input.policyMaxTurnsCap ?? 6) };
    }
    if (this.config.precheckGuardMode === 'warn' && decision.action === 'reject_budget') {
      return { ...decision, action: 'allow_clamped', maxTurnsBudget: Math.min(5, input.policyMaxTurnsCap ?? 5) };
    }
    return decision;
  }

  /** Check whether a new prompt/paths cites anchors from a recent retrieval run in the same session. */
  observeMainAgentFollowUp(sessionId: string, prompt: string, allowedPaths?: string[]): void {
    if (!this.isAvailable() || !this.db || !sessionId) return;
    const nowMs = this.now();
    // Prune expired entries
    while (this.recentRetrievals.length > 0 && nowMs - this.recentRetrievals[0].createdAtMs > CITATION_WINDOW_MS) {
      this.recentRetrievals.shift();
    }
    const haystack = `${prompt || ''} ${(allowedPaths || []).join(' ')}`.toLowerCase();
    if (!haystack.trim()) return;
    for (const item of this.recentRetrievals) {
      if (item.credited || item.sessionId !== sessionId) continue;
      if (item.anchors.some((anchor) => haystack.includes(anchor))) {
        item.credited = true;
        try {
          this.db.transaction(() => {
            this.db!.prepare('UPDATE subagent_runs SET retrieval_cited = 1 WHERE run_id = ?').run(item.runId);
            applyDelayedQualityDelta(this.db!, item.subagentId, item.taskType, 0.15, this.config.emaAlpha, nowMs);
          });
        } catch {
          /* best-effort delayed signal */
        }
      }
    }
  }

  /** Record routing decision for Phase 3 offline IPS/Bandit replay. */
  recordRoutingDecision(rec: Omit<RoutingDecisionRecord, 'decisionId' | 'createdAtMs'>): void {
    if (!this.isAvailable() || !this.db) return;
    try {
      this.db
        .prepare(
          `INSERT INTO routing_decisions (
            decision_id, run_id, session_id, task_type, est_input_tokens, policy_name,
            selected_subagent_id, selected_weight, propensity_score,
            candidates_snapshot_json, budget_guard_action, created_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          `dec-${randomUUID().slice(0, 10)}`,
          rec.runId ?? null,
          rec.sessionId,
          rec.taskType,
          rec.estInputTokens,
          rec.policyName,
          rec.selectedSubagentId,
          rec.selectedWeight,
          rec.propensityScore,
          rec.candidatesSnapshotJson.slice(0, 2048),
          rec.budgetGuardAction,
          this.now(),
        );
    } catch {
      /* never break dispatch on audit log write failure */
    }
  }

  /** Complete a subagent run: persist telemetry, update EMA profile, L2 circuit, pitfalls, and card cache. */
  onRunCompleted(input: RecordRunCompletionInput): RunTelemetryRecord | null {
    if (!this.isAvailable() || !this.db || !this.circuit) return null;
    const nowMs = this.now();
    const profile = classifyTaskProfile({
      prompt: input.prompt,
      readOnly: input.readOnly === true,
      ...(input.allowedPaths ? { allowedPaths: input.allowedPaths } : {}),
      toolName: input.toolName,
    });
    const taskType = mapClassifierTaskType(profile.taskType, input.readOnly);
    const subagentId = `${input.provider.id}:${input.model.id}`;
    const contextLimit = Math.max(0, Number(input.model.context_window) || 0);
    const inputTokens = Math.max(1, Math.floor(input.inputTokens || 1));
    const peakContextTokens = Math.max(inputTokens, Math.floor(input.peakContextTokens || inputTokens));
    const expansionRatio = Math.round(Math.max(1.0, peakContextTokens / inputTokens) * 1000) / 1000;
    const peakUtilization = contextLimit > 0 ? Math.round((peakContextTokens / contextLimit) * 1000) / 1000 : 0;
    const promptFingerprint = computePromptFingerprint(input.prompt, input.allowedPaths);

    let faultLayer: RunTelemetryRecord['faultLayer'] = null;
    let errorType: RunTelemetryRecord['errorType'] = null;
    let errorFingerprint: string | undefined;
    let errorMessageRedacted: string | undefined;
    let outcome: RunOutcomeKind = 'success';

    if (!input.ok) {
      const classified = classifyRunFault(input.error, {
        aborted: input.aborted === true,
        verifyFailed: input.verifyStatus === 'failed',
        repeatedCallLoop: (input.repeatedCallCount ?? 0) >= 3,
        toolSchemaErrors: input.toolSchemaErrorCount ?? 0,
      });
      faultLayer = classified.faultLayer;
      errorType = classified.errorType;
      errorFingerprint = classified.errorFingerprint;
      const rawMsg =
        input.error instanceof Error ? input.error.message : typeof input.error === 'string' ? input.error : '';
      errorMessageRedacted = rawMsg.slice(0, 300);
      outcome =
        errorType === 'context_overflow'
          ? 'overflow'
          : errorType === 'user_aborted'
            ? 'aborted'
            : errorType === 'precheck_rejected_budget'
              ? 'rejected_budget'
              : 'failed';
    } else if (input.verifyStatus === 'failed') {
      faultLayer = 'capability_failure';
      errorType = 'verify_failed';
      outcome = 'partial';
    }

    const billingTag = resolveEffectiveBillingTag(input.provider, input.model);
    const billingInfo = resolveEffectiveBilling({
      provider: input.provider,
      model: input.model,
      taskType,
      estInputTokens: inputTokens,
      expansionRatio,
    });
    const estimatedCostUsd =
      typeof input.estimatedCostUsd === 'number' && Number.isFinite(input.estimatedCostUsd)
        ? input.estimatedCostUsd
        : billingInfo.estimatedRunCostUsd;

    const record: RunTelemetryRecord = {
      runId: input.runId || `run-${randomUUID().slice(0, 12)}`,
      ...(input.traceId ? { traceId: input.traceId } : {}),
      sessionId: input.sessionId || 'default',
      subagentId,
      providerId: input.provider.id,
      modelId: input.model.id,
      driver: input.provider.driver,
      toolName: input.toolName,
      taskType,
      complexity: profile.complexity,
      promptFingerprint,
      billingTagSnapshot: billingTag,
      inputTokens,
      peakContextTokens,
      totalInputTokens: Math.max(inputTokens, Math.floor(input.totalInputTokens || peakContextTokens)),
      totalOutputTokens: Math.max(0, Math.floor(input.totalOutputTokens || 0)),
      cachedInputTokens: Math.max(0, Math.floor(input.cachedInputTokens || 0)),
      contextLimit,
      expansionRatio,
      peakUtilization,
      turnsUsed: Math.max(1, Math.floor(input.turnsUsed || 1)),
      ...(input.maxTurnsBudget !== undefined ? { maxTurnsBudget: input.maxTurnsBudget } : {}),
      toolCalls: Math.max(0, Math.floor(input.toolCalls || 0)),
      toolErrorCount: Math.max(0, Math.floor(input.toolErrorCount || 0)),
      toolSchemaErrorCount: Math.max(0, Math.floor(input.toolSchemaErrorCount || 0)),
      emptySearchCount: Math.max(0, Math.floor(input.emptySearchCount || 0)),
      repeatedCallCount: Math.max(0, Math.floor(input.repeatedCallCount || 0)),
      compactionCount: Math.max(0, Math.floor(input.compactionCount || 0)),
      toolTruncationCount: Math.max(0, Math.floor(input.toolTruncationCount || 0)),
      outcome,
      faultLayer,
      errorType,
      ...(errorFingerprint ? { errorFingerprint } : {}),
      ...(errorMessageRedacted ? { errorMessageRedacted } : {}),
      qualityScore: null,
      verifyStatus: input.verifyStatus ?? null,
      estimatedCostUsd,
      latencyMs: Math.max(0, Math.floor(input.latencyMs || 0)),
      createdAtMs: nowMs,
    };

    const scored = scoreRunImmediately({
      run: record,
      outputText: input.outputText,
      modifiedFilesCount: input.modifiedFilesCount,
      allowedPathsProvided: Boolean(input.allowedPaths && input.allowedPaths.length > 0),
      allModifiedWithinScope: input.allModifiedWithinScope,
    });
    record.qualityScore = scored.score;
    record.qualitySignals = scored.signals;

    const cfgFp = computeConfigFingerprint({
      providerId: input.provider.id,
      modelId: input.model.id,
      thinkingLevel: input.thinkingLevel,
      baseUrl: input.provider.base_url,
    });

    try {
      this.db.transaction(() => {
        // Delayed rework detection: if this is a write task repeating the same prompt_fingerprint within 5 min
        if (!input.readOnly && promptFingerprint) {
          const prevRow = this.db!
            .prepare(
              `SELECT run_id, subagent_id, task_type FROM subagent_runs
               WHERE session_id = ? AND prompt_fingerprint = ? AND rework_detected = 0
                 AND outcome = 'success' AND created_at_ms >= ?
               ORDER BY created_at_ms DESC LIMIT 1`,
            )
            .get(record.sessionId, promptFingerprint, nowMs - REWORK_WINDOW_MS);
          if (prevRow && typeof prevRow.run_id === 'string') {
            this.db!.prepare('UPDATE subagent_runs SET rework_detected = 1 WHERE run_id = ?').run(prevRow.run_id);
            applyDelayedQualityDelta(
              this.db!,
              String(prevRow.subagent_id),
              String(prevRow.task_type) as RouterTaskType,
              -0.25,
              this.config.emaAlpha,
              nowMs,
            );
          }
        }

        this.db!
          .prepare(
            `INSERT INTO subagent_runs (
              run_id, trace_id, session_id, subagent_id, provider_id, model_id, driver,
              tool_name, task_type, complexity, prompt_fingerprint, billing_tag_snapshot,
              input_tokens, peak_context_tokens, total_input_tokens, total_output_tokens,
              cached_input_tokens, context_limit, expansion_ratio, peak_utilization,
              turns_used, max_turns_budget, tool_calls, tool_error_count, tool_schema_error_count,
              empty_search_count, repeated_call_count, compaction_count, tool_truncation_count,
              outcome, fault_layer, error_type, error_fingerprint, error_message_redacted,
              quality_score, quality_signals_json, verify_status, estimated_cost_usd, latency_ms, created_at_ms
            ) VALUES (
              ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
              ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            )`,
          )
          .run(
            record.runId,
            record.traceId ?? null,
            record.sessionId,
            record.subagentId,
            record.providerId,
            record.modelId,
            record.driver,
            record.toolName,
            record.taskType,
            record.complexity,
            record.promptFingerprint ?? null,
            record.billingTagSnapshot,
            record.inputTokens,
            record.peakContextTokens,
            record.totalInputTokens,
            record.totalOutputTokens,
            record.cachedInputTokens,
            record.contextLimit,
            record.expansionRatio,
            record.peakUtilization,
            record.turnsUsed,
            record.maxTurnsBudget ?? null,
            record.toolCalls,
            record.toolErrorCount,
            record.toolSchemaErrorCount,
            record.emptySearchCount,
            record.repeatedCallCount,
            record.compactionCount,
            record.toolTruncationCount,
            record.outcome,
            record.faultLayer,
            record.errorType,
            record.errorFingerprint ?? null,
            record.errorMessageRedacted ?? null,
            record.qualityScore,
            record.qualitySignals ? JSON.stringify(record.qualitySignals) : null,
            record.verifyStatus ?? null,
            record.estimatedCostUsd,
            record.latencyMs,
            record.createdAtMs,
          );

        updateProfileEma(this.db!, record, cfgFp, this.config.emaAlpha);
        this.circuit!.recordOutcome(record.subagentId, record.taskType, record.faultLayer, record.errorType, nowMs);
        if (this.config.pitfallsEnabled) {
          extractOrUpdatePitfall(this.db!, record, nowMs);
          decayExpiredPitfalls(this.db!, nowMs);
        }
      });

      this.policy.onOutcome?.(
        {
          taskType,
          complexity: profile.complexity,
          estInputTokens: inputTokens,
          fileCount: input.allowedPaths?.length ?? 0,
          isWriteTask: !input.readOnly,
          requiresWeb: false,
          strategy: 'balanced',
        },
        record,
      );

      // Register retrieval anchors for delayed citation detection
      if (input.ok && (taskType === 'retrieval' || taskType === 'analysis') && input.outputText) {
        const anchors = extractRetrievalAnchors(input.outputText);
        if (anchors.length > 0) {
          this.recentRetrievals.push({
            runId: record.runId,
            subagentId: record.subagentId,
            taskType,
            sessionId: record.sessionId,
            anchors,
            createdAtMs: nowMs,
            credited: false,
          });
          if (this.recentRetrievals.length > 32) this.recentRetrievals.shift();
        }
      }

      // Debounced (2s) atomic refresh of routing-card-cache.json
      if (input.providersForCard && nowMs - this.lastCardWriteAtMs >= 2000) {
        this.refreshRoutingCardCache({
          providers: input.providersForCard,
          disabledProviders: input.disabledProviders,
          modeLabel: input.modeLabel,
        });
      }
    } catch {
      /* telemetry / memory persistence failure must never break subagent task return */
    }

    return record;
  }

  refreshRoutingCardCache(input: {
    providers: ProviderConfig[];
    disabledProviders?: string[];
    modeLabel?: string;
    authAlerts?: string[];
  }): RoutingCardPayload | null {
    if (!this.isAvailable() || !this.db || !this.circuit) return null;
    const nowMs = this.now();
    const card = renderRoutingCard({
      db: this.db,
      providers: input.providers,
      disabledProviders: input.disabledProviders,
      modeLabel: input.modeLabel,
      openCircuits: this.circuit.listOpenOrHalfOpen(nowMs),
      ...(input.authAlerts ? { authAlerts: input.authAlerts } : {}),
      nowMs,
    });
    writeRoutingCardCacheAtomic(this.hubDir, card);
    this.lastCardWriteAtMs = nowMs;
    return card;
  }

  getSnapshot(input?: { providers?: ProviderConfig[]; disabledProviders?: string[]; modeLabel?: string }): {
    available: boolean;
    error?: string;
    config: RouterMemoryConfig;
    profilesCount: number;
    profiles: ReturnType<typeof listAllProfiles>;
    activePitfalls: ReturnType<typeof listActivePitfalls>;
    openCircuits: ReturnType<CapabilityCircuitBreaker['listOpenOrHalfOpen']>;
    routingCard: RoutingCardPayload | null;
  } {
    if (!this.db || !this.circuit) {
      return {
        available: false,
        ...(this.dbInitError ? { error: this.dbInitError } : {}),
        config: this.getConfig(),
        profilesCount: 0,
        profiles: [],
        activePitfalls: [],
        openCircuits: [],
        routingCard: null,
      };
    }
    const nowMs = this.now();
    const profiles = listAllProfiles(this.db);
    const activePitfalls = listActivePitfalls(this.db);
    const openCircuits = this.circuit.listOpenOrHalfOpen(nowMs);
    const routingCard =
      input?.providers && input.providers.length > 0
        ? renderRoutingCard({
            db: this.db,
            providers: input.providers,
            disabledProviders: input.disabledProviders,
            modeLabel: input.modeLabel,
            openCircuits,
            nowMs,
          })
        : null;
    return {
      available: true,
      config: this.getConfig(),
      profilesCount: profiles.length,
      profiles: profiles.slice(0, 50),
      activePitfalls,
      openCircuits,
      routingCard,
    };
  }

  resetSubagent(subagentId?: string): void {
    if (!this.db || !this.circuit) return;
    this.db.transaction(() => {
      if (!subagentId) {
        this.db!.prepare('DELETE FROM subagent_profiles').run();
        this.db!.prepare('DELETE FROM subagent_pitfalls').run();
        this.circuit!.reset();
      } else {
        this.db!.prepare('DELETE FROM subagent_profiles WHERE subagent_id = ?').run(subagentId);
        this.db!.prepare('DELETE FROM subagent_pitfalls WHERE subagent_id = ?').run(subagentId);
        this.circuit!.reset(subagentId);
      }
    });
  }

  pruneOldRuns(): number {
    if (!this.db) return 0;
    const cutoff = this.now() - this.config.retentionDays * 24 * 60 * 60 * 1000;
    const res = this.db.prepare('DELETE FROM subagent_runs WHERE created_at_ms < ?').run(cutoff);
    return Number(res.changes) || 0;
  }
}
