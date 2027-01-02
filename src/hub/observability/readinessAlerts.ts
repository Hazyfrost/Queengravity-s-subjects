/*
 * Readiness alert engine (track 3B / Agent 2).
 *
 * Pure, dependency-free aggregator that folds the quota snapshots, the cooldown
 * ledger, the node circuit breaker, the provider telemetry and the adaptive rate
 * limiter into one sanitized, severity-ordered alert list for the HUD and the
 * health endpoints.
 *
 * Design goals:
 *   - Zero I/O and zero new dependencies: the caller passes the already-collected
 *     snapshots plus 'now', so identical input always yields identical output.
 *   - Sanitized by construction: only provider/node labels and numbers are echoed;
 *     labels are stripped of control characters and length-capped.
 *   - Deterministic ordering (critical > warn > info, then category, provider, id)
 *     so the HUD can key on stable ids without re-sorting.
 */

import type { CooldownEntry, ProviderQuotaSnapshot } from '../types';
import type { NodeCircuitBreakerSnapshot } from '../state/circuitBreaker';
import type { ProviderTelemetryStats } from '../telemetry';
import type { AdaptiveRateLimiter } from '../quota/rateLimit';
import { cooldownUntilMs } from '../state/cooldownState';
import { evaluateQuotaPreflight } from '../quota/preflight';

export type ReadinessAlertSeverity = 'critical' | 'warn' | 'info';

export type ReadinessAlertCategory = 'auth' | 'quota' | 'circuit' | 'latency' | 'rate_limit' | 'expiring_free';

export interface ReadinessAlert {
  /** Stable, sanitized identifier — safe as a HUD/React list key. */
  id: string;
  severity: ReadinessAlertSeverity;
  category: ReadinessAlertCategory;
  /** Provider the alert belongs to (absent for hub-wide alerts). */
  providerId?: string;
  title: string;
  detail: string;
  /** Milliseconds until the blocked node/key may be retried again (when known). */
  retryAfterMs?: number;
  suggestedAction: string;
}

export interface ReadinessAlertsSummary {
  overallStatus: 'healthy' | 'degraded' | 'critical';
  criticalCount: number;
  warnCount: number;
  infoCount: number;
  /** Nodes that currently block normal dispatch (OPEN + HALF_OPEN). */
  openCircuits: number;
  incidentMode: boolean;
}

export interface ReadinessAlertsResult {
  alerts: ReadinessAlert[];
  summary: ReadinessAlertsSummary;
}

/** The subset of HubState the alert engine reads (partial states are accepted). */
export interface ReadinessAlertsStateInput {
  quotas?: Record<string, ProviderQuotaSnapshot> | null;
  cooldowns?: Record<string, CooldownEntry> | null;
  disabledProviders?: readonly string[] | null;
}

export interface ReadinessAlertsInput {
  state?: ReadinessAlertsStateInput | null;
  circuitBreaker?: NodeCircuitBreakerSnapshot | null;
  providerTelemetry?: Record<string, ProviderTelemetryStats> | null;
  limiter?: AdaptiveRateLimiter | null;
  /** Optional CLI check-in / credential snapshots for proactive logout alerting. */
  providerCheckins?: Record<
    string,
    { providerId: string; accountKey?: string; loggedIn?: boolean; loginStatus?: string }
  > | null;
  /** Optional WorkBuddy source auth states for proactive logout alerting. */
  workbuddySources?: Record<
    string,
    { enabled?: boolean; auth?: { state?: string; lastAuthError?: string } }
  > | null;
  /** Injectable clock (ms epoch). Defaults to Date.now(). */
  now?: number;
}

/** Used-quota fraction at/above which a provider is critical. */
export const QUOTA_CRITICAL_USED_FRACTION = 0.95;
/** Used-quota fraction at/above which a provider is warned about. */
export const QUOTA_WARN_USED_FRACTION = 0.8;
/** Recent-window success rate below which a provider is warned about. */
export const MIN_RECENT_SUCCESS_RATE = 0.6;
/** Recent-window p95 latency (ms) above which a provider is warned about. */
export const MAX_P95_LATENCY_MS = 12_000;
/** Hard cap for any provider/node label echoed into an alert. */
export const MAX_ALERT_LABEL_LENGTH = 64;

export const READINESS_SEVERITY_RANK: Record<ReadinessAlertSeverity, number> = {
  critical: 0,
  warn: 1,
  info: 2,
};

const CATEGORY_RANK: Record<ReadinessAlertCategory, number> = {
  auth: 0,
  quota: 1,
  circuit: 2,
  rate_limit: 3,
  latency: 4,
  expiring_free: 5,
};

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function percent(value: number): string {
  return String(Math.round(clamp01(value) * 100)) + '%';
}

