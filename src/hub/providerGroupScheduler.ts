/**
 * REQ-054 — single Hub-wide ProviderGroupScheduler.
 *
 * Owns the sole long-lived ProviderGroupManager (health, in-flight counts, round-robin
 * cursor, autoBalance) and runs on-demand group dispatch jobs through TaskManager with
 * pinned single-provider execution + no internal failover.
 *
 * Zero idle polling (REQ-007): no setInterval; progress is event-driven and projected via
 * HubPublicSnapshot.providerGroupRuntime on state broadcasts.
 * Secrets: snapshots only carry ids/counts/timestamps; errors and summaries are sanitized.
 */
import { randomUUID } from 'node:crypto';
import type { HubState, GroupJobSnapshot, GroupJobStatus, ProviderEligibility, ProviderEligibilityReason, ProviderGroupRuntimeSnapshot } from './types';
import { resolveEffectiveStateForSession } from './types';
import type { HubStateStore } from './stateStore';
import type { TaskManager } from './taskManager';
import {
  ProviderGroupManager,
  evaluateGroupProviderEligibility,
  isCliSingleAccountProvider,
  isTaskAllowedForGroupScope,
  type GroupBatchResult,
  type GroupBatchTask,
  type ProviderEligibilityFacts,
  type ProviderGroupConfig,
  type ProviderGroupStatus,
} from './providerGroups';
import {
  ContractViolationError,
  resolveArchitecturePolicy,
  sanitizeContractText,
  validateTaskPacket,
  type TaskPacket,
} from './contractV1';

export type GroupTaskKind = 'readonly' | 'simple' | 'complex';

export interface GroupDispatchTaskSpec {
  id?: string;
  prompt?: string;
  /** Defaults to 'offload' (readonly) unless a packet/kind requests delegate write work. */
  mode?: 'offload' | 'delegate';
  taskKind?: GroupTaskKind;
  context?: string;
  allowedPaths?: string[];
  permission_mode?: string;
  cwd?: string;
  tier?: string;
  engine?: string;
  /** Contract v1 TaskPacket — required in BOSS mode and for Demiurge write tasks. */
  packet?: unknown;
}

export interface GroupDispatchRequest {
  groupId?: string;
  sessionId?: string;
  tasks: Array<string | GroupDispatchTaskSpec>;
  /** Default task kind for plain string tasks (defaults to 'readonly'). */
  taskKind?: GroupTaskKind;
  maxTasks?: number;
  maxWallTimeMs?: number;
  maxRetriesPerTask?: number;
  /** Reserved: on-demand precheck flag (default false; avoids burning free RPM/RPD). */
  precheck?: boolean;
}

export interface GroupDispatchStartResult {
  jobId: string;
  acceptedTasks: number;
  eligibleProviders: string[];
  skippedProviders: Array<{ id: string; reason: string }>;
}

export interface EligibleSyncResult {
  added: string[];
  skipped: Array<{ id: string; reason: string }>;
}

export interface ProviderGroupSchedulerOptions {
  store: HubStateStore;
  tasks: TaskManager;
  /** Sanitized provider check-in projection (login + quota). */
  providerCheckins?: () => Record<
    string,
    {
      loggedIn?: boolean;
      loginStatus?: string;
      quota?: { remaining?: number; total?: number; used?: number } | null;
    }
  > | undefined;
  /** Optional per-provider facts override (merged over derived facts). */
  providerFacts?: (providerId: string, state: HubState, now: number) => ProviderEligibilityFacts | undefined;
  /** Called when job/group state changes so the Hub can broadcast. */
  onChange?: () => void;
  now?: () => number;
}

export class ProviderGroupSchedulerError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: Record<string, unknown>;
  constructor(code: string, message: string, status: number, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ProviderGroupSchedulerError';
    this.code = code;
    this.status = status;
    if (details !== undefined) this.details = details;
  }
}

interface NormalizedDispatchTask {
  id: string;
  prompt: string;
  taskKind: GroupTaskKind;
  mode: 'offload' | 'delegate';
  context?: string;
  allowedPaths?: string[];
  permission_mode?: string;
  cwd?: string;
  tier?: string;
  engine?: string;
}

interface ActiveGroupJob {
  snapshot: GroupJobSnapshot;
  controller: AbortController;
  cancelRequested: boolean;
  timedOut: boolean;
  timer?: NodeJS.Timeout;
}

const MAX_GROUP_TASKS = 32;
const MAX_WALL_TIME_MS = 600_000;
const MAX_RETRIES_PER_TASK = 2;
const MAX_RECENT_JOBS = 10;
const DEFAULT_GROUP_ID = 'free-pool';

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? 'Unknown error');
  const clean = sanitizeContractText(raw)
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}\b/gi, '[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, '[REDACTED]');
  return clean.slice(0, 240);
}

function cloneJob(snapshot: GroupJobSnapshot): GroupJobSnapshot {
  return {
    ...snapshot,
    byProvider: { ...snapshot.byProvider },
    ...(snapshot.inFlightByProvider ? { inFlightByProvider: { ...snapshot.inFlightByProvider } } : {}),
  };
}

