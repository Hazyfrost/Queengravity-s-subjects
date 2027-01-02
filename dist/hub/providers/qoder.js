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
exports.QoderProviderError = exports.QODER_API_PATHS = exports.QODER_REGION_PROFILES = exports.QODER_DAILY_TIMEZONE = exports.QODER_MACHINE_HOSTNAME = exports.QODER_MACHINE_OS = exports.QODER_DESKTOP_VERSION = exports.QODER_DESKTOP_CLIENT_TYPE = void 0;
exports.qoderProviderId = qoderProviderId;
exports.parseQoderAccountRecord = parseQoderAccountRecord;
exports.decryptQoderDesktopAuth = decryptQoderDesktopAuth;
exports.decryptQoderCliBlob = decryptQoderCliBlob;
exports.createQoderCredentialAdapter = createQoderCredentialAdapter;
exports.deriveQoderId = deriveQoderId;
exports.buildQoderOpenApiHeaders = buildQoderOpenApiHeaders;
exports.buildQoderDesktopHeaders = buildQoderDesktopHeaders;
exports.parseQoderNativeIdentity = parseQoderNativeIdentity;
exports.parseQoderStateIni = parseQoderStateIni;
exports.clearQoderNativeIdentityCache = clearQoderNativeIdentityCache;
exports.qoderNativeIdentityDisabled = qoderNativeIdentityDisabled;
exports.resolveQoderNativeIdentity = resolveQoderNativeIdentity;
exports.parseQoderCampaigns = parseQoderCampaigns;
exports.qoderCampaignIsActiveAt = qoderCampaignIsActiveAt;
exports.isQoderCreditKind = isQoderCreditKind;
exports.isQoderDailyCheckinAt = isQoderDailyCheckinAt;
exports.classifyQoderCampaignAt = classifyQoderCampaignAt;
exports.classifyQoderCampaign = classifyQoderCampaign;
exports.parseQoderQuota = parseQoderQuota;
exports.interpretQoderCampaignClaim = interpretQoderCampaignClaim;
exports.interpretQoderLegacyClaim = interpretQoderLegacyClaim;
exports.createQoderDriver = createQoderDriver;
const crypto = __importStar(require("node:crypto"));
const fs = __importStar(require("node:fs"));
const os = __importStar(require("node:os"));
const path = __importStar(require("node:path"));
const node_child_process_1 = require("node:child_process");
const types_1 = require("./types");
/**
 * Qoder (CN / Global) quota + daily check-in driver.
 *
 * Facts extracted read-only from the reference switcher (`modules/qoder` in
 * NextAgentX/qoder-trae-workbuddy-switch):
 * - Region-isolated endpoints (never cross-region fallback):
 *     CN:     openapi https://openapi.qoder.com.cn | website https://qoder.com.cn
 *     Global: openapi https://openapi.qoder.sh    | website https://qoder.com
 * - Current check-in lives on the campaign platform:
 *     GET  {openapi}/sash/api/v1/me/campaigns
 *     POST {openapi}/sash/api/v1/me/campaigns/{id}/claim  (body `{}`)
 *   Legacy fallback (usually CN DISABLED / Global 404):
 *     GET  {openapi}/sash/api/v1/me/daily-check-in/status
 *     POST {openapi}/sash/api/v1/me/daily-check-in/claim
 * - Quota: GET {openapi}/api/v2/quota/usage (+ best-effort GET /api/v2/user/plan).
 * - Credential sources (read-only, memory-only decryption):
 *     1) Desktop: %APPDATA%/<desktopAppDir>/auth.v1.dat (Chromium v10 AES-256-GCM;
 *        key = DPAPI(Local State os_crypt.encrypted_key after `DPAPI` prefix)).
 *     2) CLI: <HOME>/<cliHomeDir>/.auth/user (plain JSON or AES-128-CBC with
 *        key = iv = machine_id[:16] from sibling `.auth/machine_id`).
 * - Device-targeted campaigns require the official client's native identity bridge
 *   (`runtime-info.exe prod --account-stdin`). When unavailable, all `cosy-machine*`
 *   headers are omitted (never fake them).
 *
 * Compliance: read-only local client access; no mutation of third-party configs/DBs,
 * no machine-id modification, no captcha/risk-control bypass, no concurrent scanning.
 */
