/**
 * P0 fail-closed App-vs-CLI Account Parity Guard.
 *
 * The Antigravity desktop App and the `agy` CLI must NEVER run under different
 * accounts. This guard verifies parity before every CLI call, sanitizes CLI
 * auth env overrides, kills active processes on account switches/drift, and
 * locks fail-closed on any unverifiable state. It never calls `agy logout`
 * and never reads keyring or OAuth token secrets.
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export type AccountParityCode =
  | 'PARITY_OK'
  | 'AGY_APP_ACCOUNT_UNVERIFIED'
  | 'AGY_CLI_ACCOUNT_UNVERIFIED'
  | 'AGY_ACCOUNT_MISMATCH'
  | 'AGY_APP_ACCOUNT_DRIFT';

export interface AppAccountInfo {
  present: boolean;
  email?: string;
  maskedFromSwitcher?: string;
  drift?: boolean;
  detail: string;
  appStoragePath: string;
  lastSwitchResultPath: string;
}

export interface CliAccountInfo {
  signedIn: boolean;
  email?: string;
  exitCode: number | null;
  raw: string;
  error?: string;
}

export interface AccountParityResult {
  ok: boolean;
  code: AccountParityCode;
  appEmail?: string;
  cliEmail?: string;
  appMasked?: string;
  cliMasked?: string;
  switchedFrom?: string;
  detail: string;
  checkedAt: number;
}

export interface AccountSwitchEvent {
  from: string | null;
  to: string | null;
  reason: 'APP_ACCOUNT_SWITCHED' | 'APP_ACCOUNT_DRIFT' | 'ACCOUNT_MISMATCH';
  killedProcesses: number;
  at: number;
}

export interface AccountParitySnapshot {
  ok: boolean;
  locked: boolean;
  lockedReason: string | null;
  lastVerifiedAccountMasked?: string;
  lastCheck: Omit<AccountParityResult, 'appEmail' | 'cliEmail'> | null;
}

export interface ParityCheckOptions {
  appStoragePath?: string;
  lastSwitchResultPath?: string;
  binPath?: string;
  env?: NodeJS.ProcessEnv;
  checkCliStatus?: () => Promise<CliAccountInfo>;
}

export interface AppSwitchNowResult {
  switched: boolean;
  reason?: 'APP_ACCOUNT_SWITCHED' | 'APP_ACCOUNT_DRIFT';
  from?: string | null;
  to?: string | null;
  killedProcesses?: number;
}

const AGY_CLI_SANITIZED_ENV_KEYS = [
  'AGY_ADC_AUTH',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'ANTIGRAVITY_API_SERVER_URL',
  'AGY_API_SERVER_URL',
  'CLOUD_CODE_ENDPOINT',
  'INFERENCE_API_SERVER_URL',
  'AGY_PROXY_URL',
] as const;

function normalizeEmail(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toLowerCase();
  if (!normalized || !normalized.includes('@')) return undefined;
  return normalized;
}

export function maskEmail(email?: string): string | undefined {
  const normalized = normalizeEmail(email);
  if (!normalized) return undefined;
  const atIndex = normalized.lastIndexOf('@');
  const local = normalized.slice(0, atIndex);
  const domain = normalized.slice(atIndex + 1);
  const prefix = local.slice(0, Math.min(2, local.length));
  return `${prefix}***@${domain}`;
}

export function emailMatchesMasked(email: string, masked: string): boolean {
  const normalizedEmail = normalizeEmail(email);
  const normalizedMasked = typeof masked === 'string' ? masked.trim().toLowerCase() : '';
  if (!normalizedEmail || !normalizedMasked) return false;
  const atIndex = normalizedEmail.lastIndexOf('@');
  const maskedAtIndex = normalizedMasked.lastIndexOf('@');
  if (atIndex <= 0 || maskedAtIndex <= 0) return false;
  const emailLocal = normalizedEmail.slice(0, atIndex);
  const emailDomain = normalizedEmail.slice(atIndex + 1);
  const maskedLocal = normalizedMasked.slice(0, maskedAtIndex);
  const maskedDomain = normalizedMasked.slice(maskedAtIndex + 1);
  if (emailDomain !== maskedDomain) return false;
  const wildcardIndex = maskedLocal.indexOf('***');
  if (wildcardIndex >= 0) {
    const prefix = maskedLocal.slice(0, wildcardIndex);
    return emailLocal.startsWith(prefix);
  }
  return emailLocal === maskedLocal;
}

export function sanitizeAgyCliEnv(env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = { ...(env ?? process.env) };
  for (const key of AGY_CLI_SANITIZED_ENV_KEYS) {
    delete sanitized[key];
  }
  return sanitized;
}

export function resolveDefaultAppStoragePath(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (env.AGY_APP_STORAGE_PATH && env.AGY_APP_STORAGE_PATH.trim()) {
    return env.AGY_APP_STORAGE_PATH.trim();
  }
  const homeDir = os.homedir();
  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support', 'Antigravity', 'app_storage.json');
  }
  if (platform === 'win32') {
    const appData = env.APPDATA && env.APPDATA.trim() ? env.APPDATA.trim() : path.join(homeDir, 'AppData', 'Roaming');
    return path.join(appData, 'Antigravity', 'app_storage.json');
  }
  return path.join(homeDir, '.config', 'Antigravity', 'app_storage.json');
}

export function resolveDefaultLastSwitchResultPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.AGY_SWITCHER_LAST_RESULT_PATH && env.AGY_SWITCHER_LAST_RESULT_PATH.trim()) {
    return env.AGY_SWITCHER_LAST_RESULT_PATH.trim();
  }
  return path.join(
    os.homedir(),
    '.gemini',
    'antigravity',
    'sidecar_data',
    'antigravity-account-switcher',
    'switcher',
    'data',
    'last-switch-result.json',
  );
}

function readJsonFile(filePath: string): unknown | undefined {
  try {
    if (!fs.existsSync(filePath)) return undefined;
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return undefined;
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export function readAppActiveAccount(options?: {
  appStoragePath?: string;
  lastSwitchResultPath?: string;
  env?: NodeJS.ProcessEnv;
}): AppAccountInfo {
  const env = options?.env ?? process.env;
  const appStoragePath = options?.appStoragePath?.trim() || resolveDefaultAppStoragePath(process.platform, env);
  const lastSwitchResultPath =
    options?.lastSwitchResultPath?.trim() || resolveDefaultLastSwitchResultPath(env);

  const storage = readJsonFile(appStoragePath) as Record<string, unknown> | undefined;
  // Read ONLY the non-secret onboarding lastLoginUsername field (never keyring/OAuth tokens).
  // Antigravity app_storage.json stores this as a flat dotted key ("agy.onboarding.lastLoginUsername"),
  // with fallback to nested { agy: { onboarding: { lastLoginUsername } } }.
  const flatUsername =
    storage && typeof storage === 'object' ? storage['agy.onboarding.lastLoginUsername'] : undefined;
  const onboarding =
    storage && typeof storage === 'object' && storage.agy && typeof storage.agy === 'object'
      ? (storage.agy as Record<string, unknown>).onboarding
      : undefined;
  const nestedUsername =
    onboarding && typeof onboarding === 'object'
      ? (onboarding as Record<string, unknown>).lastLoginUsername
      : undefined;
  const email = normalizeEmail(flatUsername) ?? normalizeEmail(nestedUsername);

  const lastSwitch = readJsonFile(lastSwitchResultPath) as Record<string, unknown> | undefined;
  const rawTargetMasked =
    lastSwitch && typeof lastSwitch === 'object' ? lastSwitch.targetMasked : undefined;
  const maskedFromSwitcher =
    typeof rawTargetMasked === 'string' && rawTargetMasked.trim()
      ? rawTargetMasked.trim().toLowerCase()
      : undefined;

  if (!email) {
    return {
      present: false,
      ...(maskedFromSwitcher ? { maskedFromSwitcher } : {}),
      detail: `App active account not available in ${appStoragePath} (agy.onboarding.lastLoginUsername missing or unreadable).`,
      appStoragePath,
      lastSwitchResultPath,
    };
  }

  if (maskedFromSwitcher && !emailMatchesMasked(email, maskedFromSwitcher)) {
    return {
      present: true,
      email,
      maskedFromSwitcher,
      drift: true,
      detail: `App account drift detected: app_storage email (${maskEmail(email)}) does not match switcher targetMasked (${maskedFromSwitcher}).`,
      appStoragePath,
      lastSwitchResultPath,
    };
  }

  return {
    present: true,
    email,
    ...(maskedFromSwitcher ? { maskedFromSwitcher } : {}),
    ...(maskedFromSwitcher ? { drift: false } : {}),
    detail: `App active account read from app_storage: ${maskEmail(email)}.`,
    appStoragePath,
    lastSwitchResultPath,
  };
}

export function parseAgyLoginStatusOutput(
  stdout: string,
  stderr: string,
  exitCode: number | null,
): CliAccountInfo {
  const out = typeof stdout === 'string' ? stdout : '';
  const err = typeof stderr === 'string' ? stderr : '';
  const raw = [out.trim(), err.trim()].filter(Boolean).join('\n');

  if (exitCode !== 0) {
    return {
      signedIn: false,
      exitCode,
      raw,
      error: `agy login status failed (exitCode=${exitCode ?? 'null'})${err.trim() ? `: ${err.trim()}` : ''}`,
    };
  }

  const match = out.match(/signed\s+in\s+as\s+([^\s()]+@[^\s()]+)/i);
  const email = match ? normalizeEmail(match[1]) : undefined;
  if (!email) {
    return {
      signedIn: false,
      exitCode,
      raw,
      error: 'Could not parse signed-in account from agy login status output.',
    };
  }

  return {
    signedIn: true,
    email,
    exitCode,
    raw,
  };
}

function defaultCheckCliStatus(options: ParityCheckOptions): Promise<CliAccountInfo> {
  const binPath = options.binPath?.trim() || 'agy';
  const env = sanitizeAgyCliEnv(options.env);
  try {
    const result = spawnSync(binPath, ['login', '--status'], {
      env,
      encoding: 'utf8',
      timeout: 10000,
    });
    if (result.error) {
      return Promise.resolve({
        signedIn: false,
        exitCode: typeof result.status === 'number' ? result.status : null,
        raw: '',
        error: `Failed to run agy login --status: ${result.error.message}`,
      });
    }
    return Promise.resolve(
      parseAgyLoginStatusOutput(
        result.stdout ?? '',
        result.stderr ?? '',
        typeof result.status === 'number' ? result.status : null,
      ),
    );
  } catch (error) {
    return Promise.resolve({
      signedIn: false,
      exitCode: null,
      raw: '',
      error: `Failed to run agy login --status: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
}

export class AgyAccountParityGuard {
  private lastVerifiedAccount: string | null = null;
  private locked = false;
  private lockedReason: string | null = null;
  private lastCheck: AccountParityResult | null = null;
  private killProcessesFn: ((reason: string) => number) | null = null;
  private switchListeners = new Set<(ev: AccountSwitchEvent) => void>();

  onAccountSwitch(cb: (ev: AccountSwitchEvent) => void): () => void {
    this.switchListeners.add(cb);
    return () => {
      this.switchListeners.delete(cb);
    };
  }

  registerKillActiveProcesses(fn: (reason: string) => number): void {
    this.killProcessesFn = fn;
  }

  private killActiveProcesses(reason: string): number {
    if (!this.killProcessesFn) return 0;
    try {
      const killed = this.killProcessesFn(reason);
      return typeof killed === 'number' && Number.isFinite(killed) ? killed : 0;
    } catch {
      return 0;
    }
  }

  private notifySwitchListeners(ev: AccountSwitchEvent): void {
    for (const listener of Array.from(this.switchListeners)) {
      try {
        listener(ev);
      } catch {
        // Listeners must never break the fail-closed guard.
      }
    }
  }

  private lock(reason: AccountParityCode | string): void {
    this.locked = true;
    this.lockedReason = reason;
  }

  checkForAppSwitchNow(options?: {
    appStoragePath?: string;
    lastSwitchResultPath?: string;
    env?: NodeJS.ProcessEnv;
  }): AppSwitchNowResult {
    const app = readAppActiveAccount(options);
    const currentAccount = app.present && app.email ? app.email : null;
    const hasSwitched =
      Boolean(app.drift) ||
      (this.lastVerifiedAccount !== null &&
        (!app.present || !app.email || app.email !== this.lastVerifiedAccount));

    if (!hasSwitched) {
      return { switched: false };
    }

    const reason: 'APP_ACCOUNT_SWITCHED' | 'APP_ACCOUNT_DRIFT' = app.drift
      ? 'APP_ACCOUNT_DRIFT'
      : 'APP_ACCOUNT_SWITCHED';
    const from = this.lastVerifiedAccount;
    const to = currentAccount;
    const killedProcesses = this.killActiveProcesses(reason);
    this.lock(reason);
    this.notifySwitchListeners({
      from,
      to,
      reason,
      killedProcesses,
      at: Date.now(),
    });
    this.lastVerifiedAccount = null;
    return { switched: true, reason, from, to, killedProcesses };
  }

  async verifyBeforeCliCall(options: ParityCheckOptions = {}): Promise<AccountParityResult> {
    const checkedAt = Date.now();
    const app = readAppActiveAccount(options);
    const appEmail = app.email;
    const appMasked = maskEmail(appEmail);

    const record = (result: AccountParityResult): AccountParityResult => {
      this.lastCheck = result;
      return result;
    };

    // Step 1: App account must be verifiable; drift is a hard stop.
    if (!app.present || !appEmail) {
      this.lock('AGY_APP_ACCOUNT_UNVERIFIED');
      return record({
        ok: false,
        code: 'AGY_APP_ACCOUNT_UNVERIFIED',
        ...(appMasked ? { appMasked } : {}),
        detail: `Fail-closed: App active account is unverified. ${app.detail}`,
        checkedAt,
      });
    }

    if (app.drift) {
      const killedProcesses = this.killActiveProcesses('APP_ACCOUNT_DRIFT');
      this.lock('AGY_APP_ACCOUNT_DRIFT');
      this.notifySwitchListeners({
        from: this.lastVerifiedAccount,
        to: appEmail,
        reason: 'APP_ACCOUNT_DRIFT',
        killedProcesses,
        at: checkedAt,
      });
      this.lastVerifiedAccount = null;
      return record({
        ok: false,
        code: 'AGY_APP_ACCOUNT_DRIFT',
        appEmail,
        appMasked,
        detail: `Fail-closed: App account drift detected (killed ${killedProcesses} process(es)). ${app.detail}`,
        checkedAt,
      });
    }

    // Step 2: Detect App account switch since last verification.
    let switchedFrom: string | undefined;
    if (this.lastVerifiedAccount && this.lastVerifiedAccount !== appEmail) {
      switchedFrom = this.lastVerifiedAccount;
      const killedProcesses = this.killActiveProcesses('APP_ACCOUNT_SWITCHED');
      this.notifySwitchListeners({
        from: switchedFrom,
        to: appEmail,
        reason: 'APP_ACCOUNT_SWITCHED',
        killedProcesses,
        at: checkedAt,
      });
    }

    // Step 3: CLI account must be verifiable.
    let cli: CliAccountInfo;
    try {
      const checker = options.checkCliStatus ?? (() => defaultCheckCliStatus(options));
      cli = await checker();
    } catch (error) {
      cli = {
        signedIn: false,
        exitCode: null,
        raw: '',
        error: error instanceof Error ? error.message : String(error),
      };
    }
    const cliEmail = cli && cli.signedIn ? normalizeEmail(cli.email) : undefined;
    const cliMasked = maskEmail(cliEmail);

    if (!cli || !cli.signedIn || !cliEmail) {
      this.lock('AGY_CLI_ACCOUNT_UNVERIFIED');
      return record({
        ok: false,
        code: 'AGY_CLI_ACCOUNT_UNVERIFIED',
        appEmail,
        appMasked,
        ...(cliMasked ? { cliMasked } : {}),
        ...(switchedFrom ? { switchedFrom } : {}),
        detail: `Fail-closed: CLI account is unverified. ${cli?.error ?? 'agy login status did not report a signed-in account.'}`,
        checkedAt,
      });
    }

    // Step 4: App vs CLI mismatch — kill, lock, notify. NEVER call agy logout.
    if (appEmail !== cliEmail) {
      const killedProcesses = this.killActiveProcesses('ACCOUNT_MISMATCH');
      this.lock('AGY_ACCOUNT_MISMATCH');
      this.notifySwitchListeners({
        from: appEmail,
        to: cliEmail,
        reason: 'ACCOUNT_MISMATCH',
        killedProcesses,
        at: checkedAt,
      });
      return record({
        ok: false,
        code: 'AGY_ACCOUNT_MISMATCH',
        appEmail,
        cliEmail,
        appMasked,
        cliMasked,
        ...(switchedFrom ? { switchedFrom } : {}),
        detail: `Fail-closed: App account (${appMasked}) and CLI account (${cliMasked}) do not match (killed ${killedProcesses} process(es)). CLI was not logged out.`,
        checkedAt,
      });
    }

    // Step 5: Parity verified.
    this.lastVerifiedAccount = appEmail;
    this.locked = false;
    this.lockedReason = null;
    return record({
      ok: true,
      code: 'PARITY_OK',
      appEmail,
      cliEmail,
      appMasked,
      cliMasked,
      ...(switchedFrom ? { switchedFrom } : {}),
      detail: `App and CLI accounts match (${appMasked}).`,
      checkedAt,
    });
  }

  getSnapshot(): AccountParitySnapshot {
    let lastCheck: Omit<AccountParityResult, 'appEmail' | 'cliEmail'> | null = null;
    if (this.lastCheck) {
      const { appEmail: _appEmail, cliEmail: _cliEmail, ...safe } = this.lastCheck;
      lastCheck = safe;
    }
    const lastVerifiedAccountMasked = maskEmail(this.lastVerifiedAccount ?? undefined);
    const ok = !this.locked && (lastCheck ? lastCheck.ok : false);
    return {
      ok,
      locked: this.locked,
      lockedReason: this.locked ? this.lockedReason : null,
      ...(lastVerifiedAccountMasked ? { lastVerifiedAccountMasked } : {}),
      lastCheck,
    };
  }

  resetForTests(): void {
    this.lastVerifiedAccount = null;
    this.locked = false;
    this.lockedReason = null;
    this.lastCheck = null;
    this.killProcessesFn = null;
    this.switchListeners.clear();
  }
}

export const sharedAgyAccountParityGuard = new AgyAccountParityGuard();
