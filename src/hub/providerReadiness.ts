/**
 * Single source of truth for provider readiness.
 *
 * Pure, dependency-free evaluator shared by Hub runtime, HUD, the PreInvocation
 * reminder hook and diagnostics so the "Free Workers Ready" count reflects what
 * can actually be dispatched right now.
 */

export type ProviderBlockReason =
  | 'disabled'
  | 'unavailable'
  | 'not_logged_in'
  | 'missing_api_key'
  | 'no_models'
  | 'all_models_unavailable'
  | 'provider_cooldown'
  | 'escalation_only';

export interface ProviderReadinessResult {
  providerId: string;
  ready: boolean;
  blockReason?: ProviderBlockReason;
  detail?: string;
}

export function evaluateProviderReadiness(input: {
  provider: {
    id: string;
    driver?: string;
    base_url?: string;
    api_key?: string;
    apiKey?: string;
    apiKeyEnc?: string;
    api_key_ref?: string;
    apiKeys?: Array<{
      api_key?: string;
      apiKey?: string;
      apiKeyEnc?: string;
      api_key_ref?: string;
      enabled?: boolean;
    }>;
    models?: Array<{ id: string; available?: boolean; is_free?: boolean }>;
  };
  disabledProviders?: readonly string[];
  availability?: Record<string, { status?: string; recoverAt?: string | null }>;
  workbuddySources?: Record<string, { loggedIn?: boolean; enabled?: boolean; auth?: { state?: string } }>;
  providerCheckins?: Record<string, { loggedIn?: boolean; loginStatus?: string }>;
  cooldowns?: Record<string, { until?: string | number; expiresAt?: string | number }>;
  modelWhitelist?: readonly string[];
  nowMs?: number;
}): ProviderReadinessResult {
  const provider = input?.provider;
  const providerId = String(provider?.id ?? '').trim();
  const normId = providerId.toLowerCase();
  const nowMs = typeof input?.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now();
  const block = (blockReason: ProviderBlockReason, detail: string): ProviderReadinessResult => ({
    providerId,
    ready: false,
    blockReason,
    detail,
  });

  if (!provider || !providerId) {
    return block('disabled', 'Provider is missing an id');
  }

  // 0. Agy Official is native-only (manual HUD toggle for low-end models; read-only escalation for high-end).
  if (normId === 'agy_official' || provider.driver === 'agy_official_native') {
    return block(
      'escalation_only',
      'Agy Official is native-only: low-end official models (flash_lite/flash) require manual HUD toggle ON; high-end read-only advisor unlocks on user verbal auth or loop deadlock via request_agy_official_advisory (runs read-only agy CLI --mode plan --no-server --model <resolvedModel> when agy CLI & account parity pass; native invoke_subagent fallback only if agy CLI is absent)',
    );
  }

  // 1. Manually disabled providers.
  const disabled = input.disabledProviders ?? [];
  if (
    disabled.some((entry) => {
      const key = normalizeId(entry);
      return key === normId;
    })
  ) {
    return block('disabled', `${providerId} is disabled`);
  }

  // 2. Temporarily unavailable ledger (expired recoverAt auto-recovers).
  const availability = input.availability ?? {};
  const availRec = availability[normId] ?? availability[providerId];
  if (availRec && availRec.status === 'unavailable') {
    const recoverMs = toTimestampMs(availRec.recoverAt);
    const expired = availRec.recoverAt
      ? Number.isFinite(recoverMs) && recoverMs <= nowMs
      : false;
    if (!expired) {
      return block(
        'unavailable',
        typeof (availRec as { detail?: unknown }).detail === 'string' && (availRec as { detail?: string }).detail
          ? String((availRec as { detail?: string }).detail)
          : `${providerId} is temporarily unavailable`,
      );
    }
  }

  // 3. WorkBuddy dual-source login gate.
  if (normId === 'workbuddy-cn' || normId === 'workbuddy-intl') {
    const source = input.workbuddySources?.[normId] ?? input.workbuddySources?.[providerId];
    if (
      !source ||
      source.enabled === false ||
      source.loggedIn !== true ||
      source.auth?.state === 'disconnected'
    ) {
      return block(
        'not_logged_in',
        `${providerId} is not logged in (${source?.auth?.state || (source?.enabled === false ? 'disabled' : 'logged_out')})`,
      );
    }
  }

  // 3b. Qoder / Trae CLI login gate (treat unauthenticated CLI providers as disconnected/disabled).
  if (
    normId === 'qoder-cn' ||
    normId === 'qoder-global' ||
    normId === 'trae-cn' ||
    normId === 'trae-global'
  ) {
    const checkin = input.providerCheckins?.[normId] ?? input.providerCheckins?.[providerId];
    if (checkin && checkin.loggedIn !== true) {
      return block(
        'not_logged_in',
        `${providerId} is not logged in (${checkin.loginStatus || 'missing'})`,
      );
    }
  }

  // 4. Model list checks (respecting explicit per-provider model whitelist).
  const allModels = Array.isArray(provider.models) ? provider.models.filter((model) => Boolean(model)) : [];
  if (allModels.length === 0) {
    return block('no_models', `${providerId} has no configured models`);
  }
  const whitelistSet = new Set(
    (Array.isArray(input.modelWhitelist) ? input.modelWhitelist : [])
      .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
      .map((entry) => entry.trim().toLowerCase()),
  );
  const models =
    whitelistSet.size > 0
      ? allModels.filter((model) => whitelistSet.has(String(model.id ?? '').trim().toLowerCase()))
      : allModels;
  if (models.length === 0) {
    return block('all_models_unavailable', `${providerId} has no models matching its model whitelist`);
  }
  if (models.every((model) => model.available === false)) {
    return block('all_models_unavailable', `${providerId} has no available models (all models are marked unavailable)`);
  }

  // 5. Active provider-level cooldown (wildcard or every model cooled down).
  const cooldowns = input.cooldowns ?? {};
  const wildcardCooldown = cooldowns[`${providerId}:*`] ?? cooldowns[`${normId}:*`];
  if (isCooldownActive(wildcardCooldown, nowMs)) {
    return block(
      'provider_cooldown',
      `${providerId} is in cooldown until ${formatCooldownUntil(wildcardCooldown)}`,
    );
  }
  const everyModelCoolingDown =
    models.length > 0 &&
    models.every((model) => {
      const key = `${providerId}:${model.id}`;
      const altKey = `${normId}:${model.id}`;
      return isCooldownActive(cooldowns[key] ?? cooldowns[altKey], nowMs);
    });
  if (everyModelCoolingDown) {
    return block('provider_cooldown', `${providerId} models are all in cooldown`);
  }

  // 6. Remote API providers require a key unless keyless/local.
  const driver = String(provider.driver || '').trim().toLowerCase();
  if (driver === 'api_agent') {
    const rawApiKey =
      typeof provider.api_key === 'string'
        ? provider.api_key.trim()
        : typeof provider.apiKey === 'string'
          ? provider.apiKey.trim()
          : '';
    const explicitKeyless = rawApiKey === 'none' || rawApiKey === 'keyless';
    const encryptedKey =
      typeof provider.apiKeyEnc === 'string' &&
      provider.apiKeyEnc.trim() &&
      !provider.apiKeyEnc.trim().startsWith('DECRYPTION_FAILED')
        ? provider.apiKeyEnc.trim()
        : '';
    const keyRef = typeof provider.api_key_ref === 'string' ? provider.api_key_ref.trim() : '';
    const hasPoolApiKey = Array.isArray(provider.apiKeys)
      ? provider.apiKeys.some((slot) => {
          if (!slot || slot.enabled === false) return false;
          const sRaw =
            typeof slot.api_key === 'string'
              ? slot.api_key.trim()
              : typeof slot.apiKey === 'string'
                ? slot.apiKey.trim()
                : '';
          const sEnc =
            typeof slot.apiKeyEnc === 'string' &&
            slot.apiKeyEnc.trim() &&
            !slot.apiKeyEnc.trim().startsWith('DECRYPTION_FAILED')
              ? slot.apiKeyEnc.trim()
              : '';
          const sRef = typeof slot.api_key_ref === 'string' ? slot.api_key_ref.trim() : '';
          return Boolean((sRaw && sRaw !== 'none' && sRaw !== 'keyless') || sEnc || sRef);
        })
      : false;
    const hasApiKey = Boolean((rawApiKey && !explicitKeyless) || encryptedKey || keyRef || hasPoolApiKey);
    const localOrKeyless =
      explicitKeyless ||
      isLocalEndpoint(provider.base_url ?? (provider as { baseUrl?: string }).baseUrl) ||
      isKeylessProviderId(normId);
    if (!hasApiKey && !localOrKeyless) {
      return block('missing_api_key', `${providerId} is a remote API provider without an API key`);
    }
  }

  return { providerId, ready: true };
}

