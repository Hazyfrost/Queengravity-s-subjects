"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MIN_SERVER_RETRY_HINT_SEC = exports.ACCOUNT_DEACTIVATED_COOLDOWN_SEC = exports.MODEL_QUARANTINE_COOLDOWN_SEC = void 0;
exports.estimateRequestTokens = estimateRequestTokens;
exports.selectCandidates = selectCandidates;
exports.isModelUnavailableError = isModelUnavailableError;
exports.isTransientInFlightBudgetError = isTransientInFlightBudgetError;
exports.isProviderScopedFailure = isProviderScopedFailure;
exports.classifyError = classifyError;
exports.resolveRetryAfterCooldownSec = resolveRetryAfterCooldownSec;
exports.executeWithFallback = executeWithFallback;
const routingPlan_1 = require("./routingPlan");
/** Rough token estimate: ~3.5 chars/token plus prior history tokens. */
function estimateRequestTokens(prompt, context, historyTokens) {
    return Math.ceil((prompt.length + (context?.length ?? 0)) / 3.5) + (historyTokens ?? 0);
}
/**
 * Build the ordered candidate list for a request via the unified routing plan
 * (Contract v1 §7.2). Disabled/cooldown/context/visibility filtering and
 * strategy ranking all live in `resolveRoutingPlan`.
 */
function selectCandidates(options) {
    const plan = (0, routingPlan_1.resolveRoutingPlan)({
        channel: 'hub_mcp',
        engine: options.target,
        tier: options.tier,
        estimatedTokens: options.estimatedTokens,
        visibleProviderIds: options.visibleProviderIds,
        cliReady: true,
        workbuddyModels: options.workbuddyModels,
        now: options.now ?? Date.now(),
        ...(options.sessionId ? { sessionId: options.sessionId } : {}),
    }, options.state, options.configs);
    return plan.candidates.map((c) => ({
        nodeKey: c.nodeKey,
        provider: c.provider,
        model: c.model,
        ...(c.warning ? { warning: c.warning } : {}),
        ...(c.workbuddySource ? { workbuddySource: c.workbuddySource } : {}),
    }));
}
/**
 * Classify an error into a canonical Contract v1 reason token. The returned
 * `kind` is always one of: '429' | '503' | 'timeout' | 'quota_exhausted' |
 * 'context' | 'error'.
 */
const QUOTA_EXHAUSTED_MESSAGE_RE = /quota[_ ]?exhausted|credits?\s+exhausted|quota[_\s-]?balance[_\s-]?exhausted|insufficient[_ ]?(balance|quota|credits)|no resource package|\[1113\]|in_flight_budget_exhausted|openrouter_credits|requires more credits|exceed your available credits|can only afford|payment required|额度(?:已)?用尽|余额不足/i;
const TRANSIENT_IN_FLIGHT_BUDGET_RE = /in_flight_budget_exhausted|openrouter_in_flight_budget|in-flight requests settle/i;
/** Long node-level quarantine (6h) for retired, 404, or tool-unsupported models. */
exports.MODEL_QUARANTINE_COOLDOWN_SEC = 6 * 60 * 60;
/**
 * Long lock (24h) for a deactivated/disabled account: retrying the same node is
 * pointless until an operator restores it, so it is quarantined for far longer
 * than a transient failure.
 */
