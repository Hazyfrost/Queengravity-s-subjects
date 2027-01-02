/**
 * Isolated account slots for scheduled providers (Trae / Qoder).
 *
 * SECURITY: this module persists SANITIZED METADATA ONLY. It never reads, writes,
 * logs or stores plaintext credentials/tokens. Disk profiles are separate private
 * directories that a user populates by logging in with the provider CLI; the
 * credential adapters read those profiles directly at call time.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import {
  PROVIDER_IDS,
  SCHEDULED_PROVIDER_IDS,
  accountKeyForProvider,
  providerFamilyOf,
  providerRegionOf,
  parseProviderId,
  type ProviderFamily,
  type ProviderId,
  type ProviderRegion,
} from './types';
import {
  buildWorkbuddyProfileEnv,
  editionForWorkbuddySource,
  ensureWorkbuddyProfileDirs,
  ensureWorkbuddyProfileDirsForProfile,
  getWorkbuddyProfileDir,
  profileHasWorkbuddyAuth,
} from '../workbuddyProfiles';
import type { WorkbuddySourceId } from '../types';

export interface ProviderAccountRecord {
  accountKey: string;
  providerId: ProviderId;
  family: ProviderFamily;
  region: ProviderRegion;
  accountId: string;
  label: string;
  createdAt: number;
  updatedAt: number;
}

/** Sanitized, transport-safe account slot: no credentials, tokens or absolute paths. */
export interface ProviderAccountPublic {
  accountKey: string;
  providerId: ProviderId;
  accountId: string;
  label: string;
  active: boolean;
  /** Whether the isolated profile currently holds real provider auth (never exposes the token). */
  hasAuth?: boolean;
}

/** Project a stored account into its public form (never exposes profileDir or secrets). */
export function toProviderAccountPublic(
  account: ProviderAccountRecord,
  activeAccountKey?: string,
  hasAuth?: boolean,
): ProviderAccountPublic {
  const base: ProviderAccountPublic = {
    accountKey: account.accountKey,
    providerId: account.providerId,
    accountId: account.accountId,
    label: account.label,
    active: account.accountKey === activeAccountKey,
  };
  if (typeof hasAuth === 'boolean') base.hasAuth = hasAuth;
  return base;
}

export class ProviderAccountError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ProviderAccountError';
    this.code = code;
  }
}

export interface ProviderAccountStoreOptions {
  hubDir: string;
  now?: () => number;
  managedProviderIds?: readonly ProviderId[];
}

interface ProviderAccountsFile {
  version: 1;
  accounts: ProviderAccountRecord[];
  activeByProvider: Record<string, string>;
}

const ACCOUNT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const WINDOWS_RESERVED_DEVICE_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

/** Shape + platform-safety validation for an account id (win32 device names are rejected). */
function isValidAccountId(accountId: unknown): accountId is string {
  if (typeof accountId !== 'string') return false;
  if (!ACCOUNT_ID_RE.test(accountId)) return false;
  return !WINDOWS_RESERVED_DEVICE_RE.test(accountId.trim());
}

/** Throwing variant of {@link isValidAccountId}. */
function assertValidAccountId(accountId: unknown): string {
  if (!isValidAccountId(accountId)) {
    throw new ProviderAccountError('INVALID_ACCOUNT_ID', `Invalid account id: ${String(accountId)}`);
  }
  return accountId;
}

function isManagedProvider(id: unknown): id is ProviderId {
  return typeof id === 'string' && (PROVIDER_IDS as readonly string[]).includes(id);
}

function sanitizeLabel(label: unknown, fallback: string): string {
  if (typeof label !== 'string') return fallback;
  const cleaned = label.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40);
  return cleaned || fallback;
}

function defaultRecord(providerId: ProviderId, nowMs: number): ProviderAccountRecord {
  return {
    accountKey: accountKeyForProvider(providerId),
    providerId,
    family: providerFamilyOf(providerId),
    region: providerRegionOf(providerId),
    accountId: 'default',
    label: 'Default',
    createdAt: nowMs,
    updatedAt: nowMs,
  };
}

