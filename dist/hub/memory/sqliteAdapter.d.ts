export interface SqliteStatementLike {
    run(...params: unknown[]): {
        changes?: number | bigint;
        lastInsertRowid?: number | bigint;
    };
    get(...params: unknown[]): Record<string, unknown> | undefined;
    all(...params: unknown[]): Array<Record<string, unknown>>;
}
export interface SqliteDbHandle {
    readonly dbPath: string;
    exec(sql: string): void;
    prepare(sql: string): SqliteStatementLike;
    close(): void;
    transaction<T>(fn: () => T): T;
}
export interface OpenSqliteResult {
    db: SqliteDbHandle | null;
    error?: string;
    code?: 'SQLITE_UNAVAILABLE' | 'SQLITE_OPEN_FAILED';
}
export declare const ROUTER_MEMORY_DB_FILENAME = "router-memory.sqlite";
export declare const CURRENT_SCHEMA_VERSION = 2;
export declare function isNodeSqliteAvailable(): boolean;
export declare function runMigrations(db: SqliteDbHandle, nowMs?: number): void;
/**
 * Open (or create) `<hubDir>/router-memory.sqlite` with WAL concurrency pragmas
 * and `0o600` permissions. Pass `":memory:"` as `dbPathOverride` for tests.
 */
export declare function openRouterMemoryDb(hubDir: string, options?: {
    dbPathOverride?: string;
    nowMs?: number;
}): OpenSqliteResult;
//# sourceMappingURL=sqliteAdapter.d.ts.map