function sameGroupDefinition(a: ProviderGroupConfig, b: Partial<ProviderGroupConfig>): boolean {
  const sameStrings = (x: string[] | undefined, y: string[] | undefined): boolean => {
    const ax = Array.isArray(x) ? x : [];
    const ay = Array.isArray(y) ? y : [];
    return ax.length === ay.length && ax.every((v, i) => v === ay[i]);
  };
  return (
    a.id === (b.id ?? a.id) &&
    a.name === (b.name ?? a.name) &&
    sameStrings(a.providerIds, b.providerIds ?? a.providerIds) &&
    a.enabled === (b.enabled ?? a.enabled) &&
    a.taskScope === (b.taskScope ?? a.taskScope) &&
    a.maxConcurrencyPerProvider === (b.maxConcurrencyPerProvider ?? a.maxConcurrencyPerProvider) &&
    a.maxGroupConcurrency === (b.maxGroupConcurrency ?? a.maxGroupConcurrency) &&
    a.autoBalance === (b.autoBalance ?? a.autoBalance) &&
    sameStrings(
      a.reconnectBackoffSec?.map(String),
      (b.reconnectBackoffSec ?? a.reconnectBackoffSec)?.map(String),
    )
  );
}

function extractRetryAfterSec(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const direct = (error as { retryAfterSec?: unknown }).retryAfterSec;
  if (typeof direct === 'number' && Number.isFinite(direct) && direct > 0) return direct;
  const details = (error as { details?: Record<string, unknown> }).details;
  const nested = details?.retryAfterSec;
  if (typeof nested === 'number' && Number.isFinite(nested) && nested > 0) return nested;
  return undefined;
}

function errorStatusOf(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const status = (error as { status?: unknown }).status;
  return typeof status === 'number' && Number.isFinite(status) ? status : undefined;
}

function toTaskPacket(raw: unknown, architecture: HubState['architecture']): TaskPacket {
  return validateTaskPacket(raw, { architectureState: architecture });
}

export class ProviderGroupScheduler {
  private readonly store: HubStateStore;
  private readonly tasks: TaskManager;
  private readonly manager: ProviderGroupManager;
  private readonly now: () => number;
  private readonly onChange?: () => void;
  private readonly providerCheckins?: ProviderGroupSchedulerOptions['providerCheckins'];
  private readonly providerFacts?: ProviderGroupSchedulerOptions['providerFacts'];
  private readonly activeJobs = new Map<string, ActiveGroupJob>();
  private readonly recentJobs: GroupJobSnapshot[] = [];
  private disposed = false;

  constructor(options: ProviderGroupSchedulerOptions) {
    this.store = options.store;
    this.tasks = options.tasks;
    this.now = options.now ?? Date.now;
    this.onChange = options.onChange;
    this.providerCheckins = options.providerCheckins;
    this.providerFacts = options.providerFacts;
    this.manager = new ProviderGroupManager(this.store.getProviderGroups(), this.now);
  }

  /** Sync group definitions from the persisted store while preserving health/cursor. */
  syncGroupsFromStore(): void {
    let record: Record<string, ProviderGroupConfig>;
    try {
      record = this.store.getProviderGroups();
    } catch {
      return;
    }
    const nextIds = new Set<string>(Object.keys(record ?? {}));
    for (const existing of this.manager.listGroups()) {
      if (!nextIds.has(existing.id)) {
        this.manager.deleteGroup(existing.id);
      }
    }
    for (const [key, cfg] of Object.entries(record ?? {})) {
      if (!cfg || typeof cfg !== 'object') continue;
      const normalized = { ...cfg, id: cfg.id || key };
      const current = this.manager.getGroup(normalized.id);
      if (current && sameGroupDefinition(current, normalized)) continue;
      this.manager.upsertGroup(normalized);
    }
  }

  /** List persisted groups (synced into the shared manager). */
  listGroups(): ProviderGroupConfig[] {
    this.syncGroupsFromStore();
    return this.manager.listGroups();
  }

  /** Current group status using the shared manager's health/in-flight state. */
  getGroupStatus(groupId: string, sessionId?: string): ProviderGroupStatus | null {
    this.syncGroupsFromStore();
    const session = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : undefined;
    const state = session
      ? resolveEffectiveStateForSession(this.store.getState(), session, this.now())
      : this.store.getState();
    return this.manager.getGroupStatus(groupId, state, session);
  }

  /** Upsert a group through the shared manager, persist, and notify listeners. */
  upsertGroup(input: Partial<ProviderGroupConfig> & { id: string }): ProviderGroupConfig {
    this.syncGroupsFromStore();
    const group = this.manager.upsertGroup(input);
    this.store.setProviderGroups(this.manager.toRecord());
    this.emitChange();
    return group;
  }

  /** Delete a group through the shared manager, persist, and notify listeners. */
  deleteGroup(groupId: string): boolean {
    this.syncGroupsFromStore();
    const deleted = this.manager.deleteGroup(groupId);
    if (deleted) {
      this.store.setProviderGroups(this.manager.toRecord());
      this.emitChange();
    }
    return deleted;
  }

