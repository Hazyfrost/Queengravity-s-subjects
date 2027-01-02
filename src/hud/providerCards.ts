/**
 * Contract UI v1 §1.1–1.3 / §2 — single-provider cards + panel composition.
 *
 * This module is deliberately lean: the Overview panel lives in
 * `./overviewPanel`, the floating dock lives in `./sourceDock`, and this file
 * only renders single-provider cards plus the `renderHubPanel` shell.
 *
 * Only relative imports are allowed (HUD bundler constraint).
 */

import {
  collapseHudWorkbuddyOverviewProviders,
  esc,
  balanceText,
  cacheRate,
  currencySymbol,
  formatCountdown,
  formatHudWorkbuddyResetTime,
  formatTokens,
  hudLookupProviderEntry,
  hudProviderIdsMatch,
  hudWorkbuddyGroupMatch,
  isCoolingDown,
  isHudWorkbuddyAlias,
  isPresetDockProvider,
  isProviderCheckinId,
  isWorkbuddyProviderId,
  labelForHudWorkbuddySource,
  normalizeHudResetTimezone,
  normalizeHudWorkbuddySourceId,
  normalizeWorkbuddyEdition,
  resolveHudActiveWorkbuddySource,
  editionForHudWorkbuddySource,
  sourceIdForHudWorkbuddy,
  WORKBUDDY_SOURCE_CN,
  WORKBUDDY_SOURCE_INTL,
  WORKBUDDY_SOURCE_IDS,
  type FreeModelDailyQuota,
  type FreeQuotaUnit,
  type HubPublicSnapshot,
  type MergedWorkbuddyModel,
  type ProviderAccountPublic,
  type ProviderModelSpec,
  type ProviderQuotaSnapshot,
  type SubagentConfig,
  type VisibleProviderSummary,
  type WorkbuddyAuthInfo,
  type WorkbuddyAuthState,
  type WorkbuddyCredentialHealth,
  type WorkbuddyCredentialManagerConflict,
  type WorkbuddyCheckinStatePublic,
  type WorkbuddyEdition,
  type WorkbuddyFreeQuota,
  type WorkbuddyModelsSnapshot,
  type WorkbuddyQuadState,
  type WorkbuddySourceId,
  type WorkbuddySourcePublicSnapshot,
  type WorkbuddySourceState,
  type WorkbuddyV2Snapshot,
} from './types';
import { renderIconSlot, renderSourceDock, type SourceDockDeps, type DockStatus } from './sourceDock';
import {
  formatTokenSpeed,
  normalizeMetricRange,
  renderArchitectureBar,
  renderMetricsCard,
  renderOverviewHeader,
  renderOverviewPanel,
  renderTraeWorkerPanel,
  renderFreeAuthModal,
  renderRoutingStrip,
  type ProviderCardDeps,
} from './overviewPanel';
import {
  providerCompactionSummary,
  renderCompactionBadge,
  renderTaskDrawer,
} from './taskDrawer';
import { formatModelPriceShort, formatPriceNumber, priceSourceLabel } from './pricingFormat';
import { renderProviderCheckinCard } from './providerCheckinCards';

export type { ProviderCardDeps } from './overviewPanel';
export { renderOverviewPanel, renderOverviewHeader, renderRoutingStrip, renderArchitectureBar } from './overviewPanel';
export { renderSourceDock } from './sourceDock';

function dockStatusFor(
  provider: VisibleProviderSummary,
  snapshot: HubPublicSnapshot | null,
): DockStatus | undefined {
  if (!provider.configured) return undefined;
  const activities = snapshot?.activeSubagents || [];
  if (
    activities.some(
      (a) =>
        hudProviderIdsMatch(a.providerId, provider.id) &&
        (a.status === 'running' || a.status === 'waiting'),
    )
  ) {
    return 'running';
  }
  const quota = hudLookupProviderEntry(snapshot?.state?.quotas, provider.id);
  if (quota) {
    if (quota.status === 'cooldown') return 'cooldown';
    if (quota.status === 'warn') return 'warn';
  }
  return 'ok';
}

export type WorkbuddyCardDeps = ProviderCardDeps & {
  workbuddySnapshot?: WorkbuddyV2Snapshot | null;
  /** Contract v1 §F — per-source WorkBuddy v2 snapshots (CN/INTL). */
  workbuddySnapshots?: Partial<Record<WorkbuddySourceId, WorkbuddyV2Snapshot | null>>;
  /** Contract v1 §F — active WorkBuddy source page when a legacy `workbuddy` provider is selected. */
  activeWorkbuddySourceId?: WorkbuddySourceId;
  /** Contract v1 §F — independent login banners per WorkBuddy source. */
  wbLoginStatusBySource?: Partial<
    Record<WorkbuddySourceId, { text: string | null; kind: 'pending' | 'success' | 'error' | null }>
  >;
  wbModelDropdownOpen?: boolean;
  wbEditingModelId?: string | null;
  wbLoginModalOpen?: boolean;
  /** Unified per-provider live connection test status for HUD feedback. */
  providerConnectionTests?: Record<
    string,
    { status: 'pending' | 'ok' | 'error'; summary: string; detail?: string }
  >;
  wbLoginStatus?: string | null;
  wbLoginStatusKind?: 'pending' | 'success' | 'error' | null;
};

/** Left rail (dock) — adapts `ProviderCardDeps` to `SourceDockDeps`. */
export function renderSourceRail(deps: WorkbuddyCardDeps): string {
  const rawProviders = deps.snapshot?.providers ?? [];
  // Priority sort only kicks in when the routing engine actually emits
  // `computedPriority`; otherwise the original order is preserved verbatim.
  const hasComputedPriority = rawProviders.some(
    (p) => readComputedPriority(p) !== undefined,
  );
  const providers = hasComputedPriority
    ? rawProviders
        .map((provider, index) => ({
          provider,
          index,
          cp: readComputedPriority(provider),
        }))
        .sort((a, b) => compareComputedPriority(a.cp, b.cp) || a.index - b.index)
        .map((entry) => entry.provider)
    : rawProviders;
  let iconUrls: Map<string, string> | undefined;
  if (deps.iconUrls instanceof Map) {
    iconUrls = deps.iconUrls;
  } else if (deps.iconUrls) {
    iconUrls = new Map(
      Object.entries(deps.iconUrls).filter((e): e is [string, string] => typeof e[1] === 'string'),
    );
  }
  const providerStatus: Record<string, DockStatus> = {};
  for (const provider of providers) {
    const status = dockStatusFor(provider, deps.snapshot);
    if (status) providerStatus[provider.id] = status;
  }
  const dockDeps: SourceDockDeps = {
    providers,
    pinnedSlots: deps.snapshot?.state?.ui?.pinnedSlots,
    activeProviderId: deps.selectedProviderId,
    errorAgentCount: deps.snapshot?.errorAgentCount,
    iconUrls,
    providerStatus,
    disabledProviders: deps.snapshot?.state?.disabledProviders,
    activeWorkbuddySourceId: resolveHudActiveWorkbuddySource(
      deps.snapshot,
      deps.selectedProviderId,
      deps.activeWorkbuddySourceId,
    ),
    workbuddyAlertCount: deps.workbuddySnapshot?.quad?.actionAlerts?.length ?? 0,
    workbuddyAlertCounts: (() => {
      const counts: Partial<Record<string, number>> = {};
      for (const sourceId of WORKBUDDY_SOURCE_IDS) {
        const v2 = deps.workbuddySnapshots?.[sourceId];
        const pub = deps.snapshot?.workbuddySources?.[sourceId];
        const pubQuad =
          pub?.quad && typeof pub.quad === 'object'
            ? (pub.quad as { actionAlerts?: unknown[] })
            : undefined;
        const legacy =
          sourceId === WORKBUDDY_SOURCE_CN ? deps.workbuddySnapshot : undefined;
        const count = Array.isArray(v2?.quad?.actionAlerts)
          ? v2!.quad.actionAlerts.length
          : Array.isArray(pubQuad?.actionAlerts)
            ? pubQuad!.actionAlerts!.length
            : Array.isArray(legacy?.quad?.actionAlerts)
              ? legacy!.quad.actionAlerts.length
              : 0;
        counts[sourceId] = count;
      }
      return counts;
    })(),
    now: deps.now,
    visualState: deps.visualState,
  };
  return renderSourceDock(dockDeps);
}

/** Compact routing strip — delegates to `renderRoutingStrip`. */
export function renderRouting(snapshot: HubPublicSnapshot | null): string {
  return renderRoutingStrip(snapshot);
}

const CATEGORY_LABELS: Record<string, string> = {
  native: 'Native',
  official: 'Official API',
  cli: 'Agent CLI',
  relay: 'Relays',
  local: 'Local Models',
  ide: 'IDE Worker',
};

function categoryOf(provider: VisibleProviderSummary): string {
  if (provider.id === 'agy_official' || provider.category === 'native') return 'native';
  if (provider.driver === 'ide' || provider.category === 'ide') return 'ide';
  if (provider.category) return provider.category;
  if (provider.driver === 'cli_subagent') return 'cli';
  if (provider.endpoint) return 'relay';
  return 'official';
}

function providerKind(provider: VisibleProviderSummary): 'cli' | 'local' | 'api' | 'ide' {
  if (provider.driver === 'ide' || categoryOf(provider) === 'ide') return 'ide';
  const rawType = (provider as VisibleProviderSummary & { type?: string }).type;
  if (
    isWorkbuddyProviderId(provider.id) ||
    categoryOf(provider) === 'cli' ||
    provider.driver === 'cli_subagent' ||
    rawType === 'cli'
  ) {
    return 'cli';
  }
  if (
    provider.id === 'ollama' ||
    categoryOf(provider) === 'local' ||
    provider.quota_driver === 'local_ledger' ||
    rawType === 'local'
  ) {
    return 'local';
  }
  return 'api';
}

function iconMap(deps: ProviderCardDeps): Map<string, string> | undefined {
  if (!deps.iconUrls) return undefined;
  const map = new Map<string, string>();
  for (const [k, v] of Object.entries(deps.iconUrls)) {
    if (typeof v === 'string' && v) map.set(k, v);
  }
  return map;
}

function findProvider(deps: ProviderCardDeps, id: string): VisibleProviderSummary | null {
  const providers = deps.snapshot?.providers || [];
  return providers.find((p) => p.id === id) || providers.find((p) => hudProviderIdsMatch(p.id, id)) || null;
}

function statusDotClass(provider: VisibleProviderSummary, snapshot: HubPublicSnapshot | null): string {
  if (!provider.configured) return 'agy-hub-dot--idle';
  const quota = hudLookupProviderEntry(snapshot?.state?.quotas, provider.id);
  if (quota && quota.status === 'cooldown') return 'agy-hub-dot--cooldown';
  if (quota && quota.status === 'warn') return 'agy-hub-dot--warn';
  return 'agy-hub-dot--ok';
}

function isActiveSubagent(deps: ProviderCardDeps, providerId: string): boolean {
  const activities = deps.snapshot?.activeSubagents || [];
  return activities.some(
    (a) =>
      hudProviderIdsMatch(a.providerId, providerId) && (a.status === 'running' || a.status === 'waiting'),
  );
}

function isProviderDisabled(deps: ProviderCardDeps, providerId: string): boolean {
  const disabled = deps.snapshot?.state?.disabledProviders || [];
  return disabled.includes(providerId) || disabled.some((id) => hudProviderIdsMatch(id, providerId));
}

/** Contract UI v3.10 §1 & §3 — All 5 real CodeBuddy CLI login options. */
export const WORKBUDDY_LOGIN_OPTIONS: ReadonlyArray<{
  edition: WorkbuddyEdition;
  title: string;
  subtitle: string;
}> = [
  { edition: 'cn', title: 'China (CN)', subtitle: 'copilot.tencent.com · China region' },
  { edition: 'intl', title: 'International', subtitle: 'codebuddy.ai · International region' },
  { edition: 'cloudhosted', title: 'Cloud-Hosted', subtitle: 'Tencent Cloud enterprise hosted' },
  { edition: 'selfhosted', title: 'Self-Hosted', subtitle: 'Enterprise on-premise deployment' },
  { edition: 'iOA', title: 'Tencent iOA (iOA)', subtitle: 'Internal office network login' },
];

export function getWorkbuddyEditionLabel(edition: WorkbuddyEdition): string {
  return WORKBUDDY_LOGIN_OPTIONS.find((opt) => opt.edition === edition)?.title ?? 'China (CN)';
}

function resolveWorkbuddyEdition(deps: ProviderCardDeps): WorkbuddyEdition {
  return normalizeWorkbuddyEdition(deps.snapshot?.state?.workbuddy?.edition);
}

function computeWorkbuddyCliMissing(
  deps: ProviderCardDeps,
  health: WorkbuddyCredentialHealth | undefined,
  quotaStatus: string | undefined,
  v2CliReady: boolean | undefined,
): boolean {
  if (health?.cliInstalled === false) return true;
  if (health?.status === 'cli_missing') return true;
  if (quotaStatus === 'cli_missing') return true;
  if (v2CliReady === false && health?.cliInstalled !== true) return true;
  if (deps.snapshot?.cliReady === false && health?.cliInstalled !== true) return true;
  return false;
}

