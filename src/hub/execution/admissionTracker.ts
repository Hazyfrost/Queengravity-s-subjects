/**
 * Demiurge fairness admission + per-session circuit breaker, split out of
 * taskManager.ts (Strangler-Fig). taskManager.ts re-exports all public symbols.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { BusyChannelInfo } from '../workspaceLock';

export interface DemiurgeMetrics {
  rejectedTooBroad: number;
  rejectedPathLocked: number;
  rejectedSaturated: number;
  stallAborts: number;
  circuitOpens: number;
  soloFallbacks: number;
}

export interface DemiurgeCircuitSnapshot {
  open: boolean;
  openUntil?: number;
  openUntilIso?: string;
  consecutiveFailures: number;
  failuresInWindow: number;
  totalInWindow: number;
  failureRate: number;
}

export interface DynamicConcurrencyBudgetSnapshot {
  globalCap: number;
  globalFree?: number;
  routableProviders?: number;
}

export interface DemiurgeAdmissionTrackerOptions {
  maxConcurrent?: number;
  maxPerSession?: number;
  /** Optional dynamic provider-scaled concurrency budget (overrides static 4/2). */
  dynamicMaxConcurrent?: () => DynamicConcurrencyBudgetSnapshot | number;
  circuitOpenMs?: number;
  failureWindowMs?: number;
  now?: () => number;
}

export type DemiurgeAdmissionDecision =
  | { ok: true }
  | {
      ok: false;
      code: 'HUB_SATURATED' | 'SESSION_CIRCUIT_OPEN' | 'NO_ELIGIBLE_PROVIDER';
      status: 503;
      details: Record<string, unknown>;
    };

interface DemiurgeSessionState {
  consecutive: number;
  entries: Array<{ at: number; ok: boolean }>;
  openUntil?: number;
}

/**
 * Demiurge fairness admission + per-session circuit breaker. Pure in-memory
 * bookkeeping with injectable clock for deterministic tests.
 */
export class DemiurgeAdmissionTracker {
  private readonly maxConcurrent: number;
  private readonly maxPerSession: number;
  private readonly dynamicMaxConcurrent?: () => DynamicConcurrencyBudgetSnapshot | number;
  private readonly circuitOpenMs: number;
  private readonly failureWindowMs: number;
  private readonly now: () => number;
  private readonly active = new Map<string, Set<string>>();
  private readonly outcomes = new Map<string, DemiurgeSessionState>();

  constructor(options: DemiurgeAdmissionTrackerOptions = {}) {
    this.maxConcurrent = Math.max(1, Math.floor(options.maxConcurrent ?? 4));
    this.maxPerSession = Math.max(1, Math.floor(options.maxPerSession ?? 2));
    this.dynamicMaxConcurrent = options.dynamicMaxConcurrent;
    this.circuitOpenMs = Math.max(1000, Math.floor(options.circuitOpenMs ?? 90_000));
    this.failureWindowMs = Math.max(1000, Math.floor(options.failureWindowMs ?? 900_000));
    this.now = options.now ?? (() => Date.now());
  }

  private prune(state: DemiurgeSessionState, now: number): void {
    state.entries = state.entries.filter((entry) => now - entry.at <= this.failureWindowMs);
    if (state.openUntil !== undefined && state.openUntil <= now) {
      state.openUntil = undefined;
      state.consecutive = 0;
    }
  }

  private evictStaleOutcomes(now: number): void {
    for (const [sid, st] of this.outcomes) {
      this.prune(st, now);
      if (st.entries.length === 0 && st.openUntil === undefined && !this.active.has(sid)) {
        this.outcomes.delete(sid);
      }
    }
    while (this.outcomes.size > 128) {
      const oldest = this.outcomes.keys().next().value;
      if (typeof oldest !== 'string') break;
      this.outcomes.delete(oldest);
    }
  }

