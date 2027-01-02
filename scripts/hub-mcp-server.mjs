#!/usr/bin/env node
/**
 * Contract v1 §4 & §6 — self-describing stdio MCP gateway for the unified Subject Harness.
 *
 * - Reads `<dataDir>/hub/runtime.json` (no symlinks, <= 8192 bytes, validated).
 * - Connects SSE `GET /_hub/events` with backoff 1s..15s and debounces (300 ms)
 *   `schema_dirty` events into `server.sendToolListChanged()`.
 * - Advertises a static tool schema (cached host schemas never reject routing args);
 *   Auto mode at light level lists fewer tools, but every tool stays callable.
 * - Proxies tool calls to `/_hub/offload`, `/_hub/delegate` and `/_hub/abort`
 *   with an AbortSignal that combines the client signal and a timeout.
 * - Preserves structured Hub HTTP error payloads and appends a live
 *   `[Hub Routing: ...]` status line to tool responses.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  HUB_ADVISOR_TOOL_NAMES,
  HUB_ORCHESTRATOR_TOOL_NAMES,
  HUB_TOOL_NAMES,
  buildHubInstructions,
  buildHubToolsForProfile,
  formatHubRoutingStatus,
  normalizeToolProfile,
} from './hub-mcp-schema.mjs';

const MAX_RUNTIME_BYTES = 8192;
const MAX_STATE_BYTES = 4 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 600000;
const DELEGATE_TIMEOUT_MS = 150000;
const BACKOFF_MIN_MS = 1000;
const BACKOFF_MAX_MS = 15000;
const SCHEMA_DEBOUNCE_MS = 300;
const MAX_PROMPT_BYTES = 65536;
const TOKEN = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const WORKBUDDY_PERMISSION_MODES = ['acceptEdits', 'bypassPermissions', 'default', 'plan', 'dontAsk', 'auto'];
const FILE_ANALYSIS_FOCUS_DIMENSIONS = ['bugs', 'security', 'architecture', 'performance', 'log_root_cause', 'contracts', 'custom'];
const FILE_ANALYSIS_DEPTHS = ['quick_scan', 'standard', 'deep_chunked'];
const TOOL_PROFILES = ['legacy', 'orchestrator', 'all'];
const HUB_CLIENT_HEADER = 'X-AGY-Hub-Client';
const HUB_CLIENT_ID = 'hub-mcp-server/1';
const ORCHESTRATOR_POLL_MS = 25000;
const ORCHESTRATOR_HEARTBEAT_MS = 10000;
const MAX_ORCHESTRATOR_TEXT = 10000;
const AUTO_START_TIMEOUT_MS = 8000;
const AUTO_START_POLL_MS = 150;
const INSTALLED_HUB_DAEMON_SCRIPT = path.join(
  os.homedir(),
  '.gemini',
  'config',
  'plugins',
  'antigravity-subagent-hub',
  'scripts',
  'hub-daemon.mjs',
);
const PLUGIN_SOURCE_HUB_DAEMON_SCRIPT = fileURLToPath(
  new URL('../plugin/antigravity-subagent-hub/scripts/hub-daemon.mjs', import.meta.url),
);
const LEGACY_HUB_DAEMON_SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'hub-daemon.mjs');
export function resolveHubDaemonScript() {
  if (fs.existsSync(INSTALLED_HUB_DAEMON_SCRIPT)) return INSTALLED_HUB_DAEMON_SCRIPT;
  if (fs.existsSync(PLUGIN_SOURCE_HUB_DAEMON_SCRIPT)) return PLUGIN_SOURCE_HUB_DAEMON_SCRIPT;
  return LEGACY_HUB_DAEMON_SCRIPT;
}
const HUB_DAEMON_SCRIPT = resolveHubDaemonScript();
const MAX_ORCHESTRATOR_BODY_BYTES = 512 * 1024;
const ORCHESTRATOR_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

class HubError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'HubError';
    if (typeof details.status === 'number') this.status = details.status;
    if (typeof details.code === 'string') this.code = details.code;
    if (details.payload !== undefined) this.payload = details.payload;
  }
}
const fail = (message, details) => new HubError(message, details);
const textResult = (text, isError = false) => ({ content: [{ type: 'text', text }], ...(isError ? { isError } : {}) });

function redactSecret(value, token) {
  let out = typeof value === 'string' ? value : '';
  if (typeof token === 'string' && token.length >= 8) out = out.split(token).join('[redacted]');
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[redacted]');
  return out;
}

function sanitizeHubValue(value, token, depth = 0) {
  if (depth > 6) return undefined;
  if (typeof value === 'string') {
    const safe = redactSecret(value, token);
    return safe.length > 4000 ? `${safe.slice(0, 4000)}...` : safe;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value)) {
    return value
      .slice(0, 100)
      .map((item) => sanitizeHubValue(item, token, depth + 1))
      .filter((item) => item !== undefined);
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (/(?:token|api[_-]?key|secret|password|authorization|credential)/i.test(key)) continue;
      const safe = sanitizeHubValue(item, token, depth + 1);
      if (safe !== undefined) out[key] = safe;
    }
    return out;
  }
  return undefined;
}

function normalizeHubErrorPayload(parsed, token) {
  const sanitized = sanitizeHubValue(parsed, token);
  if (!sanitized || typeof sanitized !== 'object' || Array.isArray(sanitized)) return sanitized;
  const nested =
    sanitized.details && typeof sanitized.details === 'object' && !Array.isArray(sanitized.details)
      ? sanitized.details
      : undefined;
  return nested ? { ...nested, ...sanitized } : sanitized;
}

export function normalizeMcpSessionId(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 128) return null;
  if (trimmed === '__proto__' || trimmed === 'constructor' || trimmed === 'prototype') return null;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  return trimmed;
}

/** REQ-029 — explicit option or launcher-provided host session/conversation id. */
export function resolveConfiguredSessionId(options, env = options?.env ?? process.env) {
  const direct = normalizeMcpSessionId(options?.sessionId);
  if (direct) return direct;
  for (const key of ['AGY_SESSION_ID', 'AGY_CONVERSATION_ID', 'HUB_SESSION_ID', 'HUB_CONVERSATION_ID']) {
    const value = normalizeMcpSessionId(env?.[key]);
    if (value) return value;
  }
  return null;
}

/** Fallback for host processes without session injection: infer only when one active lead session or unique Swarm session exists. */
async function resolveFallbackSessionId(runtime, signal, { includeSwarm = true } = {}) {
  try {
    const status = await requestJson(runtime, '/_hub/advisor/status', { signal, limit: 32768 });
    const advisor = status?.advisor && typeof status.advisor === 'object' ? status.advisor : status;
    const scopes = Array.isArray(advisor?.leadScopes) ? advisor.leadScopes : [];
    const ids = new Set();
    for (const scope of scopes) {
      if (!scope || typeof scope !== 'object') continue;
      if (typeof scope.primarySessionId === 'string') ids.add(scope.primarySessionId);
      if (Array.isArray(scope.allowedSessionIds)) {
        for (const sid of scope.allowedSessionIds) {
          if (typeof sid === 'string') ids.add(sid);
        }
      }
    }
    const unique = [...new Set([...ids].map((sid) => normalizeMcpSessionId(sid)).filter(Boolean))];
    if (unique.length === 1) return unique[0];
  } catch {
    // Advisor status unavailable; try Swarm fallback if allowed.
  }
  if (includeSwarm) {
    for (const route of ['/_hub/swarm/status', '/_hub/orchestrator/capabilities']) {
      try {
        const res = await requestJson(runtime, route, { signal, limit: 32768 });
        const swarm = route === '/_hub/swarm/status' ? res?.capabilities : res?.swarm;
        if (!swarm || typeof swarm !== 'object') continue;
        const resolved = normalizeMcpSessionId(swarm.resolvedSessionId);
        const enabledSessions = Array.isArray(swarm.swarmEnabledSessions)
          ? [...new Set(swarm.swarmEnabledSessions.map((sid) => normalizeMcpSessionId(sid)).filter(Boolean))]
          : [];
        if (resolved && resolved !== 'default') {
          if (enabledSessions.length <= 1 || enabledSessions.includes(resolved)) {
            return resolved;
          }
        }
        if (enabledSessions.length === 1) return enabledSessions[0];
      } catch {
        // Try next route or fall through.
      }
    }
  }
  return null;
}

export function parseHubOptions(args) {
  const usage =
    'Usage: node scripts/hub-mcp-server.mjs [--data-dir DIRECTORY] [--profile legacy|orchestrator|all] [--session-id ID] [--no-auto-start]';
  const options = {
    dataDirectory: path.join(os.homedir(), '.gemini', 'antigravity'),
  };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--data-dir') {
      if (!args[i + 1] || args[i + 1].startsWith('--')) throw fail(usage);
      options.dataDirectory = path.resolve(args[++i]);
      continue;
    }
    if (args[i] === '--profile') {
      const value = args[i + 1];
      if (typeof value !== 'string' || value.startsWith('--')) throw fail(usage);
      const normalized = value.trim().toLowerCase();
      if (!TOOL_PROFILES.includes(normalized)) throw fail(usage);
      options.profile = normalized;
      i++;
      continue;
    }
    if (args[i] === '--session-id') {
      const raw = args[i + 1];
      const normalized = normalizeMcpSessionId(raw);
      if (!raw || raw.startsWith('--') || !normalized) throw fail(usage);
      options.sessionId = normalized;
      i++;
      continue;
    }
    if (args[i] === '--no-auto-start') {
      options.autoStart = false;
      continue;
    }
    throw fail(usage);
  }
  return options;
}