function isWorkbuddyCliMissing(deps: WorkbuddyCardDeps): boolean {
  return resolveWorkbuddySourceView(deps).cliMissing;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asQuadState(value: unknown): WorkbuddyQuadState | null {
  const obj = asRecord(value);
  if (!obj) return null;
  if (
    obj.version === 2 ||
    typeof obj.totalRemaining === 'number' ||
    // Contract P0 v1 §R5.1 — an explicit null (uncalibrated) is still a quad;
    // never treat it as absent and fall back to a coerced 0 elsewhere.
    obj.totalRemaining === null ||
    typeof obj.billableTokens === 'number' ||
    obj.todayUsage ||
    obj.checkin ||
    obj.credentialHealth ||
    obj.actionAlerts
  ) {
    return value as WorkbuddyQuadState;
  }
  return null;
}

function asModelsSnapshot(value: unknown, selectedModel?: string): WorkbuddyModelsSnapshot | null {
  if (Array.isArray(value)) {
    return {
      selectedModelId: selectedModel || '',
      syncSource: 'preset',
      models: value as MergedWorkbuddyModel[],
    };
  }
  const obj = asRecord(value);
  if (!obj || !Array.isArray(obj.models)) return null;
  return value as WorkbuddyModelsSnapshot;
}

/** Contract P0 v1 §R5.2 — exact five-state auth labels. */
const WORKBUDDY_AUTH_LABELS: Record<WorkbuddyAuthState, string> = {
  connected_verified: 'Verified',
  unverified_local: 'Unverified locally',
  auth_expired: 'Expired',
  account_restricted: 'Account restricted',
  disconnected: 'Signed out',
};

function isWorkbuddyAuthState(value: unknown): value is WorkbuddyAuthState {
  return (
    value === 'connected_verified' ||
    value === 'unverified_local' ||
    value === 'auth_expired' ||
    value === 'account_restricted' ||
    value === 'disconnected'
  );
}

/**
 * Contract P0 v1 §R5.2 — resolve the display auth state. A missing/invalid
 * `auth` falls back to the legacy boolean: `loggedIn === true` maps to
 * `unverified_local`, never to a verified/green state.
 */
function resolveWorkbuddyAuthState(
  auth: WorkbuddyAuthInfo | undefined,
  loggedIn: boolean,
): WorkbuddyAuthState {
  if (auth && isWorkbuddyAuthState(auth.state)) return auth.state;
  return loggedIn ? 'unverified_local' : 'disconnected';
}

function workbuddyAuthLabel(state: WorkbuddyAuthState): string {
  return WORKBUDDY_AUTH_LABELS[state] ?? WORKBUDDY_AUTH_LABELS.disconnected;
}

/** Contract v1 §F — resolved per-source WorkBuddy view for a provider id. */
export interface WorkbuddySourceView {
  providerId: string;
  sourceId: WorkbuddySourceId;
  edition: 'cn' | 'intl';
  label: string;
  sourcePublic: WorkbuddySourcePublicSnapshot | null;
  sourceState: WorkbuddySourceState;
  v2: WorkbuddyV2Snapshot | null;
  quad: WorkbuddyQuadState | null;
  modelsSnap: WorkbuddyModelsSnapshot | null;
  quota: ProviderQuotaSnapshot | undefined;
  freeQuota: WorkbuddyFreeQuota | undefined;
  credentialHealth: WorkbuddyCredentialHealth | undefined;
  loggedIn: boolean;
  /** Contract P0 v1 §R5.2 — five-state auth info exposed from source/public state. */
  auth: WorkbuddyAuthInfo | undefined;
  resetTimezone: string;
  selectedModel: string;
  isCanonicalProvider: boolean;
  hasPerSourceData: boolean;
  includeSourceInPayload: boolean;
  cliMissing: boolean;
  cliReady: boolean;
  quotaSource: string;
  checkinState?: WorkbuddyCheckinStatePublic;
}

export function resolveWorkbuddySourceView(
  deps: WorkbuddyCardDeps,
  providerIdOverride?: string,
): WorkbuddySourceView {
  const rawId = providerIdOverride || deps.selectedProviderId || 'workbuddy';
  const snapshot = deps.snapshot;
  const state = snapshot?.state;
  const isCanonicalProvider =
    rawId === WORKBUDDY_SOURCE_CN || rawId === WORKBUDDY_SOURCE_INTL;
  const isLegacyRaw = !isCanonicalProvider && isWorkbuddyProviderId(rawId);
  const activeLegacySource = isLegacyRaw
    ? (deps.activeWorkbuddySourceId ??
      normalizeHudWorkbuddySourceId(snapshot?.workbuddyActiveSource ?? state?.workbuddyActiveSource))
    : null;
  const sourceId = activeLegacySource ?? sourceIdForHudWorkbuddy(rawId);
  const provider =
    findProvider(deps, rawId) ??
    (snapshot?.providers || []).find((p) => hudProviderIdsMatch(p.id, rawId)) ??
    null;

  const hasStateSources = Boolean(
    state?.workbuddySources &&
      (state.workbuddySources[WORKBUDDY_SOURCE_CN] || state.workbuddySources[WORKBUDDY_SOURCE_INTL]),
  );
  const hasPublicSources = Boolean(
    snapshot?.workbuddySources &&
      (snapshot.workbuddySources[WORKBUDDY_SOURCE_CN] ||
        snapshot.workbuddySources[WORKBUDDY_SOURCE_INTL]),
  );
  const hasPerSourceData = hasStateSources || hasPublicSources;
  const includeSourceInPayload =
    isCanonicalProvider ||
    hasPerSourceData ||
    (isLegacyRaw && sourceId === WORKBUDDY_SOURCE_INTL);

  const sourcePublic = snapshot?.workbuddySources?.[sourceId] ?? null;
  const sourceStateRaw = state?.workbuddySources?.[sourceId];
  const legacySourceState =
    sourceId === WORKBUDDY_SOURCE_CN ? state?.workbuddy : undefined;
  const sourceStateBase: WorkbuddySourceState | undefined = sourceStateRaw ?? legacySourceState;

  let v2: WorkbuddyV2Snapshot | null = deps.workbuddySnapshots?.[sourceId] ?? null;
  if (!v2 && deps.workbuddySnapshot && sourceId === WORKBUDDY_SOURCE_CN) {
    // Legacy single-source snapshot always belongs to CN/legacy.
    v2 = deps.workbuddySnapshot;
  }

  const publicQuad = asQuadState(sourcePublic?.quad);
  const v2Quad = asQuadState(v2?.quad);
  const legacyPublicQuad =
    sourceId === WORKBUDDY_SOURCE_CN ? asQuadState(snapshot?.workbuddyQuad) : null;
  const quad = publicQuad ?? v2Quad ?? legacyPublicQuad;

  const publicModels = asModelsSnapshot(sourcePublic?.models, sourcePublic?.selectedModel);
  const v2Models =
    v2?.models && Array.isArray(v2.models.models) ? v2.models : null;
  const legacyPublicModels =
    sourceId === WORKBUDDY_SOURCE_CN
      ? asModelsSnapshot(snapshot?.workbuddyModels, sourceStateBase?.selectedModel)
      : null;
  const modelsSnap = publicModels ?? v2Models ?? legacyPublicModels;

  const quota = hudLookupProviderEntry(
    snapshot?.state?.quotas,
    isCanonicalProvider || hasPerSourceData ? sourceId : rawId,
  );

  const freeQuota: WorkbuddyFreeQuota | undefined =
    sourcePublic?.freeQuota ??
    sourceStateRaw?.freeQuota ??
    v2?.freeQuota ??
    v2?.quad?.freeQuota ??
    v2?.models?.freeQuota ??
    quota?.freeQuota ??
    (sourceId === WORKBUDDY_SOURCE_CN ? legacySourceState?.freeQuota : undefined);

  const sourceStateCredential =
    sourceStateRaw?.credentialHealth ??
    (sourceId === WORKBUDDY_SOURCE_CN ? legacySourceState?.credentialHealth : undefined);
  const credentialHealth: WorkbuddyCredentialHealth | undefined =
    (sourcePublic?.credentialHealth && typeof sourcePublic.credentialHealth === 'object'
      ? sourcePublic.credentialHealth
      : undefined) ??
    sourceStateCredential ??
    quad?.credentialHealth;

  const rawLoggedIn = Boolean(sourcePublic ? sourcePublic.loggedIn : sourceStateBase?.loggedIn);
  // Contract P0 v1 §R5.2 — expose auth from the public snapshot or the source
  // state; legacy snapshots omit it and fall back to the legacy boolean
  // (`loggedIn === true` -> `unverified_local`, never a verified/green state).
  const rawAuth: WorkbuddyAuthInfo | undefined =
    sourcePublic?.auth ?? sourceStateBase?.auth ?? undefined;
  const resolvedAuthState = resolveWorkbuddyAuthState(rawAuth, rawLoggedIn);
  const auth: WorkbuddyAuthInfo =
    rawAuth && isWorkbuddyAuthState(rawAuth.state)
      ? rawAuth
      : { state: resolvedAuthState, verifiedAt: rawAuth?.verifiedAt ?? null };
  // Compatibility invariant (§R3.2): only connected_verified / unverified_local
  // count as signed in.
  const loggedIn =
    resolvedAuthState === 'connected_verified' || resolvedAuthState === 'unverified_local';

  const providerResetTimezone =
    typeof provider?.resetTimezone === 'string' ? provider.resetTimezone : undefined;
  const explicitTimezone =
    sourcePublic?.resetTimezone ?? sourceStateBase?.resetTimezone ?? providerResetTimezone;
  const defaultTimezone =
    editionForHudWorkbuddySource(sourceId) === 'intl' &&
    (isCanonicalProvider || hasPerSourceData || sourceId === WORKBUDDY_SOURCE_INTL)
      ? 'UTC'
      : 'Asia/Shanghai';
  const resetTimezone = normalizeHudResetTimezone(explicitTimezone, defaultTimezone);

  let edition: 'cn' | 'intl';
  if (sourcePublic?.edition === 'cn' || sourcePublic?.edition === 'intl') {
    edition = sourcePublic.edition;
  } else if (isCanonicalProvider || hasPerSourceData) {
    edition = editionForHudWorkbuddySource(sourceId);
  } else {
    edition =
      normalizeWorkbuddyEdition(sourceStateBase?.edition ?? provider?.workbuddySource) === 'intl'
        ? 'intl'
        : 'cn';
  }

  const providerSettings = hudLookupProviderEntry(state?.providerSettings, rawId);
  const selectedModel =
    sourcePublic?.selectedModel ||
    sourceStateBase?.selectedModel ||
    modelsSnap?.selectedModelId ||
    providerSettings?.selectedModel ||
    '';
  const quotaSource = quota?.source || sourceStateBase?.quotaSource || 'unconfigured';
  const cliMissing = computeWorkbuddyCliMissing(
    deps,
    credentialHealth,
    quota?.status,
    v2?.cliReady,
  );

  const sourceState: WorkbuddySourceState = sourceStateBase
    ? { ...sourceStateBase, loggedIn, auth }
    : ({
        enabled: loggedIn,
        edition,
        loggedIn,
        auth,
      selectedModel: selectedModel || 'workbuddy-default',
      allowAutoModelSwitch: false,
      autoSwitchScope: 'per_task',
      allowedAutoModels: [],
      maxTurns: 15,
      creditFuseLimit: 0,
      officialCredits: null,
      activeTaskSpentCredits: 0,
      expiringSoon: [],
      quotaSource: quota && quota.status !== 'unconfigured' ? 'oauth' : 'unconfigured',
      lastSyncAt: null,
      ...(freeQuota ? { freeQuota } : {}),
      ...(credentialHealth ? { credentialHealth } : {}),
      resetTimezone,
    } as WorkbuddySourceState);

  const label =
    sourcePublic?.label ||
    (provider && provider.id === rawId ? provider.label : undefined) ||
    (rawId === 'workbuddy' && !hasPerSourceData ? 'WorkBuddy' : labelForHudWorkbuddySource(sourceId));

  return {
    providerId: rawId,
    sourceId,
    edition,
    label,
    sourcePublic,
    sourceState,
    v2,
    quad,
    modelsSnap,
    quota,
    freeQuota,
    credentialHealth,
    loggedIn,
    auth,
    resetTimezone,
    selectedModel,
    isCanonicalProvider,
    hasPerSourceData,
    includeSourceInPayload,
    cliMissing,
    cliReady: !cliMissing,
    quotaSource,
    checkinState: snapshot?.workbuddyCheckinStates?.[sourceId],
  };
}

/** Contract v1 §F — top-level CN/INTL switch rendered above WorkBuddy panel header. */
export function renderWorkbuddySourceSwitch(activeSourceId: WorkbuddySourceId): string {
  const activeEdition: 'cn' | 'intl' =
    activeSourceId === WORKBUDDY_SOURCE_INTL ? 'intl' : 'cn';
  const options: ReadonlyArray<{
    edition: 'cn' | 'intl';
    sourceId: WorkbuddySourceId;
    label: string;
    title: string;
  }> = [
    {
      edition: 'cn',
      sourceId: WORKBUDDY_SOURCE_CN,
      label: 'CN',
      title: 'WorkBuddy CN',
    },
    {
      edition: 'intl',
      sourceId: WORKBUDDY_SOURCE_INTL,
      label: 'International',
      title: 'WorkBuddy INTL',
    },
  ];
  const buttons = options
    .map((opt) => {
      const isActive = opt.edition === activeEdition;
      return (
        `<button type="button" class="agy-hub-wb-switch-btn${isActive ? ' agy-hub-active' : ''}" ` +
        `data-agy-hub-control="wb-source-switch" data-agy-hub-value="${opt.edition}" ` +
        `data-agy-hub-wb-switch="${opt.edition}" data-agy-hub-source-id="${opt.sourceId}" ` +
        `data-agy-hub-provider-id="${opt.sourceId}" data-agy-hub-edition="${opt.edition}" ` +
        `aria-pressed="${isActive ? 'true' : 'false'}" title="${esc(opt.title)}">${opt.label}</button>`
      );
    })
    .join('');
  return (
    `<div class="agy-hub-wb-switch" role="group" aria-label="WorkBuddy Version" ` +
    `data-agy-hub-wb-switch-active="${activeEdition}" data-agy-hub-source-id="${activeSourceId}">` +
    `<span class="agy-hub-wb-switch-thumb" aria-hidden="true"></span>` +
    buttons +
    `</div>`
  );
}

/** Contract UI v3.10 §3 — In-HUD 5-Option WorkBuddy CLI Login Modal (isolated source modal for dual sources). */
export function renderWorkbuddyLoginModal(deps: WorkbuddyCardDeps, view?: WorkbuddySourceView): string {
  if (!deps.wbLoginModalOpen) return '';
  const wbView = view ?? resolveWorkbuddySourceView(deps);
  const isIsolatedSourceModal = wbView.isCanonicalProvider || wbView.hasPerSourceData;
  const currentEdition = isIsolatedSourceModal ? wbView.edition : resolveWorkbuddyEdition(deps);
  const optionsHtml = isIsolatedSourceModal
    ? `<button type="button" class="agy-hub-wb-region-btn agy-hub-active" data-agy-hub-control="wb-login-region" ` +
      `data-agy-hub-value="${wbView.sourceId}" data-agy-hub-source-id="${wbView.sourceId}" ` +
      `data-agy-hub-edition="${wbView.edition}" data-agy-hub-provider-id="${wbView.providerId}">` +
      `<span class="agy-hub-wb-region-title">${esc(`WorkBuddy ${wbView.edition === 'intl' ? 'INTL' : 'CN'}`)}</span>` +
      `<span class="agy-hub-wb-region-sub">${esc(wbView.edition === 'intl' ? 'codebuddy.ai · International region' : 'copilot.tencent.com · China region')}</span>` +
      `</button>`
    : WORKBUDDY_LOGIN_OPTIONS.map(
        (opt) =>
          `<button type="button" class="agy-hub-wb-region-btn${currentEdition === opt.edition ? ' agy-hub-active' : ''}" data-agy-hub-control="wb-login-region" data-agy-hub-value="${opt.edition}">` +
          `<span class="agy-hub-wb-region-title">${esc(opt.title)}</span>` +
          `<span class="agy-hub-wb-region-sub">${esc(opt.subtitle)}</span>` +
          `</button>`,
      ).join('');
  return (
    `<div class="agy-hub-wb-modal-backdrop" data-agy-hub-control="wb-login-cancel" data-agy-wb-login-modal="open">` +
    `<div class="agy-hub-wb-modal" role="dialog" aria-modal="true" aria-label="Choose WorkBuddy sign-in method">` +
    `<div class="agy-hub-wb-modal-head">` +
    `<div class="agy-hub-wb-modal-title">Choose WorkBuddy sign-in method</div>` +
    `<button type="button" class="agy-hub-icon-btn agy-hub-wb-modal-close" data-agy-hub-control="wb-login-cancel" title="Cancel" aria-label="Cancel">\u00d7</button>` +
    `</div>` +
    `<div class="agy-hub-wb-modal-options">` +
    optionsHtml +
    `</div>` +
    `<div class="agy-hub-wb-modal-foot">` +
    `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="wb-login-cancel">Cancel</button>` +
    `</div>` +
    `</div>` +
    `</div>`
  );
}

function renderDisabledBanner(deps: ProviderCardDeps, providerId: string): string {
  if (!isProviderDisabled(deps, providerId)) return '';
  return (
    `<div class="agy-hub-disabled-banner">` +
    `<span class="agy-hub-pill agy-hub-pill--err">Disabled \u2014 Agent auto-routing blocked</span>` +
    `</div>`
  );
}

/** Fixed single-provider panel header. */
function renderProviderHeader(deps: ProviderCardDeps, provider: VisibleProviderSummary): string {
  const icons = iconMap(deps);
  const cat = categoryOf(provider);
  const kind = providerKind(provider);
  const isCheckin = isProviderCheckinId(provider.id);
  const isWorkbuddy = isWorkbuddyProviderId(provider.id);
  const pinned = new Set(deps.snapshot?.state?.ui?.pinnedSlots || []);
  const isPinned = isWorkbuddy
    ? Array.from(pinned).some((id) => isHudWorkbuddyAlias(id))
    : pinned.has(provider.id) ||
      Array.from(pinned).some((id) => hudProviderIdsMatch(id, provider.id));
  const active = isActiveSubagent(deps, provider.id);
  const disabled = isProviderDisabled(deps, provider.id);
  const showBack = !isPresetDockProvider(provider.id);
  const title = isWorkbuddy
    ? 'WorkBuddy'
    : provider.id === 'trae-cn' || provider.id === 'trae-global' || provider.id === 'trae'
      ? 'Trae'
      : provider.label || provider.id;
  const rate = formatTokenSpeed(providerMetrics(deps, provider).tokensPerSec);
  const providerSource = provider.source || (isPresetDockProvider(provider.id) || isWorkbuddy ? 'builtin' : 'custom_config');
  const providerDeletable = provider.deletable ?? providerSource === 'custom_config';
  const fetchStatus = deps.providerFetchStatus?.providerId === provider.id ? deps.providerFetchStatus : null;
  const fetchBtn =
    kind === 'cli' || kind === 'ide'
      ? ''
      : `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="provider-fetch-models" data-agy-hub-value="${esc(provider.id)}" title="Discover models from provider API">Fetch Models</button>` +
        (fetchStatus
          ? `<span class="agy-hub-provider-status${fetchStatus.status === 'error' ? ' agy-hub-provider-status--error' : fetchStatus.status === 'ok' ? ' agy-hub-provider-status--ok' : ''}">${esc(fetchStatus.status === 'loading' ? 'Fetching...' : fetchStatus.message || '')}</span>`
          : '');

  const back = showBack
    ? `<button type="button" class="agy-hub-icon-btn agy-hub-back-btn" ` +
      `data-agy-hub-control="select-provider" data-agy-hub-value="overview" ` +
      `title="Back to Overview" aria-label="Back to Overview">\u2190</button>`
    : '';

  // Contract UI v3.3 §3.3 — Login ↗ is shown ONLY for Agent CLI providers.
  let loginEditionAttr = '';
  let wbLoggedIn = false;
  if (isWorkbuddyProviderId(provider.id)) {
    const wbView = resolveWorkbuddySourceView(deps as WorkbuddyCardDeps, provider.id);
    wbLoggedIn = wbView.loggedIn;
    loginEditionAttr =
      ` data-agy-hub-edition="${wbView.edition}"` +
      ` data-agy-hub-source-id="${wbView.sourceId}"` +
      ` data-agy-hub-provider-id="${provider.id}"`;
  }
  const loginLabel = isWorkbuddy && wbLoggedIn ? 'Switch Account \u2197' : 'Login \u2197';
  const checkinLoggedIn =
    isCheckin && deps.snapshot?.providerCheckins?.[provider.id]?.loggedIn === true;
  const checkinLoginLabel = checkinLoggedIn ? 'Switch Account \u2197' : 'Login \u2197';
  const loginBtn =
    kind === 'cli' && isCheckin && !isWorkbuddy
      ? `<button type="button" class="agy-hub-btn agy-hub-btn--sm" ` +
        `data-agy-hub-control="open-login" data-agy-hub-value="${esc(provider.id)}" ` +
        `title="One-click authorization" aria-label="Authorize">${checkinLoginLabel}</button>`
      : kind === 'cli' && !isCheckin
        ? `<button type="button" class="agy-hub-btn agy-hub-btn--sm" ` +
          `data-agy-hub-control="open-login" data-agy-hub-value="${esc(provider.id)}"${loginEditionAttr} ` +
          `title="Open official login page" aria-label="Login">${loginLabel}</button>`
        : '';

  const disableBtn =
    `<button type="button" class="agy-hub-btn agy-hub-btn--sm${disabled ? ' agy-hub-btn--danger' : ''}" ` +
    `data-agy-hub-control="toggle-provider-disabled" data-agy-hub-value="${esc(provider.id)}" ` +
    `title="${disabled ? 'Enable provider' : 'Disable provider'}" ` +
    `aria-label="${disabled ? 'Enable provider' : 'Disable provider'}">${disabled ? 'Disabled' : 'Disable'}</button>`;

  const activeBtn = isCheckin
    ? ''
    : `<button type="button" class="agy-hub-btn agy-hub-btn--sm${active ? ' agy-hub-active' : ''}" ` +
      `data-agy-hub-control="set-active-subagent" data-agy-hub-value="${esc(provider.id)}" ` +
      `title="Set preferred provider (does not lock routing)" aria-label="Set Active">Set Active</button>`;

  const pinBtn =
    `<button type="button" class="agy-hub-pin-btn${isPinned ? ' agy-hub-active' : ''}" ` +
    `data-agy-hub-control="pin" data-agy-hub-value="${esc(provider.id)}" ` +
    `title="${isPinned ? 'Unpin' : 'Pin'}" aria-label="${isPinned ? 'Unpin' : 'Pin'}">\u2605</button>`;

  // Contract UI v3.6 §2 — sticky header: provider name immediately right of icon
  // inside the top row; type/subtitle row and actions follow below, with the
  // live tok/s rate pinned top-right.
  return (
    `<header class="agy-hub-panel-head agy-hub-provider-head" data-agy-hub-provider-id="${esc(provider.id)}" data-agy-hub-source="${esc(providerSource)}" data-agy-hub-provider-label="${esc(title)}" data-agy-hub-driver="${esc(provider.driver || '')}" data-agy-hub-deletable="${providerDeletable ? 'true' : 'false'}">` +
    `<div class="agy-hub-provider-head-row">` +
    back +
    renderIconSlot(provider.id, title, icons, provider.endpoint, 'agy-hub-icon-slot--sm') +
    `<div class="agy-hub-panel-title agy-hub-provider-name">${esc(title)}</div>` +
    `<span class="agy-hub-head-spacer"></span>` +
    `<span class="agy-hub-head-rate agy-hub-tabular" title="Live tok/s rate" aria-label="Token rate" data-agy-head-rate="${esc(provider.id)}">${esc(rate)}</span>` +
    `</div>` +
    `<div class="agy-hub-provider-type-row">` +
    `<span class="agy-hub-cat-pill${cat === 'native' ? ' agy-hub-cat-pill--native' : ''}">${esc(CATEGORY_LABELS[cat] || cat)}</span>` +
    `<span class="agy-hub-dot ${statusDotClass(provider, deps.snapshot)}" aria-hidden="true"></span>` +
    `<span class="agy-hub-head-spacer"></span>` +
    pinBtn +
    `</div>` +
    `<div class="agy-hub-provider-head-actions">` +
    loginBtn +
    fetchBtn +
    disableBtn +
    activeBtn +
    `</div>` +
    `</header>` +
    renderProviderAvailabilityNotice(provider.id, deps.snapshot)
  );
}

function providerUnavailableLabelZh(reason: string): string {
  switch (reason) {
    case 'not_logged_in':
      return '未登录（已暂停调用）';
    case 'membership_required':
      return '仅限会员使用（已暂停调用）';
    case 'no_credits':
      return '需要补充积分/余额（已暂停调用）';
    case 'quota_exhausted':
      return '等待额度刷新（已暂停调用）';
    case 'rate_limited':
      return '触发限流（冷却中）';
    case 'model_unavailable':
      return '模型已下架/不再免费（已暂停调用）';
    default:
      return '近期调用失败（退避冷却中）';
  }
}

function formatProviderRemaining(recoverAt: string | null | undefined, nowMs: number): string {
  if (!recoverAt) return '';
  const target = Date.parse(recoverAt);
  if (!Number.isFinite(target)) return '';
  const sec = Math.max(0, Math.ceil((target - nowMs) / 1000));
  if (sec <= 0) return '即将自动恢复';
  if (sec < 60) return `预计 ${sec} 秒后自动恢复`;
  const min = Math.ceil(sec / 60);
  if (min < 60) return `预计 ${min} 分钟后自动恢复`;
  const hours = Math.floor(min / 60);
  const remMin = min % 60;
  if (hours < 24) return remMin > 0 ? `预计 ${hours} 小时 ${remMin} 分后自动恢复` : `预计 ${hours} 小时后自动恢复`;
  const days = Math.floor(hours / 24);
  return `预计 ${days} 天后自动恢复`;
}

export function renderProviderAvailabilityNotice(
  providerId: string,
  snapshot: HubPublicSnapshot | null,
  nowMs = Date.now(),
): string {
  const availMap = snapshot?.state?.providerAvailability;
  if (!availMap || typeof availMap !== 'object') return '';
  const key = String(providerId || '').trim().toLowerCase();
  const rec = availMap[key] ?? availMap[providerId];
  if (!rec || rec.status !== 'unavailable') return '';
  if (rec.recoverAt) {
    const ms = Date.parse(rec.recoverAt);
    if (Number.isFinite(ms) && ms <= nowMs) return '';
  }
  const rem = formatProviderRemaining(rec.recoverAt, nowMs);
  return (
    `<div class="agy-hub-provider-unavail-box" data-agy-provider-status-notice="1" data-agy-provider-reason="${esc(rec.reason)}">` +
    `<div class="agy-hub-provider-unavail-head">` +
    `<span class="agy-hub-provider-unavail-title">⚠ 不可用 · ${esc(providerUnavailableLabelZh(rec.reason))}</span>` +
    `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="recheck-provider" ` +
    `data-agy-hub-value="${esc(providerId)}" title="重新检测登录态/余额并尝试恢复">立即重检</button>` +
    `</div>` +
    `<div class="agy-hub-provider-unavail-desc">${esc(rec.actionHint || rec.detail)}</div>` +
    (rem ? `<div class="agy-hub-provider-unavail-eta">${esc(rem)}</div>` : '') +
    `</div>`
  );
}

function renderModelSelect(
  provider: VisibleProviderSummary,
  selectedModel: string,
  control: string,
): string {
  const models = provider.models || [];
  const opts = models
    .map((m) => {
      const sel = m.id === selectedModel ? ' selected' : '';
      const price = formatModelPriceShort(m);
      const ext = m as { available?: boolean; unavailableReason?: string };
      const unavailable = ext.available === false;
      const disabledAttr = unavailable ? ' disabled' : '';
      const unavailSuffix = unavailable
        ? ` [${ext.unavailableReason || 'Unavailable'}]`
        : '';
      return `<option value="${esc(m.id)}"${sel}${disabledAttr}>${esc(m.id)}${esc(price)}${esc(unavailSuffix)}</option>`;
    })
    .join('');
  return (
    `<select class="agy-hub-select" data-agy-hub-control="${esc(control)}" ` +
    `data-agy-hub-value="${esc(provider.id)}">${opts}</select>`
  );
}

function renderThinkingSelect(
  provider: VisibleProviderSummary,
  selected: string,
  control: string,
): string {
  if (provider.thinkingKinds === 'none') {
    return `<span class="agy-hub-muted">Not supported</span>`;
  }
  const levels = ['off', 'low', 'medium', 'high'];
  const opts = levels
    .map((l) => `<option value="${esc(l)}"${l === selected ? ' selected' : ''}>${esc(l)}</option>`)
    .join('');
  return (
    `<select class="agy-hub-select" data-agy-hub-control="${esc(control)}" ` +
    `data-agy-hub-value="${esc(provider.id)}">${opts}</select>`
  );
}

function renderControlCard(deps: ProviderCardDeps, provider: VisibleProviderSummary): string {
  const settings = deps.snapshot?.state?.providerSettings?.[provider.id] || {};
  const selectedModel = settings.selectedModel || provider.models?.[0]?.id || '';
  const thinking = settings.thinkingLevel || provider.defaultThinkingLevel || 'off';
  const whitelist = Array.isArray(settings.modelWhitelist) ? settings.modelWhitelist : [];
  const whitelistLower = new Set(whitelist.map((m) => String(m).trim().toLowerCase()));
  const models = provider.models || [];
  const whitelistHtml =
    models.length > 0
      ? `<details class="agy-hub-whitelist-box" data-agy-whitelist-provider="${esc(provider.id)}" style="margin-top:8px;">` +
        `<summary class="agy-hub-ctrl-label" style="cursor:pointer;display:flex;justify-content:space-between;align-items:center;">` +
        `<span>Model Whitelist (${whitelist.length > 0 ? `${whitelist.length} allowed` : 'All available'})</span>` +
        `</summary>` +
        (whitelist.length > 0
          ? `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="provider-model-whitelist-clear" data-agy-hub-value="${esc(provider.id)}">Allow All</button>`
          : '') +
        `<div class="agy-hub-whitelist-list" style="display:flex;flex-wrap:wrap;gap:4px;margin-top:4px;">` +
        models
          .map((m) => {
            const ext = m as { available?: boolean; unavailableReason?: string };
            const unavailable = ext.available === false;
            const checked = whitelistLower.has(m.id.trim().toLowerCase());
            return (
              `<button type="button" class="agy-hub-btn agy-hub-btn--sm${checked ? ' agy-hub-btn--primary' : ''}" ` +
              `data-agy-hub-control="provider-model-whitelist-toggle" ` +
              `data-agy-hub-value="${esc(`${provider.id}::${m.id}`)}" ` +
              `${unavailable ? 'disabled ' : ''}` +
              `title="${unavailable ? esc(ext.unavailableReason || 'Unavailable') : checked ? 'Remove from whitelist' : 'Add to whitelist'}">` +
              `${checked ? '\u2713 ' : ''}${esc(m.id)}${unavailable ? ' [Unavailable]' : ''}</button>`
            );
          })
          .join('') +
        `</div></details>`
      : '';
  return (
    `<div class="agy-hub-card agy-hub-ctrl-card">` +
    `<div class="agy-hub-card-title">Model &amp; Thinking</div>` +
    `<div class="agy-hub-ctrl-grid">` +
    `<label class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Model</span>` +
    renderModelSelect(provider, selectedModel, 'provider-model') +
    `</label>` +
    `<label class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Thinking</span>` +
    renderThinkingSelect(provider, thinking, 'provider-thinking') +
    `</label>` +
    `</div>` +
    whitelistHtml +
    `</div>`
  );
}

function renderBalanceHero(deps: ProviderCardDeps, provider: VisibleProviderSummary): string {
  const quota = deps.snapshot?.state?.quotas?.[provider.id];
  let hero = '--';
  let heroLabel = 'Balance';
  const pills: string[] = [];

  const dsBalance = deps.stats?.balance;
  const dsBalanceAvailable =
    provider.id === 'deepseek' &&
    dsBalance?.isAvailable === true &&
    dsBalance.totalBalance !== null &&
    dsBalance.totalBalance !== undefined;

  if (dsBalanceAvailable && dsBalance) {
    hero = `${currencySymbol(dsBalance.currency)}${dsBalance.totalBalance}`;
    heroLabel = 'Balance';
    if (dsBalance.toppedUpBalance) pills.push(`Topped Up ${currencySymbol(dsBalance.currency)}${dsBalance.toppedUpBalance}`);
    if (dsBalance.grantedBalance) pills.push(`Granted ${currencySymbol(dsBalance.currency)}${dsBalance.grantedBalance}`);
    const mainModel = deps.stats?.orchestrator?.model;
    if (mainModel) pills.push(`Main Agent ${mainModel}`);
  } else if (quota) {
    if (typeof quota.balance === 'number') {
      hero =
        quota.currency === 'credits'
          ? `${quota.balance} ${quota.balance === 1 ? 'credit' : 'credits'}`
          : `${quota.currency || ''}${quota.balance}`;
      heroLabel = 'Balance';
    } else if (typeof quota.remainingToday === 'number') {
      hero = String(quota.remainingToday);
      heroLabel = 'Remaining Today';
    }
    if (typeof quota.spentTodayUsd === 'number') pills.push(`$${quota.spentTodayUsd.toFixed(2)} today`);
    if (typeof quota.spentMonthUsd === 'number') pills.push(`$${quota.spentMonthUsd.toFixed(2)} month`);
    if (typeof quota.dailyLimit === 'number') pills.push(`limit ${quota.dailyLimit}`);
    if (quota.cooldownUntil) pills.push('cooldown');
  } else if (provider.id === 'deepseek') {
    const b = deps.stats?.balance;
    if (b && b.isAvailable && b.totalBalance !== null && b.totalBalance !== undefined) {
      hero = `${currencySymbol(b.currency)}${b.totalBalance}`;
      heroLabel = 'Balance';
      if (b.toppedUpBalance) pills.push(`Topped Up ${currencySymbol(b.currency)}${b.toppedUpBalance}`);
      if (b.grantedBalance) pills.push(`Granted ${currencySymbol(b.currency)}${b.grantedBalance}`);
      const mainModel = deps.stats?.orchestrator?.model;
      if (mainModel) pills.push(`Main Agent ${esc(mainModel)}`);
    } else {
      const bal = deps.snapshot?.state?.deepseek?.balanceCny;
      if (typeof bal === 'number') {
        hero = `\u00a5${bal}`;
        heroLabel = 'Balance';
      }
    }
  }

  if (provider.id === 'deepseek') {
    const mainModel = deps.stats?.orchestrator?.model;
    if (mainModel && !pills.some((p) => p.startsWith('Main Agent '))) {
      pills.push(`Main Agent ${mainModel}`);
    }
  }

  const pillHtml = pills.length
    ? `<div class="agy-hub-hero-pills">${pills
        .map((p) => `<span class="agy-hub-pill agy-hub-pill--sub">${esc(p)}</span>`)
        .join('')}</div>`
    : '';

  return (
    `<div class="agy-hub-card agy-hub-hero-card">` +
    `<div class="agy-hub-card-title">Balance &amp; Usage</div>` +
    `<div class="agy-hub-hero">` +
    `<span class="agy-hub-hero-label">${esc(heroLabel)}</span>` +
    `<span class="agy-hub-hero-value agy-hub-tabular">${esc(hero)}</span>` +
    `</div>` +
    pillHtml +
    `</div>`
  );
}

interface ProviderMetricValues {
  runTokens: number;
  todayTokens: number;
  tokensPerSec: number;
  cacheText: string;
}

function toNonNegative(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function providerMetrics(deps: ProviderCardDeps, provider: VisibleProviderSummary): ProviderMetricValues {
  const ps = hudLookupProviderEntry(deps.snapshot?.providerStats, provider.id);
  if (ps) {
    const hasRate = typeof ps.cacheHitRate === 'number' && Number.isFinite(ps.cacheHitRate);
    return {
      runTokens: toNonNegative(ps.runTokens),
      todayTokens: toNonNegative(ps.todayTokens),
      tokensPerSec: toNonNegative(ps.tokensPerSec),
      cacheText: hasRate
        ? `${Math.round(Math.min(1, Math.max(0, ps.cacheHitRate!)) * 100)}%`
        : '\u2014',
    };
  }

  // Contract UI v3.3 §3.3 — legacy DeepSeek stats fallback applies ONLY to deepseek.
  if (provider.id === 'deepseek') {
    const stats = deps.stats;
    let tokensPerSec = toNonNegative((stats as { tokensPerSec?: number } | null)?.tokensPerSec);
    if (tokensPerSec <= 0 && deps.snapshot) {
      let live = 0;
      for (const a of deps.snapshot.activeSubagents || []) {
        if (a.providerId !== 'deepseek') continue;
        if (a.status !== 'running' && a.status !== 'waiting') continue;
        if (typeof a.tokensPerSec === 'number' && Number.isFinite(a.tokensPerSec) && a.tokensPerSec > 0) {
          live += a.tokensPerSec;
        }
      }
      tokensPerSec = live > 0 ? live : toNonNegative(deps.snapshot.tokensPerSec);
    }
    return {
      runTokens: toNonNegative(stats?.session?.totalTokens),
      todayTokens: toNonNegative(stats?.today?.totalTokens),
      tokensPerSec,
      cacheText: stats
        ? cacheRate(stats.session?.cacheHitTokens ?? 0, stats.session?.cacheMissTokens ?? 0)
        : '\u2014',
    };
  }

  return { runTokens: 0, todayTokens: 0, tokensPerSec: 0, cacheText: '\u2014' };
}

function renderTestConnectionBtn(providerId: string): string {
  const id = esc(providerId);
  return (
    `<button type="button" class="agy-hub-btn agy-hub-btn--sm" ` +
    `data-agy-hub-control="test-provider-connection" data-agy-hub-value="${id}" ` +
    `title="Run real connection & capability check">Test connection</button>`
  );
}

function renderTestConnectionFeedback(deps: ProviderCardDeps, providerId: string): string {
  const tests = (deps as WorkbuddyCardDeps).providerConnectionTests;
  const entry = tests?.[providerId];
  if (!entry || !entry.summary) return '';
  const cls =
    entry.status === 'ok'
      ? 'agy-hub-provider-status agy-hub-conn-logged-in'
      : entry.status === 'error'
        ? 'agy-hub-provider-status agy-hub-error'
        : 'agy-hub-provider-status';
  const detailHtml = entry.detail ? ` <span class="agy-hub-muted">(${esc(entry.detail)})</span>` : '';
  return `<div class="${cls}" data-agy-test-result="${esc(providerId)}" data-agy-test-status="${entry.status}">${esc(entry.summary)}${detailHtml}</div>`;
}

/**
 * Isolated CLI Accounts section: lists every isolated CLI profile for a CLI
 * provider (label + Active/Authorized/Pending login badges + Use/Login/Rename/
 * Delete controls) and lets the user create + log in a brand new profile.
 */
function renderIsolatedCliAccountsSection(
  providerId: string,
  accounts: ProviderAccountPublic[],
  editionAttr: string,
  sourceAttrs: string,
): string {
  const pv = esc(providerId);
  const rowsHtml =
    accounts.length > 0
      ? `<div class="agy-hub-key-list agy-hub-cli-accounts" data-agy-cli-accounts="${pv}" style="margin-top:6px;display:flex;flex-direction:column;gap:6px;">` +
        accounts
          .map((acc) => {
            const target = esc(`${providerId}::${acc.accountKey}`);
            const displayName = acc.label || acc.accountId;
            const badges =
              (acc.active
                ? `<span class="agy-hub-badge agy-hub-badge--active" data-agy-cli-acct-badge="active">Active</span>`
                : '') +
              (acc.hasAuth === undefined
                ? ''
                : acc.hasAuth
                  ? `<span class="agy-hub-badge" data-agy-cli-acct-badge="authorized">Authorized</span>`
                  : `<span class="agy-hub-badge agy-hub-muted" data-agy-cli-acct-badge="pending">Pending login</span>`);
            const activateBtn = acc.active
              ? ''
              : `<button type="button" class="agy-hub-btn agy-hub-btn--xs" data-agy-hub-control="cli-account-activate" data-agy-hub-value="${target}" title="Use this CLI account">Use</button>`;
            const removeBtn =
              acc.accountId === 'default'
                ? ''
                : `<button type="button" class="agy-hub-btn agy-hub-btn--xs agy-hub-btn--danger" data-agy-hub-control="cli-account-remove" data-agy-hub-value="${target}" title="Delete this CLI account">Delete</button>`;
            return (
              `<div class="agy-hub-kv agy-hub-apikey-row agy-hub-cli-account-row" data-agy-cli-account="${target}" style="display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11px;">` +
              `<span style="display:flex;align-items:center;gap:6px;min-width:0;flex:1;overflow:hidden;">` +
              `<span class="agy-hub-cli-account-name" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(displayName)}</span>` +
              badges +
              `</span>` +
              `<span style="display:flex;gap:4px;flex-shrink:0;">` +
              activateBtn +
              `<button type="button" class="agy-hub-btn agy-hub-btn--xs" data-agy-hub-control="cli-account-login" data-agy-hub-value="${target}"${editionAttr}${sourceAttrs} title="Log in this isolated CLI account">Login</button>` +
              `<button type="button" class="agy-hub-btn agy-hub-btn--xs" data-agy-hub-control="cli-account-rename" data-agy-hub-value="${target}" data-agy-hub-label="${esc(displayName)}" title="Rename this CLI account">Rename</button>` +
              removeBtn +
              `</span></div>`
            );
          })
          .join('') +
        `</div>`
      : `<div class="agy-hub-muted" style="margin-top:6px;font-size:11px;">No isolated CLI accounts yet.</div>`;
  const addRowHtml =
    `<div class="agy-hub-cli-account-add" style="margin-top:8px;display:flex;align-items:center;gap:6px;">` +
    `<input type="text" class="agy-hub-input" data-agy-hub-input="cli-new-account-label" data-agy-hub-provider="${pv}" placeholder="New account name (optional)" maxlength="48" style="flex:1;min-width:0;padding:2px 6px;font-size:11px;" aria-label="New CLI account name" />` +
    `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="cli-login-new-account" data-agy-hub-value="${pv}"${editionAttr}${sourceAttrs} title="Create an isolated CLI profile and log in a new account">+ Login New Account</button>` +
    `</div>`;
  return (
    `<div class="agy-hub-card-subsection agy-hub-cli-accounts-section" data-agy-cli-accounts-section="${pv}" style="margin-top:10px;">` +
    `<div class="agy-hub-ctrl-label">Isolated CLI Accounts</div>` +
    rowsHtml +
    addRowHtml +
    `</div>`
  );
}

function renderConnectionCard(deps: ProviderCardDeps, provider: VisibleProviderSummary): string {
  const kind = providerKind(provider);
  const id = esc(provider.id);
  const testBtn = renderTestConnectionBtn(provider.id);
  const testFeedback = renderTestConnectionFeedback(deps, provider.id);
  if (kind === 'ide') {
    const worker = deps.snapshot?.traeWorker;
    const stateText = worker ? `${worker.state}${worker.listening ? ' · MCP listening' : ''}` : 'IDE worker';
    const transport = provider.ideType ? `${provider.ideType.toUpperCase()} (CDP + MCP)` : 'IDE (CDP + MCP)';
    return (
      `<div class="agy-hub-card agy-hub-connection-card" data-agy-provider-kind="ide" data-agy-ide-type="${esc(provider.ideType || '')}">` +
      `<div class="agy-hub-card-title">Connection</div>` +
      `<div class="agy-hub-ctrl-grid">` +
      `<div class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Transport</span>` +
      `<span class="agy-hub-connection-val">${esc(transport)}</span></div>` +
      `<div class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Worker</span>` +
      `<span class="agy-hub-connection-val">${esc(stateText)}</span></div>` +
      `<div class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Callback Bridge</span>` +
      `<span class="agy-hub-connection-val">${esc(worker?.bridgeUrl || 'not reported')}</span></div>` +
      `</div>` +
      `<div class="agy-hub-conn-actions">${testBtn}</div>` +
      testFeedback +
      `<div class="agy-hub-provider-status">IDE providers are driven by desktop CDP + local MCP callback. Manage config in the TRAE IDE Worker card on Overview.</div>` +
      `</div>`
    );
  }
  if (kind === 'cli') {
    if (isProviderCheckinId(provider.id)) {
      const rec = deps.snapshot?.providerCheckins?.[provider.id];
      const loggedIn = rec?.loggedIn === true;
      const loginStatus = rec?.loginStatus ?? (loggedIn ? 'logged_in' : 'missing');
      const cliMissing = deps.snapshot?.cliReady !== true;
      const cliReady = !cliMissing;
      const source = provider.quota_driver || 'provider_checkin';
      const acctList = deps.snapshot?.providerAccounts?.[provider.id];
      const activeAcct = Array.isArray(acctList)
        ? acctList.find((a) => a.active) ?? acctList[0]
        : undefined;
      const activeUsername = activeAcct?.label || activeAcct?.accountId || '';
      const statusLabel = loggedIn
        ? 'Logged in'
        : loginStatus === 'expired'
          ? 'Login expired'
          : loginStatus === 'invalid'
            ? 'Login invalid'
            : loginStatus === 'unverified'
              ? 'Login unverified'
              : 'Not logged in';
      const accountDisplay = activeUsername ? `${statusLabel} (${activeUsername})` : statusLabel;
      const loginLabel = loggedIn
        ? 'Re-login \u2197'
        : loginStatus === 'expired' || loginStatus === 'invalid'
          ? 'Re-authorize \u2197'
          : 'Authorize \u2197';
      return (
        `<div class="agy-hub-card agy-hub-connection-card" data-agy-provider-kind="cli" data-agy-login-status="${esc(loginStatus)}">` +
        `<div class="agy-hub-card-title">Connection</div>` +
        `<div class="agy-hub-ctrl-grid">` +
        `<div class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">CLI</span>` +
        `<span class="agy-hub-connection-val">${cliReady ? 'CLI Ready' : 'CLI Missing'}</span></div>` +
        `<div class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Account</span>` +
        `<span class="agy-hub-connection-val${loggedIn ? ' agy-hub-conn-logged-in' : ''}" data-agy-login-state="${esc(loginStatus)}" data-agy-logged-in="${loggedIn ? 'true' : 'false'}">${esc(accountDisplay)}</span></div>` +
        `<div class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Quota Source</span>` +
        `<span class="agy-hub-connection-val">${esc(source)}</span></div>` +
        `</div>` +
        `<div class="agy-hub-conn-actions">` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="open-login" data-agy-hub-value="${id}" title="One-click authorization" aria-label="Authorize">${loginLabel}</button>` +
        testBtn +
        `</div>` +
        testFeedback +
        renderIsolatedCliAccountsSection(provider.id, acctList ?? [], '', '') +
        `</div>`
      );
    }
    const isWorkbuddyCli = isWorkbuddyProviderId(provider.id);
    const wbView = isWorkbuddyCli
      ? resolveWorkbuddySourceView(deps as WorkbuddyCardDeps, provider.id)
      : null;
    const cliQuota = wbView
      ? wbView.quota
      : deps.snapshot?.state?.quotas?.[provider.id];
    const cliState = wbView ? wbView.sourceState : deps.snapshot?.state?.workbuddy;
    const cliMissing = wbView
      ? wbView.cliMissing
      : deps.snapshot?.cliReady !== true;
    const cliReady = !cliMissing;
    const source =
      cliQuota?.source || (wbView ? wbView.quotaSource : cliState?.quotaSource) || 'unconfigured';
    const edition = wbView ? wbView.edition : resolveWorkbuddyEdition(deps);
    const loggedIn = wbView ? wbView.loggedIn : Boolean(cliState?.loggedIn);
    const sourceAttrs = wbView
      ? ` data-agy-hub-source-id="${wbView.sourceId}" data-agy-hub-provider-id="${provider.id}"`
      : '';
    const installBtn =
      isWorkbuddyCli && cliMissing
        ? `<button type="button" class="agy-hub-btn agy-hub-btn--sm agy-hub-btn--primary" data-agy-hub-control="wb-install-cli"${sourceAttrs} title="Install @tencent-ai/codebuddy-code" aria-label="Install CLI">Install CLI</button>`
        : '';
    const authState = resolveWorkbuddyAuthState(
      wbView ? wbView.auth : cliState?.auth,
      loggedIn,
    );
    const authLabel = workbuddyAuthLabel(authState);
    const authVerified = authState === 'connected_verified';
    const acctList = deps.snapshot?.providerAccounts?.[provider.id];
    const activeAcct = Array.isArray(acctList) ? acctList.find((a) => a.active) ?? acctList[0] : undefined;
    const activeUsername = activeAcct?.label || activeAcct?.accountId || '';
    const accountDisplay = activeUsername ? `${authLabel} (${activeUsername})` : authLabel;
    const accountVal =
      `<span class="agy-hub-connection-val${authVerified ? ' agy-hub-conn-logged-in' : ''}" data-agy-wb-auth-state="${authState}" data-agy-wb-logged-in="${loggedIn ? 'true' : 'false'}">` +
      `${authVerified ? '\u2713 ' : ''}${esc(accountDisplay)}</span>`;
    const loginLabel = loggedIn ? 'Switch Account \u2197' : 'Login \u2197';
    const cliBillingTag = provider.billing?.userBillingTag ?? 'unknown';
    const cliBillingField =
      `<label class="agy-hub-ctrl-field agy-hub-ctrl-field--full">` +
      `<span class="agy-hub-ctrl-label">Billing Status (Real Spend)${cliBillingTag === 'unknown' ? ' · Unverified' : ''}</span>` +
      `<select class="agy-hub-input" data-agy-hub-control="set-provider-billing" data-agy-hub-value="${id}">` +
      `<option value="unknown"${cliBillingTag === 'unknown' ? ' selected' : ''}>Unverified (Default)</option>` +
      `<option value="free_verified"${cliBillingTag === 'free_verified' ? ' selected' : ''}>Verified Free (No Real Spend)</option>` +
      `<option value="paid_subscription"${cliBillingTag === 'paid_subscription' ? ' selected' : ''}>Paid Subscription (Pro/Team Plan)</option>` +
      `<option value="paid_payg"${cliBillingTag === 'paid_payg' ? ' selected' : ''}>Paid Pay-As-You-Go (Recharged)</option>` +
      `</select></label>`;
    return (
      `<div class="agy-hub-card agy-hub-connection-card" data-agy-provider-kind="cli"${sourceAttrs}>` +
      `<div class="agy-hub-card-title">Connection</div>` +
      `<div class="agy-hub-ctrl-grid">` +
      `<div class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">CLI</span>` +
      `<span class="agy-hub-connection-val">${cliReady ? 'CLI Ready' : 'CLI Missing'}</span></div>` +
      `<div class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Account</span>` +
      `${accountVal}</div>` +
      `<div class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Quota Source</span>` +
      `<span class="agy-hub-connection-val">${esc(source)}</span></div>` +
      cliBillingField +
      `</div>` +
      `<div class="agy-hub-conn-actions">` +
      installBtn +
      `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="open-login" data-agy-hub-value="${id}" data-agy-hub-edition="${edition}"${sourceAttrs} title="Open official login page" aria-label="Login">${loginLabel}</button>` +
      testBtn +
      `</div>` +
      testFeedback +
      renderIsolatedCliAccountsSection(
        provider.id,
        acctList ?? [],
        ` data-agy-hub-edition="${esc(edition)}"`,
        sourceAttrs,
      ) +
      `</div>`
    );
  }
  const baseUrlVal = provider.baseUrl || provider.endpoint || '';
  const saveBtn =
    `<button type="button" class="agy-hub-btn agy-hub-btn--sm agy-hub-btn--primary" ` +
    `data-agy-hub-control="save-provider-config" data-agy-hub-value="${id}">Save</button>`;

  if (kind === 'local') {
    return (
      `<div class="agy-hub-card agy-hub-connection-card" data-agy-provider-kind="local">` +
      `<div class="agy-hub-card-title">Connection</div>` +
      `<div class="agy-hub-ctrl-grid">` +
      `<label class="agy-hub-ctrl-field agy-hub-ctrl-field--full">` +
      `<span class="agy-hub-ctrl-label">Local Endpoint URL</span>` +
      `<input class="agy-hub-input" type="url" data-agy-hub-input="provider-base-url" data-agy-hub-provider="${id}" ` +
      `data-agy-original-base-url="${esc(baseUrlVal)}" placeholder="http://localhost:11434" value="${esc(baseUrlVal)}" /></label>` +
      `</div>` +
      `<div class="agy-hub-conn-actions">${saveBtn}${testBtn}</div>` +
      testFeedback +
      `</div>`
    );
  }

  const importedSlots = Array.isArray(provider.apiKeySlots) ? provider.apiKeySlots : [];
  const nextDefaultLabel = `API #${importedSlots.length + 1}`;
  const slotsListHtml =
    importedSlots.length > 0
      ? `<div class="agy-hub-apikey-slots" data-agy-imported-keys="${id}" style="margin-top:8px;display:flex;flex-direction:column;gap:6px;">` +
        importedSlots
          .map(
            (slot) =>
              `<div class="agy-hub-apikey-row" data-agy-key-slot-id="${esc(slot.id)}" style="display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11px;">` +
              `<span style="display:flex;align-items:center;gap:6px;min-width:0;flex:1;">` +
              `<input class="agy-hub-input" type="text" data-agy-hub-input="provider-slot-label" data-agy-hub-provider="${id}" data-agy-slot-id="${esc(slot.id)}" value="${esc(slot.label)}" style="max-width:110px;padding:2px 6px;font-size:11px;" aria-label="API Key Name" />` +
              `<code class="agy-hub-masked-key" data-agy-masked-key="${esc(slot.id)}">${esc(slot.maskedKey || '••••')}</code>` +
              `${slot.enabled ? '' : '<span class="agy-hub-muted">(disabled)</span>'}` +
              `</span>` +
              `<span style="display:flex;gap:4px;flex-shrink:0;">` +
              `<button type="button" class="agy-hub-btn agy-hub-btn--xs" data-agy-hub-control="provider-rename-api-key" data-agy-hub-value="${esc(`${provider.id}::${slot.id}`)}">Rename</button>` +
              `${
                slot.isPrimary
                  ? ''
                  : `<button type="button" class="agy-hub-btn agy-hub-btn--xs" data-agy-hub-control="provider-toggle-api-key" data-agy-hub-value="${esc(`${provider.id}::${slot.id}::${slot.enabled ? '1' : '0'}`)}">${slot.enabled ? 'Disable' : 'Enable'}</button>`
              }` +
              `<button type="button" class="agy-hub-btn agy-hub-btn--xs agy-hub-btn--danger" data-agy-hub-control="provider-remove-api-key" data-agy-hub-value="${esc(`${provider.id}::${slot.id}`)}">Delete</button>` +
              `</span></div>`,
          )
          .join('') +
        `</div>`
      : `<div class="agy-hub-muted" style="margin-top:6px;font-size:11px;">No API keys imported yet.</div>`;
  const importedSectionHtml =
    `<div class="agy-hub-apikey-add" style="margin-top:10px;">` +
    `<div class="agy-hub-ctrl-label">Imported API Keys (${importedSlots.length})</div>` +
    slotsListHtml +
    `</div>`;
  const apiBillingTag = provider.billing?.userBillingTag ?? 'unknown';
  const apiBillingField =
    `<label class="agy-hub-ctrl-field agy-hub-ctrl-field--full">` +
    `<span class="agy-hub-ctrl-label">Billing Status (Real Spend)${apiBillingTag === 'unknown' ? ' · Unverified' : ''}</span>` +
    `<select class="agy-hub-input" data-agy-hub-control="set-provider-billing" data-agy-hub-value="${id}">` +
    `<option value="unknown"${apiBillingTag === 'unknown' ? ' selected' : ''}>Unverified (Default)</option>` +
    `<option value="free_verified"${apiBillingTag === 'free_verified' ? ' selected' : ''}>Verified Free (No Real Spend)</option>` +
    `<option value="paid_subscription"${apiBillingTag === 'paid_subscription' ? ' selected' : ''}>Paid Subscription (Pro/Team Plan)</option>` +
    `<option value="paid_payg"${apiBillingTag === 'paid_payg' ? ' selected' : ''}>Paid Pay-As-You-Go (Recharged)</option>` +
    `</select></label>`;
  return (
    `<div class="agy-hub-card agy-hub-connection-card" data-agy-provider-kind="api" data-agy-has-api-key="${provider.hasApiKey || importedSlots.length > 0 ? 'true' : 'false'}">` +
    `<div class="agy-hub-card-title">Connection</div>` +
    `<div class="agy-hub-ctrl-grid">` +
    `<label class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">API Key Name (optional)</span>` +
    `<input class="agy-hub-input" type="text" data-agy-hub-input="provider-api-key-label" ` +
    `data-agy-hub-provider="${id}" placeholder="${esc(nextDefaultLabel)}" /></label>` +
    `<label class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Import API Key</span>` +
    `<input class="agy-hub-input" type="password" autocomplete="off" data-agy-hub-input="provider-api-key" ` +
    `data-agy-hub-provider="${id}" placeholder="Enter API key to add to list" /></label>` +
    `<label class="agy-hub-ctrl-field agy-hub-ctrl-field--full"><span class="agy-hub-ctrl-label">Base URL (optional)</span>` +
    `<input class="agy-hub-input" type="url" data-agy-hub-input="provider-base-url" data-agy-hub-provider="${id}" ` +
    `data-agy-original-base-url="${esc(baseUrlVal)}" placeholder="https://api.example.com" value="${esc(baseUrlVal)}" /></label>` +
    apiBillingField +
    `</div>` +
    `<div class="agy-hub-conn-actions">${saveBtn}${testBtn}</div>` +
    testFeedback +
    importedSectionHtml +
    `</div>`
  );
}

function renderProviderMetricsCard(deps: ProviderCardDeps, provider: VisibleProviderSummary): string {
  const metrics = providerMetrics(deps, provider);
  const range = normalizeMetricRange(deps.metricRange);
  const summary = hudLookupProviderEntry(deps.snapshot?.windowStats?.byProvider, provider.id)?.[range];
  let tokens: number | undefined;
  if (summary && typeof summary.tokens === 'number' && Number.isFinite(summary.tokens)) {
    tokens = summary.tokens;
  } else if (range === 'today') {
    tokens = metrics.todayTokens;
  }
  const spendRaw = summary?.spendLabel;
  const spendLabel = typeof spendRaw === 'string' && spendRaw.trim() ? spendRaw.trim() : '\u2014';
  const cacheSub =
    metrics.cacheText && metrics.cacheText !== '\u2014'
      ? `${metrics.cacheText} cache`
      : undefined;
  return renderMetricsCard({
    providerId: provider.id,
    scope: 'provider',
    activeRange: range,
    expanded: deps.statsExpanded === true,
    runTokens: metrics.runTokens,
    runSub: cacheSub,
    tokens: tokens ?? 0,
    spendLabel,
  });
}

/** DeepSeek single-provider card (legacy controls preserved). */
export function renderDeepseekCard(deps: ProviderCardDeps): string {
  const provider =
    findProvider(deps, 'deepseek') ||
    ({
      id: 'deepseek',
      label: 'DeepSeek',
      category: 'official',
      configured: true,
      driver: 'api_agent',
      quota_driver: 'balance_api',
      thinkingKinds: 'field',
      models: [],
    } as VisibleProviderSummary);
  const config: SubagentConfig | null = deps.subagentConfig;
  const models = config?.models || [];
  const selected = deps.stats?.subagentModel ?? config?.selected ?? '';
  const modelOpts =
    `<option value="">None (native tiers)</option>` +
    models
      .map((m) => `<option value="${esc(m.name)}"${m.name === selected ? ' selected' : ''}>${esc(m.displayName || m.name)}</option>`)
      .join('') +
    (selected && !models.some((m) => m.name === selected)
      ? `<option value="${esc(selected)}" selected>${esc(selected)} (unavailable)</option>`
      : '');
  const efforts = ['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  const effortOpts = (current: string | null | undefined): string =>
    efforts
      .map((e) => `<option value="${esc(e)}"${e === (current || '') ? ' selected' : ''}>${esc(e || 'default')}</option>`)
      .join('');
  const showOrchestrator = deps.stats?.orchestrator?.isDeepseek === true;
  const drawer =
    deps.taskDrawerHtml !== undefined
      ? deps.taskDrawerHtml
      : deps.snapshot && (deps.snapshot.state?.tasks?.length ?? 0) > 0
        ? renderTaskDrawer(deps.snapshot, deps.now, provider.id)
        : '';

  return (
    renderProviderHeader(deps, provider) +
    `<div class="agy-hub-panel-body">` +
    renderDisabledBanner(deps, provider.id) +
    `<div class="agy-hub-card agy-hub-ctrl-card">` +
    `<div class="agy-hub-card-title">Model &amp; Thinking</div>` +
    `<div class="agy-hub-ctrl-grid">` +
    (showOrchestrator
      ? `<label class="agy-hub-ctrl-field agy-hub-ctrl-field--full"><span class="agy-hub-ctrl-label">Main Agent Effort</span>` +
        `<select class="agy-hub-select" data-agy-ds-control="orchestrator-effort">${effortOpts(deps.stats?.orchestratorEffort)}</select></label>`
      : '') +
    `<label class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Subagent Model</span>` +
    `<select class="agy-hub-select" data-agy-ds-control="subagent-model">${modelOpts}</select></label>` +
    `<label class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Subagent Effort</span>` +
    `<select class="agy-hub-select" data-agy-ds-control="subagent-effort">${effortOpts(deps.stats?.subagentEffort)}</select></label>` +
    `</div>` +
    `</div>` +
    renderBalanceHero(deps, provider) +
    renderProviderMetricsCard(deps, provider) +
    drawer +
    renderConnectionCard(deps, provider) +
    `</div>`
  );
}

function renderWorkbuddyBadge(model: MergedWorkbuddyModel): string {
  const badges: string[] = [];
  if (model.driftDetected) {
    badges.push(`<span class="agy-hub-wb-badge agy-hub-wb-badge--drift" title="${esc(model.driftReason || 'Multiplier drift detected')}">Drifted</span>`);
  }
  if (model.badge === 'free_now') {
    const cls = model.staleFreeBadge ? 'agy-hub-wb-badge--stale' : 'agy-hub-wb-badge--free';
    badges.push(`<span class="agy-hub-wb-badge ${cls}">Free now</span>`);
  } else if (model.badge === 'pro_only') {
    badges.push(`<span class="agy-hub-wb-badge agy-hub-wb-badge--pro">Pro Only</span>`);
  } else if (model.badge === 'beta') {
    badges.push(`<span class="agy-hub-wb-badge agy-hub-wb-badge--stale">Beta</span>`);
  } else if (model.badge === 'new') {
    badges.push(`<span class="agy-hub-wb-badge agy-hub-wb-badge--pro">New</span>`);
  }
  return badges.join('');
}

function resolveWorkbuddyFreeQuota(deps: WorkbuddyCardDeps): WorkbuddyFreeQuota | undefined {
  return resolveWorkbuddySourceView(deps).freeQuota;
}

function formatFreeQuotaPercent(freeQuota: WorkbuddyFreeQuota | undefined): string {
  const pct = freeQuota?.remainingPercent;
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return '\u2014';
  return `${Math.round(Math.min(100, Math.max(0, pct)))}%`;
}

function renderWorkbuddyQuadBar(view: WorkbuddySourceView): string {
  const quad = view.quad;
  const wbQuota = view.quota;
  const wb = view.sourceState;
  const freeQuota = view.freeQuota;
  const sourceAttrs =
    ` data-agy-hub-source-id="${view.sourceId}"` +
    ` data-agy-hub-edition="${view.edition}"` +
    ` data-agy-hub-provider-id="${view.providerId}"`;
  const quadExt = quad as unknown as {
    todayActualCredits?: number | null;
    todayFreeSavedCredits?: number | null;
    reconciledAt?: string | null;
    freeQuotas?: Record<string, FreeModelDailyQuota>;
  } | null | undefined;
  const finiteP1 = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) ? value : null;
  const todayActualRaw =
    finiteP1(quadExt?.todayActualCredits) ??
    finiteP1(quad?.todayUsage?.estimatedCreditsSpent) ??
    0;
  const todayActualText = todayActualRaw.toFixed(2);
  const todayFreeSavedText = (finiteP1(quadExt?.todayFreeSavedCredits) ?? 0).toFixed(2);
  let calibratedLabel: string | null = null;
  const reconciledRaw = quadExt?.reconciledAt;
  if (typeof reconciledRaw === 'string' && reconciledRaw.trim()) {
    const trimmedReconciled = reconciledRaw.trim();
    const parsedReconciledMs = Date.parse(trimmedReconciled);
    if (Number.isFinite(parsedReconciledMs)) {
      const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmedReconciled);
      const isoMonth = isoMatch ? Number(isoMatch[2]) : 0;
      const isoDay = isoMatch ? Number(isoMatch[3]) : 0;
      if (isoMatch && isoMonth >= 1 && isoMonth <= 12 && isoDay >= 1 && isoDay <= 31) {
        calibratedLabel = `${isoMatch[2]}-${isoMatch[3]}`;
      } else {
        const reconciledDate = new Date(parsedReconciledMs);
        calibratedLabel = `${String(reconciledDate.getUTCMonth() + 1).padStart(2, '0')}-${String(
          reconciledDate.getUTCDate(),
        ).padStart(2, '0')}`;
      }
    }
  }
  const calibratedHtml = calibratedLabel
    ? `<span class="agy-hub-wb-quad-sub agy-hub-wb-credits-calibrated" data-agy-wb-credits-calibrated="${esc(calibratedLabel)}">Calibrated from ${esc(calibratedLabel)}</span>`
    : `<span class="agy-hub-wb-quad-sub agy-hub-wb-credits-calibrated" data-agy-wb-credits-calibrated="uncalibrated">Uncalibrated</span>`;
  const quadFreeQuotaEntries: FreeModelDailyQuota[] = quadExt?.freeQuotas
    ? (Object.values(quadExt.freeQuotas).filter(
        (entry) => Boolean(entry && typeof entry === 'object'),
      ) as FreeModelDailyQuota[])
    : [];
  let modelFreePct: number | null = null;
  let modelFreeResetHm: string | null = null;
  for (const entry of quadFreeQuotaEntries) {
    const entryExt = entry as unknown as {
      remainingPercent?: unknown;
      percentUsed?: unknown;
      usedPercent?: unknown;
    };
    let pctCandidate: number | null = null;
    const explicitPct = finiteP1(entryExt.remainingPercent);
    if (explicitPct !== null) {
      pctCandidate = Math.round(explicitPct);
    } else if (
      typeof entry.serverRemaining === 'number' &&
      Number.isFinite(entry.serverRemaining)
    ) {
      const serverUnit = entry.serverUnit || entry.unit;
      if (serverUnit === 'percent') {
        pctCandidate = Math.round(entry.serverRemaining);
      } else if (
        typeof entry.serverLimit === 'number' &&
        Number.isFinite(entry.serverLimit) &&
        entry.serverLimit > 0
      ) {
        pctCandidate = Math.round((entry.serverRemaining / entry.serverLimit) * 100);
      }
    } else {
      const consumedPct = finiteP1(entryExt.percentUsed ?? entryExt.usedPercent);
      if (consumedPct !== null) pctCandidate = Math.round(100 - consumedPct);
    }
    if (pctCandidate === null) continue;
    modelFreePct = Math.max(0, Math.min(100, pctCandidate));
    const resetRaw = entry.resetAt;
    if (typeof resetRaw === 'string' && resetRaw.trim()) {
      modelFreeResetHm = formatResetHm(resetRaw, view.resetTimezone);
    }
    break;
  }
  const freeQuotaText =
    modelFreePct !== null ? `${modelFreePct}%` : formatFreeQuotaPercent(freeQuota);
  const freeQuotaSub =
    modelFreePct !== null
      ? modelFreeResetHm
        ? `Reset ${modelFreeResetHm}`
        : "Reset —"
      : freeQuota
        ? typeof freeQuota.used === 'number' && typeof freeQuota.limit === 'number'
          ? `${freeQuota.used}/${freeQuota.limit}`
          : freeQuota.source !== 'unavailable'
            ? freeQuota.source
            : "—"
        : "—";
  const freeQuotaItemAttrs =
    modelFreePct !== null
      ? ` data-agy-wb-free-quota-source="quad" data-agy-wb-free-quota-pct="${modelFreePct}"` +
        (modelFreeResetHm ? ` data-agy-wb-free-quota-reset="${esc(modelFreeResetHm)}"` : '')
      : '';
  const freeQuotaSubAttrs =
    modelFreePct !== null && modelFreeResetHm
      ? ` data-agy-wb-free-quota-reset="${esc(modelFreeResetHm)}"`
      : '';

  // Contract P0 v1 §R5.1 — absent/null credits (quad.totalRemaining, manual
  // wbQuota.balance, wb.officialCredits) render as uncalibrated, never 0/--.
  const finiteCredits = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) ? value : null;
  // §R5.1 — an explicit `null` totalRemaining must survive view normalization;
  // read it through a nullable shape so it is never coerced to 0/undefined.
  const quadTotalRemaining = quad
    ? (quad as unknown as { totalRemaining?: number | null }).totalRemaining
    : undefined;
  const creditsNum =
    finiteCredits(quadTotalRemaining) ??
    finiteCredits(wbQuota?.balance) ??
    finiteCredits(wb?.officialCredits);
  const creditsText =
    creditsNum !== null ? String(creditsNum) : '\u2014 (uncalibrated)';
  const expSub =
    quad && quad.expiringSoonCredits !== null && quad.expiringSoonCredits > 0
      ? `<span class="agy-hub-wb-quad-sub agy-hub-wb-quad-sub--warn">\u26a0 exp &lt;48h (${esc(String(quad.expiringSoonCredits))})</span>`
      : `<span class="agy-hub-wb-quad-sub">\u2014</span>`;

  const billable = quad ? formatTokens(quad.billableTokens) : '0';
  const cachePct = quad ? `${Math.round(quad.cacheHitRate * 100)}%` : '0%';

  // Contract P0 v1 §R5.3 — claimed-today branches are gone; legacy
  // lastClaimedDate is never treated as proof.
  const checkinMeta = quad?.checkin as
    | { localDismissedDate?: string }
    | undefined;
  const dismissedToday = Boolean(
    checkinMeta?.localDismissedDate &&
      quad?.todayUsage?.date &&
      checkinMeta.localDismissedDate === quad.todayUsage.date,
  );
  const checkinHtml = (() => {
    const checkinState = view.checkinState;
    if (!checkinState) {
      return (
        `<span class="agy-hub-wb-quad-val">Not checked in today</span>` +
        `<span class="agy-hub-wb-quad-actions">` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--xs" data-agy-hub-control="wb-checkin-claim"${sourceAttrs}>Open client to check in</button>` +
        `<button type="button" class="agy-hub-btn agy-hub-btn--xs" data-agy-hub-control="wb-checkin-dismiss"${sourceAttrs}${dismissedToday ? ' disabled aria-disabled="true"' : ''}>Do not remind again today</button>` +
        `</span>`
      );
    }
    let todayKey = '';
    try {
      todayKey = new Intl.DateTimeFormat('en-CA', {
        timeZone: view.edition === 'intl' ? 'UTC' : 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());
    } catch {
      todayKey = new Date().toISOString().slice(0, 10);
    }
    const fresh = checkinState.lastBizDate === todayKey;
    let val = 'Not checked in today';
    let label = 'Check in now';
    let disabled = false;
    if (checkinState.running) {
      val = 'Checking in...';
      label = 'Checking in';
      disabled = true;
    } else if (fresh && (checkinState.status === 'signed' || checkinState.status === 'already_signed')) {
      val = 'Checked in today';
      label = 'Checked in';
      disabled = true;
    } else if (checkinState.status === 'auth_required') {
      val = 'Sign-in required again';
      label = 'Open client to check in';
    } else if (checkinState.status === 'retry_waiting') {
      val = 'Retrying check-in';
    } else if (checkinState.status === 'unsupported') {
      val = 'Not supported in this version';
    } else if (checkinState.status === 'fatal') {
      val = 'Check-in failed';
      label = 'Retry check-in';
    }
    return (
      `<span class="agy-hub-wb-quad-val" data-agy-wb-checkin-status="${esc(checkinState.status)}">${val}</span>` +
      `<span class="agy-hub-wb-quad-actions">` +
      `<button type="button" class="agy-hub-btn agy-hub-btn--xs" data-agy-hub-control="wb-checkin-claim"${sourceAttrs}${disabled ? ' disabled aria-disabled="true"' : ''}>${label}</button>` +
      `<button type="button" class="agy-hub-btn agy-hub-btn--xs" data-agy-hub-control="wb-checkin-dismiss"${sourceAttrs}${dismissedToday ? ' disabled aria-disabled="true"' : ''}>Do not remind again today</button>` +
      `</span>`
    );
  })();

  const credentialHealth = view.credentialHealth ?? quad?.credentialHealth;
  const healthStatus = credentialHealth?.status ?? 'unknown';
  const authState = resolveWorkbuddyAuthState(view.auth, view.loggedIn);
  const authLabel = workbuddyAuthLabel(authState);
  // Contract P0 v1 §R5.2 — green ok dot only for connected_verified and not
  // paused; paused/auth_expired/account_restricted always render non-green.
  const healthDotCls =
    healthStatus === 'paused' ||
    authState === 'auth_expired' ||
    authState === 'account_restricted'
      ? 'agy-hub-dot--warn'
      : authState === 'connected_verified'
        ? 'agy-hub-dot--ok'
        : 'agy-hub-dot--idle';
  // Conflict metadata lives on `credentialHealth` in the shared Hub/HUD types;
  // read legacy top-level source fields through a typed optional fallback.
  const wbCredentialMeta = wb as
    | (WorkbuddySourceState & {
        credentialManagerConflict?: WorkbuddyCredentialManagerConflict;
        warning?: string;
      })
    | undefined;
  const credentialConflict =
    credentialHealth?.credentialManagerConflict ?? wbCredentialMeta?.credentialManagerConflict;
  const credentialWarning =
    credentialHealth?.warning ||
    wbCredentialMeta?.warning ||
    (credentialConflict?.risk
      ? `Credential Manager conflict risk (${credentialConflict.targets} shared target${credentialConflict.targets === 1 ? '' : 's'})`
      : '');
  const credentialWarningHtml = credentialWarning
    ? `<span class="agy-hub-wb-quad-sub agy-hub-wb-quad-sub--warn agy-hub-wb-credential-warning" data-agy-wb-credential-warning="true"${credentialConflict?.risk ? ' data-agy-wb-credential-conflict="true"' : ''}>${esc(credentialWarning)}</span>`
    : '';

  return (
    `<div class="agy-hub-wb-quad-bar"${sourceAttrs}>` +
    `<div class="agy-hub-wb-quad-item" data-agy-wb-quad="credits">` +
    `<span class="agy-hub-wb-quad-lbl">Credits</span>` +
    `<span class="agy-hub-wb-quad-val agy-hub-tabular">${esc(creditsText)}</span>` +
    expSub +
    `<span class="agy-hub-wb-quad-sub agy-hub-wb-credits-detail" data-agy-wb-today-actual="true">Today charged ${esc(todayActualText)} pts</span>` +
    `<span class="agy-hub-wb-quad-sub agy-hub-wb-credits-detail" data-agy-wb-today-free-saved="true">Free covered ${esc(todayFreeSavedText)} pts</span>` +
    calibratedHtml +
    `</div>` +
    `<div class="agy-hub-wb-quad-item">` +
    `<span class="agy-hub-wb-quad-lbl">Today Tokens</span>` +
    `<span class="agy-hub-wb-quad-val agy-hub-tabular">${esc(billable)}</span>` +
    `<span class="agy-hub-wb-quad-sub">Cache ${esc(cachePct)}</span>` +
    `</div>` +
    `<div class="agy-hub-wb-quad-item" data-agy-wb-quad="free-quota"${freeQuotaItemAttrs}${sourceAttrs}>` +
    `<span class="agy-hub-wb-quad-lbl">Free Quota</span>` +
    `<span class="agy-hub-wb-quad-val agy-hub-tabular">${esc(freeQuotaText)}</span>` +
    `<span class="agy-hub-wb-quad-sub"${freeQuotaSubAttrs}>${esc(freeQuotaSub)}</span>` +
    `</div>` +
    `<div class="agy-hub-wb-quad-item">` +
    `<span class="agy-hub-wb-quad-lbl">Check-in</span>` +
    checkinHtml +
    `</div>` +
    `<div class="agy-hub-wb-quad-item" data-agy-wb-quad="health" data-agy-wb-quad-auth="${authState}">` +
    `<span class="agy-hub-wb-quad-lbl">Health</span>` +
    `<span class="agy-hub-wb-quad-val"><span class="agy-hub-dot ${healthDotCls}" aria-hidden="true"></span> ${esc(healthStatus)}</span>` +
    `<span class="agy-hub-wb-quad-sub" data-agy-wb-quad-auth-label="true">${esc(authLabel)}</span>` +
    `<button type="button" class="agy-hub-btn agy-hub-btn--xs" data-agy-hub-control="wb-health-reset"${sourceAttrs}>Re-check</button>` +
    `<button type="button" class="agy-hub-btn agy-hub-btn--xs" data-agy-hub-control="wb-verify"${sourceAttrs}>Test connection</button>` +
    `<button type="button" class="agy-hub-btn agy-hub-btn--xs" data-agy-hub-control="wb-logout"${sourceAttrs}>Sign out</button>` +
    `<button type="button" class="agy-hub-btn agy-hub-btn--xs" data-agy-hub-control="wb-switch-account"${sourceAttrs}>Switch account</button>` +
    credentialWarningHtml +
    `</div>` +
    `</div>`
  );
}

const WORKBUDDY_LOCAL_UI_URL = 'http://127.0.0.1:50999/_hub/ui#workbuddy';

function renderWorkbuddyUiLink(): string {
  return (
    `<a class="agy-hub-wb-ui-link" href="${WORKBUDDY_LOCAL_UI_URL}" target="_blank" rel="noopener noreferrer" ` +
    `title="Manual cap override &amp; sanitized field diagnostics">Manual cap override &amp; diagnostics \u2197</a>`
  );
}

function resolveModelFreeQuota(
  view: WorkbuddySourceView,
  model: MergedWorkbuddyModel,
): FreeModelDailyQuota | undefined {
  const snap = view.v2;
  const modelsSnap = view.modelsSnap as
    | (WorkbuddyModelsSnapshot & { freeQuotas?: Record<string, FreeModelDailyQuota> })
    | null;
  return (
    model.freeQuota ||
    snap?.freeQuotas?.[model.id] ||
    snap?.models?.freeQuotas?.[model.id] ||
    modelsSnap?.freeQuotas?.[model.id] ||
    (snap?.quad as { freeQuotas?: Record<string, FreeModelDailyQuota> } | undefined)?.freeQuotas?.[
      model.id
    ]
  );
}

function freeQuotaCounterValue(q: FreeModelDailyQuota | undefined, unit: FreeQuotaUnit): number {
  if (!q) return 0;
  const n =
    unit === 'total_tokens'
      ? q.usedTotalTokens
      : unit === 'input_tokens'
        ? q.usedInputTokens
        : unit === 'cache_read_tokens'
          ? q.usedCacheReadTokens
          : unit === 'output_tokens'
            ? q.usedOutputTokens
            : unit === 'requests'
              ? q.usedRequests
              : q.usedBillableTokens;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0;
}

function formatResetHm(resetAt: string | undefined, resetTimezone?: string): string {
  return formatHudWorkbuddyResetTime(resetAt, resetTimezone, normalizeHudResetTimezone(resetTimezone, 'Asia/Shanghai'));
}

function resolveWorkbuddyFreeQuotaMode(
  model: MergedWorkbuddyModel,
  quota: FreeModelDailyQuota | undefined,
): 'server_exact' | 'learned_estimate' | 'uncalibrated' {
  if (quota?.mode) return quota.mode;
  if (model.freeQuotaMode) return model.freeQuotaMode;
  if (quota && typeof quota.serverRemaining === 'number' && Number.isFinite(quota.serverRemaining)) {
    return 'server_exact';
  }
  if (quota && (quota.manualCapOverride || quota.learnedCap)) return 'learned_estimate';
  return 'uncalibrated';
}

function renderWorkbuddyFreeQuotaSubRow(
  model: MergedWorkbuddyModel,
  quota: FreeModelDailyQuota | undefined,
  view: WorkbuddySourceView,
): string {
  const mode = resolveWorkbuddyFreeQuotaMode(model, quota);
  const sourceAttrs =
    ` data-agy-hub-source-id="${view.sourceId}"` +
    ` data-agy-hub-edition="${view.edition}"` +
    ` data-agy-hub-provider-id="${view.providerId}"`;
  if (quota?.exhaustedToday === true || model.exhaustedToday === true) {
    const resetAt = quota?.resetAt || model.resetAt;
    const quotaTz =
      (quota as { resetTimezone?: string } | undefined)?.resetTimezone ??
      (model as { resetTimezone?: string }).resetTimezone;
    const resetTimezone = normalizeHudResetTimezone(quotaTz, view.resetTimezone || 'Asia/Shanghai');
    return (
      `<div class="agy-hub-wb-fq-sub agy-hub-wb-fq-sub--exhausted" data-agy-free-quota-mode="${esc(mode)}" data-agy-free-quota-state="exhausted" data-agy-wb-reset-at="${esc(resetAt || '')}" data-agy-wb-reset-tz="${esc(resetTimezone)}"${sourceAttrs}>` +
      `<span class="agy-hub-wb-fq-status">Today's free quota used · resets at ${esc(formatResetHm(resetAt, resetTimezone))}</span>` +
      `<button type="button" class="agy-hub-btn agy-hub-btn--xs agy-hub-wb-fq-unlock" data-agy-hub-control="free-quota-reset-day" data-agy-hub-value="${esc(model.id)}"${sourceAttrs} title="Unlock today's free quota">↻ Unlock</button>` +
      `</div>`
    );
  }
  if (mode === 'server_exact' && quota) {
    const remaining = quota.serverRemaining;
    const limit = quota.serverLimit;
    const serverUnit = quota.serverUnit || quota.unit;
    let remainingPct: number | undefined;
    if (typeof remaining === 'number' && Number.isFinite(remaining)) {
      if (serverUnit === 'percent') {
        remainingPct = Math.round(remaining);
      } else if (typeof limit === 'number' && Number.isFinite(limit) && limit > 0) {
        remainingPct = Math.round((remaining / limit) * 100);
      }
    }
    const pct = remainingPct === undefined ? undefined : Math.max(0, Math.min(100, remainingPct));
    const pctText = pct === undefined ? '—' : `${pct}%`;
    let detail = '';
    if (typeof remaining === 'number' && Number.isFinite(remaining) && serverUnit !== 'percent') {
      if (typeof limit === 'number' && Number.isFinite(limit) && limit > 0) {
        detail = ` · ${formatTokens(remaining)} / ${formatTokens(limit)}`;
      } else {
        detail = ` · ${formatTokens(remaining)}`;
      }
    }
    return (
      `<div class="agy-hub-wb-fq-sub" data-agy-free-quota-mode="server_exact"${pct === undefined ? '' : ` data-agy-free-quota-pct="${pct}"`} title="Server exact quota">` +
      `<span class="agy-hub-wb-fq-bar agy-hub-wb-fq-bar--solid" aria-hidden="true"><span class="agy-hub-wb-fq-fill" style="width:${pct ?? 0}%"></span></span>` +
      `<span class="agy-hub-wb-fq-status">${esc(pctText)} left${esc(detail)}</span>` +
      `</div>`
    );
  }
  if (mode === 'learned_estimate' && quota) {
    const manual = quota.manualCapOverride;
    const learned = quota.learnedCap;
    const cap =
      manual && Number.isFinite(manual.value) && manual.value > 0
        ? { value: manual.value, unit: manual.unit, source: 'manual' as const }
        : learned && Number.isFinite(learned.value) && learned.value > 0
          ? { value: learned.value, unit: learned.unit, source: 'learned' as const }
          : undefined;
    if (cap) {
      const unit = cap.unit || quota.unit || 'billable_tokens';
      const used = freeQuotaCounterValue(quota, unit);
      const ratio = cap.value > 0 ? used / cap.value : 0;
      const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)));
      const threshold =
        typeof quota.softWarnRatio === 'number' && quota.softWarnRatio > 0
          ? quota.softWarnRatio
          : 0.85;
      const amber =
        ratio + 1e-9 >= threshold || quota.nearLimitWarned === true || model.nearLimitWarned === true;
      const sampleCount =
        quota.learnedCap?.sampleCount ??
        (Array.isArray(quota.recentSamples) ? quota.recentSamples.length : 0);
      const status = `Today ${formatTokens(used)} / est. ~${formatTokens(cap.value)}`;
      const tooltip =
        `${cap.source === 'manual' ? 'Manual cap override' : 'Learned estimate'} · ` +
        `~${formatTokens(cap.value)} ${unit.replace(/_/g, ' ')} from ${sampleCount} sample${sampleCount === 1 ? '' : 's'}`;
      return (
        `<div class="agy-hub-wb-fq-sub${amber ? ' agy-hub-wb-fq-sub--amber' : ''}" data-agy-free-quota-mode="learned_estimate" data-agy-free-quota-pct="${pct}"${amber ? ' data-agy-free-quota-warn="true"' : ''} title="${esc(tooltip)}">` +
        `<span class="agy-hub-wb-fq-bar agy-hub-wb-fq-bar--dashed${amber ? ' agy-hub-wb-fq-bar--amber' : ''}" aria-hidden="true"><span class="agy-hub-wb-fq-fill" style="width:${pct}%"></span></span>` +
        `<span class="agy-hub-wb-fq-status">${esc(status)}</span>` +
        `</div>`
      );
    }
  }
  const used =
    typeof quota?.usedBillableTokens === 'number' && Number.isFinite(quota.usedBillableTokens)
      ? quota.usedBillableTokens
      : typeof quota?.usedTotalTokens === 'number' && Number.isFinite(quota.usedTotalTokens)
        ? quota.usedTotalTokens
        : 0;
  return (
    `<div class="agy-hub-wb-fq-sub agy-hub-wb-fq-sub--uncalibrated" data-agy-free-quota-mode="uncalibrated">` +
    `<span class="agy-hub-wb-fq-status">Today used ${esc(formatTokens(used))} · limit pending first-hit calibration</span>` +
    `</div>`
  );
}