function validRecord(value: unknown): value is ProviderAccountRecord {
  if (!value || typeof value !== 'object') return false;
  const r = value as Partial<ProviderAccountRecord>;
  return (
    typeof r.accountKey === 'string' &&
    isManagedProvider(r.providerId) &&
    typeof r.accountId === 'string' &&
    isValidAccountId(r.accountId) &&
    typeof r.label === 'string' &&
    typeof r.createdAt === 'number' &&
    typeof r.updatedAt === 'number' &&
    r.family === providerFamilyOf(r.providerId) &&
    r.region === providerRegionOf(r.providerId)
  );
}

/** Private on-disk profile directory for one provider account. */
export function getProfileDir(hubDir: string, providerId: ProviderId, accountId: string): string {
  if (!isManagedProvider(providerId)) {
    throw new ProviderAccountError('INVALID_PROVIDER', `Unsupported provider: ${String(providerId)}`);
  }
  assertValidAccountId(accountId);
  if (providerId === 'workbuddy-cn' || providerId === 'workbuddy-intl') {
    // WorkBuddy keeps the legacy `<hubDir>/profiles/wb-cn|wb-intl` dir for the
    // default account and isolates extra accounts under `profiles/<sourceId>/<id>`.
    return getWorkbuddyProfileDir(hubDir, providerId as WorkbuddySourceId, accountId);
  }
  return path.join(hubDir, 'profiles', providerId, accountId);
}

/**
 * Authoritative profile directory resolver shared across execution, check-in,
 * snapshot projection, and keepalive. For `default`, returns the isolated
 * `<hubDir>/profiles/<providerId>/default` dir when present on disk so all
 * subsystems read the same credentials instead of split-braining with host dirs.
 */
export function resolveAuthoritativeProfileDir(
  hubDir: string | undefined,
  providerId: ProviderId,
  accountId = 'default',
): string | undefined {
  if (!hubDir) return undefined;
  try {
    const dir = getProfileDir(hubDir, providerId, accountId || 'default');
    if (accountId && accountId !== 'default') return dir;
    return fs.existsSync(dir) ? dir : undefined;
  } catch {
    return undefined;
  }
}

/** Parse a canonical account key (`family:region:accountId`), with `intl` -> `global`. */
export function parseProviderAccountKey(raw: unknown): {
  family: ProviderFamily;
  region: ProviderRegion;
  providerId: ProviderId;
  accountId: string;
  accountKey: string;
} | null {
  if (typeof raw !== 'string') return null;
  const parts = raw.trim().split(':').map((p) => p.trim());
  if (parts.length < 2 || parts.length > 3) return null;
  const [family, regionToken, accountId = 'default'] = parts;
  if (family !== 'trae' && family !== 'qoder' && family !== 'workbuddy') return null;
  let region: ProviderRegion;
  if (regionToken === 'cn') region = 'cn';
  else if (regionToken === 'global' || regionToken === 'intl') region = 'global';
  else return null;
  if (!isValidAccountId(accountId)) return null;
  const providerId = (
    family === 'workbuddy'
      ? region === 'cn'
        ? 'workbuddy-cn'
        : 'workbuddy-intl'
      : `${family}-${region}`
  ) as ProviderId;
  return {
    family,
    region,
    providerId,
    accountId,
    accountKey: accountKeyForProvider(providerId, accountId),
  };
}

/** Qoder path overrides that pin every read to a profile, never to host credentials. */
export interface QoderProfilePathOverrides {
  cliAuthFile: string;
  cliMachineIdFile: string;
  desktopAuthFile: string;
  desktopLocalStateFile: string;
}

export function getQoderProfilePathOverrides(profileDir: string): QoderProfilePathOverrides {
  const disabled = path.join(profileDir, '.disabled');
  return {
    cliAuthFile: path.join(profileDir, '.auth', 'user'),
    cliMachineIdFile: path.join(profileDir, '.auth', 'machine_id'),
    desktopAuthFile: path.join(disabled, 'auth.v1.dat'),
    desktopLocalStateFile: path.join(disabled, 'Local State'),
  };
}

