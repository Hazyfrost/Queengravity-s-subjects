import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  bizDateIn,
  defaultProviderFetch,
  providerCapabilities,
  providerFamilyOf,
  type CredentialAdapter,
  type CredentialStatus,
  type EphemeralCredential,
  type ProviderCheckinResult,
  type ProviderFetch,
  type ProviderId,
  type ProviderQuota,
  type ProviderRegion,
  type QuotaCheckinDriver,
} from './types';

/**
 * Trae (Trae Work / Trae CN) quota + daily check-in driver.
 *
 * Protocol facts extracted from the reference switcher (`modules/trae` in
 * NextAgentX/qoder-trae-workbuddy-switch):
 * - Region-isolated endpoints (never cross-region fallback):
 *     CN:     account https://api.trae.cn        | iCube https://api.trae.com.cn
 *     Global: account https://grow-normal.trae.ai | iCube https://icube-normal.trae.ai
 * - Check-in: POST {accountBase}/trae/api/v2/ug/checkin_credits/status (body `{}`)
 *             POST {accountBase}/trae/api/v2/ug/checkin_credits/claim  (body `{}`)
 *   Success requires claim code=0 AND read-back status `checked_in === true`.
 *   Business code 9095 = already checked in (success); 9074 = device rejected (terminal fatal today,
 *   handled at both status pre-check and claim stages).
 * - Quota: POST {accountBase}/trae/api/v2/pay/ide_user_ent_usage (body `{}`),
 *   sums `credits_limit - usage.credits_amount` across packs with a quota limit.
 * - Local credential: read-only snapshot of `<APPDATA>/<product>/User/globalStorage/storage.json`
 *   key `iCubeAuthInfo://icube.cloudide` (tc envelope: AES-128-CBC + SHA512 tag), decrypted in memory only.
 * - Authorization: `Cloud-IDE-JWT <jwt>`; JWT payload `data.id` / `auth_id` / `sub` provides uid.
 *
 * Compliance: we only read official local client files; we never write/modify client databases,
 * config, registry, machine IDs, nor bypass risk controls. No fake native machine headers.
 *
 * Request headers are region-shaped (CN vs global user-agent / package-type / user-region /
 * accept-language); all requests in one check-in round reuse the same credential device id.
 */

const TRAE_CHECKIN_PATH = '/trae/api/v2/ug/checkin_credits/claim';
const TRAE_CHECKIN_STATUS_PATH = '/trae/api/v2/ug/checkin_credits/status';
const TRAE_ENTITLEMENT_PATH = '/trae/api/v2/pay/ide_user_ent_usage';

const TRAE_MARKET_CLIENT_ID = 'VSCode 1.107.1';
const TRAE_MARKET_AID = '787976';
const TRAE_SDK_TYPE = '3';
const TRAE_APP_VERSION = '0.1.45';

const CHECKIN_CODE_ALREADY = 9095;
const CHECKIN_CODE_DEVICE_REJECTED = 9074;
const REQUEST_TIMEOUT_MS = 15_000;

export interface TraeRegionProfile {
  accountBase: string;
  icubeBase: string;
  website: string;
  timezone: string;
  dataDirs: readonly string[];
  userAgent: string;
  packageType: string;
  userRegion: string;
  acceptLanguage: string;
}

export const TRAE_REGION_PROFILES: Record<ProviderRegion, TraeRegionProfile> = {
  cn: {
    accountBase: 'https://api.trae.cn',
    icubeBase: 'https://api.trae.com.cn',
    website: 'https://www.trae.cn',
    timezone: 'Asia/Shanghai',
    dataDirs: ['TRAE SOLO CN', 'Trae CN'],
    userAgent: 'VSCode 1.107.1 (TRAE SOLO CN)',
    packageType: 'stable_cn',
    userRegion: 'CN',
    acceptLanguage: 'zh-CN',
  },
  global: {
    accountBase: 'https://grow-normal.trae.ai',
    icubeBase: 'https://icube-normal.trae.ai',
    website: 'https://www.trae.ai',
    timezone: 'UTC',
    dataDirs: ['TRAE SOLO', 'Trae'],
    userAgent: 'VSCode 1.107.1 (TRAE SOLO)',
    packageType: 'stable',
    userRegion: 'US',
    acceptLanguage: 'en-US',
  },
};

export const TRAE_API_PATHS = {
  checkinClaim: TRAE_CHECKIN_PATH,
  checkinStatus: TRAE_CHECKIN_STATUS_PATH,
  entitlement: TRAE_ENTITLEMENT_PATH,
} as const;