function renderWorkbuddyModelPicker(
  deps: WorkbuddyCardDeps,
  view: WorkbuddySourceView,
  fallbackSelected: string,
): string {
  const icons = iconMap(deps);
  const modelsSnap = view.modelsSnap;
  const modelSyncSource = modelsSnap?.syncSource ?? 'preset';
  const modelIsStale = modelsSnap?.stale === true;
  const models: MergedWorkbuddyModel[] = modelsSnap?.models ?? [];
  const selectedId = modelsSnap?.selectedModelId || fallbackSelected || view.selectedModel || models[0]?.id || '';
  const selectedModel = models.find((m) => m.id === selectedId) ?? models[0];
  const open = deps.wbModelDropdownOpen === true;
  const editingId = deps.wbEditingModelId ?? null;
  const sourceAttrs =
    ` data-agy-hub-source-id="${view.sourceId}"` +
    ` data-agy-hub-edition="${view.edition}"` +
    ` data-agy-hub-provider-id="${view.providerId}"`;

  const triggerContent = selectedModel
    ? renderIconSlot(selectedModel.iconKey || 'workbuddy', selectedModel.label, icons, undefined, 'agy-hub-icon-slot--xs') +
      `<span class="agy-hub-wb-model-label">${esc(selectedModel.label)}</span>` +
      renderWorkbuddyBadge(selectedModel) +
      `<span class="agy-hub-wb-mult">${esc(`${selectedModel.multiplier.toFixed(2)}x`)}</span>`
    : `<span class="agy-hub-wb-model-label">${esc(selectedId || 'Select model')}</span>`;

  const rows = models
    .map((m) => {
      const isSelected = m.id === selectedId;
      const isEditing = editingId === m.id;
      const quota = resolveModelFreeQuota(view, m);
      const exhausted = m.exhaustedToday === true || quota?.exhaustedToday === true;
      const quotaMode = resolveWorkbuddyFreeQuotaMode(m, quota);
      const isFreeRow = m.badge === 'free_now' || m.multiplier === 0;
      const freeSub = isFreeRow ? renderWorkbuddyFreeQuotaSubRow(m, quota, view) : '';
      const freeAttrs = isFreeRow
        ? ` data-agy-free-quota-mode="${esc(quotaMode)}"` +
          (exhausted ? ' data-agy-free-quota-state="exhausted"' : '')
        : '';
      const multPart = isEditing
        ? `<input class="agy-hub-input agy-hub-wb-mult-input" type="number" min="0" step="0.01" data-agy-hub-input="wb-mult-edit" value="${esc(String(m.multiplier))}" />` +
          `<button type="button" class="agy-hub-btn agy-hub-btn--xs" data-agy-hub-control="wb-save-mult" data-agy-hub-value="${esc(m.id)}"${sourceAttrs}>Save</button>`
        : `<span class="agy-hub-wb-mult">${esc(`${m.multiplier.toFixed(2)}x`)}</span>` +
          `<button type="button" class="agy-hub-wb-edit-btn" data-agy-hub-control="wb-edit-mult" data-agy-hub-value="${esc(m.id)}"${sourceAttrs} title="Edit multiplier">\u270e</button>`;
      return (
        `<div class="agy-hub-wb-model-row${isSelected ? ' agy-hub-wb-model-row--selected' : ''}${exhausted ? ' agy-hub-wb-model-row--exhausted' : ''}" data-agy-wb-model-id="${esc(m.id)}"${sourceAttrs}${freeAttrs}>` +
        `<div class="agy-hub-wb-model-main">` +
        `<button type="button" class="agy-hub-wb-model-pick" data-agy-hub-control="wb-models-select" data-agy-hub-value="${esc(m.id)}"${sourceAttrs}>` +
        renderIconSlot(m.iconKey || 'workbuddy', m.label, icons, undefined, 'agy-hub-icon-slot--xs') +
        `<span class="agy-hub-wb-model-label">${esc(m.label)}</span>` +
        renderWorkbuddyBadge(m) +
        `</button>` +
        `<span class="agy-hub-wb-model-right">` +
        multPart +
        (isSelected ? `<span class="agy-hub-wb-check" aria-label="Selected">\u2713</span>` : `<span class="agy-hub-wb-check-spacer"></span>`) +
        `</span>` +
        `</div>` +
        freeSub +
        `</div>`
      );
    })
    .join('');

  return (
    `<div class="agy-hub-wb-picker"${sourceAttrs}>` +
    `<div class="agy-hub-wb-picker-head">` +
    `<button type="button" class="agy-hub-wb-picker-trigger" data-agy-hub-control="wb-picker-toggle" aria-expanded="${open ? 'true' : 'false'}"${sourceAttrs}>` +
    triggerContent +
    `<span class="agy-hub-wb-caret">${open ? '\u25b4' : '\u25be'}</span>` +
    `</button>` +
    (modelIsStale
      ? `<span class="agy-hub-wb-models-stale" data-wb-models-stale="true" title="Model list may be out of date">Stale</span>`
      : '') +
    `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="wb-models-refresh" data-source="${esc(modelSyncSource)}" data-stale="${modelIsStale ? 'true' : 'false'}" title="Refresh WorkBuddy models"${sourceAttrs}>\u21bb Refresh</button>` +
    `</div>` +
    (open && rows
      ? `<div class="agy-hub-wb-dropdown agy-hub-wb-dropdown--open" role="listbox">${rows}</div>`
      : '') +
    `</div>`
  );
}