export interface ProviderLaunchDescriptor {
  accountKey: string;
  providerId: ProviderId;
  profileDir: string;
  commandHint: string;
  args: string[];
  env: Record<string, string>;
}

export function buildProviderLaunchDescriptor(
  account: ProviderAccountRecord,
  hubDir: string,
): ProviderLaunchDescriptor {
  const profileDir = getProfileDir(hubDir, account.providerId, account.accountId);
  const base = {
    accountKey: account.accountKey,
    providerId: account.providerId,
    profileDir,
  };
  if (account.family === 'workbuddy') {
    ensureWorkbuddyProfileDirsForProfile(profileDir);
    const wbEnv = buildWorkbuddyProfileEnv(
      profileDir,
      editionForWorkbuddySource(account.providerId as WorkbuddySourceId),
    );
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(wbEnv)) {
      if (typeof value === 'string') env[key] = value;
    }
    env.WORKBUDDY_HOME = profileDir;
    return {
      ...base,
      commandHint: 'workbuddy',
      args: [],
      env,
    };
  }
  if (account.family === 'qoder') {
    return {
      ...base,
      commandHint: 'qoder',
      args: ['--config-dir', profileDir],
      env: { QODER_CONFIG_DIR: profileDir },
    };
  }
  return {
    ...base,
    commandHint: 'trae',
    args: [],
    env: { TRAE_HOME: profileDir, TRAECLI_HOME: profileDir },
  };
}

export class ProviderAccountStore {
  private readonly hubDir: string;
  private readonly now: () => number;
  private readonly managedProviderIds: readonly ProviderId[];
  private readonly filePath: string;
  private state: ProviderAccountsFile;

  constructor(opts: ProviderAccountStoreOptions) {
    this.hubDir = opts.hubDir;
    this.now = opts.now ?? (() => Date.now());
    this.managedProviderIds = opts.managedProviderIds ?? SCHEDULED_PROVIDER_IDS;
    this.filePath = path.join(this.hubDir, 'provider-accounts.json');
    this.state = this.load();
    if (this.ensureDefaults()) this.persist();
  }