function roundMs(value: number): number {
  return Math.max(0, Math.round(Number.isFinite(value) ? value : 0));
}

/** Lowercase lookup key used for disabled-provider matching. */
function normalizeId(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/** Strip control characters, collapse whitespace and bound the length. */
function sanitizeLabel(value: unknown, maxLength = MAX_ALERT_LABEL_LENGTH): string {
  const raw = typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value);
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxLength) return cleaned;
  return cleaned.slice(0, Math.max(0, maxLength - 1)) + '…';
}

/** 'providerId:modelId' or 'providerId:*' -> 'providerId'. */
function providerIdFromNodeKey(nodeKey: unknown): string {
  const raw = typeof nodeKey === 'string' ? nodeKey.trim() : '';
  if (!raw) return '';
  const separator = raw.indexOf(':');
  return separator > 0 ? raw.slice(0, separator) : raw;
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  if (totalSeconds < 60) return String(totalSeconds) + 's';
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) return String(totalMinutes) + 'm ' + String(totalSeconds % 60) + 's';
  const totalHours = Math.floor(totalMinutes / 60);
  if (totalHours < 24) return String(totalHours) + 'h ' + String(totalMinutes % 60) + 'm';
  return String(Math.floor(totalHours / 24)) + 'd ' + String(totalHours % 24) + 'h';
}

function firstFinite(...values: Array<number | undefined | null>): number | undefined {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return undefined;
}

function hasFiveHourWindow(snapshot: ProviderQuotaSnapshot): boolean {
  return (
    firstFinite(
      snapshot.window5hRemainingPct,
      snapshot.window5hRemainingPercent,
      snapshot.window5hRemainingFraction,
      snapshot.window5hRemaining,
      snapshot.fiveHourWindow?.remainingPct,
      snapshot.fiveHourWindow?.remainingPercent,
      snapshot.fiveHourWindow?.remainingFraction,
      snapshot.fiveHourWindow?.remaining,
      snapshot.rolling5hWindow?.remainingPct,
      snapshot.rolling5hWindow?.remainingPercent,
      snapshot.rolling5hWindow?.remainingFraction,
      snapshot.rolling5hWindow?.remaining,
    ) !== undefined
  );
}

/** Free / rolling budget that is expected to reset (enables the urgency hint). */
function isFreeOrRollingQuota(snapshot: ProviderQuotaSnapshot): boolean {
  const hasDaily =
    typeof snapshot.remainingToday === 'number' && typeof snapshot.dailyLimit === 'number' && snapshot.dailyLimit > 0;
  return hasDaily || hasFiveHourWindow(snapshot) || snapshot.freeQuota !== undefined;
}

/** Remaining fraction derived from the WorkBuddy free-quota block, if any. */
function freeQuotaRemainingFraction(snapshot: ProviderQuotaSnapshot): number | undefined {
  const raw = snapshot.freeQuota?.remainingPercent;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  return clamp01(raw / 100);
}

interface CooldownRollup {
  providerId: string;
  nodes: number;
  untilMs: number;
  reason: string;
}

/**
 * Evaluate live hub readiness and return sanitized, severity-ordered alerts plus
 * a one-line summary. Pure: the caller's input is never mutated.
 */