/**
 * Unified segmented pill CN/Global region switch for dual-region CLI providers
 * (mirrors `renderWorkbuddySourceSwitch` styling and sits at the top of the scrollable body).
 */
export function renderCliRegionSwitch(
  family: string,
  activeProviderId: string,
  cnId = `${family}-cn`,
  globalId = `${family}-global`,
): string {
  const isCn = activeProviderId === cnId;
  const title = `${family.charAt(0).toUpperCase()}${family.slice(1)} Region`;
  return (
    `<div class="agy-hub-wb-switch" role="group" aria-label="${esc(title)}" data-agy-region-switch="${esc(family)}" data-agy-region-active="${isCn ? 'cn' : 'global'}" style="margin:2px 0 4px;padding:2px;min-height:28px;">` +
    `<span class="agy-hub-wb-switch-thumb" style="transform:translateX(${isCn ? '0' : '100%'});z-index:0;pointer-events:none;" aria-hidden="true"></span>` +
    `<button type="button" class="agy-hub-wb-switch-opt${isCn ? ' agy-hub-active' : ''}" style="position:relative;z-index:1;padding:4px 8px;line-height:1.2;" ` +
    `data-agy-hub-control="select-provider" data-agy-hub-value="${esc(cnId)}" aria-pressed="${isCn ? 'true' : 'false'}">CN Edition</button>` +
    `<button type="button" class="agy-hub-wb-switch-opt${!isCn ? ' agy-hub-active' : ''}" style="position:relative;z-index:1;padding:4px 8px;line-height:1.2;" ` +
    `data-agy-hub-control="select-provider" data-agy-hub-value="${esc(globalId)}" aria-pressed="${!isCn ? 'true' : 'false'}">Global Edition</button>` +
    `</div>`
  );
}