  /** Probe a group via the shared manager so health/cooldown results are shared. */
  async probeGroup(
    groupId: string,
    probeFn: (providerId: string) => Promise<{ ok: boolean; error?: string; retryAfterSec?: number }>,
    hubState?: HubState,
    sessionId?: string,
  ): Promise<ProviderGroupStatus | null> {
    this.syncGroupsFromStore();
    return this.manager.probeGroup(groupId, probeFn, hubState ?? this.store.getState(), sessionId);
  }

  private emitChange(): void {
    try {
      this.onChange?.();
    } catch {
      /* broadcast listeners must never break scheduling */
    }
  }

  private ensureDefaultGroupIfAllowed(groupId?: string): { groupId: string; created: boolean } {
    const requested = typeof groupId === 'string' && groupId.trim() ? groupId.trim() : '';
    if (requested) {
      const existing = this.manager.getGroup(requested);
      if (!existing) {
        throw new ProviderGroupSchedulerError('GROUP_NOT_FOUND', `Provider group "${requested}" was not found.`, 404);
      }
      return { groupId: existing.id, created: false };
    }
    const existing = this.manager.getGroup(DEFAULT_GROUP_ID);
    if (existing) return { groupId: existing.id, created: false };
    const now = this.now();
    this.manager.upsertGroup({
      id: DEFAULT_GROUP_ID,
      name: 'Free Pool',
      providerIds: [],
      enabled: true,
      taskScope: 'readonly_and_simple',
      maxConcurrencyPerProvider: 4,
      maxGroupConcurrency: 8,
      autoBalance: true,
      reconnectBackoffSec: [30, 120, 600],
      updatedAt: now,
    });
    return { groupId: DEFAULT_GROUP_ID, created: true };
  }

  private knownProviderIds(state: HubState): string[] {
    const ids: string[] = [];
    const seen = new Set<string>();
    const push = (id: string | undefined): void => {
      const clean = typeof id === 'string' ? id.trim() : '';
      if (!clean || seen.has(clean)) return;
      seen.add(clean);
      ids.push(clean);
    };
    for (const group of this.manager.listGroups()) {
      for (const pid of group.providerIds) push(pid);
    }
    try {
      for (const p of this.store.getVisibleProviders()) push(p.id);
    } catch {
      /* visible projection is best-effort */
    }
    try {
      for (const p of this.store.getConfigs().providers.providers) push(p.id);
    } catch {
      /* config projection is best-effort */
    }
    try {
      const checkins = this.providerCheckins?.();
      if (checkins) {
        for (const pid of Object.keys(checkins)) push(pid);
      }
    } catch {
      /* checkin projection is best-effort */
    }
    return ids;
  }

  /** Derive sanitized eligibility facts from local state/quotas (no secrets). */
  private factsFor(providerId: string, state: HubState, now: number): ProviderEligibilityFacts {
    const visible = this.store.getVisibleProviders().find((p) => p.id === providerId);
    const cfg = this.store.getConfigs().providers.providers.find((p) => p.id === providerId);
    const quota = state.quotas?.[providerId];
    const checkin = this.providerCheckins?.()?.[providerId];
    const isCli =
      isCliSingleAccountProvider(providerId) ||
      cfg?.driver === 'cli_subagent' ||
      visible?.driver === 'cli_subagent';

    const base: ProviderEligibilityFacts = {};
    const isIde = cfg?.driver === 'ide' || visible?.driver === 'ide';
    if (isIde) {
      // REQ-056 — IDE workers (TRAE CDP + MCP) are schedulable without an API key.
      base.authState = 'ok';
      base.hasApiKey = true;
      base.accountSlots = 1;
    }
    if (isCli) {
      if (providerId.startsWith('workbuddy-')) {
        const wb =
          state.workbuddySources?.[providerId as keyof NonNullable<HubState['workbuddySources']>] ??
          (providerId === 'workbuddy-cn' ? (state.workbuddy as unknown as NonNullable<HubState['workbuddySources']>[keyof NonNullable<HubState['workbuddySources']>]) : undefined);
        const authState = wb?.auth?.state;
        const loggedIn = wb?.loggedIn === true || authState === 'connected_verified' || authState === 'unverified_local';
        base.authState = loggedIn ? 'ok' : authState === 'disconnected' || !authState ? 'no_credential' : 'auth_required';
        const freePct = wb?.freeQuota?.remainingPercent;
        if (typeof freePct === 'number' && Number.isFinite(freePct)) {
          base.remainingRatio = Math.max(0, Math.min(1, freePct / 100));
        }
        const official = wb?.officialCredits;
        if (typeof official === 'number' && Number.isFinite(official)) {
          base.balance = official;
          base.remaining = official;
        }
        if (Array.isArray(wb?.expiringSoon) && wb.expiringSoon.length > 0) base.expiringCredit = true;
      } else if (checkin) {
        base.authState = checkin.loggedIn
          ? 'ok'
          : checkin.loginStatus === 'missing'
            ? 'no_credential'
            : 'auth_required';
        if (checkin.quota) {
          if (typeof checkin.quota.remaining === 'number') base.remaining = checkin.quota.remaining;
          if (typeof checkin.quota.total === 'number') base.limit = checkin.quota.total;
        }
      } else if (quota) {
        const unconfigured =
          quota.status === 'unconfigured' || quota.status === 'cli_missing' || quota.status === 'unavailable';
        const hasPositive =
          (typeof quota.remainingToday === 'number' && quota.remainingToday > 0) ||
          (typeof quota.balance === 'number' && quota.balance > 0);
        base.authState = unconfigured ? 'no_credential' : quota.status === 'ok' || hasPositive ? 'ok' : 'no_credential';
      } else {
        base.authState = visible?.configured ? 'ok' : 'no_credential';
      }
      base.accountSlots = 1;
    } else {
      base.hasApiKey = visible?.hasApiKey === true;
    }

    if (quota) {
      if (typeof quota.balance === 'number') base.balance = quota.balance;
      if (typeof quota.remainingToday === 'number') base.remaining = quota.remainingToday;
      if (typeof quota.dailyLimit === 'number') base.limit = quota.dailyLimit;
      if (typeof quota.remainingFraction === 'number') base.remainingRatio = quota.remainingFraction;
      if (Array.isArray(quota.expiringSoon) && quota.expiringSoon.length > 0) base.expiringCredit = true;
    } else if (base.remaining !== undefined && base.limit !== undefined && base.limit > 0) {
      base.remainingRatio = Math.max(0, Math.min(1, base.remaining / base.limit));
    }

    const override = this.providerFacts?.(providerId, state, now);
    return override ? { ...base, ...override } : base;
  }

