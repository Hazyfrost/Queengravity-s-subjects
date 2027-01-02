"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AGY_OFFICIAL_ADVISOR_SYSTEM_PROMPT = exports.AGY_OFFICIAL_ADVISOR_ROLE_NAME = exports.MAX_EXACT_ERROR_CHARS = exports.MAX_SNIPPET_LINES = exports.MAX_SNIPPETS_IN_BRIEF = exports.MAX_ATTEMPTS_IN_BRIEF = exports.DEFAULT_MAX_ADVISOR_OUTPUT_TOKENS = exports.HARD_MAX_ADVISOR_INPUT_TOKENS = exports.DEFAULT_MAX_ADVISOR_INPUT_TOKENS = void 0;
exports.validateAndCompileEscalationBrief = validateAndCompileEscalationBrief;
/**
 * Minimal-context structured brief guard & read-only advisory prompt compiler
 * for `Agy Official` (Plan Phase 4 / Option 3).
 *
 * Prevents quota explosion by rejecting raw chat dumps/full files, enforcing a
 * hard 3,000-token ceiling, redacting secrets, and instructing the high-end
 * model to act purely as a 1-turn read-only solution proposer.
 */
const contractV1_1 = require("./contractV1");
const contextCompactor_1 = require("./contextCompactor");
exports.DEFAULT_MAX_ADVISOR_INPUT_TOKENS = 3000;
exports.HARD_MAX_ADVISOR_INPUT_TOKENS = 4500;
exports.DEFAULT_MAX_ADVISOR_OUTPUT_TOKENS = 1200;
exports.MAX_ATTEMPTS_IN_BRIEF = 4;
exports.MAX_SNIPPETS_IN_BRIEF = 3;
exports.MAX_SNIPPET_LINES = 50;
exports.MAX_EXACT_ERROR_CHARS = 1500;
exports.AGY_OFFICIAL_ADVISOR_ROLE_NAME = 'agy-official-advisor';
exports.AGY_OFFICIAL_ADVISOR_SYSTEM_PROMPT = [
    'You are a high-end read-only architecture and debugging advisor (AGY_SOLO=1, tool-free headless advisory mode).',
    'STRICT BUDGET & SCOPE RULES:',
    '1. Work ONLY from the structured EscalationBriefV1 report provided by the main agent.',
    '2. Do NOT call any MCP tools (including subagent-hub / get_worker_capabilities), do NOT scan the repository, do NOT read files, and do NOT attempt to edit files or run shell commands.',
    '3. Respond directly in plain Markdown in a single concise turn (<= 1,200 tokens) with:',
    '   - `root_cause`: precise root cause analysis',
    '   - `fix_plan`: minimal, exact step-by-step patch instructions for cheap workers',
    '   - `verify_command`: deterministic check to confirm the fix',
    '   - `pitfalls`: what caused the prior loop and how to avoid repeating it',
].join('\n');
function cleanText(value, maxChars) {
    const safe = (0, contractV1_1.redactContractSecrets)(String(value ?? '').trim());
    if (safe.length <= maxChars)
        return safe;
    return `${safe.slice(0, maxChars)}\n...[truncated]`;
}
function clampSnippetLines(code, maxLines) {
    const safe = (0, contractV1_1.redactContractSecrets)(String(code ?? ''));
    const lines = safe.split(/\r?\n/);
    if (lines.length <= maxLines)
        return { text: safe, truncated: false };
    return {
        text: `${lines.slice(0, maxLines).join('\n')}\n// ...[${lines.length - maxLines} lines omitted]`,
        truncated: true,
    };
}
function validateAndCompileEscalationBrief(raw, options) {
    const maxTokens = Math.min(exports.HARD_MAX_ADVISOR_INPUT_TOKENS, Math.max(800, Math.floor(options.maxInputTokens ?? exports.DEFAULT_MAX_ADVISOR_INPUT_TOKENS)));
    const maxOutputTokens = Math.max(400, Math.floor(options.maxOutputTokens ?? exports.DEFAULT_MAX_ADVISOR_OUTPUT_TOKENS));
    const missing = [];
    if (!raw || typeof raw !== 'object') {
        return {
            ok: false,
            status: 400,
            code: 'INVALID_ESCALATION_BRIEF',
            error: 'EscalationBriefV1 object is required.',
            offendingFields: ['brief'],
            estimatedTokens: 0,
            maxTokens,
        };
    }
    if (typeof raw.goal !== 'string' || !raw.goal.trim())
        missing.push('goal');
    if (typeof raw.question !== 'string' || !raw.question.trim())
        missing.push('question');
    if (typeof raw.exactError !== 'string' || !raw.exactError.trim())
        missing.push('exactError');
    if (!Array.isArray(raw.attempts) || raw.attempts.length === 0)
        missing.push('attempts');
    if (missing.length > 0) {
        return {
            ok: false,
            status: 400,
            code: 'INVALID_ESCALATION_BRIEF',
            error: `EscalationBriefV1 missing required fields: ${missing.join(', ')}.`,
            offendingFields: missing,
            estimatedTokens: 0,
            maxTokens,
        };
    }
    const rawTotalTokens = (0, contextCompactor_1.estimateTokens)(JSON.stringify(raw));
    if (rawTotalTokens > maxTokens * 2) {
        const offending = [];
        if ((0, contextCompactor_1.estimateTokens)(raw.exactError) > maxTokens * 0.5)
            offending.push('exactError');
        if ((0, contextCompactor_1.estimateTokens)(JSON.stringify(raw.minimalSnippets ?? [])) > maxTokens * 0.8)
            offending.push('minimalSnippets');
        if ((0, contextCompactor_1.estimateTokens)(JSON.stringify(raw.attempts)) > maxTokens * 0.6)
            offending.push('attempts');
        if ((0, contextCompactor_1.estimateTokens)(raw.goal) > 250)
            offending.push('goal');
        return {
            ok: false,
            status: 422,
            code: 'ESCALATION_BRIEF_TOO_LARGE',
            error: `EscalationBriefV1 raw payload (~${rawTotalTokens} tokens) exceeds hard ceiling (${maxTokens} tokens). Summarize the report before escalating to Agy Official.`,
            offendingFields: offending.length ? offending : ['brief'],
            estimatedTokens: rawTotalTokens,
            maxTokens,
        };
    }
    const goal = cleanText(raw.goal, 400);
    const criteria = (Array.isArray(raw.acceptanceCriteria) ? raw.acceptanceCriteria : [])
        .slice(0, 6)
        .map((c) => `- ${cleanText(c, 200)}`)
        .join('\n');
    const attemptsBlock = raw.attempts
        .slice(-exports.MAX_ATTEMPTS_IN_BRIEF)
        .map((a, idx) => [
        `### Attempt ${idx + 1} (${cleanText(a.worker, 60)})`,
        `- Hypothesis: ${cleanText(a.hypothesis, 240)}`,
        `- Action: ${cleanText(a.actionSummary, 280)}`,
        `- Result/Error: ${cleanText(a.verifyErrorSummary, 320)}`,
    ].join('\n'))
        .join('\n\n');
    const exactError = cleanText(raw.exactError, exports.MAX_EXACT_ERROR_CHARS);
    const snippetsBlock = (Array.isArray(raw.minimalSnippets) ? raw.minimalSnippets : [])
        .slice(0, exports.MAX_SNIPPETS_IN_BRIEF)
        .map((s) => {
        const clamped = clampSnippetLines(s.code, exports.MAX_SNIPPET_LINES);
        return `#### ${cleanText(s.path, 160)} (${cleanText(s.lineRange, 40)})\n\`\`\`\n${clamped.text}\n\`\`\``;
    })
        .join('\n\n');
    const question = cleanText(raw.question, 500);
    const compiledPrompt = [
        `[AGY_OFFICIAL_TICKET:${options.ticketId}]`,
        '# EscalationBriefV1 (Read-Only Advisory)',
        '',
        '## Goal',
        goal,
        ...(criteria ? ['', '## Acceptance Criteria', criteria] : []),
        '',
        '## Faithful Cheap-Subagent Attempts',
        attemptsBlock,
        '',
        '## Exact Error',
        '```',
        exactError,
        '```',
        ...(snippetsBlock ? ['', '## Minimal Code Snippets', snippetsBlock] : []),
        '',
        '## Focused Question',
        question,
        '',
        `## Output Contract (<= ${maxOutputTokens} tokens, read-only — do NOT edit files)`,
        'Return concise markdown with sections: `root_cause`, `fix_plan`, `verify_command`, `pitfalls`.',
    ].join('\n');
    const estimatedTokens = (0, contextCompactor_1.estimateTokens)(compiledPrompt);
    if (estimatedTokens > maxTokens) {
        return {
            ok: false,
            status: 422,
            code: 'ESCALATION_BRIEF_TOO_LARGE',
            error: `Compiled EscalationBriefV1 (~${estimatedTokens} tokens) exceeds maxInputTokens (${maxTokens}). Trim snippets or error logs.`,
            offendingFields: ['minimalSnippets', 'exactError'],
            estimatedTokens,
            maxTokens,
        };
    }
    return {
        ok: true,
        status: 200,
        compiledPrompt,
        estimatedTokens,
        maxTokens,
    };
}
//# sourceMappingURL=agyOfficialBrief.js.map