export function traeProviderId(region: ProviderRegion): ProviderId {
  return region === 'global' ? 'trae-global' : 'trae-cn';
}

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}
function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}
function finiteNum(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.trim());
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Trae tc envelope decryption (read-only, memory only)
// ---------------------------------------------------------------------------

export const TRAE_TC_HEADER = [0x74, 0x63, 0x05, 0x10, 0x00, 0x00] as const;
const TC_RANDOM_LEN = 32;
const TC_SHA512_LEN = 64;
const TC_AES_PEPPER = Buffer.from([
  77, 212, 194, 230, 184, 49, 98, 9, 14, 82, 179, 199, 166, 115, 59, 164, 28, 178, 70, 43, 130,
  154, 181, 138, 25, 107, 57, 219, 87, 23, 117, 36, 244, 155, 175, 127, 8, 232, 214, 141, 38,
  167, 46, 55, 193, 169, 90, 47, 31, 5, 165, 24, 146, 174, 242, 148, 151, 50, 182, 42, 56, 170,
  221, 88,
]);
const TC_AES_PRIVATE_PEPPER = Buffer.from([
  73, 12, 194, 18, 146, 176, 93, 12, 192, 108, 203, 233, 31, 185, 46, 33, 181, 167, 197, 56, 129,
  29, 200, 94, 39, 169, 110, 40, 16, 78, 28, 246, 156, 113, 102, 239, 171, 35, 40, 7, 57, 13, 167,
  138, 139, 145, 228, 156, 68, 180, 154, 67, 254, 185, 65, 161, 228, 111, 38, 86, 230, 19, 228,
  123,
]);

function sha512(...parts: Buffer[]): Buffer {
  const h = crypto.createHash('sha512');
  for (const p of parts) h.update(p);
  return h.digest();
}

export function deriveTraeTcKeys(
  random: Buffer,
  mode: 'aes' | 'aes_private' = 'aes',
): { key: Buffer; iv: Buffer } {
  const pepper = mode === 'aes_private' ? TC_AES_PRIVATE_PEPPER : TC_AES_PEPPER;
  const digest = sha512(sha512(random), pepper);
  return { key: digest.subarray(0, 16), iv: digest.subarray(16, 32) };
}

/**
 * Decrypt a Trae `tc` storage.json envelope:
 * base64([magic 6B][random 32B][AES-128-CBC(SHA512(body) 64B || body)]).
 */
export function traeTcDecrypt(b64: string, mode: 'aes' | 'aes_private' = 'aes'): string {
  const raw = Buffer.from(b64.trim(), 'base64');
  if (raw.length < TRAE_TC_HEADER.length + TC_RANDOM_LEN + 16) {
    throw new Error('trae_tc_envelope_too_short');
  }
  for (let i = 0; i < TRAE_TC_HEADER.length; i += 1) {
    if (raw[i] !== TRAE_TC_HEADER[i]) throw new Error('trae_tc_bad_magic');
  }
  const random = raw.subarray(TRAE_TC_HEADER.length, TRAE_TC_HEADER.length + TC_RANDOM_LEN);
  const cipher = raw.subarray(TRAE_TC_HEADER.length + TC_RANDOM_LEN);
  const { key, iv } = deriveTraeTcKeys(random, mode);
  const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
  let padded: Buffer;
  try {
    padded = Buffer.concat([decipher.update(cipher), decipher.final()]);
  } catch {
    throw new Error('trae_tc_decrypt_failed');
  }
  if (padded.length <= TC_SHA512_LEN) throw new Error('trae_tc_payload_too_short');
  const tag = padded.subarray(0, TC_SHA512_LEN);
  const body = padded.subarray(TC_SHA512_LEN);
  const expected = sha512(body);
  if (tag.length !== expected.length || !crypto.timingSafeEqual(tag, expected)) {
    throw new Error('trae_tc_integrity_failed');
  }
  return body.toString('utf8');
}

// ---------------------------------------------------------------------------
// JWT parsing (no signature verification; display/header/uid only)
// ---------------------------------------------------------------------------

export interface TraeJwtInfo {
  uid?: string;
  expMs?: number;
}

export function normalizeTraeToken(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('Cloud-IDE-JWT ')) return trimmed.slice('Cloud-IDE-JWT '.length).trim();
  if (trimmed.startsWith('Bearer ')) return trimmed.slice('Bearer '.length).trim();
  return trimmed;
}

export function traeAuthorizationHeader(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('Cloud-IDE-JWT ')) return trimmed;
  return `Cloud-IDE-JWT ${normalizeTraeToken(trimmed)}`;
}