  private evaluateGroupMember(
    group: ProviderGroupConfig,
    providerId: string,
    state: HubState,
    sessionId: string | undefined,
    now: number,
    health?: { status: 'idle' | 'ok' | 'cooldown' | 'paused' | 'disabled'; cooldownUntil?: number },
  ): { eligibility: ProviderEligibility; facts: ProviderEligibilityFacts } {
    const facts = this.factsFor(providerId, state, now);
    const eligibility = evaluateGroupProviderEligibility(providerId, {
      hubState: state,
      sessionId,
      now,
      facts,
      ...(health ? { health } : {}),
      groupMaxConcurrencyPerProvider: group.maxConcurrencyPerProvider,
    });
    return { eligibility, facts };
  }

  /** On-demand sync: add eligible missing providers to the target group. */
  syncEligibleToGroup(groupId?: string): EligibleSyncResult {
    this.syncGroupsFromStore();
    const { groupId: targetId, created } = this.ensureDefaultGroupIfAllowed(groupId);
    const group = this.manager.getGroup(targetId);
    if (!group) return { added: [], skipped: [] };
    const state = this.store.getState();
    const now = this.now();
    const candidates = this.knownProviderIds(state).map((providerId) => ({
      providerId,
      facts: this.factsFor(providerId, state, now),
    }));
    const result = this.manager.syncEligibleToGroup(targetId, candidates, state);
    if (result.added.length > 0 || created) {
      this.store.setProviderGroups(this.manager.toRecord());
      this.emitChange();
    }
    return result;
  }