// ---------------------------------------------------------------------------
// Constants + small helpers
// ---------------------------------------------------------------------------
exports.QODER_DESKTOP_CLIENT_TYPE = '10';
exports.QODER_DESKTOP_VERSION = '0.4.3';
exports.QODER_MACHINE_OS = 'x86_64_win32';
exports.QODER_MACHINE_HOSTNAME = 'DESKTOP-QODER';
exports.QODER_DAILY_TIMEZONE = 'Asia/Shanghai';
const REQUEST_TIMEOUT_MS = 15000;
const CLAIM_TIMEOUT_MS = 20000;
const DPAPI_TIMEOUT_MS = 5000;
const QODER_DESKTOP_NEGATIVE_TTL_MS = 60000;
const NATIVE_RUN_TIMEOUT_MS = 10000;
const NATIVE_TTL_MS = 30 * 60000;
const NATIVE_NEG_TTL_MS = 5 * 60000;
const MAX_RESPONSE_BYTES = 512 * 1024;
exports.QODER_REGION_PROFILES = {
    cn: {
        openapiBase: 'https://openapi.qoder.com.cn',
        website: 'https://qoder.com.cn',
        domain: 'qoder.com.cn',
        apiUserAgent: 'QoderWork/1.1.64',
        cliHomeDir: '.qoder-cn',
        desktopAppDir: 'com.qodercn.app.stable',
        desktopAppDirs: ['com.qodercn.app.stable', 'Qoder CN'],
        launcherNames: ['Qoder CN', 'QoderCN', 'Qoder'],
        timezone: exports.QODER_DAILY_TIMEZONE,
    },
    global: {
        openapiBase: 'https://openapi.qoder.sh',
        website: 'https://qoder.com',
        domain: 'qoder.com',
        apiUserAgent: 'Qoder/1.1.64',
        cliHomeDir: '.qoder',
        desktopAppDir: 'com.qoder.app.stable',
        launcherNames: ['Qoder'],
        timezone: exports.QODER_DAILY_TIMEZONE,
    },
};
exports.QODER_API_PATHS = {
    quotaUsage: '/api/v2/quota/usage',
    userPlan: '/api/v2/user/plan',
    campaigns: '/sash/api/v1/me/campaigns',
    campaignClaimTemplate: '/sash/api/v1/me/campaigns/{id}/claim',
    checkinStatus: '/sash/api/v1/me/daily-check-in/status',
    checkinClaim: '/sash/api/v1/me/daily-check-in/claim',
};
function qoderProviderId(region) {
    return region === 'global' ? 'qoder-global' : 'qoder-cn';
}
class QoderProviderError extends Error {
    constructor(code, message) {
        super(message ?? code);
        this.name = 'QoderProviderError';
        this.code = code;
    }
}
exports.QoderProviderError = QoderProviderError;
function asObj(v) {
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
}
function str(v) {
    if (typeof v !== 'string')
        return undefined;
    const trimmed = v.trim();
    return trimmed ? trimmed : undefined;
}
function scalarString(v) {
    if (typeof v === 'string')
        return str(v);
    if (typeof v === 'number' && Number.isFinite(v))
        return String(v);
    return undefined;
}
function asNumber(v) {
    if (typeof v === 'number' && Number.isFinite(v))
        return v;
    if (typeof v === 'string' && v.trim() !== '') {
        const n = Number(v.trim());
        if (Number.isFinite(n))
            return n;
    }
    return undefined;
}
function asInt(v) {
    const n = asNumber(v);
    return n === undefined ? undefined : Math.round(n);
}
function sanitizeQoderCode(code) {
    const cleaned = String(code ?? 'unknown').replace(/[^a-zA-Z0-9_.:-]/g, '_').slice(0, 64);
    return cleaned || 'unknown';
}
function resultFor(region, outcome, code, extra = {}) {
    const ok = outcome === 'checked_in_now' || outcome === 'already_checked_in';
    return {
        ok,
        outcome,
        providerId: qoderProviderId(region),
        region,
        code: sanitizeQoderCode(code),
        ...extra,
    };
}
// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------
function homeDir(env) {
    return env.USERPROFILE?.trim() || env.HOME?.trim() || os.homedir();
}
function roamingBase(env) {
    if (env.APPDATA?.trim())
        return env.APPDATA.trim();
    if (process.platform === 'darwin')
        return path.join(homeDir(env), 'Library', 'Application Support');
    if (process.platform === 'linux')
        return env.XDG_CONFIG_HOME?.trim() || path.join(homeDir(env), '.config');
    return path.join(homeDir(env), 'AppData', 'Roaming');
}
function localAppData(env) {
    if (env.LOCALAPPDATA?.trim())
        return env.LOCALAPPDATA.trim();
    return path.join(homeDir(env), 'AppData', 'Local');
}
function pickDesktopAppDir(region, env) {
    const profile = exports.QODER_REGION_PROFILES[region];
    const base = roamingBase(env);
    const candidates = profile.desktopAppDirs ?? [profile.desktopAppDir];
    const dirs = candidates.map((name) => path.join(base, name));
    let firstExistingDir = null;
    for (const dir of dirs) {
        try {
            if (fs.statSync(path.join(dir, 'auth.v1.dat')).isFile())
                return dir;
        }
        catch {
            /* next candidate */
        }
        if (!firstExistingDir) {
            try {
                if (fs.statSync(dir).isDirectory())
                    firstExistingDir = dir;
            }
            catch {
                /* next candidate */
            }
        }
    }
    return firstExistingDir ?? dirs[0] ?? path.join(base, profile.desktopAppDir);
}
function resolveQoderPaths(region, opts) {
    const env = opts.env ?? process.env;
    const profile = exports.QODER_REGION_PROFILES[region];
    const override = opts.pathOverrides?.[region] ?? {};
    const appDir = pickDesktopAppDir(region, env);
    const cliHome = path.join(homeDir(env), profile.cliHomeDir);
    return {
        appDir,
        desktopAuthFile: override.desktopAuthFile ?? path.join(appDir, 'auth.v1.dat'),
        desktopLocalStateFile: override.desktopLocalStateFile ?? path.join(appDir, 'Local State'),
        cliAuthFile: override.cliAuthFile ?? path.join(cliHome, '.auth', 'user'),
        cliMachineIdFile: override.cliMachineIdFile ?? path.join(cliHome, '.auth', 'machine_id'),
    };
}
const QODER_TOKEN_PREFIXES = ['drt-', 'jrt-', 'dt-', 'jt-', 'pt-'];
function isRecognizedQoderToken(token) {
    return QODER_TOKEN_PREFIXES.some((prefix) => token.startsWith(prefix));
}
function isQoderAccessToken(token) {
    return token.startsWith('dt-') || token.startsWith('jt-');
}
function expiresAtToMs(v) {
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        return v < 1e12 ? Math.round(v * 1000) : Math.round(v);
    }
    const text = str(v);
    if (!text)
        return undefined;
    const n = Number(text);
    if (Number.isFinite(n) && n > 0)
        return n < 1e12 ? Math.round(n * 1000) : Math.round(n);
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? parsed : undefined;
}
function parseQoderAccountRecord(raw) {
    const obj = asObj(raw);
    if (!obj)
        return null;
    const accessToken = str(obj.token) ?? str(obj.accessToken) ?? str(obj.access_token);
    const refreshToken = str(obj.refreshToken) ?? str(obj.refresh_token);
    const personalToken = str(obj.personalToken) ?? str(obj.personal_token);
    const tokens = [accessToken, refreshToken, personalToken].filter((v) => Boolean(v));
    if (!tokens.some(isRecognizedQoderToken))
        return null;
    const user = asObj(obj.user);
    const uid = scalarString(user?.id) ??
        scalarString(user?.user_id) ??
        scalarString(user?.uid) ??
        scalarString(obj.uid) ??
        scalarString(obj.user_id) ??
        scalarString(obj.userId);
    if (!uid)
        return null;
    const expiresAt = expiresAtToMs(obj.expiresAt ?? obj.expires_at ?? obj.expire_time ?? obj.expireTime);
    const refreshExpiresAt = expiresAtToMs(obj.refresh_token_expire_time ??
        obj.refreshTokenExpiresAt ??
        obj.refresh_expires_at ??
        obj.refreshExpireTime);
    const effectiveExpiresAt = refreshToken && refreshExpiresAt !== undefined && (expiresAt === undefined || refreshExpiresAt > expiresAt)
        ? refreshExpiresAt
        : expiresAt;
    return {
        uid,
        ...(accessToken ? { accessToken } : {}),
        ...(refreshToken ? { refreshToken } : {}),
        ...(personalToken ? { personalToken } : {}),
        ...(effectiveExpiresAt !== undefined ? { expiresAt: effectiveExpiresAt } : {}),
    };
}
/** Decrypt Qt/Electron Chromium `v10` AES-256-GCM blob. Returns UTF-8 plaintext or null. */
function decryptQoderDesktopAuth(blob, key) {
    const buf = Buffer.from(blob);
    const keyBuf = Buffer.from(key);
    if (keyBuf.length !== 32 || buf.length < 31)
        return null;
    if (buf.subarray(0, 3).toString('utf8') !== 'v10')
        return null;
    const nonce = buf.subarray(3, 15);
    const body = buf.subarray(15);
    const tag = body.subarray(body.length - 16);
    const ciphertext = body.subarray(0, body.length - 16);
    try {
        const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, nonce);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    }
    catch {
        return null;
    }
}
/** Decrypt Qoder CLI credential blob (base64 AES-128-CBC, key = iv = machine_id[:16]). */
function decryptQoderCliBlob(blob, machineId) {
    const raw = (typeof blob === 'string' ? blob : Buffer.from(blob).toString('utf8')).trim();
    if (!raw)
        return null;
    const midBytes = Buffer.from(machineId.trim(), 'utf8');
    if (midBytes.length < 16)
        return null;
    const key = midBytes.subarray(0, 16);
    let decoded;
    try {
        decoded = Buffer.from(raw, 'base64');
    }
    catch {
        return null;
    }
    if (!decoded.length)
        return null;
    try {
        const decipher = crypto.createDecipheriv('aes-128-cbc', key, key);
        decipher.setAutoPadding(true);
        return Buffer.concat([decipher.update(decoded), decipher.final()]).toString('utf8');
    }
    catch {
        return null;
    }
}
const DPAPI_PS_SCRIPT = [
    'Add-Type -AssemblyName System.Security;',
    '$raw = [Console]::In.ReadToEnd().Trim();',
    'if (-not $raw) { exit 1 };',
    '$bytes = [Convert]::FromBase64String($raw);',
    '$out = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);',
    '[Convert]::ToBase64String($out)',
].join(' ');
function defaultDpapiUnprotect(encrypted) {
    if (process.platform !== 'win32')
        return Promise.resolve(null);
    return new Promise((resolve) => {
        let settled = false;
        const finish = (value) => {
            if (settled)
                return;
            settled = true;
            resolve(value);
        };
        let child;
        try {
            child = (0, node_child_process_1.spawn)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', DPAPI_PS_SCRIPT], {
                windowsHide: true,
                stdio: ['pipe', 'pipe', 'ignore'],
            });
        }
        catch {
            finish(null);
            return;
        }
        const timer = setTimeout(() => {
            try {
                child.kill();
            }
            catch {
                /* ignore */
            }
            finish(null);
        }, DPAPI_TIMEOUT_MS);
        const chunks = [];
        child.stdout?.on('data', (chunk) => {
            if (chunks.reduce((sum, c) => sum + c.length, 0) < 64 * 1024)
                chunks.push(chunk);
        });
        child.on('error', () => {
            clearTimeout(timer);
            finish(null);
        });
        child.on('close', () => {
            clearTimeout(timer);
            const out = Buffer.concat(chunks).toString('utf8').trim();
            if (!out)
                return finish(null);
            try {
                finish(Buffer.from(out, 'base64'));
            }
            catch {
                finish(null);
            }
        });
        try {
            child.stdin?.end(encrypted.toString('base64'));
        }
        catch {
            clearTimeout(timer);
            finish(null);
        }
    });
}
function readDesktopMaterial(region, opts) {
    const paths = resolveQoderPaths(region, opts);
    let blob;
    try {
        blob = fs.readFileSync(paths.desktopAuthFile);
    }
    catch {
        return null;
    }
    if (!blob.length)
        return null;
    try {
        const localState = asObj(JSON.parse(fs.readFileSync(paths.desktopLocalStateFile, 'utf8')));
        const encryptedKeyB64 = str(asObj(localState?.os_crypt)?.encrypted_key);
        if (!encryptedKeyB64)
            return null;
        const encryptedKey = Buffer.from(encryptedKeyB64, 'base64');
        if (encryptedKey.length < 6 || encryptedKey.subarray(0, 5).toString('utf8') !== 'DPAPI')
            return null;
        return { blob, encryptedKey: encryptedKey.subarray(5) };
    }
    catch {
        return null;
    }
}
function parseDesktopPlain(blob, key) {
    if (!key || key.length !== 32)
        return null;
    const plain = decryptQoderDesktopAuth(blob, Buffer.from(key));
    if (!plain)
        return null;
    let parsed;
    try {
        parsed = JSON.parse(plain.trim());
    }
    catch {
        return null;
    }
    return parseQoderAccountRecord(parsed);
}
function fileStatSignature(file) {
    try {
        const stat = fs.statSync(file);
        return stat.isFile() ? `${stat.mtimeMs}:${stat.size}` : 'other';
    }
    catch {
        return 'missing';
    }
}
function desktopCacheSignature(paths) {
    return `${fileStatSignature(paths.desktopAuthFile)}|${fileStatSignature(paths.desktopLocalStateFile)}`;
}
async function readDesktopAccountFromMaterial(material, opts, keyPromise) {
    let key = null;
    try {
        if (keyPromise) {
            key = await keyPromise;
        }
        else {
            const unprotect = opts?.dpapiUnprotect ?? defaultDpapiUnprotect;
            key = await unprotect(material.encryptedKey);
        }
    }
    catch {
        return null;
    }
    if (!key || !Buffer.isBuffer(key) || key.length !== 32)
        return null;
    return parseDesktopPlain(material.blob, Buffer.from(key));
}
async function readDesktopAccount(region, opts) {
    const material = readDesktopMaterial(region, opts);
    if (!material)
        return null;
    return readDesktopAccountFromMaterial(material, opts);
}
function readCliAccount(region, opts) {
    const paths = resolveQoderPaths(region, opts);
    let bytes;
    try {
        bytes = fs.readFileSync(paths.cliAuthFile);
    }
    catch {
        return null;
    }
    if (!bytes.length)
        return null;
    let text;
    if (bytes[0] === 0x7b) {
        text = bytes.toString('utf8');
    }
    else {
        let machineId;
        try {
            machineId = fs.readFileSync(paths.cliMachineIdFile, 'utf8').trim();
        }
        catch {
            return null;
        }
        if (Buffer.byteLength(machineId, 'utf8') < 16)
            return null;
        const plain = decryptQoderCliBlob(bytes, machineId);
        if (!plain)
            return null;
        text = plain;
    }
    let parsed;
    try {
        parsed = JSON.parse(text.trim());
    }
    catch {
        return null;
    }
    return parseQoderAccountRecord(parsed);
}
function credentialFromAccount(region, record, source) {
    if (!record.accessToken || !isQoderAccessToken(record.accessToken))
        return null;
    return {
        providerId: qoderProviderId(region),
        region,
        uid: record.uid,
        accessToken: record.accessToken,
        ...(record.refreshToken ? { refreshToken: record.refreshToken } : {}),
        ...(record.expiresAt !== undefined ? { expiresAt: record.expiresAt } : {}),
        meta: { source },
    };
}
function statMtime(file) {
    try {
        const stat = fs.statSync(file);
        return stat.isFile() ? stat.mtimeMs : null;
    }
    catch {
        return null;
    }
}
const accounts_1 = require("./accounts");
function qoderCredentialStatus(credential, nowMs = Date.now()) {
    const expiresAt = normalizeQoderExpiryMs(credential.expiresAt) ?? credential.expiresAt;
    const hasExpiry = typeof expiresAt === 'number' && Number.isFinite(expiresAt);
    if (hasExpiry && expiresAt <= nowMs) {
        return {
            loggedIn: false,
            status: 'expired',
            expiresAt: expiresAt,
        };
    }
    return {
        loggedIn: true,
        status: 'logged_in',
        ...(hasExpiry ? { expiresAt: expiresAt } : {}),
    };
}
function anyQoderCredentialFileExists(region, opts) {
    const paths = resolveQoderPaths(region, opts);
    return (statMtime(paths.desktopAuthFile) !== null ||
        statMtime(paths.cliAuthFile) !== null);
}
function createQoderCredentialAdapter(region, opts = {}) {
    const providerId = qoderProviderId(region);
    const desktopCache = new Map();
    const desktopInFlight = new Map();
    const scopedOpts = (profileId) => {
        if (!profileId)
            return opts;
        if (!path.isAbsolute(profileId))
            return null;
        return {
            ...opts,
            pathOverrides: {
                ...(opts.pathOverrides ?? {}),
                [region]: (0, accounts_1.getQoderProfilePathOverrides)(profileId),
            },
        };
    };
    const scopeCacheKey = (profileId, paths) => `${profileId ?? ''}|${paths.desktopAuthFile}|${paths.desktopLocalStateFile}`;
    const rememberDesktopAccount = (cacheKey, signature, account) => {
        desktopCache.set(cacheKey, {
            signature,
            account,
            negativeUntilMs: account ? 0 : Date.now() + QODER_DESKTOP_NEGATIVE_TTL_MS,
        });
    };
    const cachedDesktopAccount = (cacheKey, signature) => {
        const cached = desktopCache.get(cacheKey);
        if (!cached || cached.signature !== signature)
            return { hit: false, account: null };
        if (cached.account !== null)
            return { hit: true, account: cached.account };
        if (Date.now() < cached.negativeUntilMs)
            return { hit: true, account: null };
        return { hit: false, account: null };
    };
    const scheduleDesktopRefresh = (cacheKey, signature, effective, material, keyPromise) => {
        const existing = desktopInFlight.get(cacheKey);
        if (existing && existing.signature === signature)
            return;
        const ticket = { signature };
        const task = material
            ? readDesktopAccountFromMaterial(material, effective, keyPromise)
            : Promise.resolve(null);
        void task
            .then((account) => {
            if (desktopInFlight.get(cacheKey) !== ticket)
                return;
            desktopInFlight.delete(cacheKey);
            rememberDesktopAccount(cacheKey, signature, account);
            if (account) {
                try {
                    effective.onDesktopCredentialResolved?.();
                }
                catch {
                    /* refresh listeners must not break credential status reads */
                }
            }
        })
            .catch(() => {
            if (desktopInFlight.get(cacheKey) !== ticket)
                return;
            desktopInFlight.delete(cacheKey);
            rememberDesktopAccount(cacheKey, signature, null);
        });
        desktopInFlight.set(cacheKey, ticket);
    };
    return {
        providerId,
        region,
        async getAccessCredential(profileId) {
            const effective = scopedOpts(profileId);
            if (!effective)
                return null;
            const paths = resolveQoderPaths(region, effective);
            const cacheKey = scopeCacheKey(profileId, paths);
            const signature = desktopCacheSignature(paths);
            // Priority: non-expired desktop app then CLI; fall back to CLI if desktop is expired.
            const desktop = await readDesktopAccount(region, effective);
            const desktopCred = desktop ? credentialFromAccount(region, desktop, 'desktop') : null;
            if (desktop)
                rememberDesktopAccount(cacheKey, signature, desktop);
            if (desktopCred && qoderCredentialStatus(desktopCred).loggedIn) {
                return desktopCred;
            }
            const cli = readCliAccount(region, effective);
            const cliCred = cli ? credentialFromAccount(region, cli, 'cli') : null;
            if (cliCred)
                return cliCred;
            return desktopCred;
        },
        getCredentialStatus(profileId) {
            const effective = scopedOpts(profileId);
            if (!effective)
                return { loggedIn: false, status: 'missing' };
            const paths = resolveQoderPaths(region, effective);
            const signature = desktopCacheSignature(paths);
            const cacheKey = scopeCacheKey(profileId, paths);
            let desktop;
            const inFlight = desktopInFlight.get(cacheKey);
            const cached = cachedDesktopAccount(cacheKey, signature);
            if (cached.hit) {
                desktop = cached.account;
            }
            else if (inFlight && inFlight.signature === signature) {
                // Async refresh already in progress for this exact file signature.
                desktop = undefined;
            }
            else if (effective.dpapiUnprotect) {
                // Synchronous injected DPAPI seams (tests) keep their original immediate behavior;
                // Promise-returning seams use the non-blocking async cache path.
                const material = readDesktopMaterial(region, effective);
                if (material) {
                    let maybe = null;
                    try {
                        maybe = effective.dpapiUnprotect(material.encryptedKey);
                    }
                    catch {
                        maybe = null;
                    }
                    if (maybe && typeof maybe.then === 'function') {
                        scheduleDesktopRefresh(cacheKey, signature, effective, material, maybe);
                        desktop = undefined;
                    }
                    else {
                        const resolved = maybe;
                        const key = Buffer.isBuffer(resolved) && resolved.length === 32 ? Buffer.from(resolved) : null;
                        desktop = key ? parseDesktopPlain(material.blob, key) : null;
                    }
                }
                else {
                    desktop = null;
                }
            }
            else {
                // Default production path: never spawn PowerShell synchronously from status reads.
                if (signature.split('|')[0] !== 'missing') {
                    const material = readDesktopMaterial(region, effective);
                    if (material) {
                        scheduleDesktopRefresh(cacheKey, signature, effective, material);
                    }
                    else {
                        rememberDesktopAccount(cacheKey, signature, null);
                    }
                }
                desktop = undefined;
            }
            let desktopStatus = null;
            if (desktop) {
                const cred = credentialFromAccount(region, desktop, 'desktop');
                if (cred) {
                    desktopStatus = qoderCredentialStatus(cred);
                    if (desktopStatus.loggedIn)
                        return desktopStatus;
                }
            }
            const cli = readCliAccount(region, effective);
            if (cli) {
                const cred = credentialFromAccount(region, cli, 'cli');
                if (cred) {
                    const cliStatus = qoderCredentialStatus(cred);
                    if (cliStatus.loggedIn || !desktopStatus)
                        return cliStatus;
                }
            }
            if (desktopStatus)
                return desktopStatus;
            // During async DPAPI warmup (`desktop === undefined`), report `unverified`
            // instead of falsely marking existing credentials as `invalid`.
            if (desktop === undefined && anyQoderCredentialFileExists(region, effective)) {
                return { loggedIn: false, status: 'unverified' };
            }
            if (anyQoderCredentialFileExists(region, effective)) {
                return { loggedIn: false, status: 'invalid' };
            }
            return { loggedIn: false, status: 'missing' };
        },
        getCredentialMtimeMs(profileId) {
            const effective = scopedOpts(profileId);
            if (!effective)
                return null;
            const paths = resolveQoderPaths(region, effective);
            const times = [
                statMtime(paths.desktopAuthFile),
                statMtime(paths.desktopLocalStateFile),
                statMtime(paths.cliAuthFile),
                statMtime(paths.cliMachineIdFile),
            ].filter((t) => t !== null);
            return times.length ? Math.max(...times) : null;
        },
    };
}
// ---------------------------------------------------------------------------
// Headers
// ---------------------------------------------------------------------------
function deriveQoderId(uid, salt) {
    return crypto.createHash('md5').update(`${salt}:${uid}`, 'utf8').digest('hex');
}
function requestIdFor(uid, nowMs) {
    const suffix = String(Math.abs(Math.floor(nowMs)) % 1000000).padStart(6, '0');
    return `${deriveQoderId(uid, 'req')}-${suffix}`;
}
function buildQoderOpenApiHeaders(region, uid, accessToken, nowMs = Date.now()) {
    const profile = exports.QODER_REGION_PROFILES[region];
    return {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/plain, */*',
        'User-Agent': profile.apiUserAgent,
        Authorization: `Bearer ${accessToken}`,
        'X-Request-ID': requestIdFor(uid, nowMs),
        'X-Machine-ID': deriveQoderId(uid, 'machine'),
        'X-Session-ID': deriveQoderId(uid, 'session'),
        Origin: profile.website,
        Referer: `${profile.website}/`,
    };
}
function buildQoderDesktopHeaders(region, uid, accessToken, identity, nowMs = Date.now(), desktopVersion = exports.QODER_DESKTOP_VERSION) {
    const profile = exports.QODER_REGION_PROFILES[region];
    const headers = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/plain, */*',
        'User-Agent': 'Qoder',
        Authorization: `Bearer ${accessToken}`,
        'X-Request-ID': requestIdFor(uid, nowMs),
        'X-Machine-ID': deriveQoderId(uid, 'machine'),
        'X-Session-ID': deriveQoderId(uid, 'session'),
        Origin: profile.website,
        Referer: `${profile.website}/`,
        'cosy-clienttype': exports.QODER_DESKTOP_CLIENT_TYPE,
        'cosy-version': desktopVersion,
    };
    const validIdentity = parseQoderNativeIdentity(identity);
    if (validIdentity) {
        headers['cosy-machineid'] = deriveQoderId(uid, 'machine');
        headers['cosy-machinetoken'] = validIdentity.machineToken;
        headers['cosy-machinetype'] = validIdentity.machineType;
        headers['cosy-machinecode'] = validIdentity.machineCode;
        headers['cosy-machineos'] = exports.QODER_MACHINE_OS;
        headers['cosy-machinehostname'] = exports.QODER_MACHINE_HOSTNAME;
    }
    return headers;
}
function parseQoderNativeIdentity(payload) {
    const obj = asObj(payload);
    if (!obj)
        return null;
    const machineToken = str(obj.machineToken);
    const machineType = str(obj.machineType);
    const machineCode = str(obj.machineCode);
    if (!machineToken || !machineType || !machineCode)
        return null;
    return { machineToken, machineType, machineCode };
}
function decodeIniBytes(input) {
    if (typeof input === 'string')
        return input;
    const bytes = Buffer.from(input);
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
        const chars = [];
        for (let i = 2; i + 1 < bytes.length; i += 2) {
            chars.push(String.fromCharCode(bytes[i] | (bytes[i + 1] << 8)));
        }
        return chars.join('');
    }
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
        const chars = [];
        for (let i = 2; i + 1 < bytes.length; i += 2) {
            chars.push(String.fromCharCode((bytes[i] << 8) | bytes[i + 1]));
        }
        return chars.join('');
    }
    const body = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
        ? bytes.subarray(3)
        : bytes;
    try {
        return body.toString('utf8');
    }
    catch {
        return null;
    }
}
/** Parse Qoder launcher `state.ini` (UTF-8 / UTF-8-BOM / UTF-16LE / UTF-16BE), key `installDir` case-insensitive. */
function parseQoderStateIni(input) {
    const text = decodeIniBytes(input);
    if (!text)
        return null;
    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        const eq = line.indexOf('=');
        if (eq < 0)
            continue;
        const key = line.slice(0, eq).trim();
        if (key.toLowerCase() !== 'installdir')
            continue;
        const value = line.slice(eq + 1).trim().replace(/^"+|"+$/g, '').trim();
        if (value)
            return value;
    }
    return null;
}
const nativeCache = new Map();
function clearQoderNativeIdentityCache() {
    nativeCache.clear();
}
function qoderNativeIdentityDisabled(env = process.env) {
    const raw = env.QODER_NATIVE_IDENTITY ??
        env.ANTIGRAVITY_QODER_NATIVE_IDENTITY ??
        env.BUDDY_SWITCH_QODER_NATIVE_IDENTITY ??
        '';
    return ['0', 'false', 'no'].includes(raw.trim().toLowerCase());
}
function componentFileNames() {
    return process.platform === 'win32' ? ['runtime-info.exe'] : ['runtime-info'];
}
function runtimeInfoInUmidDir(umidDir) {
    for (const name of componentFileNames()) {
        const candidate = path.join(umidDir, name);
        try {
            if (fs.statSync(candidate).isFile())
                return candidate;
        }
        catch {
            /* next */
        }
    }
    return null;
}
function runtimeInfoInInstallDir(installDir) {
    return runtimeInfoInUmidDir(path.join(installDir, 'resources', 'umid'));
}
function findQoderRuntimeInfoExe(region, env) {
    const explicitDirs = [
        env.QODER_UMID_DIR?.trim(),
        env.ANTIGRAVITY_QODER_UMID_DIR?.trim(),
        env.BUDDY_SWITCH_QODER_UMID_DIR?.trim(),
    ].filter((v) => Boolean(v));
    for (const dir of explicitDirs) {
        const found = runtimeInfoInUmidDir(dir);
        if (found)
            return found;
    }
    const profile = exports.QODER_REGION_PROFILES[region];
    const local = localAppData(env);
    for (const name of profile.launcherNames) {
        for (const launcher of [`${name} Launcher`, 'Launcher']) {
            const ini = path.join(local, name, launcher, 'state.ini');
            try {
                const installDir = parseQoderStateIni(fs.readFileSync(ini));
                if (!installDir)
                    continue;
                const found = runtimeInfoInInstallDir(installDir);
                if (found)
                    return found;
            }
            catch {
                /* try next launcher location */
            }
        }
    }
    for (const name of profile.launcherNames) {
        const found = runtimeInfoInInstallDir(path.join(local, 'Programs', name));
        if (found)
            return found;
    }
    return null;
}
function runQoderRuntimeInfo(exe, uid, timeoutMs = NATIVE_RUN_TIMEOUT_MS) {
    return new Promise((resolve) => {
        let settled = false;
        const finish = (value) => {
            if (settled)
                return;
            settled = true;
            resolve(value);
        };
        let child;
        try {
            child = (0, node_child_process_1.spawn)(exe, ['prod', '--account-stdin'], {
                cwd: path.dirname(exe),
                windowsHide: true,
                stdio: ['pipe', 'pipe', 'ignore'],
            });
        }
        catch {
            finish(null);
            return;
        }
        const timer = setTimeout(() => {
            try {
                child.kill();
            }
            catch {
                /* ignore */
            }
            finish(null);
        }, timeoutMs);
        const chunks = [];
        child.stdout?.on('data', (chunk) => {
            if (chunks.reduce((sum, c) => sum + c.length, 0) < MAX_RESPONSE_BYTES)
                chunks.push(chunk);
        });
        child.on('error', () => {
            clearTimeout(timer);
            finish(null);
        });
        child.on('close', () => {
            clearTimeout(timer);
            const stdout = Buffer.concat(chunks).toString('utf8');
            for (const line of stdout.split(/\r?\n/)) {
                const trimmed = line.trim();
                if (!trimmed.startsWith('{'))
                    continue;
                try {
                    const identity = parseQoderNativeIdentity(JSON.parse(trimmed));
                    if (identity)
                        return finish(identity);
                }
                catch {
                    /* keep scanning lines */
                }
            }
            finish(null);
        });
        try {
            // Same wire shape as the official client: {"account":"<uid>"} followed by a trailing space.
            const stdin = `${JSON.stringify({ account: String(uid).replace(/"/g, '') })} `;
            child.stdin?.end(stdin);
        }
        catch {
            /* ignore */
        }
    });
}
async function resolveQoderNativeIdentity(region, uid, opts = {}) {
    const env = opts.env ?? process.env;
    if (opts.disabled || qoderNativeIdentityDisabled(env))
        return null;
    const now = opts.now ?? Date.now;
    const hasExplicitDir = Boolean(env.QODER_UMID_DIR?.trim() ||
        env.ANTIGRAVITY_QODER_UMID_DIR?.trim() ||
        env.BUDDY_SWITCH_QODER_UMID_DIR?.trim());
    if (process.platform !== 'win32' && !hasExplicitDir)
        return null;
    if (!opts.force) {
        const cached = nativeCache.get(region);
        if (cached) {
            const ttl = cached.value ? NATIVE_TTL_MS : NATIVE_NEG_TTL_MS;
            if (now() - cached.at < ttl)
                return cached.value;
        }
    }
    const exe = findQoderRuntimeInfoExe(region, env);
    const value = exe ? await runQoderRuntimeInfo(exe, uid, opts.timeoutMs ?? NATIVE_RUN_TIMEOUT_MS) : null;
    nativeCache.set(region, { at: now(), value });
    return value;
}
function placementsText(placements) {
    let titleZh = '';
    let titleEn = '';
    let descZh = '';
    let detailUrl = '';
    let buttonText = '';
    if (!Array.isArray(placements)) {
        return { titleZh, titleEn, descZh, detailUrl, buttonText };
    }
    for (const placement of placements) {
        const content = asObj(asObj(placement)?.content);
        if (!content)
            continue;
        const zh = asObj(content.zh);
        const en = asObj(content.en);
        if (!titleZh)
            titleZh = str(zh?.title) ?? '';
        if (!titleEn)
            titleEn = str(en?.title) ?? '';
        if (!descZh)
            descZh = str(zh?.description) ?? '';
        if (!detailUrl)
            detailUrl = str(zh?.detailUrl) ?? str(en?.detailUrl) ?? '';
        if (!buttonText)
            buttonText = str(zh?.buttonText) ?? str(en?.buttonText) ?? '';
    }
    return { titleZh, titleEn, descZh, detailUrl, buttonText };
}
function parseQoderCampaignItem(raw) {
    const obj = asObj(raw);
    if (!obj)
        return null;
    const campaignId = scalarString(obj.campaignId) ?? scalarString(obj.campaign_id) ?? '';
    const campaignKey = scalarString(obj.campaignKey) ?? scalarString(obj.campaign_key) ?? '';
    if (!campaignId && !campaignKey)
        return null;
    const text = placementsText(obj.placements);
    const benefit = asObj(obj.benefit);
    return {
        campaignId,
        campaignKey,
        title: text.titleZh || text.titleEn,
        description: text.descZh,
        detailUrl: text.detailUrl,
        buttonText: text.buttonText,
        actionType: scalarString(obj.actionType) ?? scalarString(obj.action_type) ?? '',
        claimStatus: (scalarString(obj.claimStatus) ?? scalarString(obj.claim_status) ?? '').toUpperCase(),
        benefitKind: (str(benefit?.kind) ?? '').trim(),
        benefitAmount: asInt(benefit?.amount) ?? 0,
        requiredAchievementKey: scalarString(obj.requiredAchievementKey) ?? scalarString(obj.required_achievement_key) ?? '',
        achievementCompleted: obj.achievementCompleted === true || obj.achievement_completed === true,
        unavailableReason: scalarString(obj.unavailableReason) ?? scalarString(obj.unavailable_reason) ?? '',
        startAt: asInt(obj.startAt) ?? asInt(obj.start_at) ?? 0,
        endAt: asInt(obj.endAt) ?? asInt(obj.end_at) ?? 0,
    };
}
function parseQoderCampaigns(payload) {
    const root = asObj(payload);
    if (!root)
        return { showCampaign: false, claimable: false, campaignUrl: '', items: [] };
    const hasAny = (o) => 'campaigns' in o || 'showCampaign' in o || 'claimable' in o || 'campaignUrl' in o;
    const data = asObj(root.data);
    const source = !hasAny(root) && data ? data : root;
    const rows = Array.isArray(source.campaigns) ? source.campaigns : [];
    const items = [];
    for (const row of rows) {
        const item = parseQoderCampaignItem(row);
        if (item)
            items.push(item);
    }
    return {
        showCampaign: source.showCampaign === true,
        claimable: source.claimable === true,
        campaignUrl: str(source.campaignUrl) ?? '',
        items,
    };
}
function qoderCampaignIsActiveAt(item, nowSec) {
    if (item.startAt > 0 && nowSec < item.startAt)
        return false;
    if (item.endAt > 0 && nowSec >= item.endAt)
        return false;
    return true;
}
function isQoderCreditKind(item) {
    const kind = item.benefitKind.trim().toUpperCase();
    return kind === '' || kind === 'CREDITS';
}
const ONE_TIME_PROMO_KEYWORDS = [
    '限时体验',
    '首购',
    '体验包',
    '新人',
    '新手',
    '升级包',
    'trial',
    'welcome',
    'experience',
    'promo',
    'package',
];
const DAILY_CHECKIN_KEYWORDS = [
    '每天',
    '每日',
    '签到',
    '打卡',
    'daily',
    'checkin',
    'check-in',
    'check in',
    'everyday',
    'every day',
];
function isQoderDailyCheckinAt(item, nowSec) {
    if (!isQoderCreditKind(item) || !qoderCampaignIsActiveAt(item, nowSec))
        return false;
    const titleLower = item.title.toLowerCase();
    const descLower = item.description.toLowerCase();
    const keyLower = item.campaignKey.toLowerCase();
    if (ONE_TIME_PROMO_KEYWORDS.some((kw) => titleLower.includes(kw) || descLower.includes(kw)))
        return false;
    const hasDailyKw = DAILY_CHECKIN_KEYWORDS.some((kw) => titleLower.includes(kw) || descLower.includes(kw) || keyLower.includes(kw));
    const duration = item.startAt > 0 && item.endAt > item.startAt ? item.endAt - item.startAt : 0;
    const isDailyDuration = duration > 0 && duration <= 90000;
    return hasDailyKw || isDailyDuration;
}
function classifyQoderCampaignAt(item, nowSec) {
    if (!qoderCampaignIsActiveAt(item, nowSec))
        return 'view';
    const actionType = item.actionType.trim().toUpperCase();
    const actionable = actionType === '' || actionType === 'CLAIM_BENEFIT';
    // Classify CLAIMED BEFORE action_type filtering: Qoder downgrades actionType to
    // VIEW_DETAILS after a successful claim. A claimed daily campaign must still be 'already'.
    if (item.claimStatus === 'CLAIMED') {
        return isQoderDailyCheckinAt(item, nowSec) ? 'already' : 'view';
    }
    if (!actionable)
        return 'view';
    if (item.claimStatus !== 'CLAIMABLE') {
        const reason = item.unavailableReason.trim().toUpperCase();
        if (reason === 'REDEMPTION_CODE_OUT_OF_STOCK')
            return 'pending';
        if (reason === 'ACHIEVEMENT_NOT_COMPLETED')
            return 'locked';
        if (!item.achievementCompleted)
            return 'locked';
        return 'view';
    }
    return 'claimable';
}
function classifyQoderCampaign(item, nowMs = Date.now()) {
    return classifyQoderCampaignAt(item, Math.floor(nowMs / 1000));
}
// ---------------------------------------------------------------------------
// Quota parsing (pure)
// ---------------------------------------------------------------------------
const EXPIRY_MS_PLAUSIBLE_MIN = 1000000000000;
const EXPIRY_MS_PLAUSIBLE_MAX = 4102444800000;
function normalizeQoderExpiryMs(value) {
    if (typeof value === 'string') {
        const text = value.trim();
        if (!text)
            return undefined;
        const numeric = Number(text);
        if (Number.isFinite(numeric))
            return normalizeQoderExpiryMs(numeric);
        const parsed = Date.parse(text);
        if (!Number.isFinite(parsed))
            return undefined;
        return normalizeQoderExpiryMs(parsed);
    }
    const n = asNumber(value);
    if (n === undefined || n <= 0)
        return undefined;
    const ms = n < EXPIRY_MS_PLAUSIBLE_MIN ? n * 1000 : n;
    if (ms > EXPIRY_MS_PLAUSIBLE_MAX)
        return undefined;
    return Math.round(ms);
}
function dedicatedPackageUsable(pkg, nowMs) {
    if (pkg.available !== true)
        return false;
    if (pkg.expired === true)
        return false;
    const status = str(pkg.status)?.toUpperCase();
    if (status && (status.includes('EXPIRED') || status.includes('INACTIVE') || status.includes('DISABLED'))) {
        return false;
    }
    const expiry = normalizeQoderExpiryMs(pkg.expiresAt ?? pkg.expires_at);
    return expiry === undefined || expiry > nowMs;
}
function parseQoderQuota(payload, nowMs = Date.now()) {
    const root = asObj(payload);
    if (!root)
        throw new QoderProviderError('invalid_quota_response', 'Quota response is not an object.');
    const hasQuotaKeys = (o) => 'userQuota' in o ||
        'addOnQuota' in o ||
        'dedicatedResourcePackages' in o ||
        'dedicated_resource_packages' in o;
    const data = asObj(root.data);
    const source = !hasQuotaKeys(root) && data && hasQuotaKeys(data) ? data : root;
    const userQuota = asObj(source.userQuota);
    const addOnQuota = asObj(source.addOnQuota);
    const packagesRaw = source.dedicatedResourcePackages ?? source.dedicated_resource_packages;
    const dedicatedPackages = Array.isArray(packagesRaw) ? packagesRaw : undefined;
    if (!userQuota && !addOnQuota && dedicatedPackages === undefined) {
        throw new QoderProviderError('invalid_quota_response', 'Quota response lacks userQuota / addOnQuota / dedicatedResourcePackages.');
    }
    const numOf = (obj, key) => asInt(obj?.[key]) ?? 0;
    let remaining = numOf(userQuota, 'remaining') + numOf(addOnQuota, 'remaining');
    let used = numOf(userQuota, 'used') + numOf(addOnQuota, 'used');
    let total = numOf(userQuota, 'total') + numOf(addOnQuota, 'total');
    if (dedicatedPackages) {
        for (const raw of dedicatedPackages) {
            const pkg = asObj(raw);
            if (!pkg || !dedicatedPackageUsable(pkg, nowMs))
                continue;
            remaining += numOf(pkg, 'remaining');
            used += numOf(pkg, 'used');
            total += numOf(pkg, 'total');
        }
    }
    const isExceeded = source.isQuotaExceeded === true;
    if (isExceeded && remaining === 0 && total === 0) {
        throw new QoderProviderError('degenerate_quota_response', 'Quota response is degenerate (exceeded with all zeros).');
    }
    return { remaining, total, used, updatedAt: nowMs };
}
const QODER_FAILURE_MAP = {
    REDEMPTION_CODE_OUT_OF_STOCK: {
        outcome: 'fatal',
        code: 'out_of_stock',
        message: 'Daily reward quota is exhausted; try again next cycle.',
    },
    ACHIEVEMENT_NOT_COMPLETED: {
        outcome: 'fatal',
        code: 'achievement_not_completed',
        message: 'Required achievement is not completed.',
    },
    CAMPAIGN_NOT_ACTIVE: {
        outcome: 'fatal',
        code: 'campaign_not_active',
        message: 'Campaign is not active.',
    },
    RISK_BLOCKED: {
        outcome: 'fatal',
        code: 'risk_blocked',
        message: 'Upstream risk control blocked the claim.',
    },
    RISK_DEPENDENCY_UNAVAILABLE: {
        outcome: 'retryable',
        code: 'risk_dependency_unavailable',
        message: 'Upstream risk service is temporarily unavailable.',
    },
};
function interpretQoderCampaignClaim(payload, region, fallbackAmount = 0) {
    const obj = asObj(payload) ?? {};
    const status = (str(obj.status) ?? '').toUpperCase();
    const failureCode = (str(obj.failureCode) ?? '').toUpperCase();
    const benefit = asObj(obj.benefit);
    const amountRaw = asInt(benefit?.amount) ?? asInt(obj.amount) ?? 0;
    const amount = amountRaw > 0 ? amountRaw : Math.max(0, Math.round(fallbackAmount));
    if (failureCode === 'SAME_PERSON_ALREADY_CLAIMED' || status === 'BLOCKED') {
        return resultFor(region, 'fatal', 'blocked_same_person', {
            message: 'Same-person daily claim already used on this device.',
        });
    }
    if (!status && obj.success === false) {
        return resultFor(region, 'fatal', 'claim_failed', { message: 'Qoder claim failed.' });
    }
    const mapped = failureCode ? QODER_FAILURE_MAP[failureCode] : undefined;
    if (mapped) {
        return resultFor(region, mapped.outcome, mapped.code, { message: mapped.message });
    }
    if (obj.replayed === true) {
        return resultFor(region, 'already_checked_in', 'already_replayed', {
            message: 'Already claimed today.',
        });
    }
    if (status === 'CLAIMED' || status === 'GRANTED' || status === 'SUCCESS') {
        return resultFor(region, 'checked_in_now', 'claimed', {
            message: amount > 0 ? `Claimed ${amount} credits.` : 'Claimed daily reward.',
            ...(amount > 0 ? { dailyCredit: amount, todayCredit: amount } : {}),
        });
    }
    return resultFor(region, 'fatal', 'unexpected_status', {
        message: 'Qoder claim returned an unexpected status.',
    });
}
function interpretQoderLegacyClaim(payload, region) {
    const obj = asObj(payload) ?? {};
    if (obj.success === false) {
        return resultFor(region, 'fatal', 'legacy_claim_failed', { message: 'Qoder legacy check-in failed.' });
    }
    const failureCode = (str(obj.failureCode) ?? '').toUpperCase();
    if (failureCode) {
        const mapped = QODER_FAILURE_MAP[failureCode];
        if (mapped)
            return resultFor(region, mapped.outcome, mapped.code, { message: mapped.message });
        return resultFor(region, 'fatal', 'legacy_claim_failed', { message: 'Qoder legacy check-in failed.' });
    }
    if (obj.replayed === true) {
        return resultFor(region, 'already_checked_in', 'already_claimed', { message: 'Already claimed today.' });
    }
    const status = (str(obj.status) ?? '').toUpperCase();
    if (status && !['CLAIMED', 'GRANTED', 'SUCCESS', 'OK'].includes(status)) {
        return resultFor(region, 'fatal', 'legacy_claim_failed', { message: 'Qoder legacy check-in failed.' });
    }
    const reward = asInt(obj.rewardCredits) ?? asInt(asObj(obj.benefit)?.amount) ?? asInt(obj.amount) ?? 0;
    return resultFor(region, 'checked_in_now', 'claimed_legacy', {
        message: reward > 0 ? `Checked in (+${reward} credits).` : 'Checked in.',
        ...(reward > 0 ? { dailyCredit: reward, todayCredit: reward } : {}),
    });
}
async function qoderRequest(fetchFn, method, url, headers, body, timeoutMs = REQUEST_TIMEOUT_MS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetchFn(url, {
            method,
            headers: { ...headers },
            ...(body !== undefined ? { body } : {}),
            signal: controller.signal,
        });
        const text = await res.text();
        let json = null;
        try {
            json = JSON.parse(text);
        }
        catch {
            json = null;
        }
        return { status: res.status, text, json };
    }
    finally {
        clearTimeout(timer);
    }
}
function validNativeIdentity(value) {
    if (!value)
        return null;
    return parseQoderNativeIdentity(value);
}
function pickPlanName(payload) {
    const obj = asObj(payload);
    if (!obj)
        return undefined;
    const data = asObj(obj.data);
    return str(obj.planName) ?? str(obj.name) ?? str(data?.planName) ?? str(data?.name);
}
function createQoderDriver(region, opts = {}) {
    const providerId = qoderProviderId(region);
    const profile = exports.QODER_REGION_PROFILES[region];
    const env = opts.env ?? process.env;
    const getNow = opts.now ?? Date.now;
    const desktopVersion = str(env.QODER_DESKTOP_VERSION) ?? str(env.BUDDY_SWITCH_QODER_DESKTOP_VERSION) ?? exports.QODER_DESKTOP_VERSION;
    const resolveIdentity = async (uid) => {
        if (opts.disableNativeIdentity)
            return null;
        if (opts.resolveNativeIdentity) {
            try {
                return validNativeIdentity(await opts.resolveNativeIdentity(region, uid));
            }
            catch {
                return null;
            }
        }
        return resolveQoderNativeIdentity(region, uid, { env });
    };
    const fetchCampaigns = async (cred, fetchFn, nowMs) => {
        const identity = await resolveIdentity(cred.uid);
        const headers = buildQoderDesktopHeaders(region, cred.uid, cred.accessToken, identity, nowMs, desktopVersion);
        const url = `${profile.openapiBase}${exports.QODER_API_PATHS.campaigns}`;
        const doRequest = () => qoderRequest(fetchFn, 'GET', url, headers, undefined, REQUEST_TIMEOUT_MS);
        let reply;
        try {
            reply = await doRequest();
        }
        catch {
            return { kind: 'failure', outcome: 'retryable', code: 'network_error', message: 'Qoder campaigns request failed.' };
        }
        if (reply.status === 404 || reply.status === 405 || reply.status === 410) {
            // A single transient 404 must not prove the campaign platform doesn't exist; retry once verbatim.
            try {
                reply = await doRequest();
            }
            catch {
                return { kind: 'failure', outcome: 'retryable', code: 'network_error', message: 'Qoder campaigns request failed.' };
            }
            if (reply.status === 404 || reply.status === 405 || reply.status === 410) {
                return { kind: 'unavailable' };
            }
        }
        if (reply.status === 401 || reply.status === 403) {
            return { kind: 'failure', outcome: 'auth_required', code: 'auth_required', message: 'Qoder login expired; sign in again.' };
        }
        if (reply.status === 429 || reply.status >= 500) {
            return { kind: 'failure', outcome: 'retryable', code: `http_${reply.status}`, message: 'Qoder campaigns temporarily unavailable.' };
        }
        if (reply.status < 200 || reply.status >= 300) {
            return { kind: 'failure', outcome: 'fatal', code: `campaigns_http_${reply.status}`, message: 'Qoder campaigns request failed.' };
        }
        if (!asObj(reply.json)) {
            return { kind: 'failure', outcome: 'fatal', code: 'campaigns_invalid_json', message: 'Qoder campaigns response was unreadable.' };
        }
        const parsed = parseQoderCampaigns(reply.json);
        return { kind: 'ok', items: parsed.items, identityUsed: Boolean(identity) };
    };
    const claimCampaign = async (cred, item, fetchFn, nowMs) => {
        if (!item.campaignId) {
            return resultFor(region, 'fatal', 'missing_campaign_id', { message: 'Daily campaign has no claimable id.' });
        }
        const identity = await resolveIdentity(cred.uid);
        const headers = buildQoderDesktopHeaders(region, cred.uid, cred.accessToken, identity, nowMs, desktopVersion);
        const url = `${profile.openapiBase}${exports.QODER_API_PATHS.campaignClaimTemplate.replace('{id}', encodeURIComponent(item.campaignId))}`;
        let reply;
        try {
            reply = await qoderRequest(fetchFn, 'POST', url, headers, '{}', CLAIM_TIMEOUT_MS);
        }
        catch {
            return resultFor(region, 'retryable', 'network_error', { message: 'Qoder claim request failed.' });
        }
        if (reply.status === 409) {
            return resultFor(region, 'already_checked_in', 'already_claimed', { message: 'Already claimed today.' });
        }
        if (reply.status === 401 || reply.status === 403) {
            return resultFor(region, 'auth_required', 'auth_required', { message: 'Qoder login expired; sign in again.' });
        }
        if (reply.status === 429 || reply.status >= 500) {
            return resultFor(region, 'retryable', `http_${reply.status}`, { message: 'Qoder claim temporarily unavailable.' });
        }
        if (reply.status < 200 || reply.status >= 300) {
            const errorCode = (str(asObj(reply.json)?.errorCode) ?? '').toUpperCase();
            if (errorCode === 'ALREADY_CLAIMED' || errorCode === 'REPLAYED') {
                return resultFor(region, 'already_checked_in', 'already_claimed', { message: 'Already claimed today.' });
            }
            return resultFor(region, 'fatal', `claim_http_${reply.status}`, { message: 'Qoder claim failed.' });
        }
        if (!asObj(reply.json)) {
            return resultFor(region, 'fatal', 'invalid_json', { message: 'Qoder claim response was unreadable.' });
        }
        return interpretQoderCampaignClaim(reply.json, region, item.benefitAmount);
    };
    const legacyCheckin = async (cred, fetchFn, nowMs) => {
        const headers = buildQoderOpenApiHeaders(region, cred.uid, cred.accessToken, nowMs);
        const statusUrl = `${profile.openapiBase}${exports.QODER_API_PATHS.checkinStatus}`;
        const readStatus = async () => {
            let reply;
            try {
                reply = await qoderRequest(fetchFn, 'GET', statusUrl, headers, undefined, REQUEST_TIMEOUT_MS);
            }
            catch {
                return { kind: 'failure', result: resultFor(region, 'retryable', 'network_error', { message: 'Qoder check-in status request failed.' }) };
            }
            if (reply.status === 404 || reply.status === 405 || reply.status === 410)
                return { kind: 'unsupported' };
            if (reply.status === 401 || reply.status === 403) {
                return { kind: 'failure', result: resultFor(region, 'auth_required', 'auth_required', { message: 'Qoder login expired; sign in again.' }) };
            }
            if (reply.status === 429 || reply.status >= 500) {
                return { kind: 'failure', result: resultFor(region, 'retryable', `http_${reply.status}`, { message: 'Qoder check-in temporarily unavailable.' }) };
            }
            if (reply.status < 200 || reply.status >= 300) {
                return { kind: 'failure', result: resultFor(region, 'fatal', `legacy_status_http_${reply.status}`, { message: 'Qoder check-in status failed.' }) };
            }
            const obj = asObj(reply.json);
            if (!obj) {
                return { kind: 'failure', result: resultFor(region, 'fatal', 'legacy_invalid_json', { message: 'Qoder check-in status response was unreadable.' }) };
            }
            const status = (str(obj.status) ?? '').toUpperCase();
            const lastClaimedAt = asInt(obj.lastClaimedAt) ?? 0;
            const today = (0, types_1.bizDateIn)(profile.timezone, nowMs);
            const lastDay = lastClaimedAt > 0 ? (0, types_1.bizDateIn)(profile.timezone, lastClaimedAt * 1000) : '';
            const todayCheckedIn = status === 'CLAIMED' && lastDay === today;
            return { kind: 'ok', status, todayCheckedIn };
        };
        const first = await readStatus();
        if (first.kind === 'unsupported') {
            return resultFor(region, 'unsupported', 'checkin_disabled', { message: 'Qoder legacy check-in is not available for this region.' });
        }
        if (first.kind === 'failure')
            return first.result;
        if (first.todayCheckedIn) {
            return resultFor(region, 'already_checked_in', 'already_claimed', { message: 'Already checked in today.' });
        }
        const active = first.status === 'CLAIMABLE' || first.status === 'CLAIMED';
        if (!active) {
            return resultFor(region, 'unsupported', 'checkin_disabled', { message: 'Qoder legacy check-in is disabled.' });
        }
        const claimUrl = `${profile.openapiBase}${exports.QODER_API_PATHS.checkinClaim}`;
        let claimReply;
        try {
            claimReply = await qoderRequest(fetchFn, 'POST', claimUrl, headers, '{}', REQUEST_TIMEOUT_MS);
        }
        catch {
            return resultFor(region, 'retryable', 'network_error', { message: 'Qoder legacy check-in request failed.' });
        }
        if (claimReply.status === 409) {
            return resultFor(region, 'already_checked_in', 'already_claimed', { message: 'Already checked in today.' });
        }
        if (claimReply.status === 401 || claimReply.status === 403) {
            return resultFor(region, 'auth_required', 'auth_required', { message: 'Qoder login expired; sign in again.' });
        }
        if (claimReply.status === 429 || claimReply.status >= 500) {
            return resultFor(region, 'retryable', `http_${claimReply.status}`, { message: 'Qoder check-in temporarily unavailable.' });
        }
        if (claimReply.status < 200 || claimReply.status >= 300) {
            const errorCode = (str(asObj(claimReply.json)?.errorCode) ?? '').toUpperCase();
            if (errorCode === 'ALREADY_CLAIMED' || errorCode === 'REPLAYED') {
                return resultFor(region, 'already_checked_in', 'already_claimed', { message: 'Already checked in today.' });
            }
            return resultFor(region, 'fatal', `legacy_claim_http_${claimReply.status}`, { message: 'Qoder legacy check-in failed.' });
        }
        if (!asObj(claimReply.json)) {
            return resultFor(region, 'fatal', 'legacy_invalid_json', { message: 'Qoder legacy check-in response was unreadable.' });
        }
        const claimObj = asObj(claimReply.json) ?? {};
        if (claimObj.success === false) {
            // Upstream may have recorded the claim even when reporting failure; recheck once.
            const recheck = await readStatus();
            if (recheck.kind === 'ok' && recheck.todayCheckedIn) {
                return resultFor(region, 'already_checked_in', 'already_claimed', { message: 'Already checked in today.' });
            }
            return resultFor(region, 'fatal', 'legacy_claim_failed', { message: 'Qoder legacy check-in failed.' });
        }
        return interpretQoderLegacyClaim(claimObj, region);
    };
    return {
        id: providerId,
        provider: (0, types_1.providerFamilyOf)(providerId),
        region,
        capabilities: (0, types_1.providerCapabilities)(providerId),
        getBizDate(nowMs = getNow()) {
            return (0, types_1.bizDateIn)(profile.timezone, nowMs);
        },
        async fetchQuota(cred, fetchFn = types_1.defaultProviderFetch, nowMs = getNow()) {
            if (cred.region !== region || cred.providerId !== providerId) {
                throw new QoderProviderError('credential_region_mismatch', 'Credential region does not match driver region.');
            }
            const headers = buildQoderOpenApiHeaders(region, cred.uid, cred.accessToken, nowMs);
            let reply;
            try {
                reply = await qoderRequest(fetchFn, 'GET', `${profile.openapiBase}${exports.QODER_API_PATHS.quotaUsage}`, headers, undefined, REQUEST_TIMEOUT_MS);
            }
            catch {
                throw new QoderProviderError('network_error', 'Qoder quota request failed.');
            }
            if (reply.status === 401 || reply.status === 403) {
                throw new QoderProviderError('auth_required', 'Qoder login expired.');
            }
            if (reply.status === 429 || reply.status >= 500) {
                throw new QoderProviderError(`http_${reply.status}`, 'Qoder quota request temporarily unavailable.');
            }
            if (reply.status < 200 || reply.status >= 300) {
                throw new QoderProviderError(`quota_http_${reply.status}`, 'Qoder quota request failed.');
            }
            if (!asObj(reply.json)) {
                throw new QoderProviderError('invalid_quota_json', 'Qoder quota response was not JSON.');
            }
            const quota = parseQoderQuota(reply.json, nowMs);
            if (opts.fetchPlan !== false) {
                try {
                    const planReply = await qoderRequest(fetchFn, 'GET', `${profile.openapiBase}${exports.QODER_API_PATHS.userPlan}`, headers, undefined, REQUEST_TIMEOUT_MS);
                    if (planReply.status >= 200 && planReply.status < 300) {
                        const planName = pickPlanName(planReply.json);
                        if (planName)
                            quota.planName = planName;
                    }
                }
                catch {
                    /* plan name is display-only */
                }
            }
            return quota;
        },
        async checkin(cred, fetchFn = types_1.defaultProviderFetch, nowMs = getNow()) {
            if (cred.region !== region || cred.providerId !== providerId) {
                return resultFor(region, 'fatal', 'credential_region_mismatch', {
                    message: 'Credential region does not match provider region.',
                });
            }
            try {
                const fetched = await fetchCampaigns(cred, fetchFn, nowMs);
                if (fetched.kind === 'failure') {
                    return resultFor(region, fetched.outcome, fetched.code, { message: fetched.message });
                }
                if (fetched.kind === 'unavailable') {
                    return legacyCheckin(cred, fetchFn, nowMs);
                }
                const nowSec = Math.floor(nowMs / 1000);
                const daily = fetched.items.filter((item) => isQoderCreditKind(item) && isQoderDailyCheckinAt(item, nowSec));
                if (daily.length === 0) {
                    const hint = region === 'global' && !fetched.identityUsed
                        ? 'Native Qoder identity component is unavailable; device-targeted campaigns may be hidden.'
                        : 'No daily check-in campaign is available for this account.';
                    return resultFor(region, 'unsupported', 'checkin_not_available', { message: hint });
                }
                const classified = daily.map((item) => ({ item, cls: classifyQoderCampaignAt(item, nowSec) }));
                const claimable = classified.filter((entry) => entry.cls === 'claimable');
                if (claimable.length > 0) {
                    // Claim the first claimable daily reward; upstream is idempotent.
                    return claimCampaign(cred, claimable[0].item, fetchFn, nowMs);
                }
                if (classified.some((entry) => entry.cls === 'already')) {
                    return resultFor(region, 'already_checked_in', 'already_claimed', { message: 'Already claimed today.' });
                }
                if (classified.some((entry) => entry.cls === 'pending')) {
                    return resultFor(region, 'fatal', 'out_of_stock', {
                        message: 'Daily reward quota is exhausted; try again next cycle.',
                    });
                }
                if (classified.some((entry) => entry.cls === 'locked')) {
                    return resultFor(region, 'fatal', 'achievement_not_completed', {
                        message: 'Required achievement is not completed.',
                    });
                }
                return resultFor(region, 'unsupported', 'checkin_not_available', {
                    message: 'No claimable daily check-in campaign is available right now.',
                });
            }
            catch {
                return resultFor(region, 'retryable', 'driver_error', {
                    message: 'Qoder check-in failed unexpectedly.',
                });
            }
        },
    };
}
//# sourceMappingURL=qoder.js.map