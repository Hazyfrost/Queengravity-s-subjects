import { AgyOfficialCatalog, type AgyOfficialCatalogSnapshot, type AgyOfficialSelectionMode } from './agyOfficialCatalog';
import { LoopDeadlockDetector, type LoopDeadlockEvaluation } from './loopDeadlockDetector';
import { type EscalationBriefV1 } from './agyOfficialBrief';
import { type AccountParityResult, type AccountParitySnapshot, type AgyAccountParityGuard } from './agyAccountParityGuard';
import { runAgyNative, type AgyNativeRunResult } from './drivers/agyNativeDriver';
import { type AgyCliLifecycleManager, type AgyCliLifecycleSnapshot } from './agyCliLifecycle';
export type AgyOfficialTrigger = 'loop_deadlock' | 'user_verbal_auth';
export interface AgyOfficialSettings {
    enabled: boolean;
    selectionMode: AgyOfficialSelectionMode;
    pinnedModelSlug?: string;
    maxInputTokens: number;
    maxPerCommand: number;
    maxPerSession: number;
    maxPerDay: number;
    cooldownMinutes: number;
}
export interface VerbalAuthorizationGrant {
    grantId: string;
    sessionId: string;
    userAuthorizationQuote: string;
    issuedAt: number;
    expiresAt: number;
    consumed: boolean;
}
export interface AgyOfficialTicket {
    ticketId: string;
    sessionId: string;
    commandId?: string;
    resolvedModel: string;
    displayName?: string;
    trigger: AgyOfficialTrigger;
    advisorMode: 'pure_report';
    compiledPrompt: string;
    estimatedInputTokens: number;
    maxOutputTokens: number;
    issuedAt: number;
    expiresAt: number;
    grantId?: string;
    fallbackNotice?: string;
}
export interface AgyOfficialAuditEntry {
    ticketId: string;
    sessionId: string;
    trigger: AgyOfficialTrigger;
    model: string;
    status: 'issued' | 'completed' | 'failed' | 'expired' | 'revoked';
    estimatedInputTokens: number;
    actualInputTokens?: number;
    actualOutputTokens?: number;
    durationMs?: number;
    error?: string;
    timestamp: number;
}
export interface RequestAdvisoryInput {
    sessionId: string;
    commandId?: string;
    trigger: AgyOfficialTrigger;
    userAuthorizationQuote?: string;
    requiredAttemptIds?: string[];
    brief: EscalationBriefV1;
    allowCatalogRefresh?: boolean;
}
export interface RequestAdvisoryResult {
    ok: boolean;
    status: number;
    code: string;
    reason?: string;
    ticket?: AgyOfficialTicket;
    loopEvaluation?: LoopDeadlockEvaluation;
    offendingFields?: string[];
}
export interface ExecuteAdvisoryViaCliInput {
    ticketId: string;
    cwd: string;
    binPath?: string;
    timeoutMs?: number;
    startupTimeoutMs?: number;
    runner?: typeof runAgyNative;
}
export interface ExecuteAdvisoryViaCliResult {
    ok: boolean;
    code?: string;
    error?: string;
    ticketId: string;
    model?: string;
    finalText?: string;
    tokenUsage?: AgyNativeRunResult['tokenUsage'];
    durationMs?: number;
    startupWaitedMs?: number;
    startupAttempts?: number;
    failureKind?: string;
}
export interface AgyOfficialStatusSnapshot {
    providerId: 'agy_official';
    label: 'Agy Official';
    settings: AgyOfficialSettings;
    emergencyStop: boolean;
    cooldownUntil: number;
    activeTicketId: string | null;
    activeGrant: VerbalAuthorizationGrant | null;
    counts: {
        today: number;
        bySession: Record<string, number>;
    };
    catalog: AgyOfficialCatalogSnapshot | null;
    resolvedPreviewModel?: string;
    accountParity: AccountParitySnapshot;
    cliLifecycle: AgyCliLifecycleSnapshot;
    audit: AgyOfficialAuditEntry[];
}
export declare class AgyOfficialCoordinator {
    private settings;
    private emergencyStop;
    private cooldownUntil;
    private activeTicket;
    private activeGrant;
    private dayKey;
    private todayCount;
    private readonly sessionCounts;
    private readonly commandCounts;
    private readonly audit;
    private readonly catalog;
    private readonly deadlock;
    private readonly parityGuard;
    private readonly cliLifecycle;
    private readonly now;
    constructor(options?: {
        catalog?: AgyOfficialCatalog;
        deadlock?: LoopDeadlockDetector;
        parityGuard?: AgyAccountParityGuard;
        cliLifecycle?: AgyCliLifecycleManager;
        now?: () => number;
        initialSettings?: Partial<AgyOfficialSettings>;
    });
    private currentDayKey;
    private rolloverDayIfNeeded;
    private pruneExpired;
    private pushAudit;
    getSettings(): AgyOfficialSettings;
    setEnabled(enabled: boolean): AgyOfficialSettings;
    updateSettings(patch: Partial<AgyOfficialSettings>): AgyOfficialSettings;
    revokeActiveGrantAndStop(options?: {
        emergencyStop?: boolean;
    }): void;
    clearEmergencyStop(): void;
    verifyTicket(ticketId: string): AgyOfficialTicket | null;
    requestAdvisoryTicket(input: RequestAdvisoryInput): Promise<RequestAdvisoryResult>;
    settleTicket(ticketId: string, outcome: {
        status: 'completed' | 'failed';
        actualInputTokens?: number;
        actualOutputTokens?: number;
        rateLimitedOrForbidden?: boolean;
        error?: string;
    }): {
        ok: boolean;
        code: string;
    };
    checkAccountParity(options?: {
        binPath?: string;
    }): Promise<AccountParityResult>;
    stopCliProcesses(options?: {
        binPath?: string;
    }): Promise<{
        killedProcesses: number;
        stoppedServer: boolean;
        cliLifecycle: AgyCliLifecycleSnapshot;
    }>;
    executeAdvisoryViaCli(input: ExecuteAdvisoryViaCliInput): Promise<ExecuteAdvisoryViaCliResult>;
    getStatusSnapshot(): AgyOfficialStatusSnapshot;
}
export declare const sharedAgyOfficialCoordinator: AgyOfficialCoordinator;
//# sourceMappingURL=agyOfficialCoordinator.d.ts.map