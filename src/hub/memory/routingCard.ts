/**
 * Fixed-budget (<= 180 tokens, hard cap 200 tokens) Routing Card Renderer
 * and atomic `hub/routing-card-cache.json` materializer for zero-latency PreInvocation hook reads.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import type { ProviderConfig } from '../types';
import { estimateTokens } from '../contextCompactor';
import type { SqliteDbHandle } from './sqliteAdapter';
import type { CapabilityCircuitState, PitfallRecord, RoutingCardPayload, SubagentProfileRecord } from './types';
import { billingBadgeLabel, resolveEffectiveBillingTag } from './billingResolver';
import { computeSafeInputTokens, effectiveExpansionRatio } from './contextBudgetGuard';
import { listAllProfiles } from './profileUpdater';
import { listActivePitfalls } from './pitfallExtractor';

export const ROUTING_CARD_CACHE_FILENAME = 'routing-card-cache.json';
export const ROUTING_CARD_HARD_TOKEN_CAP = 200;

function fmtTokensK(tokens: number): string {
  if (tokens <= 0) return '?';
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}k`;
  return `${tokens}`;
}

export interface RenderRoutingCardInput {
  db: SqliteDbHandle;
  providers: ProviderConfig[];
  disabledProviders?: string[];
  modeLabel?: string;
  openCircuits?: CapabilityCircuitState[];
  /** Enabled CLI providers requiring re-login (deterministic, zero timestamps, prompt-cache safe). */
  authAlerts?: string[];
  maxEntries?: number;
  maxTokens?: number;
  nowMs?: number;
}