  private normalizeTasks(req: GroupDispatchRequest, group: ProviderGroupConfig, state: HubState): NormalizedDispatchTask[] {
    if (!Array.isArray(req.tasks)) {
      throw new ProviderGroupSchedulerError('INVALID_GROUP_TASKS', 'tasks must be an array.', 422);
    }
    const maxTasks = clampInt(req.maxTasks, 1, MAX_GROUP_TASKS, MAX_GROUP_TASKS);
    if (req.tasks.length === 0 || req.tasks.length > maxTasks) {
      throw new ProviderGroupSchedulerError(
        'INVALID_GROUP_TASKS',
        req.tasks.length === 0
          ? 'At least one task is required.'
          : `Too many tasks: ${req.tasks.length} exceeds limit ${maxTasks}.`,
        422,
        { tasks: req.tasks.length, maxTasks },
      );
    }

    const policy = resolveArchitecturePolicy(state.architecture);
    const normalized: NormalizedDispatchTask[] = [];
    const usedWritePaths = new Set<string>();
    const kindAllowed = (kind: GroupTaskKind): boolean => isTaskAllowedForGroupScope(group.taskScope, kind);

    for (let i = 0; i < req.tasks.length; i += 1) {
      const raw = req.tasks[i];
      const spec: GroupDispatchTaskSpec =
        typeof raw === 'string' ? { prompt: raw } : raw && typeof raw === 'object' ? (raw as GroupDispatchTaskSpec) : {};
      let prompt = typeof spec.prompt === 'string' ? spec.prompt.trim() : '';
      const rawPacket = spec.packet;
      if (!prompt && rawPacket && typeof rawPacket === 'object') {
        const obj = rawPacket as { objective?: unknown };
        if (typeof obj.objective === 'string') prompt = obj.objective.trim();
      }
      if (!prompt) {
        throw new ProviderGroupSchedulerError('INVALID_GROUP_TASKS', `Task ${i + 1} is missing a prompt.`, 422, {
          index: i,
        });
      }
      const taskKind: GroupTaskKind =
        spec.taskKind === 'simple' || spec.taskKind === 'complex'
          ? spec.taskKind
          : spec.taskKind === 'readonly'
            ? 'readonly'
            : req.taskKind === 'simple' || req.taskKind === 'complex'
              ? req.taskKind
              : 'readonly';
      if (!['readonly', 'simple', 'complex'].includes(taskKind)) {
        throw new ProviderGroupSchedulerError('INVALID_GROUP_TASKS', `Task ${i + 1} has an invalid taskKind.`, 422);
      }
      if (!kindAllowed(taskKind)) {
        throw new ProviderGroupSchedulerError(
          'TASK_SCOPE_VIOLATION',
          `Task ${i + 1} (${taskKind}) exceeds group taskScope "${group.taskScope}".`,
          422,
          { index: i, taskKind, taskScope: group.taskScope },
        );
      }

      const allowedPaths = Array.isArray(spec.allowedPaths)
        ? spec.allowedPaths.filter((p): p is string => typeof p === 'string' && p.trim() !== '').map((p) => p.trim())
        : [];
      const mode: 'offload' | 'delegate' = spec.mode === 'delegate' || allowedPaths.length > 0 ? 'delegate' : 'offload';
      const requiresPacket = policy.mode === 'boss' || (policy.requiresPacketForWrite === true && mode === 'delegate');

      let packet: TaskPacket | undefined;
      if (requiresPacket) {
        if (rawPacket === undefined || rawPacket === null) {
          if (policy.mode === 'boss') {
            throw new ProviderGroupSchedulerError(
              'BOSS_PACKET_REQUIRED',
              'BOSS mode requires a Contract v1 TaskPacket for every dispatched task.',
              409,
              { index: i },
            );
          }
          throw new ProviderGroupSchedulerError(
            'TASK_SCOPE_VIOLATION',
            `Write task ${i + 1} requires a Contract v1 TaskPacket in Demiurge mode.`,
            422,
            { index: i },
          );
        }
        try {
          packet = toTaskPacket(rawPacket, state.architecture);
        } catch (error) {
          if (error instanceof ContractViolationError) {
            throw new ProviderGroupSchedulerError(error.code, sanitizeMessage(error), error.status ?? 422, {
              index: i,
            });
          }
          throw error;
        }
      } else if (rawPacket !== undefined && rawPacket !== null) {
        try {
          packet = toTaskPacket(rawPacket, state.architecture);
        } catch (error) {
          if (error instanceof ContractViolationError) {
            throw new ProviderGroupSchedulerError(error.code, sanitizeMessage(error), error.status ?? 422, {
              index: i,
            });
          }
          throw error;
        }
      }

      const packetPaths = packet && packet.tool === 'delegate_heavy_subagent' ? packet.allowedPaths : [];
      const writePaths = allowedPaths.length > 0 ? allowedPaths : packetPaths;
      if (writePaths.length > 0) {
        for (const p of writePaths) {
          const key = p.replace(/\\/g, '/').toLowerCase();
          if (usedWritePaths.has(key)) {
            throw new ProviderGroupSchedulerError(
              'TASK_SCOPE_VIOLATION',
              `Overlapping write path "${p}" across tasks in the same group job is forbidden.`,
              422,
              { index: i, path: p },
            );
          }
          usedWritePaths.add(key);
        }
      }

      normalized.push({
        id: typeof spec.id === 'string' && spec.id.trim() ? spec.id.trim() : `task-${i + 1}`,
        prompt,
        taskKind,
        mode,
        ...(typeof spec.context === 'string' && spec.context ? { context: spec.context } : {}),
        ...(writePaths.length > 0 ? { allowedPaths: writePaths } : {}),
        ...(typeof spec.permission_mode === 'string' && spec.permission_mode
          ? { permission_mode: spec.permission_mode }
          : {}),
        ...(typeof spec.cwd === 'string' && spec.cwd ? { cwd: spec.cwd } : {}),
        ...(typeof spec.tier === 'string' && spec.tier ? { tier: spec.tier } : {}),
        ...(typeof spec.engine === 'string' && spec.engine ? { engine: spec.engine } : {}),
      });
    }
    return normalized;
  }

