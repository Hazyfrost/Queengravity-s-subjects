"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.ROUTING_CARD_HARD_TOKEN_CAP = exports.ROUTING_CARD_CACHE_FILENAME = void 0;
exports.renderRoutingCard = renderRoutingCard;
exports.writeRoutingCardCacheAtomic = writeRoutingCardCacheAtomic;
/**
 * Fixed-budget (<= 180 tokens, hard cap 200 tokens) Routing Card Renderer
 * and atomic `hub/routing-card-cache.json` materializer for zero-latency PreInvocation hook reads.
 */
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
const node_crypto_1 = require("node:crypto");
const contextCompactor_1 = require("../contextCompactor");
const billingResolver_1 = require("./billingResolver");
const contextBudgetGuard_1 = require("./contextBudgetGuard");
const profileUpdater_1 = require("./profileUpdater");
const pitfallExtractor_1 = require("./pitfallExtractor");
exports.ROUTING_CARD_CACHE_FILENAME = 'routing-card-cache.json';
exports.ROUTING_CARD_HARD_TOKEN_CAP = 200;
function fmtTokensK(tokens) {
    if (tokens <= 0)
        return '?';
    if (tokens >= 1000)
        return `${Math.round(tokens / 1000)}k`;
    return `${tokens}`;
}
function renderRoutingCard(input) {
    const nowMs = input.nowMs ?? Date.now();
    const maxTokens = Math.min(exports.ROUTING_CARD_HARD_TOKEN_CAP, input.maxTokens ?? 180);
    const maxEntries = Math.max(1, Math.min(6, input.maxEntries ?? 5));
    const disabledSet = new Set(input.disabledProviders ?? []);
    const profiles = (0, profileUpdater_1.listAllProfiles)(input.db);
    const pitfalls = (0, pitfallExtractor_1.listActivePitfalls)(input.db);
    // Index profiles & pitfalls by subagentId
    const bySubagent = new Map();
    for (const p of profiles) {
        const list = bySubagent.get(p.subagentId) ?? [];
        list.push(p);
        bySubagent.set(p.subagentId, list);
    }
    const pitfallBySubagent = new Map();
    for (const pf of pitfalls) {
        if (!pitfallBySubagent.has(pf.subagentId)) {
            pitfallBySubagent.set(pf.subagentId, pf);
        }
    }
    const circuitBySubagent = new Map();
    for (const c of input.openCircuits ?? []) {
        const sid = c.circuitKey.split('|')[0];
        if (sid && !circuitBySubagent.has(sid)) {
            circuitBySubagent.set(sid, c);
        }
    }
    // Build candidate entries from active (non-disabled, non-escalation_only) providers
    const candidates = [];
    for (const provider of input.providers) {
        if (!provider || !provider.id)
            continue;
        if (provider.escalation_only === true || provider.driver === 'agy_official_native')
            continue;
        if (provider.enabled === false || disabledSet.has(provider.id))
            continue;
        const primaryModel = Array.isArray(provider.models)
            ? provider.models.find((m) => m && m.available !== false) ?? provider.models[0]
            : undefined;
        if (!primaryModel?.id)
            continue;
        const subagentId = `${provider.id}:${primaryModel.id}`;
        const profList = bySubagent.get(subagentId) ?? [];
        const codeProf = profList.find((p) => p.taskType === 'coding' || p.taskType === 'refactoring');
        const retProf = profList.find((p) => p.taskType === 'retrieval' || p.taskType === 'analysis');
        const anyProf = profList[0];
        const codingScore = Math.round((codeProf?.qualityEma ?? anyProf?.qualityEma ?? 0.75) * 100) / 100;
        const retrievalScore = Math.round((retProf?.qualityEma ?? anyProf?.qualityEma ?? 0.75) * 100) / 100;
        const expRatio = (0, contextBudgetGuard_1.effectiveExpansionRatio)('coding', codeProf?.expansionEma ?? anyProf?.expansionEma, codeProf?.expansionP90Est ?? anyProf?.expansionP90Est);
        const safeInputTokens = (0, contextBudgetGuard_1.computeSafeInputTokens)(Number(primaryModel.context_window) || 32768, provider.driver, expRatio);
        const billingTag = (0, billingResolver_1.resolveEffectiveBillingTag)(provider, primaryModel);
        const billingLabel = (0, billingResolver_1.billingBadgeLabel)(billingTag);
        const openCircuit = circuitBySubagent.get(subagentId);
        let status = '正常';
        let circuitPenalty = 0;
        if (openCircuit && openCircuit.state === 'OPEN') {
            const remMin = Math.max(1, Math.ceil((openCircuit.cooldownMs - (nowMs - openCircuit.openedAtMs)) / 60000));
            status = `熔断(${remMin}m)`;
            circuitPenalty = -0.5;
        }
        else if (openCircuit && openCircuit.state === 'HALF_OPEN') {
            status = '探活中';
            circuitPenalty = -0.15;
        }
        const pitfall = pitfallBySubagent.get(subagentId)?.ruleText;
        const billingBonus = billingTag === 'free_verified' ? 0.15 : billingTag === 'paid_subscription' ? 0.08 : 0;
        const sampleBonus = profList.length > 0 ? 0.05 : 0;
        const rankScore = Math.max(codingScore, retrievalScore) + billingBonus + sampleBonus + circuitPenalty;
        candidates.push({
            subagentId,
            billingLabel,
            codingScore,
            retrievalScore,
            safeInputTokens,
            status,
            ...(pitfall ? { pitfall } : {}),
            rankScore,
        });
    }
    candidates.sort((a, b) => b.rankScore - a.rankScore);
    const selected = candidates.slice(0, maxEntries);
    const header = `[Subject Harness 路由卡 | ${(input.modeLabel || 'ORCHESTRATOR').toUpperCase()}]`;
    const footer = '提示: 大检索优先高安全输入节点；超限将自动预检拦截并给拆分建议。';
    const formatLine = (e) => {
        const tail = e.pitfall ? `避坑:${e.pitfall}` : e.status;
        return `- ${e.subagentId}[${e.billingLabel}] code:${e.codingScore.toFixed(2)} ret:${e.retrievalScore.toFixed(2)} 输入<=${fmtTokensK(e.safeInputTokens)} | ${tail}`;
    };
    // Enforce strict token budget <= maxTokens (hard cap 200)
    // Reserve deterministic, zero-timestamp `!AUTH:` line before truncation (prompt-cache safe).
    const keptEntries = [];
    const lines = [header];
    const cleanAuthAlerts = Array.from(new Set((input.authAlerts ?? [])
        .map((item) => String(item ?? '').trim())
        .filter((item) => item.length > 0 && !disabledSet.has(item.split('(')[0].trim()))))
        .sort((a, b) => a.localeCompare(b))
        .slice(0, 3);
    if (cleanAuthAlerts.length > 0) {
        lines.push(`!AUTH: ${cleanAuthAlerts.join(', ')} 需重登`);
    }
    for (const entry of selected) {
        const nextLine = formatLine(entry);
        const trialText = [...lines, nextLine, footer].join('\n');
        if ((0, contextCompactor_1.estimateTokens)(trialText) <= maxTokens) {
            lines.push(nextLine);
            keptEntries.push(entry);
        }
        else {
            break;
        }
    }
    if (keptEntries.length === 0 && selected.length > 0) {
        lines.push(formatLine(selected[0]));
        keptEntries.push(selected[0]);
    }
    lines.push(footer);
    const text = lines.join('\n');
    const estimatedTokens = (0, contextCompactor_1.estimateTokens)(text);
    const cardHash = (0, node_crypto_1.createHash)('sha256').update(text).digest('hex').slice(0, 12);
    return {
        version: 1,
        generatedAtMs: nowMs,
        cardHash,
        estimatedTokens,
        text,
        entries: keptEntries.map(({ rankScore: _rank, ...rest }) => rest),
    };
}
/** Atomically write `hub/routing-card-cache.json` (<= 2KB) so PreInvocation hook reads in <5ms. */
function writeRoutingCardCacheAtomic(hubDir, payload) {
    try {
        fs.mkdirSync(hubDir, { recursive: true, mode: 0o700 });
        const target = path.join(hubDir, exports.ROUTING_CARD_CACHE_FILENAME);
        const serialized = JSON.stringify(payload, null, 2) + '\n';
        const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tmp, serialized, { encoding: 'utf8', mode: 0o600 });
        try {
            fs.renameSync(tmp, target);
        }
        catch (err) {
            if (err && (err.code === 'EPERM' || err.code === 'EBUSY')) {
                // Windows: a concurrent reader can lock the target; fall back to a direct write.
                fs.writeFileSync(target, serialized, { encoding: 'utf8', mode: 0o600 });
                try {
                    fs.unlinkSync(tmp);
                }
                catch {
                    /* ignore cleanup error */
                }
            }
            else {
                throw err;
            }
        }
    }
    catch {
        /* best-effort cache refresh; never breaks execution */
    }
}
//# sourceMappingURL=routingCard.js.map