export function renderRoutingCard(input: RenderRoutingCardInput): RoutingCardPayload {
  const nowMs = input.nowMs ?? Date.now();
  const maxTokens = Math.min(ROUTING_CARD_HARD_TOKEN_CAP, input.maxTokens ?? 180);
  const maxEntries = Math.max(1, Math.min(6, input.maxEntries ?? 5));
  const disabledSet = new Set(input.disabledProviders ?? []);
  const profiles = listAllProfiles(input.db);
  const pitfalls = listActivePitfalls(input.db);

  // Index profiles & pitfalls by subagentId
  const bySubagent = new Map<string, SubagentProfileRecord[]>();
  for (const p of profiles) {
    const list = bySubagent.get(p.subagentId) ?? [];
    list.push(p);
    bySubagent.set(p.subagentId, list);
  }
  const pitfallBySubagent = new Map<string, PitfallRecord>();
  for (const pf of pitfalls) {
    if (!pitfallBySubagent.has(pf.subagentId)) {
      pitfallBySubagent.set(pf.subagentId, pf);
    }
  }
  const circuitBySubagent = new Map<string, CapabilityCircuitState>();
  for (const c of input.openCircuits ?? []) {
    const sid = c.circuitKey.split('|')[0];
    if (sid && !circuitBySubagent.has(sid)) {
      circuitBySubagent.set(sid, c);
    }
  }

  // Build candidate entries from active (non-disabled, non-escalation_only) providers
  const candidates: Array<{
    subagentId: string;
    billingLabel: string;
    codingScore: number;
    retrievalScore: number;
    safeInputTokens: number;
    status: string;
    pitfall?: string;
    rankScore: number;
  }> = [];

  for (const provider of input.providers) {
    if (!provider || !provider.id) continue;
    if (provider.escalation_only === true || provider.driver === 'agy_official_native') continue;
    if (provider.enabled === false || disabledSet.has(provider.id)) continue;
    const primaryModel = Array.isArray(provider.models)
      ? provider.models.find((m) => m && m.available !== false) ?? provider.models[0]
      : undefined;
    if (!primaryModel?.id) continue;

    const subagentId = `${provider.id}:${primaryModel.id}`;
    const profList = bySubagent.get(subagentId) ?? [];
    const codeProf = profList.find((p) => p.taskType === 'coding' || p.taskType === 'refactoring');
    const retProf = profList.find((p) => p.taskType === 'retrieval' || p.taskType === 'analysis');
    const anyProf = profList[0];

    const codingScore = Math.round((codeProf?.qualityEma ?? anyProf?.qualityEma ?? 0.75) * 100) / 100;
    const retrievalScore = Math.round((retProf?.qualityEma ?? anyProf?.qualityEma ?? 0.75) * 100) / 100;
    const expRatio = effectiveExpansionRatio(
      'coding',
      codeProf?.expansionEma ?? anyProf?.expansionEma,
      codeProf?.expansionP90Est ?? anyProf?.expansionP90Est,
    );
    const safeInputTokens = computeSafeInputTokens(
      Number(primaryModel.context_window) || 32_768,
      provider.driver,
      expRatio,
    );
    const billingTag = resolveEffectiveBillingTag(provider, primaryModel);
    const billingLabel = billingBadgeLabel(billingTag);

    const openCircuit = circuitBySubagent.get(subagentId);
    let status = '正常';
    let circuitPenalty = 0;
    if (openCircuit && openCircuit.state === 'OPEN') {
      const remMin = Math.max(1, Math.ceil((openCircuit.cooldownMs - (nowMs - openCircuit.openedAtMs)) / 60_000));
      status = `熔断(${remMin}m)`;
      circuitPenalty = -0.5;
    } else if (openCircuit && openCircuit.state === 'HALF_OPEN') {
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

  const formatLine = (e: (typeof selected)[number]): string => {
    const tail = e.pitfall ? `避坑:${e.pitfall}` : e.status;
    return `- ${e.subagentId}[${e.billingLabel}] code:${e.codingScore.toFixed(2)} ret:${e.retrievalScore.toFixed(2)} 输入<=${fmtTokensK(e.safeInputTokens)} | ${tail}`;
  };

  // Enforce strict token budget <= maxTokens (hard cap 200)
  // Reserve deterministic, zero-timestamp `!AUTH:` line before truncation (prompt-cache safe).
  const keptEntries: typeof selected = [];
  const lines: string[] = [header];
  const cleanAuthAlerts = Array.from(
    new Set(
      (input.authAlerts ?? [])
        .map((item) => String(item ?? '').trim())
        .filter((item) => item.length > 0 && !disabledSet.has(item.split('(')[0].trim())),
    ),
  )
    .sort((a, b) => a.localeCompare(b))
    .slice(0, 3);
  if (cleanAuthAlerts.length > 0) {
    lines.push(`!AUTH: ${cleanAuthAlerts.join(', ')} 需重登`);
  }
  for (const entry of selected) {
    const nextLine = formatLine(entry);
    const trialText = [...lines, nextLine, footer].join('\n');
    if (estimateTokens(trialText) <= maxTokens) {
      lines.push(nextLine);
      keptEntries.push(entry);
    } else {
      break;
    }
  }
  if (keptEntries.length === 0 && selected.length > 0) {
    lines.push(formatLine(selected[0]));
    keptEntries.push(selected[0]);
  }
  lines.push(footer);

  const text = lines.join('\n');
  const estimatedTokens = estimateTokens(text);
  const cardHash = createHash('sha256').update(text).digest('hex').slice(0, 12);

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
export function writeRoutingCardCacheAtomic(hubDir: string, payload: RoutingCardPayload): void {
  try {
    fs.mkdirSync(hubDir, { recursive: true, mode: 0o700 });
    const target = path.join(hubDir, ROUTING_CARD_CACHE_FILENAME);
    const serialized = JSON.stringify(payload, null, 2) + '\n';
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, serialized, { encoding: 'utf8', mode: 0o600 });
    try {
      fs.renameSync(tmp, target);
    } catch (err: any) {
      if (err && (err.code === 'EPERM' || err.code === 'EBUSY')) {
        // Windows: a concurrent reader can lock the target; fall back to a direct write.
        fs.writeFileSync(target, serialized, { encoding: 'utf8', mode: 0o600 });
        try {
          fs.unlinkSync(tmp);
        } catch {
          /* ignore cleanup error */
        }
      } else {
        throw err;
      }
    }
  } catch {
    /* best-effort cache refresh; never breaks execution */
  }
}