exports.ACCOUNT_DEACTIVATED_COOLDOWN_SEC = 24 * 60 * 60;
/** Minimum server-suggested wait (seconds) before it outranks local backoff. */
exports.MIN_SERVER_RETRY_HINT_SEC = 60;
// ── Text-first error signals (finest-grained, outrank raw status codes) ─────────
/** Deactivated / disabled / suspended account — a long node-level lock. */
const ACCOUNT_DEACTIVATED_RE = /(?:account|user)\s+(?:is\s+|has\s+been\s+)?(?:deactivated|disabled|suspended|banned|blocked|terminated)|(?:deactivated|disabled|suspended|banned|blocked|terminated)\s+(?:account|user)|account[_\s-]*(?:deactivated|disabled|suspended|banned|blocked)|封号|封禁|(?:账号|帐号|账户)(?:已)?(?:停用|禁用|被封|冻结)/i;
/** Invalid/expired OAuth credential — recoverable by refresh, not permanently dead. */
const OAUTH_INVALID_TOKEN_RE = /invalid[_\s-]*(?:access[_\s-]*)?token|invalid[_\s-]*grant|invalid[_\s-]*client|invalid[_\s-]*api[_\s-]*key|(?:access[_\s-]*)?token[_\s-]*(?:expired|invalid|revoked)|expired[_\s-]*(?:access[_\s-]*)?token|refresh[_\s-]*token|oauth[_\s-]*(?:token|error|grant|invalid|expired|failed)|\bunauthorized\b|(?:令牌|token)(?:无效|过期|已过期|失效)|(?:鉴权|授权)(?:失败|过期|失效)/i;
/** Empty upstream response — safe to retry rather than locking the node. */
const EMPTY_CONTENT_RE = /empty[_\s-]*(?:response|content|completion|message|body|result|output|payload)|(?:no|without)\s+(?:content|response|message|body|output)|content[_\s-]*(?:is\s+)?empty|blank[_\s-]*(?:response|content|message)|空响应|空内容|响应为空|内容为空|返回为空/i;
const PERMANENT_MODEL_UNAVAILABLE_RE = /no longer available|unavailable for free|function calling is not enabled|function calling (?:is\s+)?not\s+supported|does not support (?:tools?|function calling|tool use|tool calls?)|(?:tools?|tool use|tool calls?|function calling)\s+(?:is|are)?\s*not\s+(?:supported|enabled|allowed)|model\s+[`'"]?[^`'"\s]+[`'"]?\s+(?:is\s+|was\s+)?(?:not\s+(?:found|supported|available)|unavailable)|model\s+(?:is\s+)?not\s+(?:found|supported|available)|model[_ ]?not[_ ]?found|invalid[_ ]?model|unknown[_ ]?model|unsupported[_ ]?model|metadata could not be resolved|models\/[^\s]+\s+(?:is|was)\s+not\s+found|(?:unsupported|invalid)\s+endpoint|endpoint\s+(?:not found|unavailable|does not exist)|(?:http\s*)?404\s+not\s+found|http\s*404\b/i;
const NETWORK_ENDPOINT_UNREACHABLE_RE = /ECONNREFUSED|fetch failed|connect(?:ion)?\s+refused/i;
const TIMEOUT_CAUSE_SIGNAL_RE = /ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|TIMEOUT/i;
function collectErrorSignals(error, maxDepth = 4) {
    const signals = [];
    const seen = new Set();
    const visit = (node, depth) => {
        if (node === null || node === undefined || depth > maxDepth || seen.has(node))
            return;
        if (typeof node === 'string') {
            if (node.trim())
                signals.push({ message: node });
            return;
        }
        if (typeof node !== 'object')
            return;
        seen.add(node);
        const rec = node;
        const status = typeof rec.status === 'number'
            ? rec.status
            : typeof rec.statusCode === 'number'
                ? rec.statusCode
                : undefined;
        signals.push({
            status,
            code: typeof rec.code === 'string' ? rec.code : undefined,
            name: typeof rec.name === 'string' ? rec.name : undefined,
            message: typeof rec.message === 'string' ? rec.message : undefined,
        });
        if (Array.isArray(rec.errors)) {
            for (const child of rec.errors.slice(0, 8))
                visit(child, depth + 1);
        }
        if (rec.cause !== undefined)
            visit(rec.cause, depth + 1);
    };
    visit(error, 0);
    return signals;
}
function isModelUnavailableError(error) {
    const signals = collectErrorSignals(error);
    if (signals.length === 0)
        return false;
    const combinedMessage = signals
        .map((s) => s.message)
        .filter((m) => Boolean(m))
        .join(' ');
    const codes = signals.map((s) => s.code).filter((c) => Boolean(c));
    const explicitRefused = codes.some((c) => /ECONNREFUSED/i.test(c)) ||
        /ECONNREFUSED|connect(?:ion)?\s+refused/i.test(combinedMessage);
    if (explicitRefused)
        return true;
    if (NETWORK_ENDPOINT_UNREACHABLE_RE.test(combinedMessage)) {
        const timeoutWrapped = codes.some((c) => TIMEOUT_CAUSE_SIGNAL_RE.test(c)) ||
            signals.some((s) => s.name === 'TimeoutError' || s.name === 'AbortError');
        if (!timeoutWrapped)
            return true;
    }
    if (signals.some((s) => s.status === 404))
        return true;
    return PERMANENT_MODEL_UNAVAILABLE_RE.test(combinedMessage);
}
function isTransientInFlightBudgetError(error) {
    const e = (error ?? {});
    const message = typeof e.message === 'string' ? e.message : '';
    return TRANSIENT_IN_FLIGHT_BUDGET_RE.test(message);
}
const PROVIDER_SCOPED_403_RE = /invalid\s+api\s+key|api\s+key\s+(?:invalid|revoked|expired|disabled)|account\s+(?:suspended|disabled|banned|deactivated|closed)|billing|quota|insufficient|credit/i;
function isProviderScopedFailure(error, kind) {
    const e = (error ?? {});
    const status = typeof e.status === 'number'
        ? e.status
        : typeof e.statusCode === 'number'
            ? e.statusCode
            : undefined;
    const message = typeof e.message === 'string' ? e.message : '';
    if (kind === 'quota_exhausted')
        return true;
    if (status === 402 || status === 401)
        return true;
    // Generic HTTP 403 (e.g. region-locked or Pro-tier model) must NOT poison the entire provider.
    if (status === 403 && PROVIDER_SCOPED_403_RE.test(message))
        return true;
    if (QUOTA_EXHAUSTED_MESSAGE_RE.test(message))
        return true;
    return false;
}
function classifyError(error) {
    const e = (error ?? {});
    const status = typeof e.status === 'number'
        ? e.status
        : typeof e.statusCode === 'number'
            ? e.statusCode
            : undefined;
    const code = typeof e.code === 'string' ? e.code : '';
    const message = typeof e.message === 'string' ? e.message : '';
    const retryAfterSec = typeof e.retryAfterSec === 'number' ? e.retryAfterSec : undefined;
    // Text-first: an explicit account / credential / empty-response signal outranks
    // the raw status code (e.g. an HTTP 429 carrying a "deactivated" body).
    const signalText = collectErrorSignals(error)
        .map((signal) => [signal.code, signal.name, signal.message].filter((part) => Boolean(part)).join(' '))
        .join(' ');
    const text = `${message} ${code} ${signalText}`;
    if (ACCOUNT_DEACTIVATED_RE.test(text)) {
        return { kind: 'account_deactivated', retryAfterSec: exports.ACCOUNT_DEACTIVATED_COOLDOWN_SEC };
    }
    if (OAUTH_INVALID_TOKEN_RE.test(text)) {
        return { kind: 'oauth_invalid_token', retryAfterSec };
    }
    if (EMPTY_CONTENT_RE.test(text)) {
        return { kind: 'empty_content', retryAfterSec };
    }
    if (isModelUnavailableError(error)) {
        return { kind: '503', retryAfterSec: exports.MODEL_QUARANTINE_COOLDOWN_SEC };
    }
    const hasTimeoutSignal = collectErrorSignals(error).some((s) => s.name === 'TimeoutError' ||
        s.name === 'AbortError' ||
        (s.code !== undefined && TIMEOUT_CAUSE_SIGNAL_RE.test(s.code)));
    if (status === 402 || code === 'quota_exhausted' || QUOTA_EXHAUSTED_MESSAGE_RE.test(message))
        return { kind: 'quota_exhausted', retryAfterSec };
    if (status === 429 || code === 'rate_limit' || /rate[_ ]?limit|too many requests/i.test(message))
        return { kind: '429', retryAfterSec };
    if (status === 503 || code === 'unavailable' || /service unavailable|overloaded/i.test(message))
        return { kind: '503', retryAfterSec };
    if (status === 408 || code === 'timeout' || e.name === 'AbortError' || hasTimeoutSignal || /timed? ?out/i.test(message))
        return { kind: 'timeout', retryAfterSec };
    if (status === 413 || code === 'context' || /context (window|length)|too many tokens|request too large|payload too large/i.test(message))
        return { kind: 'context', retryAfterSec };
    if (status !== undefined && status >= 500)
        return { kind: '503', retryAfterSec };
    return { kind: 'error', retryAfterSec };
}
/**
 * Normalize a header/reset value into an absolute epoch-ms deadline. Accepts
 * relative seconds, epoch seconds, and epoch milliseconds:
 *   - ≥ 1e12 → already milliseconds;
 *   - ≥ 1e9  → epoch seconds;
 *   - else   → seconds relative to `nowMs`.
 */
function normalizeRetryTimestampToEpochMs(value, nowMs) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
        return undefined;
    if (value >= 1e12)
        return value;
    if (value >= 1e9)
        return value * 1000;
    return nowMs + value * 1000;
}
/**
 * Reconcile a server-provided retry hint with the local exponential backoff.
 * A hint is only adopted when it asks to wait longer than `MIN_SERVER_RETRY_HINT_SEC`
 * (60s); otherwise the local `fallbackSec` is used. Adopting a server hint also
 * signals that the caller may reset its backoff ladder (`resetBackoff`).
 */