export function parseTraeJwt(raw: string): TraeJwtInfo {
  const token = normalizeTraeToken(raw);
  const parts = token.split('.');
  if (parts.length < 2) return {};
  const payloadB64 = parts[1]!.replace(/=+$/, '');
  let payload: Record<string, unknown> | null = null;
  try {
    payload = asObj(JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')));
  } catch {
    return {};
  }
  if (!payload) return {};
  const data = asObj(payload.data);
  const rawId = data?.id ?? payload.auth_id ?? payload.sub;
  const uid =
    typeof rawId === 'string'
      ? rawId.trim() || undefined
      : typeof rawId === 'number' && Number.isFinite(rawId)
        ? String(rawId)
        : undefined;
  const exp = finiteNum(payload.exp);
  return {
    ...(uid ? { uid } : {}),
    ...(exp !== undefined ? { expMs: exp * 1000 } : {}),
  };
}

// ---------------------------------------------------------------------------
// Trae seeded device identifiers (request headers only; never writes client state)
// ---------------------------------------------------------------------------

/** Deterministic byte stream: SHA256("<salt>:<seed>" || u32be(counter)) concatenated. */
export function traeSeededStream(seed: string, salt: string, nbytes: number): Buffer {
  if (!seed) return crypto.randomBytes(nbytes);
  const prefix = Buffer.from(`${salt}:${seed}`, 'utf8');
  const chunks: Buffer[] = [];
  let total = 0;
  let counter = 0;
  while (total < nbytes) {
    const ctr = Buffer.alloc(4);
    ctr.writeUInt32BE(counter >>> 0, 0);
    const digest = crypto.createHash('sha256').update(prefix).update(ctr).digest();
    chunks.push(digest);
    total += digest.length;
    counter = (counter + 1) >>> 0;
  }
  return Buffer.concat(chunks).subarray(0, nbytes);
}

function traeRandDigits(n: number, seed: string): string {
  const bytes = traeSeededStream(seed, 'devid', n);
  let out = '';
  for (let i = 0; i < n; i += 1) out += String(bytes[i]! % 10);
  return out;
}

function traeRandHex(n: number, salt: string, seed: string): string {
  const bytes = traeSeededStream(seed, salt, Math.ceil(n / 2));
  return bytes.toString('hex').slice(0, n);
}

function traeMarketUuid(seed: string): string {
  const bytes = Buffer.from(traeSeededStream(seed, 'market', 16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function isTraeClientDeviceId(value: string): boolean {
  return /^\d{12,20}$/.test(value.trim());
}

export interface TraeDeviceEntry {
  deviceId: string;
  deviceIdSource: 'client' | 'derived';
  marketUserId: string;
  sessionId: string;
}

export function deriveTraeDeviceEntry(
  uid: string,
  clientDeviceId?: string | null,
): TraeDeviceEntry {
  const validClient = clientDeviceId && isTraeClientDeviceId(clientDeviceId)
    ? clientDeviceId.trim()
    : undefined;
  const seed = uid || '';
  return {
    deviceId: validClient ?? traeRandDigits(15, seed),
    deviceIdSource: validClient ? 'client' : 'derived',
    marketUserId: traeMarketUuid(seed),
    sessionId: traeRandHex(64, 'sess', seed),
  };
}

// ---------------------------------------------------------------------------
// Local credential extraction (read-only)
// ---------------------------------------------------------------------------

const CLOUDIDE_KEY = 'iCubeAuthInfo://icube.cloudide';
const ICUBE_DC_PREFIX = 'iCubeAuthInfo://icube-dc:';

export interface TraeCredentialAdapterOptions {
  env?: NodeJS.ProcessEnv;
  /** Explicit storage.json path override per region (tests / advanced diagnostics). */
  storagePaths?: Partial<Record<ProviderRegion, string>>;
}

function roamingBase(env: NodeJS.ProcessEnv): string {
  const appData = env.APPDATA?.trim();
  if (appData) return appData;
  if (process.platform === 'win32') return path.join(os.homedir(), 'AppData', 'Roaming');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support');
  if (process.platform === 'linux') {
    return env.XDG_CONFIG_HOME?.trim() || path.join(os.homedir(), '.config');
  }
  return '';
}

function candidateStorageFiles(
  region: ProviderRegion,
  opts: TraeCredentialAdapterOptions,
): string[] {
  const explicit = opts.storagePaths?.[region];
  if (explicit) return [explicit];
  const base = roamingBase(opts.env ?? process.env);
  if (!base) return [];
  return TRAE_REGION_PROFILES[region].dataDirs.map((dir) =>
    path.join(base, dir, 'User', 'globalStorage', 'storage.json'),
  );
}

function extractClientDeviceId(storage: Record<string, unknown>): string | undefined {
  for (const key of Object.keys(storage)) {
    if (!key.startsWith(ICUBE_DC_PREFIX)) continue;
    const id = key.slice(ICUBE_DC_PREFIX.length).trim();
    if (isTraeClientDeviceId(id)) return id;
  }
  return undefined;
}

function expiredAtToMs(value: unknown): number | undefined {
  const num = finiteNum(value);
  if (num !== undefined) return num < 1e12 ? num * 1000 : num;
  const text = str(value);
  if (!text) return undefined;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export interface TraeCredentialRecord {
  token: string;
  refreshToken?: string;
  userId?: string;
  expiredAtMs?: number;
  clientDeviceId?: string;
}

export function parseTraeCloudideJson(plain: string): TraeCredentialRecord | null {
  let parsed: Record<string, unknown> | null;
  try {
    parsed = asObj(JSON.parse(plain));
  } catch {
    return null;
  }
  if (!parsed) return null;
  const token = str(parsed.token) ?? str(parsed.accessToken) ?? str(parsed.access_token);
  if (!token) return null;
  const userId =
    str(parsed.userId) ??
    str(parsed.uid) ??
    str(asObj(parsed.user)?.id) ??
    str(asObj(parsed.account)?.id);
  const refreshToken = str(parsed.refreshToken) ?? str(parsed.refresh_token);
  const expiredAtMs = expiredAtToMs(parsed.expiredAt ?? parsed.expired_at);
  return {
    token,
    ...(refreshToken ? { refreshToken } : {}),
    ...(userId ? { userId } : {}),
    ...(expiredAtMs !== undefined ? { expiredAtMs } : {}),
  };
}

function findLegacyPlaintextToken(storage: Record<string, unknown>): string | undefined {
  const seen = new Set<unknown>();
  const visit = (value: unknown, depth: number): string | undefined => {
    if (depth > 6 || value === null || value === undefined) return undefined;
    if (typeof value === 'string') {
      const match = value.match(/Cloud-IDE-JWT\s+([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/);
      return match ? match[1] : undefined;
    }
    if (typeof value !== 'object' || seen.has(value)) return undefined;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = visit(item, depth + 1);
        if (found) return found;
      }
      return undefined;
    }
    for (const item of Object.values(value as Record<string, unknown>)) {
      const found = visit(item, depth + 1);
      if (found) return found;
    }
    return undefined;
  };
  return visit(storage, 0);
}

function readStorageRecord(file: string): TraeCredentialRecord | null {
  let parsed: Record<string, unknown> | null;
  try {
    parsed = asObj(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return null;
  }
  if (!parsed) return null;
  const clientDeviceId = extractClientDeviceId(parsed);
  const envelope = str(parsed[CLOUDIDE_KEY]);
  if (envelope) {
    for (const mode of ['aes', 'aes_private'] as const) {
      try {
        const plain = traeTcDecrypt(envelope, mode);
        const record = parseTraeCloudideJson(plain);
        if (record) return { ...record, ...(clientDeviceId ? { clientDeviceId } : {}) };
      } catch {
        /* try next mode */
      }
    }
    return null;
  }
  const legacy = findLegacyPlaintextToken(parsed);
  if (legacy) {
    return {
      token: legacy,
      ...(clientDeviceId ? { clientDeviceId } : {}),
    };
  }
  return null;
}

function resolveStorageSource(
  region: ProviderRegion,
  opts: TraeCredentialAdapterOptions,
): { file: string; mtimeMs: number; record: TraeCredentialRecord | null } | null {
  const files = candidateStorageFiles(region, opts);
  let fallback: { file: string; mtimeMs: number } | null = null;
  for (const file of files) {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(file);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    if (!fallback) fallback = { file, mtimeMs: stat.mtimeMs };
    const record = readStorageRecord(file);
    if (record) return { file, mtimeMs: stat.mtimeMs, record };
  }
  return fallback ? { ...fallback, record: null } : null;
}

function credentialFromRecord(
  region: ProviderRegion,
  record: TraeCredentialRecord,
): EphemeralCredential | null {
  const token = normalizeTraeToken(record.token);
  if (!token) return null;
  const jwt = parseTraeJwt(token);
  const uid = jwt.uid ?? record.userId;
  if (!uid) return null;
  const device = deriveTraeDeviceEntry(uid, record.clientDeviceId);
  const providerId = traeProviderId(region);
  const expiresAt = record.expiredAtMs ?? jwt.expMs;
  return {
    providerId,
    region,
    uid,
    accessToken: token,
    ...(record.refreshToken ? { refreshToken: record.refreshToken } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    meta: {
      authHeader: traeAuthorizationHeader(token),
      deviceId: device.deviceId,
      deviceIdSource: device.deviceIdSource,
      marketUserId: device.marketUserId,
      sessionId: device.sessionId,
    },
  };
}

function resolveTraeCredentialState(
  region: ProviderRegion,
  opts: TraeCredentialAdapterOptions,
  nowMs: number = Date.now(),
): { credential: EphemeralCredential | null; status: CredentialStatus } {
  const source = resolveStorageSource(region, opts);
  if (!source) {
    return { credential: null, status: { loggedIn: false, status: 'missing' } };
  }
  if (!source.record) {
    return { credential: null, status: { loggedIn: false, status: 'invalid' } };
  }
  const credential = credentialFromRecord(region, source.record);
  if (!credential) {
    return { credential: null, status: { loggedIn: false, status: 'invalid' } };
  }
  const expiresAt = credential.expiresAt;
  const hasExpiry = typeof expiresAt === 'number' && Number.isFinite(expiresAt);
  const hasRefreshToken = Boolean(source.record.refreshToken);
  if (hasExpiry && (expiresAt as number) <= nowMs && !hasRefreshToken) {
    return {
      credential,
      status: { loggedIn: false, status: 'expired', expiresAt: expiresAt as number },
    };
  }
  return {
    credential,
    status: {
      loggedIn: true,
      status: 'logged_in',
      ...(hasExpiry ? { expiresAt: expiresAt as number } : {}),
    },
  };
}

export function createTraeCredentialAdapter(
  region: ProviderRegion,
  opts: TraeCredentialAdapterOptions = {},
): CredentialAdapter {
  const providerId = traeProviderId(region);
  // A non-empty profileId is always sandboxed: never fall back to host storage.json.
  // Scan all isolated candidate files and pick the best-ranked valid credential
  // (valid_access > valid_refresh > unverified > expired) so legacy files never shadow fresh logins.
  const scopedOpts = (profileId?: string): TraeCredentialAdapterOptions | null => {
    if (!profileId) return opts;
    if (!path.isAbsolute(profileId)) return null;
    const candidates = [
      path.join(profileId, 'globalStorage', 'storage.json'),
      path.join(profileId, 'User', 'globalStorage', 'storage.json'),
      path.join(profileId, 'auth.json'),
      path.join(profileId, 'storage.json'),
    ];
    let bestPath = candidates[0];
    let bestRank = -1;
    for (const candidatePath of candidates) {
      if (!fs.existsSync(candidatePath)) continue;
      const probe = resolveTraeCredentialState(region, {
        ...opts,
        storagePaths: { ...(opts.storagePaths ?? {}), [region]: candidatePath },
      });
      const rank =
        probe.status.status === 'logged_in'
          ? 3
          : probe.status.status === 'unverified'
            ? 2
            : probe.status.status === 'expired'
              ? 1
              : 0;
      if (rank > bestRank) {
        bestRank = rank;
        bestPath = candidatePath;
      }
    }
    return {
      ...opts,
      storagePaths: {
        ...(opts.storagePaths ?? {}),
        [region]: bestPath,
      },
    };
  };
  return {
    providerId,
    region,
    async getAccessCredential(profileId?: string): Promise<EphemeralCredential | null> {
      const effectiveOpts = scopedOpts(profileId);
      if (!effectiveOpts) return null;
      return resolveTraeCredentialState(region, effectiveOpts).credential;
    },
    getCredentialStatus(profileId?: string): CredentialStatus {
      const effectiveOpts = scopedOpts(profileId);
      if (!effectiveOpts) return { loggedIn: false, status: 'missing' };
      return resolveTraeCredentialState(region, effectiveOpts, Date.now()).status;
    },
    getCredentialMtimeMs(profileId?: string): number | null {
      const effectiveOpts = scopedOpts(profileId);
      if (!effectiveOpts) return null;
      // Pure stat so snapshot/due checks never parse or decrypt storage.json.
      for (const file of candidateStorageFiles(region, effectiveOpts)) {
        try {
          const stat = fs.statSync(file);
          if (stat.isFile()) return stat.mtimeMs;
        } catch {
          /* try next candidate */
        }
      }
      return null;
    },
  };
}

// ---------------------------------------------------------------------------
// HTTP headers + request helper
// ---------------------------------------------------------------------------

function platformTag(): string {
  if (process.platform === 'win32') return 'windows';
  if (process.platform === 'darwin') return 'macos';
  return 'linux';
}

export function buildTraeHeaders(
  cred: Pick<EphemeralCredential, 'accessToken' | 'meta'> & { region?: ProviderRegion },
  opts: { requestId?: string; traceId?: string; region?: ProviderRegion } = {},
): Record<string, string> {
  const meta = cred.meta ?? {};
  const region: ProviderRegion = opts.region ?? cred.region ?? 'cn';
  const profile = TRAE_REGION_PROFILES[region] ?? TRAE_REGION_PROFILES.cn;
  const requestId = opts.requestId ?? crypto.randomUUID();
  const traceId = opts.traceId ?? `00-${crypto.randomBytes(8).toString('hex')}-01`;
  return {
    accept: '*/*',
    'accept-language': profile.acceptLanguage,
    authorization: meta.authHeader ?? traeAuthorizationHeader(cred.accessToken),
    'content-type': 'application/json',
    'user-agent': profile.userAgent,
    'x-market-client-id': TRAE_MARKET_CLIENT_ID,
    'x-market-user-id': meta.marketUserId ?? '',
    'x-user-region': profile.userRegion,
    'x-device-id': meta.deviceId ?? '',
    'x-lgw-req-sdk-type': TRAE_SDK_TYPE,
    'package-type': profile.packageType,
    'x-request-id': requestId,
    'x-lscbd-aid': TRAE_MARKET_AID,
    'x-lscbd-platform': platformTag(),
    'app-version': TRAE_APP_VERSION,
    'x-tt-trace-id': traceId,
    'vscode-sessionid': meta.sessionId ?? '',
    'sec-fetch-dest': 'empty',
    'sec-fetch-mode': 'no-cors',
    'sec-fetch-site': 'none',
  };
}

interface TraeHttpReply {
  status: number;
  text: string;
  json: Record<string, unknown> | null;
}

async function traePost(
  fetchFn: ProviderFetch,
  region: ProviderRegion,
  cred: EphemeralCredential,
  pathName: string,
  body: string,
): Promise<TraeHttpReply> {
  const url = `${TRAE_REGION_PROFILES[region].accountBase}${pathName}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: buildTraeHeaders(cred, { region }),
      body,
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = asObj(JSON.parse(text));
    } catch {
      json = null;
    }
    return { status: res.status, text, json };
  } finally {
    clearTimeout(timer);
  }
}

function nested(root: Record<string, unknown> | null, key: string): unknown {
  if (!root) return undefined;
  return root[key] ?? asObj(root.data)?.[key];
}

function readCheckedIn(json: Record<string, unknown> | null): boolean | undefined {
  const value = nested(json, 'checked_in') ?? nested(json, 'checkedIn');
  return typeof value === 'boolean' ? value : undefined;
}

function readClaimCredits(json: Record<string, unknown> | null): number | undefined {
  return (
    finiteNum(nested(json, 'extra_credits')) ??
    finiteNum(nested(json, 'credits')) ??
    finiteNum(nested(json, 'daily_credit')) ??
    finiteNum(nested(json, 'dailyCredit'))
  );
}

function readBusinessCode(json: Record<string, unknown> | null): number | undefined {
  return finiteNum(json?.code);
}

function readMessage(json: Record<string, unknown> | null): string | undefined {
  return str(json?.message) ?? str(json?.msg);
}

function sanitizeCode(value: string): string {
  const cleaned = value.replace(/[^a-zA-Z0-9_.:-]/g, '_').slice(0, 48);
  return cleaned || 'unknown';
}

function redactCredentialSecrets(message: string, cred: EphemeralCredential): string {
  const secrets = [
    cred.accessToken,
    cred.refreshToken,
    cred.meta?.authHeader,
    cred.meta?.deviceId,
    cred.meta?.marketUserId,
    cred.meta?.sessionId,
  ].filter((v): v is string => typeof v === 'string' && v.length > 0);
  let out = message;
  for (const secret of secrets) {
    if (out.includes(secret)) out = out.split(secret).join('[redacted]');
  }
  return out;
}

// ---------------------------------------------------------------------------
// Quota parsing + driver
// ---------------------------------------------------------------------------

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function parseTraeQuota(payload: Record<string, unknown>, nowMs: number = Date.now()): ProviderQuota {
  const rawPacks = payload.user_entitlement_pack_list ?? asObj(payload.data)?.user_entitlement_pack_list;
  if (!Array.isArray(rawPacks)) {
    throw Object.assign(new Error('missing_user_entitlement_pack_list'), { code: 'missing_entitlement_list' });
  }
  const packs = rawPacks.filter((item): item is Record<string, unknown> => Boolean(asObj(item)));
  let remaining = 0;
  let used = 0;
  let total = 0;
  let parseable = 0;
  for (const pack of packs) {
    const base = asObj(pack.entitlement_base_info);
    const limit = finiteNum(asObj(base?.quota)?.credits_limit);
    if (limit === undefined) continue;
    parseable += 1;
    const packUsed = Math.max(0, finiteNum(asObj(pack.usage)?.credits_amount) ?? 0);
    remaining += Math.max(limit - packUsed, 0);
    used += packUsed;
    total += limit;
  }
  if (packs.length > 0 && parseable === 0) {
    throw Object.assign(new Error('no_parseable_quota'), { code: 'no_parseable_quota' });
  }
  return {
    remaining: round2(remaining),
    total: round2(total),
    used: round2(used),
    updatedAt: nowMs,
  };
}

export function createTraeDriver(region: ProviderRegion): QuotaCheckinDriver {
  const providerId = traeProviderId(region);
  const profile = TRAE_REGION_PROFILES[region];

  const runCheckin = async (
    cred: EphemeralCredential,
    fetchFn: ProviderFetch,
    nowMs: number,
  ): Promise<ProviderCheckinResult> => {
    const base = { providerId, region };
    if (cred.region !== region || cred.providerId !== providerId) {
      return {
        ...base,
        ok: false,
        outcome: 'fatal',
        code: 'credential_region_mismatch',
        message: 'Credential region does not match provider region.',
      };
    }
    if (cred.expiresAt && cred.expiresAt <= nowMs) {
      return { ...base, ok: false, outcome: 'auth_required', code: 'token_expired', message: 'Trae login expired; open Trae to sign in again.' };
    }

    // 1) Status pre-check (best-effort; failure does not block claim).
    let probe: TraeHttpReply | null = null;
    try {
      probe = await traePost(fetchFn, region, cred, TRAE_CHECKIN_STATUS_PATH, '{}');
    } catch {
      probe = null;
    }
    if (probe) {
      const probeCode = readBusinessCode(probe.json);
      if (probe.status === 401 || probe.status === 403 || probeCode === 401 || probeCode === 403) {
        return { ...base, ok: false, outcome: 'auth_required', code: `http_${probe.status}`, message: 'Trae login expired; open Trae to sign in again.' };
      }
      if (probe.json && probeCode === CHECKIN_CODE_DEVICE_REJECTED) {
        return {
          ...base,
          ok: false,
          outcome: 'fatal',
          code: 'device_rejected_9074',
          message: 'Trae rejected the device for check-in (code 9074).',
        };
      }
      if (probe.json && probeCode === CHECKIN_CODE_ALREADY) {
        const credits = readClaimCredits(probe.json);
        return {
          ...base,
          ok: true,
          outcome: 'already_checked_in',
          code: 'already_9095',
          ...(credits !== undefined ? { dailyCredit: credits, todayCredit: credits } : {}),
        };
      }
      if (probe.json && probe.status >= 200 && probe.status < 300) {
        if (readBusinessCode(probe.json) === 0 && readCheckedIn(probe.json) === true) {
          const credits = readClaimCredits(probe.json);
          return {
            ...base,
            ok: true,
            outcome: 'already_checked_in',
            code: 'already_status',
            ...(credits !== undefined ? { dailyCredit: credits, todayCredit: credits } : {}),
          };
        }
      }
    }

    // 2) Claim.
    let claim: TraeHttpReply;
    try {
      claim = await traePost(fetchFn, region, cred, TRAE_CHECKIN_PATH, '{}');
    } catch {
      return { ...base, ok: false, outcome: 'retryable', code: 'network', message: 'Trae check-in request failed.' };
    }
    const claimCode = readBusinessCode(claim.json);
    if (claim.status === 401 || claim.status === 403 || claimCode === 401 || claimCode === 403) {
      return { ...base, ok: false, outcome: 'auth_required', code: `http_${claim.status}`, message: 'Trae login expired; open Trae to sign in again.' };
    }
    if (claim.status === 404 || claim.status === 405 || claim.status === 410) {
      return { ...base, ok: false, outcome: 'unsupported', code: `http_${claim.status}`, message: 'Trae check-in is not available for this account.' };
    }
    if (!claim.json) {
      const retryable = claim.status === 429 || claim.status >= 500;
      return {
        ...base,
        ok: false,
        outcome: retryable ? 'retryable' : 'fatal',
        code: retryable ? `http_${claim.status}` : 'non_json',
        message: retryable ? 'Trae check-in temporarily unavailable.' : 'Trae check-in returned an unreadable response.',
      };
    }
    if (claimCode === CHECKIN_CODE_ALREADY) {
      const credits = readClaimCredits(claim.json);
      return {
        ...base,
        ok: true,
        outcome: 'already_checked_in',
        code: 'already_9095',
        ...(credits !== undefined ? { dailyCredit: credits, todayCredit: credits } : {}),
      };
    }
    if (claimCode === CHECKIN_CODE_DEVICE_REJECTED) {
      return {
        ...base,
        ok: false,
        outcome: 'fatal',
        code: 'device_rejected_9074',
        message: 'Trae rejected the device for check-in (code 9074).',
      };
    }
    if (claim.status < 200 || claim.status >= 300) {
      const retryable = claim.status === 429 || claim.status >= 500;
      return {
        ...base,
        ok: false,
        outcome: retryable ? 'retryable' : 'fatal',
        code: `http_${claim.status}`,
        message: redactCredentialSecrets(readMessage(claim.json) ?? 'Trae check-in failed.', cred),
      };
    }
    if (claimCode !== 0) {
      return {
        ...base,
        ok: false,
        outcome: 'fatal',
        code: claimCode !== undefined ? `trae_code_${claimCode}` : 'unexpected_response',
        message: redactCredentialSecrets(readMessage(claim.json) ?? 'Trae check-in failed.', cred),
      };
    }

    // 3) Read-back verification: only checked_in === true counts as real success.
    let readback: TraeHttpReply | null = null;
    try {
      readback = await traePost(fetchFn, region, cred, TRAE_CHECKIN_STATUS_PATH, '{}');
    } catch {
      readback = null;
    }
    if (readback && (readback.status === 401 || readback.status === 403)) {
      return { ...base, ok: false, outcome: 'auth_required', code: `http_${readback.status}`, message: 'Trae login expired; open Trae to sign in again.' };
    }
    if (!readback || !readback.json || readback.status < 200 || readback.status >= 300) {
      return {
        ...base,
        ok: false,
        outcome: 'retryable',
        code: 'readback_unverified',
        message: 'Trae claim was accepted but status read-back failed; retry later.',
      };
    }
    const checked = readCheckedIn(readback.json);
    if (checked === true) {
      const claimCredits = readClaimCredits(claim.json);
      const readbackCredits = readClaimCredits(readback.json);
      const credits = claimCredits ?? readbackCredits;
      return {
        ...base,
        ok: true,
        outcome: 'checked_in_now',
        code: 'claimed',
        ...(credits !== undefined ? { dailyCredit: credits, todayCredit: credits } : {}),
      };
    }
    if (checked === false) {
      return {
        ...base,
        ok: false,
        outcome: 'fatal',
        code: 'not_flipped',
        message: 'Trae claim returned code 0 but status did not flip to checked_in.',
      };
    }
    return {
      ...base,
      ok: false,
      outcome: 'retryable',
      code: 'readback_unverified',
      message: 'Trae claim was accepted but status read-back was unconfirmed; retry later.',
    };
  };

  return {
    id: providerId,
    provider: providerFamilyOf(providerId),
    region,
    capabilities: providerCapabilities(providerId),
    getBizDate(nowMs: number = Date.now()): string {
      return bizDateIn(profile.timezone, nowMs);
    },
    async fetchQuota(
      cred: EphemeralCredential,
      fetchFn: ProviderFetch = defaultProviderFetch,
      nowMs: number = Date.now(),
    ): Promise<ProviderQuota> {
      if (cred.region !== region || cred.providerId !== providerId) {
        throw Object.assign(new Error('trae_credential_region_mismatch'), {
          code: 'credential_region_mismatch',
        });
      }
      let reply: TraeHttpReply;
      try {
        reply = await traePost(fetchFn, region, cred, TRAE_ENTITLEMENT_PATH, '{}');
      } catch {
        throw Object.assign(new Error('trae_quota_network_error'), { code: 'network' });
      }
      if (reply.status === 401 || reply.status === 403) {
        throw Object.assign(new Error('trae_quota_auth_required'), { code: 'auth_required' });
      }
      if (reply.status < 200 || reply.status >= 300 || !reply.json) {
        throw Object.assign(new Error('trae_quota_failed'), { code: `http_${reply.status}` });
      }
      return parseTraeQuota(reply.json, nowMs);
    },
    checkin(
      cred: EphemeralCredential,
      fetchFn: ProviderFetch = defaultProviderFetch,
      nowMs: number = Date.now(),
    ): Promise<ProviderCheckinResult> {
      return runCheckin(cred, fetchFn, nowMs);
    },
  };
}

export function sanitizeTraeErrorCode(code: string | undefined): string {
  return sanitizeCode(code ?? 'unknown');
}
