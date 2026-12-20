import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  LaneRuntimeRecord,
  LaneUsageRecord,
  ModelPoolStore,
  ProviderErrorClass,
} from './types.js';

/** Pure in-memory store for deterministic offline unit tests. */
export class InMemoryModelPoolStore implements ModelPoolStore {
  private readonly states = new Map<string, LaneRuntimeRecord>();
  private readonly usage = new Map<string, LaneUsageRecord>();

  public loadStates(): readonly LaneRuntimeRecord[] {
    return [...this.states.values()];
  }

  public saveState(record: LaneRuntimeRecord): void {
    this.states.set(record.laneId, { ...record });
  }

  public loadUsage(dateKey: string): readonly LaneUsageRecord[] {
    const out: LaneUsageRecord[] = [];
    for (const row of this.usage.values()) {
      if (row.dateKey === dateKey) out.push({ ...row });
    }
    return out;
  }

  public saveUsage(record: LaneUsageRecord): void {
    this.usage.set(`${record.dateKey}::${record.laneId}`, { ...record });
  }
}

/**
 * Durable SQLite ledger for model-pool lane health & daily counters.
 * Strictly stores zero API keys or request/response contents.
 */
export class SqliteModelPoolStore implements ModelPoolStore {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS lane_state (
        lane_id TEXT PRIMARY KEY,
        credential_id TEXT NOT NULL,
        state TEXT NOT NULL,
        until_ms INTEGER,
        consecutive_failures INTEGER NOT NULL DEFAULT 0,
        last_error_class TEXT,
        last_error_at_ms INTEGER
      );

      CREATE TABLE IF NOT EXISTS lane_usage (
        date_key TEXT NOT NULL,
        lane_id TEXT NOT NULL,
        requests INTEGER NOT NULL DEFAULT 0,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        chars INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (date_key, lane_id)
      );
    `);
  }

  public loadStates(): readonly LaneRuntimeRecord[] {
    const rows = this.db
      .prepare(
        `SELECT lane_id, credential_id, state, until_ms, consecutive_failures, last_error_class, last_error_at_ms
         FROM lane_state`,
      )
      .all() as Array<{
      lane_id: string;
      credential_id: string;
      state: string;
      until_ms: number | null;
      consecutive_failures: number;
      last_error_class: string | null;
      last_error_at_ms: number | null;
    }>;

    return rows.map((r) => ({
      laneId: r.lane_id,
      credentialId: r.credential_id,
      state:
        r.state === 'cooldown' || r.state === 'exhausted' || r.state === 'disabled'
          ? r.state
          : 'ready',
      untilMs: typeof r.until_ms === 'number' ? r.until_ms : null,
      consecutiveFailures: Number(r.consecutive_failures ?? 0),
      lastErrorClass: (r.last_error_class as ProviderErrorClass | null) ?? null,
      lastErrorAtMs: typeof r.last_error_at_ms === 'number' ? r.last_error_at_ms : null,
    }));
  }

  public saveState(record: LaneRuntimeRecord): void {
    this.db
      .prepare(
        `INSERT INTO lane_state (lane_id, credential_id, state, until_ms, consecutive_failures, last_error_class, last_error_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(lane_id) DO UPDATE SET
           credential_id = excluded.credential_id,
           state = excluded.state,
           until_ms = excluded.until_ms,
           consecutive_failures = excluded.consecutive_failures,
           last_error_class = excluded.last_error_class,
           last_error_at_ms = excluded.last_error_at_ms`,
      )
      .run(
        record.laneId,
        record.credentialId,
        record.state,
        record.untilMs,
        record.consecutiveFailures,
        record.lastErrorClass,
        record.lastErrorAtMs,
      );
  }

  public loadUsage(dateKey: string): readonly LaneUsageRecord[] {
    const rows = this.db
      .prepare(
        `SELECT date_key, lane_id, requests, input_tokens, output_tokens, chars
         FROM lane_usage
         WHERE date_key = ?`,
      )
      .all(dateKey) as Array<{
      date_key: string;
      lane_id: string;
      requests: number;
      input_tokens: number;
      output_tokens: number;
      chars: number;
    }>;

    return rows.map((r) => ({
      dateKey: r.date_key,
      laneId: r.lane_id,
      requests: Number(r.requests ?? 0),
      inputTokens: Number(r.input_tokens ?? 0),
      outputTokens: Number(r.output_tokens ?? 0),
      chars: Number(r.chars ?? 0),
    }));
  }

  public saveUsage(record: LaneUsageRecord): void {
    this.db
      .prepare(
        `INSERT INTO lane_usage (date_key, lane_id, requests, input_tokens, output_tokens, chars)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(date_key, lane_id) DO UPDATE SET
           requests = excluded.requests,
           input_tokens = excluded.input_tokens,
           output_tokens = excluded.output_tokens,
           chars = excluded.chars`,
      )
      .run(
        record.dateKey,
        record.laneId,
        record.requests,
        record.inputTokens,
        record.outputTokens,
        record.chars,
      );
  }

  public close(): void {
    this.db.close();
  }
}