  startDispatch(req: GroupDispatchRequest): GroupDispatchStartResult {
    if (this.disposed) {
      throw new ProviderGroupSchedulerError('SCHEDULER_DISPOSED', 'ProviderGroupScheduler is disposed.', 503);
    }
    if (!req || typeof req !== 'object') {
      throw new ProviderGroupSchedulerError('INVALID_GROUP_TASKS', 'Invalid dispatch request.', 422);
    }
    this.syncGroupsFromStore();
    const { groupId } = this.ensureDefaultGroupIfAllowed(req.groupId);
    const group = this.manager.getGroup(groupId);
    if (!group) {
      throw new ProviderGroupSchedulerError('GROUP_NOT_FOUND', `Provider group "${groupId}" was not found.`, 404);
    }
    if (!group.enabled) {
      throw new ProviderGroupSchedulerError('GROUP_DISABLED', `Provider group "${groupId}" is disabled.`, 409);
    }

    const sessionId = typeof req.sessionId === 'string' && req.sessionId.trim() ? req.sessionId.trim() : undefined;
    const state = this.store.getState();
    const now = this.now();
    const effectiveState = resolveEffectiveStateForSession(state, sessionId, now);
    const policy = resolveArchitecturePolicy(effectiveState.architecture);
    if (policy.mode === 'solo') {
      throw new ProviderGroupSchedulerError('SOLO_MODE_ACTIVE', 'Solo mode active; group dispatch forbidden.', 409, {
        architectureMode: policy.mode,
      });
    }
    if (!policy.allowSubagents) {
      throw new ProviderGroupSchedulerError(
        'ARCHITECTURE_MODE_BLOCKED',
        'Architecture policy disables subagent dispatch.',
        409,
        { architectureMode: policy.mode },
      );
    }

    const normalizedTasks = this.normalizeTasks(req, group, effectiveState);

    for (const active of this.activeJobs.values()) {
      if (active.snapshot.groupId === groupId && active.snapshot.status !== 'cancelled') {
        throw new ProviderGroupSchedulerError(
          'GROUP_JOB_ALREADY_RUNNING',
          `Group "${groupId}" already has an active job (${active.snapshot.jobId}).`,
          409,
          { jobId: active.snapshot.jobId },
        );
      }
    }

    const groupStatus = this.manager.getGroupStatus(groupId, effectiveState, sessionId);
    const statusByProvider = new Map((groupStatus?.members ?? []).map((m) => [m.providerId, m]));
    const eligibleProviders: string[] = [];
    const skippedProviders: Array<{ id: string; reason: string }> = [];
    const factsByProvider: Record<string, ProviderEligibilityFacts> = {};
    for (const pid of group.providerIds) {
      const member = statusByProvider.get(pid);
      const { eligibility, facts } = this.evaluateGroupMember(
        group,
        pid,
        effectiveState,
        sessionId,
        now,
        member ? { status: member.status, ...(member.cooldownUntil ? { cooldownUntil: member.cooldownUntil } : {}) } : undefined,
      );
      factsByProvider[pid] = facts;
      if (eligibility.eligible) eligibleProviders.push(pid);
      else skippedProviders.push({ id: pid, reason: eligibility.reason });
    }
    if (eligibleProviders.length === 0) {
      throw new ProviderGroupSchedulerError(
        'NO_ELIGIBLE_PROVIDERS',
        `No eligible provider in group "${groupId}".`,
        503,
        { groupId, skippedProviders },
      );
    }

    const jobId = `grp_${randomUUID()}`;
    const createdAt = now;
    const snapshot: GroupJobSnapshot = {
      jobId,
      groupId,
      ...(sessionId ? { sessionId } : {}),
      status: 'queued',
      total: normalizedTasks.length,
      done: 0,
      failed: 0,
      byProvider: {},
      inFlightByProvider: {},
      createdAt,
      updatedAt: createdAt,
    };
    const active: ActiveGroupJob = {
      snapshot,
      controller: new AbortController(),
      cancelRequested: false,
      timedOut: false,
    };
    this.activeJobs.set(jobId, active);
    this.emitChange();

    const maxWallTimeMs = clampInt(req.maxWallTimeMs, 1_000, MAX_WALL_TIME_MS, MAX_WALL_TIME_MS);
    const maxRetriesPerTask = clampInt(req.maxRetriesPerTask, 0, MAX_RETRIES_PER_TASK, 0);
    void this.executeJob(active, group, normalizedTasks, factsByProvider, effectiveState, maxWallTimeMs, maxRetriesPerTask);

    return {
      jobId,
      acceptedTasks: normalizedTasks.length,
      eligibleProviders,
      skippedProviders,
    };
  }