export function evaluateReadinessAlerts(input: ReadinessAlertsInput = {}): ReadinessAlertsResult {
  const now = typeof input.now === 'number' && Number.isFinite(input.now) ? input.now : Date.now();
  const state = input.state ?? {};
  const limiter = input.limiter ?? null;
  const quotas = state.quotas ?? {};
  const cooldowns = state.cooldowns ?? {};
  const telemetry = input.providerTelemetry ?? {};
  const circuits = input.circuitBreaker ?? null;

  const disabledIds = new Set<string>();
  for (const entry of state.disabledProviders ?? []) {
    const id = normalizeId(entry);
    if (id) disabledIds.add(id);
  }

  const alerts: ReadinessAlert[] = [];
  const seenIds = new Set<string>();
  const push = (alert: ReadinessAlert): void => {
    if (seenIds.has(alert.id)) return;
    seenIds.add(alert.id);
    alerts.push(alert);
  };

  /** Providers the rate limiter may be consulted for (quota + cooldown + telemetry). */
  const candidateProviders = new Set<string>();
  const rateLimitedProviders = new Set<string>();

  // 1. Quota water level + expiring free/rolling budget.
  for (const [mapKey, snapshot] of Object.entries(quotas)) {
    if (!snapshot || typeof snapshot !== 'object') continue;
    const providerId = sanitizeLabel(snapshot.providerId ?? mapKey);
    if (!providerId) continue;
    candidateProviders.add(providerId);
    if (disabledIds.has(normalizeId(providerId))) continue;

    const preflight = evaluateQuotaPreflight({
      snapshot,
      ...(limiter ? { limiter } : {}),
      key: providerId,
      now,
      freeOrRollingReset: isFreeOrRollingQuota(snapshot),
    });

    const remainingFraction = preflight.remainingFraction ?? freeQuotaRemainingFraction(snapshot);
    const usedFraction =
      preflight.usedFraction ?? (remainingFraction === undefined ? undefined : 1 - remainingFraction);
    const usedLabel = usedFraction === undefined ? '' : ' (' + percent(usedFraction) + ' used)';

    const balance = snapshot.balance;
    const balanceZero = typeof balance === 'number' && Number.isFinite(balance) && balance <= 0;
    const exhausted =
      balanceZero ||
      snapshot.status === 'cooldown' ||
      snapshot.remainingToday === 0 ||
      (remainingFraction !== undefined && remainingFraction <= 0);

    if (exhausted) {
      push({
        id: 'quota:' + providerId + ':exhausted',
        severity: 'critical',
        category: 'quota',
        providerId,
        title: 'Quota exhausted',
        detail: balanceZero
          ? providerId + ' has a zero balance' + usedLabel + '.'
          : providerId + ' has no remaining quota' + usedLabel + '.',
        suggestedAction: 'Route new work to another provider and refresh this balance.',
      });
    } else if (usedFraction !== undefined && usedFraction >= QUOTA_CRITICAL_USED_FRACTION) {
      push({
        id: 'quota:' + providerId + ':critical',
        severity: 'critical',
        category: 'quota',
        providerId,
        title: 'Quota almost exhausted',
        detail:
          providerId +
          ' is at ' +
          percent(usedFraction) +
          ' of its quota (critical at ' +
          percent(QUOTA_CRITICAL_USED_FRACTION) +
          ').',
        suggestedAction: 'Switch to a fallback provider before the next dispatch.',
      });
    } else if (usedFraction !== undefined && usedFraction >= QUOTA_WARN_USED_FRACTION) {
      push({
        id: 'quota:' + providerId + ':warn',
        severity: 'warn',
        category: 'quota',
        providerId,
        title: 'Quota running low',
        detail:
          providerId +
          ' is at ' +
          percent(usedFraction) +
          ' of its quota (warn at ' +
          percent(QUOTA_WARN_USED_FRACTION) +
          ').',
        suggestedAction: 'Down-weight this provider and keep a fallback warm.',
      });
    }

    // A nearly exhausted budget is already escalated above; do not also nudge
    // the user to spend the last few percent before it resets.
    const nearExhaustion = usedFraction !== undefined && usedFraction >= QUOTA_CRITICAL_USED_FRACTION;
    if (!exhausted && !nearExhaustion && preflight.resetUrgencyBonus > 0 && preflight.timeUntilResetMs !== undefined) {
      const remainingLabel = remainingFraction === undefined ? 'unused' : percent(remainingFraction);
      push({
        id: 'expiring_free:' + providerId,
        severity: 'info',
        category: 'expiring_free',
        providerId,
        title: 'Free quota about to reset',
        detail:
          providerId +
          ' still holds ' +
          remainingLabel +
          ' free quota that resets in ' +
          formatDuration(preflight.timeUntilResetMs) +
          '.',
        retryAfterMs: roundMs(preflight.timeUntilResetMs),
        suggestedAction: 'Prefer consuming this expiring free/rolling quota before it resets.',
      });
    }
  }

  // 2. Active cooldowns (rate / daily limit / quota holds), rolled up per provider.
  const cooldownRollup = new Map<string, CooldownRollup>();
  for (const [nodeKey, entry] of Object.entries(cooldowns)) {
    if (!entry || typeof entry !== 'object') continue;
    const providerId = sanitizeLabel(providerIdFromNodeKey(nodeKey));
    if (!providerId) continue;
    candidateProviders.add(providerId);
    const untilMs = cooldownUntilMs(entry);
    if (!Number.isFinite(untilMs) || untilMs <= now) continue;
    if (disabledIds.has(normalizeId(providerId))) continue;
    const reason = sanitizeLabel(entry.reason, 32) || 'cooldown';
    const existing = cooldownRollup.get(providerId);
    if (!existing) {
      cooldownRollup.set(providerId, { providerId, nodes: 1, untilMs, reason });
      continue;
    }
    existing.nodes += 1;
    if (untilMs > existing.untilMs) {
      existing.untilMs = untilMs;
      existing.reason = reason;
    }
  }

  for (const rollup of cooldownRollup.values()) {
    const retryAfterMs = roundMs(rollup.untilMs - now);
    rateLimitedProviders.add(rollup.providerId);
    const nodeLabel = rollup.nodes === 1 ? '1 node' : String(rollup.nodes) + ' nodes';
    push({
      id: 'rate_limit:' + rollup.providerId,
      severity: 'warn',
      category: 'rate_limit',
      providerId: rollup.providerId,
      title: 'Provider cooling down',
      detail:
        rollup.providerId +
        ' is in cooldown (' +
        rollup.reason +
        ') on ' +
        nodeLabel +
        '; retry in ' +
        formatDuration(retryAfterMs) +
        '.',
      retryAfterMs,
      suggestedAction: 'Skip this provider until the cooldown elapses.',
    });
  }

  // 3. Live rate-limiter pacing that has not produced a cooldown entry yet.
  if (limiter && typeof limiter.getState === 'function') {
    for (const providerId of candidateProviders) {
      if (disabledIds.has(normalizeId(providerId))) continue;
      if (rateLimitedProviders.has(providerId)) continue;
      const limiterState = limiter.getState(providerId) ?? limiter.getState(providerId + ':*');
      if (!limiterState) continue;
      const exhaustedUntil =
        limiterState.remaining === 0 && limiterState.resetAt !== undefined ? limiterState.resetAt : 0;
      const gateUntil = Math.max(limiterState.limitedUntil, exhaustedUntil);
      if (!Number.isFinite(gateUntil) || gateUntil <= now) continue;
      const retryAfterMs = roundMs(gateUntil - now);
      rateLimitedProviders.add(providerId);
      push({
        id: 'rate_limit:' + providerId,
        severity: 'warn',
        category: 'rate_limit',
        providerId,
        title: 'Provider rate-limited',
        detail: providerId + ' requests are being paced; retry in ' + formatDuration(retryAfterMs) + '.',
        retryAfterMs,
        suggestedAction: 'Let the limiter drain or switch to another provider.',
      });
    }
  }

  // 4. Circuit breaker: incident mode is critical, tripped nodes are warnings.
  if (circuits) {
    if (circuits.incidentMode) {
      push({
        id: 'circuit:incident',
        severity: 'critical',
        category: 'circuit',
        title: 'Circuit breaker incident mode',
        detail:
          String(circuits.open) +
          ' of ' +
          String(circuits.tracked) +
          ' tracked nodes are OPEN - more than half of the dispatcher mesh is failing.',
        suggestedAction: 'Pause non-essential dispatches and prefer the remaining healthy nodes.',
      });
    }
    for (const entry of circuits.entries ?? []) {
      if (!entry || (entry.state !== 'OPEN' && entry.state !== 'HALF_OPEN')) continue;
      const nodeKey = sanitizeLabel(entry.key);
      if (!nodeKey) continue;
      const providerId = sanitizeLabel(providerIdFromNodeKey(entry.key));
      if (providerId && disabledIds.has(normalizeId(providerId))) continue;
      const retryAfterMs = roundMs(entry.retryAfterMs);
      const halfOpen = entry.state === 'HALF_OPEN';
      const probingLabel = entry.probing ? ' (probe in flight)' : '';
      push({
        id: 'circuit:' + nodeKey + ':' + entry.state.toLowerCase(),
        severity: 'warn',
        category: 'circuit',
        ...(providerId ? { providerId } : {}),
        title: halfOpen ? 'Node circuit half-open' : 'Node circuit open',
        detail: halfOpen
          ? nodeKey + ' is HALF_OPEN: only a single probe request is admitted' + probingLabel + '.'
          : nodeKey +
            ' is OPEN after ' +
            String(entry.consecutiveFailures) +
            ' consecutive failure(s); probing resumes in ' +
            formatDuration(retryAfterMs) +
            '.',
        retryAfterMs,
        suggestedAction: halfOpen
          ? 'Send at most one probe request and keep a fallback ready.'
          : 'Route around this node until its cooldown elapses.',
      });
    }
  }

  // 5. Rolling telemetry: success-rate and p95 latency regressions.
  for (const [rawProviderId, stats] of Object.entries(telemetry)) {
    if (!stats || typeof stats !== 'object') continue;
    const providerId = sanitizeLabel(rawProviderId);
    if (!providerId) continue;
    candidateProviders.add(providerId);
    if (disabledIds.has(normalizeId(providerId))) continue;

    const successRate = stats.recentSuccessRate;
    if (typeof successRate === 'number' && Number.isFinite(successRate) && successRate < MIN_RECENT_SUCCESS_RATE) {
      push({
        id: 'latency:' + providerId + ':success_rate',
        severity: 'warn',
        category: 'latency',
        providerId,
        title: 'Recent success rate degraded',
        detail:
          providerId +
          ' succeeded on ' +
          percent(successRate) +
          ' of its recent calls (floor ' +
          percent(MIN_RECENT_SUCCESS_RATE) +
          ').',
        suggestedAction: 'Down-weight this provider and prefer a healthier fallback.',
      });
    }

    const p95 = stats.p95LatencyMs;
    if (typeof p95 === 'number' && Number.isFinite(p95) && p95 > MAX_P95_LATENCY_MS) {
      push({
        id: 'latency:' + providerId + ':p95',
        severity: 'warn',
        category: 'latency',
        providerId,
        title: 'p95 latency above budget',
        detail:
          providerId +
          ' p95 latency is ' +
          String(Math.round(p95)) +
          'ms (budget ' +
          String(MAX_P95_LATENCY_MS) +
          'ms).',
        suggestedAction: 'Prefer a faster node for latency-sensitive tasks.',
      });
    }
  }

  // 6. Proactive CLI logout / expired-credential alerts (zero false positives:
  //    skip disabled providers, DPAPI `unverified` warmup, and transient states).
  if (input.providerCheckins && typeof input.providerCheckins === 'object') {
    for (const [rawKey, rec] of Object.entries(input.providerCheckins)) {
      if (!rec || typeof rec !== 'object') continue;
      const providerId = sanitizeLabel(rec.providerId || rawKey);
      if (!providerId || disabledIds.has(normalizeId(providerId))) continue;
      const status = String(rec.loginStatus ?? '').trim().toLowerCase();
      if (rec.loggedIn !== true && (status === 'expired' || status === 'invalid')) {
        push({
          id: 'auth:' + providerId + ':' + status,
          severity: 'critical',
          category: 'auth',
          providerId,
          title: 'CLI login expired',
          detail: providerId + ' CLI credentials are ' + status + ' and require re-login.',
          suggestedAction: 'Re-login ' + providerId + ' in Subject Harness HUD.',
        });
      }
    }
  }
  if (input.workbuddySources && typeof input.workbuddySources === 'object') {
    for (const [rawSourceId, src] of Object.entries(input.workbuddySources)) {
      if (!src || typeof src !== 'object' || src.enabled === false) continue;
      const providerId = sanitizeLabel(rawSourceId);
      if (!providerId || disabledIds.has(normalizeId(providerId))) continue;
      const authState = String(src.auth?.state ?? '').trim().toLowerCase();
      if (authState === 'auth_expired' || authState === 'account_restricted') {
        push({
          id: 'auth:' + providerId + ':' + authState,
          severity: 'critical',
          category: 'auth',
          providerId,
          title: authState === 'account_restricted' ? 'CLI account restricted' : 'CLI login expired',
          detail: providerId + ' reported ' + authState + ' and requires attention.',
          suggestedAction: 'Re-login ' + providerId + ' in Subject Harness HUD.',
        });
      }
    }
  }

  alerts.sort((left, right) => {
    const bySeverity = READINESS_SEVERITY_RANK[left.severity] - READINESS_SEVERITY_RANK[right.severity];
    if (bySeverity !== 0) return bySeverity;
    const byCategory = CATEGORY_RANK[left.category] - CATEGORY_RANK[right.category];
    if (byCategory !== 0) return byCategory;
    const byProvider = (left.providerId ?? '').localeCompare(right.providerId ?? '');
    if (byProvider !== 0) return byProvider;
    return left.id.localeCompare(right.id);
  });

  let criticalCount = 0;
  let warnCount = 0;
  let infoCount = 0;
  for (const alert of alerts) {
    if (alert.severity === 'critical') criticalCount += 1;
    else if (alert.severity === 'warn') warnCount += 1;
    else infoCount += 1;
  }

  const openCircuits = circuits ? Math.max(0, circuits.open ?? 0) + Math.max(0, circuits.halfOpen ?? 0) : 0;
  const incidentMode = Boolean(circuits?.incidentMode);
  const overallStatus: ReadinessAlertsSummary['overallStatus'] =
    criticalCount > 0 || incidentMode ? 'critical' : warnCount > 0 ? 'degraded' : 'healthy';

  return {
    alerts,
    summary: {
      overallStatus,
      criticalCount,
      warnCount,
      infoCount,
      openCircuits,
      incidentMode,
    },
  };
}