/** Detect if a CLI provider belongs to a dual-region (CN + Global/INTL) pair. */
function resolveDualRegionCliPair(
  providerId: string,
  providers: readonly VisibleProviderSummary[],
): { family: string; cnId: string; globalId: string } | null {
  const lower = providerId.toLowerCase();
  if (lower === 'trae') {
    return { family: 'trae', cnId: 'trae-cn', globalId: 'trae-global' };
  }
  if (lower === 'qoder') {
    return { family: 'qoder', cnId: 'qoder-cn', globalId: 'qoder-global' };
  }
  const m = /^([a-z0-9_]+)-(cn|global|intl)$/i.exec(providerId);
  if (!m) return null;
  const family = m[1].toLowerCase();
  const cnId = `${family}-cn`;
  const hasIntl = family !== 'trae' && providers.some((p) => p.id === `${family}-intl`);
  const globalId = hasIntl ? `${family}-intl` : `${family}-global`;
  const hasCn = providers.some((p) => p.id === cnId) || providerId === cnId;
  const hasGlobal = providers.some((p) => p.id === globalId) || providerId === globalId;
  if (hasCn && hasGlobal) return { family, cnId, globalId };
  if (family === 'qoder') return { family, cnId: 'qoder-cn', globalId: 'qoder-global' };
  if (family === 'trae') return { family, cnId: 'trae-cn', globalId: 'trae-global' };
  return null;
}