  getCircuit(sessionId: string, nowMs = this.now()): DemiurgeCircuitSnapshot {
    const now = nowMs;
    const state = this.outcomes.get(sessionId);
    if (!state) {
      return { open: false, consecutiveFailures: 0, failuresInWindow: 0, totalInWindow: 0, failureRate: 0 };
    }
    this.prune(state, now);
    if (state.entries.length === 0 && state.openUntil === undefined && !this.active.has(sessionId)) {
      this.outcomes.delete(sessionId);
    }
    const failures = state.entries.filter((entry) => !entry.ok).length;
    const total = state.entries.length;
    const open = Boolean(state.openUntil !== undefined && state.openUntil > now);
    return {
      open,
      ...(open && state.openUntil !== undefined
        ? { openUntil: state.openUntil, openUntilIso: new Date(state.openUntil).toISOString() }
        : {}),
      consecutiveFailures: state.consecutive,
      failuresInWindow: failures,
      totalInWindow: total,
      failureRate: total > 0 ? failures / total : 0,
    };
  }

  check(
    sessionId: string,
    architectureMode: string | null | undefined,
    nowMs: number = this.now(),
    busyChannels: BusyChannelInfo[] = [],
  ): DemiurgeAdmissionDecision {
    if (architectureMode !== 'demiurge') return { ok: true };
    const now = nowMs;
    const circuit = this.getCircuit(sessionId, now);
    if (circuit.open) {
      return {
        ok: false,
        code: 'SESSION_CIRCUIT_OPEN',
        status: 503,
        details: {
          ...(circuit.openUntil !== undefined ? { openUntil: circuit.openUntil } : {}),
          ...(circuit.openUntilIso ? { openUntilIso: circuit.openUntilIso } : {}),
          consecutiveFailures: circuit.consecutiveFailures,
          failuresInWindow: circuit.failuresInWindow,
          suggestedAction: 'solo_fallback',
          fallbackAction: 'solo_immediate',
          hint: 'Fall back to Solo immediately; do NOT call schedule to wait for cooldown.',
        },
      };
    }
    let totalActive = 0;
    let activeSessions = 0;
    for (const activeSet of this.active.values()) {
      if (activeSet.size > 0) {
        activeSessions += 1;
        totalActive += activeSet.size;
      }
    }
    const sessionActive = this.active.get(sessionId)?.size ?? 0;
    if (this.dynamicMaxConcurrent) {
      const rawDyn = this.dynamicMaxConcurrent();
      const dyn: DynamicConcurrencyBudgetSnapshot =
        typeof rawDyn === 'number'
          ? { globalCap: rawDyn }
          : rawDyn;
      const globalCap = Math.max(0, Math.min(64, Math.floor(Number(dyn.globalCap) || 0)));
      const routableProviders =
        typeof dyn.routableProviders === 'number' ? Math.max(0, Math.floor(dyn.routableProviders)) : undefined;
      if (globalCap === 0 || routableProviders === 0) {
        return {
          ok: false,
          code: 'NO_ELIGIBLE_PROVIDER',
          status: 503,
          details: {
            retryAfterMs: 5000,
            busyChannels,
            activeTasks: totalActive,
            activeSessions,
            globalCap: 0,
            routableProviders: 0,
            suggestedAction: 'check_providers_or_solo',
          },
        };
      }
      // Overhang-safe globalFree: clamp to provider-level free budget when supplied.
      const naiveFree = Math.max(0, globalCap - totalActive);
      const globalFree =
        typeof dyn.globalFree === 'number' && Number.isFinite(dyn.globalFree)
          ? Math.min(naiveFree, Math.max(0, Math.floor(dyn.globalFree)))
          : naiveFree;
      const effectiveSessions = sessionActive > 0 ? activeSessions : activeSessions + 1;
      const fairCap =
        effectiveSessions <= 1
          ? globalCap
          : Math.max(1, Math.ceil(globalCap / effectiveSessions));
      // Work-conserving borrow: allow exceeding fairCap when >= 2 global slots remain free.
      const canBorrow = globalFree >= 2;
      if (globalFree <= 0 || (sessionActive >= fairCap && !canBorrow)) {
        return {
          ok: false,
          code: 'HUB_SATURATED',
          status: 503,
          details: {
            retryAfterMs: 5000,
            busyChannels,
            activeTasks: totalActive,
            activeSessions,
            sessionActive,
            sessionCap: fairCap,
            globalCap,
            globalFree,
            suggestedAction: 'solo_or_wait',
          },
        };
      }
      return { ok: true };
    }

    const freeSlots = Math.max(0, this.maxConcurrent - totalActive);
    const fairCap = Math.max(
      1,
      Math.min(this.maxPerSession, Math.ceil(Math.max(1, freeSlots) / Math.max(1, activeSessions))),
    );
    if (totalActive >= this.maxConcurrent || sessionActive >= fairCap) {
      return {
        ok: false,
        code: 'HUB_SATURATED',
        status: 503,
        details: {
          retryAfterMs: 5000,
          busyChannels,
          activeTasks: totalActive,
          activeSessions,
          sessionActive,
          sessionCap: fairCap,
          suggestedAction: 'solo_or_wait',
        },
      };
    }
    return { ok: true };
  }