function normalizeId(value: unknown): string {
  return String(value ?? '').trim().toLowerCase();
}

function toTimestampMs(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  return NaN;
}

function isCooldownActive(
  entry: { until?: string | number; expiresAt?: string | number } | undefined,
  nowMs: number,
): boolean {
  if (!entry || typeof entry !== 'object') return false;
  const raw = entry.until !== undefined ? entry.until : entry.expiresAt;
  const untilMs = toTimestampMs(raw);
  return Number.isFinite(untilMs) && untilMs > nowMs;
}

function formatCooldownUntil(entry: { until?: string | number; expiresAt?: string | number } | undefined): string {
  if (!entry) return 'unknown';
  const raw = entry.until !== undefined ? entry.until : entry.expiresAt;
  if (typeof raw === 'string') return raw;
  const ms = toTimestampMs(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : String(raw ?? 'unknown');
}

function isLocalEndpoint(baseUrl: string | undefined): boolean {
  const raw = String(baseUrl || '').trim();
  if (!raw) return false;
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
  try {
    const host = new URL(candidate).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host === 'host.docker.internal' ||
      /^127(?:\.\d{1,3}){3}$/.test(host)
    );
  } catch {
    return /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[?::1\]?)(?::|\/|$)/i.test(raw);
  }
}

const KEYLESS_PROVIDER_IDS = new Set([
  'opencode',
  'opencode_free',
  'zen',
  'google-cloudcode',
  'ollama',
  'lmstudio',
  'llamacpp',
  'vllm',
  'localai',
  'tabby',
  'textgen',
  'litellm',
  'aphrodite',
  'custom',
]);

function isKeylessProviderId(id: string): boolean {
  if (KEYLESS_PROVIDER_IDS.has(id)) return true;
  return id === 'zen' || /^opencode(?:[-_]free)?$/.test(id);
}