function renderCliAccountCard(deps: ProviderCardDeps, provider: VisibleProviderSummary): string {
  const family = provider.id.replace(/-(cn|global|intl)$/i, '');
  const accounts = deps.snapshot?.providerAccounts?.[provider.id] ?? [];
  const activeAcc = accounts.find((a) => a.active) ?? accounts[0];
  const accountOptions = accounts
    .map(
      (a) =>
        `<option value="${esc(a.accountKey)}"${a.active ? ' selected' : ''}>${esc(a.label || a.accountId)}</option>`,
    )
    .join('');
  const regionLabel = provider.id.endsWith('-cn')
    ? 'CN'
    : provider.id.endsWith('-global') || provider.id.endsWith('-intl')
      ? 'Global'
      : 'CLI';
  return (
    `<div class="agy-hub-card agy-hub-qt-card" data-agy-qt-family="${esc(family)}" data-agy-qt-provider="${esc(provider.id)}">` +
    `<div class="agy-hub-ctrl-row">` +
    `<span class="agy-hub-ctrl-label">${esc(provider.label || provider.id)} · ${regionLabel}</span>` +
    `<span class="agy-hub-muted">${esc(activeAcc ? activeAcc.label || activeAcc.accountId : 'local default')}</span>` +
    `</div>` +
    (accounts.length > 0
      ? `<label class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Account</span>` +
        `<select class="agy-hub-select" data-agy-hub-control="provider-account-select" data-agy-hub-provider="${esc(provider.id)}">${accountOptions}</select></label>`
      : '') +
    `<div class="agy-hub-price-actions">` +
    `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="provider-import-local" data-agy-hub-value="${esc(provider.id)}">Import Local Login</button>` +
    `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="provider-checkin" data-agy-hub-value="${esc(provider.id)}">Daily Check-in</button>` +
    `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="provider-fetch-models" data-agy-hub-value="${esc(provider.id)}">Refresh Models</button>` +
    `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="provider-cli-probe" data-agy-hub-value="${esc(provider.id)}">Probe CLI</button>` +
    `</div>` +
    `</div>`
  );
}

/** Generic single-provider card (API / CLI / relay / local). */
export function renderAgyOfficialCard(deps: WorkbuddyCardDeps): string {
  const provider = findProvider(deps, 'agy_official');
  const agyState = (deps.snapshot?.state as unknown as {
    agyOfficial?: {
      enabled?: boolean;
      selectionMode?: 'auto_highest' | 'pinned';
      pinnedModelSlug?: string;
      maxInputTokens?: number;
      maxPerSession?: number;
      maxPerDay?: number;
      resolvedPreviewModel?: string;
      discoveredModels?: Array<{ slug: string; displayName?: string }>;
      activeGrant?: { grantId: string; userAuthorizationQuote: string } | null;
      accountParity?: {
        ok: boolean;
        locked: boolean;
        lockedReason: string | null;
        lastVerifiedAccountMasked?: string;
        lastCheck?: { ok: boolean; code: string; detail?: string } | null;
      };
    };
  })?.agyOfficial;
  const enabled = agyState?.enabled === true;
  const selectionMode = agyState?.selectionMode === 'pinned' ? 'pinned' : 'auto_highest';
  const discovered = Array.isArray(agyState?.discoveredModels) ? agyState.discoveredModels : [];
  const maxInputTokens = agyState?.maxInputTokens ?? 3000;
  const maxPerSession = agyState?.maxPerSession ?? 2;
  const maxPerDay = agyState?.maxPerDay ?? 5;
  const previewModel = agyState?.resolvedPreviewModel || (discovered[0]?.slug ?? 'Dynamic (refresh to discover)');
  const optionsHtml = [
    `<option value=""${selectionMode === 'auto_highest' ? ' selected' : ''}>Auto Highest Official Model (Dynamic)</option>`,
    ...discovered.map((m) => {
      const sel = selectionMode === 'pinned' && agyState?.pinnedModelSlug === m.slug ? ' selected' : '';
      const label = esc(m.displayName ? `${m.displayName} (${m.slug})` : m.slug);
      return `<option value="${esc(m.slug)}"${sel}>${label}</option>`;
    }),
  ].join('');
  const icons = iconMap(deps);
  const emergencyStop = Boolean((agyState as { emergencyStop?: boolean } | undefined)?.emergencyStop);
  const active = enabled && !emergencyStop;
  const pinned = (deps.snapshot?.state?.ui?.pinnedSlots || []).includes('agy_official');
  const badgeText = emergencyStop ? 'Emergency Stopped' : active ? 'ON · Low-End Native Active' : 'Disabled · Saving Quota';
  const badgeClass = active ? 'agy-hub-badge agy-hub-badge--active-red' : 'agy-hub-badge';
  const grantBanner = agyState?.activeGrant
    ? `<div class="agy-hub-banner agy-hub-banner--warn"><span>Active Verbal Grant (<code>${esc(agyState.activeGrant.grantId)}</code>)</span><button type="button" class="agy-hub-btn agy-hub-btn--xs" data-agy-hub-control="agy-official-revoke">Revoke</button></div>`
    : '';
  const stopBanner = emergencyStop
    ? `<div class="agy-hub-banner agy-hub-banner--warn"><span>Emergency Stop active — calls paused.</span><button type="button" class="agy-hub-btn agy-hub-btn--xs" data-agy-hub-control="agy-official-clear-emergency-stop">Resume</button></div>`
    : '';
  const parity = agyState?.accountParity;
  const parityBanner = parity
    ? parity.locked || !parity.ok
      ? `<div class="agy-hub-banner agy-hub-banner--warn"><span>Account Parity: <code>${esc(parity.lockedReason || parity.lastCheck?.code || 'UNVERIFIED')}</code> — fail-closed, CLI calls blocked.${parity.lastVerifiedAccountMasked ? ` Last verified: <code>${esc(parity.lastVerifiedAccountMasked)}</code>.` : ''}</span></div>`
      : `<div class="agy-hub-banner agy-hub-banner--readonly" style="margin:8px 0;"><span>Account Parity: <code>PARITY_OK</code>${parity.lastVerifiedAccountMasked ? ` · App = CLI <code>${esc(parity.lastVerifiedAccountMasked)}</code>` : ''}</span></div>`
    : '';
  const pinBtn = `<button type="button" class="agy-hub-btn agy-hub-btn--sm${pinned ? ' agy-hub-active' : ''}" data-agy-hub-control="pin" data-agy-hub-value="agy_official" aria-pressed="${pinned ? 'true' : 'false'}">${pinned ? 'Pinned' : 'Pin'}</button>`;
  return (
    `<div class="agy-hub-panel-head">` +
    `<div class="agy-hub-provider-title-row">` +
    renderIconSlot('agy_official', 'Agy Official', icons, undefined, 'agy-hub-icon-slot--sm') +
    `<div class="agy-hub-panel-title agy-hub-provider-name">${esc(provider?.label || 'Agy Official')}</div>` +
    `<span class="agy-hub-head-spacer"></span><span class="${badgeClass}">${badgeText}</span></div>` +
    `<div class="agy-hub-provider-type-row"><span class="agy-hub-cat-pill agy-hub-cat-pill--native">Native</span>` +
    `<span class="agy-hub-panel-sub">Official native path · Zero token extraction</span>` +
    `<span class="agy-hub-head-spacer"></span>${pinBtn}</div></div>` +
    `<div class="agy-hub-panel-body agy-hub-card-stack">${grantBanner}${stopBanner}${parityBanner}` +
    `<div class="agy-hub-card agy-hub-native-hero${active ? ' agy-hub-native-hero--active' : ''}">` +
    `<div class="agy-hub-row"><span>${active ? '<span class="agy-hub-dot-live" aria-hidden="true"></span>' : ''}<strong>Low-End Official Proxy</strong></span>` +
    `<button type="button" class="agy-hub-btn agy-hub-btn--sm${active ? ' agy-hub-btn--active-red' : ''}" data-agy-hub-control="agy-official-toggle" data-agy-hub-value="${enabled ? 'false' : 'true'}" aria-pressed="${enabled ? 'true' : 'false'}">${active ? 'ON · Active (Click to Disable)' : 'OFF · Click to Enable'}</button></div>` +
    `<div class="agy-hub-chip-row"><span class="agy-hub-pill agy-hub-pill--sub">Helium / flash_lite</span><span class="agy-hub-pill agy-hub-pill--sub">flash</span><span class="agy-hub-pill agy-hub-pill--sub">Excluded from auto</span></div>` +
    `<div class="agy-hub-note">Default OFF — manually turn ON (button turns red) to proxy low-end official models.</div></div>` +
    `<div class="agy-hub-card"><div class="agy-hub-row"><strong>High-End Advisor Slot (Dynamic)</strong>` +
    `<button type="button" class="agy-hub-btn agy-hub-btn--xs" data-agy-hub-control="agy-official-refresh">Refresh Models</button></div>` +
    `<div class="agy-hub-banner agy-hub-banner--readonly" style="margin:8px 0;">Read-Only Advisor · Direct code edits FORBIDDEN (Carbon / pro). Unlocks only on user verbal auth or genuine loop deadlock.</div>` +
    `<select class="agy-hub-select" data-agy-hub-control="agy-official-model-select">${optionsHtml}</select>` +
    `<div class="agy-hub-note">Resolved target: <code>${esc(previewModel)}</code> (no hardcoded codenames).</div></div>` +
    `<div class="agy-hub-card"><div class="agy-hub-card-title">Quota Guardrails &amp; Connection</div>` +
    `<div class="agy-hub-kpi-grid">` +
    `<div class="agy-hub-kpi-cell"><span class="agy-hub-kpi-label">Input Budget</span><span class="agy-hub-kpi-val">&le; ${maxInputTokens} tok</span></div>` +
    `<div class="agy-hub-kpi-cell"><span class="agy-hub-kpi-label">Concurrency</span><span class="agy-hub-kpi-val">1 (Serial)</span></div>` +
    `<div class="agy-hub-kpi-cell"><span class="agy-hub-kpi-label">Quota Cap</span><span class="agy-hub-kpi-val">${maxPerSession}/sess · ${maxPerDay}/day</span></div></div>` +
    `<div class="agy-hub-conn-actions">${renderTestConnectionBtn('agy_official')}` +
    `<button type="button" class="agy-hub-btn agy-hub-btn--sm agy-hub-btn--danger" data-agy-hub-control="agy-official-emergency-stop">Emergency Stop</button></div>` +
    renderTestConnectionFeedback(deps, 'agy_official') + `</div></div>`
  );
}

