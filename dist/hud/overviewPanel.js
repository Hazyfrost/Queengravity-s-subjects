"use strict";
/**
 * Contract UI v1 §1.1–1.3 / §2 — redesigned Overview panel.
 * Contract UI v2 §5 — compact Global Analytics launcher card.
 *
 * Pure string renderer (no DOM access). Only relative imports allowed.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.CAPSULE_METRIC_OPTIONS = exports.ARCHITECTURE_MODE_OPTIONS = exports.METRIC_RANGE_OPTIONS = exports.HUD_FREE_BLUEPRINTS = void 0;
exports.parseHudFreeBatchKeys = parseHudFreeBatchKeys;
exports.hudProviderMatchesFreeBlueprint = hudProviderMatchesFreeBlueprint;
exports.activeRoutingTier = activeRoutingTier;
exports.resolveSessionSwarmSettings = resolveSessionSwarmSettings;
exports.renderRoutingStrip = renderRoutingStrip;
exports.activeRoutingMode = activeRoutingMode;
exports.renderRoutingModeToggle = renderRoutingModeToggle;
exports.normalizeMetricRange = normalizeMetricRange;
exports.renderMetricRangeSlider = renderMetricRangeSlider;
exports.renderMetricsCard = renderMetricsCard;
exports.activeArchitectureState = activeArchitectureState;
exports.renderSoloShortcut = renderSoloShortcut;
exports.renderCustomArchitectureEditor = renderCustomArchitectureEditor;
exports.renderPeerReviewRow = renderPeerReviewRow;
exports.renderAutoLevelRow = renderAutoLevelRow;
exports.renderUnavailableProvidersBanner = renderUnavailableProvidersBanner;
exports.renderArchitectureBar = renderArchitectureBar;
exports.renderBossAdvisorBadge = renderBossAdvisorBadge;
exports.renderBossManagerCard = renderBossManagerCard;
exports.renderMainAgentStatus = renderMainAgentStatus;
exports.renderOverviewHeader = renderOverviewHeader;
exports.formatTokenSpeed = formatTokenSpeed;
exports.computeDefaultGroupSelection = computeDefaultGroupSelection;
exports.computeAllGroupProviderIds = computeAllGroupProviderIds;
exports.mergeProviderPriorityOrder = mergeProviderPriorityOrder;
exports.normalizeCapsuleMetric = normalizeCapsuleMetric;
exports.renderLocalModelIdleCard = renderLocalModelIdleCard;
exports.renderTraeWorkerPanel = renderTraeWorkerPanel;
exports.renderSwarmCard = renderSwarmCard;
exports.renderSwarmModal = renderSwarmModal;
exports.renderOverviewResilienceBadge = renderOverviewResilienceBadge;
exports.renderOverviewAuthAlertBanner = renderOverviewAuthAlertBanner;
exports.renderOverviewPanel = renderOverviewPanel;
exports.renderFreeAuthModal = renderFreeAuthModal;
exports.renderProviderContextMenu = renderProviderContextMenu;
const types_1 = require("./types");
const sourceDock_1 = require("./sourceDock");
const taskDrawer_1 = require("./taskDrawer");
const pricingFormat_1 = require("./pricingFormat");
const sessionBinding_1 = require("./sessionBinding");
const resilienceBadge_1 = require("./resilienceBadge");
function parseHudFreeBatchKeys(rawText) {
    const items = [];
    const unmatched = [];
    const seen = new Set();
    const lines = String(rawText || '').split(/\r?\n/);
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#') || line.startsWith('//'))
            continue;
        const sepMatch = /^([^=,\t]+?)\s*=\s*(.+)$/.exec(line) ||
            /^([^=,\t]+)\s*:\s*(.+)$/.exec(line) ||
            /^([^,]+?)\s*,\s*(.+)$/.exec(line) ||
            /^([^\t]+?)\t\s*(.+)$/.exec(line);
        if (!sepMatch) {
            unmatched.push(line.slice(0, 32));
            continue;
        }
        const rawKey = sepMatch[1].trim().toLowerCase().replace(/^["']|["']$/g, '');
        const apiKey = sepMatch[2].trim().replace(/^["']|["']$/g, '');
        if (!rawKey || !apiKey)
            continue;
        const normalized = rawKey.replace(/[^a-z0-9]+/g, '');
        const bp = exports.HUD_FREE_BLUEPRINTS.find((b) => {
            const idNorm = b.id.toLowerCase().replace(/[^a-z0-9]+/g, '');
            const lblNorm = b.label.toLowerCase().replace(/[^a-z0-9]+/g, '');
            return b.id.toLowerCase() === rawKey || idNorm === normalized || lblNorm === normalized || lblNorm.includes(normalized) || idNorm.includes(normalized);
        });
        if (!bp) {
            unmatched.push(sepMatch[1].trim());
            continue;
        }
        if (seen.has(bp.id))
            continue;
        seen.add(bp.id);
        items.push({ ...bp, apiKey });
    }
    return { items, unmatched };
}
/** REQ-035 / REQ-055 — 19 built-in free API provider blueprints (self-contained for HUD bundle). */
exports.HUD_FREE_BLUEPRINTS = [
    { id: 'google_gemini', label: 'Google AI Studio', apiFormat: 'google', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', defaultModel: 'gemini-3.5-flash-lite' },
    { id: 'nvidia_nim', label: 'NVIDIA NIM', apiFormat: 'openai', baseUrl: 'https://integrate.api.nvidia.com/v1', defaultModel: 'deepseek-ai/deepseek-r1' },
    { id: 'cloudflare_workers_ai', label: 'Cloudflare Workers AI', apiFormat: 'openai', baseUrl: 'https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/v1', defaultModel: '@cf/meta/llama-3.3-70b-instruct-fp8-fast' },
    { id: 'groq_free', label: 'Groq (Free)', apiFormat: 'openai', baseUrl: 'https://api.groq.com/openai/v1', defaultModel: 'llama-3.3-70b-versatile' },
    { id: 'zai_anthropic', label: 'Z.AI (GLM)', apiFormat: 'anthropic', baseUrl: 'https://api.z.ai/api/anthropic', defaultModel: 'glm-4.5-air' },
    { id: 'openrouter_free', label: 'OpenRouter (:free)', apiFormat: 'openai', baseUrl: 'https://openrouter.ai/api/v1', defaultModel: 'z-ai/glm-5.3:free' },
    { id: 'modelscope_free', label: 'ModelScope (Free)', apiFormat: 'openai', baseUrl: 'https://api-inference.modelscope.cn/v1', defaultModel: 'Qwen/Qwen2.5-Coder-32B-Instruct' },
    { id: 'kilo_gateway', label: 'Kilo AI Gateway', apiFormat: 'openai', baseUrl: 'https://api.kilo.ai/api/gateway/v1', defaultModel: 'kilo/auto' },
    { id: 'vercel_ai_gateway', label: 'Vercel AI Gateway', apiFormat: 'openai', baseUrl: 'https://ai-gateway.vercel.sh/v1', defaultModel: 'openai/gpt-4o-mini' },
    { id: 'meganova_free', label: 'MegaNova AI', apiFormat: 'openai', baseUrl: 'https://api.meganova.ai/v1', defaultModel: 'meganova-free-default' },
    { id: 'ovh_ai_endpoints', label: 'OVH AI Endpoints', apiFormat: 'openai', baseUrl: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1', defaultModel: 'Meta-Llama-3_3-70B-Instruct' },
    { id: 'cerebras_free', label: 'Cerebras (Free)', apiFormat: 'openai', baseUrl: 'https://api.cerebras.ai/v1', defaultModel: 'llama-3.3-70b' },
    { id: 'sambanova_free', label: 'SambaNova (Free)', apiFormat: 'openai', baseUrl: 'https://api.sambanova.ai/v1', defaultModel: 'Meta-Llama-3.3-70B-Instruct' },
    { id: 'github_models', label: 'GitHub Models', apiFormat: 'openai', baseUrl: 'https://models.inference.ai.azure.com', defaultModel: 'gpt-4o-mini' },
    { id: 'huggingface_router', label: 'HuggingFace Router', apiFormat: 'openai', baseUrl: 'https://router.huggingface.co/v1', defaultModel: 'Qwen/Qwen2.5-Coder-32B-Instruct' },
    { id: 'mistral_free', label: 'Mistral (Free)', apiFormat: 'openai', baseUrl: 'https://api.mistral.ai/v1', defaultModel: 'codestral-latest' },
    { id: 'siliconflow_free', label: 'SiliconFlow (Free)', apiFormat: 'openai', baseUrl: 'https://api.siliconflow.cn/v1', defaultModel: 'Qwen/Qwen2.5-7B-Instruct' },
    { id: 'opencode_go', label: 'OpenCode Go', apiFormat: 'openai', baseUrl: 'https://opencode.ai/inference/go/v1', defaultModel: 'opencode-go-default' },
    { id: 'freeai_free', label: 'FreeAI.com (Free)', apiFormat: 'openai', baseUrl: 'https://www.freeai.com/api/v1', defaultModel: 'auto/coding:free' },
];
const HUD_FREE_PROVIDER_ALIASES = {
    opencode_go: 'opencode_go',
    openrouter: 'openrouter_free',
    groq: 'groq_free',
    cerebras: 'cerebras_free',
    sambanova: 'sambanova_free',
    github: 'github_models',
    cloudflare: 'cloudflare_workers_ai',
    huggingface: 'huggingface_router',
    hf: 'huggingface_router',
    mistral: 'mistral_free',
    siliconflow: 'siliconflow_free',
    zai: 'zai_anthropic',
    z_ai: 'zai_anthropic',
    modelscope: 'modelscope_free',
    kilo: 'kilo_gateway',
    vercel: 'vercel_ai_gateway',
    meganova: 'meganova_free',
    ovh: 'ovh_ai_endpoints',
    freeai: 'freeai_free',
    google: 'google_gemini',
    gemini: 'google_gemini',
    nvidia: 'nvidia_nim',
    nim: 'nvidia_nim',
};
function normalizeHudFreeId(value) {
    return String(value || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}
/** Match an existing provider id to a free blueprint (aliases/normalized ids incl. opencode-go). */
function hudProviderMatchesFreeBlueprint(blueprintId, providerId) {
    const bpNorm = normalizeHudFreeId(blueprintId);
    const provNorm = normalizeHudFreeId(providerId);
    if (!bpNorm || !provNorm)
        return false;
    if (bpNorm === provNorm)
        return true;
    if (HUD_FREE_PROVIDER_ALIASES[provNorm] === bpNorm)
        return true;
    const bp = exports.HUD_FREE_BLUEPRINTS.find((entry) => normalizeHudFreeId(entry.id) === bpNorm);
    return Boolean(bp && normalizeHudFreeId(bp.label) === provNorm);
}
const CATEGORY_LABELS = {
    native: 'Native',
    official: 'Official API',
    cli: 'Agent CLI',
    relay: 'Relays',
    local: 'Local Models',
    ide: 'IDE Worker',
};
function toIconMap(iconUrls) {
    if (!iconUrls)
        return undefined;
    if (iconUrls instanceof Map)
        return iconUrls;
    const map = new Map();
    for (const [k, v] of Object.entries(iconUrls)) {
        if (typeof v === 'string' && v)
            map.set(k, v);
    }
    return map;
}
function iconMap(deps) {
    return toIconMap(deps.iconUrls);
}
function categoryOf(provider) {
    if (provider.id === 'agy_official' || provider.category === 'native')
        return 'native';
    if (provider.driver === 'ide' || provider.category === 'ide')
        return 'ide';
    if (provider.category)
        return provider.category;
    if (provider.driver === 'cli_subagent')
        return 'cli';
    if (provider.endpoint)
        return 'relay';
    return 'official';
}
const ROUTING_TIER_OPTIONS = [
    { id: 'free_first', label: 'Free First' },
    { id: 'cheap_workhorse', label: 'Workhorse' },
];
function normalizeRoutingTierTarget(raw) {
    const target = String(raw ?? '').trim().toLowerCase();
    if (!target)
        return null;
    const normalized = target.startsWith('tier:') ? target.slice('tier:'.length) : target;
    if (normalized === 'free_first')
        return 'free_first';
    if (normalized === 'cheap_workhorse' || normalized === 'workbuddy_cli')
        return 'cheap_workhorse';
    return null;
}
const ROUTING_TIER_TITLES = {
    free_first: '软加权偏好：优先每日限额与免费积分，不阻断付费回退',
    cheap_workhorse: '软加权偏好：偏向主力高能力模型，保留每日限额优势且不阻断免费/付费模型',
};
/**
 * Broad tier preferences (`free_first` / `cheap_workhorse` / `workbuddy_cli` / `tier:*`,
 * incl. hyphenated aliases) are soft weighting biases — they must never surface as a
 * hard `Locked: <target>` lock.
 */
function isSoftRoutingPreferenceTarget(raw) {
    const value = String(raw ?? '').trim().toLowerCase();
    if (!value)
        return false;
    if (normalizeRoutingTierTarget(value) !== null)
        return true;
    const normalized = value.replace(/^tier:/, '').replace(/[\s-]+/g, '_');
    return [
        'free',
        'free_first',
        'freefirst',
        'prefer_free',
        'workhorse',
        'workhorse_cli',
        'cheap_workhorse',
        'cheap',
        'workbuddy_cli',
    ].includes(normalized);
}
/** Resolve the active routing tier (legacy `workbuddy_cli` maps to `cheap_workhorse`). */
function activeRoutingTier(snapshot) {
    const routing = snapshot?.state?.routing;
    if (!routing)
        return null;
    if (routing.allowAgentPickEngine === true)
        return null;
    return normalizeRoutingTierTarget(routing.lockedTarget);
}
/** REQ-059 — Resolve per-session Swarm settings from HubPublicSnapshot. */
function resolveSessionSwarmSettings(snapshot, sessionId) {
    const sid = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : 'default';
    const map = snapshot?.state
        ?.sessionSettings;
    const entry = map && typeof map === 'object' ? map[sid] : undefined;
    return {
        enabled: entry?.swarmEnabled === true,
        exclusiveWrite: typeof entry?.swarmExclusiveWrite === 'boolean' ? entry.swarmExclusiveWrite : true,
        allowWorkerSpawn: entry?.swarmAllowWorkerSpawn === true,
    };
}
/** Contract UI v3.3 §3.1 — 2-state sliding routing tier toggle (`Free First` ⇄ `Workhorse`) + REQ-059 Swarm toggle. */
function renderRoutingStrip(snapshot, sessionId) {
    const routing = snapshot?.state?.routing;
    const active = activeRoutingTier(snapshot);
    const swarmCfg = resolveSessionSwarmSettings(snapshot, sessionId);
    const unlocked = routing
        ? typeof routing.allowAgentPickEngine === 'boolean'
            ? routing.allowAgentPickEngine
            : !routing.lockedTarget ||
                ['auto', 'unlock', 'none'].includes(String(routing.lockedTarget).trim().toLowerCase())
        : true;
    const rawTarget = unlocked ? '' : String(routing?.lockedTarget ?? '').trim();
    const normalizedRaw = rawTarget.toLowerCase().replace(/^tier:/, '');
    // Only a specific single provider / custom target is a hard lock; broad tier
    // preferences are soft weighting modes and never render `Locked: ...`.
    const lockedTarget = rawTarget &&
        normalizedRaw !== 'auto' &&
        normalizedRaw !== 'unlock' &&
        normalizedRaw !== 'none' &&
        !isSoftRoutingPreferenceTarget(rawTarget)
        ? rawTarget
        : '';
    const options = ROUTING_TIER_OPTIONS.map((tier) => {
        const isActive = tier.id === active;
        return (`<button type="button" class="agy-hub-tier-option${isActive ? ' agy-hub-active' : ''}" ` +
            `data-agy-hub-control="tier" data-agy-hub-value="${(0, types_1.esc)(tier.id)}" ` +
            `title="${(0, types_1.esc)(ROUTING_TIER_TITLES[tier.id])}" ` +
            `aria-pressed="${isActive ? 'true' : 'false'}">${(0, types_1.esc)(tier.label)}</button>`);
    }).join('');
    const thumbTransform = active === 'cheap_workhorse' ? 'transform:translateX(100%)' : 'transform:translateX(0)';
    const thumbStyle = active === null ? `${thumbTransform};opacity:0` : thumbTransform;
    const lockedNote = lockedTarget
        ? `<span class="agy-hub-tier-locked-note" title="Locked routing target">Locked: ${(0, types_1.esc)(lockedTarget)}</span>` +
            `<button type="button" class="agy-hub-tier-unlock" data-agy-hub-control="routing-unlock" title="Switch routing back to Agent Auto">Unlock</button>`
        : '';
    const swarmToggle = `<button type="button" class="agy-hub-swarm-toggle${swarmCfg.enabled ? ' agy-swarm-on' : ''}" ` +
        `data-agy-hub-control="swarm-toggle" aria-pressed="${swarmCfg.enabled ? 'true' : 'false'}" ` +
        `title="Per-session Swarm mode (excludes IDE subagents)">` +
        `<span class="agy-hub-swarm-dot" aria-hidden="true"></span>` +
        `<span>Swarm ${swarmCfg.enabled ? 'ON' : 'OFF'}</span>` +
        `</button>`;
    return (`<div class="agy-hub-routing-strip">` +
        `<div class="agy-hub-tier-toggle" role="group" aria-label="Routing Tier" data-agy-active-tier="${active ?? 'none'}"` +
        `${lockedTarget ? ` data-agy-locked-target="${(0, types_1.esc)(lockedTarget)}"` : ''}>` +
        `<span class="agy-hub-tier-thumb" style="${thumbStyle}" aria-hidden="true"></span>` +
        options +
        `</div>` +
        swarmToggle +
        lockedNote +
        `</div>`);
}
/** Resolve the active routing mode (`locked` vs `auto`) from hub state. */
function activeRoutingMode(snapshot) {
    const routing = snapshot?.state?.routing;
    if (!routing)
        return 'auto';
    if (typeof routing.allowAgentPickEngine === 'boolean') {
        return routing.allowAgentPickEngine ? 'auto' : 'locked';
    }
    const target = String(routing.lockedTarget || '').trim().toLowerCase();
    const isUnlocked = !target || target === 'auto' || target === 'unlock' || target === 'none';
    return isUnlocked ? 'auto' : 'locked';
}
/** Contract UI v3.5 §2.5 — 2-state sliding routing mode toggle (`Locked` ⇄ `Agent Auto`). */
function renderRoutingModeToggle(snapshot) {
    const mode = activeRoutingMode(snapshot);
    const options = [
        { id: 'locked', label: 'Locked' },
        { id: 'auto', label: 'Agent Auto' },
    ]
        .map((opt) => {
        const isActive = opt.id === mode;
        return (`<button type="button" class="agy-hub-mode-option${isActive ? ' agy-hub-active' : ''}" ` +
            `data-agy-hub-control="routing-mode" data-agy-hub-value="${opt.id}" ` +
            `aria-pressed="${isActive ? 'true' : 'false'}">${opt.label}</button>`);
    })
        .join('');
    return (`<div class="agy-hub-routing-mode" role="group" aria-label="Routing Mode" data-agy-active-mode="${mode}">` +
        `<span class="agy-hub-mode-thumb" style="transform:translateX(${mode === 'auto' ? '100%' : '0'})" aria-hidden="true"></span>` +
        options +
        `</div>`);
}
function activeCount(activities) {
    return activities.filter((a) => a.status === 'running' || a.status === 'waiting').length;
}
/** Contract UI v3.4 §3.2 — 4-stop cumulative metrics ranges. */
exports.METRIC_RANGE_OPTIONS = [
    { id: 'today', label: 'Today' },
    { id: 'yesterday', label: 'Yesterday' },
    { id: '7d', label: '7D' },
    { id: '30d', label: '30D' },
];
function normalizeMetricRange(value) {
    if (value === 'yesterday' || value === '7d' || value === '30d')
        return value;
    return 'today';
}
/** Contract UI v3.4 §3.2 — 4-stop sliding range toggle (`Today` | `Yesterday` | `7D` | `30D`). */
function renderMetricRangeSlider(active) {
    const range = normalizeMetricRange(active);
    const idx = Math.max(0, exports.METRIC_RANGE_OPTIONS.findIndex((r) => r.id === range));
    const options = exports.METRIC_RANGE_OPTIONS.map((r) => {
        const isActive = r.id === range;
        return (`<button type="button" class="agy-hub-range-option${isActive ? ' agy-hub-active' : ''}" ` +
            `data-agy-hub-control="metric-range" data-agy-hub-value="${(0, types_1.esc)(r.id)}" ` +
            `aria-pressed="${isActive ? 'true' : 'false'}">${(0, types_1.esc)(r.label)}</button>`);
    }).join('');
    return (`<div class="agy-hub-range-toggle" role="group" aria-label="Metrics Range" data-agy-active-range="${(0, types_1.esc)(range)}">` +
        `<span class="agy-hub-range-thumb" style="transform:translateX(${idx * 100}%)" aria-hidden="true"></span>` +
        options +
        `</div>`);
}
/** Contract UI v3.4 §3.2 — unified range-slider metrics card with integrated Open Analytics. */
function renderMetricsCard(opts) {
    const range = normalizeMetricRange(opts.activeRange);
    const expanded = opts.expanded === true;
    const scope = opts.scope === 'overview' ? 'overview' : 'provider';
    const providerId = opts.providerId || scope;
    const runSub = opts.runSub
        ? `<span class="agy-hub-tile-sub">${(0, types_1.esc)(opts.runSub)}</span>`
        : '';
    return (`<div class="agy-hub-card agy-hub-metrics-card" data-agy-metrics-scope="${(0, types_1.esc)(scope)}" data-agy-metric-range="${(0, types_1.esc)(range)}">` +
        renderMetricRangeSlider(range) +
        `<div class="agy-hub-tile-grid agy-hub-tile-grid--3" data-agy-provider-metrics="${(0, types_1.esc)(providerId)}">` +
        `<div class="agy-hub-tile agy-hub-tile--run"><span class="agy-hub-tile-label">This Run</span>` +
        `<span class="agy-hub-tile-value agy-hub-tabular">${(0, types_1.esc)((0, types_1.formatTokens)(opts.runTokens))}</span>` +
        runSub +
        `</div>` +
        `<div class="agy-hub-tile agy-hub-tile--tokens"><span class="agy-hub-tile-label">Tokens</span>` +
        `<span class="agy-hub-tile-value agy-hub-tabular">${(0, types_1.esc)((0, types_1.formatTokens)(opts.tokens))}</span>` +
        `</div>` +
        `<div class="agy-hub-tile agy-hub-tile--spent"><span class="agy-hub-tile-label">Spent</span>` +
        `<span class="agy-hub-tile-value agy-hub-tabular">${(0, types_1.esc)(opts.spendLabel || '\u2014')}</span>` +
        `</div>` +
        `</div>` +
        `<div class="agy-hub-metrics-actions">` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--sm agy-hub-analytics-open-btn${expanded ? ' agy-hub-active' : ''}" data-agy-hub-control="toggle-stats">${expanded ? 'Close Analytics' : 'Open Analytics \u2197'}</button>` +
        `</div>` +
        `</div>`);
}
exports.ARCHITECTURE_MODE_OPTIONS = [
    { id: 'solo', label: 'Solo', hint: 'Main agent only \u2014 no subagent dispatch' },
    { id: 'auto', label: 'Auto', hint: 'Works directly on small jobs; dispatches once a conversation turns into a big one' },
    { id: 'demiurge', label: 'Demiurge', hint: 'Forced tool use: Hub MCP only; no direct work' },
    { id: 'orchestrator', label: 'Orchestrator', hint: 'Planned DAG with parallel workers' },
    { id: 'boss', label: 'BOSS', hint: 'Dispatch and verify only' },
    { id: 'custom', label: 'Custom', hint: 'User-defined structured rules' },
];
function activeArchitectureState(snapshot, opts) {
    const scopedSessionId = opts?.hudScopeMode !== 'global' ? String(opts?.activeSessionId ?? '').trim() : '';
    const sessionArchitecture = scopedSessionId
        ? snapshot?.state?.sessionSettings?.[scopedSessionId]?.architecture
        : undefined;
    const arch = sessionArchitecture ?? snapshot?.state?.architecture;
    const mode = (0, types_1.normalizeHudArchitectureMode)(arch?.mode);
    const prevRaw = arch?.previousNonSoloMode;
    const previousNonSoloMode = prevRaw === 'auto' || prevRaw === 'demiurge' || prevRaw === 'orchestrator' || prevRaw === 'boss' || prevRaw === 'custom'
        ? prevRaw
        : mode === 'solo'
            ? 'demiurge'
            : undefined;
    return {
        mode,
        ...(previousNonSoloMode ? { previousNonSoloMode } : {}),
        customRule: (0, types_1.normalizeHudCustomRule)(arch?.customRule, (0, types_1.createDefaultHudCustomRule)()),
        strictRestrictions: mode !== 'solo' && mode !== 'custom' && arch?.strictRestrictions === true,
    };
}
const STRICT_RESTRICTIONS_TITLES = {
    solo: 'Strict restrictions cannot be enabled in Solo or Custom mode',
    custom: 'Strict restrictions cannot be enabled in Solo or Custom mode',
    demiurge: 'Strict: block repetitive loops & direct code/config/test edits (.md docs, small reads, local verify allowed)',
    orchestrator: 'Strict: block direct large reads, shell commands & agy-fast; all recon/read/edit/test via Hub subagents',
    boss: "Strict: full direct I/O block + mandatory Contract v1 TaskPacket + project verification 'passed' gate before completion",
    auto: 'Strict: enforce Demiurge strict rules once upgraded to project level',
};
function architectureLabel(mode) {
    return exports.ARCHITECTURE_MODE_OPTIONS.find((option) => option.id === mode)?.label ?? 'Demiurge';
}
/** REQ-005 \u2014 prominent Solo shortcut: switches to Solo and one-click restores the previous non-solo mode. */
function renderSoloShortcut(snapshot, opts) {
    const arch = activeArchitectureState(snapshot, opts);
    const isSolo = arch.mode === 'solo';
    const restoreMode = arch.previousNonSoloMode ?? 'demiurge';
    const restoreLabel = architectureLabel(restoreMode);
    const label = 'Solo';
    const title = isSolo
        ? `Restore ${restoreLabel} architecture`
        : 'Switch to Solo mode (subagent dispatch disabled)';
    return (`<button type="button" class="agy-hub-solo-btn${isSolo ? ' agy-hub-solo-btn--active' : ''}" ` +
        `data-agy-hub-control="toggle-solo" data-agy-hub-value="${isSolo ? 'restore' : 'solo'}" ` +
        `aria-pressed="${isSolo ? 'true' : 'false'}" title="${(0, types_1.esc)(title)}">${(0, types_1.esc)(label)}</button>`);
}
/** REQ-022 \u2014 collapsed structured Custom architecture rule editor. */
function renderCustomArchitectureEditor(snapshot, mode, opts) {
    const arch = activeArchitectureState(snapshot, opts);
    const activeMode = mode ?? arch.mode;
    const rule = arch.customRule;
    return (`<details class="agy-hub-arch-custom" data-agy-hub-arch-custom="${(0, types_1.esc)(activeMode)}"${activeMode === 'custom' ? ' open' : ''}>` +
        `<summary>Custom Rule</summary>` +
        `<div class="agy-hub-arch-custom-body">` +
        `<label class="agy-hub-arch-check"><input type="checkbox" data-agy-hub-input="arch-allow-subagents"${rule.allowSubagents ? ' checked' : ''}> Allow subagents</label>` +
        `<label class="agy-hub-arch-check"><input type="checkbox" data-agy-hub-input="arch-allow-dag"${rule.allowDagOrchestrator ? ' checked' : ''}> Allow DAG orchestration</label>` +
        `<label class="agy-hub-arch-check"><input type="checkbox" data-agy-hub-input="arch-blind-main"${rule.blindMainAgent ? ' checked' : ''}> Blind main agent (manifests only)</label>` +
        `<label class="agy-hub-arch-field"><span>Max subagent turns</span><input type="number" min="1" max="100" data-agy-hub-input="arch-max-turns" value="${rule.maxSubagentTurns ?? ''}" placeholder="default"></label>` +
        `<label class="agy-hub-arch-field"><span>Allowed tiers (comma separated)</span><input type="text" data-agy-hub-input="arch-allowed-tiers" value="${(0, types_1.esc)((rule.allowedTiers ?? []).join(', '))}" placeholder="tier_fast, tier_standard"></label>` +
        `<label class="agy-hub-arch-field"><span>Custom prompt snippet</span><textarea data-agy-hub-input="arch-prompt-snippet" rows="2" maxlength="2000" placeholder="Optional instruction appended to dispatch prompts">${(0, types_1.esc)(rule.customPromptSnippet ?? '')}</textarea></label>` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="arch-custom-save">Save Custom Rule</button>` +
        `</div>` +
        `</details>`);
}
/** REQ-023 \u2014 bounded peer-review toggle; disabled/greyed while Solo is active. */
function renderPeerReviewRow(snapshot, opts) {
    const arch = activeArchitectureState(snapshot, opts);
    const policy = (0, types_1.normalizeHudPeerReviewPolicy)(snapshot?.state?.peerReview);
    const disabled = arch.mode === 'solo';
    const on = policy.enabled && !disabled;
    return (`<div class="agy-hub-peer-review" data-agy-peer-review="${policy.enabled ? 'on' : 'off'}" data-agy-peer-review-disabled="${disabled ? 'true' : 'false'}">` +
        `<div class="agy-hub-pr-main">` +
        `<span class="agy-hub-pr-label">Peer Review</span>` +
        `<span class="agy-hub-pr-meta">${policy.maxRounds} round${policy.maxRounds === 1 ? '' : 's'} \u00b7 \u2264$${policy.maxReviewCostUsd.toFixed(2)}</span>` +
        `<span class="agy-hub-head-spacer"></span>` +
        `<button type="button" role="switch" class="agy-hub-pr-switch${on ? ' agy-hub-on' : ''}" ` +
        `data-agy-hub-control="peer-review-toggle" data-agy-hub-value="${policy.enabled ? '0' : '1'}" ` +
        `aria-checked="${on ? 'true' : 'false'}" aria-label="Peer Review"` +
        `${disabled ? ' disabled aria-disabled="true"' : ''} ` +
        `title="${disabled ? 'Disabled in Solo mode' : 'Use another subagent to review and verify (bounded)'}">` +
        `<span class="agy-hub-pr-thumb" aria-hidden="true"></span>` +
        `</button>` +
        `</div>` +
        (disabled
            ? `<div class="agy-hub-pr-hint" data-agy-pr-hint="solo">Disabled in Solo mode \u2014 switch architecture to enable.</div>`
            : '') +
        `</div>`);
}
const AUTO_LEVEL_REASON_LABELS = {
    files: 'more than 5 files changed',
    verify: 'tests or build failed twice',
    dag: 'multi-task plan submitted',
    request: 'you asked for it',
    panel: 'you chose it',
};
/** Auto mode only: this conversation's level and a switch to pin the other one. */
function renderAutoLevelRow(snapshot, opts) {
    if (activeArchitectureState(snapshot, opts).mode !== 'auto')
        return '';
    const sessionId = opts?.hudScopeMode !== 'global' ? String(opts?.activeSessionId ?? '').trim() : '';
    if (!sessionId) {
        return (`<div class="agy-hub-auto-level" data-agy-auto-level="none">` +
            `<span class="agy-hub-auto-level-text">Each conversation starts light and moves up when the work grows.</span></div>`);
    }
    const auto = snapshot?.state
        ?.sessionSettings?.[sessionId]?.auto;
    const level = auto?.level === 'project' ? 'project' : 'light';
    const reason = auto ? AUTO_LEVEL_REASON_LABELS[auto.reason] : undefined;
    const label = level === 'project' ? 'Project' : 'Light';
    return (`<div class="agy-hub-auto-level" data-agy-auto-level="${level}">` +
        `<span class="agy-hub-auto-level-text">Level: <b>${label}</b>${reason ? ` (${(0, types_1.esc)(reason)})` : ''}</span>` +
        `<button type="button" class="agy-hub-arch-mode-btn" data-agy-hub-control="auto-level" ` +
        `data-agy-hub-value="${level === 'project' ? 'light' : 'project'}" ` +
        `title="Keeps this conversation at the level you choose">` +
        `${level === 'project' ? 'Switch to Light' : 'Switch to Project'}</button></div>`);
}
/** Primary non-solo execution architecture buttons (Gemini Lead is initiated only from Gemini-Advisor). */
const PRIMARY_ARCHITECTURE_MODES = [
    'demiurge',
    'orchestrator',
    'auto',
];
/** REQ-005 / REQ-022 / REQ-023 — compact architecture bar rendered directly above the metrics/stats card. */
function hudProviderReasonZh(reason) {
    switch (reason) {
        case 'not_logged_in':
            return '未登录';
        case 'membership_required':
            return '需会员';
        case 'no_credits':
            return '积分不足';
        case 'quota_exhausted':
            return '等待额度刷新';
        case 'rate_limited':
            return '限流中';
        case 'model_unavailable':
            return '模型已下架';
        default:
            return '调用失败暂避';
    }
}
function renderUnavailableProvidersBanner(snapshot, nowMs = Date.now()) {
    const availMap = snapshot?.state?.providerAvailability;
    if (!availMap || typeof availMap !== 'object')
        return '';
    const items = Object.values(availMap).filter((rec) => {
        if (!rec || rec.status !== 'unavailable' || rec.acknowledgedByUserAt)
            return false;
        if (rec.recoverAt) {
            const ms = Date.parse(rec.recoverAt);
            if (Number.isFinite(ms) && ms <= nowMs)
                return false;
        }
        return true;
    });
    if (items.length === 0)
        return '';
    const chips = items
        .map((rec) => `<button type="button" class="agy-hub-unavail-chip" data-agy-hub-control="open-unavail-provider" ` +
        `data-agy-hub-value="${(0, types_1.esc)(rec.providerId)}" title="${(0, types_1.esc)(rec.detail || rec.actionHint)}">` +
        `${(0, types_1.esc)((0, types_1.providerDisplayLabel)(rec.providerId))}（${(0, types_1.esc)(hudProviderReasonZh(rec.reason))}）</button>`)
        .join('');
    return (`<div class="agy-hub-unavail-banner" data-agy-unavail-banner="1" role="status">` +
        `<div class="agy-hub-unavail-banner-main">` +
        `<span class="agy-hub-unavail-banner-title">⚠ ${items.length} 个供应商暂时不可用（已移出自动派发池）：</span>` +
        `<div class="agy-hub-unavail-chips">${chips}</div>` +
        `</div>` +
        `<button type="button" class="agy-hub-unavail-ack-btn" data-agy-hub-control="ack-provider-alerts" ` +
        `title="确认已知晓并清除胶囊红圈与横幅">已查看</button>` +
        `</div>`);
}
function renderArchitectureBar(snapshotOrDeps) {
    const snapshot = snapshotOrDeps && typeof snapshotOrDeps === 'object' && 'snapshot' in snapshotOrDeps
        ? snapshotOrDeps.snapshot
        : snapshotOrDeps;
    const activeSessionId = snapshotOrDeps && typeof snapshotOrDeps === 'object' && 'activeSessionId' in snapshotOrDeps
        ? snapshotOrDeps.activeSessionId ?? null
        : null;
    const hudScopeMode = snapshotOrDeps && typeof snapshotOrDeps === 'object' && 'hudScopeMode' in snapshotOrDeps
        ? (snapshotOrDeps.hudScopeMode ?? 'global')
        : 'global';
    const lowPrivacyStatus = snapshotOrDeps && typeof snapshotOrDeps === 'object' && 'lowPrivacyStatus' in snapshotOrDeps
        ? String(snapshotOrDeps.lowPrivacyStatus ?? '').trim()
        : '';
    const shortSid = (0, sessionBinding_1.formatShortSessionId)(activeSessionId);
    const effectiveScope = shortSid && hudScopeMode === 'session' ? 'session' : 'global';
    const sessionScopeHtml = shortSid
        ? `<div class="agy-hub-session-scope" data-agy-session-scope="${(0, types_1.esc)(effectiveScope)}" data-agy-session-id="${(0, types_1.esc)(activeSessionId ?? '')}">` +
            `<button type="button" class="agy-hub-arch-mode-btn${effectiveScope === 'global' ? ' agy-hub-active' : ''}" ` +
            `data-agy-hub-control="toggle-session-scope" data-agy-hub-value="global" ` +
            `title="Edit Hub global default architecture &amp; routing">Global</button>` +
            `<button type="button" class="agy-hub-arch-mode-btn${effectiveScope === 'session' ? ' agy-hub-active' : ''}" ` +
            `data-agy-hub-control="toggle-session-scope" data-agy-hub-value="session" ` +
            `title="Override architecture &amp; routing for this session only">Session: ${(0, types_1.esc)(shortSid)}</button>` +
            (effectiveScope === 'session'
                ? `<button type="button" class="agy-hub-arch-mode-btn" data-agy-hub-control="reset-session-scope" ` +
                    `title="Clear current session override and inherit global defaults">Reset</button>`
                : '') +
            `</div>`
        : '';
    const lowPrivacyMembers = Array.isArray(snapshot?.state?.lowPrivacyProviders)
        ? snapshot.state.lowPrivacyProviders.filter((v) => typeof v === 'string' && v.trim().length > 0)
        : [];
    const lowPrivacySessionEntry = effectiveScope === 'session' && activeSessionId
        ? snapshot?.state?.sessionSettings?.[activeSessionId]
        : undefined;
    const lowPrivacyActive = effectiveScope === 'session' &&
        Boolean(activeSessionId) &&
        (snapshot?.state?.lowPrivacyDisabledForSession === true ||
            lowPrivacySessionEntry?.lowPrivacyDisabled === true);
    const lowPrivacyToggleAvailable = effectiveScope === 'session' && Boolean(activeSessionId);
    const lowPrivacyTitle = !lowPrivacyToggleAvailable
        ? 'Low-privacy protection is per conversation. Open a conversation (Session scope) to toggle it.'
        : lowPrivacyMembers.length === 0
            ? 'Low-Privacy Group is empty. Check providers under "Low-Privacy Group" in the provider list first.'
            : lowPrivacyActive
                ? `Low-privacy protection ON for this conversation: ${lowPrivacyMembers.length} provider(s) disabled. Click to restore them in this conversation only.`
                : `One-click disable ${lowPrivacyMembers.length} low-privacy provider(s) in this conversation only (other conversations unaffected).`;
    const lowPrivacyRow = `<div class="agy-hub-privacy-row" data-agy-low-privacy-row="true">` +
        `<button type="button" class="agy-hub-arch-mode-btn agy-hub-low-privacy-btn${lowPrivacyActive ? ' agy-hub-active' : ''}" ` +
        `data-agy-hub-control="toggle-low-privacy" data-agy-low-privacy-active="${lowPrivacyActive ? 'true' : 'false'}" ` +
        `data-agy-low-privacy-count="${lowPrivacyMembers.length}" aria-pressed="${lowPrivacyActive ? 'true' : 'false'}"` +
        `${lowPrivacyToggleAvailable ? '' : ' disabled'} title="${(0, types_1.esc)(lowPrivacyTitle)}">` +
        `Low-Privacy: ${lowPrivacyActive ? 'On' : 'Off'}${lowPrivacyMembers.length > 0 ? ` (${lowPrivacyMembers.length})` : ''}</button>` +
        (lowPrivacyStatus
            ? `<span class="agy-hub-low-privacy-status" data-agy-low-privacy-status="true">${(0, types_1.esc)(lowPrivacyStatus)}</span>`
            : '') +
        `</div>`;
    const archOpts = { activeSessionId, hudScopeMode: effectiveScope };
    const arch = activeArchitectureState(snapshot, archOpts);
    const primaryModeButtons = PRIMARY_ARCHITECTURE_MODES.map((modeId) => {
        const option = exports.ARCHITECTURE_MODE_OPTIONS.find((item) => item.id === modeId);
        const active = option.id === arch.mode;
        return (`<button type="button" class="agy-hub-arch-mode-btn${active ? ' agy-hub-active' : ''}" ` +
            `data-agy-hub-control="architecture-mode" data-agy-hub-value="${(0, types_1.esc)(option.id)}" ` +
            `aria-pressed="${active ? 'true' : 'false'}" title="${(0, types_1.esc)(option.hint)}">${(0, types_1.esc)(option.label)}</button>`);
    }).join('');
    const customOption = exports.ARCHITECTURE_MODE_OPTIONS.find((item) => item.id === 'custom');
    const customActive = arch.mode === 'custom';
    const customModeButton = `<button type="button" class="agy-hub-arch-mode-btn agy-hub-arch-mode-btn--custom${customActive ? ' agy-hub-active' : ''}" ` +
        `data-agy-hub-control="architecture-mode" data-agy-hub-value="custom" ` +
        `aria-pressed="${customActive ? 'true' : 'false'}" title="${(0, types_1.esc)(customOption.hint)}">${(0, types_1.esc)(customOption.label)}</button>`;
    const strictActive = arch.strictRestrictions;
    const strictDisabled = arch.mode === 'solo' || arch.mode === 'custom';
    const strictButton = `<div class="agy-hub-privacy-row" data-agy-strict-row="true">` +
        `<button type="button" class="agy-hub-arch-mode-btn agy-hub-strict-btn${strictActive ? ' agy-hub-active' : ''}" ` +
        `data-agy-hub-control="toggle-strict-restrictions" data-agy-hub-value="${strictActive ? 'false' : 'true'}" ` +
        `aria-pressed="${strictActive ? 'true' : 'false'}"${strictDisabled ? ' disabled aria-disabled="true"' : ''} ` +
        `title="${(0, types_1.esc)(STRICT_RESTRICTIONS_TITLES[arch.mode])}">${strictActive ? 'Strict ON' : 'Strict'}</button>` +
        `</div>`;
    const webEnabled = snapshot?.state?.webAccess?.enabled !== false;
    const webButton = `<button type="button" class="agy-hub-arch-mode-btn agy-hub-web-btn${webEnabled ? ' agy-hub-active' : ''}" ` +
        `data-agy-hub-control="toggle-web-access" data-agy-hub-value="${webEnabled ? 'false' : 'true'}" ` +
        `aria-pressed="${webEnabled ? 'true' : 'false'}" ` +
        `title="Web: allow L1 web_search (Google Search Grounding + DuckDuckGo) &amp; web_fetch + L2 interactive Edge/Chrome CDP browser (read-only local isolation)">` +
        `Web: ${webEnabled ? 'ON' : 'OFF'}</button>` +
        `<button type="button" class="agy-hub-arch-mode-btn agy-hub-web-login-btn" data-agy-hub-control="open-browser-login" title="Open real Edge/Chrome window with persistent login profile — sign in once, reused by auth_browser subagents without re-login">Login Browser</button>`;
    const autoTune = snapshot?.state?.agentAutoTune;
    const autoTuneMode = autoTune?.mode === 'approve' || autoTune?.mode === 'auto_safe' ? autoTune.mode : 'off';
    const pendingTuneProposals = Array.isArray(autoTune?.proposals)
        ? autoTune.proposals.filter((p) => p && p.status === 'pending').slice(0, 3)
        : [];
    const tuneSnapCount = Array.isArray(autoTune?.snapshots) ? autoTune.snapshots.length : 0;
    const tuneAuditLog = Array.isArray(autoTune?.auditLog) ? autoTune.auditLog.slice(0, 8) : [];
    const formatTuneChanges = (ch) => {
        if (!ch || typeof ch !== 'object')
            return '';
        const parts = [];
        if (Array.isArray(ch.providerPriorityOrder) && ch.providerPriorityOrder.length > 0) {
            parts.push(`Priority: ${ch.providerPriorityOrder.slice(0, 4).join(' → ')}${ch.providerPriorityOrder.length > 4 ? '…' : ''}`);
        }
        if (ch.clearStaleCooldowns === true)
            parts.push('Clear stale cooldowns');
        if (Array.isArray(ch.quarantineModels) && ch.quarantineModels.length > 0) {
            parts.push(`Quarantine ${ch.quarantineModels.length} model(s)`);
        }
        if (Array.isArray(ch.enableProviders) && ch.enableProviders.length > 0) {
            parts.push(`Enable: ${ch.enableProviders.join(', ')}`);
        }
        if (Array.isArray(ch.disableProviders) && ch.disableProviders.length > 0) {
            parts.push(`Disable: ${ch.disableProviders.join(', ')}`);
        }
        if (ch.idleShutdownMinutes && typeof ch.idleShutdownMinutes === 'object') {
            parts.push(`Idle TTL: ${JSON.stringify(ch.idleShutdownMinutes)}`);
        }
        return parts.join(' · ');
    };
    const autoTuneRow = `<div class="agy-hub-privacy-row" data-agy-auto-tune-bar="true" data-agy-auto-tune-mode="${(0, types_1.esc)(autoTuneMode)}">` +
        `<span class="agy-hub-low-privacy-status">Auto-Tune:</span>` +
        ['off', 'approve', 'auto_safe']
            .map((m) => {
            const label = m === 'off' ? 'OFF' : m === 'approve' ? 'Approve' : 'Auto-Safe';
            const active = autoTuneMode === m;
            return (`<button type="button" class="agy-hub-arch-mode-btn${active ? ' agy-hub-active' : ''}" ` +
                `data-agy-hub-control="auto-tune-mode" data-agy-hub-value="${m}" aria-pressed="${active ? 'true' : 'false'}" ` +
                `title="Agent Auto-Tune (${label}): HUD-only authorization for Antigravity to optimize routing/cooldowns">${label}</button>`);
        })
            .join('') +
        (tuneSnapCount > 0
            ? `<button type="button" class="agy-hub-arch-mode-btn" data-agy-hub-control="auto-tune-rollback" data-agy-hub-value="" title="Rollback last Agent Auto-Tune change (${tuneSnapCount} snapshot(s) saved)">Rollback (${tuneSnapCount})</button>`
            : '') +
        `</div>` +
        (pendingTuneProposals.length > 0
            ? `<div class="agy-hub-auto-tune-proposals" data-agy-auto-tune-proposals="true">` +
                pendingTuneProposals
                    .map((p) => {
                    const detail = formatTuneChanges(p.changes);
                    return (`<div class="agy-hub-boss-item" data-agy-auto-tune-proposal="${(0, types_1.esc)(p.proposalId)}">` +
                        `<div class="agy-hub-boss-item-head"><span class="agy-hub-boss-item-objective">${(0, types_1.esc)(p.reason)}</span><span class="agy-hub-boss-item-status">Proposal</span></div>` +
                        (detail ? `<div class="agy-hub-boss-item-meta">${(0, types_1.esc)(detail)}</div>` : '') +
                        `<div style="display:flex;gap:6px;margin-top:4px">` +
                        `<button type="button" class="agy-hub-chip-btn" data-agy-hub-control="auto-tune-apply" data-agy-hub-value="${(0, types_1.esc)(p.proposalId)}">Apply</button>` +
                        `<button type="button" class="agy-hub-chip-btn agy-hub-chip-btn--danger" data-agy-hub-control="auto-tune-reject" data-agy-hub-value="${(0, types_1.esc)(p.proposalId)}">Reject</button>` +
                        `</div></div>`);
                })
                    .join('') +
                `</div>`
            : '') +
        (tuneAuditLog.length > 0
            ? `<details class="agy-hub-arch-custom" data-agy-auto-tune-log="true"><summary>Auto-Tune Log (${tuneAuditLog.length})</summary>` +
                `<div class="agy-hub-arch-custom-body">` +
                tuneAuditLog
                    .map((e) => `<div class="agy-hub-boss-item-meta">${(0, types_1.esc)(String(e.at || '').slice(11, 19))} · ${(0, types_1.esc)(e.actor)} · ${(0, types_1.esc)(e.action)}: ${(0, types_1.esc)(e.summary)}</div>`)
                    .join('') +
                `</div></details>`
            : '');
    const unavailableBannerHtml = renderUnavailableProvidersBanner(snapshot);
    return (unavailableBannerHtml +
        `<section class="agy-hub-card agy-hub-arch-bar" data-agy-arch-bar="true" data-agy-arch-mode="${(0, types_1.esc)(arch.mode)}">` +
        `<div class="agy-hub-arch-primary agy-hub-arch-modes" role="group" aria-label="Main Agent Architecture">` +
        renderSoloShortcut(snapshot, archOpts) +
        primaryModeButtons +
        `</div>` +
        renderAutoLevelRow(snapshot, archOpts) +
        sessionScopeHtml +
        lowPrivacyRow +
        strictButton +
        webButton +
        autoTuneRow +
        `<details class="agy-hub-arch-dropdown" data-agy-arch-dropdown="true"${customActive ? ' open' : ''}>` +
        `<summary class="agy-hub-arch-dropdown-summary">` +
        `<span>Architecture &amp; Rules</span>` +
        `<span class="agy-hub-arch-current" data-agy-arch-current="${(0, types_1.esc)(arch.mode)}">${(0, types_1.esc)(architectureLabel(arch.mode))}</span>` +
        `</summary>` +
        `<div class="agy-hub-arch-dropdown-body">` +
        `<div class="agy-hub-arch-dropdown-row">${customModeButton}</div>` +
        renderCustomArchitectureEditor(snapshot, arch.mode, archOpts) +
        renderPeerReviewRow(snapshot, archOpts) +
        renderMainAgentStatus(snapshot) +
        `</div>` +
        `</details>` +
        renderBossAdvisorBadge(snapshot, archOpts) +
        `</section>`);
}
/** REQ-010 — compact BOSS · Gemini Lead status badge (read-only; zero new IPC). */
function renderBossAdvisorBadge(snapshotOrDeps, opts) {
    const deps = snapshotOrDeps && typeof snapshotOrDeps === 'object' && 'snapshot' in snapshotOrDeps
        ? snapshotOrDeps
        : null;
    const snapshot = deps ? deps.snapshot : snapshotOrDeps;
    const advisor = snapshot?.advisor;
    if (!snapshot || !advisor)
        return '';
    const scopeOpts = opts ??
        {
            ...(deps?.activeSessionId !== undefined ? { activeSessionId: deps.activeSessionId } : {}),
            ...(deps?.hudScopeMode !== undefined ? { hudScopeMode: deps.hudScopeMode } : {}),
        };
    const isBossOrLead = advisor.leadActive ||
        activeArchitectureState(snapshot, scopeOpts).mode === 'boss';
    if (!isBossOrLead)
        return '';
    if (!advisor.initialized && !advisor.leadActive && !advisor.enabled)
        return '';
    const stateLabel = advisor.state === 'running'
        ? 'Running'
        : advisor.state === 'idle'
            ? 'Standby'
            : advisor.state === 'paused_kill_switch'
                ? 'Emergency paused'
                : advisor.state === 'paused_circuit_breaker'
                    ? 'Circuit-broken pause'
                    : 'Disabled';
    const linkLabel = advisor.connected ? 'Connected' : 'Offline';
    const leadLabel = advisor.leadActive ? 'Leading' : '';
    const meta = [leadLabel, stateLabel, linkLabel].filter(Boolean).join(' · ');
    return (`<span class="agy-hub-boss-badge${advisor.leadActive ? ' agy-hub-boss-badge--live' : ''}" ` +
        `data-agy-boss-badge="true" data-agy-boss-state="${(0, types_1.esc)(advisor.state)}" ` +
        `data-agy-boss-lead="${advisor.leadActive ? 'true' : 'false'}" ` +
        `data-agy-boss-connected="${advisor.connected ? 'true' : 'false'}" ` +
        `title="Gemini Lead · Antigravity Middle Manager · ${(0, types_1.esc)(meta)}">` +
        `BOSS · Gemini Lead<span class="agy-hub-boss-badge-meta">${(0, types_1.esc)(meta)}</span></span>`);
}
function bossAdvisorShortId(value) {
    const raw = String(value || '').trim();
    if (!raw)
        return '-';
    return raw.length > 12 ? `${raw.slice(0, 8)}…` : raw;
}
/** REQ-010 — read-only BOSS manager inbox card (pending directives pushed by Gemini lead). */
function renderBossManagerCard(snapshotOrDeps, opts) {
    const deps = snapshotOrDeps && typeof snapshotOrDeps === 'object' && 'snapshot' in snapshotOrDeps
        ? snapshotOrDeps
        : null;
    const snapshot = deps ? deps.snapshot : snapshotOrDeps;
    const advisor = snapshot?.advisor;
    if (!snapshot || !advisor)
        return '';
    const scopeOpts = opts ??
        {
            ...(deps?.activeSessionId !== undefined ? { activeSessionId: deps.activeSessionId } : {}),
            ...(deps?.hudScopeMode !== undefined ? { hudScopeMode: deps.hudScopeMode } : {}),
        };
    const pending = advisor.manager?.pending ?? Math.max(0, Number(advisor.pendingManagerCount || 0));
    const claimed = advisor.manager?.claimed ?? 0;
    const hasProposals = Array.isArray(advisor.pendingConfirmationItems) && advisor.pendingConfirmationItems.length > 0;
    const isBossOrLead = advisor.leadActive ||
        hasProposals ||
        pending + claimed > 0 ||
        activeArchitectureState(snapshot, scopeOpts).mode === 'boss';
    if (!isBossOrLead)
        return '';
    const items = Array.isArray(advisor.pendingManagerItems) ? advisor.pendingManagerItems.slice(0, 5) : [];
    if (!advisor.initialized && !advisor.leadActive && !advisor.enabled && pending + claimed === 0 && items.length === 0) {
        return '';
    }
    const metaParts = [
        `Bridge ${advisor.connected ? 'Connected' : 'Offline'}`,
        `Mode ${advisor.managerMode === 'unattended_executor' ? 'Unattended Executor' : 'Middle Manager'}`,
        advisor.allowWriteEdits ? 'Write enabled' : 'Read-only plan',
    ];
    if (advisor.activeDirectiveId)
        metaParts.push(`Current directive ${bossAdvisorShortId(advisor.activeDirectiveId)}`);
    if (advisor.lastReport) {
        metaParts.push(`Last report ${advisor.lastReport.status} ${bossAdvisorShortId(advisor.lastReport.directiveId)}`);
    }
    const rows = items
        .map((item) => {
        const statusLabel = item.status === 'claimed' ? 'Claimed' : 'Pending';
        const criteria = Array.isArray(item.acceptanceCriteria) ? item.acceptanceCriteria.slice(0, 3) : [];
        const criterionHtml = criteria.length
            ? `<ul class="agy-hub-boss-item-criteria">${criteria.map((line) => `<li>${(0, types_1.esc)(String(line))}</li>`).join('')}</ul>`
            : '';
        const scopeMeta = [
            `Directive ${bossAdvisorShortId(item.directiveId)}`,
            item.sessionId ? `Session ${(0, types_1.esc)((0, sessionBinding_1.formatShortSessionId)(item.sessionId) || bossAdvisorShortId(item.sessionId))}` : '',
            `Permission ${item.permissionMode === 'acceptEdits' ? 'acceptEdits' : 'plan'}`,
            item.claimedBy ? `Claimed by ${(0, types_1.esc)(bossAdvisorShortId(item.claimedBy))}` : '',
        ]
            .filter(Boolean)
            .join(' · ');
        const instructionHint = Array.isArray(item.instructions) && item.instructions.length
            ? `<div class="agy-hub-boss-item-meta">${(0, types_1.esc)(item.instructions[0])}</div>`
            : '';
        return (`<div class="agy-hub-boss-item" data-agy-boss-item="true" data-agy-boss-item-id="${(0, types_1.esc)(item.itemId)}" ` +
            `data-agy-boss-item-status="${(0, types_1.esc)(item.status)}" data-agy-boss-directive-id="${(0, types_1.esc)(item.directiveId)}">` +
            `<div class="agy-hub-boss-item-head">` +
            `<span class="agy-hub-boss-item-objective">${(0, types_1.esc)(String(item.objective || ''))}</span>` +
            `<span class="agy-hub-boss-item-status${item.status === 'claimed' ? ' agy-hub-boss-item-status--claimed' : ''}">${statusLabel}</span>` +
            `</div>` +
            `<div class="agy-hub-boss-item-meta">${scopeMeta}</div>` +
            criterionHtml +
            instructionHint +
            `</div>`);
    })
        .join('');
    const paused = advisor.state === 'paused_kill_switch' || advisor.state === 'paused_circuit_breaker' || !advisor.enabled;
    const controls = `<div class="agy-hub-boss-card-actions" data-agy-boss-actions="true" style="display:flex;gap:6px;flex-wrap:wrap;margin:6px 0">` +
        `<button type="button" class="agy-hub-chip-btn" data-agy-hub-action="advisor-write-edits" data-agy-hub-value="${advisor.allowWriteEdits ? 'false' : 'true'}" data-agy-boss-write-toggle="true">` +
        `Writes: ${advisor.allowWriteEdits ? 'ON' : 'OFF'}</button>` +
        `<button type="button" class="agy-hub-chip-btn" data-agy-hub-action="advisor-poll-once" data-agy-boss-poll-btn="true">Poll Once</button>` +
        (paused
            ? `<button type="button" class="agy-hub-chip-btn" data-agy-hub-action="advisor-enable" data-agy-boss-resume-btn="true">Resume Bridge</button>`
            : `<button type="button" class="agy-hub-chip-btn agy-hub-chip-btn--danger" data-agy-hub-action="advisor-emergency-stop" data-agy-boss-stop-btn="true">Emergency Stop</button>`) +
        `</div>`;
    const pendingConfirmItems = Array.isArray(advisor.pendingConfirmationItems)
        ? advisor.pendingConfirmationItems.slice(0, 5)
        : [];
    const confirmRows = pendingConfirmItems
        .map((item) => {
        const scopeLine = [
            `Proposal ${bossAdvisorShortId(item.directiveId)}`,
            item.writeDomain ? `Domain ${item.writeDomain}` : '',
        ]
            .filter(Boolean)
            .join(' · ');
        return (`<div class="agy-hub-boss-item" data-agy-boss-proposal="true" data-agy-boss-directive-id="${(0, types_1.esc)(item.directiveId)}">` +
            `<div class="agy-hub-boss-item-head">` +
            `<span class="agy-hub-boss-item-objective">${(0, types_1.esc)(item.objective || '(no objective)')}</span>` +
            `<span class="agy-hub-boss-item-status">Awaiting Auth</span>` +
            `</div>` +
            `<div class="agy-hub-boss-item-meta">${(0, types_1.esc)(scopeLine)}</div>` +
            `<div style="display:flex;gap:6px;margin-top:4px">` +
            `<button type="button" class="agy-hub-chip-btn" data-agy-hub-action="advisor-confirm-directive" data-agy-hub-value="${(0, types_1.esc)(item.directiveId)}" data-agy-boss-confirm-btn="true">Authorize &amp; Release</button>` +
            `<button type="button" class="agy-hub-chip-btn agy-hub-chip-btn--danger" data-agy-hub-action="advisor-reject-directive" data-agy-hub-value="${(0, types_1.esc)(item.directiveId)}" data-agy-boss-reject-btn="true">Reject</button>` +
            `</div>` +
            `</div>`);
    })
        .join('');
    const emptyDiagnostic = !advisor.connected
        ? 'Advisor daemon offline — start Ask-Neon daemon to receive Gemini proposals.'
        : paused
            ? `Bridge paused (${advisor.state}) — click Resume Bridge to accept directives.`
            : !advisor.leadActive
                ? 'Gemini Lead not active for this session — enable Gemini Lead in Advisor panel.'
                : 'No pending directives or proposals. Ask Gemini to propose a task, then click Poll Once.';
    return (`<section class="agy-hub-card agy-hub-boss-card" data-agy-boss-manager-card="true" ` +
        `data-agy-boss-card-lead="${advisor.leadActive ? 'true' : 'false'}">` +
        `<div class="agy-hub-boss-card-head">` +
        `<span class="agy-hub-boss-card-title">Gemini Lead · Manager Queue</span>` +
        `<span class="agy-hub-boss-card-counts" data-agy-boss-manager-counts="true">Pending ${pending} · Claimed ${claimed}${pendingConfirmItems.length > 0 ? ` · Auth ${pendingConfirmItems.length}` : ''}</span>` +
        `</div>` +
        `<div class="agy-hub-boss-card-meta">${metaParts.map((part) => `<span>${(0, types_1.esc)(part)}</span>`).join('')}</div>` +
        controls +
        confirmRows +
        (rows || (confirmRows ? '' : `<div class="agy-hub-boss-card-empty">${(0, types_1.esc)(emptyDiagnostic)}</div>`)) +
        `</section>`);
}
/** REQ-015 MVP2+ — read-only MainAgent status strip (mode, owner, context budget, takeover candidates). */
function renderMainAgentStatus(snapshotOrDeps) {
    const snapshot = snapshotOrDeps && typeof snapshotOrDeps === 'object' && 'snapshot' in snapshotOrDeps
        ? snapshotOrDeps.snapshot
        : snapshotOrDeps;
    const view = snapshot?.mainAgent;
    if (!view || typeof view !== 'object' || !view.state || typeof view.state !== 'object')
        return '';
    const state = view.state;
    const active = state.active ?? { providerId: 'unknown', modelId: 'unknown' };
    const mode = String(state.operatingMode || 'direct');
    const tasksCount = Array.isArray(state.openTasks) ? state.openTasks.length : 0;
    const domains = Array.isArray(state.writeDomains) ? state.writeDomains : [];
    const permissionMode = String(state.permissions?.mode || 'acceptEdits');
    const handoffCount = Number.isFinite(Number(state.handoffCount)) ? Number(state.handoffCount) : 0;
    const compactedTokens = Number.isFinite(Number(state.compactedTokens)) ? Number(state.compactedTokens) : 0;
    const maxTokens = Number.isFinite(Number(state.maxReturnTokens)) ? Number(state.maxReturnTokens) : 0;
    const soloActive = view.soloGuard?.active === true;
    const ownerKey = view.activeOwner || `${active.providerId || 'unknown'}:${active.modelId || 'unknown'}`;
    const candidates = Array.isArray(view.candidates) ? view.candidates : [];
    const chips = candidates.slice(0, 12).map((c) => {
        const status = c.available === true ? 'available' : `unavailable${c.reason ? `:${c.reason}` : ''}`;
        const tag = c.isCurrentMain ? ' (current)' : '';
        return `<span class="agy-hub-ma-candidate" data-agy-ma-candidate="${(0, types_1.esc)(c.providerId)}" ` +
            `data-agy-ma-available="${c.available === true ? 'true' : 'false'}">${(0, types_1.esc)(c.providerLabel || c.providerId)}${(0, types_1.esc)(tag)} · ` +
            `${(0, types_1.esc)(String(c.modelId || ''))} · ${(0, types_1.esc)(status)}</span>`;
    }).join('');
    const activeKey = `${active.providerId || 'unknown'}:${active.modelId || 'unknown'}`;
    return `<section class="agy-hub-main-agent" data-agy-main-agent="true" data-agy-ma-mode="${(0, types_1.esc)(mode)}" ` +
        `data-agy-ma-owner="${(0, types_1.esc)(ownerKey)}" data-agy-ma-solo="${soloActive ? 'true' : 'false'}">` +
        `<span class="agy-hub-ma-label">MainAgent</span>` +
        `<span class="agy-hub-ma-active" data-agy-ma-active="${(0, types_1.esc)(activeKey)}">` +
        `${(0, types_1.esc)(active.label || `${active.providerId || 'unknown'} · ${active.modelId || 'unknown'}`)}</span>` +
        `<span class="agy-hub-ma-meta" data-agy-ma-tasks="${tasksCount}" data-agy-ma-domains="${domains.length}" ` +
        `data-agy-ma-perm="${(0, types_1.esc)(permissionMode)}" data-agy-ma-handoffs="${handoffCount}">` +
        `${(0, types_1.esc)(`tasks ${tasksCount} · domains ${domains.length} · perm ${permissionMode} · handoffs ${handoffCount}`)}</span>` +
        `<span class="agy-hub-ma-context" data-agy-ma-context="${compactedTokens}/${maxTokens}">${(0, types_1.esc)(`ctx ${compactedTokens}/${maxTokens} tok`)}</span>` +
        (chips ? `<div class="agy-hub-ma-candidates" data-agy-ma-candidates="true">${chips}</div>` : '') +
        `</section>`;
}
/** Fixed panel header: title, active/idle pill, top-right tok/s rate, routing toggle, refresh button. */
function renderOverviewHeader(deps) {
    const activities = deps.snapshot?.activeSubagents || [];
    const active = activeCount(activities);
    const errors = Number(deps.snapshot?.errorAgentCount || 0);
    const pillClass = errors > 0 ? 'agy-hub-pill--err' : active > 0 ? 'agy-hub-pill--active' : 'agy-hub-pill--idle';
    const pillText = errors > 0 ? `${errors} error${errors === 1 ? '' : 's'}` : active > 0 ? `${active} active` : 'Idle';
    return (`<header class="agy-hub-panel-head">` +
        `<div class="agy-hub-panel-title">Subject Harness</div>` +
        `<span class="agy-hub-pill ${pillClass}">${(0, types_1.esc)(pillText)}</span>` +
        `<span class="agy-hub-head-spacer"></span>` +
        renderRoutingModeToggle(deps.snapshot) +
        renderRoutingStrip(deps.snapshot, deps.activeSessionId) +
        `<button type="button" class="agy-hub-icon-btn" data-agy-hub-control="refresh-hub" title="Refresh" aria-label="Refresh">\u21bb</button>` +
        `<span class="agy-hub-head-rate agy-hub-tabular" title="Live tok/s rate" aria-label="Token rate" data-agy-head-rate="overview">${(0, types_1.esc)(formatTokenSpeed(resolveTokenSpeed(deps)))}</span>` +
        `</header>`);
}
function renderAnomalies(activities) {
    const anomalous = activities.filter((a) => a.anomaly && (a.status === 'running' || a.status === 'waiting' || a.status === 'failed'));
    if (anomalous.length === 0)
        return '';
    const first = anomalous[0];
    const anomaly = first.anomaly;
    const severity = anomaly.severity;
    const more = anomalous.length > 1 ? ` (+${anomalous.length - 1} more)` : '';
    return (`<div class="agy-hub-anomaly-banner" data-agy-anomaly-severity="${(0, types_1.esc)(severity)}">` +
        `<div class="agy-hub-anomaly-head">` +
        `<span class="agy-hub-anomaly-title">Anomalies &amp; Alerts</span>` +
        `<span class="agy-hub-anomaly-badge">${(0, types_1.esc)(severity.replace(/_/g, ' '))}</span>` +
        `</div>` +
        `<div class="agy-hub-anomaly-msg">${(0, types_1.esc)(anomaly.message)}${(0, types_1.esc)(more)}</div>` +
        `<div class="agy-hub-anomaly-actions">` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--danger" data-agy-hub-control="abort-activity" data-agy-hub-value="${(0, types_1.esc)(first.id)}">Abort</button>` +
        `<button type="button" class="agy-hub-btn" data-agy-hub-control="recover-activity" data-agy-hub-value="${(0, types_1.esc)(first.id)}">Recover</button>` +
        `</div>` +
        `</div>`);
}
function formatTokenSpeed(tps) {
    if (!Number.isFinite(tps) || tps <= 0)
        return '0 tok/s';
    if (tps >= 1000)
        return `${(tps / 1000).toFixed(1)}k tok/s`;
    if (Number.isInteger(tps) || Math.abs(tps - Math.round(tps)) < 0.05)
        return `${Math.round(tps)} tok/s`;
    if (tps >= 10)
        return `${tps.toFixed(1).replace(/\.0$/, '')} tok/s`;
    return `${tps.toFixed(1)} tok/s`;
}
function resolveTokenSpeed(deps) {
    const activities = deps.snapshot?.activeSubagents || [];
    let live = 0;
    for (const a of activities) {
        if (a.status !== 'running' && a.status !== 'waiting')
            continue;
        if (typeof a.tokensPerSec === 'number' && Number.isFinite(a.tokensPerSec) && a.tokensPerSec > 0) {
            live += a.tokensPerSec;
        }
    }
    if (live > 0)
        return live;
    const snapSpeed = deps.snapshot?.tokensPerSec;
    return typeof snapSpeed === 'number' && Number.isFinite(snapSpeed) && snapSpeed > 0 ? snapSpeed : 0;
}
function toNonNegNumber(value) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}
function overviewRunMetrics(deps) {
    const activities = deps.snapshot?.activeSubagents || [];
    let runTokens = 0;
    for (const a of activities) {
        if (a.status !== 'running' && a.status !== 'waiting')
            continue;
        runTokens += toNonNegNumber(a.totalTokens);
    }
    if (runTokens <= 0 && deps.snapshot?.providerStats) {
        for (const ps of Object.values(deps.snapshot.providerStats)) {
            runTokens += toNonNegNumber(ps.runTokens);
        }
    }
    if (runTokens <= 0)
        runTokens = toNonNegNumber(deps.stats?.session?.totalTokens);
    const hit = deps.stats?.session?.cacheHitTokens ?? 0;
    const miss = deps.stats?.session?.cacheMissTokens ?? 0;
    const rate = (0, types_1.cacheRate)(hit, miss);
    return {
        runTokens,
        ...(rate !== '\u2014' ? { runSub: `${rate} cache` } : {}),
    };
}
function overviewRangeMetrics(deps, range) {
    const summary = deps.snapshot?.windowStats?.overall?.[range];
    let tokens;
    if (summary && typeof summary.tokens === 'number' && Number.isFinite(summary.tokens)) {
        tokens = summary.tokens;
    }
    if (tokens === undefined && range === 'today') {
        const legacy = deps.stats?.today?.totalTokens;
        if (typeof legacy === 'number' && Number.isFinite(legacy) && legacy > 0) {
            tokens = legacy;
        }
        else if (deps.snapshot?.providerStats) {
            tokens = Object.values(deps.snapshot.providerStats).reduce((sum, ps) => sum + toNonNegNumber(ps.todayTokens), 0);
        }
    }
    const spendRaw = summary?.spendLabel;
    const spendLabel = typeof spendRaw === 'string' && spendRaw.trim() ? spendRaw.trim() : '\u2014';
    return { tokens: tokens ?? 0, spendLabel };
}
function renderOverviewMetricsCard(deps) {
    const range = normalizeMetricRange(deps.metricRange);
    const run = overviewRunMetrics(deps);
    const selected = overviewRangeMetrics(deps, range);
    return renderMetricsCard({
        providerId: 'overview',
        scope: 'overview',
        activeRange: range,
        expanded: deps.statsExpanded === true,
        runTokens: run.runTokens,
        runSub: run.runSub,
        tokens: selected.tokens,
        spendLabel: selected.spendLabel,
    });
}
function providerStatusText(provider, snapshot, now) {
    if ((0, types_1.isProviderCheckinId)(provider.id)) {
        const rec = snapshot?.providerCheckins?.[provider.id];
        if (rec?.running)
            return 'Signing…';
        if (rec?.loginStatus === 'expired' ||
            rec?.loginStatus === 'invalid' ||
            rec?.status === 'auth_required' ||
            rec?.status === 'fatal') {
            return 'Login required';
        }
        if (!rec?.loggedIn)
            return 'Login required';
        if (rec?.quota)
            return `${rec.quota.remaining}/${rec.quota.total}`;
        if (rec?.status === 'signed' || rec?.status === 'already_signed')
            return 'Signed';
        if (rec?.status === 'retry_waiting')
            return 'Retry waiting';
        if (rec?.status === 'unsupported')
            return 'Unsupported';
        return 'Ready';
    }
    const quota = (0, types_1.hudLookupProviderEntry)(snapshot?.state?.quotas, provider.id);
    if (quota) {
        if ((0, types_1.isCoolingDown)(quota.cooldownUntil, now)) {
            return `cooldown ${(0, types_1.formatCountdown)(quota.cooldownUntil, now)}`;
        }
        if (typeof quota.balance === 'number') {
            return `${quota.currency || ''}${quota.balance}`;
        }
        if (typeof quota.remainingToday === 'number') {
            return `${quota.remainingToday} left`;
        }
    }
    if (provider.id === 'deepseek') {
        const b = (0, types_1.balanceText)(deps_balance(snapshot));
        if (b !== '--')
            return b;
    }
    return provider.configured ? 'ready' : 'unconfigured';
}
function deps_balance(snapshot) {
    const bal = snapshot?.state?.deepseek?.balanceCny;
    if (typeof bal !== 'number')
        return null;
    return { isAvailable: true, currency: 'CNY', totalBalance: String(bal), grantedBalance: null, toppedUpBalance: null, fetchedAt: null, refreshing: false };
}
function collapseOverviewProviderEntries(providers, selectedProviderId, activeWorkbuddySourceId, snapshot) {
    const entries = (0, types_1.collapseHudWorkbuddyOverviewProviders)(providers, selectedProviderId || '', activeWorkbuddySourceId, snapshot);
    const collapsedEntries = [];
    const seenFamily = new Set();
    for (const entry of entries) {
        const pid = entry.provider.id;
        if (pid === 'qoder-cn' || pid === 'qoder-global') {
            if (seenFamily.has('qoder'))
                continue;
            seenFamily.add('qoder');
            const preferred = selectedProviderId === 'qoder-global'
                ? providers.find((p) => p.id === 'qoder-global') ?? entry.provider
                : providers.find((p) => p.id === 'qoder-cn') ?? entry.provider;
            const next = { provider: preferred, unifiedFamily: 'qoder' };
            if (entry.unifiedWorkbuddy)
                next.unifiedWorkbuddy = true;
            if (entry.unifiedWorkbuddySource)
                next.unifiedWorkbuddySource = entry.unifiedWorkbuddySource;
            collapsedEntries.push(next);
            continue;
        }
        if (pid === 'trae-cn' || pid === 'trae-global') {
            if (seenFamily.has('trae'))
                continue;
            seenFamily.add('trae');
            const preferred = selectedProviderId === 'trae-global'
                ? providers.find((p) => p.id === 'trae-global') ?? entry.provider
                : providers.find((p) => p.id === 'trae-cn') ?? entry.provider;
            const next = { provider: preferred, unifiedFamily: 'trae' };
            if (entry.unifiedWorkbuddy)
                next.unifiedWorkbuddy = true;
            if (entry.unifiedWorkbuddySource)
                next.unifiedWorkbuddySource = entry.unifiedWorkbuddySource;
            collapsedEntries.push(next);
            continue;
        }
        collapsedEntries.push(entry);
    }
    return collapsedEntries;
}
function groupEntryMenuId(entry) {
    if (entry.unifiedWorkbuddy)
        return entry.unifiedWorkbuddySource ?? types_1.WORKBUDDY_SOURCE_CN;
    return entry.provider.id;
}
function groupEntryLabel(entry) {
    if (entry.unifiedWorkbuddy)
        return 'WorkBuddy';
    if (entry.unifiedFamily === 'qoder')
        return 'Qoder';
    if (entry.unifiedFamily === 'trae')
        return 'Trae';
    return entry.provider.label || entry.provider.id;
}
function overviewDotClassForProvider(provider, snapshot, now) {
    const until = cooldownUntil(provider, snapshot);
    const cooling = (0, types_1.isCoolingDown)(until, now);
    let dotClass = !provider.configured ? 'agy-hub-dot--idle' : cooling ? 'agy-hub-dot--cooldown' : 'agy-hub-dot--ok';
    if ((0, types_1.isProviderCheckinId)(provider.id)) {
        const rec = snapshot?.providerCheckins?.[provider.id];
        if (rec) {
            const bad = rec.status === 'auth_required' ||
                rec.status === 'fatal' ||
                rec.status === 'unsupported' ||
                rec.loginStatus === 'expired' ||
                rec.loginStatus === 'invalid';
            dotClass = bad ? 'agy-hub-dot--warn' : rec.loggedIn ? 'agy-hub-dot--ok' : 'agy-hub-dot--idle';
        }
    }
    return dotClass;
}
function groupEntryFamilyIds(entry) {
    if (entry.unifiedFamily === 'qoder')
        return ['qoder-cn', 'qoder-global'];
    if (entry.unifiedFamily === 'trae')
        return ['trae-cn', 'trae-global'];
    return [groupEntryMenuId(entry), entry.provider.id];
}
/** REQ-046 — default blacklist-mode selection: healthy/enabled providers pre-checked. */
function computeDefaultGroupSelection(snapshot, providers, selectedProviderId = '') {
    const entries = collapseOverviewProviderEntries(providers || [], selectedProviderId, undefined, snapshot);
    const disabled = Array.isArray(snapshot?.state?.disabledProviders) ? snapshot.state.disabledProviders : [];
    const out = [];
    for (const entry of entries) {
        const p = entry.provider;
        const id = groupEntryMenuId(entry);
        const familyIds = groupEntryFamilyIds(entry);
        const isDisabled = disabled.some((d) => familyIds.includes(d) ||
            (0, types_1.hudProviderIdsMatch)(d, p.id) ||
            ((0, types_1.isHudWorkbuddyAlias)(d) && ((0, types_1.isHudWorkbuddyAlias)(p.id) || entry.unifiedWorkbuddy === true)));
        if (isDisabled)
            continue;
        const cat = categoryOf(p);
        if (!p.configured && cat !== 'local')
            continue;
        if ((0, types_1.isProviderCheckinId)(id) || (0, types_1.isProviderCheckinId)(p.id)) {
            const rec = snapshot?.providerCheckins?.[p.id] ??
                snapshot?.providerCheckins?.[id] ??
                (0, types_1.hudLookupProviderEntry)(snapshot?.providerCheckins, id);
            const badStatus = rec?.status === 'auth_required' || rec?.status === 'fatal' || rec?.status === 'unsupported';
            const badLogin = rec?.loginStatus === 'expired' || rec?.loginStatus === 'invalid';
            if (!rec || badStatus || badLogin || rec.loggedIn === false)
                continue;
        }
        if (!out.includes(id))
            out.push(id);
    }
    return out;
}
/** REQ-046 — all visible provider ids in the group modal (unchecked = blacklisted/manual). */
function computeAllGroupProviderIds(snapshot, providers, selectedProviderId = '') {
    const entries = collapseOverviewProviderEntries(providers || [], selectedProviderId, undefined, snapshot);
    const out = [];
    for (const entry of entries) {
        const id = groupEntryMenuId(entry);
        if (!out.includes(id))
            out.push(id);
    }
    return out;
}
const GROUP_ELIGIBILITY_BADGES = {
    READY: { label: 'READY', tone: 'ready', title: 'Eligible for group dispatch', color: '#6ee7b7', border: 'rgba(52,211,153,0.45)', bg: 'rgba(52,211,153,0.14)' },
    DISABLED: { label: 'DISABLED', tone: 'muted', title: 'Provider is disabled', color: '#cbd5e1', border: 'rgba(203,213,225,0.35)', bg: 'rgba(203,213,225,0.12)' },
    DEEPSEEK_FORBIDDEN: { label: 'BLOCKED', tone: 'bad', title: 'DeepSeek is forbidden in provider groups', color: '#fca5a5', border: 'rgba(248,113,113,0.45)', bg: 'rgba(248,113,113,0.14)' },
    AUTH_REQUIRED: { label: 'AUTH', tone: 'warn', title: 'Login or authorization required', color: '#fcd34d', border: 'rgba(251,191,36,0.45)', bg: 'rgba(251,191,36,0.14)' },
    UNCONFIGURED: { label: 'NO KEY', tone: 'warn', title: 'No API key configured', color: '#fcd34d', border: 'rgba(251,191,36,0.45)', bg: 'rgba(251,191,36,0.14)' },
    QUOTA_EXHAUSTED: { label: 'QUOTA', tone: 'bad', title: 'Quota exhausted or negative balance', color: '#fca5a5', border: 'rgba(248,113,113,0.45)', bg: 'rgba(248,113,113,0.14)' },
    COOLDOWN_ACTIVE: { label: 'COOLDOWN', tone: 'warn', title: 'Cooling down after recent failure', color: '#fcd34d', border: 'rgba(251,191,36,0.45)', bg: 'rgba(251,191,36,0.14)' },
    PAUSED: { label: 'PAUSED', tone: 'muted', title: 'Paused after repeated failures', color: '#cbd5e1', border: 'rgba(203,213,225,0.35)', bg: 'rgba(203,213,225,0.12)' },
};
function resolveTileEligibility(entry, snapshot) {
    const eligibility = snapshot?.providerGroupRuntime?.eligibility;
    if (!eligibility)
        return undefined;
    const ids = [groupEntryMenuId(entry), entry.provider.id, ...groupEntryFamilyIds(entry)];
    let first;
    for (const id of ids) {
        const ev = eligibility[id];
        if (!ev)
            continue;
        if (ev.eligible)
            return ev;
        if (!first)
            first = ev;
    }
    return first;
}
function renderGroupJobProgress(activeJob, displayJob) {
    if (!displayJob)
        return '';
    const total = Math.max(0, Number(displayJob.total) || 0);
    const done = Math.min(total, Math.max(0, Number(displayJob.done) || 0));
    const failed = Math.max(0, Number(displayJob.failed) || 0);
    const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
    const providerIds = Array.from(new Set([
        ...Object.keys(displayJob.byProvider || {}),
        ...Object.keys(displayJob.inFlightByProvider || {}),
    ]));
    const chips = providerIds
        .map((pid) => {
        const count = Math.max(0, Number(displayJob.byProvider?.[pid]) || 0);
        const inFlight = Math.max(0, Number(displayJob.inFlightByProvider?.[pid]) || 0);
        return (`<span class="agy-hub-group-job-chip" data-agy-group-job-provider="${(0, types_1.esc)(pid)}" data-agy-group-job-count="${count}" data-agy-group-job-inflight="${inFlight}" style="font-size:9px;padding:1px 5px;border-radius:999px;border:1px solid rgba(255,255,255,0.16);background:rgba(255,255,255,0.06);font-variant-numeric:tabular-nums;">` +
            `${(0, types_1.esc)(pid)} ${count}${inFlight > 0 ? ` (+${inFlight} running)` : ''}` +
            `</span>`);
    })
        .join('');
    const cancelBtn = activeJob
        ? `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="group-dispatch-cancel" data-action="group-dispatch-cancel" data-agy-group-job-id="${(0, types_1.esc)(displayJob.jobId)}" data-agy-hub-value="${(0, types_1.esc)(displayJob.jobId)}" title="Cancel active group dispatch job">Cancel</button>`
        : '';
    return (`<div class="agy-hub-group-job" data-agy-group-job="${(0, types_1.esc)(displayJob.jobId)}" data-agy-group-job-status="${(0, types_1.esc)(displayJob.status)}" style="display:flex;flex-direction:column;gap:3px;">` +
        `<div style="display:flex;align-items:center;gap:6px;">` +
        `<div role="progressbar" aria-label="Group dispatch progress" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${done}" data-agy-group-job-progress="true" style="flex:1 1 auto;height:6px;border-radius:999px;background:rgba(255,255,255,0.12);overflow:hidden;">` +
        `<div style="width:${pct}%;height:100%;background:currentColor;opacity:0.55;"></div>` +
        `</div>` +
        `<span style="font-size:10px;font-variant-numeric:tabular-nums;white-space:nowrap;">${done} / ${total}${failed > 0 ? ` · ${failed} failed` : ''} · ${(0, types_1.esc)(displayJob.status)}</span>` +
        cancelBtn +
        `</div>` +
        (chips ? `<div style="display:flex;flex-wrap:wrap;gap:3px;">${chips}</div>` : '') +
        `</div>`);
}
function renderProviderGroupModal(deps, entries, icons) {
    const selectedSet = new Set(deps.groupSelectedIds || []);
    const allIds = entries.map((e) => groupEntryMenuId(e));
    const checked = allIds.filter((id) => selectedSet.has(id)).length;
    const total = allIds.length;
    const excluded = Math.max(0, total - checked);
    const query = String(deps.groupModalQuery ?? '').trim().toLowerCase();
    const visibleEntries = query
        ? entries.filter((entry) => {
            const label = groupEntryLabel(entry);
            const id = groupEntryMenuId(entry);
            return label.toLowerCase().includes(query) || id.toLowerCase().includes(query);
        })
        : entries;
    const tiles = visibleEntries
        .map((entry) => {
        const id = groupEntryMenuId(entry);
        const label = groupEntryLabel(entry);
        const cat = categoryOf(entry.provider);
        const checkedTile = selectedSet.has(id);
        const dotClass = overviewDotClassForProvider(entry.provider, deps.snapshot, deps.now);
        const eligibility = resolveTileEligibility(entry, deps.snapshot);
        const badge = eligibility
            ? (GROUP_ELIGIBILITY_BADGES[eligibility.reason] ?? GROUP_ELIGIBILITY_BADGES.PAUSED)
            : undefined;
        const badgeHtml = eligibility && badge
            ? `<span class="agy-hub-group-elig-badge agy-hub-group-elig-badge--${badge.tone}" data-agy-group-eligibility="${(0, types_1.esc)(eligibility.reason)}" title="${(0, types_1.esc)(badge.title)}" style="flex:none;font-size:8.5px;font-weight:700;letter-spacing:0.02em;padding:0 4px;border-radius:999px;border:1px solid ${badge.border};background:${badge.bg};color:${badge.color};white-space:nowrap;">${(0, types_1.esc)(badge.label)}</span>`
            : '';
        return (`<label class="agy-hub-group-tile" data-agy-group-tile="${(0, types_1.esc)(id)}" data-agy-group-full-label="${(0, types_1.esc)(label)}" style="display:flex;align-items:center;gap:4px;min-width:0;padding:3px 5px;border-radius:6px;border:1px solid var(--agy-hairline,rgba(255,255,255,0.1));font-size:10.5px;cursor:pointer;">` +
            `<input type="checkbox" class="agy-hub-group-chk" data-agy-hub-control="toggle-group-member" data-agy-hub-value="${(0, types_1.esc)(id)}"${checkedTile ? ' checked' : ''} aria-label="Include ${(0, types_1.esc)(label)}" style="margin:0;flex:none;" />` +
            (0, sourceDock_1.renderIconSlot)(entry.provider.id, label, icons, entry.provider.endpoint, 'agy-hub-icon-slot--sm') +
            `<span class="agy-hub-dot ${dotClass}" aria-hidden="true"></span>` +
            `<span class="agy-hub-group-tile-label" style="flex:1 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${(0, types_1.esc)(label)}</span>` +
            `<span class="agy-hub-group-tile-cat" style="flex:none;font-size:9px;opacity:0.7;">${(0, types_1.esc)(CATEGORY_LABELS[cat] || '')}</span>` +
            badgeHtml +
            `</label>`);
    })
        .join('');
    const noneDisabled = checked === 0 ? ' disabled' : '';
    const batchStatus = String(deps.groupBatchStatus || '').trim();
    const taskText = String(deps.groupDispatchTasks ?? '');
    const taskLines = taskText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    const rawGroupName = String(deps.groupDraftName || 'free-pool').trim() || 'free-pool';
    const dispatchGroupId = rawGroupName.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 64) || 'free-pool';
    const runtime = deps.snapshot?.providerGroupRuntime;
    const activeJobs = Array.isArray(runtime?.activeJobs) ? runtime.activeJobs : [];
    const recentJobs = Array.isArray(runtime?.recentJobs) ? runtime.recentJobs : [];
    const activeJob = activeJobs.find((job) => job.groupId === dispatchGroupId) ?? null;
    const displayJob = activeJob ?? recentJobs.find((job) => job.groupId === dispatchGroupId) ?? null;
    const groupsForScope = deps.snapshot?.state?.providerGroups;
    const scopeEntry = groupsForScope
        ? (groupsForScope[dispatchGroupId] ?? Object.values(groupsForScope).find((g) => g?.id === dispatchGroupId))
        : undefined;
    const taskScopeLabel = String(scopeEntry?.taskScope || 'readonly_and_simple');
    const dispatchDisabled = taskLines.length === 0 ? ' disabled' : '';
    const jobHtml = renderGroupJobProgress(activeJob, displayJob);
    return (`<div class="agy-hub-group-modal-backdrop">` +
        `<div class="agy-hub-card agy-hub-group-modal" data-agy-hub-modal="provider-group" role="dialog" aria-modal="true" aria-label="Provider Group (Blacklist Mode)" style="padding:8px;display:flex;flex-direction:column;gap:6px;border:1px solid var(--agy-border,rgba(255,255,255,0.16));box-shadow:0 8px 24px rgba(0,0,0,0.28);">` +
        `<div class="agy-hub-group-modal-head" style="display:flex;align-items:center;gap:6px;">` +
        `<strong style="font-size:12px;">Provider Group</strong>` +
        `<span class="agy-hub-group-mode-badge" style="font-size:9.5px;font-weight:600;padding:1px 6px;border-radius:999px;border:1px solid var(--agy-hairline,rgba(255,255,255,0.14));opacity:0.9;">Blacklist mode</span>` +
        `<span style="flex:1 1 auto;"></span>` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="close-group-modal" title="Close" aria-label="Close provider group modal">×</button>` +
        `</div>` +
        `<div class="agy-hub-group-modal-hint" style="font-size:10px;opacity:0.8;">Checked providers share batch actions; unchecked providers are excluded and stay under manual control.</div>` +
        `<div class="agy-hub-group-modal-counter" data-agy-group-counter="true" style="font-size:10px;opacity:0.85;font-variant-numeric:tabular-nums;">${checked} / ${total} selected · ${excluded} manual</div>` +
        `<div class="agy-hub-group-modal-quick" style="display:flex;align-items:center;gap:4px;">` +
        `<input type="search" class="agy-hub-input" data-agy-hub-input="group-modal-query" placeholder="Filter providers..." value="${(0, types_1.esc)(deps.groupModalQuery || '')}" aria-label="Filter group providers" style="flex:1 1 auto;min-width:0;font-size:10.5px;padding:3px 6px;" />` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="select-all-group-members">All</button>` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="select-none-group-members">Clear</button>` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="group-sync-eligible" data-action="group-sync-eligible" data-agy-group-id="${(0, types_1.esc)(dispatchGroupId)}" data-agy-hub-value="${(0, types_1.esc)(dispatchGroupId)}" title="Add eligible logged-in / free providers to this group">Sync Eligible</button>` +
        `</div>` +
        `<div class="agy-hub-group-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(132px,1fr));gap:4px;max-height:220px;overflow:auto;">` +
        (tiles || `<div class="agy-hub-empty" style="font-size:10.5px;opacity:0.75;">No matching providers</div>`) +
        `</div>` +
        `<div class="agy-hub-group-modal-footer" style="display:flex;flex-wrap:wrap;align-items:center;gap:4px;">` +
        `<input type="text" class="agy-hub-input" data-agy-hub-input="provider-group-name" placeholder="Group name (e.g. free-pool)" value="${(0, types_1.esc)(deps.groupDraftName || 'free-pool')}" style="flex:1 1 100%;min-width:0;font-size:10.5px;padding:3px 6px;" />` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--sm agy-hub-btn--primary" data-agy-hub-control="save-provider-group"${noneDisabled}>Save Group (${checked})</button>` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="probe-selected-group-members"${noneDisabled}>Check Selected (${checked})</button>` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="enable-selected-providers"${noneDisabled}>Enable Selected</button>` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="disable-selected-providers"${noneDisabled}>Disable Selected</button>` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="close-group-modal">Cancel</button>` +
        `</div>` +
        `<div class="agy-hub-group-dispatch" data-agy-group-dispatch="true" style="display:flex;flex-direction:column;gap:4px;border-top:1px solid rgba(255,255,255,0.08);padding-top:5px;">` +
        `<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:10px;">` +
        `<strong style="font-size:10.5px;">Batch Dispatch</strong>` +
        `<span data-agy-group-scope="true" style="opacity:0.8;">Scope: ${(0, types_1.esc)(taskScopeLabel)}</span>` +
        `</div>` +
        `<textarea class="agy-hub-input" data-role="group-dispatch-tasks" data-agy-hub-input="group-dispatch-tasks" rows="2" placeholder="One real task per line (max 32)" aria-label="Batch dispatch tasks" style="width:100%;font-size:10px;resize:vertical;padding:3px 6px;">${(0, types_1.esc)(taskText)}</textarea>` +
        `<div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--sm agy-hub-btn--primary" data-agy-hub-control="group-dispatch-start" data-action="group-dispatch-start" data-agy-group-id="${(0, types_1.esc)(dispatchGroupId)}" data-agy-hub-value="${(0, types_1.esc)(dispatchGroupId)}"${dispatchDisabled} title="Dispatch tasks across eligible providers in this group">Dispatch (${taskLines.length})</button>` +
        (taskLines.length === 0
            ? `<span data-agy-group-dispatch-hint="empty" style="font-size:9.5px;opacity:0.78;">Enter at least one task (one per line)</span>`
            : `<span data-agy-group-dispatch-hint="ready" style="font-size:9.5px;opacity:0.78;">${taskLines.length} task${taskLines.length === 1 ? '' : 's'} ready</span>`) +
        `</div>` +
        jobHtml +
        `</div>` +
        `<div class="agy-hub-group-modal-status" role="status" data-agy-group-batch-status="true" style="font-size:10px;opacity:0.9;min-height:0;">${(0, types_1.esc)(batchStatus)}</div>` +
        `</div>` +
        `</div>`);
}
/** Resolve the cooldown `until` ISO timestamp for a provider, if any. */
function cooldownUntil(provider, snapshot) {
    const quota = (0, types_1.hudLookupProviderEntry)(snapshot?.state?.quotas, provider.id);
    if (quota?.cooldownUntil)
        return quota.cooldownUntil;
    const entry = (0, types_1.hudLookupProviderEntry)(snapshot?.state?.cooldowns, provider.id);
    if (entry?.until)
        return entry.until;
    return undefined;
}
function renderAddProviderForm(deps) {
    const kind = deps.addProviderKind === 'local'
        ? 'local'
        : deps.addProviderKind === 'ide'
            ? 'ide'
            : 'api';
    const isIde = kind === 'ide';
    const draft = deps.addProviderDraft || {};
    const apiFormat = deps.addProviderApiFormat || 'auto';
    const discovered = deps.addProviderDiscoveredModels || [];
    const selected = new Set(deps.addProviderSelectedModels || []);
    const fetching = deps.addProviderFetching === true;
    const formatOptions = ['auto', 'openai', 'anthropic', 'google', 'ollama']
        .map((f) => `<option value="${f}"${apiFormat === f ? ' selected' : ''}>${f}</option>`)
        .join('');
    const modelList = discovered.map((m) => {
        const isSel = selected.has(m.id);
        const isDef = m.id === draft.defaultModel;
        const ctx = typeof m.context_window === 'number' && m.context_window > 0 ? `${(0, types_1.formatTokens)(m.context_window)} ctx` : '';
        return `<button type="button" class="agy-hub-model-option${isSel ? ' agy-hub-model-option--selected' : ''}${isDef ? ' agy-hub-model-option--default' : ''}" role="checkbox" aria-checked="${isSel}" data-model-id="${(0, types_1.esc)(m.id)}" data-agy-hub-control="add-provider-toggle-model" data-agy-hub-value="${(0, types_1.esc)(m.id)}">` +
            `<span class="agy-hub-model-check">${isSel ? '\u2713' : ''}</span><span class="agy-hub-model-id">${(0, types_1.esc)(m.id)}</span>` +
            (isDef ? `<span class="agy-hub-model-default-badge">default</span>` : '') +
            `<span class="agy-hub-model-meta">${(0, types_1.esc)(ctx + (0, pricingFormat_1.formatModelPriceShort)(m))}</span></button>`;
    }).join('');
    const pickerHtml = discovered.length > 0
        ? `<div class="agy-hub-model-picker"><input class="agy-hub-input" type="search" data-agy-hub-input="add-provider-model-search" placeholder="Filter models..." /><div class="agy-hub-model-options">${modelList}</div></div>` : '';
    const fetchNotice = deps.addProviderFetchError
        ? `<div class="agy-hub-provider-status agy-hub-provider-status--error">${(0, types_1.esc)(deps.addProviderFetchError)}</div>`
        : discovered.length > 0
            ? `<div class="agy-hub-provider-status agy-hub-provider-status--ok">${discovered.length} model(s) discovered, ${selected.size} selected</div>` : '';
    const apiKeyField = kind === 'api'
        ? `<label class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">API Key</span>` +
            `<input class="agy-hub-input" type="password" autocomplete="off" name="apiKey" ` +
            `data-agy-hub-input="add-provider-api-key" placeholder="API key" value="${(0, types_1.esc)(draft.apiKey || '')}" /></label>`
        : '';
    return (`<div class="agy-hub-add-provider" data-agy-add-kind="${kind}">` +
        `<div class="agy-hub-ctrl-grid">` +
        `<label class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Kind</span>` +
        `<select class="agy-hub-select" name="kind" data-agy-hub-control="add-provider-kind">` +
        `<option value="api"${kind === 'api' ? ' selected' : ''}>API</option>` +
        `<option value="local"${kind === 'local' ? ' selected' : ''}>Local</option>` +
        `<option value="ide"${kind === 'ide' ? ' selected' : ''}>IDE (MCP / CDP)</option>` +
        `</select></label>` +
        `<label class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Name</span>` +
        `<input class="agy-hub-input" type="text" name="label" data-agy-hub-input="add-provider-name" ` +
        `placeholder="Provider name" value="${(0, types_1.esc)(draft.name || '')}" /></label>` +
        (isIde
            ? `<div class="agy-hub-ctrl-field agy-hub-add-span"><div class="agy-hub-provider-status">IDE workers connect via local MCP + CDP and do not use an HTTP endpoint or API key. Configure the TRAE IDE Worker card on Overview first.</div></div>`
            : `<label class="agy-hub-ctrl-field agy-hub-add-span"><span class="agy-hub-ctrl-label">Base URL</span>` +
                `<input class="agy-hub-input" type="url" name="baseUrl" data-agy-hub-input="add-provider-base-url" ` +
                `placeholder="https://api.example.com/v1" value="${(0, types_1.esc)(draft.baseUrl || '')}" /></label>` +
                apiKeyField) +
        `<label class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">API Format</span>` +
        `<select class="agy-hub-select" name="apiFormat" data-agy-hub-control="add-provider-api-format">${formatOptions}</select></label>` +
        `<div class="agy-hub-ctrl-field agy-hub-add-span"><div class="agy-hub-add-actions">` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="add-provider-fetch-models"${fetching ? ' disabled aria-busy="true"' : ''}>${fetching ? 'Fetching Models...' : 'Fetch Models'}</button>` +
        `</div>${fetchNotice}${pickerHtml}</div>` +
        `<label class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Default Model</span>` +
        `<input class="agy-hub-input" type="text" name="defaultModel" data-agy-hub-input="add-provider-default-model" ` +
        `placeholder="default model" value="${(0, types_1.esc)(draft.defaultModel || '')}" /></label>` +
        `</div>` +
        `<div class="agy-hub-add-actions">` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--sm agy-hub-btn--primary" ` +
        `data-agy-hub-control="add-provider-submit">Add Provider</button>` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--sm" ` +
        `data-agy-hub-control="toggle-add-provider">Cancel</button>` +
        `</div>` +
        `</div>`);
}
function renderProviderRows(deps) {
    const providers = deps.snapshot?.providers || [];
    const entries = (0, types_1.collapseHudWorkbuddyOverviewProviders)(providers, deps.selectedProviderId, deps.activeWorkbuddySourceId, deps.snapshot);
    // REQ-025 — collapse qoder-cn/qoder-global into one Qoder row and trae-cn/trae-global into one Trae row (WorkBuddy pattern).
    const collapsedEntries = [];
    const seenFamily = new Set();
    for (const entry of entries) {
        const pid = entry.provider.id;
        if (pid === 'qoder-cn' || pid === 'qoder-global') {
            if (seenFamily.has('qoder'))
                continue;
            seenFamily.add('qoder');
            const preferred = deps.selectedProviderId === 'qoder-global'
                ? providers.find((p) => p.id === 'qoder-global') ?? entry.provider
                : providers.find((p) => p.id === 'qoder-cn') ?? entry.provider;
            collapsedEntries.push({ provider: preferred, unifiedFamily: 'qoder' });
            continue;
        }
        if (pid === 'trae-cn' || pid === 'trae-global') {
            if (seenFamily.has('trae'))
                continue;
            seenFamily.add('trae');
            const preferred = deps.selectedProviderId === 'trae-global'
                ? providers.find((p) => p.id === 'trae-global') ?? entry.provider
                : providers.find((p) => p.id === 'trae-cn') ?? entry.provider;
            collapsedEntries.push({ provider: preferred, unifiedFamily: 'trae' });
            continue;
        }
        collapsedEntries.push(entry);
    }
    const pinned = new Set(deps.snapshot?.state?.ui?.pinnedSlots || []);
    const icons = iconMap(deps);
    const searchQuery = String(deps.providerSearchQuery ?? '').trim();
    const searchNeedle = searchQuery.toLowerCase();
    const filteredEntries = searchNeedle
        ? collapsedEntries.filter(({ provider: p, unifiedWorkbuddy, unifiedFamily }) => {
            const label = unifiedWorkbuddy
                ? 'WorkBuddy'
                : unifiedFamily === 'qoder'
                    ? 'Qoder'
                    : unifiedFamily === 'trae'
                        ? 'Trae'
                        : p.label || p.id;
            const cat = CATEGORY_LABELS[categoryOf(p)] || '';
            return (label.toLowerCase().includes(searchNeedle) ||
                p.id.toLowerCase().includes(searchNeedle) ||
                cat.toLowerCase().includes(searchNeedle));
        })
        : collapsedEntries;
    const rows = filteredEntries
        .map(({ provider: p, unifiedWorkbuddy, unifiedWorkbuddySource, unifiedFamily }) => {
        const cat = categoryOf(p);
        const status = providerStatusText(p, deps.snapshot, deps.now);
        const valueId = unifiedWorkbuddy ? (unifiedWorkbuddySource ?? types_1.WORKBUDDY_SOURCE_CN) : p.id;
        const label = unifiedWorkbuddy
            ? 'WorkBuddy'
            : unifiedFamily === 'qoder'
                ? 'Qoder'
                : unifiedFamily === 'trae'
                    ? 'Trae'
                    : p.label || p.id;
        const isPinned = (0, types_1.isHudWorkbuddyAlias)(p.id)
            ? [...pinned].some((id) => (0, types_1.isHudWorkbuddyAlias)(id))
            : unifiedFamily === 'qoder'
                ? pinned.has('qoder-cn') || pinned.has('qoder-global')
                : unifiedFamily === 'trae'
                    ? pinned.has('trae-cn') || pinned.has('trae-global')
                    : pinned.has(p.id) || [...pinned].some((id) => (0, types_1.hudProviderIdsMatch)(id, p.id));
        const active = unifiedWorkbuddy
            ? (0, types_1.hudWorkbuddyGroupMatch)(p.id, deps.selectedProviderId)
            : unifiedFamily === 'qoder'
                ? deps.selectedProviderId === 'qoder-cn' || deps.selectedProviderId === 'qoder-global'
                : unifiedFamily === 'trae'
                    ? deps.selectedProviderId === 'trae-cn' || deps.selectedProviderId === 'trae-global'
                    : p.id === deps.selectedProviderId || (0, types_1.hudProviderIdsMatch)(p.id, deps.selectedProviderId);
        const until = cooldownUntil(p, deps.snapshot);
        const cooling = (0, types_1.isCoolingDown)(until, deps.now);
        let dotClass = !p.configured ? 'agy-hub-dot--idle' : cooling ? 'agy-hub-dot--cooldown' : 'agy-hub-dot--ok';
        if ((0, types_1.isProviderCheckinId)(p.id)) {
            const rec = deps.snapshot?.providerCheckins?.[p.id];
            if (rec) {
                const bad = rec.status === 'auth_required' ||
                    rec.status === 'fatal' ||
                    rec.status === 'unsupported' ||
                    rec.loginStatus === 'expired' ||
                    rec.loginStatus === 'invalid';
                dotClass = bad ? 'agy-hub-dot--warn' : rec.loggedIn ? 'agy-hub-dot--ok' : 'agy-hub-dot--idle';
            }
        }
        const rowClass = `agy-hub-prov-row` +
            (active ? ' agy-hub-prov-row--active' : '') +
            (cooling ? ' agy-hub-cooldown' : '');
        const meta = cooling ? `cooldown ${(0, types_1.formatCountdown)(until, deps.now)}` : status;
        const compaction = (0, taskDrawer_1.providerCompactionSummary)(deps.snapshot, p.id);
        const compactionBadge = compaction ? (0, taskDrawer_1.renderCompactionBadge)(compaction) : '';
        const rowSource = p.source || ((0, types_1.isPresetDockProvider)(p.id) || (0, types_1.isHudWorkbuddyAlias)(p.id) ? 'builtin' : 'custom_config');
        const menuId = unifiedWorkbuddy ? valueId : p.id;
        const rowDeletable = p.deletable ?? rowSource === 'custom_config';
        return (`<div class="${rowClass}" data-agy-hub-provider-id="${(0, types_1.esc)(menuId)}" data-agy-hub-source="${(0, types_1.esc)(rowSource)}" data-agy-hub-provider-label="${(0, types_1.esc)(label)}" data-agy-hub-driver="${(0, types_1.esc)(p.driver || '')}" data-agy-hub-deletable="${rowDeletable ? 'true' : 'false'}"${unifiedWorkbuddy ? ' data-agy-hub-wb-unified="true"' : ''}${unifiedFamily ? ` data-agy-hub-unified-family="${(0, types_1.esc)(unifiedFamily)}"` : ''}>` +
            `<button type="button" class="agy-hub-prov-main" data-agy-hub-control="select-provider" data-agy-hub-value="${(0, types_1.esc)(valueId)}">` +
            (0, sourceDock_1.renderIconSlot)(p.id, label, icons, p.endpoint, 'agy-hub-icon-slot--sm') +
            `<span class="agy-hub-prov-name">${(0, types_1.esc)(label)}</span>` +
            `<span class="agy-hub-prov-cat">${(0, types_1.esc)(CATEGORY_LABELS[cat])}</span>` +
            compactionBadge +
            `<span class="agy-hub-dot ${dotClass}" aria-hidden="true"></span>` +
            `<span class="agy-hub-prov-status">${(0, types_1.esc)(meta)}</span>` +
            `</button>` +
            `<button type="button" class="agy-hub-pin-btn${isPinned ? ' agy-hub-active' : ''}" ` +
            `data-agy-hub-control="pin" data-agy-hub-value="${(0, types_1.esc)(valueId)}" ` +
            `title="${isPinned ? 'Unpin' : 'Pin'}" aria-label="${isPinned ? 'Unpin' : 'Pin'}">\u2605</button>` +
            `</div>`);
    })
        .join('');
    const listHtml = `<div class="agy-hub-prov-list">${rows || `<div class="agy-hub-empty">${searchQuery ? 'No matching providers' : 'No providers configured'}</div>`}</div>`;
    const checkBusy = deps.connectionCheckBusy === true;
    const toolbarHtml = `<div class="agy-hub-prov-toolbar" style="display:flex;align-items:center;gap:6px;margin-bottom:6px;">` +
        `<input type="search" class="agy-hub-prov-search" data-agy-hub-input="provider-search" ` +
        `placeholder="Search providers..." value="${(0, types_1.esc)(searchQuery)}" aria-label="Search providers" ` +
        `style="flex:1 1 auto;min-width:0;padding:4px 8px;border-radius:6px;font-size:11px;" />` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="check-all-connections" ` +
        `${checkBusy ? 'disabled ' : ''}title="Check connection for all providers">` +
        `${checkBusy ? 'Checking...' : 'Check Connections'}</button>` +
        `</div>`;
    const connModal = deps.connectionCheckModal;
    const connModalHtml = connModal && connModal.open
        ? `<div class="agy-hub-card agy-hub-conn-modal" data-agy-hub-modal="connection-check" role="dialog" aria-label="Connection Check Results" style="margin-top:6px;border:1px solid rgba(255,255,255,0.16);padding:8px;">` +
            `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">` +
            `<strong style="font-size:12px;">Connection Check (${connModal.okCount}/${connModal.total} OK)</strong>` +
            `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="close-connection-check">Close</button>` +
            `</div>` +
            (connModal.failures.length === 0
                ? `<div style="font-size:11px;opacity:0.85;">All ${connModal.total} checked providers connected successfully.</div>`
                : `<div style="font-size:11px;margin-bottom:4px;opacity:0.85;">Failed providers (${connModal.failures.length}):</div>` +
                    `<ul style="margin:0;padding-left:16px;font-size:11px;max-height:140px;overflow-y:auto;">` +
                    connModal.failures
                        .map((f) => `<li data-agy-conn-fail="${(0, types_1.esc)(f.providerId)}"><strong>${(0, types_1.esc)(f.label)}</strong>: ${(0, types_1.esc)(f.reason)}</li>`)
                        .join('') +
                    `</ul>`) +
            `</div>`
        : '';
    const addOpen = deps.addProviderOpen === true;
    const addToggle = `<button type="button" class="agy-hub-btn agy-hub-btn--sm agy-hub-add-toggle${addOpen ? ' agy-hub-active' : ''}" ` +
        `data-agy-hub-control="toggle-add-provider" aria-expanded="${addOpen ? 'true' : 'false'}">+ Add Provider</button>`;
    const configuredIds = new Set(providers.map((p) => p.id));
    const freeCatalogItems = exports.HUD_FREE_BLUEPRINTS.filter((bp) => {
        if (!searchQuery)
            return true;
        const q = searchQuery.toLowerCase();
        return bp.label.toLowerCase().includes(q) || bp.id.toLowerCase().includes(q);
    });
    const freeCatalogHint = `<details class="agy-hub-free-catalog" data-agy-free-catalog="true" style="margin-top:6px;font-size:11px;">` +
        `<summary style="cursor:pointer;opacity:0.88;">Free API Catalog (${exports.HUD_FREE_BLUEPRINTS.length} built-in — click Key ↗ or Batch Import)</summary>` +
        `<div style="margin-top:6px;display:flex;flex-wrap:wrap;gap:4px;">` +
        freeCatalogItems
            .map((bp) => {
            const added = configuredIds.has(bp.id) || providers.some((p) => hudProviderMatchesFreeBlueprint(bp.id, p.id));
            return (`<span style="display:inline-flex;align-items:center;gap:2px;">` +
                `<button type="button" class="agy-hub-btn agy-hub-btn--sm${added ? ' agy-hub-active' : ''}" ` +
                `data-agy-hub-control="pick-free-blueprint" data-agy-hub-value="${(0, types_1.esc)(bp.id)}" ` +
                `title="${(0, types_1.esc)(bp.baseUrl)}" style="font-size:10px;padding:2px 6px;">` +
                `${added ? '✓ ' : '+ '}${(0, types_1.esc)(bp.label)}</button>` +
                `<button type="button" class="agy-hub-btn agy-hub-btn--xs" ` +
                `data-agy-hub-control="open-free-key-url" data-agy-hub-value="${(0, types_1.esc)(bp.id)}" ` +
                `title="Open ${(0, types_1.esc)(bp.label)} API Key console" style="font-size:9px;padding:2px 4px;">Key↗</button>` +
                `<button type="button" class="agy-hub-btn agy-hub-btn--xs agy-hub-btn--primary" ` +
                `data-agy-hub-control="start-free-auth" data-agy-hub-value="${(0, types_1.esc)(bp.id)}" ` +
                `title="One-click sign-in for ${(0, types_1.esc)(bp.label)} and add to free-pool">One-click sign-in</button>` +
                `</span>`);
        })
            .join('') +
        `</div>` +
        `<div class="agy-hub-free-batch" data-agy-free-batch="true" style="margin-top:8px;padding-top:6px;border-top:1px solid rgba(255,255,255,0.08);">` +
        `<div style="font-size:10px;opacity:0.8;margin-bottom:4px;">Batch Import Keys (one per line: <code>provider=API_KEY</code>, auto-encrypted &amp; added to <code>free-pool</code>)</div>` +
        `<textarea class="agy-hub-input" data-agy-hub-input="free-batch-keys" rows="3" ` +
        `placeholder="groq_free=gsk_...&#10;openrouter_free=sk-or-...&#10;google_gemini=AIza...&#10;nvidia_nim=nvapi-..." ` +
        `style="width:100%;font-size:10px;font-family:monospace;resize:vertical;padding:4px 6px;"></textarea>` +
        `<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:4px;">` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="auto-onboard-free" ` +
        `title="Discover, verify, and enroll free providers from Hub config, environment variables, or pasted keys">Auto-Onboard</button>` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--sm agy-hub-btn--primary" data-agy-hub-control="batch-import-free-keys">Import All &amp; Add to free-pool</button>` +
        (deps.freeBatchStatus ? `<span style="font-size:10px;opacity:0.88;" data-agy-free-batch-status="true">${(0, types_1.esc)(deps.freeBatchStatus)}</span>` : '') +
        `</div>` +
        `</div>` +
        `</details>`;
    const priorityEnabled = deps.snapshot?.state?.providerPriority?.enabled === true;
    const priorityBtn = `<button type="button" class="agy-hub-btn agy-hub-btn--sm agy-hub-priority-btn${priorityEnabled ? ' agy-hub-active' : ''}" ` +
        `data-agy-hub-control="open-priority-modal">` +
        `Subagents Priority <span class="agy-hub-priority-badge${priorityEnabled ? ' agy-hub-priority-badge--on' : ''}">${priorityEnabled ? 'On' : 'Off'}</span>` +
        `</button>`;
    const groupModalOpen = deps.groupModalOpen === true;
    const groupModalHtml = groupModalOpen
        ? renderProviderGroupModal(deps, collapseOverviewProviderEntries(providers, deps.selectedProviderId, deps.activeWorkbuddySourceId, deps.snapshot), icons)
        : '';
    const groupBtn = `<button type="button" class="agy-hub-btn agy-hub-btn--sm${groupModalOpen ? ' agy-hub-active' : ''}" ` +
        `data-agy-hub-control="toggle-group-select" aria-expanded="${groupModalOpen ? 'true' : 'false'}">+ Group</button>`;
    const groupsMap = deps.snapshot?.state?.providerGroups;
    const groupList = groupsMap ? Object.values(groupsMap) : [];
    const groupsHtml = groupList.length > 0
        ? `<div class="agy-hub-card agy-hub-groups-card" data-agy-hub-card="provider-groups" style="margin-top:6px;padding:8px;">` +
            `<div style="font-size:11px;font-weight:600;margin-bottom:4px;">AI Provider Groups (${groupList.length})</div>` +
            groupList
                .map((g) => {
                const probeText = deps.groupProbeStatus?.[g.id] || '';
                return (`<div data-agy-provider-group="${(0, types_1.esc)(g.id)}" style="display:flex;flex-direction:column;gap:2px;font-size:11px;padding:3px 0;border-bottom:1px solid rgba(255,255,255,0.06);">` +
                    `<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">` +
                    `<span><strong>${(0, types_1.esc)(g.name)}</strong> · ${g.providerIds.length} providers · ${(0, types_1.esc)(g.taskScope)}</span>` +
                    `<span style="display:inline-flex;align-items:center;gap:4px;">` +
                    `<span style="opacity:0.8;">${g.enabled ? (g.autoBalance ? 'Auto' : 'On') : 'Off'}</span>` +
                    `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="probe-provider-group" data-agy-hub-value="${(0, types_1.esc)(g.id)}" title="Check & reconnect group">Check</button>` +
                    `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="delete-provider-group" data-agy-hub-value="${(0, types_1.esc)(g.id)}" title="Delete group">×</button>` +
                    `</span>` +
                    `</div>` +
                    (probeText ? `<div style="font-size:10px;opacity:0.8;" data-agy-group-probe-status="${(0, types_1.esc)(g.id)}">${(0, types_1.esc)(probeText)}</div>` : '') +
                    `</div>`);
            })
                .join('') +
            `</div>`
        : '';
    const lowPrivacySet = new Set(Array.isArray(deps.snapshot?.state?.lowPrivacyProviders)
        ? deps.snapshot.state.lowPrivacyProviders.filter((v) => typeof v === 'string' && v.trim().length > 0)
        : []);
    const lowPrivacyTiles = providers
        .map((p) => {
        const pid = p.id;
        const label = p.label || pid;
        const checked = lowPrivacySet.has(pid);
        const cat = categoryOf(p);
        return (`<label class="agy-hub-group-tile" data-agy-low-privacy-item="${(0, types_1.esc)(pid)}" data-agy-low-privacy-full-label="${(0, types_1.esc)(label)}" title="${(0, types_1.esc)(label)}" style="display:flex;align-items:center;gap:4px;min-width:0;padding:3px 5px;border-radius:6px;border:1px solid var(--agy-hairline,rgba(255,255,255,0.1));font-size:10.5px;cursor:pointer;">` +
            `<input type="checkbox" class="agy-hub-group-chk" data-agy-hub-control="toggle-low-privacy-member" data-agy-hub-value="${(0, types_1.esc)(pid)}"${checked ? ' checked' : ''} aria-label="Mark ${(0, types_1.esc)(label)} as low-privacy" style="margin:0;flex:none;" />` +
            (0, sourceDock_1.renderIconSlot)(p.id, label, icons, p.endpoint, 'agy-hub-icon-slot--sm') +
            `<span style="flex:1 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${(0, types_1.esc)(label)}</span>` +
            `<span style="flex:none;font-size:9px;opacity:0.7;">${(0, types_1.esc)(CATEGORY_LABELS[cat] || '')}</span>` +
            `</label>`);
    })
        .join('');
    const lowPrivacyGroupHtml = `<details class="agy-hub-low-privacy-group" data-agy-low-privacy-group="true" style="margin-top:6px;font-size:11px;">` +
        `<summary style="cursor:pointer;opacity:0.88;">Low-Privacy Group (${lowPrivacySet.size} provider${lowPrivacySet.size === 1 ? '' : 's'} — check to add)</summary>` +
        `<div style="font-size:10px;opacity:0.78;margin-top:4px;">Checked providers are disabled together in a conversation when its Low-Privacy button is ON. Other conversations stay untouched.</div>` +
        `<div class="agy-hub-low-privacy-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(132px,1fr));gap:4px;margin-top:6px;max-height:180px;overflow:auto;">` +
        (lowPrivacyTiles || `<div class="agy-hub-empty" style="font-size:10.5px;opacity:0.75;">No providers available</div>`) +
        `</div>` +
        `</details>`;
    return (`<div class="agy-hub-card agy-hub-providers-card">` +
        toolbarHtml +
        listHtml +
        connModalHtml +
        groupModalHtml +
        groupsHtml +
        lowPrivacyGroupHtml +
        freeCatalogHint +
        `<div class="agy-hub-prov-footer">${addToggle}${groupBtn}${priorityBtn}</div>` +
        (addOpen ? renderAddProviderForm(deps) : '') +
        `</div>`);
}
/** Merge saved priority order with all visible providers (each provider once). */
function mergeProviderPriorityOrder(providers, savedOrder) {
    const byId = new Map();
    for (const p of providers)
        byId.set(p.id, p);
    const out = [];
    const seen = new Set();
    if (Array.isArray(savedOrder)) {
        for (const id of savedOrder) {
            const p = byId.get(id);
            if (p && !seen.has(p.id)) {
                seen.add(p.id);
                out.push(p);
            }
        }
    }
    for (const p of providers) {
        if (!seen.has(p.id)) {
            seen.add(p.id);
            out.push(p);
        }
    }
    return out;
}
function renderPriorityModal(deps) {
    const providers = deps.snapshot?.providers || [];
    const priority = deps.snapshot?.state?.providerPriority;
    const enabled = priority?.enabled === true;
    const ordered = mergeProviderPriorityOrder(providers, priority?.order);
    const icons = iconMap(deps);
    const rows = ordered
        .map((p, idx) => {
        const isFirst = idx === 0;
        const isLast = idx === ordered.length - 1;
        const displayLabel = p.id === 'trae-cn' ? 'Trae CN' : p.id === 'trae-global' ? 'Trae Global' : p.label || p.id;
        const cp = p.computedPriority;
        const computedHtml = cp
            ? `<span class="agy-hub-priority-computed" data-agy-priority-computed="${(0, types_1.esc)(String(cp.rank))}" ` +
                `style="font-size:10px;opacity:0.62;font-variant-numeric:tabular-nums;white-space:nowrap;" ` +
                `title="Live computed priority (manual order is only a soft weighting)">` +
                `#${(0, types_1.esc)(String(cp.rank))} \u00b7 ${(0, types_1.esc)(cp.quotaTierLabel || '')} (${(0, types_1.esc)(String(cp.score))})</span>`
            : '';
        return (`<div class="agy-hub-priority-row" data-agy-hub-provider="${(0, types_1.esc)(p.id)}">` +
            `<span class="agy-hub-priority-rank">#${idx + 1}</span>` +
            (0, sourceDock_1.renderIconSlot)(p.id, displayLabel, icons, p.endpoint, 'agy-hub-icon-slot--sm') +
            `<span class="agy-hub-priority-name">${(0, types_1.esc)(displayLabel)}</span>` +
            computedHtml +
            `<span class="agy-hub-priority-actions">` +
            `<button type="button" class="agy-hub-btn agy-hub-btn--sm agy-hub-priority-move-btn" ` +
            `data-agy-hub-control="priority-move-up" data-agy-hub-value="${(0, types_1.esc)(p.id)}" ` +
            `aria-label="Move ${(0, types_1.esc)(p.label || p.id)} up"${isFirst ? ' disabled' : ''}>\u2191</button>` +
            `<button type="button" class="agy-hub-btn agy-hub-btn--sm agy-hub-priority-move-btn" ` +
            `data-agy-hub-control="priority-move-down" data-agy-hub-value="${(0, types_1.esc)(p.id)}" ` +
            `aria-label="Move ${(0, types_1.esc)(p.label || p.id)} down"${isLast ? ' disabled' : ''}>\u2193</button>` +
            `</span>` +
            `</div>`);
    })
        .join('');
    const scopeBadge = deps.hudScopeMode === 'session' && deps.activeSessionId
        ? ` · Session ${(0, sessionBinding_1.formatShortSessionId)(deps.activeSessionId)}`
        : ' · Global';
    return (`<div class="agy-hub-wb-modal-backdrop" role="dialog" aria-modal="true" aria-label="Subagents Priority">` +
        `<div class="agy-hub-wb-modal agy-hub-priority-modal">` +
        `<div class="agy-hub-wb-modal-head">` +
        `<span class="agy-hub-wb-modal-title">Subagents Priority${(0, types_1.esc)(scopeBadge)}</span>` +
        `<button type="button" class="agy-hub-icon-btn agy-hub-wb-modal-close" ` +
        `data-agy-hub-control="priority-modal-close" aria-label="Close">&times;</button>` +
        `</div>` +
        `<div class="agy-hub-priority-hint" data-agy-priority-hint="true" style="font-size:10px;opacity:0.78;margin-bottom:4px;">` +
        `人工加权（仅影响同层/临近状态，不锁死最终优先级；大幅提权可通过自然语言临时提高）</div>` +
        `<div class="agy-hub-priority-toggle-row">` +
        `<span class="agy-hub-priority-toggle-label">Use Priority Order</span>` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--sm agy-hub-priority-toggle-btn${enabled ? ' agy-hub-active' : ''}" ` +
        `data-agy-hub-control="priority-toggle" aria-pressed="${enabled ? 'true' : 'false'}">${enabled ? 'ON' : 'OFF'}</button>` +
        `</div>` +
        `<div class="agy-hub-priority-list${enabled ? '' : ' agy-hub-priority-list--disabled'}">` +
        (rows || `<div class="agy-hub-empty">No providers configured</div>`) +
        `</div>` +
        `<div class="agy-hub-wb-modal-foot">` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="priority-modal-close">Done</button>` +
        `</div>` +
        `</div>` +
        `</div>`);
}
exports.CAPSULE_METRIC_OPTIONS = [
    { id: 'auto', label: 'Auto (default)' },
    { id: 'rate', label: 'Token speed' },
    { id: 'quota', label: 'Quota / Balance' },
    { id: 'today_tokens', label: 'Today tokens' },
    { id: 'today_cost', label: 'Today cost' },
    { id: 'checkin', label: 'Check-in status' },
];
function normalizeCapsuleMetric(value) {
    return exports.CAPSULE_METRIC_OPTIONS.some((option) => option.id === value)
        ? value
        : 'auto';
}
function renderCapsuleDisplayCard(deps) {
    const active = normalizeCapsuleMetric(deps.snapshot?.state?.ui?.capsuleMetric);
    const options = exports.CAPSULE_METRIC_OPTIONS.map((option) => `<option value="${option.id}"${option.id === active ? ' selected' : ''}>${(0, types_1.esc)(option.label)}</option>`).join('');
    return (`<div class="agy-hub-capsule-display" data-agy-hub-card="capsule-display">` +
        `<label class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Capsule Display</span>` +
        `<select class="agy-hub-select" data-agy-hub-control="capsule-metric" aria-label="Capsule display metric">${options}</select>` +
        `</label></div>`);
}
function renderOverrides(deps) {
    const config = deps.subagentConfig;
    const models = config?.models || [];
    const overrides = deps.snapshot?.state?.subagentOverrides || {};
    const defaults = deps.snapshot?.state?.subagentDefaults || {};
    const optionLabels = {
        inherit: 'Inherit',
        free_then_cheap: 'Free \u2192 Cheap \u2192 Fast',
        lock: 'Lock',
    };
    const rows = models
        .map((m) => {
        const policy = overrides[m.name];
        const defaultPolicy = defaults[m.name];
        let mode = 'inherit';
        if (policy && (policy.mode === 'lock' || policy.mode === 'fixed'))
            mode = 'lock';
        else if (policy && policy.mode === 'free_then_cheap')
            mode = 'free_then_cheap';
        else if (defaultPolicy && defaultPolicy.strategy === 'free_then_cheap')
            mode = 'free_then_cheap';
        const opts = ['inherit', 'free_then_cheap', 'lock']
            .map((v) => `<option value="${v}"${v === mode ? ' selected' : ''}>${(0, types_1.esc)(optionLabels[v])}</option>`)
            .join('');
        return (`<div class="agy-hub-override-row">` +
            `<span class="agy-hub-override-name">${(0, types_1.esc)(m.displayName || m.name)}</span>` +
            `<select class="agy-hub-select" data-agy-hub-control="subagent-override" data-agy-hub-value="${(0, types_1.esc)(m.name)}">${opts}</select>` +
            `</div>`);
    })
        .join('');
    return (`<details class="agy-hub-accordion">` +
        `<summary>Subagent Overrides</summary>` +
        `<div class="agy-hub-accordion-body">` +
        `<button type="button" class="agy-hub-btn" data-agy-hub-control="apply-free-cheap-fast">Apply Free \u2192 Cheap \u2192 Fast</button>` +
        (rows || `<div class="agy-hub-empty">No subagent models</div>`) +
        `</div>` +
        `</details>`);
}
const ORCHESTRATOR_TIER_LABELS = {
    tier_reasoning: 'Reasoning',
    tier_standard: 'Standard',
    tier_fast: 'Fast',
};
const ORCHESTRATOR_TIER_ORDER = [
    'tier_reasoning',
    'tier_standard',
    'tier_fast',
];
function orchestratorTierLabel(tier) {
    return ORCHESTRATOR_TIER_LABELS[tier] ?? tier;
}
function formatOrchestratorCooldown(untilMs, nowMs) {
    if (typeof untilMs !== 'number' || !Number.isFinite(untilMs))
        return '';
    const remainingSec = Math.max(0, Math.ceil((untilMs - nowMs) / 1000));
    if (remainingSec <= 0)
        return '';
    if (remainingSec >= 60) {
        const minutes = Math.floor(remainingSec / 60);
        const seconds = remainingSec % 60;
        return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
    }
    return `${remainingSec}s`;
}
function renderOrchestratorWorkerChip(worker, nowMs) {
    const cooldown = formatOrchestratorCooldown(worker.cooldownUntilMs, nowMs);
    const stateText = cooldown ? `${worker.state} ${cooldown}` : worker.state;
    const errorText = worker.lastErrorCode ? ` · ${worker.lastErrorCode}` : '';
    const accountText = worker.accountKey ? ` (${worker.accountKey})` : '';
    const concurrencyText = `${worker.inFlight}/${worker.maxConcurrency}`;
    return (`<span class="agy-hub-orch-worker" data-agy-orchestrator-worker="${(0, types_1.esc)(worker.workerId)}"` +
        ` data-agy-orchestrator-worker-state="${(0, types_1.esc)(worker.state)}">` +
        `<span class="agy-hub-orch-worker-provider">${(0, types_1.esc)(worker.providerId)}${(0, types_1.esc)(accountText)}</span>` +
        ` · <span class="agy-hub-orch-worker-state">${(0, types_1.esc)(stateText)}</span>` +
        ` · <span class="agy-hub-orch-worker-load">${(0, types_1.esc)(concurrencyText)}</span>` +
        (errorText ? `<span class="agy-hub-orch-worker-error">${(0, types_1.esc)(errorText)}</span>` : '') +
        `</span>`);
}
function renderOrchestratorTierGroup(tier, workers, nowMs) {
    const stateCounts = new Map();
    for (const worker of workers) {
        stateCounts.set(worker.state, (stateCounts.get(worker.state) || 0) + 1);
    }
    const summary = Array.from(stateCounts.entries())
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([state, count]) => `${state} ${count}`)
        .join(' · ');
    return (`<div class="agy-hub-orch-tier" data-agy-orchestrator-tier="${(0, types_1.esc)(tier)}">` +
        `<div class="agy-hub-orch-tier-head"><span class="agy-hub-orch-tier-name">${(0, types_1.esc)(orchestratorTierLabel(tier))}</span>` +
        `<span class="agy-hub-orch-tier-counts">${(0, types_1.esc)(summary || 'no workers')}</span></div>` +
        `<div class="agy-hub-orch-workers">${workers.map((worker) => renderOrchestratorWorkerChip(worker, nowMs)).join('')}</div>` +
        `</div>`);
}
function renderOrchestratorRun(run, nowMs) {
    const tasks = run.tasks;
    const pct = tasks.total > 0 ? Math.round((tasks.done / tasks.total) * 100) : 0;
    const displayStatus = run.done ? 'DONE' : run.status;
    const statusClass = run.done
        ? run.status === 'ALL_DONE'
            ? 'agy-hub-orch-status--done'
            : 'agy-hub-orch-status--warn'
        : 'agy-hub-orch-status--active';
    const byTier = new Map();
    for (const worker of run.workers) {
        const list = byTier.get(worker.tier) || [];
        list.push(worker);
        byTier.set(worker.tier, list);
    }
    const tiers = Array.from(byTier.keys()).sort((a, b) => {
        const ai = ORCHESTRATOR_TIER_ORDER.indexOf(a);
        const bi = ORCHESTRATOR_TIER_ORDER.indexOf(b);
        if (ai !== -1 || bi !== -1)
            return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
        return a.localeCompare(b);
    });
    const safeRunId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(run.runId) && !run.runId.includes('..');
    const canAbort = safeRunId && !run.done && run.status === 'RUNNING';
    const stats = run.stats;
    return (`<div class="agy-hub-orch-run" data-agy-orchestrator-run="${(0, types_1.esc)(run.runId)}"` +
        ` data-agy-orchestrator-done="${run.done ? 'true' : 'false'}">` +
        `<div class="agy-hub-orch-run-head">` +
        `<span class="agy-hub-orch-run-id">${(0, types_1.esc)(run.runId)}</span>` +
        `<span class="agy-hub-orch-status ${statusClass}" data-agy-orchestrator-status="${(0, types_1.esc)(displayStatus)}">${(0, types_1.esc)(displayStatus)}</span>` +
        `<span class="agy-hub-orch-progress">${tasks.done}/${tasks.total} (${pct}%)</span>` +
        (canAbort
            ? `<button type="button" class="agy-hub-btn agy-hub-btn--danger" data-agy-hub-control="abort-orchestrator" data-agy-hub-value="${(0, types_1.esc)(run.runId)}">Abort</button>`
            : '') +
        `</div>` +
        `<div class="agy-hub-orch-stats">` +
        `<span class="agy-hub-orch-stat">tokens saved ~${(0, types_1.esc)((0, types_1.formatTokens)(Math.max(0, stats.savedTokensEst)))}</span>` +
        `<span class="agy-hub-orch-stat">switches ${stats.workerSwitches}</span>` +
        `<span class="agy-hub-orch-stat">faults ${stats.workerFaults}</span>` +
        `<span class="agy-hub-orch-stat">escalated ${stats.escalated}</span>` +
        `<span class="agy-hub-orch-stat">review rejects ${stats.reviewRejects}</span>` +
        `<span class="agy-hub-orch-stat">wakeups ${stats.mainWakeups}</span>` +
        `</div>` +
        `<div class="agy-hub-orch-tiers">${tiers
            .map((tier) => renderOrchestratorTierGroup(tier, byTier.get(tier) || [], nowMs))
            .join('')}</div>` +
        `</div>`);
}
function renderOrchestratorCard(deps) {
    const summary = (0, types_1.resolveOrchestratorSummary)(deps.snapshot);
    if (!summary || !Array.isArray(summary.runs) || summary.runs.length === 0)
        return '';
    const ordered = [...summary.runs].sort((a, b) => {
        if (a.done !== b.done)
            return a.done ? 1 : -1;
        return b.updatedAt - a.updatedAt;
    });
    const activeRuns = ordered.filter((run) => !run.done).length;
    const badge = activeRuns > 0
        ? `<span class="agy-hub-orch-badge agy-hub-orch-badge--active">${activeRuns} active</span>`
        : `<span class="agy-hub-orch-badge">idle</span>`;
    return (`<section class="agy-hub-card agy-hub-orch-card" data-agy-hub-card="orchestrator"` +
        ` data-agy-orchestrator-active="${activeRuns}" data-agy-orchestrator-total="${ordered.length}">` +
        `<div class="agy-hub-orch-head">` +
        `<span class="agy-hub-orch-title">Orchestrator (read-only)</span>` +
        badge +
        `</div>` +
        `<div class="agy-hub-orch-runs">${ordered
            .slice(0, 8)
            .map((run) => renderOrchestratorRun(run, deps.now))
            .join('')}</div>` +
        `</section>`);
}
function formatLocalIdleRemaining(remainingMs) {
    const sec = Math.max(0, Math.round(remainingMs / 1000));
    if (sec <= 0)
        return 'due';
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    if (m >= 60) {
        const h = Math.floor(m / 60);
        return `${h}h${String(m % 60).padStart(2, '0')}m`;
    }
    return m > 0 ? `${m}m${String(s).padStart(2, '0')}s` : `${s}s`;
}
const CLI_IDLE_PROVIDER_IDS = new Set([
    'cli_subagent',
    'workbuddy-cn',
    'workbuddy-intl',
    'qoder-cn',
    'qoder-global',
    'trae-cn',
    'trae-global',
    'opencode',
]);
const IDE_IDLE_PROVIDER_IDS = new Set(['ide_cdp', 'trae_local']);
function idleCategoryOfProvider(provider) {
    if (provider.category === 'local')
        return 'local';
    if (provider.category === 'cli' || CLI_IDLE_PROVIDER_IDS.has(provider.id) || provider.driver === 'cli_subagent') {
        return 'cli';
    }
    if (provider.category === 'ide' || IDE_IDLE_PROVIDER_IDS.has(provider.id) || provider.driver === 'ide') {
        return 'ide';
    }
    const cat = categoryOf(provider);
    if (cat === 'local' || cat === 'cli' || cat === 'ide')
        return cat;
    return null;
}
function positiveDurationMs(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}
function buildTimeoutOptions(timeoutMinutes) {
    const presetMinutes = Array.from(new Set([5, 10, 15, 30, 60, timeoutMinutes])).sort((a, b) => a - b);
    return presetMinutes
        .map((m) => `<option value="${m}"${m === timeoutMinutes ? ' selected' : ''}>${m} min</option>`)
        .join('');
}
/** REQ-011 — compact single-line provider idle shutdown controls (Local / CLI / IDE, OFF at bottom of select). */
function renderLocalModelIdleCard(snapshot, _now = Date.now()) {
    const providers = snapshot?.providers || [];
    const status = snapshot?.localModelsStatus;
    const statusProviders = status?.providers || [];
    const hasAnyIdleCandidate = statusProviders.length > 0 || providers.some((p) => idleCategoryOfProvider(p) !== null);
    if (!hasAnyIdleCandidate)
        return '';
    const config = status?.config ??
        snapshot?.state?.localModelLifecycle ?? { enabled: true, idleTimeoutMs: 600000 };
    const enabled = config.enabled !== false;
    const timeoutMinutes = Math.max(1, Math.round(positiveDurationMs(config.idleTimeoutMs, 600000) / 60000));
    const cliEnabled = config.cliEnabled !== false;
    const cliTimeoutMinutes = Math.max(1, Math.round(positiveDurationMs(config.cliIdleTimeoutMs, 1800000) / 60000));
    const ideEnabled = config.ideEnabled !== false;
    const ideTimeoutMinutes = Math.max(1, Math.round(positiveDurationMs(config.ideIdleTimeoutMs, 600000) / 60000));
    const buildCompactTimeoutOptions = (selectedMinutes, isEnabled) => {
        const presets = Array.from(new Set([5, 10, 15, 30, 60, selectedMinutes])).sort((a, b) => a - b);
        const timeOpts = presets
            .map((m) => `<option value="${m}"${isEnabled && m === selectedMinutes ? ' selected' : ''}>${m}m</option>`)
            .join('');
        return `${timeOpts}<option value="0"${!isEnabled ? ' selected' : ''}>OFF</option>`;
    };
    return (`<div class="agy-hub-card agy-hub-local-idle-card" data-agy-local-idle-card="true">` +
        `<div class="agy-hub-local-idle-head">` +
        `<div class="agy-hub-local-idle-title">Idle Shutdown</div>` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="local-model-unload">Unload Now</button>` +
        `</div>` +
        `<div class="agy-hub-idle-rows">` +
        `<div class="agy-hub-idle-row">` +
        `<span class="agy-hub-idle-label">Local</span>` +
        `<select class="agy-hub-select agy-hub-idle-select" data-agy-hub-control="local-model-idle-timeout" aria-label="Local model idle timeout">` +
        buildCompactTimeoutOptions(timeoutMinutes, enabled) +
        `</select>` +
        `</div>` +
        `<div class="agy-hub-idle-row">` +
        `<span class="agy-hub-idle-label">CLI</span>` +
        `<select class="agy-hub-select agy-hub-idle-select" data-agy-hub-control="cli-idle-timeout" aria-label="CLI provider idle timeout">` +
        buildCompactTimeoutOptions(cliTimeoutMinutes, cliEnabled) +
        `</select>` +
        `</div>` +
        `<div class="agy-hub-idle-row">` +
        `<span class="agy-hub-idle-label">IDE</span>` +
        `<select class="agy-hub-select agy-hub-idle-select" data-agy-hub-control="ide-idle-timeout" aria-label="IDE provider idle timeout">` +
        buildCompactTimeoutOptions(ideTimeoutMinutes, ideEnabled) +
        `</select>` +
        `</div>` +
        `</div>` +
        `</div>`);
}
function renderTraeWorkerPanel(deps) {
    const worker = deps.snapshot?.traeWorker;
    if (!worker)
        return '';
    const busy = deps.traeWorkerBusy === true;
    const disabled = busy ? ' disabled aria-busy="true"' : '';
    const state = worker.state || 'stopped';
    const active = worker.activeTask;
    const activeHtml = active
        ? `<div class="agy-hub-provider-status">Active task: ${(0, types_1.esc)(active.taskId)}` +
            (active.providerId ? ` via ${(0, types_1.esc)(active.providerId)}` : '') +
            (active.modelId ? `/${(0, types_1.esc)(active.modelId)}` : '') +
            ` · stage ${(0, types_1.esc)(active.stage)} · heartbeat ${(0, types_1.esc)(active.lastHeartbeatAt)}` +
            (active.note ? ` · ${(0, types_1.esc)(active.note)}` : '') +
            `</div>`
        : `<div class="agy-hub-provider-status">No active TRAE task · queue ${worker.queueLength ?? 0}</div>`;
    const cooldown = worker.cooldown;
    const cooldownHtml = cooldown
        ? `<div class="agy-hub-provider-status agy-hub-provider-status--error">Cooldown until ${(0, types_1.esc)(cooldown.until)} (${(0, types_1.esc)(cooldown.reason)}` +
            (cooldown.retryAfterSec ? `, retry after ${cooldown.retryAfterSec}s` : '') +
            `) · timeout streak ${worker.timeoutStreak ?? 0}</div>`
        : '';
    const errors = [
        worker.bridgeError ? `Bridge: ${worker.bridgeError}` : '',
        worker.lastError ? `Last error: ${worker.lastError}` : '',
    ].filter(Boolean);
    const errorHtml = errors.length
        ? `<div class="agy-hub-provider-status agy-hub-provider-status--error">${(0, types_1.esc)(errors.join(' | '))}</div>`
        : '';
    const sub = worker.lastSubmission;
    const subHtml = sub
        ? `<div class="agy-hub-provider-status">Last submission: ${(0, types_1.esc)(sub.taskId)} · ${(0, types_1.esc)(sub.status)} · ${(0, types_1.esc)(sub.submittedAt)} — ${(0, types_1.esc)(sub.summary)}` +
            (sub.changedFiles.length ? ` (${sub.changedFiles.length} changed file(s))` : '') +
            `</div>`
        : '';
    const sel = worker.selectors;
    const selCounts = sel?.counts;
    const selHtml = `<div class="agy-hub-provider-status${sel && !sel.ok ? ' agy-hub-provider-status--error' : sel?.ok ? ' agy-hub-provider-status--ok' : ''}">` +
        `Selectors: ${sel?.ok ? 'OK' : 'NOT READY'} · ${(0, types_1.esc)(sel?.path || worker.selectorsPath || 'trae-selectors.json')}` +
        (selCounts
            ? ` · newChat ${selCounts.newChat}, chatInput ${selCounts.chatInput}, sendButton ${selCounts.sendButton}, stopButton ${selCounts.stopButton}, lastReply ${selCounts.lastReply}`
            : '') +
        (sel?.error ? ` · ${(0, types_1.esc)(sel.error)}` : '') +
        `</div>`;
    const check = worker.lastSelfCheck;
    const checkHtml = check
        ? `<div class="agy-hub-provider-status${check.ok ? ' agy-hub-provider-status--ok' : ' agy-hub-provider-status--error'}">Last self-check: ${check.ok ? 'PASS' : 'FAIL'} · CDP ${check.cdp.ok ? 'OK' : `FAIL${check.cdp.error ? ` (${(0, types_1.esc)(check.cdp.error)})` : ''}`} · MCP ${check.mcp.ok ? 'OK' : `FAIL${check.mcp.error ? ` (${(0, types_1.esc)(check.mcp.error)})` : ''}`} · Selectors ${check.selectors.ok ? 'OK' : 'FAIL'}</div>`
        : '';
    const launch = worker.lastLaunch;
    const launchHtml = launch
        ? `<div class="agy-hub-provider-status">Last launch: ${launch.pid ? `pid ${launch.pid}` : 'no pid'} · ${(0, types_1.esc)((launch.args || []).join(' '))}${launch.error ? ` · ${(0, types_1.esc)(launch.error)}` : ''}</div>`
        : '';
    const lifecycleMode = worker.lifecycleMode === 'persistent' ? 'persistent' : 'on_demand';
    const idleTtlSec = Math.max(1, Math.round((worker.idleTtlMs ?? 180000) / 1000));
    const offscreenEnabled = worker.offscreenWindow !== false;
    const slimEnabled = Boolean(worker.slimProfile);
    const lifecycleBits = [
        `Lifecycle: ${lifecycleMode} (idle TTL ${idleTtlSec}s)`,
        `offscreen window: ${offscreenEnabled ? 'on' : 'off'}`,
        `slim profile: ${slimEnabled ? 'on' : 'off'}`,
    ];
    if (worker.managedPid != null)
        lifecycleBits.push(`managed pid ${worker.managedPid}`);
    if (worker.idleDeadlineAt)
        lifecycleBits.push(`idle deadline ${worker.idleDeadlineAt}`);
    if (worker.effectiveProfileDir)
        lifecycleBits.push(`profile ${worker.effectiveProfileDir}`);
    if (worker.effectiveExtensionsDir)
        lifecycleBits.push(`extensions ${worker.effectiveExtensionsDir}`);
    if (worker.lastIdleKill)
        lifecycleBits.push(`last idle kill ${worker.lastIdleKill.at}${worker.lastIdleKill.reason ? ` (${worker.lastIdleKill.reason})` : ''}`);
    if (worker.lastColdStart)
        lifecycleBits.push(`last cold start ${worker.lastColdStart.at}`);
    const lifecycleHtml = `<div class="agy-hub-provider-status" data-agy-trae-lifecycle="true">${(0, types_1.esc)(lifecycleBits.join(' · '))}</div>`;
    const statusText = deps.traeWorkerStatusText?.trim() || '';
    const btn = (control, label, title) => `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="${control}" title="${(0, types_1.esc)(title)}"${disabled}>${(0, types_1.esc)(label)}</button>`;
    const input = (name, label, value, placeholder, type = 'text') => `<label class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">${(0, types_1.esc)(label)}</span>` +
        `<input class="agy-hub-input" type="${type}" data-agy-hub-input="${name}" placeholder="${(0, types_1.esc)(placeholder)}" value="${(0, types_1.esc)(value)}" /></label>`;
    const checkbox = (name, label, checked) => `<label class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">${(0, types_1.esc)(label)}</span>` +
        `<input type="checkbox" data-agy-hub-input="${name}"${checked ? ' checked' : ''} /></label>`;
    return (`<div class="agy-hub-card" data-agy-hub-card="trae-worker" data-agy-trae-worker-state="${(0, types_1.esc)(state)}">` +
        `<div class="agy-hub-card-title">TRAE IDE Worker (CDP + MCP Callback) ` +
        `<span class="agy-hub-cat-pill">${(0, types_1.esc)(state.toUpperCase())}</span></div>` +
        `<div class="agy-hub-provider-status">MCP bridge: ${worker.listening ? 'listening' : 'not listening'} · ${(0, types_1.esc)(worker.bridgeUrl)} · CDP ${(0, types_1.esc)(worker.cdpUrl)} · single-flight</div>` +
        `<div class="agy-hub-provider-status">Local token: ${(0, types_1.esc)(worker.tokenMasked || '(none)')}${worker.hasLocalToken ? ' (stored securely in trae-worker.json)' : ''}</div>` +
        activeHtml +
        cooldownHtml +
        lifecycleHtml +
        errorHtml +
        subHtml +
        launchHtml +
        selHtml +
        checkHtml +
        `<div class="agy-hub-ctrl-grid">` +
        input('trae-exe-path', 'TRAE executable path', worker.exePath || '', '<path>/TRAE.exe') +
        input('trae-cdp-port', 'CDP port', String(worker.cdpPort ?? 9222), '9222', 'number') +
        input('trae-mcp-port', 'MCP port', String(worker.mcpPort ?? 18765), '18765', 'number') +
        input('trae-selectors-path', 'Selectors file path', worker.selectorsPath || '', 'trae-selectors.json') +
        input('trae-user-data-dir', 'User data dir (optional)', worker.userDataDir || '', '<path>/user-data') +
        input('trae-extensions-dir', 'Extensions dir (optional)', worker.extensionsDir || '', '<path>/extensions') +
        checkbox('trae-lightweight-mode', 'Lightweight mode (--disable-gpu, 512MB heap)', Boolean(worker.lightweightMode)) +
        `<label class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Lifecycle mode</span>` +
        `<select class="agy-hub-select" data-agy-hub-input="trae-lifecycle-mode">` +
        `<option value="on_demand"${lifecycleMode === 'on_demand' ? ' selected' : ''}>On-demand (idle reaper)</option>` +
        `<option value="persistent"${lifecycleMode === 'persistent' ? ' selected' : ''}>Persistent</option>` +
        `</select></label>` +
        input('trae-idle-ttl-sec', 'Idle TTL (sec)', String(idleTtlSec), '180', 'number') +
        checkbox('trae-offscreen-window', 'Off-screen window (no focus steal)', offscreenEnabled) +
        checkbox('trae-slim-profile', 'Slim profile (empty extensions + low-cost settings)', slimEnabled) +
        input('trae-profile-seed-dir', 'Profile seed dir (optional)', worker.profileSeedDir || '', '<path>/Trae CN') +
        `</div>` +
        `<div class="agy-hub-add-actions">` +
        btn('trae-worker-save', 'Save Config', 'Persist TRAE worker config') +
        btn('trae-worker-launch', 'Launch TRAE (CDP)', 'Launch TRAE with --remote-debugging-port and loopback address') +
        btn('trae-worker-copy-mcp', 'Copy .trae/mcp.json', 'Copy MCP config with local bearer token to clipboard') +
        btn('trae-worker-self-check', 'Self Check', 'Probe CDP target, own MCP bridge and selectors') +
        btn('trae-worker-clear-cooldown', 'Clear Cooldown', 'Clear TRAE worker cooldown and timeout streak') +
        btn('trae-worker-rotate-token', 'Rotate Token', 'Rotate and persist the local MCP bearer token') +
        `</div>` +
        `<label class="agy-hub-ctrl-field agy-hub-ctrl-field--full"><span class="agy-hub-ctrl-label">Import trae-selectors.json content</span>` +
        `<textarea class="agy-hub-input" rows="4" data-agy-hub-input="trae-selectors-json" ` +
        `placeholder='{"targetTitleKeywords":["TRAE"],"actions":{"newChat":["..."],"chatInput":["..."],"sendButton":["..."],"stopButton":["..."],"lastReply":["..."]}}'></textarea></label>` +
        `<div class="agy-hub-add-actions">` +
        btn('trae-worker-save-selectors', 'Save Selectors', 'Validate, write and hot-reload trae-selectors.json') +
        `</div>` +
        `<div class="agy-hub-provider-status" data-agy-trae-worker-status="true">${(0, types_1.esc)(statusText)}</div>` +
        `<div class="agy-hub-local-idle-hint">One TRAE task runs at a time. Dispatch wraps prompts with the callback protocol; forgotten callbacks are nudged after 15s and fall back to scraped partial replies. Launch uses --remote-debugging-port=${(0, types_1.esc)(String(worker.cdpPort ?? 9222))} --remote-debugging-address=127.0.0.1 --remote-allow-origins=*${worker.lightweightMode ? ' --disable-gpu --js-flags="--max-old-space-size=512"' : ''}.</div>` +
        `</div>`);
}
/** REQ-059 — Swarm status & policy card placed right above the Task drawer. */
function renderSwarmCard(deps) {
    const cfg = resolveSessionSwarmSettings(deps.snapshot, deps.activeSessionId);
    const swarm = deps.snapshot?.swarm;
    const activeRuns = swarm?.activeRuns ?? [];
    const recentRuns = swarm?.recentRuns ?? [];
    const workingMembers = activeRuns.reduce((sum, r) => sum + r.members.filter((m) => m.status === 'working').length, 0);
    const totalActiveMembers = activeRuns.reduce((sum, r) => sum + r.members.length, 0);
    const metaText = activeRuns.length > 0
        ? `${activeRuns.length} running · ${workingMembers}/${totalActiveMembers} working`
        : recentRuns.length > 0
            ? `Idle · ${recentRuns.length} recent`
            : cfg.enabled
                ? 'Ready (IDE subagents excluded)'
                : 'Off for this session';
    return (`<section class="agy-swarm-card" data-agy-hub-card="swarm">` +
        `<div class="agy-swarm-card-head">` +
        `<span class="agy-swarm-card-title">Swarm</span>` +
        `<span class="agy-swarm-card-meta">${(0, types_1.esc)(metaText)}</span>` +
        `<button type="button" class="agy-hub-btn" data-agy-hub-control="swarm-modal-open">Swarm List (${activeRuns.length + recentRuns.length})</button>` +
        `</div>` +
        `<div class="agy-swarm-switches">` +
        `<button type="button" class="agy-swarm-switch${cfg.exclusiveWrite ? ' is-on' : ''}" ` +
        `data-agy-hub-control="swarm-exclusive-write" aria-pressed="${cfg.exclusiveWrite ? 'true' : 'false'}" ` +
        `title="Prevent concurrent Swarm writers from editing overlapping paths">` +
        `互斥写域: ${cfg.exclusiveWrite ? 'ON' : 'OFF'}</button>` +
        `<button type="button" class="agy-swarm-switch${cfg.allowWorkerSpawn ? ' is-on' : ''}" ` +
        `data-agy-hub-control="swarm-allow-spawn" aria-pressed="${cfg.allowWorkerSpawn ? 'true' : 'false'}" ` +
        `title="Allow primary Swarm workers to spawn bounded depth-1 helpers (max 2/worker, total <=6)">` +
        `允许拉人: ${cfg.allowWorkerSpawn ? 'ON' : 'OFF'}</button>` +
        `</div>` +
        `</section>`);
}
/** REQ-059 — Scrollable Swarm List modal showing active/recent runs and what each subagent is doing. */
function renderSwarmModal(deps) {
    const swarm = deps.snapshot?.swarm;
    const runs = [...(swarm?.activeRuns ?? []), ...(swarm?.recentRuns ?? [])];
    const body = runs.length === 0
        ? `<div class="agy-swarm-card-meta" style="padding:16px 4px;text-align:center;">No Swarm runs yet. Enable the Swarm toggle next to Workhorse when needed.</div>`
        : runs
            .map((run) => {
            const stopBtn = run.status === 'running'
                ? `<button type="button" class="agy-hub-btn" data-agy-hub-control="swarm-stop-run" data-agy-hub-value="${(0, types_1.esc)(run.runId)}">Stop</button>`
                : '';
            const membersHtml = run.members.length === 0
                ? `<div class="agy-swarm-card-meta">No members yet.</div>`
                : run.members
                    .map((m) => {
                    const stClass = `st-${(0, types_1.esc)(m.status)}`;
                    const helperTag = m.depth === 1 ? ` · Helper${m.parentName ? ` of @${(0, types_1.esc)(m.parentName)}` : ''}` : '';
                    const provTag = m.provider ? ` · ${(0, types_1.esc)(m.provider)}` : '';
                    return (`<div class="agy-swarm-member">` +
                        `<span class="agy-swarm-member-status ${stClass}">${(0, types_1.esc)(m.status)}</span>` +
                        `<div class="agy-swarm-member-body">` +
                        `<div><strong>@${(0, types_1.esc)(m.name)}</strong> (${(0, types_1.esc)(m.role)}${helperTag}${provTag})</div>` +
                        `<div class="agy-swarm-member-act">${(0, types_1.esc)(m.currentActivity || m.error || 'Idle')}</div>` +
                        `</div>` +
                        `</div>`);
                })
                    .join('');
            return (`<div class="agy-swarm-run" data-agy-swarm-run="${(0, types_1.esc)(run.runId)}">` +
                `<div class="agy-swarm-run-head">` +
                `<div><strong>${(0, types_1.esc)(run.title)}</strong> <span class="agy-swarm-card-meta">[${(0, types_1.esc)(run.status)} · ${run.messageCount}/${run.maxMessages} msgs]</span></div>` +
                stopBtn +
                `</div>` +
                `<div class="agy-swarm-card-meta" title="${(0, types_1.esc)(run.goal)}">${(0, types_1.esc)(run.goal)}</div>` +
                membersHtml +
                `</div>`);
        })
            .join('');
    return (`<div class="agy-swarm-modal-backdrop" data-agy-swarm-modal="open" role="dialog" aria-label="Swarm List">` +
        `<div class="agy-swarm-modal">` +
        `<div class="agy-swarm-modal-head">` +
        `<strong>Swarm Activity (${runs.length})</strong>` +
        `<button type="button" class="agy-hub-btn" data-agy-hub-control="swarm-modal-close" aria-label="Close">×</button>` +
        `</div>` +
        `<div class="agy-swarm-list" data-agy-swarm-list="true">${body}</div>` +
        `</div>` +
        `</div>`);
}
/** Full Overview panel body (header is rendered separately by the popover). */
/**
 * Phase 3D — HUD lightweight resilience pill.
 *
 * Thin glue over `buildResilienceBadgeViewModel` + `renderResilienceBadgeHtml`:
 * it only maps the (already desensitized) hub snapshot fields onto the badge
 * input, so the view-model/render logic stays in `resilienceBadge.ts`.
 */
function renderOverviewResilienceBadge(deps) {
    const snapshot = deps?.snapshot;
    const input = {
        circuitBreaker: snapshot?.circuitBreaker ?? null,
        promptCache: snapshot?.promptCache ?? null,
        alerts: snapshot?.readinessAlerts ?? snapshot?.alerts ?? null,
        providerStats: snapshot?.providerStats ?? null,
    };
    return (0, resilienceBadge_1.renderResilienceBadgeHtml)((0, resilienceBadge_1.buildResilienceBadgeViewModel)(input));
}
function renderOverviewAuthAlertBanner(deps) {
    const snapshot = deps?.snapshot;
    const allAlerts = snapshot?.resilience?.alerts ?? snapshot?.readinessAlerts ?? [];
    const authAlerts = allAlerts.filter((a) => a && a.category === 'auth');
    if (authAlerts.length === 0)
        return '';
    const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const providers = authAlerts
        .map((a) => esc(String(a.providerId || a.title || 'CLI')))
        .join(', ');
    return (`<div class="agy-hub-auth-alert-banner" data-agy-hub-card="auth-alert-banner" ` +
        `style="margin-bottom:8px;padding:8px 10px;border-radius:8px;border:1px solid rgba(239,68,68,0.55);background:rgba(239,68,68,0.12);color:#fecaca;font-size:12px;display:flex;align-items:center;justify-content:space-between;gap:8px;">` +
        `<span><strong>CLI 登录已失效 (${authAlerts.length}):</strong> ${providers} 需重新登录</span>` +
        `<button type="button" data-agy-hub-action="reverify-cli-auth" ` +
        `style="padding:3px 8px;border-radius:6px;border:1px solid rgba(248,113,113,0.6);background:rgba(239,68,68,0.22);color:#fff;cursor:pointer;font-size:11px;white-space:nowrap;">重新检测</button>` +
        `</div>`);
}
function renderOverviewPanel(deps) {
    const activities = deps.snapshot?.activeSubagents || [];
    const drawer = deps.taskDrawerHtml !== undefined
        ? deps.taskDrawerHtml
        : deps.snapshot && (deps.snapshot.state?.tasks?.length ?? 0) > 0
            ? (0, taskDrawer_1.renderTaskDrawer)(deps.snapshot, deps.now)
            : '';
    return (`<div class="agy-hub-overview" data-agy-hub-card="overview">` +
        renderOverviewAuthAlertBanner(deps) +
        renderAnomalies(activities) +
        renderOverviewResilienceBadge(deps) +
        renderArchitectureBar(deps) +
        renderBossManagerCard(deps) +
        renderOverviewMetricsCard(deps) +
        renderOrchestratorCard(deps) +
        renderCapsuleDisplayCard(deps) +
        renderProviderRows(deps) +
        renderLocalModelIdleCard(deps.snapshot, deps.now) +
        renderSwarmCard(deps) +
        drawer +
        (deps.swarmModalOpen === true ? renderSwarmModal(deps) : '') +
        (deps.priorityModalOpen === true ? renderPriorityModal(deps) : '') +
        renderFreeAuthModal(deps) +
        `</div>`);
}
const FREE_AUTH_PHASE_TEXT = {
    awaiting_user: 'Waiting for you in the browser',
    exchanging: 'Exchanging key...',
    verifying: 'Verifying key...',
    enrolled: 'Added to free-pool',
    failed: 'Sign-in/verification failed',
    cancelled: 'Cancelled',
    timed_out: 'Timed out',
};
const FREE_AUTH_COUNTDOWN_PHASES = new Set([
    'awaiting_user',
    'exchanging',
    'verifying',
    'failed',
]);
/** REQ-052 — pure renderer for the guided free-provider one-click auth modal. */
function renderFreeAuthModal(deps) {
    const session = deps.freeAuthSession !== undefined ? deps.freeAuthSession : deps.snapshot?.freeAuthSession;
    if (!session)
        return '';
    const phase = session.phase;
    const kind = session.kind;
    const isPkce = kind === 'oauth_pkce_loopback';
    const isGuided = kind === 'guided_console' || kind === 'guided_template_console';
    const isRetryPhase = phase === 'awaiting_user' || phase === 'failed';
    const statusText = FREE_AUTH_PHASE_TEXT[phase] ?? '';
    let countdownHtml = '';
    if (FREE_AUTH_COUNTDOWN_PHASES.has(phase)) {
        const now = deps.now ?? Date.now();
        const remainingSec = Math.max(0, Math.ceil((session.expiresAt - now) / 1000));
        countdownHtml = ` <span data-agy-free-auth-countdown="true">${remainingSec}s</span>`;
    }
    const steps = Array.isArray(session.steps) ? session.steps : [];
    const stepsHtml = `<ol data-agy-free-auth-steps="true">` +
        steps.map((step) => `<li>${(0, types_1.esc)(step)}</li>`).join('') +
        `</ol>`;
    const errorSource = session.errorMessage || session.errorCode;
    const errorHtml = errorSource
        ? `<div data-agy-free-auth-error="true">${(0, types_1.esc)(errorSource)}</div>`
        : '';
    const extraFieldsHtml = isGuided && isRetryPhase && Array.isArray(session.extraFields)
        ? session.extraFields
            .map((field) => `<label><span>${(0, types_1.esc)(field.label)}</span>` +
            `<input class="agy-hub-input" type="text" data-agy-hub-input="free-auth-extra-${(0, types_1.esc)(field.key)}" value="" autocomplete="off" placeholder="${(0, types_1.esc)(field.label)}"></label>`)
            .join('')
        : '';
    const keyInputHtml = isGuided && isRetryPhase
        ? `<label><span>API Key</span>` +
            `<input class="agy-hub-input" type="password" data-agy-hub-input="free-auth-key" value="" autocomplete="off" placeholder="Paste ${(0, types_1.esc)(session.label)} API key"></label>`
        : '';
    const pasteBtnHtml = isGuided && isRetryPhase
        ? `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="paste-free-auth-key">Read clipboard</button>`
        : '';
    const cancelBtnHtml = `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="cancel-free-auth">Cancel</button>`;
    const closeBtnHtml = `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="close-free-auth">Close</button>`;
    let noteHtml = '';
    let actionsHtml = '';
    let messageHtml = '';
    if (isRetryPhase) {
        if (isPkce) {
            noteHtml =
                `<div class="agy-hub-free-auth-note">Keep the authorization page open in your browser. The key will be exchanged and verified automatically after approval.</div>`;
            actionsHtml =
                `<button type="button" class="agy-hub-btn agy-hub-btn--sm agy-hub-btn--primary" data-agy-hub-control="reopen-free-auth">Reopen authorization page</button>` +
                    cancelBtnHtml;
        }
        else if (isGuided) {
            actionsHtml =
                `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="reopen-free-auth">Reopen console</button>` +
                    pasteBtnHtml +
                    `<button type="button" class="agy-hub-btn agy-hub-btn--sm agy-hub-btn--primary" data-agy-hub-control="submit-free-auth">Verify and add to free-pool</button>` +
                    cancelBtnHtml;
        }
        else {
            actionsHtml = cancelBtnHtml;
        }
    }
    else if (phase === 'exchanging' || phase === 'verifying') {
        actionsHtml = (isPkce
            ? `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="reopen-free-auth">Reopen authorization page</button>`
            : '') + cancelBtnHtml;
    }
    else if (phase === 'enrolled') {
        if (session.modelCount !== undefined && session.modelCount !== null) {
            messageHtml =
                `<div data-agy-free-auth-success="true">Discovered ${(0, types_1.esc)(session.modelCount)} models and added them to free-pool</div>`;
        }
        actionsHtml = closeBtnHtml;
    }
    else if (phase === 'cancelled') {
        messageHtml = `<div>Sign-in cancelled. You can start again from Free API Catalog.</div>`;
        actionsHtml = closeBtnHtml;
    }
    else if (phase === 'timed_out') {
        messageHtml = `<div>Sign-in timed out. You can start again from Free API Catalog.</div>`;
        actionsHtml = closeBtnHtml;
    }
    else {
        actionsHtml = closeBtnHtml;
    }
    return (`<div class="agy-hub-wb-modal-backdrop" role="dialog" aria-modal="true" aria-label="One-click sign-in" data-agy-free-auth-modal="open" data-agy-free-auth-phase="${(0, types_1.esc)(phase)}" data-agy-free-auth-provider="${(0, types_1.esc)(session.providerId)}">` +
        `<div class="agy-hub-wb-modal">` +
        `<div class="agy-hub-wb-modal-head">` +
        `<span class="agy-hub-wb-modal-title">One-click sign-in · ${(0, types_1.esc)(session.label)}</span>` +
        `<button type="button" class="agy-hub-icon-btn agy-hub-wb-modal-close" data-agy-hub-control="close-free-auth" aria-label="Close">&times;</button>` +
        `</div>` +
        `<div class="agy-hub-wb-modal-options">` +
        `<div data-agy-free-auth-status="true"><span>${(0, types_1.esc)(statusText)}</span>${countdownHtml}</div>` +
        stepsHtml +
        errorHtml +
        noteHtml +
        extraFieldsHtml +
        keyInputHtml +
        messageHtml +
        `</div>` +
        `<div class="agy-hub-wb-modal-foot">${actionsHtml}</div>` +
        `</div>` +
        `</div>`);
}
/** Right-click context menu for provider rows/headers (rendered outside the panel shell). */
function renderProviderContextMenu(deps) {
    const menu = deps.providerContextMenu;
    if (!menu)
        return '';
    const provider = (deps.snapshot?.providers || []).find((p) => p.id === menu.providerId || (0, types_1.hudProviderIdsMatch)(p.id, menu.providerId));
    const source = menu.source || provider?.source || ((0, types_1.isPresetDockProvider)(menu.providerId) || (0, types_1.isHudWorkbuddyAlias)(menu.providerId) ? 'builtin' : 'custom_config');
    const label = menu.label || provider?.label || menu.providerId;
    const isCli = menu.isCli ?? provider?.driver === 'cli_subagent';
    const tasks = deps.snapshot?.state?.tasks || [];
    const running = menu.runningTasks ?? tasks.filter((t) => (t.status === 'running' || t.status === 'queued') && typeof t.provider === 'string' && (t.provider === menu.providerId || t.provider.startsWith(menu.providerId + ':'))).length;
    const disabled = (deps.snapshot?.state?.disabledProviders || []).includes(menu.providerId);
    const item = (control, text, extraClass = '') => `<button type="button" class="agy-hub-context-item${extraClass ? ' ' + extraClass : ''}" data-agy-hub-control="${control}" data-agy-hub-value="${(0, types_1.esc)(menu.providerId)}">${(0, types_1.esc)(text)}</button>`;
    let items = '';
    if (source === 'custom_config') {
        items =
            item('provider-menu-fetch-models', 'Fetch Models') +
                item('provider-menu-refresh-pricing', 'Refresh Pricing') +
                `<div class="agy-hub-context-divider"></div>` +
                item('provider-menu-toggle-disabled', disabled ? 'Enable Provider' : 'Disable Provider') +
                `<div class="agy-hub-context-divider"></div>` +
                item('provider-menu-delete', 'Delete Provider...', 'agy-hub-context-item--danger');
    }
    else if (source === 'custom_models') {
        items =
            item('provider-menu-toggle-disabled', disabled ? 'Enable in Hub' : 'Disable in Hub') +
                item('provider-menu-promote', 'Promote to Hub Provider') +
                `<div class="agy-hub-context-note">Managed in Models &amp; Usage</div>`;
    }
    else {
        items =
            (isCli ? '' : item('provider-menu-fetch-models', 'Fetch Models') + item('provider-menu-refresh-pricing', 'Refresh Pricing')) +
                item('provider-menu-toggle-disabled', disabled ? 'Enable Provider' : 'Disable Provider') +
                (isCli ? '' : `<div class="agy-hub-context-divider"></div>` + item('provider-menu-reset', 'Reset to Default'));
    }
    const confirmHtml = `<div class="agy-hub-context-confirm">` +
        `<div class="agy-hub-context-confirm-title">Delete ${(0, types_1.esc)(label)} (${(0, types_1.esc)(menu.providerId)})?</div>` +
        `<div class="agy-hub-context-confirm-text">Saved config, models and pricing for this provider will be removed.</div>` +
        (running > 0 ? `<div class="agy-hub-context-confirm-warn">${running} running task(s) will be aborted.</div>` : '') +
        `<div class="agy-hub-context-confirm-actions">` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--sm agy-hub-btn--danger" data-agy-hub-control="provider-menu-confirm-delete" data-agy-hub-value="${(0, types_1.esc)(menu.providerId)}">Confirm Delete</button>` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="provider-menu-cancel-delete" data-agy-hub-value="${(0, types_1.esc)(menu.providerId)}">Cancel</button>` +
        `</div></div>`;
    const left = Math.max(8, Math.round(menu.x));
    const top = Math.max(8, Math.round(menu.y));
    return (`<div class="agy-hub-context-menu" role="menu" data-agy-hub-context-menu="true" style="left:${left}px;top:${top}px">` +
        `<div class="agy-hub-context-title">${(0, types_1.esc)(label)}</div>` +
        (menu.confirmDelete ? confirmHtml : items) +
        `</div>`);
}
//# sourceMappingURL=overviewPanel.js.map