  private load(): ProviderAccountsFile {
    const empty: ProviderAccountsFile = { version: 1, accounts: [], activeByProvider: {} };
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      if (!parsed || typeof parsed !== 'object') return empty;
      const file = parsed as Partial<ProviderAccountsFile>;
      if (file.version !== 1 || !Array.isArray(file.accounts)) return empty;
      const seen = new Set<string>();
      const accounts: ProviderAccountRecord[] = [];
      for (const candidate of file.accounts) {
        if (
          validRecord(candidate) &&
          candidate.providerId === accountProviderId(candidate.accountKey) &&
          !seen.has(candidate.accountKey)
        ) {
          seen.add(candidate.accountKey);
          accounts.push(candidate);
        }
      }
      const activeByProvider: Record<string, string> = {};
      const rawActive = file.activeByProvider;
      if (rawActive && typeof rawActive === 'object') {
        for (const pid of this.managedProviderIds) {
          const wanted = (rawActive as Record<string, unknown>)[pid];
          if (
            typeof wanted === 'string' &&
            accounts.some((a) => a.providerId === pid && a.accountId === wanted)
          ) {
            activeByProvider[pid] = wanted;
          }
        }
      }
      return { version: 1, accounts, activeByProvider };
    } catch {
      return empty;
    }
  }

  /** Seed a default slot for each managed provider; return whether anything changed. */
  private ensureDefaults(): boolean {
    let changed = false;
    for (const pid of this.managedProviderIds) {
      if (!isManagedProvider(pid)) continue;
      if (!this.state.accounts.some((a) => a.providerId === pid && a.accountId === 'default')) {
        this.state.accounts.push(defaultRecord(pid, this.now()));
        changed = true;
      }
      if (!this.state.activeByProvider[pid]) {
        this.state.activeByProvider[pid] = 'default';
        changed = true;
      }
    }
    return changed;
  }

  private persist(): void {
    fs.mkdirSync(this.hubDir, { recursive: true, mode: 0o700 });
    const payload = JSON.stringify(this.state, null, 2) + '\n';
    const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      fs.writeFileSync(tmp, payload, { encoding: 'utf8', mode: 0o600 });
      try {
        fs.renameSync(tmp, this.filePath);
      } catch (err: any) {
        if (err && (err.code === 'EPERM' || err.code === 'EBUSY')) {
          // Windows: a concurrent reader can lock the target; fall back to a direct write.
          fs.writeFileSync(this.filePath, payload, { encoding: 'utf8', mode: 0o600 });
          try {
            fs.unlinkSync(tmp);
          } catch {
            /* ignore cleanup error */
          }
        } else {
          try {
            fs.unlinkSync(tmp);
          } catch {
            /* ignore cleanup error */
          }
          throw err;
        }
      }
      try {
        fs.chmodSync(this.filePath, 0o600);
      } catch {
        /* best-effort on platforms without POSIX modes */
      }
    } catch (err) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        /* ignore cleanup error */
      }
      throw err;
    }
  }

  private findByKey(accountKey: string): ProviderAccountRecord | undefined {
    return this.state.accounts.find((a) => a.accountKey === accountKey);
  }

  listAccounts(providerId?: ProviderId): ProviderAccountRecord[] {
    const all = this.state.accounts.map((a) => ({ ...a }));
    return providerId ? all.filter((a) => a.providerId === providerId) : all;
  }

  getAccount(accountKey: string): ProviderAccountRecord | null {
    const found = this.findByKey(accountKey);
    return found ? { ...found } : null;
  }

  getLaunchDescriptor(accountKey: string): ProviderLaunchDescriptor | null {
    const account = this.getAccount(accountKey);
    return account ? buildProviderLaunchDescriptor(account, this.hubDir) : null;
  }

  getActiveAccount(providerId: ProviderId): ProviderAccountRecord | null {
    const accountId = this.state.activeByProvider[providerId] ?? 'default';
    const found = this.state.accounts.find((a) => a.providerId === providerId && a.accountId === accountId);
    return found ? { ...found } : null;
  }

  private isAllowedProvider(providerId: unknown): providerId is ProviderId {
    return (
      typeof providerId === 'string' &&
      (this.managedProviderIds as readonly string[]).includes(providerId)
    );
  }

  addAccount(input: {
    providerId: ProviderId;
    accountId: string;
    label?: string;
  }): ProviderAccountRecord {
    const { providerId, accountId } = input;
    if (!this.isAllowedProvider(providerId)) {
      throw new ProviderAccountError('INVALID_PROVIDER', `Unsupported provider: ${String(providerId)}`);
    }
    assertValidAccountId(accountId);
    const accountKey = accountKeyForProvider(providerId, accountId);
    if (accountId === 'default' || this.findByKey(accountKey)) {
      throw new ProviderAccountError('ACCOUNT_EXISTS', `Account already exists: ${accountKey}`);
    }
    const nowMs = this.now();
    const record: ProviderAccountRecord = {
      accountKey,
      providerId,
      family: providerFamilyOf(providerId),
      region: providerRegionOf(providerId),
      accountId,
      label: sanitizeLabel(input.label, accountId),
      createdAt: nowMs,
      updatedAt: nowMs,
    };
    // Create the private profile directory; credentials themselves are never written here by us.
    fs.mkdirSync(getProfileDir(this.hubDir, providerId, accountId), {
      recursive: true,
      mode: 0o700,
    });
    this.state.accounts.push(record);
    this.persist();
    return { ...record };
  }

  /**
   * Create a fresh isolated account slot (`acct-N`) for a provider so an existing
   * default CLI login is preserved and never overwritten.
   */
  createIsolatedAccount(input: {
    providerId: string;
    label?: string;
    accountId?: string;
    activate?: boolean;
  }): ProviderAccountRecord {
    const parsedProviderId = parseProviderId(input?.providerId);
    if (!parsedProviderId || !this.isAllowedProvider(parsedProviderId)) {
      throw new ProviderAccountError(
        'INVALID_PROVIDER',
        `Unsupported provider: ${String(input?.providerId)}`,
      );
    }
    const providerId = parsedProviderId;

    // Preserve any pre-existing default CLI login before isolating a new slot.
    const before = this.listAccounts(providerId);
    if (!before.some((a) => a.accountId === 'default')) {
      this.addAccount({ providerId, accountId: 'default', label: 'Default' });
    }

    const taken = new Set(this.listAccounts(providerId).map((a) => a.accountId));
    const requested = typeof input.accountId === 'string' ? input.accountId.trim() : '';
    let accountId: string;
    let ordinal = 0;
    if (requested) {
      accountId = requested;
    } else {
      let n = 2;
      while (taken.has(`acct-${n}`)) n += 1;
      ordinal = n;
      accountId = `acct-${n}`;
    }
    if (accountId === 'default' || taken.has(accountId)) {
      throw new ProviderAccountError(
        'ACCOUNT_EXISTS',
        `Account already exists: ${providerId}/${accountId}`,
      );
    }

    const rawLabel = typeof input.label === 'string' ? input.label.trim() : '';
    const fallbackLabel = ordinal > 0 ? `Account ${ordinal}` : accountId;
    const label = (rawLabel || fallbackLabel).slice(0, 48);

    const created = this.addAccount({ providerId, accountId, label });
    if (providerFamilyOf(providerId) === 'workbuddy') {
      // WorkBuddy needs its full isolated tree (AppData/.codebuddy), not just the leaf dir.
      ensureWorkbuddyProfileDirs(this.hubDir, providerId as WorkbuddySourceId, accountId);
      fs.mkdirSync(getProfileDir(this.hubDir, providerId, accountId), {
        recursive: true,
        mode: 0o700,
      });
    }
    if (input.activate !== false) {
      this.setActive(providerId, accountId);
    }
    return created;
  }

  /**
   * Rename an existing account slot (metadata only; never touches profile credentials).
   * Accepts either `{ accountKey | providerId+accountId, label }` or the legacy
   * positional `(accountKey, label)` form.
   */
  renameAccount(
    inputOrKey:
      | { accountKey?: string; providerId?: string; accountId?: string; label: string }
      | string,
    maybeLabel?: string,
  ): ProviderAccountRecord {
    const input =
      typeof inputOrKey === 'string'
        ? { accountKey: inputOrKey, label: maybeLabel ?? '' }
        : inputOrKey;
    const trimmed = typeof input?.label === 'string' ? input.label.trim() : '';
    if (!trimmed) {
      throw new ProviderAccountError('INVALID_LABEL', 'Account label cannot be empty');
    }
    let record = input.accountKey ? this.findByKey(input.accountKey) : undefined;
    if (!record && input.providerId && input.accountId) {
      record = this.state.accounts.find(
        (a) => a.providerId === input.providerId && a.accountId === input.accountId,
      );
    }
    if (!record) {
      throw new ProviderAccountError(
        'ACCOUNT_NOT_FOUND',
        `Unknown account: ${String(input.accountKey ?? `${input.providerId}/${input.accountId}`)}`,
      );
    }
    record.label = trimmed.slice(0, 48);
    record.updatedAt = this.now();
    this.persist();
    return { ...record };
  }

  setActive(providerId: ProviderId, accountId: string): ProviderAccountRecord {
    if (!this.isAllowedProvider(providerId)) {
      throw new ProviderAccountError('INVALID_PROVIDER', `Unsupported provider: ${String(providerId)}`);
    }
    const found = this.state.accounts.find(
      (a) => a.providerId === providerId && a.accountId === accountId,
    );
    if (!found) {
      throw new ProviderAccountError('ACCOUNT_NOT_FOUND', `Unknown account: ${providerId}/${String(accountId)}`);
    }
    found.updatedAt = this.now();
    this.state.activeByProvider[providerId] = accountId;
    this.persist();
    return { ...found };
  }

  removeAccount(accountKey: string): void {
    const index = this.state.accounts.findIndex((a) => a.accountKey === accountKey);
    if (index < 0) {
      throw new ProviderAccountError('ACCOUNT_NOT_FOUND', `Unknown account: ${accountKey}`);
    }
    const removed = this.state.accounts[index];
    if (removed.accountId === 'default') {
      throw new ProviderAccountError('DEFAULT_IMMUTABLE', 'The default account cannot be removed');
    }
    this.state.accounts.splice(index, 1);
    if (this.state.activeByProvider[removed.providerId] === removed.accountId) {
      this.state.activeByProvider[removed.providerId] = 'default';
    }
    // Metadata only: intentionally leave the on-disk profile untouched.
    this.persist();
  }

  /**
   * REQ-025 — Safe read-only snapshot import from live local Qoder/Trae client login files
   * into an isolated managed account profile dir (copy -> atomic temp -> SHA-256 verify).
   */
  importLocalLoginSnapshot(
    providerId: ProviderId,
    opts: { accountId?: string; label?: string; env?: NodeJS.ProcessEnv } = {},
  ): { account: ProviderAccountRecord; copiedFiles: string[]; profileDir: string } {
    if (!isManagedProvider(providerId)) {
      throw new ProviderAccountError('INVALID_PROVIDER', `Unsupported provider: ${String(providerId)}`);
    }
    const env = opts.env ?? process.env;
    const home = env.USERPROFILE || env.HOME || os.homedir();
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');

    let account = opts.accountId
      ? this.state.accounts.find((a) => a.providerId === providerId && a.accountId === opts.accountId)
      : this.getActiveAccount(providerId);
    if (!account) {
      account = this.addAccount({
        providerId,
        accountId: opts.accountId || `local-${Date.now()}`,
        label: opts.label || `${providerId} local`,
      });
    }

    const profileDir = getProfileDir(this.hubDir, providerId, account.accountId);
    fs.mkdirSync(profileDir, { recursive: true });

    const sources: Array<{ src: string; relDest: string }> = [];
    if (providerId.startsWith('qoder')) {
      const cliRoot = path.join(home, providerId === 'qoder-cn' ? '.qoder-cn' : '.qoder');
      const desktopRoot = path.join(appData, providerId === 'qoder-cn' ? 'Qoder CN' : 'Qoder');
      sources.push(
        { src: path.join(cliRoot, '.auth', 'user'), relDest: path.join('.auth', 'user') },
        { src: path.join(cliRoot, '.auth', 'machine_id'), relDest: path.join('.auth', 'machine_id') },
        { src: path.join(desktopRoot, 'auth.v1.dat'), relDest: 'auth.v1.dat' },
      );
    } else {
      const traeRoot = path.join(home, providerId === 'trae-cn' ? '.trae-cn' : '.trae');
      const desktopRoot = path.join(appData, providerId === 'trae-cn' ? 'Trae CN' : 'Trae');
      sources.push(
        { src: path.join(traeRoot, 'auth.json'), relDest: 'auth.json' },
        { src: path.join(traeRoot, 'traecli.toml'), relDest: 'traecli.toml' },
        { src: path.join(desktopRoot, 'User', 'globalStorage', 'storage.json'), relDest: path.join('globalStorage', 'storage.json') },
      );
    }

    const copiedFiles: string[] = [];
    const checksums: Record<string, string> = {};
    for (const item of sources) {
      if (!fs.existsSync(item.src)) continue;
      const bytes = fs.readFileSync(item.src);
      const expectedHash = createHash('sha256').update(bytes).digest('hex');
      const dest = path.join(profileDir, item.relDest);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const tmp = `${dest}.tmp-${process.pid}-${Date.now()}`;
      fs.writeFileSync(tmp, bytes);
      const writtenHash = createHash('sha256').update(fs.readFileSync(tmp)).digest('hex');
      if (writtenHash !== expectedHash) {
        fs.rmSync(tmp, { force: true });
        throw new ProviderAccountError('SNAPSHOT_VERIFY_FAILED', `SHA-256 verification failed for ${item.relDest}`);
      }
      fs.renameSync(tmp, dest);
      copiedFiles.push(item.relDest.replace(/\\/g, '/'));
      checksums[item.relDest.replace(/\\/g, '/')] = expectedHash;
    }

    const manifestPath = path.join(profileDir, 'snapshot-manifest.json');
    const manifestTmp = `${manifestPath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(
      manifestTmp,
      JSON.stringify(
        {
          version: 1,
          providerId,
          accountKey: account.accountKey,
          importedAt: new Date(this.now()).toISOString(),
          files: copiedFiles,
          checksums,
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
    fs.renameSync(manifestTmp, manifestPath);
    account.updatedAt = this.now();
    this.persist();
    return { account: { ...account }, copiedFiles, profileDir };
  }

  /** Read-only auth probe for one account profile (never returns credential material). */
  private hasProfileAuthFor(record: ProviderAccountRecord): boolean {
    const profileDir = getProfileDir(this.hubDir, record.providerId, record.accountId);
    if (record.family === 'workbuddy') return profileHasWorkbuddyAuth(profileDir);
    if (record.family === 'qoder') {
      return (
        fs.existsSync(path.join(profileDir, '.auth', 'user')) ||
        fs.existsSync(path.join(profileDir, 'auth.v1.dat'))
      );
    }
    return (
      fs.existsSync(path.join(profileDir, 'auth.json')) ||
      fs.existsSync(path.join(profileDir, 'globalStorage', 'storage.json'))
    );
  }

  /** Transport-safe account list with per-profile `hasAuth` (never exposes profileDir or secrets). */
  listAccountsPublic(providerId?: ProviderId): ProviderAccountPublic[] {
    const activeKeyByProvider = new Map<string, string>();
    for (const account of this.state.accounts) {
      if (this.state.activeByProvider[account.providerId] === account.accountId) {
        activeKeyByProvider.set(account.providerId, account.accountKey);
      }
    }
    return this.listAccounts(providerId).map((account) =>
      toProviderAccountPublic(
        account,
        activeKeyByProvider.get(account.providerId),
        this.hubDir ? this.hasProfileAuthFor(account) : undefined,
      ),
    );
  }

  /** Resolve isolated CLI execution directory (`--config-dir` / `TRAE_HOME`) if the active account has a synced snapshot. */
  resolveAccountCliEnv(
    providerId: ProviderId,
    accountKey?: string,
  ): {
    profileDir?: string;
    configDir?: string;
    traeHome?: string;
    hasProfileAuth: boolean;
    accountKey?: string;
  } {
    const record = accountKey
      ? this.state.accounts.find((a) => a.accountKey === accountKey)
      : this.getActiveAccount(providerId);
    if (!record) return { hasProfileAuth: false };
    const profileDir = getProfileDir(this.hubDir, record.providerId, record.accountId);
    if (record.family === 'workbuddy') {
      return {
        profileDir,
        hasProfileAuth: profileHasWorkbuddyAuth(profileDir),
        accountKey: record.accountKey,
      };
    }
    const hasQoderAuth =
      fs.existsSync(path.join(profileDir, '.auth', 'user')) ||
      fs.existsSync(path.join(profileDir, 'auth.v1.dat'));
    const hasTraeAuth =
      fs.existsSync(path.join(profileDir, 'auth.json')) ||
      fs.existsSync(path.join(profileDir, 'globalStorage', 'storage.json'));
    if (providerId.startsWith('qoder') && hasQoderAuth) {
      return {
        profileDir,
        configDir: profileDir,
        hasProfileAuth: true,
        accountKey: record.accountKey,
      };
    }
    if (providerId.startsWith('trae') && hasTraeAuth) {
      return {
        profileDir,
        traeHome: profileDir,
        hasProfileAuth: true,
        accountKey: record.accountKey,
      };
    }
    return { profileDir, hasProfileAuth: false, accountKey: record.accountKey };
  }
}

/** Reverse-map a canonical account key to its ProviderId (sanitized data only). */
function accountProviderId(accountKey: string): ProviderId | null {
  const parsed = parseProviderAccountKey(accountKey);
  return parsed ? parsed.providerId : null;
}
