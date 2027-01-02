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
exports.CURRENT_SCHEMA_VERSION = exports.ROUTER_MEMORY_DB_FILENAME = void 0;
exports.isNodeSqliteAvailable = isNodeSqliteAvailable;
exports.runMigrations = runMigrations;
exports.openRouterMemoryDb = openRouterMemoryDb;
/**
 * Pure-local SQLite adapter using Node >= 22.12 built-in `node:sqlite` (DatabaseSync).
 *
 * Zero native C++ addons (no better-sqlite3 / node-gyp / Electron ABI mismatch).
 * Gracefully degrades to null with a diagnostic reason when running on an older
 * host runtime lacking `node:sqlite`.
 */
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
exports.ROUTER_MEMORY_DB_FILENAME = 'router-memory.sqlite';
exports.CURRENT_SCHEMA_VERSION = 2;
const SCHEMA_V1_DDL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version       INTEGER PRIMARY KEY,
  applied_at_ms INTEGER NOT NULL,
  description   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS subagent_runs (
  run_id                   TEXT PRIMARY KEY,
  trace_id                 TEXT,
  session_id               TEXT NOT NULL,
  subagent_id              TEXT NOT NULL,
  provider_id              TEXT NOT NULL,
  model_id                 TEXT NOT NULL,
  driver                   TEXT NOT NULL,
  tool_name                TEXT NOT NULL,
  task_type                TEXT NOT NULL,
  complexity               TEXT NOT NULL,
  prompt_fingerprint       TEXT,
  billing_tag_snapshot     TEXT NOT NULL,

  input_tokens             INTEGER NOT NULL DEFAULT 0,
  peak_context_tokens      INTEGER NOT NULL DEFAULT 0,
  total_input_tokens       INTEGER NOT NULL DEFAULT 0,
  total_output_tokens      INTEGER NOT NULL DEFAULT 0,
  cached_input_tokens      INTEGER NOT NULL DEFAULT 0,
  context_limit            INTEGER NOT NULL DEFAULT 0,
  expansion_ratio          REAL NOT NULL DEFAULT 1.0,
  peak_utilization         REAL NOT NULL DEFAULT 0.0,

  turns_used               INTEGER NOT NULL DEFAULT 1,
  max_turns_budget         INTEGER,
  tool_calls               INTEGER NOT NULL DEFAULT 0,
  tool_error_count         INTEGER NOT NULL DEFAULT 0,
  tool_schema_error_count  INTEGER NOT NULL DEFAULT 0,
  empty_search_count       INTEGER NOT NULL DEFAULT 0,
  repeated_call_count      INTEGER NOT NULL DEFAULT 0,
  compaction_count         INTEGER NOT NULL DEFAULT 0,
  tool_truncation_count    INTEGER NOT NULL DEFAULT 0,

  outcome                  TEXT NOT NULL,
  fault_layer              TEXT,
  error_type               TEXT,
  error_fingerprint        TEXT,
  error_message_redacted   TEXT,

  quality_score            REAL,
  quality_signals_json     TEXT,
  rework_detected          INTEGER NOT NULL DEFAULT 0,
  retrieval_cited          INTEGER,
  verify_status            TEXT,
  estimated_cost_usd       REAL NOT NULL DEFAULT 0.0,
  latency_ms               INTEGER NOT NULL DEFAULT 0,
  created_at_ms            INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_runs_subagent_task_time
  ON subagent_runs (subagent_id, task_type, created_at_ms DESC);
CREATE INDEX IF NOT EXISTS idx_runs_session_prompt_time
  ON subagent_runs (session_id, prompt_fingerprint, created_at_ms DESC);
CREATE INDEX IF NOT EXISTS idx_runs_error_cluster
  ON subagent_runs (subagent_id, error_type, error_fingerprint, created_at_ms DESC);
CREATE INDEX IF NOT EXISTS idx_runs_created_at
  ON subagent_runs (created_at_ms);

CREATE TABLE IF NOT EXISTS subagent_profiles (
  subagent_id              TEXT NOT NULL,
  task_type                TEXT NOT NULL,
  provider_id              TEXT NOT NULL,
  model_id                 TEXT NOT NULL,
  config_fingerprint       TEXT NOT NULL,

  sample_count             INTEGER NOT NULL DEFAULT 0,
  success_count            INTEGER NOT NULL DEFAULT 0,
  cap_failure_count        INTEGER NOT NULL DEFAULT 0,
  overflow_count           INTEGER NOT NULL DEFAULT 0,

  quality_ema              REAL NOT NULL DEFAULT 0.75,
  cap_error_rate_ema       REAL NOT NULL DEFAULT 0.10,
  expansion_ema            REAL NOT NULL DEFAULT 6.0,
  expansion_p90_est        REAL NOT NULL DEFAULT 8.0,
  latency_ms_ema           REAL NOT NULL DEFAULT 15000.0,
  cost_usd_ema             REAL NOT NULL DEFAULT 0.0,
  tool_error_rate_ema      REAL NOT NULL DEFAULT 0.05,

  last_run_at_ms           INTEGER NOT NULL DEFAULT 0,
  updated_at_ms            INTEGER NOT NULL,
  PRIMARY KEY (subagent_id, task_type)
);

CREATE TABLE IF NOT EXISTS subagent_pitfalls (
  pitfall_id               TEXT PRIMARY KEY,
  subagent_id              TEXT NOT NULL,
  task_type                TEXT NOT NULL,
  error_type               TEXT NOT NULL,
  pattern_key              TEXT NOT NULL,
  rule_text                TEXT NOT NULL,
  evidence_count           INTEGER NOT NULL DEFAULT 2,
  confidence               REAL NOT NULL DEFAULT 0.70,
  source                   TEXT NOT NULL DEFAULT 'rule_template',
  status                   TEXT NOT NULL DEFAULT 'active',
  last_triggered_at_ms     INTEGER NOT NULL,
  created_at_ms            INTEGER NOT NULL,
  updated_at_ms            INTEGER NOT NULL,
  UNIQUE (subagent_id, task_type, pattern_key)
);

CREATE INDEX IF NOT EXISTS idx_pitfalls_active
  ON subagent_pitfalls (status, subagent_id, confidence DESC);

CREATE TABLE IF NOT EXISTS circuit_states (
  circuit_key              TEXT PRIMARY KEY,
  state                    TEXT NOT NULL,
  consecutive_cap_failures INTEGER NOT NULL DEFAULT 0,
  opened_at_ms             INTEGER NOT NULL DEFAULT 0,
  cooldown_ms              INTEGER NOT NULL DEFAULT 600000,
  half_open_probing        INTEGER NOT NULL DEFAULT 0,
  last_error_type          TEXT,
  updated_at_ms            INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS routing_decisions (
  decision_id              TEXT PRIMARY KEY,
  run_id                   TEXT,
  session_id               TEXT NOT NULL,
  task_type                TEXT NOT NULL,
  est_input_tokens         INTEGER NOT NULL,
  policy_name              TEXT NOT NULL,
  selected_subagent_id     TEXT NOT NULL,
  selected_weight          REAL NOT NULL,
  propensity_score         REAL NOT NULL DEFAULT 1.0,
  candidates_snapshot_json TEXT NOT NULL,
  budget_guard_action      TEXT NOT NULL,
  created_at_ms            INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_decisions_time ON routing_decisions (created_at_ms);
`;
function loadNodeSqlite() {
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const mod = require('node:sqlite');
        if (mod && typeof mod.DatabaseSync === 'function') {
            return mod;
        }
        return null;
    }
    catch {
        return null;
    }
}
function isNodeSqliteAvailable() {
    return loadNodeSqlite() !== null;
}
function runMigrations(db, nowMs = Date.now()) {
    db.exec(SCHEMA_V1_DDL);
    const rowV1 = db
        .prepare('SELECT version FROM schema_migrations WHERE version = ?')
        .get(1);
    if (!rowV1) {
        db.prepare('INSERT INTO schema_migrations (version, applied_at_ms, description) VALUES (?, ?, ?)').run(1, nowMs, 'Initial router memory telemetry, EMA profiles, pitfalls, L2 circuits, and routing decisions schema');
    }
    // Schema v2: AIMD provider concurrency memory & concurrency error event log.
    db.exec(`
CREATE TABLE IF NOT EXISTS provider_concurrency_memory (
  scope_key            TEXT PRIMARY KEY,
  provider_id          TEXT NOT NULL,
  max_concurrency      INTEGER NOT NULL,
  pre_probe_cap        INTEGER,
  state                TEXT NOT NULL DEFAULT 'steady',
  probe_interval_ms    INTEGER NOT NULL DEFAULT 60000,
  next_probe_at_ms     INTEGER,
  saturated_successes  INTEGER NOT NULL DEFAULT 0,
  last_reduced_at_ms   INTEGER,
  config_fingerprint   TEXT,
  updated_at_ms        INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS concurrency_error_events (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  scope_key            TEXT NOT NULL,
  provider_id          TEXT NOT NULL,
  kind                 TEXT NOT NULL,
  in_flight_at_acquire INTEGER NOT NULL DEFAULT 1,
  created_at_ms        INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_conc_events_scope_time
  ON concurrency_error_events (scope_key, created_at_ms DESC);
`);
    const rowV2 = db
        .prepare('SELECT version FROM schema_migrations WHERE version = ?')
        .get(exports.CURRENT_SCHEMA_VERSION);
    if (!rowV2) {
        db.prepare('INSERT INTO schema_migrations (version, applied_at_ms, description) VALUES (?, ?, ?)').run(exports.CURRENT_SCHEMA_VERSION, nowMs, 'AIMD provider concurrency memory and concurrency error event log');
    }
}
/**
 * Open (or create) `<hubDir>/router-memory.sqlite` with WAL concurrency pragmas
 * and `0o600` permissions. Pass `":memory:"` as `dbPathOverride` for tests.
 */
function openRouterMemoryDb(hubDir, options = {}) {
    const sqlite = loadNodeSqlite();
    if (!sqlite) {
        return {
            db: null,
            code: 'SQLITE_UNAVAILABLE',
            error: 'Built-in node:sqlite is unavailable in this runtime (requires Node >= 22.12).',
        };
    }
    let targetPath;
    const isMemory = options.dbPathOverride === ':memory:';
    if (options.dbPathOverride) {
        targetPath = options.dbPathOverride;
    }
    else {
        try {
            fs.mkdirSync(hubDir, { recursive: true, mode: 0o700 });
            const resolvedDir = fs.realpathSync(hubDir);
            targetPath = path.join(resolvedDir, exports.ROUTER_MEMORY_DB_FILENAME);
            try {
                const st = fs.lstatSync(targetPath);
                if (st.isSymbolicLink()) {
                    return {
                        db: null,
                        code: 'SQLITE_OPEN_FAILED',
                        error: 'Refusing to open symlinked router-memory.sqlite.',
                    };
                }
            }
            catch {
                /* file does not exist yet */
            }
        }
        catch (err) {
            return {
                db: null,
                code: 'SQLITE_OPEN_FAILED',
                error: err instanceof Error ? err.message : String(err),
            };
        }
    }
    try {
        const rawDb = new sqlite.DatabaseSync(targetPath);
        if (!isMemory) {
            rawDb.exec('PRAGMA journal_mode = WAL;');
            rawDb.exec('PRAGMA synchronous = NORMAL;');
            rawDb.exec('PRAGMA busy_timeout = 5000;');
            rawDb.exec('PRAGMA foreign_keys = ON;');
            rawDb.exec('PRAGMA temp_store = MEMORY;');
            try {
                fs.chmodSync(targetPath, 0o600);
            }
            catch {
                /* best-effort permission tightening on non-POSIX filesystems */
            }
        }
        else {
            rawDb.exec('PRAGMA foreign_keys = ON;');
        }
        let txDepth = 0;
        const handle = {
            dbPath: targetPath,
            exec: (sql) => rawDb.exec(sql),
            prepare: (sql) => rawDb.prepare(sql),
            close: () => rawDb.close(),
            transaction(fn) {
                const isOuter = txDepth === 0;
                txDepth += 1;
                if (isOuter)
                    rawDb.exec('BEGIN IMMEDIATE');
                try {
                    const result = fn();
                    if (isOuter)
                        rawDb.exec('COMMIT');
                    return result;
                }
                catch (err) {
                    if (isOuter) {
                        try {
                            rawDb.exec('ROLLBACK');
                        }
                        catch {
                            /* ignore rollback failure */
                        }
                    }
                    throw err;
                }
                finally {
                    txDepth -= 1;
                }
            },
        };
        runMigrations(handle, options.nowMs ?? Date.now());
        return { db: handle };
    }
    catch (err) {
        return {
            db: null,
            code: 'SQLITE_OPEN_FAILED',
            error: err instanceof Error ? err.message : String(err),
        };
    }
}
//# sourceMappingURL=sqliteAdapter.js.map