function resolveRetryAfterCooldownSec(headersRetryAfterSec, resetAtMs, nowMs, fallbackSec) {
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();
    const waits = [];
    const headerDeadline = normalizeRetryTimestampToEpochMs(headersRetryAfterSec, now);
    if (headerDeadline !== undefined)
        waits.push((headerDeadline - now) / 1000);
    const resetDeadline = normalizeRetryTimestampToEpochMs(resetAtMs, now);
    if (resetDeadline !== undefined)
        waits.push((resetDeadline - now) / 1000);
    const serverWaitSec = waits.length > 0 ? Math.max(...waits) : 0;
    if (Number.isFinite(serverWaitSec) && serverWaitSec > exports.MIN_SERVER_RETRY_HINT_SEC) {
        return { cooldownSec: Math.ceil(serverWaitSec), fromServerHint: true, resetBackoff: true };
    }
    const safeFallbackSec = Number.isFinite(fallbackSec) && fallbackSec > 0 ? fallbackSec : 0;
    return { cooldownSec: safeFallbackSec, fromServerHint: false, resetBackoff: false };
}
/**
 * Canonical fallback tokens. Both contract tokens (`429`, `503`, `timeout`,
 * `quota_exhausted`) and human aliases (`rate_limit`, `quota`, `server_error`)
 * normalize to the same canonical key so matching is symmetric.
 */
