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
exports.resolveAgyBin = resolveAgyBin;
exports.buildAgyArgs = buildAgyArgs;
exports.resolveAgyInvocation = resolveAgyInvocation;
exports.getActiveAgyProcessCount = getActiveAgyProcessCount;
exports.killAllActiveAgyProcesses = killAllActiveAgyProcesses;
exports.parseAgyStreamJson = parseAgyStreamJson;
exports.classifyAgyFailure = classifyAgyFailure;
exports.checkAgyLoginStatus = checkAgyLoginStatus;
exports.stopAgyBackgroundServer = stopAgyBackgroundServer;
exports.runAgyNative = runAgyNative;
exports.discoverAgyModels = discoverAgyModels;
exports.runAgyUsage = runAgyUsage;
/**
 * R46 — Antigravity native subagent driver (`agy` headless CLI).
 *
 * Uses the official task-level CLI (`agy -p --output-format stream-json`).
 * It must never be wrapped as a raw chat-completion proxy (ToS §6b).
 */
const node_child_process_1 = require("node:child_process");
const node_fs_1 = require("node:fs");
const os = __importStar(require("node:os"));
const path = __importStar(require("node:path"));
const agyAccountParityGuard_1 = require("../agyAccountParityGuard");
const agyCliLifecycle_1 = require("../agyCliLifecycle");
const QUOTA_PATTERN = /(quota|usage limit|limit reached|resource_exhausted|exceeded.*(quota|limit)|额度|配额)/i;
const RATE_PATTERN = /(rate[ _-]?limit|too many requests|\b429\b)/i;
const AUTH_PATTERN = /(unauthorized|not logged in|login required|authentication|forbidden|\b401\b|\b403\b|未登录|登录)/i;
function expandHome(p) {
    if (p === '~')
        return os.homedir();
    if (p.startsWith('~/') || p.startsWith('~\\'))
        return path.join(os.homedir(), p.slice(2));
    return p;
}
function resolveAgyBin(env = process.env, explicit) {
    const candidate = explicit ||
        env.SUBJECT_HARNESS_AGY_BIN_PATH ||
        env.SUBAGENT_HUB_AGY_BIN_PATH ||
        env.AGY_BIN_PATH ||
        env.AGY_BIN;
    if (candidate && String(candidate).trim()) {
        return expandHome(String(candidate).trim());
    }
    if (process.platform !== 'win32') {
        const candidates = [
            expandHome('~/.local/bin/agy'),
            expandHome('~/.config/Antigravity/bin/agy'),
            '/usr/local/bin/agy',
        ];
        for (const c of candidates) {
            if ((0, node_fs_1.existsSync)(c))
                return c;
        }
    }
    return 'agy';
}
function buildAgyArgs(input) {
    const args = ['-p', input.prompt, '--output-format', input.outputFormat ?? 'stream-json'];
    if (input.modelSlug)
        args.push('--model', input.modelSlug);
    if (input.mode)
        args.push('--mode', input.mode);
    if (input.noServer)
        args.push('--no-server');
    return args;
}
function resolveAgyInvocation(binPath, args, env = process.env) {
    const p = resolveAgyBin(env, binPath);
    const lower = p.toLowerCase();
    if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
        return { command: process.execPath, args: [p, ...args], shell: false, display: `node ${path.basename(p)}` };
    }
    if (process.platform === 'win32' && (lower.endsWith('.cmd') || lower.endsWith('.bat'))) {
        return { command: p, args, shell: true, display: path.basename(p) };
    }
    return { command: p, args, shell: false, display: path.basename(p) || 'agy' };
}
function killProcessTree(child) {
    try {
        if (process.platform === 'win32' && child.pid) {
            const killer = (0, node_child_process_1.spawn)('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
                windowsHide: true,
                stdio: 'ignore',
            });
            killer.on('error', () => {
                try {
                    child.kill('SIGKILL');
                }
                catch {
                    /* ignore */
                }
            });
        }
        else {
            child.kill('SIGKILL');
        }
    }
    catch {
        try {
            child.kill('SIGKILL');
        }
        catch {
            /* ignore */
        }
    }
}
const activeAgyChildren = new Set();
function getActiveAgyProcessCount() {
    return activeAgyChildren.size;
}
function killAllActiveAgyProcesses(_reason) {
    const children = Array.from(activeAgyChildren);
    for (const child of children)
        killProcessTree(child);
    const count = children.length;
    activeAgyChildren.clear();
    return count;
}
const MAX_CAPTURE_BYTES = 4 * 1024 * 1024;
function runCapture(invocation, input) {
    return new Promise((resolve) => {
        let stdout = '';
        let stderr = '';
        let timedOut = false;
        let settled = false;
        let child;
        try {
            child = (0, node_child_process_1.spawn)(invocation.command, invocation.args, {
                cwd: input.cwd,
                env: (0, agyAccountParityGuard_1.sanitizeAgyCliEnv)({ ...process.env, ...(input.env ?? {}) }),
                windowsHide: true,
                shell: invocation.shell,
                stdio: ['pipe', 'pipe', 'pipe'],
            });
        }
        catch (err) {
            resolve({ stdout: '', stderr: '', exitCode: null, signal: null, timedOut: false, spawnError: String(err?.message ?? err) });
            return;
        }
        activeAgyChildren.add(child);
        const finish = (run) => {
            if (settled)
                return;
            settled = true;
            activeAgyChildren.delete(child);
            clearTimeout(timer);
            resolve({ ...run, stdout, stderr });
        };
        const timer = setTimeout(() => {
            timedOut = true;
            killProcessTree(child);
        }, Math.max(1000, input.timeoutMs));
        timer.unref?.();
        child.on('exit', () => {
            activeAgyChildren.delete(child);
        });
        child.on('error', (err) => {
            activeAgyChildren.delete(child);
            finish({ exitCode: null, signal: null, timedOut, spawnError: String(err?.message ?? err) });
        });
        child.stdout?.on('data', (chunk) => {
            if (stdout.length < MAX_CAPTURE_BYTES)
                stdout += chunk.toString('utf8').slice(0, MAX_CAPTURE_BYTES - stdout.length);
        });
        child.stderr?.on('data', (chunk) => {
            if (stderr.length < MAX_CAPTURE_BYTES)
                stderr += chunk.toString('utf8').slice(0, MAX_CAPTURE_BYTES - stderr.length);
        });
        child.on('close', (code, signal) => {
            activeAgyChildren.delete(child);
            finish({ exitCode: code, signal: signal ?? null, timedOut });
        });
        try {
            if (typeof input.stdin === 'string')
                child.stdin?.write(input.stdin);
            child.stdin?.end();
        }
        catch {
            /* ignore stdin errors */
        }
    });
}
function extractTextFromContent(content) {
    if (typeof content === 'string')
        return content;
    if (Array.isArray(content)) {
        return content
            .map((item) => {
            if (typeof item === 'string')
                return item;
            if (item && typeof item === 'object') {
                const obj = item;
                if (typeof obj.text === 'string')
                    return obj.text;
                if (typeof obj.content === 'string')
                    return obj.content;
            }
            return '';
        })
            .join('');
    }
    if (content && typeof content === 'object') {
        const obj = content;
        if (typeof obj.text === 'string')
            return obj.text;
    }
    return '';
}
function usageFrom(obj) {
    const raw = (obj.usage ?? obj.tokenUsage ?? obj.token_usage);
    if (!raw || typeof raw !== 'object')
        return {};
    const pick = (...keys) => {
        for (const k of keys) {
            const v = Number(raw[k]);
            if (Number.isFinite(v) && v >= 0)
                return v;
        }
        return undefined;
    };
    const inputTokens = pick('input_tokens', 'inputTokens', 'prompt_tokens', 'promptTokens');
    const outputTokens = pick('output_tokens', 'outputTokens', 'completion_tokens', 'completionTokens');
    const totalTokens = pick('total_tokens', 'totalTokens');
    return {
        ...(inputTokens !== undefined ? { inputTokens } : {}),
        ...(outputTokens !== undefined ? { outputTokens } : {}),
        ...(totalTokens !== undefined ? { totalTokens } : {}),
    };
}
function parseAgyStreamJson(stdout) {
    const events = [];
    const chunks = [];
    let resultText = '';
    let sessionId;
    let modelSlug;
    const tokenUsage = {};
    for (const line of String(stdout ?? '').split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith('{')) {
            if (trimmed)
                chunks.push(trimmed);
            continue;
        }
        let obj;
        try {
            obj = JSON.parse(trimmed);
        }
        catch {
            chunks.push(trimmed);
            continue;
        }
        events.push(obj);
        const initObj = obj.init && typeof obj.init === 'object' ? obj.init : undefined;
        const stepUpdateObj = obj.step_update && typeof obj.step_update === 'object'
            ? obj.step_update
            : undefined;
        const resultObj = obj.result && typeof obj.result === 'object' ? obj.result : undefined;
        const sid = obj.session_id ??
            obj.sessionId ??
            obj.conversation_id ??
            obj.thread_id ??
            stepUpdateObj?.conversation_id ??
            resultObj?.conversation_id ??
            resultObj?.session_id;
        if (typeof sid === 'string' && sid.trim())
            sessionId = sid.trim();
        const model = obj.model_slug ?? obj.modelSlug ?? obj.model ?? initObj?.model ?? resultObj?.model;
        if (typeof model === 'string' && model.trim())
            modelSlug = model.trim();
        const usage = usageFrom(resultObj ?? stepUpdateObj ?? obj);
        if (usage.inputTokens !== undefined)
            tokenUsage.inputTokens = usage.inputTokens;
        if (usage.outputTokens !== undefined)
            tokenUsage.outputTokens = usage.outputTokens;
        if (usage.totalTokens !== undefined)
            tokenUsage.totalTokens = usage.totalTokens;
        const msg = obj.message && typeof obj.message === 'object' ? obj.message : undefined;
        const contentText = extractTextFromContent(obj.content ?? msg?.content ?? obj.delta ?? obj.text ?? stepUpdateObj?.text_delta);
        const type = String(obj.type ?? obj.event ?? '').toLowerCase();
        const isResult = type.includes('result') || type.includes('final') || typeof obj.result === 'string';
        if (typeof obj.result === 'string' && obj.result.trim()) {
            resultText = obj.result;
        }
        else if (typeof resultObj?.response === 'string' && resultObj.response.trim()) {
            resultText = resultObj.response;
        }
        else if (isResult && contentText.trim()) {
            resultText = contentText;
        }
        else if (contentText.trim()) {
            chunks.push(contentText);
        }
        else if (typeof obj.message === 'string' && obj.message.trim()) {
            chunks.push(obj.message);
        }
    }
    return {
        events,
        finalText: (resultText || chunks.join('')).trim(),
        ...(sessionId ? { sessionId } : {}),
        ...(modelSlug ? { modelSlug } : {}),
        tokenUsage,
    };
}
function classifyAgyFailure(result) {
    const text = `${result.stderr ?? ''}\n${result.finalText ?? ''}`;
    const quotaExhausted = result.exitCode === 3 || QUOTA_PATTERN.test(text);
    const rateLimited = RATE_PATTERN.test(text);
    let failureKind;
    if (result.spawnError)
        failureKind = 'spawn_error';
    else if (result.timedOut)
        failureKind = 'timeout';
    else if (quotaExhausted)
        failureKind = 'quota_exhausted';
    else if (rateLimited)
        failureKind = 'rate_limited';
    else if (result.exitCode === 0 || result.exitCode === null)
        failureKind = undefined;
    else if (AUTH_PATTERN.test(text))
        failureKind = 'auth_error';
    else
        failureKind = 'nonzero_exit';
    return { quotaExhausted, rateLimited, ...(failureKind ? { failureKind } : {}) };
}
async function checkAgyLoginStatus(binPath, env, timeoutMs = agyCliLifecycle_1.DEFAULT_AGY_CLI_PROBE_TIMEOUT_MS) {
    const resolvedBin = resolveAgyBin(env, binPath);
    const cleanEnv = (0, agyAccountParityGuard_1.sanitizeAgyCliEnv)(env);
    const invocation = resolveAgyInvocation(resolvedBin, ['login', '--status'], cleanEnv);
    const raw = await runCapture(invocation, { cwd: process.cwd(), env: cleanEnv, timeoutMs });
    if (raw.spawnError || raw.timedOut) {
        return {
            signedIn: false,
            exitCode: raw.exitCode,
            raw: raw.stderr || raw.stdout,
            error: raw.spawnError || 'AGY_LOGIN_STATUS_TIMEOUT',
        };
    }
    return (0, agyAccountParityGuard_1.parseAgyLoginStatusOutput)(raw.stdout, raw.stderr, raw.exitCode);
}
/**
 * Stops any lingering shared background `agy server` process so old-account
 * servers do not stay alive when idle or after an account switch.
 * NEVER calls `agy logout` (which would sign out the Antigravity App).
 */