/** Read and validate `<dataDir>/hub/runtime.json` without following runtime symlinks. */
export function readRuntime(dataDirectory) {
  let resolvedDataDir = dataDirectory;
  try {
    resolvedDataDir = fs.realpathSync(dataDirectory);
  } catch {
    // Missing or inaccessible dataDirectory will surface as "not running" below.
  }
  const directory = path.join(resolvedDataDir, 'hub');
  const filename = path.join(directory, 'runtime.json');
  let fd;
  try {
    for (const entry of [directory, filename]) {
      if (fs.lstatSync(entry).isSymbolicLink()) throw fail('Linked hub runtime state is not supported.');
    }
    fd = fs.openSync(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_RUNTIME_BYTES) throw fail('Invalid hub runtime state.');
    const buffer = Buffer.alloc(MAX_RUNTIME_BYTES + 1);
    const bytes = fs.readSync(fd, buffer, 0, buffer.length, 0);
    if (bytes > MAX_RUNTIME_BYTES) throw fail('Invalid hub runtime state.');
    const value = JSON.parse(buffer.subarray(0, bytes).toString('utf8'));
    if (
      value?.version !== 1 || typeof value.token !== 'string' || !TOKEN.test(value.token) ||
      typeof value.instance !== 'string' || !UUID.test(value.instance) ||
      !Number.isInteger(value.port) || value.port < 1 || value.port > 65535 ||
      !Number.isInteger(value.pid) || value.pid < 1
    ) throw fail('Invalid hub runtime state.');
    return value;
  } catch (error) {
    if (error instanceof HubError) throw error;
    if (error?.code === 'ENOENT') throw fail('The Subject Harness is not running. Start Antigravity with the hub enabled.');
    throw fail('Cannot read valid hub runtime state.');
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function requestJsonOnce(runtime, route, { signal, body, limit = MAX_RESPONSE_BYTES, sessionId } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(fail('Hub request cancelled or timed out.'));
    let settled = false;
    let response;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', abort);
      if (error) reject(error); else resolve(value);
    };
    const req = http.request({
      hostname: '127.0.0.1', port: runtime.port, path: route,
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: `Bearer ${runtime.token}`,
        Accept: 'application/json',
        [HUB_CLIENT_HEADER]: HUB_CLIENT_ID,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(sessionId ? { 'X-AGY-Session-Id': sessionId } : {}),
      },
    }, (res) => {
      response = res;
      if (res.statusCode !== 200) {
        const status = res.statusCode || 0;
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          const remaining = limit - size;
          if (remaining <= 0) return;
          chunks.push(chunk.length <= remaining ? chunk : chunk.subarray(0, remaining));
          size += Math.min(chunk.length, remaining);
        });
        res.on('end', () => {
          const rawText = Buffer.concat(chunks).toString('utf8');
          let parsed;
          try { parsed = rawText ? JSON.parse(rawText) : undefined; } catch { parsed = undefined; }
          const isObject = parsed && typeof parsed === 'object' && !Array.isArray(parsed);
          const payload = isObject ? normalizeHubErrorPayload(parsed, runtime.token) : undefined;
          const rawMessage = isObject
            ? (typeof parsed.error === 'string' ? parsed.error : typeof parsed.message === 'string' ? parsed.message : undefined)
            : undefined;
          const safeMessage = rawMessage ? redactSecret(rawMessage, runtime.token) : '';
          const code = payload && typeof payload.code === 'string' && payload.code ? payload.code : undefined;
          const message = safeMessage
            ? `Hub request failed (HTTP ${status}): ${safeMessage}`
            : `Hub request failed (HTTP ${status}). Check that Antigravity is running with the hub enabled.`;
          finish(fail(message, { status, ...(code ? { code } : {}), ...(payload !== undefined ? { payload } : {}) }));
        });
        res.on('error', () => finish(fail('Hub response was interrupted.')));
        res.on('aborted', () => finish(fail('Hub response was interrupted.')));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > limit) { finish(fail('Hub response exceeds the allowed size.')); res.destroy(); req.destroy(); return; }
        chunks.push(chunk);
      });
      res.on('end', () => {
        try { finish(null, JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch { finish(fail('Hub returned invalid JSON.')); }
      });
      res.on('error', () => finish(fail('Hub response was interrupted.')));
      res.on('aborted', () => finish(fail('Hub response was interrupted.')));
    });
    const abort = () => { finish(fail('Hub request cancelled or timed out.')); response?.destroy(); req.destroy(); };
    signal?.addEventListener('abort', abort, { once: true });
    req.on('error', () => finish(fail('Cannot reach the Subject Harness. Start Antigravity with the hub enabled.')));
    if (signal?.aborted) abort(); else req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

function withRuntimeDirectory(runtime, dataDirectory) {
  if (runtime && typeof runtime === 'object' && typeof dataDirectory === 'string' && dataDirectory) {
    try {
      Object.defineProperty(runtime, '__dataDirectory', {
        value: dataDirectory,
        enumerable: false,
        configurable: true,
        writable: true,
      });
    } catch {}
  }
  return runtime;
}

function hubOfflineError() {
  return fail(
    'Cannot reach the Subject Harness (HUB_MCP_OFFLINE). Start Antigravity with the hub enabled, or continue solo without subagent delegation.',
    {
      code: 'HUB_MCP_OFFLINE',
      payload: {
        ok: false,
        code: 'HUB_MCP_OFFLINE',
        suggestedAction: 'solo_fallback',
        retryable: true,
        hint: 'Reconnect failed after re-reading hub/runtime.json; fall back to solo mode or retry after the hub restarts.',
      },
    },
  );
}

async function requestJson(runtime, route, options = {}) {
  try {
    return await requestJsonOnce(runtime, route, options);
  } catch (firstError) {
    if (options?.signal?.aborted) throw firstError;
    const status = typeof firstError?.status === 'number' ? firstError.status : 0;
    const isNetwork = !status;
    const isAuth = status === 401;
    if (!isNetwork && !isAuth) throw firstError;
    const dataDirectory = runtime?.__dataDirectory || options?.dataDirectory;
    let freshRuntime = null;
    if (dataDirectory) {
      try {
        freshRuntime = withRuntimeDirectory(readRuntime(dataDirectory), dataDirectory);
      } catch {}
    }
    const changed = Boolean(
      freshRuntime &&
        (freshRuntime.port !== runtime.port ||
          freshRuntime.token !== runtime.token ||
          freshRuntime.instance !== runtime.instance),
    );
    if (freshRuntime && (isNetwork || (isAuth && changed))) {
      try {
        const result = await requestJsonOnce(freshRuntime, route, options);
        if (changed) {
          runtime.port = freshRuntime.port;
          runtime.token = freshRuntime.token;
          runtime.instance = freshRuntime.instance;
          if (typeof freshRuntime.pid === 'number') runtime.pid = freshRuntime.pid;
        }
        return result;
      } catch (retryError) {
        const retryStatus = typeof retryError?.status === 'number' ? retryError.status : 0;
        if (!retryStatus) throw hubOfflineError();
        throw retryError;
      }
    }
    if (isNetwork) throw hubOfflineError();
    throw firstError;
  }
}

function isHubUnavailableError(error) {
  if (!(error instanceof HubError)) return false;
  if (typeof error.status === 'number' && error.status > 0) return false;
  return /not running|Cannot reach the Subject Harness/i.test(error.message);
}

export function shouldAutoStartHub(options) {
  if (options?.autoStart === true) return true;
  if (options?.autoStart === false) return false;
  const envFlag = String(process.env.AGY_HUB_AUTO_START ?? '').trim().toLowerCase();
  if (envFlag === '0' || envFlag === 'false' || envFlag === 'off') return false;
  if (process.env.VITEST) return false;
  return true;
}

function defaultSpawnStandaloneDaemon(options) {
  const child = spawn(
    process.execPath,
    [HUB_DAEMON_SCRIPT, '--data-dir', options.dataDirectory, '--idle-timeout-ms', '0'],
    {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env },
    },
  );
  child.unref();
}