  private async executeJob(
    active: ActiveGroupJob,
    group: ProviderGroupConfig,
    tasks: NormalizedDispatchTask[],
    factsByProvider: Record<string, ProviderEligibilityFacts>,
    effectiveState: HubState,
    maxWallTimeMs: number,
    maxRetriesPerTask: number,
  ): Promise<void> {
    const { snapshot, controller } = active;
    const jobId = snapshot.jobId;
    const groupId = snapshot.groupId;
    const sessionId = snapshot.sessionId;
    const startedAtMs = this.now();
    snapshot.status = 'running';
    snapshot.updatedAt = startedAtMs;
    this.emitChange();

    active.timer = setTimeout(() => {
      active.timedOut = true;
      controller.abort();
    }, maxWallTimeMs);
    active.timer.unref?.();

    const runTaskAttempt = async (
      providerId: string,
      task: NormalizedDispatchTask,
      signal?: AbortSignal,
    ): Promise<{ ok: boolean; error?: string; retryAfterSec?: number }> => {
      const liveState = resolveEffectiveStateForSession(this.store.getState(), sessionId, this.now());
      if (resolveArchitecturePolicy(liveState.architecture).mode === 'solo') {
        active.cancelRequested = true;
        controller.abort();
        return { ok: false, error: 'SOLO_MODE_ACTIVE', retryAfterSec: 30 };
      }
      if (controller.signal.aborted || signal?.aborted) {
        return { ok: false, error: 'CANCELLED' };
      }
      if (active.snapshot.done + (active.snapshot.inFlightByProvider?.[providerId] ?? 0) >= active.snapshot.total) {
        return { ok: false, error: 'CANCELLED' };
      }

      const inflight = active.snapshot.inFlightByProvider ?? (active.snapshot.inFlightByProvider = {});
      inflight[providerId] = (inflight[providerId] ?? 0) + 1;
      snapshot.updatedAt = this.now();
      this.emitChange();
      try {
        const baseRequest = {
          prompt: task.prompt,
          signal: controller.signal,
          pinnedProviderId: providerId,
          disableInternalFailover: true,
          ...(task.context ? { context: task.context } : {}),
          ...(sessionId ? { session_id: sessionId } : {}),
          ...(task.permission_mode ? { permission_mode: task.permission_mode } : {}),
          ...(task.cwd ? { cwd: task.cwd } : {}),
          ...(task.tier ? { tier: task.tier } : {}),
          ...(task.engine ? { engine: task.engine } : {}),
          ...(task.allowedPaths && task.allowedPaths.length > 0 ? { allowedPaths: task.allowedPaths } : {}),
        };
        const result =
          task.mode === 'delegate'
            ? await this.tasks.runDelegate(baseRequest)
            : await this.tasks.runOffload(baseRequest);
        if (controller.signal.aborted || signal?.aborted) {
          return { ok: false, error: 'CANCELLED' };
        }
        snapshot.done = Math.min(snapshot.total, snapshot.done + 1);
        snapshot.byProvider[providerId] = (snapshot.byProvider[providerId] ?? 0) + 1;
        snapshot.updatedAt = this.now();
        this.emitChange();
        // Never persist prompt text or model output in the job snapshot.
        void result;
        return { ok: true };
      } catch (error) {
        if (controller.signal.aborted || signal?.aborted) {
          return {
            ok: false,
            error: active.timedOut ? 'MAX_WALL_TIME_EXCEEDED' : 'CANCELLED',
            ...(extractRetryAfterSec(error) !== undefined ? { retryAfterSec: extractRetryAfterSec(error) } : {}),
          };
        }
        const status = errorStatusOf(error);
        const retryAfterSec = extractRetryAfterSec(error);
        return {
          ok: false,
          error: sanitizeMessage(error),
          ...(retryAfterSec !== undefined
            ? { retryAfterSec }
            : status === 429
              ? { retryAfterSec: 30 }
              : {}),
        };
      } finally {
        const current = active.snapshot.inFlightByProvider?.[providerId] ?? 0;
        if (active.snapshot.inFlightByProvider) {
          if (current <= 1) delete active.snapshot.inFlightByProvider[providerId];
          else active.snapshot.inFlightByProvider[providerId] = current - 1;
        }
        snapshot.updatedAt = this.now();
        this.emitChange();
      }
    };

    const batchTasks: GroupBatchTask<NormalizedDispatchTask>[] = tasks.map((task) => ({
      id: task.id,
      input: task,
      taskKind: task.taskKind,
    }));

    let results: GroupBatchResult<string>[] = [];
    let fatalError: unknown;
    try {
      // ProviderGroupManager.dispatchBatch iterates providers on failure; within each provider
      // TaskManager runs pinned with internal failover disabled (no double failover/cooldown).
      results = await this.manager.dispatchBatch<NormalizedDispatchTask, string>(
        groupId,
        batchTasks,
        async (providerId, batchTask, signal) => {
          let attempts = 0;
          while (true) {
            const attempt = await runTaskAttempt(providerId, batchTask.input, signal);
            if (attempt.ok || controller.signal.aborted || signal?.aborted) return attempt;
            if (attempts >= maxRetriesPerTask) return attempt;
            // Only retry the same provider for non-cooldown transient failures? Cooldown blocks anyway.
            attempts += 1;
            if (attempt.retryAfterSec !== undefined && attempt.retryAfterSec > 0) return attempt;
          }
        },
        {
          hubState: effectiveState,
          ...(sessionId ? { sessionId } : {}),
          facts: factsByProvider,
          signal: controller.signal,
        },
      );
    } catch (error) {
      fatalError = error;
      results = tasks.map((t) => ({ id: t.id, ok: false, error: sanitizeMessage(error) }));
    } finally {
      if (active.timer) {
        clearTimeout(active.timer);
        active.timer = undefined;
      }
    }

    const okResults = results.filter((r) => r.ok);
    const done = okResults.length;
    const failed = Math.max(0, tasks.length - done);
    const byProvider: Record<string, number> = {};
    for (const r of okResults) {
      if (r.providerId) byProvider[r.providerId] = (byProvider[r.providerId] ?? 0) + 1;
    }
    snapshot.done = done;
    snapshot.failed = failed;
    snapshot.byProvider = byProvider;
    snapshot.inFlightByProvider = {};

    let status: GroupJobStatus;
    if (active.cancelRequested) status = 'cancelled';
    else if (active.timedOut) status = done > 0 ? 'partial' : 'failed';
    else if (fatalError !== undefined && done === 0) status = 'failed';
    else if (done === tasks.length && tasks.length > 0) status = 'completed';
    else if (done === 0 && tasks.length > 0) status = 'exhausted';
    else if (done > 0) status = 'partial';
    else status = 'failed';
    snapshot.status = status;
    snapshot.updatedAt = this.now();

    this.activeJobs.delete(jobId);
    this.recentJobs.unshift(cloneJob(snapshot));
    while (this.recentJobs.length > MAX_RECENT_JOBS) this.recentJobs.pop();
    this.emitChange();
  }