async function stopAgyBackgroundServer(binPath, env, timeoutMs = 8000) {
    try {
        const resolvedBin = resolveAgyBin(env, binPath);
        const cleanEnv = (0, agyAccountParityGuard_1.sanitizeAgyCliEnv)(env);
        const invocation = resolveAgyInvocation(resolvedBin, ['server', 'stop'], cleanEnv);
        const raw = await runCapture(invocation, { cwd: process.cwd(), env: cleanEnv, timeoutMs });
        return !raw.spawnError && !raw.timedOut && raw.exitCode === 0;
    }
    catch {
        return false;
    }
}
async function runAgyNative(input) {
    const started = Date.now();
    const timeoutMs = Math.max(1000, input.timeoutMs ?? 300000);
    const cleanEnv = (0, agyAccountParityGuard_1.sanitizeAgyCliEnv)(input.env);
    if (input.mode === 'plan') {
        cleanEnv.AGY_SOLO = '1';
    }
    const shouldSkipParity = input.skipParityCheck === true || input.env?.AGY_SKIP_PARITY_CHECK === '1';
    let startupWaitedMs = 0;
    let startupAttempts = 0;
    if (!shouldSkipParity) {
        const wake = await agyCliLifecycle_1.sharedAgyCliLifecycle.ensureReadyForRequest({
            binPath: input.binPath,
            env: cleanEnv,
            startupTimeoutMs: input.startupTimeoutMs,
            parityOptions: input.parityOptions,
            checkCliStatus: (probeTimeoutMs) => checkAgyLoginStatus(input.binPath, cleanEnv, probeTimeoutMs),
            stopStaleServer: () => stopAgyBackgroundServer(input.binPath, cleanEnv),
        });
        startupWaitedMs = wake.waitedMs;
        startupAttempts = wake.attempts;
        if (!wake.ok) {
            return {
                ok: false,
                exitCode: null,
                signal: null,
                timedOut: false,
                finalText: '',
                events: [],
                tokenUsage: {},
                durationMs: Date.now() - started,
                startupWaitedMs,
                startupAttempts,
                billingDomain: 'antigravity_native',
                quotaExhausted: false,
                rateLimited: false,
                failureKind: wake.parity.code,
                stderr: wake.parity.detail,
            };
        }
    }
    const args = buildAgyArgs({
        prompt: input.prompt,
        modelSlug: input.modelSlug,
        mode: input.mode,
        noServer: input.noServer,
    });
    const invocation = resolveAgyInvocation(input.binPath, args, cleanEnv);
    let pollingTimer;
    let raw;
    agyCliLifecycle_1.sharedAgyCliLifecycle.beginExecution();
    try {
        if (!shouldSkipParity) {
            pollingTimer = setInterval(() => {
                agyAccountParityGuard_1.sharedAgyAccountParityGuard.checkForAppSwitchNow(input.parityOptions);
            }, 1000);
            pollingTimer.unref?.();
        }
        raw = await runCapture(invocation, {
            cwd: input.cwd,
            env: cleanEnv,
            timeoutMs,
        });
    }
    finally {
        if (pollingTimer)
            clearInterval(pollingTimer);
        await agyCliLifecycle_1.sharedAgyCliLifecycle.endExecution();
    }
    const parsed = parseAgyStreamJson(raw.stdout);
    const classified = classifyAgyFailure({
        exitCode: raw.exitCode,
        timedOut: raw.timedOut,
        spawnError: raw.spawnError,
        stderr: raw.stderr,
        finalText: parsed.finalText,
    });
    const ok = !raw.spawnError &&
        !raw.timedOut &&
        raw.exitCode === 0 &&
        !classified.quotaExhausted &&
        !classified.rateLimited;
    return {
        ok,
        exitCode: raw.exitCode,
        signal: raw.signal,
        timedOut: raw.timedOut,
        ...(raw.spawnError ? { spawnError: raw.spawnError } : {}),
        ...(parsed.sessionId ? { sessionId: parsed.sessionId } : {}),
        modelSlug: parsed.modelSlug ?? input.modelSlug,
        finalText: parsed.finalText,
        events: parsed.events,
        tokenUsage: parsed.tokenUsage,
        durationMs: Date.now() - started,
        ...(startupAttempts > 0 ? { startupWaitedMs, startupAttempts } : {}),
        billingDomain: 'antigravity_native',
        quotaExhausted: classified.quotaExhausted,
        rateLimited: classified.rateLimited,
        ...(classified.failureKind ? { failureKind: classified.failureKind } : {}),
        stderr: raw.stderr.slice(0, 2000),
    };
}
async function discoverAgyModels(binPath, env = process.env, timeoutMs = 30000) {
    const cleanEnv = (0, agyAccountParityGuard_1.sanitizeAgyCliEnv)(env);
    const invocation = resolveAgyInvocation(binPath, ['models'], cleanEnv);
    let raw = await runCapture(invocation, { cwd: process.cwd(), env: cleanEnv, timeoutMs });
    if (raw.timedOut && !raw.spawnError) {
        // Cold-start retry once so initial CLI startup does not fail model discovery.
        raw = await runCapture(invocation, { cwd: process.cwd(), env: cleanEnv, timeoutMs });
    }
    const missingBinary = Boolean(raw.spawnError) ||
        (raw.exitCode !== 0 && /(MODULE_NOT_FOUND|Cannot find module|ENOENT|not recognized|is not recognized)/i.test(raw.stderr));
    if (missingBinary)
        return { available: false, models: [], error: 'AGY_NOT_FOUND' };
    if (raw.timedOut)
        return { available: false, models: [], error: 'AGY_MODELS_TIMEOUT' };
    const text = `${raw.stdout ?? ''}\n${raw.stderr ?? ''}`.trim();
    if (raw.exitCode !== 0) {
        return { available: true, models: [], error: `AGY_MODELS_EXIT_${raw.exitCode}`, raw: text.slice(0, 500) };
    }
    const models = [];
    try {
        const parsed = JSON.parse(raw.stdout);
        const list = Array.isArray(parsed)
            ? parsed
            : Array.isArray(parsed?.models)
                ? parsed.models
                : [];
        for (const item of list) {
            if (typeof item === 'string')
                models.push({ slug: item });
            else if (item && typeof item === 'object') {
                const obj = item;
                const slug = String(obj.slug ?? obj.id ?? obj.name ?? '').trim();
                if (slug) {
                    const tierRaw = String(obj.tier ?? '').toLowerCase();
                    const tier = tierRaw.includes('pro')
                        ? 'pro'
                        : tierRaw.includes('lite')
                            ? 'flash_lite'
                            : tierRaw.includes('flash')
                                ? 'flash'
                                : undefined;
                    models.push({
                        slug,
                        ...(tier ? { tier } : {}),
                        ...(typeof obj.displayName === 'string' ? { displayName: obj.displayName } : {}),
                    });
                }
            }
        }
    }
    catch {
        for (const rawLine of raw.stdout.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line)
                continue;
            if (/^(fetching|models?|available|usage|help)\b/i.test(line))
                continue;
            const withDisplay = /^(?:[-*]\s*)?([a-zA-Z0-9][a-zA-Z0-9._:/-]*)(?:\t+|\s{2,})(.+)$/.exec(line);
            let candidate = null;
            if (withDisplay) {
                candidate = { slug: withDisplay[1], displayName: withDisplay[2].trim() };
            }
            else {
                const plain = /^(?:[-*]\s*)?([a-zA-Z0-9][a-zA-Z0-9._:/-]*)$/.exec(line);
                if (plain)
                    candidate = { slug: plain[1] };
            }
            if (!candidate || candidate.slug.includes('...'))
                continue;
            if (/^(models?|available|usage|help)$/i.test(candidate.slug))
                continue;
            models.push(candidate.displayName
                ? { slug: candidate.slug, displayName: candidate.displayName }
                : { slug: candidate.slug });
        }
    }
    return { available: true, models };
}
async function runAgyUsage(binPath, env = process.env, timeoutMs = 15000) {
    const invocation = resolveAgyInvocation(binPath, ['usage'], env);
    const raw = await runCapture(invocation, { cwd: process.cwd(), env: (0, agyAccountParityGuard_1.sanitizeAgyCliEnv)(env), timeoutMs });
    if (Boolean(raw.spawnError) ||
        (raw.exitCode !== 0 && /(MODULE_NOT_FOUND|Cannot find module|ENOENT|not recognized|is not recognized)/i.test(raw.stderr))) {
        return { available: false, raw: '', exhausted: false, error: 'AGY_NOT_FOUND' };
    }
    const text = `${raw.stdout ?? ''}\n${raw.stderr ?? ''}`.trim();
    const exhausted = raw.exitCode === 3 || /(0%|exhausted|quota reached|no quota|额度.*用完|额度不足)/i.test(text);
    return { available: true, raw: text.slice(0, 1000), exhausted, ...(raw.exitCode !== 0 ? { error: `AGY_USAGE_EXIT_${raw.exitCode}` } : {}) };
}
agyAccountParityGuard_1.sharedAgyAccountParityGuard.registerKillActiveProcesses((reason) => killAllActiveAgyProcesses(reason));
//# sourceMappingURL=agyNativeDriver.js.map