function sleepWithSignal(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchSnapshotOnce(options, signal) {
  const runtime = withRuntimeDirectory(readRuntime(options.dataDirectory), options.dataDirectory);
  const sessionId = resolveConfiguredSessionId(options);
  const snapshot = await requestJson(runtime, '/_hub/state', {
    signal,
    limit: MAX_STATE_BYTES,
    ...(sessionId ? { sessionId } : {}),
  });
  if (snapshot?.version !== 1 || typeof snapshot.state !== 'object') throw fail('Hub returned an unexpected state snapshot.');
  return { runtime, snapshot };
}

export async function ensureHubRuntime(options, signal, { allowAutoStart = true } = {}) {
  try {
    return await fetchSnapshotOnce(options, signal);
  } catch (firstError) {
    if (!allowAutoStart || !shouldAutoStartHub(options) || !isHubUnavailableError(firstError)) {
      throw firstError;
    }
    const spawnFn = typeof options?.spawnDaemon === 'function' ? options.spawnDaemon : defaultSpawnStandaloneDaemon;
    await spawnFn(options);
    const timeoutMs =
      typeof options?.autoStartTimeoutMs === 'number' && options.autoStartTimeoutMs > 0
        ? options.autoStartTimeoutMs
        : AUTO_START_TIMEOUT_MS;
    const deadline = Date.now() + timeoutMs;
    let lastError = firstError;
    while (Date.now() < deadline && !signal?.aborted) {
      await sleepWithSignal(AUTO_START_POLL_MS, signal);
      if (signal?.aborted) break;
      try {
        return await fetchSnapshotOnce(options, signal);
      } catch (err) {
        lastError = err;
        if (!isHubUnavailableError(err)) throw err;
      }
    }
    throw lastError;
  }
}

async function fetchSnapshot(options, signal, { allowAutoStart = true } = {}) {
  return ensureHubRuntime(options, signal, { allowAutoStart });
}

function readAdvisorRuntime() {
  const envPath = String(process.env.AG_ADVISOR_RUNTIME_JSON || '').trim();
  const filename = envPath || path.join(os.homedir(), '.ag-advisor', 'runtime.json');
  let raw;
  try {
    const stat = fs.lstatSync(filename);
    if (!stat.isFile() || stat.size > 16384) throw new Error('invalid');
    raw = fs.readFileSync(filename, 'utf8');
  } catch {
    throw fail('Ask-Neon daemon runtime is unavailable. Ensure Ask-Neon is running.', { status: 503, code: 'ADVISOR_UNAVAILABLE' });
  }
  let value;
  try { value = JSON.parse(raw); } catch { value = null; }
  if (
    !value || typeof value !== 'object' ||
    !Number.isInteger(value.local_port) || value.local_port < 1 || value.local_port > 65535 ||
    typeof value.local_token !== 'string' || !value.local_token.trim()
  ) throw fail('Ask-Neon daemon runtime is invalid.', { status: 503, code: 'ADVISOR_UNAVAILABLE' });
  return { port: value.local_port, token: value.local_token };
}

function requestAdvisorJson(runtime, route, { signal, body, limit = 2 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(fail('Ask-Neon request cancelled or timed out.', { status: 504, code: 'ADVISOR_TIMEOUT' }));
    let settled = false;
    let response;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', abort);
      if (error) reject(error); else resolve(value);
    };
    const req = http.request({
      hostname: '127.0.0.1', port: runtime.port, path: route, method: 'POST',
      headers: { Authorization: `Bearer ${runtime.token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    }, (res) => {
      response = res;
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > limit) {
          finish(fail('Ask-Neon response exceeds the allowed size.', { status: 502, code: 'ADVISOR_RESPONSE_TOO_LARGE' }));
          res.destroy(); req.destroy(); return;
        }
        chunks.push(chunk);
      });
      res.on('error', () => finish(fail('Ask-Neon response was interrupted.', { status: 502, code: 'ADVISOR_UNAVAILABLE' })));
      res.on('aborted', () => finish(fail('Ask-Neon response was interrupted.', { status: 502, code: 'ADVISOR_UNAVAILABLE' })));
      res.on('end', () => {
        let parsed;
        try { parsed = rawText(chunks) ? JSON.parse(rawText(chunks)) : undefined; } catch { parsed = undefined; }
        const status = res.statusCode || 0;
        if (status !== 200) {
          const isObject = isPlainObject(parsed);
          const payload = isObject ? normalizeHubErrorPayload(parsed, runtime.token) : undefined;
          const rawCode = isObject ? parsed.error_code || parsed.code || parsed.error : undefined;
          const code = typeof rawCode === 'string' && rawCode ? rawCode : 'ADVISOR_REQUEST_FAILED';
          const rawMessage = isObject ? parsed.message || parsed.error : undefined;
          const message = typeof rawMessage === 'string' && rawMessage ? redactSecret(rawMessage, runtime.token) : `Ask-Neon request failed (HTTP ${status}).`;
          finish(fail(message, { status: status >= 400 ? status : 502, code, ...(payload !== undefined ? { payload } : {}) }));
          return;
        }
        if (!isPlainObject(parsed)) return finish(fail('Ask-Neon returned invalid JSON.', { status: 502, code: 'ADVISOR_INVALID_RESPONSE' }));
        finish(null, parsed);
      });
    });
    const abort = () => {
      finish(fail('Ask-Neon request cancelled or timed out.', { status: 504, code: 'ADVISOR_TIMEOUT' }));
      response?.destroy(); req.destroy();
    };
    signal?.addEventListener('abort', abort, { once: true });
    req.on('error', () => finish(fail('Cannot reach the Ask-Neon daemon. Ensure it is running and runtime.json is valid.', { status: 503, code: 'ADVISOR_UNAVAILABLE' })));
    if (signal?.aborted) abort(); else req.end(JSON.stringify(body ?? {}));
  });
}

function rawText(chunks) { return Buffer.concat(chunks).toString('utf8'); }

function validateFileAnalysisArguments(args) {
  const allowed = ['targets', 'questions', 'workspace_id', 'binding_code', 'workspace_path', 'focus_dimensions', 'depth', 'output_mode', 'advisor_session_id', 'lead_command_id', 'ag_session_id', 'session_id'];
  if (Object.keys(args).some((key) => !allowed.includes(key))) throw fail('Unsupported tool argument. Model/provider overrides are not accepted.');
  if (!Array.isArray(args.targets) || args.targets.length < 1 || args.targets.length > 64) throw fail('targets must be an array of 1..64 relative path strings.');
  if (args.targets.some((item) => typeof item !== 'string' || !item.trim() || item.length > 512)) throw fail('targets entries must be non-empty strings (<=512 chars).');
  if (!Array.isArray(args.questions) || args.questions.length < 1 || args.questions.length > 8) throw fail('questions must be an array of 1..8 items.');
  for (const item of args.questions) {
    if (typeof item === 'string') {
      if (!item.trim() || item.length > 240) throw fail('question strings must be non-empty and <=240 chars.');
      continue;
    }
    if (!isPlainObject(item)) throw fail('each question must be a string or object.');
    if (typeof item.question !== 'string' || !item.question.trim() || item.question.length > 240) throw fail('question.question must be a non-empty string (<=240 chars).');
    if (item.id !== undefined && (typeof item.id !== 'string' || !item.id.trim() || item.id.length > 32)) throw fail('question.id must be a non-empty string (<=32 chars).');
    if (item.focus_dim !== undefined && !FILE_ANALYSIS_FOCUS_DIMENSIONS.includes(item.focus_dim)) throw fail(`question.focus_dim must be one of ${FILE_ANALYSIS_FOCUS_DIMENSIONS.join(', ')}.`);
  }
  const hasWorkspace = ['workspace_id', 'binding_code', 'workspace_path'].some((key) => typeof args[key] === 'string' && args[key].trim().length > 0);
  if (!hasWorkspace) throw fail('Provide workspace_id, binding_code, or workspace_path.');
  for (const key of ['workspace_id', 'binding_code', 'workspace_path', 'advisor_session_id', 'lead_command_id', 'ag_session_id', 'session_id']) {
    if (args[key] !== undefined && typeof args[key] !== 'string') throw fail(`${key} must be a string.`);
  }
  if (args.focus_dimensions !== undefined) {
    if (!Array.isArray(args.focus_dimensions) || args.focus_dimensions.some((item) => typeof item !== 'string' || !FILE_ANALYSIS_FOCUS_DIMENSIONS.includes(item))) throw fail(`focus_dimensions must be an array of ${FILE_ANALYSIS_FOCUS_DIMENSIONS.join(', ')}.`);
  }
  if (args.depth !== undefined && !FILE_ANALYSIS_DEPTHS.includes(args.depth)) throw fail(`depth must be one of ${FILE_ANALYSIS_DEPTHS.join(', ')}.`);
  if (args.output_mode !== undefined && args.output_mode !== 'summary_plus_doc_ref') throw fail('output_mode must be summary_plus_doc_ref.');
}

function validateArguments(name, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw fail('Tool arguments must be an object.');
  if (name === 'offload_file_analysis') { validateFileAnalysisArguments(args); return; }
  if (name === 'abort_subagent') {
    const allowed = ['task_id'];
    if (Object.keys(args).some((key) => !allowed.includes(key))) throw fail('Unsupported tool argument.');
    if (typeof args.task_id !== 'string' || !args.task_id.trim() || args.task_id.length > 256)
      throw fail('Provide the exact task_id returned by a previous hub call.');
    return;
  }
  if (name === 'request_agy_official_advisory') {
    if (args.trigger !== 'user_verbal_auth' && args.trigger !== 'loop_deadlock') throw fail('trigger must be user_verbal_auth or loop_deadlock.');
    if (!isPlainObject(args.brief)) throw fail('brief must be an object.');
    return;
  }
  if (name === 'settle_agy_official_advisory') {
    if (typeof args.ticket_id !== 'string' || !args.ticket_id.trim()) throw fail('ticket_id is required.');
    if (!['success','error','aborted','rate_limited'].includes(args.outcome)) throw fail('Invalid outcome.');
    return;
  }
  if (name === 'get_task_status') {
    const allowed = ['task_id'];
    if (Object.keys(args).some((key) => !allowed.includes(key))) throw fail('Unsupported tool argument.');
    if (args.task_id !== undefined && (typeof args.task_id !== 'string' || !args.task_id.trim() || args.task_id.length > 256))
      throw fail('task_id must be a non-empty string of at most 256 characters.');
    return;
  }
  if (name === 'hub_inspect_health') {
    if (Object.keys(args).length > 0) throw fail('Unsupported tool argument.');
    return;
  }
  if (name === 'hub_diagnose_failures') {
    const allowed = ['provider', 'task_id', 'limit'];
    if (Object.keys(args).some((key) => !allowed.includes(key))) throw fail('Unsupported tool argument.');
    if (args.provider !== undefined && (typeof args.provider !== 'string' || !args.provider.trim()))
      throw fail('provider must be a non-empty string.');
    if (args.task_id !== undefined && (typeof args.task_id !== 'string' || !args.task_id.trim()))
      throw fail('task_id must be a non-empty string.');
    if (args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 30))
      throw fail('limit must be an integer between 1 and 30.');
    return;
  }
  if (name === 'hub_propose_or_apply_tuning') {
    const allowed = ['reason', 'changes', 'dry_run'];
    if (Object.keys(args).some((key) => !allowed.includes(key))) throw fail('Unsupported tool argument.');
    if (typeof args.reason !== 'string' || !args.reason.trim()) throw fail('reason must be a non-empty string.');
    if (!args.changes || typeof args.changes !== 'object' || Array.isArray(args.changes))
      throw fail('changes must be a JSON object.');
    return;
  }
  const allowed = [
    'prompt',
    'packet',
    'context',
    'files',
    'tier',
    'engine',
    'thinking_level',
    'cwd',
    'workbuddy_model',
    'session_id',
    'permission_mode',
    'acknowledge_dirty',
    'web_access',
    'web_mode',
  ];
  if (Object.keys(args).some((key) => !allowed.includes(key))) throw fail('Unsupported tool argument. Credentials and URLs cannot be supplied.');
  if (args.acknowledge_dirty !== undefined && typeof args.acknowledge_dirty !== 'boolean') {
    throw fail('acknowledge_dirty must be a boolean.');
  }
  const hasPrompt = args.prompt !== undefined;
  const hasPacket = args.packet !== undefined;
  if (!hasPrompt && !hasPacket) throw fail('Provide a non-empty prompt or packet.');
  if (hasPrompt && (typeof args.prompt !== 'string' || !args.prompt.trim())) throw fail('Provide a non-empty prompt.');
  if (hasPacket && (args.packet === null || typeof args.packet !== 'object' || Array.isArray(args.packet)))
    throw fail('packet must be a plain object.');
  if (hasPacket && Buffer.byteLength(JSON.stringify(args.packet), 'utf8') > MAX_PROMPT_BYTES)
    throw fail('packet must not exceed 65536 UTF-8 bytes.');
  if (args.context !== undefined && typeof args.context !== 'string') throw fail('context must be a string.');
  if (args.files !== undefined && (!Array.isArray(args.files) || args.files.some((file) => typeof file !== 'string')))
    throw fail('files must be an array of absolute path strings.');
  for (const key of ['tier', 'engine', 'thinking_level', 'cwd', 'workbuddy_model', 'session_id', 'permission_mode']) {
    if (args[key] !== undefined && typeof args[key] !== 'string') throw fail(`${key} must be a string.`);
  }
  if (args.permission_mode !== undefined && !WORKBUDDY_PERMISSION_MODES.includes(args.permission_mode))
    throw fail(`permission_mode must be one of ${WORKBUDDY_PERMISSION_MODES.join(', ')}.`);
  if (Buffer.byteLength(args.prompt || '', 'utf8') + Buffer.byteLength(args.context || '', 'utf8') > MAX_PROMPT_BYTES)
    throw fail('Prompt and context together must not exceed 65536 UTF-8 bytes.');
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function buildOrchestratorRunBody(args) {
  const body = {};
  if (args.dag !== undefined) body.dag = args.dag;
  else {
    body.goal = args.goal;
    body.tasks = args.tasks;
  }
  if (args.maxParallel !== undefined) body.maxParallel = args.maxParallel;
  if (args.maxWaitMs !== undefined) body.maxWaitMs = args.maxWaitMs;
  return body;
}

function validateCheckpointArgument(checkpoint) {
  if (!isPlainObject(checkpoint)) throw fail('checkpoint must be a plain object.');
  const allowed = ['run_id', 'task_id', 'messages', 'handoff', 'handoff_text', 'append'];
  if (Object.keys(checkpoint).some((key) => !allowed.includes(key)))
    throw fail('Unsupported checkpoint argument.');
  if (checkpoint.run_id !== undefined) validateOrchestratorId(checkpoint.run_id, 'checkpoint.run_id');
  validateOrchestratorId(checkpoint.task_id, 'checkpoint.task_id');
  if (checkpoint.messages !== undefined && !Array.isArray(checkpoint.messages))
    throw fail('checkpoint.messages must be an array.');
  if (checkpoint.handoff !== undefined && !isPlainObject(checkpoint.handoff))
    throw fail('checkpoint.handoff must be a plain object.');
  if (checkpoint.handoff_text !== undefined && typeof checkpoint.handoff_text !== 'string')
    throw fail('checkpoint.handoff_text must be a string.');
  if (checkpoint.append !== undefined && typeof checkpoint.append !== 'boolean')
    throw fail('checkpoint.append must be a boolean.');
  if (
    checkpoint.messages === undefined &&
    checkpoint.handoff === undefined &&
    checkpoint.handoff_text === undefined
  ) {
    throw fail('checkpoint requires messages, handoff, or handoff_text.');
  }
  const body = buildCheckpointHttpBody(checkpoint);
  if (Buffer.byteLength(JSON.stringify(body), 'utf8') > MAX_ORCHESTRATOR_BODY_BYTES)
    throw fail('Checkpoint payload must not exceed 524288 UTF-8 bytes.');
}

function buildCheckpointHttpBody(checkpoint) {
  const body = {};
  if (checkpoint.messages !== undefined) body.messages = checkpoint.messages;
  if (checkpoint.handoff !== undefined) body.handoff = checkpoint.handoff;
  if (checkpoint.handoff_text !== undefined) body.handoffText = checkpoint.handoff_text;
  if (checkpoint.append !== undefined) body.append = checkpoint.append;
  return body;
}

function buildServerHubTools(profile, snapshot, sessionId) {
  const tools = buildHubToolsForProfile(profile, snapshot, sessionId);
  if (!Array.isArray(tools)) return tools;
  const mapped = tools.map((tool) => {
    if (!tool || typeof tool !== 'object') return tool;
    if (tool.name === 'read_manifest') {
      const inputSchema = isPlainObject(tool.inputSchema) ? tool.inputSchema : {};
      const properties = isPlainObject(inputSchema.properties) ? inputSchema.properties : {};
      return {
        ...tool,
        inputSchema: {
          ...inputSchema,
          properties: {
            ...properties,
            include_checkpoint: {
              type: 'boolean',
              description:
                'Return persisted checkpoint messages and handoff for the task instead of the task manifest.',
            },
          },
        },
      };
    }
    if (tool.name === 'submit_and_wait') {
      const inputSchema = isPlainObject(tool.inputSchema) ? tool.inputSchema : {};
      const properties = isPlainObject(inputSchema.properties) ? inputSchema.properties : {};
      return {
        ...tool,
        inputSchema: {
          ...inputSchema,
          properties: {
            ...properties,
            resume_run_id: {
              type: 'string',
              description:
                'Continue an existing run id that crashed, failed or was aborted, instead of creating a new run. Finished tasks are kept; failed, skipped and canceled tasks run again.',
            },
            checkpoint: {
              type: 'object',
              description:
                'Save checkpoint messages and/or handoff for a task before resuming/running, or alone when no run spec is supplied.',
              properties: {
                run_id: { type: 'string' },
                task_id: { type: 'string' },
                messages: { type: 'array', items: { type: 'object' } },
                handoff: {
                  type: 'object',
                  properties: {
                    done: { type: 'string' },
                    blocker: { type: 'string' },
                    next: { type: 'string' },
                  },
                },
                handoff_text: { type: 'string' },
                append: { type: 'boolean' },
              },
              required: ['task_id'],
            },
          },
          anyOf: [
            { required: ['dag'] },
            { required: ['goal', 'tasks'] },
            { required: ['resume_run_id'] },
            { required: ['checkpoint'] },
          ],
        },
      };
    }
    return tool;
  });
  const existingNames = new Set(mapped.map((tool) => tool?.name));
  if (!existingNames.has('request_agy_official_advisory')) {
    mapped.push({
      name: 'request_agy_official_advisory',
      description: 'Request a strictly READ-ONLY advisory ticket for Agy Official high-end model (e.g. Carbon / gemini-4-carbon-high). Unlocks ONLY via user_verbal_auth or loop_deadlock. When agy CLI is installed and App/CLI account parity passes (P0 fail-closed guard), executes directly via read-only `agy -p --mode plan --no-server --model <resolvedModel>` to bypass the broken Desktop `pro` slot routing. High-end official models are FORBIDDEN from direct edits; delegate implementation to cheap Hub workers.',
      inputSchema: {
        type: 'object',
        properties: {
          trigger: { type: 'string', enum: ['user_verbal_auth', 'loop_deadlock'] },
          user_authorization_quote: { type: 'string' },
          session_id: { type: 'string' },
          brief: { type: 'object' },
          execute_via_cli: { type: 'boolean' },
          cwd: { type: 'string' },
          startup_timeout_ms: { type: 'integer' },
        },
        required: ['trigger', 'brief'],
      },
    });
  }
  if (!existingNames.has('settle_agy_official_advisory')) {
    mapped.push({
      name: 'settle_agy_official_advisory',
      description: 'Settle an Agy Official advisory ticket after the read-only invoke_subagent(TypeName="research", Model="pro") finishes.',
      inputSchema: {
        type: 'object',
        properties: {
          ticket_id: { type: 'string' },
          outcome: { type: 'string', enum: ['success', 'error', 'aborted', 'rate_limited'] },
          summary: { type: 'string' },
        },
        required: ['ticket_id', 'outcome'],
      },
    });
  }
  return mapped;
}

function validateOrchestratorId(value, field) {
  if (typeof value !== 'string' || !ORCHESTRATOR_ID.test(value) || value.includes('..'))
    throw fail(`Provide a valid ${field}.`);
}

function validateOrchestratorArguments(name, args) {
  if (!isPlainObject(args)) throw fail('Tool arguments must be an object.');
  if (name === 'get_worker_capabilities') {
    const allowed = ['session_id'];
    if (Object.keys(args).some((key) => !allowed.includes(key))) throw fail('Unsupported tool argument.');
    if (args.session_id !== undefined && !normalizeMcpSessionId(args.session_id))
      throw fail('session_id must be a non-empty string up to 128 chars.');
    return;
  }
  if (name === 'swarm_control') {
    const allowed = [
      'action', 'session_id', 'run_id', 'title', 'goal', 'cwd', 'max_parallel',
      'members', 'member', 'to', 'kind', 'text', 'since_seq', 'timeout_ms', 'reason',
    ];
    if (Object.keys(args).some((key) => !allowed.includes(key))) throw fail('Unsupported tool argument.');
    const validActions = ['status', 'create', 'add', 'post', 'messages', 'wait', 'stop'];
    if (!validActions.includes(args.action)) throw fail('Invalid swarm_control action.');
    if (args.session_id !== undefined && !normalizeMcpSessionId(args.session_id))
      throw fail('session_id must be a non-empty string up to 128 chars.');
    if (['add', 'post', 'messages', 'wait', 'stop'].includes(args.action)) {
      validateOrchestratorId(args.run_id, 'run_id');
    }
    return;
  }
  if (name === 'read_manifest') {
    const allowed = ['run_id', 'task_id', 'include_checkpoint'];
    if (Object.keys(args).some((key) => !allowed.includes(key))) throw fail('Unsupported tool argument.');
    validateOrchestratorId(args.run_id, 'run_id');
    validateOrchestratorId(args.task_id, 'task_id');
    if (args.include_checkpoint !== undefined && typeof args.include_checkpoint !== 'boolean')
      throw fail('include_checkpoint must be a boolean.');
    return;
  }
  if (name === 'submit_and_wait') {
    const allowed = [
      'dag',
      'goal',
      'tasks',
      'maxParallel',
      'maxWaitMs',
      'timeout_ms',
      'resume_run_id',
      'checkpoint',
      'session_id',
    ];
    if (Object.keys(args).some((key) => !allowed.includes(key))) throw fail('Unsupported tool argument.');
    const hasDag = args.dag !== undefined;
    const hasGoalOrTasks = args.goal !== undefined || args.tasks !== undefined;
    const hasResume = args.resume_run_id !== undefined;
    if (hasDag && hasGoalOrTasks) throw fail('Provide either dag or goal+tasks, not both.');
    if (hasResume) {
      validateOrchestratorId(args.resume_run_id, 'resume_run_id');
      if (hasDag || hasGoalOrTasks) throw fail('Provide either resume_run_id or a new run spec, not both.');
    }
    if (args.checkpoint !== undefined) validateCheckpointArgument(args.checkpoint);
    if (
      args.checkpoint !== undefined &&
      args.resume_run_id !== undefined &&
      args.checkpoint.run_id !== undefined &&
      args.checkpoint.run_id !== args.resume_run_id
    ) {
      throw fail('checkpoint.run_id must match resume_run_id.');
    }
    const hasRunSpec = hasDag || hasGoalOrTasks;
    if (!hasRunSpec && !hasResume && args.checkpoint === undefined)
      throw fail('Provide a non-empty goal and tasks, or a dag object.');
    if (hasRunSpec) {
      if (hasDag) {
        if (!isPlainObject(args.dag)) throw fail('dag must be a plain object.');
      } else {
        if (typeof args.goal !== 'string' || !args.goal.trim())
          throw fail('Provide a non-empty goal and tasks, or a dag object.');
        if (!Array.isArray(args.tasks)) throw fail('tasks must be an array.');
        if (args.tasks.some((task) => !isPlainObject(task))) throw fail('Each task must be a plain object.');
      }
    }
    if (
      args.maxParallel !== undefined &&
      (!Number.isInteger(args.maxParallel) || args.maxParallel < 1 || args.maxParallel > 64)
    )
      throw fail('maxParallel must be an integer between 1 and 64.');
    if (
      args.maxWaitMs !== undefined &&
      (!Number.isInteger(args.maxWaitMs) || args.maxWaitMs < 0)
    )
      throw fail('maxWaitMs must be a non-negative integer.');
    if (
      args.timeout_ms !== undefined &&
      (!Number.isInteger(args.timeout_ms) || args.timeout_ms < 0 || args.timeout_ms > REQUEST_TIMEOUT_MS)
    )
      throw fail(`timeout_ms must be an integer between 0 and ${REQUEST_TIMEOUT_MS}.`);
    if (hasRunSpec) {
      const body = buildOrchestratorRunBody(args);
      if (Buffer.byteLength(JSON.stringify(body), 'utf8') > MAX_ORCHESTRATOR_BODY_BYTES)
        throw fail('Orchestrator DAG payload must not exceed 524288 UTF-8 bytes.');
    }
    if (args.checkpoint !== undefined && !args.resume_run_id && !args.checkpoint.run_id) {
      throw fail('checkpoint requires checkpoint.run_id or resume_run_id.');
    }
    return;
  }
  throw fail('Unknown hub tool.');
}

function capOrchestratorText(text) {
  const value = typeof text === 'string' ? text : String(text ?? '');
  return value.length <= MAX_ORCHESTRATOR_TEXT ? value : `${value.slice(0, MAX_ORCHESTRATOR_TEXT - 1)}…`;
}

function orchestratorSignal(timeoutMs, extraSignal) {
  const signals = [AbortSignal.timeout(Math.max(1, timeoutMs))];
  if (extraSignal) signals.push(extraSignal);
  return AbortSignal.any(signals);
}

async function sendProgress(extra, progress, message) {
  const progressToken = extra?._meta?.progressToken;
  if (progressToken === undefined || progressToken === null) return;
  if (typeof extra?.sendNotification !== 'function') return;
  try {
    await extra.sendNotification({
      method: 'notifications/progress',
      params: { progressToken, progress, message },
    });
  } catch {
    /* progress is best-effort */
  }
}

async function handleOrchestratorTool(name, args, extra, options, timeoutMs) {
  const bootstrapSignal = orchestratorSignal(Math.min(timeoutMs, REQUEST_TIMEOUT_MS), extra?.signal);
  const { runtime } = await ensureHubRuntime(options, bootstrapSignal, { allowAutoStart: true });
  const configuredSessionId = resolveConfiguredSessionId(options);
  const argSid = typeof args.session_id === 'string' ? normalizeMcpSessionId(args.session_id) : null;
  if (configuredSessionId && argSid && configuredSessionId !== argSid) {
    throw fail('Hub tools are scoped to the current session.', { status: 403, code: 'SESSION_OUT_OF_SCOPE' });
  }
  const sessionOpt = configuredSessionId ? { sessionId: configuredSessionId } : {};
  if (name === 'get_worker_capabilities') {
    const signal = orchestratorSignal(Math.min(timeoutMs, REQUEST_TIMEOUT_MS), extra?.signal);
    // Do NOT borrow an unrelated old Gemini-lead (boss) session via resolveFallbackSessionId;
    // when no session_id is passed, return global architecture (e.g. demiurge).
    const resolvedSessionId = configuredSessionId ?? argSid ?? null;
    const capsSessionOpt = resolvedSessionId ? { sessionId: resolvedSessionId } : {};
    const result = await requestJson(runtime, '/_hub/orchestrator/capabilities', { signal, limit: 65536, ...capsSessionOpt });
    const agyStatus = await requestJson(runtime, '/_hub/agy-official/status', { signal, limit: 16384 }).catch(() => null);
    if (result && typeof result === 'object') {
      const resolvedModel = typeof agyStatus?.resolvedPreviewModel === 'string' && agyStatus.resolvedPreviewModel.trim() ? agyStatus.resolvedPreviewModel.trim() : null;
      const cliReady = Boolean(resolvedModel && !['pro', 'flash', 'flash_lite'].includes(resolvedModel.toLowerCase()));
      result.agyOfficial = {
        lowEndEnabled: Boolean(agyStatus?.settings?.enabled ?? agyStatus?.enabled),
        lowEndNativeModels: ['flash_lite', 'flash'],
        highEndAdvisor: {
          readOnly: true,
          directEditsForbidden: true,
          executionMode: cliReady ? 'agy_cli' : 'native_fallback',
          ...(resolvedModel ? { resolvedModel } : {}),
          ...(agyStatus?.accountParity ? { accountParity: agyStatus.accountParity } : {}),
          nativeSubagent: { typeName: 'research', model: 'pro' },
          unlockVia: 'request_agy_official_advisory',
        },
      };
    }
    return textResult(capOrchestratorText(JSON.stringify(sanitizeHubValue(result, runtime.token))));
  }
  if (name === 'swarm_control') {
    const signal = orchestratorSignal(Math.min(timeoutMs, REQUEST_TIMEOUT_MS), extra?.signal);
    const resolvedSessionId = configuredSessionId ?? argSid ?? (await resolveFallbackSessionId(runtime, signal));
    const swarmSessionOpt = resolvedSessionId ? { sessionId: resolvedSessionId } : {};
    const act = args.action;
    if (act === 'status') {
      const result = await requestJson(runtime, '/_hub/swarm/status', { signal, limit: 65536, ...swarmSessionOpt });
      return textResult(capOrchestratorText(JSON.stringify(sanitizeHubValue(result, runtime.token))));
    }
    if (act === 'create') {
      const result = await requestJson(runtime, '/_hub/swarm/runs', {
        signal,
        body: {
          ...(resolvedSessionId ? { session_id: resolvedSessionId } : {}),
          ...(args.title !== undefined ? { title: args.title } : {}),
          ...(args.goal !== undefined ? { goal: args.goal } : {}),
          ...(args.cwd !== undefined ? { cwd: args.cwd } : {}),
          ...(args.max_parallel !== undefined ? { max_parallel: args.max_parallel } : {}),
          ...(args.members !== undefined ? { members: args.members } : {}),
        },
        limit: 65536,
        ...swarmSessionOpt,
      });
      return textResult(capOrchestratorText(JSON.stringify(sanitizeHubValue(result, runtime.token))));
    }
    const base = `/_hub/swarm/runs/${encodeURIComponent(args.run_id)}`;
    if (act === 'messages') {
      const q = new URLSearchParams();
      if (args.since_seq !== undefined) q.set('sinceSeq', String(args.since_seq));
      const result = await requestJson(runtime, `${base}/messages${q.toString() ? `?${q}` : ''}`, { signal, limit: 65536, ...swarmSessionOpt });
      return textResult(capOrchestratorText(JSON.stringify(sanitizeHubValue(result, runtime.token))));
    }
    if (act === 'wait') {
      const q = new URLSearchParams();
      if (args.since_seq !== undefined) q.set('sinceSeq', String(args.since_seq));
      if (args.timeout_ms !== undefined) q.set('timeoutMs', String(args.timeout_ms));
      const result = await requestJson(runtime, `${base}/wait${q.toString() ? `?${q}` : ''}`, { signal, limit: 65536, ...swarmSessionOpt });
      return textResult(capOrchestratorText(JSON.stringify(sanitizeHubValue(result, runtime.token))));
    }
    if (act === 'add') {
      const result = await requestJson(runtime, `${base}/members`, {
        signal,
        body: isPlainObject(args.member) ? args.member : {},
        limit: 65536,
        ...swarmSessionOpt,
      });
      return textResult(capOrchestratorText(JSON.stringify(sanitizeHubValue(result, runtime.token))));
    }
    if (act === 'post') {
      const result = await requestJson(runtime, `${base}/post`, {
        signal,
        body: {
          from: 'coordinator',
          ...(args.to !== undefined ? { to: args.to } : {}),
          ...(args.kind !== undefined ? { kind: args.kind } : {}),
          ...(args.text !== undefined ? { text: args.text } : {}),
        },
        limit: 65536,
        ...swarmSessionOpt,
      });
      return textResult(capOrchestratorText(JSON.stringify(sanitizeHubValue(result, runtime.token))));
    }
    if (act === 'stop') {
      const result = await requestJson(runtime, `${base}/stop`, {
        signal,
        body: { ...(args.reason !== undefined ? { reason: args.reason } : {}) },
        limit: 65536,
        ...swarmSessionOpt,
      });
      return textResult(capOrchestratorText(JSON.stringify(sanitizeHubValue(result, runtime.token))));
    }
  }
  if (name === 'read_manifest') {
    const signal = orchestratorSignal(Math.min(timeoutMs, REQUEST_TIMEOUT_MS), extra?.signal);
    const base = `/_hub/orchestrator/runs/${encodeURIComponent(args.run_id)}`;
    const route = args.include_checkpoint
      ? `${base}/checkpoints/${encodeURIComponent(args.task_id)}`
      : `${base}/manifests/${encodeURIComponent(args.task_id)}`;
    const result = await requestJson(runtime, route, { signal, limit: 65536, ...sessionOpt });
    return textResult(capOrchestratorText(JSON.stringify(sanitizeHubValue(result, runtime.token))));
  }

  const requestedBudget = args.timeout_ms !== undefined ? args.timeout_ms : Math.min(timeoutMs, REQUEST_TIMEOUT_MS);
  const budgetMs = Math.max(0, Math.min(requestedBudget, REQUEST_TIMEOUT_MS));
  const deadline = Date.now() + budgetMs;
  const overallSignal = orchestratorSignal(budgetMs, extra?.signal);
  const hasRunSpec = args.dag !== undefined || args.goal !== undefined || args.tasks !== undefined;
  const hasResume = typeof args.resume_run_id === 'string' && args.resume_run_id.length > 0;
  if (args.checkpoint !== undefined) {
    const checkpointRunId = args.checkpoint.run_id || args.resume_run_id;
    const checkpointTaskId = args.checkpoint.task_id;
    const checkpointSignal = orchestratorSignal(Math.min(timeoutMs, REQUEST_TIMEOUT_MS), extra?.signal);
    const saved = await requestJson(
      runtime,
      `/_hub/orchestrator/runs/${encodeURIComponent(checkpointRunId)}/checkpoints/${encodeURIComponent(checkpointTaskId)}`,
      { signal: checkpointSignal, body: buildCheckpointHttpBody(args.checkpoint), limit: 65536 },
    );
    if (!hasRunSpec && !hasResume) {
      return textResult(capOrchestratorText(JSON.stringify(sanitizeHubValue(saved, runtime.token))));
    }
  }
  let created;
  const runSessionOpt =
    typeof args.session_id === 'string' && args.session_id.trim()
      ? { sessionId: args.session_id.trim() }
      : sessionOpt;
  if (hasResume) {
    created = await requestJson(
      runtime,
      `/_hub/orchestrator/runs/${encodeURIComponent(args.resume_run_id)}/resume`,
      { signal: overallSignal, body: {}, limit: 65536, ...runSessionOpt },
    );
    if (created && typeof created === 'object' && typeof created.runId !== 'string') {
      created = { ...created, runId: args.resume_run_id };
    }
  } else {
    created = await requestJson(runtime, '/_hub/orchestrator/runs', {
      signal: overallSignal,
      body: buildOrchestratorRunBody(args),
      limit: 65536,
      ...runSessionOpt,
    });
  }
  const runId = created?.runId;
  if (typeof runId !== 'string' || !runId) throw fail('Hub returned no orchestrator run id.');

  let waitResult = null;
  let sinceSeq = 0;
  let progress = 1;
  await sendProgress(extra, progress, `orchestrator run ${runId} submitted`);
  while (true) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const waitMs = Math.max(1, Math.min(ORCHESTRATOR_POLL_MS, remaining));
    let heartbeat;
    try {
      const query = new URLSearchParams({ sinceSeq: String(sinceSeq), timeoutMs: String(waitMs) });
      heartbeat = setInterval(() => {
        progress += 1;
        void sendProgress(extra, progress, `orchestrator run ${runId}: waiting`);
      }, ORCHESTRATOR_HEARTBEAT_MS);
      heartbeat.unref?.();
      waitResult = await requestJson(
        runtime,
        `/_hub/orchestrator/runs/${encodeURIComponent(runId)}/wait?${query.toString()}`,
        { signal: overallSignal, limit: 65536 },
      );
    } catch (error) {
      if (!extra?.signal?.aborted && overallSignal.aborted) break;
      throw error;
    } finally {
      if (heartbeat) clearInterval(heartbeat);
    }
    const nextSeq = Number.isInteger(waitResult?.nextSinceSeq)
      ? waitResult.nextSinceSeq
      : Number.isInteger(waitResult?.seq)
        ? waitResult.seq
        : sinceSeq;
    if (nextSeq > sinceSeq) sinceSeq = nextSeq;
    progress += 1;
    const outcome = waitResult?.outcome ?? waitResult?.status ?? 'RUNNING';
    await sendProgress(extra, progress, `orchestrator run ${runId}: ${outcome}`);
    if (waitResult?.done === true) break;
    if (typeof waitResult?.status === 'string' && waitResult.status !== 'RUNNING') break;
    if (typeof waitResult?.outcome === 'string' && waitResult.outcome !== 'RUNNING') break;
    if (Date.now() >= deadline) break;
  }

  const finalResult = waitResult ?? {
    ok: true,
    runId,
    status: created?.status ?? 'RUNNING',
    outcome: created?.status ?? 'RUNNING',
    done: typeof created?.status === 'string' && created.status !== 'RUNNING',
    seq: 0,
    nextSinceSeq: 0,
    sinceSeq: 0,
    timedOut: true,
    events: [],
    manifests: [],
    escalations: [],
  };
  return textResult(capOrchestratorText(JSON.stringify(sanitizeHubValue(finalResult, runtime.token))));
}

function toolText(value, snapshot = null) {
  if (typeof value?.text !== 'string') throw fail('The hub returned no text result.');
  const parts = [value.text];
  if (typeof value?.metaLine === 'string' && value.metaLine.trim() && !value.text.includes(value.metaLine.trim())) {
    parts.push(value.metaLine.trim());
  }
  if (value?.report && typeof value.report === 'object' && !Array.isArray(value.report)) {
    parts.push(`[SubagentReport] ${JSON.stringify(value.report)}`);
  }
  if (value?.contract && typeof value.contract === 'object' && !Array.isArray(value.contract)) {
    parts.push(`[Hub Contract] ${JSON.stringify(value.contract)}`);
  }
  parts.push(formatHubRoutingStatus(snapshot, value));
  return textResult(parts.join('\n'));
}

function structuredErrorText(error, snapshot = null) {
  if (!(error instanceof HubError)) {
    return 'Hub delegation failed. Check that Antigravity is running with the hub enabled.';
  }
  if (typeof error.status !== 'number' && !error.payload) return error.message;
  const payload = error.payload && typeof error.payload === 'object' ? error.payload : {};
  const httpStatus = typeof error.status === 'number' ? error.status : 0;
  const body = {
    ok: false,
    error: error.message,
    ...(error.code ? { code: error.code } : {}),
    ...payload,
    http_status: httpStatus,
  };
  body.ok = false;
  body.error = error.message;
  if (error.code) body.code = error.code;
  if (httpStatus && typeof body.status !== 'number') body.status = httpStatus;
  if (snapshot) body.routing_status = formatHubRoutingStatus(snapshot);
  return JSON.stringify(body);
}

function validateAdvisorArguments(name, args) {
  if (!isPlainObject(args)) throw fail('Tool arguments must be an object.');
  const allowedByTool = {
    boss_advisor_status: ['session_id'],
    boss_advisor_facts: ['session_id'],
    boss_advisor_poll_once: ['session_id'],
    boss_advisor_emergency_stop: ['reason'],
    boss_manager_inbox: ['session_id'],
    boss_manager_claim: ['directive_id', 'session_id'],
    boss_manager_report: ['directive_id', 'status', 'summary', 'modified_paths', 'code', 'session_id'],
  };
  const allowed = allowedByTool[name];
  if (!allowed) throw fail('Unknown advisor tool.');
  if (Object.keys(args).some((key) => !allowed.includes(key))) throw fail('Unsupported tool argument.');
  for (const key of ['session_id', 'reason', 'directive_id', 'code', 'summary']) {
    if (args[key] !== undefined && typeof args[key] !== 'string') throw fail(`${key} must be a string.`);
  }
  if (args.session_id !== undefined && !normalizeMcpSessionId(args.session_id)) throw fail('Invalid session_id.');
  if (name === 'boss_manager_claim' || name === 'boss_manager_report') {
    if (typeof args.directive_id !== 'string' || !args.directive_id.trim() || args.directive_id.length > 256)
      throw fail('Provide a valid directive_id.');
  }
  if (name === 'boss_manager_report') {
    if (!['COMPLETED', 'FAILED', 'ABORTED'].includes(args.status))
      throw fail('status must be COMPLETED, FAILED, or ABORTED.');
    if (args.modified_paths !== undefined) {
      if (
        !Array.isArray(args.modified_paths) ||
        args.modified_paths.length > 64 ||
        args.modified_paths.some((entry) => typeof entry !== 'string' || !entry.trim() || entry.length > 512)
      ) {
        throw fail('modified_paths must be an array of non-empty relative path strings.');
      }
    }
    if (typeof args.summary === 'string' && args.summary.length > 4000) throw fail('summary must not exceed 4000 chars.');
  }
}

async function handleAdvisorTool(name, args, extra, options, timeoutMs) {
  const configured = resolveConfiguredSessionId(options);
  const argSid = typeof args.session_id === 'string' ? normalizeMcpSessionId(args.session_id) : null;
  if (configured && argSid && configured !== argSid) {
    throw fail('Advisor tools are scoped to the current session.', { status: 403, code: 'SESSION_OUT_OF_SCOPE' });
  }
  const signals = [AbortSignal.timeout(Math.min(timeoutMs, REQUEST_TIMEOUT_MS))];
  if (extra?.signal) signals.push(extra.signal);
  const signal = AbortSignal.any(signals);
  if (name === 'boss_advisor_emergency_stop') {
    const { runtime } = await ensureHubRuntime(options, signal, { allowAutoStart: true });
    const result = await requestJson(runtime, '/_hub/advisor/emergency-stop', {
      signal,
      limit: 65536,
      body: { ...(typeof args.reason === 'string' && args.reason.trim() ? { reason: args.reason.trim() } : {}) },
    });
    return textResult(JSON.stringify(sanitizeHubValue(result, runtime.token)));
  }
  const sessionId = configured ?? argSid;
  if (!sessionId) {
    throw fail(
      'session_id is required for Gemini-Advisor tools. Pass your current conversation session_id explicitly (never borrow another session); if your conversation is not in Gemini lead (boss) mode, continue in the global/session architecture mode.',
      { status: 400, code: 'SESSION_REQUIRED' },
    );
  }
  const fetched = await fetchSnapshot({ ...options, sessionId }, signal);
  const { runtime, snapshot } = fetched;
  const advisor = snapshot?.advisor;
  if (advisor?.leadActive) {
    const scopes = Array.isArray(advisor.leadScopes) ? advisor.leadScopes : [];
    const inScope = scopes.some(
      (scope) => scope && Array.isArray(scope.allowedSessionIds) && scope.allowedSessionIds.includes(sessionId),
    );
    if (!inScope) {
      throw fail('Session is outside the active Gemini-lead scope.', { status: 403, code: 'SESSION_OUT_OF_SCOPE' });
    }
  }
  if (snapshot?.state?.architecture?.mode !== 'boss') {
    throw fail('Gemini-Advisor tools require Hub BOSS architecture mode.', { status: 409, code: 'BOSS_MODE_REQUIRED' });
  }
  assertNotSoloEnv(options?.env ?? process.env);
  const request = (route, { body } = {}) =>
    requestJson(runtime, route, {
      signal,
      ...(body !== undefined ? { body } : {}),
      sessionId,
      limit: 65536,
    });
  let result;
  switch (name) {
    case 'boss_advisor_status':
      result = await request('/_hub/advisor/status');
      break;
    case 'boss_advisor_facts':
      result = await request('/_hub/advisor/facts');
      break;
    case 'boss_advisor_poll_once':
      result = await request('/_hub/advisor/poll-once', { body: {} });
      break;
    case 'boss_advisor_emergency_stop':
      result = await request('/_hub/advisor/emergency-stop', {
        body: { ...(typeof args.reason === 'string' && args.reason.trim() ? { reason: args.reason.trim() } : {}) },
      });
      break;
    case 'boss_manager_inbox':
      result = await request('/_hub/advisor/manager/inbox');
      break;
    case 'boss_manager_claim':
      result = await request('/_hub/advisor/manager/claim', {
        body: { directiveId: args.directive_id, sessionId },
      });
      break;
    case 'boss_manager_report':
      result = await request('/_hub/advisor/manager/report', {
        body: {
          directiveId: args.directive_id,
          sessionId,
          status: args.status,
          summary: typeof args.summary === 'string' ? args.summary : '',
          ...(args.modified_paths !== undefined ? { modifiedPaths: args.modified_paths } : {}),
          ...(typeof args.code === 'string' && args.code.trim() ? { code: args.code.trim() } : {}),
        },
      });
      break;
    default:
      throw fail('Unknown advisor tool.');
  }
  return textResult(JSON.stringify(sanitizeHubValue(result, runtime.token)));
}

/**
 * Start the SSE watcher. Returns `{ close(), connectionCount }`.
 * Backoff doubles from 1s up to 15s and resets after a successful `ready` event.
 */
export function startEventWatcher(server, options, { onDirty } = {}) {
  let closed = false;
  let attempt = 0;
  let timer;
  let request;
  let debounce;
  const controller = new AbortController();
  const notify = () => {
    if (closed) return;
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      if (closed) return;
      if (typeof onDirty === 'function') onDirty();
      try { void server.sendToolListChanged?.(); } catch { /* transport already closed */ }
    }, SCHEMA_DEBOUNCE_MS);
    debounce.unref?.();
  };

  const schedule = () => {
    if (closed) return;
    const delay = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** attempt);
    attempt = Math.min(attempt + 1, 10);
    timer = setTimeout(connect, delay);
    timer.unref?.();
  };

  function connect() {
    if (closed) return;
    let runtime;
    try { runtime = readRuntime(options.dataDirectory); }
    catch { schedule(); return; }
    let buffer = '';
    request = http.request({
      hostname: '127.0.0.1', port: runtime.port, path: '/_hub/events', method: 'GET',
      headers: {
        Authorization: `Bearer ${runtime.token}`,
        Accept: 'text/event-stream',
        [HUB_CLIENT_HEADER]: HUB_CLIENT_ID,
      },
    }, (res) => {
      if (res.statusCode !== 200) { res.destroy(); schedule(); return; }
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        if (buffer.length > 65536) buffer = '';
        buffer += chunk;
        let index;
        while ((index = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          const event = /^event:\s*(.+)$/m.exec(frame)?.[1]?.trim();
          if (event === 'ready') attempt = 0;
          else if (event === 'schema_dirty') notify();
        }
      });
      res.on('end', () => { if (!closed) schedule(); });
      res.on('error', () => { if (!closed) schedule(); });
    });
    request.on('error', () => { if (!closed) schedule(); });
    request.end();
  }

  connect();
  return {
    close() {
      closed = true;
      clearTimeout(timer);
      clearTimeout(debounce);
      controller.abort();
      try { request?.destroy(); } catch { /* already destroyed */ }
    },
  };
}

function normalizeCwdKey(cwd) {
  if (typeof cwd !== 'string' || !cwd.trim()) return null;
  const resolved = path.resolve(cwd.trim());
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function resolveDelegateTimeoutMs(env = process.env) {
  const raw = env?.HUB_MCP_DELEGATE_TIMEOUT_MS;
  if (raw === undefined || raw === '') return DELEGATE_TIMEOUT_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) return DELEGATE_TIMEOUT_MS;
  return Math.min(REQUEST_TIMEOUT_MS, Math.max(1000, parsed));
}

function capHubText(value, max) {
  if (typeof value !== 'string') return '';
  return value.length > max ? value.slice(0, max) : value;
}

function summarizeHubTask(task, detailed = false) {
  const t = task && typeof task === 'object' ? task : {};
  const summary = {
    taskId: t.taskId,
    title: t.title,
    tool: t.tool,
    status: t.status,
    provider: t.provider,
    model: t.model,
    cwd: t.cwd,
    startedAt: t.startedAt,
    updatedAt: t.updatedAt,
    endedAt: t.endedAt,
    ...(t.spent !== undefined ? { spent: t.spent } : {}),
    ...(t.error ? { error: capHubText(String(t.error), detailed ? 400 : 300) } : {}),
    ...(t.verification ? { verification: t.verification } : {}),
  };
  if (!detailed) return summary;
  const messages = Array.isArray(t.messages) ? t.messages : [];
  let lastMessage = '';
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message && message.role === 'assistant') {
      lastMessage = capHubText(String(message.text ?? ''), 1200);
      break;
    }
  }
  const logs = (Array.isArray(t.logs) ? t.logs : []).slice(-5).map((log) =>
    capHubText(typeof log === 'string' ? log : JSON.stringify(log ?? ''), 300));
  return {
    ...summary,
    ...(lastMessage ? { lastMessage } : {}),
    ...(logs.length ? { logs } : {}),
  };
}

function hubTaskTimestamp(task) {
  return Date.parse(task?.updatedAt || task?.startedAt || '') || 0;
}

function assertNotSoloEnv(env = process.env) {
  const solo = String(env?.AGY_SOLO ?? '').trim();
  const depth = Number(env?.AGY_DELEGATION_DEPTH ?? 0);
  if (solo === '1' || solo.toLowerCase() === 'true' || (Number.isFinite(depth) && depth >= 1)) {
    throw fail(
      'Solo mode or nested delegation is active (AGY_SOLO=1 / AGY_DELEGATION_DEPTH>=1); recursive subagent dispatch is forbidden.',
      { status: 409, code: 'SOLO_MODE_ACTIVE' },
    );
  }
}

/** Global architecture mode when the server starts; '' (full instructions) when it cannot be read. */
function readStartupMode(dataDirectory) {
  try {
    const file = path.join(dataDirectory, 'hub', 'hub-state.json');
    if (fs.statSync(file).size > MAX_STATE_BYTES) return '';
    return String(JSON.parse(fs.readFileSync(file, 'utf8'))?.architecture?.mode ?? '');
  } catch {
    return '';
  }
}

export function createHubServer(
  options,
  { timeoutMs = REQUEST_TIMEOUT_MS, delegateTimeoutMs = resolveDelegateTimeoutMs() } = {},
) {
  const profile = normalizeToolProfile(options?.profile);
  const activeWriteCwds = new Set();
  const allowedTools =
    profile === 'orchestrator'
      ? [...HUB_ORCHESTRATOR_TOOL_NAMES]
      : profile === 'all'
        ? [...HUB_TOOL_NAMES, ...HUB_ORCHESTRATOR_TOOL_NAMES]
        : [...HUB_TOOL_NAMES];
  const server = new Server({ name: 'antigravity-subagent-hub', version: '1.0.0' }, {
    capabilities: { tools: { listChanged: true } },
    instructions: buildHubInstructions(null, profile, readStartupMode(options?.dataDirectory)),
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    let snapshot = null;
    try {
      snapshot = (await fetchSnapshot(options, AbortSignal.timeout(5000), { allowAutoStart: false })).snapshot;
    } catch { snapshot = null; } // Graceful offline fallback: advertise the unlocked schema.
    return { tools: buildServerHubTools(profile, snapshot, resolveConfiguredSessionId(options)) };
  });

  server.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
    let snapshot = null;
    let runtime = null;
    let args = null;
    let argSessionId = null;
    let snapshotOptions = options;
    let softController = null;
    let softTimedOut = false;
    let softTimer = null;
    let softTimeoutMs = 0;
    try {
      if (!allowedTools.includes(params.name)) throw fail('Unknown hub tool.');
      args = params.arguments || {};
      if (HUB_ADVISOR_TOOL_NAMES.includes(params.name)) {
        validateAdvisorArguments(params.name, args);
        return await handleAdvisorTool(params.name, args, extra, options, timeoutMs);
      }
      if (HUB_ORCHESTRATOR_TOOL_NAMES.includes(params.name)) {
        validateOrchestratorArguments(params.name, args);
        return await handleOrchestratorTool(params.name, args, extra, options, timeoutMs);
      }
      validateArguments(params.name, args);
      if (params.name === 'offload_file_analysis') {
        assertNotSoloEnv(options?.env ?? process.env);
        let advisorRuntime = null;
        try {
          advisorRuntime = readAdvisorRuntime();
          const timeout = Math.max(1000, Math.min(typeof timeoutMs === 'number' ? timeoutMs : 180000, 180000));
          const signals = [AbortSignal.timeout(timeout)];
          if (extra?.signal) signals.push(extra.signal);
          const signal = AbortSignal.any(signals);
          const body = { ...args };
          const mirroredSession =
            typeof body.session_id === 'string' && body.session_id.trim() ? body.session_id.trim() : '';
          delete body.session_id;
          if (!body.advisor_session_id) {
            const fallback =
              mirroredSession || (typeof options?.sessionId === 'string' ? options.sessionId.trim() : '');
            if (fallback) body.advisor_session_id = fallback;
          }
          const result = await requestAdvisorJson(advisorRuntime, '/api/mcp/offload_file_analysis', {
            signal,
            body,
          });
          const sanitized = sanitizeHubValue(result, advisorRuntime.token) ?? result;
          const text = JSON.stringify(sanitized);
          return textResult(text.length > 12000 ? text.slice(0, 12000) : text);
        } catch (error) {
          const token = advisorRuntime?.token;
          const payload = isPlainObject(error?.payload) ? sanitizeHubValue(error.payload, token) : null;
          const code = typeof error?.code === 'string' && error.code ? error.code : 'ADVISOR_UNAVAILABLE';
          const out = isPlainObject(payload)
            ? { ok: false, error: code, error_code: code, ...payload }
            : {
                ok: false,
                error: code,
                error_code: code,
                message: redactSecret(error instanceof Error ? error.message : 'Ask-Neon file analysis failed.', token),
                ...(typeof error?.status === 'number' ? { status_code: error.status } : {}),
              };
          return textResult(JSON.stringify(out), true);
        }
      }
      const configuredSessionId = resolveConfiguredSessionId(options);
      argSessionId =
        typeof args.session_id === 'string' && args.session_id.trim()
          ? normalizeMcpSessionId(args.session_id) ?? configuredSessionId
          : configuredSessionId;
      const signals = [AbortSignal.timeout(Math.min(timeoutMs, REQUEST_TIMEOUT_MS))];
      if (extra?.signal) signals.push(extra.signal);
      if (params.name === 'delegate_heavy_subagent' || params.name === 'offload_fast_task') {
        softTimeoutMs = Math.min(delegateTimeoutMs, timeoutMs, REQUEST_TIMEOUT_MS);
        softController = new AbortController();
        softTimer = setTimeout(() => {
          if (!extra?.signal?.aborted) {
            softTimedOut = true;
            softController.abort();
          }
        }, softTimeoutMs);
        signals.push(softController.signal);
      }
      const signal = AbortSignal.any(signals);
      snapshotOptions = argSessionId ? { ...options, sessionId: argSessionId } : options;
      const fetched = await fetchSnapshot(snapshotOptions, signal);
      runtime = fetched.runtime;
      snapshot = fetched.snapshot;
      if (params.name === 'hub_inspect_health') {
        const report = await requestJson(runtime, '/_hub/health/report', { signal, limit: 65536 });
        return textResult(JSON.stringify(sanitizeHubValue(report, runtime.token)));
      }
      if (params.name === 'hub_diagnose_failures') {
        const q = new URLSearchParams();
        if (typeof args.provider === 'string' && args.provider.trim()) q.set('provider', args.provider.trim());
        if (typeof args.task_id === 'string' && args.task_id.trim()) q.set('task_id', args.task_id.trim());
        if (typeof args.limit === 'number') q.set('limit', String(args.limit));
        const qs = q.toString();
        const report = await requestJson(runtime, `/_hub/diagnostics/failures${qs ? `?${qs}` : ''}`, { signal, limit: 65536 });
        return textResult(JSON.stringify(sanitizeHubValue(report, runtime.token)));
      }
      if (params.name === 'hub_propose_or_apply_tuning') {
        const result = await requestJson(runtime, '/_hub/auto-tune', {
          signal,
          body: {
            reason: args.reason,
            changes: args.changes,
            ...(args.dry_run !== undefined ? { dryRun: args.dry_run } : {}),
          },
          limit: 65536,
        });
        return textResult(JSON.stringify(sanitizeHubValue(result, runtime.token)));
      }
      if (params.name === 'abort_subagent') {
        const result = await requestJson(runtime, '/_hub/abort', { signal, body: { task_id: args.task_id }, limit: 65536 });
        const text = JSON.stringify({ ok: Boolean(result?.ok), taskId: result?.taskId ?? args.task_id, status: result?.status ?? 'unknown' });
        return textResult(`${text}\n${formatHubRoutingStatus(snapshot)}`);
      }
      if (params.name === 'request_agy_official_advisory') {
        const result = await requestJson(runtime, '/_hub/agy-official/advisory/request', {
          signal,
          body: {
            sessionId: args.session_id || resolveConfiguredSessionId(options) || 'default',
            trigger: args.trigger,
            ...(args.user_authorization_quote ? { userAuthorizationQuote: args.user_authorization_quote } : {}),
            brief: args.brief,
          },
          limit: 65536,
        });
        if (result?.ok) {
          const resolvedModel = String(result?.ticket?.resolvedModel || '').trim();
          const isConcreteCliSlug =
            Boolean(resolvedModel) && !['pro', 'flash', 'flash_lite'].includes(resolvedModel.toLowerCase());
          if (args.execute_via_cli !== false && isConcreteCliSlug && result?.ticket?.ticketId) {
            const cliResult = await requestJson(runtime, '/_hub/agy-official/advisory/run-cli', {
              signal,
              body: {
                ticketId: result.ticket.ticketId,
                cwd: typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd.trim() : process.cwd(),
                ...(typeof args.startup_timeout_ms === 'number' ? { startupTimeoutMs: args.startup_timeout_ms } : {}),
              },
              limit: 262144,
            });
            return textResult(
              JSON.stringify({
                ...sanitizeHubValue(cliResult, runtime.token),
                executionMode: 'agy_cli',
                autoSettled: true,
              }),
              !cliResult?.ok,
            );
          }
          return textResult(JSON.stringify({
            ...sanitizeHubValue(result, runtime.token),
            nativeSubagent: { typeName: 'research', model: 'pro', readOnly: true, directEditsForbidden: true },
          }));
        }
        return textResult(JSON.stringify(sanitizeHubValue(result, runtime.token)), true);
      }
      if (params.name === 'settle_agy_official_advisory') {
        const result = await requestJson(runtime, '/_hub/agy-official/advisory/settle', {
          signal,
          body: {
            ticketId: args.ticket_id,
            outcome: args.outcome,
            status: args.outcome === 'success' ? 'completed' : 'failed',
            rateLimitedOrForbidden: args.outcome === 'rate_limited',
            ...(args.summary ? { summary: args.summary, ...(args.outcome !== 'success' ? { error: args.summary } : {}) } : {}),
          },
          limit: 65536,
        });
        return textResult(JSON.stringify(sanitizeHubValue(result, runtime.token)), !result?.ok);
      }
      if (params.name === 'get_task_status') {
        const snap = snapshot;
        const tasks = snap?.state?.tasks ?? snap?.tasks ?? [];
        if (args.task_id) {
          const id = args.task_id;
          let task = tasks.find((item) => item && item.taskId === id);
          if (!task && runtime) {
            try {
              const detail = await requestJson(runtime, `/_hub/tasks/${encodeURIComponent(id)}`, { signal, limit: 65536 });
              const candidate = detail?.task ?? detail;
              if (candidate && typeof candidate === 'object' && (candidate.taskId || candidate.status || candidate.title))
                task = candidate;
            } catch { /* Fall through to TASK_NOT_FOUND. */ }
          }
          if (!task) {
            return textResult(JSON.stringify({
              ok: false,
              code: 'TASK_NOT_FOUND',
              task_id: id,
              hint: 'Use a task_id from [subagent_meta: ...] or omit task_id to list recent tasks.',
            }), true);
          }
          const routing = capHubText(formatHubRoutingStatus(snap), 1000);
          let detail = summarizeHubTask(task, true);
          let text = JSON.stringify({ ok: true, found: true, task: detail, routing_status: routing });
          if (text.length > 6000) {
            delete detail.logs;
            text = JSON.stringify({ ok: true, found: true, task: detail, routing_status: routing });
          }
          if (text.length > 6000) {
            delete detail.lastMessage;
            text = JSON.stringify({ ok: true, found: true, task: detail, routing_status: routing });
          }
          if (text.length > 6000) {
            detail.error = capHubText(detail.error || '', 200);
            text = JSON.stringify({ ok: true, found: true, task: detail, routing_status: routing });
          }
          return textResult(text.length > 6000 ? text.slice(0, 6000) : text);
        }
        const recent = [...tasks]
          .filter((item) => item && typeof item === 'object')
          .sort((a, b) => hubTaskTimestamp(b) - hubTaskTimestamp(a))
          .slice(0, 10)
          .map((item) => summarizeHubTask(item, false));
        return textResult(JSON.stringify({ ok: true, tasks: recent, routing_status: formatHubRoutingStatus(snap) }));
      }
      assertNotSoloEnv(options?.env ?? process.env);
      const cwd = args.cwd || args.packet?.cwd;
      const writeCwdKey =
        params.name === 'delegate_heavy_subagent'
          ? normalizeCwdKey(cwd)
          : null;
      if (writeCwdKey && activeWriteCwds.has(writeCwdKey)) {
        throw fail(
          'Parallel delegate_heavy_subagent calls writing the same cwd are forbidden. Wait for the active task to finish or assign a disjoint cwd.',
          { status: 409, code: 'PARALLEL_SAME_CWD_FORBIDDEN' },
        );
      }
      if (writeCwdKey) activeWriteCwds.add(writeCwdKey);
      const route = params.name === 'offload_fast_task' ? '/_hub/offload' : '/_hub/delegate';
      let autoPacket = args.packet;
      if (
        params.name === 'delegate_heavy_subagent' &&
        !autoPacket &&
        typeof args.prompt === 'string' &&
        args.prompt.trim() &&
        Array.isArray(args.files) &&
        args.files.length >= 1 &&
        args.files.length <= 3
      ) {
        const effMode = String(snapshot?.state?.architecture?.mode || '').toLowerCase();
        const effAutoLevel = String(snapshot?.state?.architecture?.autoLevel || '').toLowerCase();
        if (effMode === 'demiurge' || (effMode === 'auto' && effAutoLevel === 'project')) {
          const cleanPaths = args.files
            .filter((f) => typeof f === 'string' && f.trim())
            .map((f) => f.trim());
          if (cleanPaths.length >= 1 && cleanPaths.length <= 3) {
            autoPacket = {
              schemaVersion: 'req-015-contract-v1',
              taskId: `auto-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
              objective: args.prompt.trim(),
              ...(cwd ? { cwd } : {}),
              writeDomain: cleanPaths[0],
              allowedPaths: cleanPaths,
              permissionMode: args.permission_mode || 'acceptEdits',
              maxTurns: 20,
              deadlineMs: 180000,
              acceptanceCriteria: ['Requested edits applied cleanly within allowedPaths without regressions.'],
            };
          }
        }
      }
      const body = {
        ...args,
        ...(autoPacket ? { packet: autoPacket } : {}),
        ...(args.acknowledge_dirty === true || args.acknowledgeDirty === true ? { acknowledgeDirty: true } : {}),
        ...(args.web_access === true || args.webAccess === true ? { webAccess: true } : {}),
        ...(typeof (args.web_mode ?? args.webMode) === 'string' && ['fetch', 'browser', 'auth_browser'].includes(args.web_mode ?? args.webMode)
          ? { webMode: args.web_mode ?? args.webMode }
          : {}),
      };
      const hasProgressToken = extra?._meta?.progressToken !== undefined && extra?._meta?.progressToken !== null;
      let progressSeq = 0;
      let progressTimer = null;
      let lastProgressMsg = '';
      if (hasProgressToken) {
        const label = typeof args.toolSummary === 'string' && args.toolSummary.trim()
          ? `${params.name}: ${args.toolSummary.trim()}`
          : `${params.name}: dispatched`;
        lastProgressMsg = label;
        void sendProgress(extra, ++progressSeq, label);
        const targetCwdKey = normalizeCwdKey(cwd);
        const dispatchStartedAt = Date.now();
        progressTimer = setInterval(async () => {
          if (signal.aborted || !runtime) return;
          try {
            const st = await requestJson(runtime, '/_hub/state', {
              signal: AbortSignal.timeout(1500),
              limit: MAX_STATE_BYTES,
              ...(argSessionId ? { sessionId: argSessionId } : {}),
            });
            const tasks = st?.state?.tasks ?? st?.tasks ?? [];
            const active = tasks.find((item) => {
              if (!item || (item.status !== 'running' && item.status !== 'queued')) return false;
              if (item.tool && item.tool !== params.name) return false;
              const startedMs = Date.parse(item.startedAt || '') || 0;
              if (startedMs && startedMs < dispatchStartedAt - 10_000) return false;
              if (targetCwdKey && item.cwd && normalizeCwdKey(item.cwd) !== targetCwdKey) return false;
              return true;
            });
            if (!active) return;
            const routeLabel = [active.provider, active.model].filter(Boolean).join('/');
            const thinkingRaw = typeof active.thinking === 'string' ? active.thinking.trim() : '';
            const lastLine = thinkingRaw
              ? thinkingRaw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-1)[0] || ''
              : '';
            const snippet = lastLine ? capHubText(lastLine, 96) : (active.status || 'running');
            const msg = routeLabel ? `${routeLabel}: ${snippet}` : `${params.name}: ${snippet}`;
            if (msg !== lastProgressMsg) {
              lastProgressMsg = msg;
              void sendProgress(extra, ++progressSeq, msg);
            }
          } catch {
            /* best-effort progress polling */
          }
        }, 2500);
      }
      try {
        const res = await requestJson(runtime, route, {
          signal,
          body,
          ...(argSessionId ? { sessionId: argSessionId } : {}),
        });
        if (hasProgressToken) {
          void sendProgress(extra, ++progressSeq, `${params.name}: completed`);
        }
        return toolText(res, snapshot);
      } finally {
        if (progressTimer) clearInterval(progressTimer);
        if (writeCwdKey) activeWriteCwds.delete(writeCwdKey);
        if (softTimer) clearTimeout(softTimer);
      }
    } catch (error) {
      if (softTimer) clearTimeout(softTimer);
      if (softTimedOut && !extra?.signal?.aborted) {
        let snap = null;
        try {
          if (runtime) {
            snap = await requestJson(runtime, '/_hub/state', {
              signal: AbortSignal.timeout(2000),
              limit: MAX_STATE_BYTES,
              ...(argSessionId ? { sessionId: argSessionId } : {}),
            });
          } else {
            snap = (await fetchSnapshot(snapshotOptions, AbortSignal.timeout(2000), { allowAutoStart: false })).snapshot;
          }
        } catch { snap = null; }
        const cwd = args?.cwd || args?.packet?.cwd || args?.packet?.writeDomain;
        const cwdKey = normalizeCwdKey(cwd);
        const tasks = snap?.state?.tasks ?? snap?.tasks ?? [];
        const matches = tasks.filter((item) =>
          item && item.tool === params.name && (!cwdKey || normalizeCwdKey(item.cwd) === cwdKey));
        const running = matches.find((item) => item.status === 'running' || item.status === 'queued');
        const match = running || [...matches].sort((a, b) => hubTaskTimestamp(b) - hubTaskTimestamp(a))[0] || null;
        const payload = {
          ok: false,
          code: 'DELEGATE_SOFT_TIMEOUT',
          error: `Subagent soft timeout after ${softTimeoutMs}ms (host MCP hard limit ~180s); task may still be running in Hub.`,
          timeout_ms: softTimeoutMs,
          tool: params.name,
          ...(cwd ? { cwd } : {}),
          ...(match ? {
            task_id: match.taskId,
            task_status: match.status,
            ...(match.title ? { task_title: match.title } : {}),
          } : {}),
          hint: 'Do not blind-retry or start a second writer on the same files. Call get_task_status with task_id (the task counts as done only once its verification.status is passed, when it has one), abort_subagent if returning to edit, wait/backoff on provider cooldown (404/429/500), then continue.',
          routing_status: formatHubRoutingStatus(snap, null),
        };
        return textResult(JSON.stringify(payload), true);
      }
      const text = structuredErrorText(error, snapshot);
      return textResult(
        HUB_ORCHESTRATOR_TOOL_NAMES.includes(params?.name) ? capOrchestratorText(text) : text,
        true,
      );
    }
  });

  return server;
}

function isEntrypoint(entryPath, moduleUrl) {
  if (!entryPath) return false;
  const selfPath = fileURLToPath(moduleUrl);
  try {
    return fs.realpathSync(entryPath) === fs.realpathSync(selfPath);
  } catch {
    return path.resolve(entryPath) === path.resolve(selfPath);
  }
}

if (isEntrypoint(process.argv[1], import.meta.url)) {
  try {
    const options = parseHubOptions(process.argv.slice(2));
    const server = createHubServer(options);
    server.onerror = () => process.stderr.write('MCP protocol error.\n');
    const watcher = startEventWatcher(server, options);
    const close = () => { watcher.close(); void server.close(); };
    process.stdin.once('end', close);
    process.once('SIGINT', close);
    process.once('SIGTERM', close);
    await server.connect(new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: MAX_RESPONSE_BYTES }));
  } catch (error) {
    process.stderr.write(`${error instanceof HubError ? error.message : 'Unable to start the Subject Harness MCP server.'}\n`);
    process.exitCode = 1;
  }
}
