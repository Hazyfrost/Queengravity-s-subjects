import type { CooldownEntry, ProviderQuotaSnapshot } from '../types';
import type { NodeCircuitBreakerSnapshot } from '../state/circuitBreaker';
import type { ProviderTelemetryStats } from '../telemetry';
import type { AdaptiveRateLimiter } from '../quota/rateLimit';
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
    providerCheckins?: Record<string, {
        providerId: string;
        accountKey?: string;
        loggedIn?: boolean;
        loginStatus?: string;
    }> | null;
    /** Optional WorkBuddy source auth states for proactive logout alerting. */
    workbuddySources?: Record<string, {
        enabled?: boolean;
        auth?: {
            state?: string;
            lastAuthError?: string;
        };
    }> | null;
    /** Injectable clock (ms epoch). Defaults to Date.now(). */
    now?: number;
}
/** Used-quota fraction at/above which a provider is critical. */
export declare const QUOTA_CRITICAL_USED_FRACTION = 0.95;
/** Used-quota fraction at/above which a provider is warned about. */
export declare const QUOTA_WARN_USED_FRACTION = 0.8;
/** Recent-window success rate below which a provider is warned about. */
export declare const MIN_RECENT_SUCCESS_RATE = 0.6;
/** Recent-window p95 latency (ms) above which a provider is warned about. */
export declare const MAX_P95_LATENCY_MS = 12000;
/** Hard cap for any provider/node label echoed into an alert. */
export declare const MAX_ALERT_LABEL_LENGTH = 64;
export declare const READINESS_SEVERITY_RANK: Record<ReadinessAlertSeverity, number>;
/**
 * Evaluate live hub readiness and return sanitized, severity-ordered alerts plus
 * a one-line summary. Pure: the caller's input is never mutated.
 */
export declare function evaluateReadinessAlerts(input?: ReadinessAlertsInput): ReadinessAlertsResult;
//# sourceMappingURL=readinessAlerts.d.ts.map