function canonicalFallbackToken(token) {
    const t = token.trim().toLowerCase();
    switch (t) {
        case '429':
        case 'rate_limit':
        case 'rate-limit':
        case 'ratelimit':
            return '429';
        case 'quota_exhausted':
        case 'quota':
        case 'quota-exhausted':
            return 'quota_exhausted';
        case '503':
        case 'server_error':
        case 'server-error':
        case 'error':
            return '503';
        case 'timeout':
        case 'timed_out':
        case 'timed-out':
            return 'timeout';
        default:
            return t;
    }
}
function shouldFallback(kind, fallbackOn) {
    const canonicalKind = canonicalFallbackToken(kind);
    const normalized = fallbackOn.map(canonicalFallbackToken);
    if (normalized.includes(canonicalKind))
        return true;
    // `quota_exhausted` and `429` are commonly grouped.
    if (canonicalKind === 'quota_exhausted' && normalized.includes('429'))
        return true;
    // Enhanced kinds map onto the nearest existing bucket so standard tier
    // policies still fail over instead of surfacing the raw error.
    if (canonicalKind === 'account_deactivated' ||
        canonicalKind === 'oauth_invalid_token') {
        return normalized.includes('quota_exhausted') || normalized.includes('429') || normalized.includes('503');
    }
    if (canonicalKind === 'empty_content') {
        return normalized.includes('503') || normalized.includes('429') || normalized.includes('timeout');
    }
    return false;
}
/**
 * Run candidates in order until one succeeds. On a fallback-eligible error the
 * node is cooled down and the next candidate is tried; otherwise the error is
 * rethrown immediately. Cooldown/switch callbacks receive the canonical
 * Contract v1 reason token.
 */
async function executeWithFallback(options) {
    const { candidates, fallbackOn, execute, onCooldown, onSwitch } = options;
    const attempts = [];
    if (!candidates.length)
        throw new Error('No eligible candidates for request.');
    let lastError;
    for (let index = 0; index < candidates.length; index += 1) {
        const candidate = candidates[index];
        try {
            const result = await execute(candidate, index);
            attempts.push({ nodeKey: candidate.nodeKey });
            return { result, candidate, attempts };
        }
        catch (error) {
            const { kind, retryAfterSec } = classifyError(error);
            const message = error instanceof Error ? error.message : String(error);
            attempts.push({ nodeKey: candidate.nodeKey, error: message });
            lastError = error;
            if (!shouldFallback(kind, fallbackOn))
                throw error;
            onCooldown(candidate.nodeKey, kind, retryAfterSec);
            const next = candidates[index + 1];
            if (next && onSwitch)
                onSwitch(candidate.nodeKey, next, kind);
        }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
//# sourceMappingURL=fallbackRouter.js.map