export function renderCapabilityCard(deps: WorkbuddyCardDeps, taskDrawerHtml?: string): string {
  if (deps.selectedProviderId === 'overview') {
    return (
      renderOverviewHeader(deps) +
      `<div class="agy-hub-panel-body">` +
      renderOverviewPanel(deps) +
      `</div>`
    );
  }
  if (deps.selectedProviderId === 'deepseek') return renderDeepseekCard(deps);
  if (deps.selectedProviderId === 'agy_official') return renderAgyOfficialCard(deps);

  const selectedId = deps.selectedProviderId;
  const isWbSelection = isWorkbuddyProviderId(selectedId);
  const wbSelectionView = isWbSelection ? resolveWorkbuddySourceView(deps, selectedId) : null;
  let provider: VisibleProviderSummary | null = null;
  if (isWbSelection && wbSelectionView) {
    const exactProvider = (deps.snapshot?.providers || []).find((p) => p.id === selectedId) || null;
    if (exactProvider) {
      provider = exactProvider;
    } else {
      const aliasProvider = findProvider(deps, selectedId);
      const fallbackModels: ProviderModelSpec[] = aliasProvider?.models?.length
        ? aliasProvider.models
        : (wbSelectionView.modelsSnap?.models || []).map((m) => ({
            id: m.id,
            // WorkbuddyModelsSnapshot carries no context windows; use the
            // default WorkBuddy window from hub config.
            context_window: 200_000,
            is_free: m.badge === 'free_now' || m.multiplier === 0,
          }));
      provider = {
        ...(aliasProvider || {}),
        id: selectedId,
        label: wbSelectionView.label || aliasProvider?.label || labelForHudWorkbuddySource(wbSelectionView.sourceId),
        driver: 'cli_subagent',
        quota_driver: 'oauth_credits',
        configured: aliasProvider ? aliasProvider.configured : true,
        models: fallbackModels,
        thinkingKinds: aliasProvider?.thinkingKinds ?? 'none',
        category: aliasProvider?.category ?? 'cli',
        hasApiKey: false,
        workbuddySource: wbSelectionView.edition,
        resetTimezone: wbSelectionView.resetTimezone,
      };
    }
  } else {
    provider = findProvider(deps, selectedId);
  }
  if (!provider) {
    return `<div class="agy-hub-card"><div class="agy-hub-empty">Provider not found</div></div>`;
  }
  if (isProviderCheckinId(provider.id) || (provider.driver === 'cli_subagent' && !isWbSelection && !isWorkbuddyProviderId(provider.id))) {
    const dual = resolveDualRegionCliPair(provider.id, deps.snapshot?.providers || []);
    const cliDrawer =
      taskDrawerHtml !== undefined
        ? taskDrawerHtml
        : deps.taskDrawerHtml !== undefined
          ? deps.taskDrawerHtml
          : deps.snapshot
            ? renderTaskDrawer(deps.snapshot, deps.now, provider.id)
            : '';
    const cliQuota = deps.snapshot?.state?.quotas?.[provider.id];
    const checkinRec = deps.snapshot?.providerCheckins?.[provider.id];
    const checkinQuota = checkinRec?.quota;
    let cliQuotaValue = '—';
    let cliQuotaSub = 'Quota / Balance';
    if (checkinQuota && typeof checkinQuota.remaining === 'number') {
      cliQuotaValue =
        typeof checkinQuota.total === 'number' && checkinQuota.total > 0
          ? `${checkinQuota.remaining} / ${checkinQuota.total}`
          : String(checkinQuota.remaining);
      if (checkinQuota.planName) cliQuotaSub = checkinQuota.planName;
    } else if (typeof cliQuota?.balance === 'number') {
      cliQuotaValue = `${currencySymbol(cliQuota.currency)}${cliQuota.balance.toFixed(2)}`;
    } else if (cliQuota?.freeQuota && typeof (cliQuota.freeQuota as unknown as { remaining?: unknown }).remaining === 'number') {
      const fq = cliQuota.freeQuota as unknown as { remaining: number; total?: number; unit?: string };
      cliQuotaValue =
        typeof fq.total === 'number' && fq.total > 0
          ? `${fq.remaining} / ${fq.total} ${fq.unit || 'credits'}`
          : `${fq.remaining} ${fq.unit || 'credits'}`;
    }
    const accounts = deps.snapshot?.providerAccounts?.[provider.id] ?? [];
    const activeAcc = accounts.find((a) => a.active) ?? accounts[0];
    const accountName = activeAcc ? activeAcc.label || activeAcc.accountId : 'local default';
    const settings = deps.snapshot?.state?.providerSettings?.[provider.id] || {};
    const selectedModel = settings.selectedModel || provider.models?.[0]?.id || '';
    const thinking = settings.thinkingLevel || 'off';
    const checkinStatus = checkinRec?.running === true ? 'running' : checkinRec?.status;
    const checkinStatusText =
      checkinStatus === 'running'
        ? 'Checking in…'
        : checkinStatus === 'signed' || checkinStatus === 'already_signed' || checkinStatus === 'checked_in'
          ? 'Checked in today'
          : checkinStatus === 'auth_required'
            ? 'Sign-in required'
            : checkinStatus === 'retry_waiting'
              ? 'Retry pending'
              : checkinStatus === 'unsupported'
                ? 'Not supported'
                : checkinStatus === 'fatal' || checkinStatus === 'error'
                  ? 'Check-in error'
                  : 'Not checked in today';
    const cliReady = provider.configured === true;
    const healthDotCls = cliReady ? 'agy-hub-dot--ok' : 'agy-hub-dot--warn';
    const cliStats = deps.snapshot?.providerStats?.[provider.id];
    const todayTokensText = cliStats ? formatTokens(cliStats.todayTokens ?? 0) : '0';
    const accountOptions = accounts
      .map(
        (a) =>
          `<option value="${esc(a.accountKey)}"${a.active ? ' selected' : ''}>${esc(a.label || a.accountId)}</option>`,
      )
      .join('');
    const checkinDetailCard = isProviderCheckinId(provider.id)
      ? renderProviderCheckinCard(provider.id, deps.snapshot, deps.now, { actions: false, accounts: false })
      : '';
    // Exact WorkBuddy UI template (.agy-hub-wb-card + .agy-hub-wb-quad-bar/.agy-hub-wb-quad-item + .agy-hub-ctrl-grid + .agy-hub-hero-pills)
    const unifiedCliCard =
      `<div class="agy-hub-card agy-hub-wb-card" data-agy-cli-quota-hero="true" data-agy-wb-template-cli="${esc(provider.id)}">` +
      `<div class="agy-hub-wb-quad-bar">` +
      `<div class="agy-hub-wb-quad-item" data-agy-wb-quad="credits">` +
      `<span class="agy-hub-wb-quad-lbl">Quota / Balance</span>` +
      `<span class="agy-hub-wb-quad-val agy-hub-tabular">${esc(cliQuotaValue)}</span>` +
      `<span class="agy-hub-wb-quad-sub">${esc(cliQuotaSub)}</span>` +
      `</div>` +
      `<div class="agy-hub-wb-quad-item">` +
      `<span class="agy-hub-wb-quad-lbl">Today Tokens</span>` +
      `<span class="agy-hub-wb-quad-val agy-hub-tabular">${esc(todayTokensText)}</span>` +
      `<span class="agy-hub-wb-quad-sub">${esc(provider.quota_driver || 'cli')}</span>` +
      `</div>` +
      `<div class="agy-hub-wb-quad-item">` +
      `<span class="agy-hub-wb-quad-lbl">Check-in</span>` +
      `<span class="agy-hub-wb-quad-val">${esc(checkinStatusText)}</span>` +
      `<span class="agy-hub-wb-quad-actions">` +
      `<button type="button" class="agy-hub-btn agy-hub-btn--xs" data-agy-hub-control="provider-checkin" data-agy-hub-value="${esc(provider.id)}">Check in now</button>` +
      `<button type="button" class="agy-hub-btn agy-hub-btn--xs" data-agy-hub-control="provider-checkin-refresh" data-agy-hub-value="${esc(provider.id)}">Refresh quota</button>` +
      `</span>` +
      `</div>` +
      `<div class="agy-hub-wb-quad-item" data-agy-wb-quad="health">` +
      `<span class="agy-hub-wb-quad-lbl">Health</span>` +
      `<span class="agy-hub-wb-quad-val"><span class="agy-hub-dot ${healthDotCls}" aria-hidden="true"></span> ${cliReady ? 'ready' : 'missing'}</span>` +
      `<span class="agy-hub-wb-quad-sub">${esc(accountName)}</span>` +
      `<button type="button" class="agy-hub-btn agy-hub-btn--xs" data-agy-hub-control="provider-import-local" data-agy-hub-value="${esc(provider.id)}">Import local login</button>` +
      `<button type="button" class="agy-hub-btn agy-hub-btn--xs" data-agy-hub-control="provider-cli-probe" data-agy-hub-value="${esc(provider.id)}">Probe CLI</button>` +
      `</div>` +
      `</div>` +
      checkinDetailCard +
      `<div class="agy-hub-ctrl-grid" style="margin-top:8px;align-items:end;">` +
      `<label class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Model (Provider Only)</span>` +
      renderModelSelect(provider, selectedModel, 'provider-model') +
      `</label>` +
      `<label class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Thinking</span>` +
      renderThinkingSelect(provider, thinking, 'provider-thinking') +
      `</label>` +
      `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="provider-fetch-models" data-agy-hub-value="${esc(provider.id)}" title="Refresh models">\u21bb Refresh</button>` +
      `</div>` +
      `<div class="agy-hub-hero-pills">` +
      `<span class="agy-hub-pill agy-hub-pill--sub agy-hub-wb-cli-pill" data-agy-wb-cli="${cliReady ? 'ready' : 'missing'}">${cliReady ? 'CLI Ready' : 'CLI Missing'}</span>` +
      `<span class="agy-hub-pill agy-hub-pill--sub agy-hub-wb-source-pill">Source: ${esc(provider.quota_driver || 'cli')}</span>` +
      `</div>` +
      (accounts.length > 0
        ? `<label class="agy-hub-ctrl-field" style="margin-top:6px;"><span class="agy-hub-ctrl-label">Account</span>` +
          `<select class="agy-hub-select" data-agy-hub-control="provider-account-select" data-agy-hub-provider="${esc(provider.id)}">${accountOptions}</select></label>`
        : '') +
      `</div>`;
    return (
      renderProviderHeader(deps, provider) +
      `<div class="agy-hub-panel-body" data-agy-cli-template="true">` +
      (dual ? renderCliRegionSwitch(dual.family, provider.id, dual.cnId, dual.globalId) : '') +
      renderDisabledBanner(deps, provider.id) +
      unifiedCliCard +
      renderProviderMetricsCard(deps, provider) +
      cliDrawer +
      renderConnectionCard(deps, provider) +
      `</div>`
    );
  }
  const isWorkbuddy = isWbSelection || isWorkbuddyProviderId(provider.id);
  const wbView = isWorkbuddy
    ? wbSelectionView ?? resolveWorkbuddySourceView(deps, provider.id)
    : null;
  const drawer =
    taskDrawerHtml !== undefined
      ? taskDrawerHtml
      : deps.taskDrawerHtml !== undefined
        ? deps.taskDrawerHtml
        : deps.snapshot && (deps.snapshot.state?.tasks?.length ?? 0) > 0
          ? renderTaskDrawer(deps.snapshot, deps.now, wbView ? wbView.sourceId : provider.id)
          : '';
  const wb = wbView?.sourceState;
  const wbQuota = wbView?.quota;
  const wbCliReady = wbView?.cliReady ?? false;
  const wbSource = wbView?.quotaSource ?? 'unconfigured';
  const wbReconcileValue =
    typeof wbQuota?.balance === 'number'
      ? String(wbQuota.balance)
      : wb?.officialCredits !== null && wb?.officialCredits !== undefined
        ? String(wb.officialCredits)
        : '';
  const wbSourceId = wbView?.sourceId ?? WORKBUDDY_SOURCE_CN;
  const wbEdition = wbView?.edition ?? 'cn';
  const wbSourceAttrs =
    ` data-agy-hub-source-id="${wbSourceId}"` +
    ` data-agy-hub-edition="${wbEdition}"` +
    ` data-agy-hub-provider-id="${provider.id}"`;
  const wbModelOptions = (() => {
    const items: Array<{ id: string; isFree?: boolean }> = (provider.models || []).map((m) => ({
      id: m.id,
      isFree: m.is_free,
    }));
    for (const m of wbView?.modelsSnap?.models || []) {
      if (!items.some((item) => item.id === m.id)) {
        items.push({ id: m.id, isFree: m.badge === 'free_now' || m.multiplier === 0 });
      }
    }
    const selected = wbView?.selectedModel || wb?.selectedModel || '';
    if (selected && !items.some((item) => item.id === selected)) {
      items.push({ id: selected, isFree: false });
    }
    return items;
  })();
  const wbSelectedModel = wbView?.selectedModel || wb?.selectedModel || wbModelOptions[0]?.id || '';

  const wbExtras = isWorkbuddy && wbView && wb
    ? `<div class="agy-hub-card agy-hub-wb-card"${wbSourceAttrs}>` +
      renderWorkbuddyQuadBar(wbView) +
      renderWorkbuddyModelPicker(deps, wbView, wbSelectedModel) +
      `<div class="agy-hub-hero-pills">` +
      `<span class="agy-hub-pill agy-hub-pill--sub agy-hub-wb-cli-pill" data-agy-wb-cli="${wbCliReady ? 'ready' : 'missing'}"${wbSourceAttrs}>${wbCliReady ? 'CLI Ready' : 'CLI Missing'}</span>` +
      `<span class="agy-hub-pill agy-hub-pill--sub agy-hub-wb-source-pill"${wbSourceAttrs}>Source: ${esc(wbSource)}</span>` +
      `</div>` +
      `<div class="agy-hub-ctrl-grid">` +
      `<label class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Auto Switch</span>` +
      `<select class="agy-hub-select" data-agy-hub-control="wb-auto" data-agy-hub-value="${esc(provider.id)}"${wbSourceAttrs}>` +
      `<option value="true"${wb.allowAutoModelSwitch ? ' selected' : ''}>on</option>` +
      `<option value="false"${!wb.allowAutoModelSwitch ? ' selected' : ''}>off</option>` +
      `</select></label>` +
      `<label class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Max Turns</span>` +
      `<input class="agy-hub-input" type="number" min="1" max="100" data-agy-hub-control="wb-max-turns"${wbSourceAttrs} value="${esc(String(wb.maxTurns))}" /></label>` +
      `<label class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Credit Fuse</span>` +
      `<input class="agy-hub-input" type="number" min="0" data-agy-hub-control="wb-credits"${wbSourceAttrs} value="${esc(String(wb.creditFuseLimit))}" /></label>` +
      `</div>` +
      `<div class="agy-hub-ctrl-grid agy-hub-wb-reconcile"${wbSourceAttrs}>` +
      `<label class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Reconcile Credits</span>` +
      `<input class="agy-hub-input" type="number" min="0" step="any" placeholder="Remaining credits" data-agy-hub-input="wb-reconcile-credits" data-agy-hub-source-id="${wbSourceId}" data-agy-hub-edition="${wbEdition}" value="${esc(wbReconcileValue)}" /></label>` +
      `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="wb-reconcile"${wbSourceAttrs}>Reconcile</button>` +
      `</div>` +
      `</div>`
    : '';

  let wbLoginStatus = deps.wbLoginStatus ?? null;
  let wbLoginStatusKind = deps.wbLoginStatusKind || null;
  if (isWorkbuddy && wbView) {
    const bySource = deps.wbLoginStatusBySource;
    if (bySource && Object.prototype.hasOwnProperty.call(bySource, wbView.sourceId)) {
      const entry = bySource[wbView.sourceId];
      wbLoginStatus = entry?.text ?? null;
      wbLoginStatusKind = entry?.kind ?? null;
    } else if (bySource) {
      wbLoginStatus = null;
      wbLoginStatusKind = null;
    } else if (wbView.sourceId !== WORKBUDDY_SOURCE_CN) {
      wbLoginStatus = null;
      wbLoginStatusKind = null;
    }
  }
  const wbLoginStatusClass =
    wbLoginStatusKind === 'success'
      ? 'agy-hub-wb-login-status agy-hub-wb-login-status--success'
      : wbLoginStatusKind === 'error'
        ? 'agy-hub-wb-login-status agy-hub-wb-login-status--error'
        : 'agy-hub-wb-login-status';
  const wbLoginStatusAttr =
    wbLoginStatusKind === 'success'
      ? 'success'
      : wbLoginStatusKind === 'error'
        ? 'error'
        : 'active';
  const wbLoginStatusBanner =
    isWorkbuddy && wbLoginStatus
      ? `<div class="${wbLoginStatusClass}" role="status" aria-live="polite" data-agy-wb-login-status="${wbLoginStatusAttr}" data-agy-hub-source-id="${wbSourceId}">${esc(wbLoginStatus)}</div>`
      : '';

  const isIdeWorker = provider.id === 'trae_local' || provider.driver === 'ide';
  const fallbackDual = !isWorkbuddy && !isIdeWorker ? resolveDualRegionCliPair(provider.id, deps.snapshot?.providers || []) : null;
  return (
    renderProviderHeader(deps, provider) +
    `<div class="agy-hub-panel-body"${isWorkbuddy ? ' data-agy-cli-template="true"' : ''}>` +
    (isWorkbuddy && wbView ? renderWorkbuddySourceSwitch(wbView.sourceId) : '') +
    (fallbackDual ? renderCliRegionSwitch(fallbackDual.family, provider.id, fallbackDual.cnId, fallbackDual.globalId) : '') +
    wbLoginStatusBanner +
    renderDisabledBanner(deps, provider.id) +
    (isIdeWorker ? renderTraeWorkerPanel(deps as unknown as ProviderCardDeps) : '') +
    (isWorkbuddy || isIdeWorker ? '' : renderControlCard(deps, provider)) +
    (isWorkbuddy || isIdeWorker ? '' : renderProviderPricingCard(deps, provider)) +
    wbExtras +
    (isWorkbuddy ? `<div class="agy-hub-wb-ui-row">${renderWorkbuddyUiLink()}</div>` : '') +
    (isWorkbuddy || isIdeWorker ? '' : renderBalanceHero(deps, provider)) +
    renderProviderMetricsCard(deps, provider) +
    drawer +
    (isIdeWorker ? '' : renderConnectionCard(deps, provider)) +
    `</div>` +
    (isWorkbuddy ? renderWorkbuddyLoginModal(deps, wbView ?? undefined) : '')
  );
}