  start(sessionId: string, taskId: string): void {
    let activeSet = this.active.get(sessionId);
    if (!activeSet) {
      activeSet = new Set<string>();
      this.active.set(sessionId, activeSet);
    }
    activeSet.add(taskId);
  }

  finish(sessionId: string, taskId: string): void {
    const activeSet = this.active.get(sessionId);
    if (!activeSet) return;
    activeSet.delete(taskId);
    if (activeSet.size === 0) this.active.delete(sessionId);
  }

  recordOutcome(sessionId: string, ok: boolean, nowMs: number = this.now()): { circuitOpened: boolean } {
    const now = nowMs;
    if (this.outcomes.size > 128) this.evictStaleOutcomes(now);
    let state = this.outcomes.get(sessionId);
    if (!state) {
      state = { consecutive: 0, entries: [] };
      this.outcomes.set(sessionId, state);
    }
    this.prune(state, now);
    state.entries.push({ at: now, ok });
    this.prune(state, now);
    if (ok) {
      state.consecutive = 0;
      return { circuitOpened: false };
    }
    state.consecutive += 1;
    const failures = state.entries.filter((entry) => !entry.ok).length;
    const total = state.entries.length;
    const shouldOpen = state.consecutive >= 3 || (total >= 4 && failures / total > 0.5);
    if (shouldOpen) {
      const alreadyOpen = state.openUntil !== undefined && state.openUntil > now;
      state.openUntil = now + this.circuitOpenMs;
      return { circuitOpened: !alreadyOpen };
    }
    return { circuitOpened: false };
  }

  reset(sessionId: string): void {
    this.outcomes.delete(sessionId);
  }

  activeCount(sessionId?: string): number {
    if (sessionId !== undefined) return this.active.get(sessionId)?.size ?? 0;
    let count = 0;
    for (const activeSet of this.active.values()) count += activeSet.size;
    return count;
  }
}

/**
 * Publish the open circuit window next to runtime.json so `.agents/hooks.json`
 * lets the main agent work solo until the circuit closes.
 */
export function publishSoloFallbackSignal(
  tracker: DemiurgeAdmissionTracker,
  hubDir: string | undefined,
  sessionId: string,
  nowMs: number,
): void {
  if (!hubDir) return;
  const file = path.join(hubDir, 'solo-fallback.json');
  const now = nowMs;
  const { open, openUntil } = tracker.getCircuit(sessionId, now);
  try {
    const sessions: Record<string, { until: number }> = {};
    if (fs.existsSync(file)) {
      try {
        const stored = JSON.parse(fs.readFileSync(file, 'utf8')) as { sessions?: Record<string, { until?: unknown }> };
        for (const [sid, entry] of Object.entries(stored?.sessions ?? {})) {
          if (sid !== sessionId && typeof entry?.until === 'number' && entry.until > now) {
            sessions[sid] = { until: entry.until };
          }
        }
      } catch {
        /* unreadable file: rewrite it below */
      }
    } else if (!open) {
      return;
    }
    if (open && openUntil !== undefined) sessions[sessionId] = { until: openUntil };
    const temporary = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify({ version: 1, sessions }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temporary, file);
  } catch {
    /* best-effort: the circuit itself keeps working without the hook signal */
  }
}
