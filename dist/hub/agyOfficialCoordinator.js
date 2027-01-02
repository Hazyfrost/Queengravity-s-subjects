"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sharedAgyOfficialCoordinator = exports.AgyOfficialCoordinator = void 0;
/**
 * Unified control plane for `Agy Official` (`agy_official`).
 *
 * Enforces default disabled (`enabled: false`), dual-condition unlock
 * (`loop_deadlock` vs `user_verbal_auth` single-use grant), dynamic high-end
 * model resolution, 3K-token EscalationBriefV1 guard, hard concurrency=1,
 * daily/session/command caps, and cooldown on 429/403.
 */
const node_crypto_1 = require("node:crypto");
const agyOfficialCatalog_1 = require("./agyOfficialCatalog");
const loopDeadlockDetector_1 = require("./loopDeadlockDetector");
const agyOfficialBrief_1 = require("./agyOfficialBrief");
const agyAccountParityGuard_1 = require("./agyAccountParityGuard");
const agyNativeDriver_1 = require("./drivers/agyNativeDriver");
const agyCliLifecycle_1 = require("./agyCliLifecycle");
const DEFAULT_TICKET_TTL_MS = 360000;
const DEFAULT_CLI_EXEC_TIMEOUT_MS = 240000;
const DEFAULT_GRANT_TTL_MS = 5 * 60000;
const MAX_AUDIT_ENTRIES = 30;
class AgyOfficialCoordinator {
    constructor(options = {}) {
        this.emergencyStop = false;
        this.cooldownUntil = 0;
        this.activeTicket = null;
        this.activeGrant = null;
        this.todayCount = 0;
        this.sessionCounts = new Map();
        this.commandCounts = new Map();
        this.audit = [];
        this.catalog = options.catalog ?? agyOfficialCatalog_1.sharedAgyOfficialCatalog;
        this.deadlock = options.deadlock ?? loopDeadlockDetector_1.sharedLoopDeadlockDetector;
        this.parityGuard = options.parityGuard ?? agyAccountParityGuard_1.sharedAgyAccountParityGuard;
        this.cliLifecycle = options.cliLifecycle ?? agyCliLifecycle_1.sharedAgyCliLifecycle;
        this.now = options.now ?? Date.now;
        this.dayKey = this.currentDayKey();
        this.settings = {
            enabled: false,
            selectionMode: 'auto_highest',
            maxInputTokens: agyOfficialBrief_1.DEFAULT_MAX_ADVISOR_INPUT_TOKENS,
            maxPerCommand: 1,
            maxPerSession: 2,
            maxPerDay: 5,
            cooldownMinutes: 15,
            ...options.initialSettings,
        };
        this.parityGuard.onAccountSwitch((ev) => {
            const t = this.now();
            if (this.activeTicket) {
                this.pushAudit({
                    ticketId: this.activeTicket.ticketId,
                    sessionId: this.activeTicket.sessionId,
                    trigger: this.activeTicket.trigger,
                    model: this.activeTicket.resolvedModel,
                    status: 'revoked',
                    estimatedInputTokens: this.activeTicket.estimatedInputTokens,
                    error: ev.reason,
                    timestamp: t,
                });
                this.activeTicket = null;
            }
            if (this.activeGrant) {
                this.activeGrant.consumed = true;
                this.activeGrant = null;
            }
            const resettable = this.catalog;
            if (typeof resettable.resetForTests === 'function')
                resettable.resetForTests();
            else if (typeof resettable.clearCache === 'function')
                resettable.clearCache();
            else if (typeof resettable.reset === 'function')
                resettable.reset();
            else if (typeof resettable.clear === 'function')
                resettable.clear();
            this.cliLifecycle.forceStop(this.now);
        });
    }
    currentDayKey() {
        return new Date(this.now()).toISOString().slice(0, 10);
    }
    rolloverDayIfNeeded() {
        const key = this.currentDayKey();
        if (key !== this.dayKey) {
            this.dayKey = key;
            this.todayCount = 0;
        }
    }
    pruneExpired() {
        const t = this.now();
        if (this.activeTicket && t >= this.activeTicket.expiresAt) {
            this.pushAudit({
                ticketId: this.activeTicket.ticketId,
                sessionId: this.activeTicket.sessionId,
                trigger: this.activeTicket.trigger,
                model: this.activeTicket.resolvedModel,
                status: 'expired',
                estimatedInputTokens: this.activeTicket.estimatedInputTokens,
                timestamp: t,
            });
            this.activeTicket = null;
        }
        if (this.activeGrant && (this.activeGrant.consumed || t >= this.activeGrant.expiresAt)) {
            this.activeGrant = null;
        }
    }
    pushAudit(entry) {
        this.audit.unshift(entry);
        if (this.audit.length > MAX_AUDIT_ENTRIES) {
            this.audit.length = MAX_AUDIT_ENTRIES;
        }
    }
    getSettings() {
        return { ...this.settings };
    }
    setEnabled(enabled) {
        this.settings.enabled = Boolean(enabled);
        if (enabled)
            this.emergencyStop = false;
        return this.getSettings();
    }
    updateSettings(patch) {
        if (typeof patch.enabled === 'boolean')
            this.settings.enabled = patch.enabled;
        if (patch.selectionMode === 'auto_highest' || patch.selectionMode === 'pinned') {
            this.settings.selectionMode = patch.selectionMode;
        }
        if (typeof patch.pinnedModelSlug === 'string') {
            const slug = patch.pinnedModelSlug.trim();
            this.settings.pinnedModelSlug = slug || undefined;
        }
        if (typeof patch.maxInputTokens === 'number' && Number.isFinite(patch.maxInputTokens)) {
            this.settings.maxInputTokens = Math.min(agyOfficialBrief_1.HARD_MAX_ADVISOR_INPUT_TOKENS, Math.max(800, Math.floor(patch.maxInputTokens)));
        }
        if (typeof patch.maxPerCommand === 'number' && Number.isFinite(patch.maxPerCommand)) {
            this.settings.maxPerCommand = Math.min(2, Math.max(1, Math.floor(patch.maxPerCommand)));
        }
        if (typeof patch.maxPerSession === 'number' && Number.isFinite(patch.maxPerSession)) {
            this.settings.maxPerSession = Math.min(10, Math.max(1, Math.floor(patch.maxPerSession)));
        }
        if (typeof patch.maxPerDay === 'number' && Number.isFinite(patch.maxPerDay)) {
            this.settings.maxPerDay = Math.min(20, Math.max(1, Math.floor(patch.maxPerDay)));
        }
        if (typeof patch.cooldownMinutes === 'number' && Number.isFinite(patch.cooldownMinutes)) {
            this.settings.cooldownMinutes = Math.min(120, Math.max(1, Math.floor(patch.cooldownMinutes)));
        }
        return this.getSettings();
    }
    revokeActiveGrantAndStop(options = {}) {
        const t = this.now();
        if (this.activeGrant) {
            this.activeGrant.consumed = true;
            this.activeGrant = null;
        }
        if (this.activeTicket) {
            this.pushAudit({
                ticketId: this.activeTicket.ticketId,
                sessionId: this.activeTicket.sessionId,
                trigger: this.activeTicket.trigger,
                model: this.activeTicket.resolvedModel,
                status: 'revoked',
                estimatedInputTokens: this.activeTicket.estimatedInputTokens,
                timestamp: t,
            });
            this.activeTicket = null;
        }
        if (options.emergencyStop) {
            this.emergencyStop = true;
            this.settings.enabled = false;
        }
    }
    clearEmergencyStop() {
        this.emergencyStop = false;
        this.cooldownUntil = 0;
    }
    verifyTicket(ticketId) {
        this.pruneExpired();
        if (!this.activeTicket)
            return null;
        if (this.activeTicket.ticketId !== ticketId)
            return null;
        return { ...this.activeTicket };
    }
    async requestAdvisoryTicket(input) {
        this.rolloverDayIfNeeded();
        this.pruneExpired();
        const t = this.now();
        if (this.emergencyStop) {
            return {
                ok: false,
                status: 409,
                code: 'AGY_OFFICIAL_EMERGENCY_STOPPED',
                reason: 'Agy Official is halted by emergency stop. Clear it in HUD before requesting advisory.',
            };
        }
        if (this.cooldownUntil > t) {
            const waitSec = Math.ceil((this.cooldownUntil - t) / 1000);
            return {
                ok: false,
                status: 429,
                code: 'AGY_OFFICIAL_COOLDOWN',
                reason: `Agy Official is in cooldown for ${waitSec}s after a prior rate-limit/error.`,
            };
        }
        if (this.activeTicket) {
            return {
                ok: false,
                status: 409,
                code: 'AGY_OFFICIAL_CONCURRENCY_BUSY',
                reason: `Another Agy Official advisory ticket (${this.activeTicket.ticketId}) is already active.`,
            };
        }
        if (this.todayCount >= this.settings.maxPerDay) {
            return {
                ok: false,
                status: 429,
                code: 'AGY_OFFICIAL_DAILY_CAP_REACHED',
                reason: `Daily Agy Official advisory cap (${this.settings.maxPerDay}) reached.`,
            };
        }
        const sessionUsed = this.sessionCounts.get(input.sessionId) ?? 0;
        if (input.trigger !== 'user_verbal_auth' && sessionUsed >= this.settings.maxPerSession) {
            return {
                ok: false,
                status: 429,
                code: 'AGY_OFFICIAL_SESSION_CAP_REACHED',
                reason: `Session Agy Official cap (${this.settings.maxPerSession}) reached.`,
            };
        }
        if (input.commandId) {
            const cmdUsed = this.commandCounts.get(input.commandId) ?? 0;
            if (cmdUsed >= this.settings.maxPerCommand) {
                return {
                    ok: false,
                    status: 429,
                    code: 'AGY_OFFICIAL_COMMAND_CAP_REACHED',
                    reason: `Command Agy Official cap (${this.settings.maxPerCommand}) reached.`,
                };
            }
        }
        let loopEval;
        let issuedGrant;
        if (input.trigger === 'loop_deadlock') {
            if (!this.settings.enabled) {
                return {
                    ok: false,
                    status: 403,
                    code: 'AGY_OFFICIAL_DISABLED_NEED_CONFIRM',
                    reason: 'Agy Official is disabled by default to save quota. Explain the deadlock to the user and ask for explicit verbal authorization (or enable Agy Official in HUD).',
                };
            }
            loopEval = this.deadlock.evaluate(input.sessionId, {
                requiredAttemptIds: input.requiredAttemptIds,
            });
            if (!loopEval.stuck) {
                return {
                    ok: false,
                    status: 403,
                    code: 'LOOP_DEADLOCK_EVIDENCE_REQUIRED',
                    reason: loopEval.detail,
                    loopEvaluation: loopEval,
                };
            }
        }
        else if (input.trigger === 'user_verbal_auth') {
            const quote = String(input.userAuthorizationQuote ?? '').trim();
            if (quote.length < 4) {
                return {
                    ok: false,
                    status: 400,
                    code: 'USER_AUTHORIZATION_QUOTE_REQUIRED',
                    reason: 'Explicit user verbal authorization quote is required for user_verbal_auth trigger.',
                };
            }
            issuedGrant = {
                grantId: `grant_${(0, node_crypto_1.randomUUID)().slice(0, 8)}`,
                sessionId: input.sessionId,
                userAuthorizationQuote: quote.slice(0, 240),
                issuedAt: t,
                expiresAt: t + DEFAULT_GRANT_TTL_MS,
                consumed: false,
            };
        }
        else {
            return {
                ok: false,
                status: 400,
                code: 'INVALID_TRIGGER',
                reason: 'Trigger must be "loop_deadlock" or "user_verbal_auth".',
            };
        }
        const modelRes = await this.catalog.resolveHighEndModel({
            mode: this.settings.selectionMode,
            pinnedModelSlug: this.settings.pinnedModelSlug,
        }, { allowRefresh: input.allowCatalogRefresh });
        if (!modelRes.ok || !modelRes.modelSlug) {
            return {
                ok: false,
                status: 503,
                code: modelRes.code ?? 'AGY_OFFICIAL_MODEL_UNRESOLVED',
                reason: modelRes.reason ?? 'Unable to dynamically resolve an official model.',
            };
        }
        const ticketId = `agyo_${(0, node_crypto_1.randomUUID)().slice(0, 10)}`;
        const compiled = (0, agyOfficialBrief_1.validateAndCompileEscalationBrief)(input.brief, {
            ticketId,
            maxInputTokens: this.settings.maxInputTokens,
            maxOutputTokens: agyOfficialBrief_1.DEFAULT_MAX_ADVISOR_OUTPUT_TOKENS,
        });
        if (!compiled.ok || !compiled.compiledPrompt) {
            return {
                ok: false,
                status: compiled.status,
                code: compiled.code ?? 'ESCALATION_BRIEF_TOO_LARGE',
                reason: compiled.error,
                offendingFields: compiled.offendingFields,
            };
        }
        const ticket = {
            ticketId,
            sessionId: input.sessionId,
            ...(input.commandId ? { commandId: input.commandId } : {}),
            resolvedModel: modelRes.modelSlug,
            ...(modelRes.displayName ? { displayName: modelRes.displayName } : {}),
            trigger: input.trigger,
            advisorMode: 'pure_report',
            compiledPrompt: compiled.compiledPrompt,
            estimatedInputTokens: compiled.estimatedTokens,
            maxOutputTokens: agyOfficialBrief_1.DEFAULT_MAX_ADVISOR_OUTPUT_TOKENS,
            issuedAt: t,
            expiresAt: t + DEFAULT_TICKET_TTL_MS,
            ...(issuedGrant ? { grantId: issuedGrant.grantId } : {}),
            ...(modelRes.fallbackNotice ? { fallbackNotice: modelRes.fallbackNotice } : {}),
        };
        this.activeTicket = ticket;
        if (issuedGrant)
            this.activeGrant = issuedGrant;
        this.todayCount += 1;
        this.sessionCounts.set(input.sessionId, sessionUsed + 1);
        if (input.commandId) {
            this.commandCounts.set(input.commandId, (this.commandCounts.get(input.commandId) ?? 0) + 1);
        }
        this.pushAudit({
            ticketId: ticket.ticketId,
            sessionId: ticket.sessionId,
            trigger: ticket.trigger,
            model: ticket.resolvedModel,
            status: 'issued',
            estimatedInputTokens: ticket.estimatedInputTokens,
            timestamp: t,
        });
        return {
            ok: true,
            status: 200,
            code: 'TICKET_ISSUED',
            ticket,
            ...(loopEval ? { loopEvaluation: loopEval } : {}),
        };
    }
    settleTicket(ticketId, outcome) {
        this.pruneExpired();
        const t = this.now();
        const ticket = this.activeTicket;
        if (!ticket || ticket.ticketId !== ticketId) {
            return { ok: false, code: 'TICKET_NOT_FOUND' };
        }
        this.activeTicket = null;
        if (this.activeGrant && (!ticket.grantId || this.activeGrant.grantId === ticket.grantId)) {
            this.activeGrant.consumed = true;
            this.activeGrant = null;
        }
        if (outcome.rateLimitedOrForbidden) {
            this.cooldownUntil = t + this.settings.cooldownMinutes * 60000;
        }
        this.pushAudit({
            ticketId: ticket.ticketId,
            sessionId: ticket.sessionId,
            trigger: ticket.trigger,
            model: ticket.resolvedModel,
            status: outcome.status,
            estimatedInputTokens: ticket.estimatedInputTokens,
            ...(typeof outcome.actualInputTokens === 'number' ? { actualInputTokens: outcome.actualInputTokens } : {}),
            ...(typeof outcome.actualOutputTokens === 'number' ? { actualOutputTokens: outcome.actualOutputTokens } : {}),
            durationMs: Math.max(0, t - ticket.issuedAt),
            ...(outcome.error ? { error: outcome.error.slice(0, 300) } : {}),
            timestamp: t,
        });
        return { ok: true, code: 'SETTLED' };
    }
    async checkAccountParity(options) {
        return this.parityGuard.verifyBeforeCliCall({
            binPath: options?.binPath,
            checkCliStatus: () => (0, agyNativeDriver_1.checkAgyLoginStatus)(options?.binPath),
        });
    }
    async stopCliProcesses(options) {
        const killedProcesses = (0, agyNativeDriver_1.killAllActiveAgyProcesses)();
        const stoppedServer = await (0, agyNativeDriver_1.stopAgyBackgroundServer)(options?.binPath);
        this.cliLifecycle.forceStop(this.now);
        return {
            killedProcesses,
            stoppedServer,
            cliLifecycle: this.cliLifecycle.getSnapshot(),
        };
    }
    async executeAdvisoryViaCli(input) {
        const ticket = this.verifyTicket(input.ticketId);
        if (!ticket) {
            return {
                ok: false,
                code: 'AGY_TICKET_INVALID',
                error: 'No matching active advisory ticket.',
                ticketId: input.ticketId,
            };
        }
        const startupTimeoutMs = typeof input.startupTimeoutMs === 'number' && Number.isFinite(input.startupTimeoutMs)
            ? Math.max(0, input.startupTimeoutMs)
            : agyCliLifecycle_1.DEFAULT_AGY_CLI_STARTUP_TIMEOUT_MS;
        const execTimeoutMs = typeof input.timeoutMs === 'number' && Number.isFinite(input.timeoutMs)
            ? Math.max(1000, input.timeoutMs)
            : DEFAULT_CLI_EXEC_TIMEOUT_MS;
        // Extend ticket TTL so cold-start wakeup + account sync + model thinking never expire the ticket mid-flight.
        if (this.activeTicket && this.activeTicket.ticketId === ticket.ticketId) {
            const extendedExpiry = this.now() + startupTimeoutMs + execTimeoutMs + 30000;
            if (extendedExpiry > this.activeTicket.expiresAt) {
                this.activeTicket.expiresAt = extendedExpiry;
            }
        }
        const runner = input.runner ?? agyNativeDriver_1.runAgyNative;
        const res = await runner({
            prompt: ticket.compiledPrompt,
            cwd: input.cwd,
            modelSlug: ticket.resolvedModel,
            mode: 'plan',
            noServer: true,
            binPath: input.binPath,
            startupTimeoutMs,
            timeoutMs: execTimeoutMs,
        });
        const failureText = res.ok ? undefined : res.failureKind || res.stderr || 'CLI_EXECUTION_FAILED';
        this.settleTicket(ticket.ticketId, {
            status: res.ok ? 'completed' : 'failed',
            ...(typeof res.tokenUsage?.inputTokens === 'number'
                ? { actualInputTokens: res.tokenUsage.inputTokens }
                : {}),
            ...(typeof res.tokenUsage?.outputTokens === 'number'
                ? { actualOutputTokens: res.tokenUsage.outputTokens }
                : {}),
            rateLimitedOrForbidden: res.rateLimited || res.failureKind === 'rate_limited' || res.failureKind === 'auth_error',
            ...(failureText ? { error: failureText } : {}),
        });
        return {
            ok: res.ok,
            code: res.ok ? 'OK' : res.failureKind || 'AGY_CLI_FAILED',
            ticketId: ticket.ticketId,
            model: res.modelSlug ?? ticket.resolvedModel,
            finalText: res.finalText,
            tokenUsage: res.tokenUsage,
            durationMs: res.durationMs,
            ...(typeof res.startupWaitedMs === 'number' ? { startupWaitedMs: res.startupWaitedMs } : {}),
            ...(typeof res.startupAttempts === 'number' ? { startupAttempts: res.startupAttempts } : {}),
            ...(res.failureKind ? { failureKind: res.failureKind } : {}),
            ...(res.ok ? {} : { error: res.stderr }),
        };
    }
    getStatusSnapshot() {
        this.rolloverDayIfNeeded();
        this.pruneExpired();
        const snap = this.catalog.getCachedSnapshot();
        const preview = snap?.models.length
            ? this.settings.selectionMode === 'pinned' && this.settings.pinnedModelSlug
                ? snap.models.find((m) => m.slug.toLowerCase() === this.settings.pinnedModelSlug.toLowerCase())?.slug ??
                    snap.models[0].slug
                : snap.models[0].slug
            : undefined;
        return {
            providerId: 'agy_official',
            label: 'Agy Official',
            settings: this.getSettings(),
            emergencyStop: this.emergencyStop,
            cooldownUntil: this.cooldownUntil,
            activeTicketId: this.activeTicket?.ticketId ?? null,
            activeGrant: this.activeGrant ? { ...this.activeGrant } : null,
            counts: {
                today: this.todayCount,
                bySession: Object.fromEntries(this.sessionCounts.entries()),
            },
            catalog: snap,
            ...(preview ? { resolvedPreviewModel: preview } : {}),
            accountParity: this.parityGuard.getSnapshot(),
            cliLifecycle: this.cliLifecycle.getSnapshot(),
            audit: [...this.audit],
        };
    }
}
exports.AgyOfficialCoordinator = AgyOfficialCoordinator;
exports.sharedAgyOfficialCoordinator = new AgyOfficialCoordinator();
//# sourceMappingURL=agyOfficialCoordinator.js.map