/** Selected-model pricing summary + manual price editor (non-CLI providers). */
function renderProviderPricingCard(deps: ProviderCardDeps, provider: VisibleProviderSummary): string {
  const models = provider.models || [];
  const settings = deps.snapshot?.state?.providerSettings?.[provider.id] || {};
  const selectedId = settings.selectedModel || models[0]?.id || '';
  const model = models.find((m) => m.id === selectedId) || models[0];
  const status = deps.providerPricingStatus?.providerId === provider.id ? deps.providerPricingStatus : null;
  const editing = deps.providerPriceEditOpen === true && deps.providerPriceEditModelId === (model?.id || selectedId);
  const num = (v: number | undefined) => (typeof v === 'number' && Number.isFinite(v) ? formatPriceNumber(v) : '—');
  const cur = model?.price_currency || 'USD';
  const sym = cur === 'CNY' ? '¥' : '$';
  const inV = cur === 'CNY' && typeof model?.price_raw_in === 'number' ? model.price_raw_in : model?.price_per_1m_in;
  const outV = cur === 'CNY' && typeof model?.price_raw_out === 'number' ? model.price_raw_out : model?.price_per_1m_out;
  const line = !model ? 'No model configured' : model.is_free ? 'Free' : `In ${sym}${num(inV)} · Out ${sym}${num(outV)} · Cache ${sym}${num(model.price_per_1m_cache_read)}`;
  const statusHtml = status && status.status !== 'idle'
    ? `<div class="agy-hub-provider-status${status.status === 'error' ? ' agy-hub-provider-status--error' : status.status === 'ok' ? ' agy-hub-provider-status--ok' : ''}">${esc(status.status === 'loading' ? 'Refreshing pricing...' : (status.message || ''))}${status.stale ? ' (stale)' : ''}</div>`
    : '';
  const actions =
    `<div class="agy-hub-price-actions">` +
    `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="provider-refresh-pricing" data-agy-hub-value="${esc(provider.id)}">${status?.status === 'loading' ? 'Refreshing...' : 'Refresh Pricing'}</button>` +
    `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="provider-edit-price" data-agy-hub-value="${esc(provider.id)}">Edit Price</button>` +
    `</div>`;
  const editForm = editing
    ? `<div class="agy-hub-price-edit">` +
      `<div class="agy-hub-ctrl-grid">` +
      `<label class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Input (USD/1M)</span><input class="agy-hub-input" type="number" step="any" min="0" data-agy-hub-input="price-edit-in" value="${esc(typeof model?.price_per_1m_in === 'number' ? String(model.price_per_1m_in) : '')}" /></label>` +
      `<label class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Output (USD/1M)</span><input class="agy-hub-input" type="number" step="any" min="0" data-agy-hub-input="price-edit-out" value="${esc(typeof model?.price_per_1m_out === 'number' ? String(model.price_per_1m_out) : '')}" /></label>` +
      `<label class="agy-hub-ctrl-field"><span class="agy-hub-ctrl-label">Cache Read (USD/1M)</span><input class="agy-hub-input" type="number" step="any" min="0" data-agy-hub-input="price-edit-cache" value="${esc(typeof model?.price_per_1m_cache_read === 'number' ? String(model.price_per_1m_cache_read) : '')}" /></label>` +
      `</div>` +
      `<div class="agy-hub-price-actions">` +
      `<button type="button" class="agy-hub-btn agy-hub-btn--sm agy-hub-btn--primary" data-agy-hub-control="provider-save-price" data-agy-hub-value="${esc(provider.id)}">Save Price</button>` +
      `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="provider-cancel-price" data-agy-hub-value="${esc(provider.id)}">Cancel</button>` +
      `<button type="button" class="agy-hub-btn agy-hub-btn--sm" data-agy-hub-control="provider-clear-price" data-agy-hub-value="${esc(provider.id)}">Clear Manual</button>` +
      `</div></div>` : '';
  const updated = model?.price_updated_at ? model.price_updated_at.replace('T', ' ').slice(0, 16) : '';
  return (
    `<div class="agy-hub-card agy-hub-pricing-card" data-agy-pricing-provider="${esc(provider.id)}" data-agy-pricing-model="${esc(model?.id || '')}">` +
    `<div class="agy-hub-card-title">Model Pricing</div>` +
    `<div class="agy-hub-price-model">${esc(model?.id || 'No model')}</div>` +
    `<div class="agy-hub-price-line">${esc(line)}</div>` +
    `<div class="agy-hub-price-meta"><span class="agy-hub-price-source">${esc(model ? priceSourceLabel(model.price_source) : 'No price')}</span>${updated ? `<span class="agy-hub-price-updated">${esc('Updated ' + updated)}</span>` : ''}</div>` +
    statusHtml + actions + editForm +
    `</div>`
  );
}
/** Optional routing-engine priority attached to provider summaries. */
export interface ProviderComputedPriorityBreakdown {
  baseQuotaTierScore?: number;
  reliabilityScore?: number;
  urgencyBonus?: number;
  costScore?: number;
  temporaryBoostBonus?: number;
  penalties?: number;
}

export interface ProviderComputedPriority {
  rank: number;
  score: number;
  quotaTier?: string;
  quotaTierLabel?: string;
  routable?: boolean;
  manualBoost?: number;
  temporaryBoost?: number;
  temporaryBoostReason?: string | null;
  breakdown?: ProviderComputedPriorityBreakdown;
}

function finiteNumberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function readComputedPriority(
  provider: VisibleProviderSummary,
): ProviderComputedPriority | undefined {
  const cp = (
    provider as VisibleProviderSummary & {
      computedPriority?: ProviderComputedPriority | null;
    }
  ).computedPriority;
  if (!cp || typeof cp !== 'object') return undefined;
  if (typeof cp.rank !== 'number' || !Number.isFinite(cp.rank)) return undefined;
  return cp;
}

/** Unified WorkBuddy collapsed row (virtual `workbuddy` / alias, not a canonical source). */
function isUnifiedWorkbuddyRow(provider: VisibleProviderSummary): boolean {
  return (
    isWorkbuddyProviderId(provider.id) &&
    provider.id !== WORKBUDDY_SOURCE_CN &&
    provider.id !== WORKBUDDY_SOURCE_INTL
  );
}

/** routable DESC → rank ASC → score DESC (0 = tie, keep original order). */
function compareComputedPriority(
  a: ProviderComputedPriority | undefined,
  b: ProviderComputedPriority | undefined,
): number {
  const aRoutable = a?.routable === true ? 1 : 0;
  const bRoutable = b?.routable === true ? 1 : 0;
  if (aRoutable !== bRoutable) return bRoutable - aRoutable;
  const aRank = finiteNumberOr(a?.rank, Number.MAX_SAFE_INTEGER);
  const bRank = finiteNumberOr(b?.rank, Number.MAX_SAFE_INTEGER);
  if (aRank !== bRank) return aRank - bRank;
  return finiteNumberOr(b?.score, 0) - finiteNumberOr(a?.score, 0);
}

/**
 * Unified WorkBuddy collapsed rows mirror the best per-source priority
 * (`workbuddy-cn` / `workbuddy-intl`); every other provider uses its own.
 */
export function resolveEffectiveComputedPriority(
  provider: VisibleProviderSummary,
  allProviders: VisibleProviderSummary[],
): ProviderComputedPriority | undefined {
  const own = readComputedPriority(provider);
  if (!isUnifiedWorkbuddyRow(provider)) return own;
  const candidates: ProviderComputedPriority[] = [];
  for (const p of allProviders) {
    if (p.id !== WORKBUDDY_SOURCE_CN && p.id !== WORKBUDDY_SOURCE_INTL) continue;
    const cp = readComputedPriority(p);
    if (cp) candidates.push(cp);
  }
  if (candidates.length === 0) return own;
  const routable = candidates.filter((c) => c.routable === true);
  const pool = routable.length > 0 ? routable : candidates;
  return pool.reduce((best, cur) =>
    compareComputedPriority(cur, best) < 0 ? cur : best,
  );
}

/** Compact priority badge with full breakdown tooltip. */
export function renderComputedPriorityBadge(
  cp: ProviderComputedPriority | undefined,
): string {
  if (!cp) return '';
  const b = cp.breakdown ?? {};
  const tooltip =
    `当前计算优先级 #${cp.rank} | 总分 ${finiteNumberOr(cp.score, 0)} | 层级: ${cp.quotaTierLabel ?? ''}` +
    ` (基础 ${finiteNumberOr(b.baseQuotaTierScore, 0)}, 可靠 ${finiteNumberOr(b.reliabilityScore, 0)}, ` +
    `临期/重置 ${finiteNumberOr(b.urgencyBonus, 0)}, 性价比 ${finiteNumberOr(b.costScore, 0)}, ` +
    `人工加权 ${finiteNumberOr(cp.manualBoost, 0)}, 临时提权 ${finiteNumberOr(b.temporaryBoostBonus, 0)}, ` +
    `惩罚 ${finiteNumberOr(b.penalties, 0)})` +
    (cp.temporaryBoostReason ? ` | 原因: ${cp.temporaryBoostReason}` : '');
  const boost =
    cp.temporaryBoost && finiteNumberOr(cp.temporaryBoost, 0) !== 0
      ? ` \u26a1+${cp.temporaryBoost}`
      : '';
  return (
    `<span class="agy-hub-prio-rank-badge agy-hub-prio-tier--${esc(cp.quotaTier || 'unknown')}" title="${esc(tooltip)}">` +
    `#${cp.rank} · ${esc(cp.quotaTierLabel ?? '')}${boost}</span>`
  );
}

/** Provider list rows (Overview) with cooldown-aware status. */
export function renderProviderList(deps: ProviderCardDeps): string {
  const providers = deps.snapshot?.providers || [];
  if (providers.length === 0) {
    return `<div class="agy-hub-card agy-hub-providers-card"><div class="agy-hub-empty">No providers configured</div></div>`;
  }
  const collapsedEntries = collapseHudWorkbuddyOverviewProviders(
    providers,
    deps.selectedProviderId,
    (deps as { activeWorkbuddySourceId?: unknown }).activeWorkbuddySourceId,
    deps.snapshot,
  );
  // Priority sort only applies when routing emitted `computedPriority`;
  // otherwise legacy order is preserved exactly (stable by original index).
  const hasComputedPriority = providers.some(
    (p) => readComputedPriority(p) !== undefined,
  );
  const entries = hasComputedPriority
    ? collapsedEntries
        .map((entry, index) => ({
          entry,
          index,
          cp: resolveEffectiveComputedPriority(entry.provider, providers),
        }))
        .sort((a, b) => compareComputedPriority(a.cp, b.cp) || a.index - b.index)
        .map((wrapped) => wrapped.entry)
    : collapsedEntries;
  const pinned = new Set(deps.snapshot?.state?.ui?.pinnedSlots || []);
  const icons = iconMap(deps);
  const rows = entries
    .map(({ provider: p, unifiedWorkbuddy, unifiedWorkbuddySource }) => {
      const cat = categoryOf(p);
      const quota = hudLookupProviderEntry(deps.snapshot?.state?.quotas, p.id);
      const cdUntil =
        hudLookupProviderEntry(deps.snapshot?.state?.cooldowns, p.id)?.until ?? quota?.cooldownUntil;
      const cooling = isCoolingDown(cdUntil, deps.now);
      let status: string;
      if (cooling) status = `cooldown ${formatCountdown(cdUntil, deps.now)}`.trim();
      else if (quota && typeof quota.balance === 'number') status = `${quota.currency || ''}${quota.balance}`;
      else if (quota && typeof quota.remainingToday === 'number') status = `${quota.remainingToday} left`;
      else if (isWorkbuddyProviderId(p.id)) {
        const wbState =
          hudLookupProviderEntry(deps.snapshot?.state?.workbuddySources, p.id) ??
          (hudProviderIdsMatch(p.id, 'workbuddy') ? deps.snapshot?.state?.workbuddy : undefined);
        status =
          typeof wbState?.officialCredits === 'number'
            ? String(wbState.officialCredits)
            : p.configured
              ? 'ready'
              : 'unconfigured';
      } else if (p.id === 'deepseek') {
        const b = balanceText(deps.stats?.balance ?? null);
        status = b !== '--' ? b : p.configured ? 'ready' : 'unconfigured';
      } else if (p.id === 'agy_official') {
        status = p.configured ? 'escalation-only' : 'disabled (saving quota)';
      } else status = p.configured ? 'ready' : 'unconfigured';
      const valueId = unifiedWorkbuddy ? (unifiedWorkbuddySource ?? WORKBUDDY_SOURCE_CN) : p.id;
      const label = unifiedWorkbuddy ? 'WorkBuddy' : p.label || p.id;
      const isPinned = isHudWorkbuddyAlias(p.id)
        ? Array.from(pinned).some((id) => isHudWorkbuddyAlias(id))
        : pinned.has(p.id) ||
          Array.from(pinned).some((id) => hudProviderIdsMatch(id, p.id));
      const active = unifiedWorkbuddy
        ? hudWorkbuddyGroupMatch(p.id, deps.selectedProviderId)
        : p.id === deps.selectedProviderId ||
          hudProviderIdsMatch(p.id, deps.selectedProviderId);
      const dotClass = !p.configured ? 'agy-hub-dot--idle' : cooling ? 'agy-hub-dot--cooldown agy-hub-cooldown' : 'agy-hub-dot--ok';
      const compaction = providerCompactionSummary(deps.snapshot, p.id);
      const compactionBadge = compaction ? renderCompactionBadge(compaction) : '';
      const priorityBadge = renderComputedPriorityBadge(
        resolveEffectiveComputedPriority(p, providers),
      );
      const rowSource = p.source || (isPresetDockProvider(p.id) || isHudWorkbuddyAlias(p.id) ? 'builtin' : 'custom_config');
      const menuId = unifiedWorkbuddy ? valueId : p.id;
      const rowDeletable = p.deletable ?? rowSource === 'custom_config';
      return (
        `<div class="agy-hub-prov-row${active ? ' agy-hub-prov-row--active' : ''}${cooling ? ' agy-hub-cooldown' : ''}" data-agy-hub-provider-id="${esc(menuId)}" data-agy-hub-source="${esc(rowSource)}" data-agy-hub-provider-label="${esc(label)}" data-agy-hub-driver="${esc(p.driver || '')}" data-agy-hub-deletable="${rowDeletable ? 'true' : 'false'}"${unifiedWorkbuddy ? ' data-agy-hub-wb-unified="true"' : ''}>` +
        `<button type="button" class="agy-hub-prov-main" data-agy-hub-control="select-provider" data-agy-hub-value="${esc(valueId)}">` +
        renderIconSlot(p.id, label, icons, p.endpoint, 'agy-hub-icon-slot--sm') +
        `<span class="agy-hub-prov-name">${esc(label)}</span>` +
        `<span class="agy-hub-prov-cat">${esc(CATEGORY_LABELS[cat] || cat)}</span>` +
        priorityBadge +
        compactionBadge +
        `<span class="agy-hub-dot ${dotClass}" aria-hidden="true"></span>` +
        `<span class="agy-hub-prov-status">${esc(status)}</span>` +
        `</button>` +
        `<button type="button" class="agy-hub-pin-btn${isPinned ? ' agy-hub-active' : ''}" ` +
        `data-agy-hub-control="pin" data-agy-hub-value="${esc(valueId)}" ` +
        `title="${isPinned ? 'Unpin' : 'Pin'}" aria-label="${isPinned ? 'Unpin' : 'Pin'}">\u2605</button>` +
        `</div>`
      );
    })
    .join('');
  return `<div class="agy-hub-card agy-hub-providers-card"><div class="agy-hub-prov-list">${rows}</div></div>`;
}

/**
 * Compose the full floating panel: fixed header + scrollable body.
 * Overview delegates to `renderOverviewPanel`; single-provider views render
 * their own header + body via `renderDeepseekCard` / `renderCapabilityCard`.
 */
export function renderHubPanel(deps: WorkbuddyCardDeps, taskDrawerHtml?: string): string {
  const selected = deps.selectedProviderId || 'overview';
  if (selected === 'overview') {
    return (
      renderOverviewHeader(deps) +
      `<div class="agy-hub-panel-body">` +
      renderOverviewPanel(deps) +
      `</div>`
    );
  }
  if (selected === 'deepseek') {
    return renderDeepseekCard(deps) + renderFreeAuthModal(deps as unknown as ProviderCardDeps);
  }
  if (selected === 'agy_official') {
    return renderAgyOfficialCard(deps) + renderFreeAuthModal(deps as unknown as ProviderCardDeps);
  }
  return renderCapabilityCard(deps, taskDrawerHtml) + renderFreeAuthModal(deps as unknown as ProviderCardDeps);
}