  cancelJob(jobId: string): boolean {
    const id = typeof jobId === 'string' ? jobId.trim() : '';
    if (!id) return false;
    const active = this.activeJobs.get(id);
    if (!active) return false;
    if (!active.cancelRequested) {
      active.cancelRequested = true;
      active.controller.abort();
      this.emitChange();
    }
    return true;
  }

  /** Abort all active group jobs (used on architecture switch to Solo or dispose). */
  abortActiveJobs(): number {
    let count = 0;
    for (const active of this.activeJobs.values()) {
      if (!active.cancelRequested) {
        active.cancelRequested = true;
        active.controller.abort();
        count += 1;
      }
    }
    if (count > 0) this.emitChange();
    return count;
  }

  getJob(jobId: string): GroupJobSnapshot | null {
    const id = typeof jobId === 'string' ? jobId.trim() : '';
    if (!id) return null;
    const active = this.activeJobs.get(id);
    if (active) return cloneJob(active.snapshot);
    const recent = this.recentJobs.find((j) => j.jobId === id);
    return recent ? cloneJob(recent) : null;
  }

  /** Sanitized runtime projection for HUD/IPC/HTTP snapshots. */
  getRuntimeSnapshot(sessionId?: string): ProviderGroupRuntimeSnapshot {
    this.syncGroupsFromStore();
    const baseState = this.store.getState();
    const now = this.now();
    const state = resolveEffectiveStateForSession(baseState, sessionId, now);
    const groupsHealth: ProviderGroupRuntimeSnapshot['groupsHealth'] = {};
    const eligibility: Record<string, ProviderEligibility> = {};

    for (const group of this.manager.listGroups()) {
      const status = this.manager.getGroupStatus(group.id, state, sessionId);
      const members: Record<string, { state: string; inFlight: number; cooldownUntil?: number }> = {};
      for (const member of status?.members ?? []) {
        members[member.providerId] = {
          state: member.status,
          inFlight: member.inFlight,
          ...(member.cooldownUntil ? { cooldownUntil: member.cooldownUntil } : {}),
        };
        const { eligibility: ev } = this.evaluateGroupMember(
          group,
          member.providerId,
          state,
          sessionId,
          now,
          {
            status: member.status,
            ...(member.cooldownUntil ? { cooldownUntil: member.cooldownUntil } : {}),
          },
        );
        eligibility[member.providerId] = ev;
      }
      groupsHealth[group.id] = members;
    }

    for (const pid of this.knownProviderIds(state)) {
      if (eligibility[pid]) continue;
      const fallbackGroup: ProviderGroupConfig = {
        id: '__provider__',
        name: '__provider__',
        providerIds: [pid],
        enabled: true,
        taskScope: 'readonly_and_simple',
        maxConcurrencyPerProvider: 1,
        maxGroupConcurrency: 1,
        autoBalance: true,
        reconnectBackoffSec: [30, 120, 600],
        updatedAt: now,
      };
      eligibility[pid] = this.evaluateGroupMember(fallbackGroup, pid, state, sessionId, now).eligibility;
    }

    return {
      groupsHealth,
      eligibility,
      activeJobs: Array.from(this.activeJobs.values()).map((active) => cloneJob(active.snapshot)),
      recentJobs: this.recentJobs.map(cloneJob),
    };
  }

  /** Abort active jobs and release per-job timers; leaves the module idle with zero timers. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.abortActiveJobs();
    for (const active of this.activeJobs.values()) {
      if (active.timer) {
        clearTimeout(active.timer);
        active.timer = undefined;
      }
    }
    this.activeJobs.clear();
  }
}

/** Expose reason labels for UI/debug without leaking secrets. */
export function describeEligibilityReason(reason: ProviderEligibilityReason): string {
  switch (reason) {
    case 'READY':
      return 'Ready';
    case 'DISABLED':
      return 'Disabled';
    case 'DEEPSEEK_FORBIDDEN':
      return 'DeepSeek forbidden';
    case 'AUTH_REQUIRED':
      return 'Login required';
    case 'UNCONFIGURED':
      return 'No API key';
    case 'QUOTA_EXHAUSTED':
      return 'Quota exhausted';
    case 'COOLDOWN_ACTIVE':
      return 'Cooling down';
    case 'PAUSED':
      return 'Paused';
    default:
      return reason;
  }
}

export { iso as formatGroupJobTimestamp };
