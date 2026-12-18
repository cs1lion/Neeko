import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  MENTAL_SLOT_CATALOG,
  MentalStateSlotRecordSchema,
  EpisodeRecordSchema,
  systemClock,
  type Clock,
  type EpistemicKind,
  type EpisodeRecord,
  type MemoryModeAffinity,
  type MentalSlotFamily,
  type MentalSlotFormat,
  type MentalSlotItem,
  type MentalStateSlotRecord,
  type MentalStateSnapshot,
} from '@neeko/protocol';
import type {
  EpisodeQueryOptions,
  MemoryRepository,
  UpsertMentalStateSlotInput,
  UserNoteFtsHit,
} from '../contracts/ports.js';
import { buildFtsMatchQuery, tokenizeForFtsIndex } from './fts-tokenizer.js';
import { openDatabaseSync, type NodeSqlite } from './sqlite-compat.js';
import { migrateFromBrainV7 } from './migrate-from-brain.js';

export interface SqliteMemoryRepositoryOptions {
  readonly dbPath?: string;
  /** Data root; derives `<dataDir>/memory/memory.sqlite` (and brain SQLite for migration). */
  readonly dataDir?: string;
  /** Optional legacy brain.sqlite path for first-start single-transaction migration. */
  readonly brainDbPath?: string;
  /** Set false to skip auto-migration even when a brainDbPath/dataDir is configured. */
  readonly autoMigrateFromBrain?: boolean;
  readonly clock?: Clock;
}

export interface MemoryPragmaInfo {
  readonly journalMode: string;
  readonly foreignKeys: number;
  readonly busyTimeout: number;
  readonly synchronous: number;
  readonly userVersion: number;
}

/**
 * Build the deferred-lookup FTS5 episode search SQL.
 *
 * Uses `CROSS JOIN` so SQLite's query planner (notably 3.51+) keeps
 * `episodes_fts` as the outer driving virtual table and looks up `episodes`
 * by INTEGER PRIMARY KEY (`rowid = ?`), instead of inverting the join to scan
 * `idx_episodes_char_seq` and re-probe FTS5 for every row.
 */
export function buildEpisodesFtsSearchSql(clauses: readonly string[]): string {
  return `WITH matched AS (
         SELECT e.seq AS _seq, bm25(episodes_fts) AS _rank
         FROM episodes_fts
         CROSS JOIN episodes e ON e.seq = episodes_fts.rowid
         WHERE ${clauses.join(' AND ')}
         ORDER BY _rank ASC, e.seq DESC
         LIMIT ?
       )
       SELECT e.*
       FROM matched m
       JOIN episodes e ON e.seq = m._seq
       ORDER BY m._rank ASC, m._seq DESC`;
}

export class SqliteMemoryRepository implements MemoryRepository {
  private readonly dbPath: string;
  private readonly brainDbPath: string | null;
  private readonly autoMigrateFromBrain: boolean;
  private readonly clock: Clock;
  private db: NodeSqlite.DatabaseSync | null = null;
  private readonly stmtCache = new Map<string, NodeSqlite.StatementSync>();
  private mentalSlotsRevision = 0;

  constructor(options: SqliteMemoryRepositoryOptions = {}) {
    this.clock = options.clock ?? systemClock;
    if (options.dbPath) {
      this.dbPath = options.dbPath;
    } else if (options.dataDir) {
      this.dbPath = path.join(options.dataDir, 'memory', 'memory.sqlite');
    } else {
      this.dbPath = path.resolve('data', 'memory', 'memory.sqlite');
    }
    if (options.brainDbPath) {
      this.brainDbPath = options.brainDbPath;
      this.autoMigrateFromBrain = options.autoMigrateFromBrain !== false;
    } else if (options.dataDir && options.autoMigrateFromBrain !== false) {
      this.brainDbPath = path.join(options.dataDir, 'brain', 'brain.sqlite');
      this.autoMigrateFromBrain = true;
    } else if (options.autoMigrateFromBrain !== false && this.dbPath !== ':memory:') {
      // Default first-start lookup: `<data>/memory/memory.sqlite` -> `<data>/brain/brain.sqlite`.
      this.brainDbPath = path.resolve(
        path.dirname(path.resolve(this.dbPath)),
        '..',
        'brain',
        'brain.sqlite',
      );
      this.autoMigrateFromBrain = true;
    } else {
      this.brainDbPath = null;
      this.autoMigrateFromBrain = false;
    }
  }

  public getDbPath(): string {
    return this.dbPath;
  }

  public getDatabase(): NodeSqlite.DatabaseSync {
    return this.getDb();
  }

  private getDb(): NodeSqlite.DatabaseSync {
    if (!this.db) {
      throw new Error('SqliteMemoryRepository has not been initialized');
    }
    return this.db;
  }

  private prepareCached(sql: string): NodeSqlite.StatementSync {
    let stmt = this.stmtCache.get(sql);
    if (!stmt) {
      stmt = this.getDb().prepare(sql);
      this.stmtCache.set(sql, stmt);
    }
    return stmt;
  }

  public getMentalSlotsRevision(): number {
    return this.mentalSlotsRevision;
  }

  public init(): void {
    if (this.db) return;

    if (this.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(path.resolve(this.dbPath)), { recursive: true });
    }

    const db = openDatabaseSync(this.dbPath);
    this.db = db;

    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA synchronous = NORMAL;');
    db.exec('PRAGMA temp_store = MEMORY;');
    db.exec('PRAGMA cache_size = -16384;');
    if (this.dbPath !== ':memory:') {
      db.exec('PRAGMA mmap_size = 67108864;');
    }

    this.migrateSchema(db);

    if (
      this.autoMigrateFromBrain &&
      this.brainDbPath &&
      this.dbPath !== ':memory:' &&
      fs.existsSync(this.brainDbPath)
    ) {
      migrateFromBrainV7({
        brainDbPath: this.brainDbPath,
        memoryDbPath: this.dbPath,
        repository: this,
        clock: this.clock,
      });
    }
  }

  public close(): void {
    this.stmtCache.clear();
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  public inspectPragmas(): MemoryPragmaInfo {
    const db = this.getDb();
    const journal = db.prepare('PRAGMA journal_mode;').get() as { journal_mode: string };
    const fk = db.prepare('PRAGMA foreign_keys;').get() as { foreign_keys: number };
    const busy = db.prepare('PRAGMA busy_timeout;').get() as {
      timeout?: number;
      busy_timeout?: number;
    };
    const sync = db.prepare('PRAGMA synchronous;').get() as { synchronous: number };
    const ver = db.prepare('PRAGMA user_version;').get() as { user_version: number };

    return {
      journalMode: journal.journal_mode,
      foreignKeys: fk.foreign_keys,
      busyTimeout: busy.timeout ?? busy.busy_timeout ?? 0,
      synchronous: sync.synchronous,
      userVersion: ver.user_version,
    };
  }

  private migrateSchema(db: NodeSqlite.DatabaseSync): void {
    db.exec(`
      BEGIN;

      CREATE TABLE IF NOT EXISTS memory_meta (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS episodes (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        modality TEXT NOT NULL,
        source TEXT NOT NULL,
        role TEXT NOT NULL,
        channel TEXT NOT NULL,
        summary TEXT NOT NULL,
        content TEXT NOT NULL,
        origin TEXT NOT NULL,
        tainted INTEGER NOT NULL DEFAULT 0,
        mode_affinity TEXT NOT NULL DEFAULT 'companion',
        character_id TEXT NOT NULL DEFAULT 'neeko',
        visibility_scope TEXT NOT NULL DEFAULT 'private:neeko',
        source_event_id TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_episodes_created
        ON episodes(created_at);

      CREATE INDEX IF NOT EXISTS idx_episodes_tainted_seq
        ON episodes(tainted, origin, seq);

      CREATE INDEX IF NOT EXISTS idx_episodes_char_seq
        ON episodes(character_id, seq);

      CREATE INDEX IF NOT EXISTS idx_episodes_char_vis_seq
        ON episodes(character_id, visibility_scope, seq);

      CREATE VIRTUAL TABLE IF NOT EXISTS episodes_fts USING fts5(
        episode_id UNINDEXED,
        search_tokens,
        tokenize = 'unicode61 remove_diacritics 0'
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS user_notes_fts USING fts5(
        slug UNINDEXED,
        title UNINDEXED,
        summary UNINDEXED,
        tags_json UNINDEXED,
        search_tokens,
        tokenize = 'unicode61 remove_diacritics 0'
      );

      CREATE TABLE IF NOT EXISTS mental_state_slots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        slot_key TEXT NOT NULL,
        family TEXT NOT NULL,
        format TEXT NOT NULL,
        summary_text TEXT NOT NULL DEFAULT '',
        items_json TEXT NOT NULL DEFAULT '[]',
        epistemic_kind TEXT NOT NULL DEFAULT 'observation',
        confidence REAL NOT NULL DEFAULT 0.8,
        evidence_session_count INTEGER NOT NULL DEFAULT 1,
        mode_affinity TEXT NOT NULL DEFAULT 'companion',
        character_id TEXT NOT NULL DEFAULT 'neeko',
        visibility_scope TEXT NOT NULL DEFAULT 'private:neeko',
        provenance_episode_ids_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL,
        trigger_cues_json TEXT NOT NULL DEFAULT '[]',
        situational_scope TEXT,
        superseded INTEGER NOT NULL DEFAULT 0,
        superseded_by TEXT,
        valid_from TEXT,
        valid_until TEXT,
        last_mentioned_at TEXT,
        mention_count INTEGER NOT NULL DEFAULT 0,
        salience REAL,
        decay_half_life_days REAL,
        UNIQUE(character_id, slot_key)
      );

      CREATE INDEX IF NOT EXISTS idx_mental_slots_char_family
        ON mental_state_slots(character_id, family, slot_key);

      PRAGMA user_version = 1;
      COMMIT;
    `);

    // Backward-compatible additive columns for pre-M3.3 mental_state_slots tables.
    const requiredColumns: Array<[string, string]> = [
      ['trigger_cues_json', "TEXT NOT NULL DEFAULT '[]'"],
      ['situational_scope', 'TEXT'],
      ['superseded', 'INTEGER NOT NULL DEFAULT 0'],
      ['superseded_by', 'TEXT'],
      ['valid_from', 'TEXT'],
      ['valid_until', 'TEXT'],
      ['last_mentioned_at', 'TEXT'],
      ['mention_count', 'INTEGER NOT NULL DEFAULT 0'],
      ['salience', 'REAL'],
      ['decay_half_life_days', 'REAL'],
    ];
    const existing = new Set(
      (db.prepare('PRAGMA table_info(mental_state_slots);').all() as Array<{ name: string }>).map(
        (r) => r.name,
      ),
    );
    for (const [col, def] of requiredColumns) {
      if (!existing.has(col)) {
        db.exec(`ALTER TABLE mental_state_slots ADD COLUMN ${col} ${def};`);
      }
    }

    // Ensure episodes_fts.rowid is aligned 1:1 with episodes.seq for INTEGER PRIMARY KEY joins.
    // Legacy databases with unaligned rowids auto-heal once on open with zero schema breakage.
    const misalignedFts = db
      .prepare(
        `SELECT 1 FROM episodes_fts f
         LEFT JOIN episodes e ON e.seq = f.rowid
         WHERE e.id IS NULL OR e.id != f.episode_id
         LIMIT 1`,
      )
      .get();
    if (misalignedFts) {
      this.rebuildEpisodesFts();
    }
  }

  public runInTransaction<T>(fn: (db: NodeSqlite.DatabaseSync) => T): T {
    const db = this.getDb();
    db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn(db);
      db.exec('COMMIT;');
      return result;
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // ignore rollback failure when transaction already closed
      }
      throw err;
    }
  }

  // ---------------------------------------------------------------------------
  // memory_meta key/value store (cursors + migration markers)
  // ---------------------------------------------------------------------------

  public getSystemState<T>(key: string): T | null {
    const row = this.prepareCached('SELECT value_json FROM memory_meta WHERE key = ?').get(key) as
      | { value_json: string }
      | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.value_json) as T;
    } catch {
      return null;
    }
  }

  public setSystemState(key: string, value: unknown): void {
    this.prepareCached(
      `INSERT INTO memory_meta (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    ).run(key, JSON.stringify(value), this.clock.nowIso());
  }

  public deleteSystemState(key: string): void {
    this.prepareCached('DELETE FROM memory_meta WHERE key = ?').run(key);
  }

  public getMeta<T>(key: string): T | null {
    return this.getSystemState<T>(key);
  }

  public setMeta(key: string, value: unknown): void {
    this.setSystemState(key, value);
  }

  // ---------------------------------------------------------------------------
  // Episodes + FTS5
  // ---------------------------------------------------------------------------

  private mapEpisodeRow(row: {
    seq: number;
    id: string;
    modality: string;
    source: string;
    role: string;
    channel: string;
    summary: string;
    content: string;
    origin: string;
    tainted: number;
    mode_affinity: string;
    character_id: string;
    visibility_scope: string;
    source_event_id: string | null;
    metadata_json: string;
    created_at: string;
  }): EpisodeRecord {
    return EpisodeRecordSchema.parse({
      seq: row.seq,
      id: row.id,
      modality: row.modality,
      source: row.source,
      role: row.role,
      channel: row.channel,
      summary: row.summary,
      content: row.content,
      origin: row.origin,
      tainted: row.tainted === 1,
      modeAffinity: row.mode_affinity,
      characterId: row.character_id,
      visibilityScope: row.visibility_scope,
      sourceEventId: row.source_event_id,
      metadata: JSON.parse(row.metadata_json) as Record<string, unknown>,
      createdAt: row.created_at,
    });
  }

  public appendEpisode(input: {
    readonly id?: string;
    readonly modality: EpisodeRecord['modality'];
    readonly source: string;
    readonly role: EpisodeRecord['role'];
    readonly channel: string;
    readonly summary: string;
    readonly content: string;
    readonly origin: EpisodeRecord['origin'];
    readonly tainted?: boolean;
    readonly modeAffinity?: EpisodeRecord['modeAffinity'];
    readonly characterId?: string;
    readonly visibilityScope?: string;
    readonly sourceEventId?: string | null;
    readonly metadata?: Record<string, unknown>;
    readonly createdAt?: string;
  }): EpisodeRecord {
    const id = input.id ?? `ep_${crypto.randomUUID()}`;
    const createdAt = input.createdAt ?? this.clock.nowIso();
    const taintedInt = input.tainted ? 1 : 0;
    const modeAffinity = input.modeAffinity ?? 'companion';
    const characterId = input.characterId ?? 'neeko';
    const visibilityScope = input.visibilityScope ?? `private:${characterId}`;
    const metadataJson = JSON.stringify(input.metadata ?? {});
    const searchTokens = tokenizeForFtsIndex(`${input.summary}\n${input.content}\n${createdAt}`);

    return this.runInTransaction((db) => {
      const existing = db
        .prepare('SELECT * FROM episodes WHERE id = ?')
        .get(id) as Parameters<SqliteMemoryRepository['mapEpisodeRow']>[0] | undefined;
      if (existing) {
        return this.mapEpisodeRow(existing);
      }

      const insertResult = db
        .prepare(
          `INSERT INTO episodes (
            id, modality, source, role, channel, summary, content,
            origin, tainted, mode_affinity, character_id, visibility_scope,
            source_event_id, metadata_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.modality,
          input.source,
          input.role,
          input.channel,
          input.summary,
          input.content,
          input.origin,
          taintedInt,
          modeAffinity,
          characterId,
          visibilityScope,
          input.sourceEventId ?? null,
          metadataJson,
          createdAt,
        );
      const insertedSeq = Number(insertResult.lastInsertRowid);

      db.prepare(
        'INSERT INTO episodes_fts (rowid, episode_id, search_tokens) VALUES (?, ?, ?)',
      ).run(insertedSeq, id, searchTokens);

      const inserted = db.prepare('SELECT * FROM episodes WHERE id = ?').get(id) as Parameters<
        SqliteMemoryRepository['mapEpisodeRow']
      >[0];
      return this.mapEpisodeRow(inserted);
    });
  }

  public listEpisodesAfterSeq(
    afterSeq: number,
    options: EpisodeQueryOptions = {},
  ): EpisodeRecord[] {
    const clauses: string[] = ['seq > ?'];
    const params: Array<string | number> = [Math.max(0, afterSeq)];

    if (options.excludeTainted) clauses.push('tainted = 0');
    if (options.excludeExternalUntrusted) clauses.push("origin != 'external_untrusted'");
    if (options.characterId) {
      clauses.push('character_id = ?');
      params.push(options.characterId);
    }
    if (options.allowedVisibilityScopes) {
      if (options.allowedVisibilityScopes.length === 0) return [];
      clauses.push('visibility_scope IN (SELECT value FROM json_each(?))');
      params.push(JSON.stringify(options.allowedVisibilityScopes));
    }
    if (options.asOfIso) {
      clauses.push('created_at <= ?');
      params.push(options.asOfIso);
    }

    const limit = Math.max(1, options.limit ?? 100);
    params.push(limit);

    const rows = this.prepareCached(
      `SELECT * FROM episodes
       WHERE ${clauses.join(' AND ')}
       ORDER BY seq ASC, rowid ASC
       LIMIT ?`,
    ).all(...params) as Array<Parameters<SqliteMemoryRepository['mapEpisodeRow']>[0]>;

    return rows.map((row) => this.mapEpisodeRow(row));
  }

  public getEpisodesByIds(
    ids: readonly string[],
    options: Pick<
      EpisodeQueryOptions,
      | 'excludeTainted'
      | 'excludeExternalUntrusted'
      | 'characterId'
      | 'allowedVisibilityScopes'
      | 'asOfIso'
    > = {},
  ): EpisodeRecord[] {
    if (ids.length === 0) return [];
    if (options.allowedVisibilityScopes && options.allowedVisibilityScopes.length === 0) {
      return [];
    }
    const clauses: string[] = ['id IN (SELECT value FROM json_each(?))'];
    const params: Array<string | number> = [JSON.stringify(ids)];
    if (options.excludeTainted) clauses.push('tainted = 0');
    if (options.excludeExternalUntrusted) clauses.push("origin != 'external_untrusted'");
    if (options.characterId) {
      clauses.push('character_id = ?');
      params.push(options.characterId);
    }
    if (options.allowedVisibilityScopes) {
      clauses.push('visibility_scope IN (SELECT value FROM json_each(?))');
      params.push(JSON.stringify(options.allowedVisibilityScopes));
    }
    if (options.asOfIso) {
      clauses.push('created_at <= ?');
      params.push(options.asOfIso);
    }
    const rows = this.prepareCached(
      `SELECT * FROM episodes WHERE ${clauses.join(' AND ')} ORDER BY seq ASC, rowid ASC`,
    ).all(...params) as Array<Parameters<SqliteMemoryRepository['mapEpisodeRow']>[0]>;
    return rows.map((row) => this.mapEpisodeRow(row));
  }

  public searchEpisodesFts(
    query: string,
    limit = 10,
    options: Omit<EpisodeQueryOptions, 'limit'> = {},
  ): EpisodeRecord[] {
    if (limit <= 0) return [];
    if (options.allowedVisibilityScopes && options.allowedVisibilityScopes.length === 0) {
      return [];
    }
    const matchExpr = buildFtsMatchQuery(query);
    if (!matchExpr) return [];

    const clauses: string[] = ['episodes_fts MATCH ?'];
    const params: Array<string | number> = [matchExpr];

    if (options.excludeTainted) clauses.push('e.tainted = 0');
    if (options.excludeExternalUntrusted) clauses.push("e.origin != 'external_untrusted'");
    if (options.characterId) {
      clauses.push('e.character_id = ?');
      params.push(options.characterId);
    }
    if (options.allowedVisibilityScopes) {
      clauses.push('e.visibility_scope IN (SELECT value FROM json_each(?))');
      params.push(JSON.stringify(options.allowedVisibilityScopes));
    }
    if (options.asOfIso) {
      clauses.push('e.created_at <= ?');
      params.push(options.asOfIso);
    }
    params.push(limit);

    const rows = this.prepareCached(buildEpisodesFtsSearchSql(clauses)).all(
      ...params,
    ) as Array<Parameters<SqliteMemoryRepository['mapEpisodeRow']>[0]>;

    return rows.map((row) => this.mapEpisodeRow(row));
  }

  /**
   * Deletes and deterministically rebuilds `episodes_fts` from `episodes`.
   * Used by migration and recovery to guarantee FTS parity with rows.
   */
  public rebuildEpisodesFts(): number {
    return this.runInTransaction((db) => {
      db.prepare('DELETE FROM episodes_fts').run();
      const rows = db
        .prepare('SELECT seq, id, summary, content, created_at FROM episodes ORDER BY seq ASC, rowid ASC')
        .all() as Array<{ seq: number; id: string; summary: string; content: string; created_at: string }>;
      const insert = db.prepare(
        'INSERT INTO episodes_fts (rowid, episode_id, search_tokens) VALUES (?, ?, ?)',
      );
      for (const row of rows) {
        insert.run(
          row.seq,
          row.id,
          tokenizeForFtsIndex(`${row.summary}\n${row.content}\n${row.created_at}`),
        );
      }
      return rows.length;
    });
  }

  // ---------------------------------------------------------------------------
  // User notes FTS5
  // ---------------------------------------------------------------------------

  public syncUserNoteFts(note: {
    readonly slug: string;
    readonly title: string;
    readonly summary: string;
    readonly tags: readonly string[];
    readonly content: string;
    readonly updatedAt?: string;
  }): void {
    const tokens = tokenizeForFtsIndex(
      `${note.title}\n${note.summary}\n${note.tags.join(' ')}\n${note.content}`,
    );
    this.runInTransaction((db) => {
      db.prepare('DELETE FROM user_notes_fts WHERE slug = ?').run(note.slug);
      db.prepare(
        `INSERT INTO user_notes_fts (slug, title, summary, tags_json, search_tokens)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(note.slug, note.title, note.summary, JSON.stringify(note.tags), tokens);

      if (note.updatedAt) {
        const row = db
          .prepare('SELECT value_json FROM memory_meta WHERE key = ?')
          .get('user_notes_fts_versions') as { value_json: string } | undefined;
        const versions = row ? (JSON.parse(row.value_json) as Record<string, string>) : {};
        versions[note.slug] = note.updatedAt;
        db.prepare(
          `INSERT INTO memory_meta (key, value_json, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        ).run('user_notes_fts_versions', JSON.stringify(versions), this.clock.nowIso());
      }
    });
  }

  public deleteUserNoteFts(slug: string): void {
    this.runInTransaction((db) => {
      db.prepare('DELETE FROM user_notes_fts WHERE slug = ?').run(slug);
      const row = db
        .prepare('SELECT value_json FROM memory_meta WHERE key = ?')
        .get('user_notes_fts_versions') as { value_json: string } | undefined;
      if (row) {
        const versions = JSON.parse(row.value_json) as Record<string, string>;
        if (slug in versions) {
          delete versions[slug];
          db.prepare(
            `INSERT INTO memory_meta (key, value_json, updated_at)
             VALUES (?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
          ).run('user_notes_fts_versions', JSON.stringify(versions), this.clock.nowIso());
        }
      }
    });
  }

  public searchUserNotesFts(query: string, limit = 5): UserNoteFtsHit[] {
    if (limit <= 0) return [];
    const trimmed = query.trim();
    if (!trimmed) {
      const rows = this.prepareCached(
        'SELECT slug, title, summary, tags_json FROM user_notes_fts LIMIT ?',
      ).all(limit) as Array<{
        slug: string;
        title: string;
        summary: string;
        tags_json: string;
      }>;
      return rows.map((r) => ({
        slug: r.slug,
        title: r.title,
        summary: r.summary,
        tags: JSON.parse(r.tags_json) as string[],
      }));
    }

    const matchExpr = buildFtsMatchQuery(trimmed);
    if (!matchExpr) return [];

    const rows = this.prepareCached(
      `SELECT slug, title, summary, tags_json
       FROM user_notes_fts
       WHERE user_notes_fts MATCH ?
       ORDER BY bm25(user_notes_fts) ASC, slug ASC, rowid ASC
       LIMIT ?`,
    ).all(matchExpr, limit) as Array<{
      slug: string;
      title: string;
      summary: string;
      tags_json: string;
    }>;

    return rows.map((r) => ({
      slug: r.slug,
      title: r.title,
      summary: r.summary,
      tags: JSON.parse(r.tags_json) as string[],
    }));
  }

  // ---------------------------------------------------------------------------
  // Mental state slots
  // ---------------------------------------------------------------------------

  private mapMentalSlotRow(row: {
    id: number;
    slot_key: string;
    family: string;
    format: string;
    summary_text: string;
    items_json: string;
    epistemic_kind: string;
    confidence: number;
    evidence_session_count: number;
    mode_affinity: string;
    character_id: string;
    visibility_scope: string;
    trigger_cues_json?: string;
    provenance_episode_ids_json: string;
    updated_at: string;
  }): MentalStateSlotRecord {
    return MentalStateSlotRecordSchema.parse({
      id: row.id,
      slotKey: row.slot_key,
      family: row.family,
      format: row.format,
      summaryText: row.summary_text,
      items: JSON.parse(row.items_json) as MentalSlotItem[],
      epistemicKind: row.epistemic_kind,
      confidence: row.confidence,
      evidenceSessionCount: row.evidence_session_count,
      modeAffinity: row.mode_affinity,
      characterId: row.character_id,
      visibilityScope: row.visibility_scope,
      triggerCues: row.trigger_cues_json
        ? (JSON.parse(row.trigger_cues_json) as string[])
        : [],
      provenanceEpisodeIds: JSON.parse(row.provenance_episode_ids_json) as string[],
      updatedAt: row.updated_at,
    });
  }

  public upsertMentalStateSlot(input: UpsertMentalStateSlotInput): MentalStateSlotRecord {
    const catalogMeta = MENTAL_SLOT_CATALOG.find((c) => c.slotKey === input.slotKey);
    const family: MentalSlotFamily =
      input.family ??
      catalogMeta?.family ??
      (input.slotKey.startsWith('role.')
        ? 'role'
        : input.slotKey.startsWith('relationship.')
          ? 'relationship'
          : input.slotKey.startsWith('shared.')
            ? 'shared'
            : 'user');
    const format: MentalSlotFormat = input.format ?? catalogMeta?.format ?? 'text';
    const modeAffinity: MemoryModeAffinity =
      input.modeAffinity ?? catalogMeta?.defaultModeAffinity ?? 'companion';
    const characterId = input.characterId ?? 'neeko';
    const updatedAt = input.updatedAt ?? this.clock.nowIso();

    return this.runInTransaction(() => {
      const existingRow = this.prepareCached(
        'SELECT * FROM mental_state_slots WHERE character_id = ? AND slot_key = ?',
      ).get(characterId, input.slotKey) as
        | Parameters<SqliteMemoryRepository['mapMentalSlotRow']>[0]
        | undefined;
      // Preserve existing visibility scope when an update omits it; only a new
      // slot falls back to private:<characterId>.
      const visibilityScope =
        input.visibilityScope ??
        (existingRow ? existingRow.visibility_scope : `private:${characterId}`);
      const epistemicKind: EpistemicKind = input.epistemicKind ?? 'observation';
      const confidence = Math.max(0, Math.min(1, input.confidence ?? 0.85));

      const existingProvenance = existingRow
        ? (JSON.parse(existingRow.provenance_episode_ids_json) as string[])
        : [];
      // Preserve chronological append order for provenance audit trail;
      // resolveSlotEvidenceEpisodeIds reads newest-first when selecting excerpts.
      const mergedProvenance = Array.from(
        new Set([...existingProvenance, ...(input.provenanceEpisodeIds ?? [])]),
      );

      const existingTriggerCues = existingRow?.trigger_cues_json
        ? (JSON.parse(existingRow.trigger_cues_json) as string[])
        : [];
      // Explicit triggerCues replace stale cues (required by W02 supersede);
      // omitting triggerCues preserves the existing slot cues.
      const mergedTriggerCues = Array.from(
        new Set(
          (input.triggerCues !== undefined ? input.triggerCues : existingTriggerCues)
            .map((c) => c.trim())
            .filter((c) => c.length > 0),
        ),
      ).slice(0, 24);

      const items: MentalSlotItem[] = input.items
        ? [...input.items]
        : existingRow
          ? (JSON.parse(existingRow.items_json) as MentalSlotItem[])
          : [];

      // Honour explicit real evidenceSessionCount updates (no MAX() deadlock).
      const evidenceSessionCount =
        input.evidenceSessionCount !== undefined
          ? Math.max(0, Math.floor(input.evidenceSessionCount))
          : existingRow
            ? existingRow.evidence_session_count
            : 1;

      const latestItem = items.at(-1);
      const activeItems = items.filter((i) => i.superseded !== true);
      const mentionCount = items.reduce((max, i) => Math.max(max, i.mentionCount ?? 0), 0);
      const lastMentionedAt = items
        .map((i) => i.lastMentionedAt)
        .filter((v): v is string => typeof v === 'string')
        .sort()
        .at(-1);
      const salience = activeItems.reduce<number | null>(
        (max, i) => (i.salience !== undefined ? Math.max(max ?? 0, i.salience) : max),
        null,
      );
      const decayHalfLifeDays = activeItems.reduce<number | null>(
        (max, i) =>
          i.decayHalfLifeDays !== undefined ? Math.max(max ?? 0, i.decayHalfLifeDays) : max,
        null,
      );

      this.prepareCached(
        `INSERT INTO mental_state_slots (
          slot_key, family, format, summary_text, items_json,
          epistemic_kind, confidence, evidence_session_count,
          mode_affinity, character_id, visibility_scope, trigger_cues_json,
          provenance_episode_ids_json, updated_at,
          situational_scope, superseded, superseded_by, valid_from, valid_until,
          last_mentioned_at, mention_count, salience, decay_half_life_days
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(character_id, slot_key) DO UPDATE SET
          family = excluded.family,
          format = excluded.format,
          summary_text = excluded.summary_text,
          items_json = excluded.items_json,
          epistemic_kind = excluded.epistemic_kind,
          confidence = excluded.confidence,
          evidence_session_count = excluded.evidence_session_count,
          mode_affinity = excluded.mode_affinity,
          visibility_scope = excluded.visibility_scope,
          trigger_cues_json = excluded.trigger_cues_json,
          provenance_episode_ids_json = excluded.provenance_episode_ids_json,
          updated_at = excluded.updated_at,
          situational_scope = excluded.situational_scope,
          superseded = excluded.superseded,
          superseded_by = excluded.superseded_by,
          valid_from = excluded.valid_from,
          valid_until = excluded.valid_until,
          last_mentioned_at = excluded.last_mentioned_at,
          mention_count = excluded.mention_count,
          salience = excluded.salience,
          decay_half_life_days = excluded.decay_half_life_days`,
      ).run(
        input.slotKey,
        family,
        format,
        input.summaryText,
        JSON.stringify(items),
        epistemicKind,
        confidence,
        evidenceSessionCount,
        modeAffinity,
        characterId,
        visibilityScope,
        JSON.stringify(mergedTriggerCues),
        JSON.stringify(mergedProvenance),
        updatedAt,
        latestItem?.situationalScope ?? null,
        items.length > 0 && items.every((i) => i.superseded === true) ? 1 : 0,
        latestItem?.supersededBy ?? null,
        latestItem?.validFrom ?? null,
        latestItem?.validUntil ?? null,
        lastMentionedAt ?? null,
        mentionCount,
        salience,
        decayHalfLifeDays,
      );

      this.mentalSlotsRevision += 1;

      const saved = this.prepareCached(
        'SELECT * FROM mental_state_slots WHERE character_id = ? AND slot_key = ?',
      ).get(characterId, input.slotKey) as Parameters<
        SqliteMemoryRepository['mapMentalSlotRow']
      >[0];
      return this.mapMentalSlotRow(saved);
    });
  }

  public listMentalStateSlots(
    characterId = 'neeko',
    options?: { readonly allowedVisibilityScopes?: readonly string[] },
  ): MentalStateSlotRecord[] {
    if (options?.allowedVisibilityScopes) {
      if (options.allowedVisibilityScopes.length === 0) return [];
      const rows = this.prepareCached(
        `SELECT * FROM mental_state_slots
         WHERE character_id = ?
           AND visibility_scope IN (SELECT value FROM json_each(?))
         ORDER BY family ASC, slot_key ASC, id ASC`,
      ).all(characterId, JSON.stringify(options.allowedVisibilityScopes)) as Array<
        Parameters<SqliteMemoryRepository['mapMentalSlotRow']>[0]
      >;
      return rows.map((row) => this.mapMentalSlotRow(row));
    }

    const rows = this.prepareCached(
      `SELECT * FROM mental_state_slots
       WHERE character_id = ?
       ORDER BY family ASC, slot_key ASC, id ASC`,
    ).all(characterId) as Array<Parameters<SqliteMemoryRepository['mapMentalSlotRow']>[0]>;
    return rows.map((row) => this.mapMentalSlotRow(row));
  }

  public getMentalStateSlotById(slotId: number): MentalStateSlotRecord | null {
    const row = this.prepareCached('SELECT * FROM mental_state_slots WHERE id = ?').get(slotId) as
      | Parameters<SqliteMemoryRepository['mapMentalSlotRow']>[0]
      | undefined;
    return row ? this.mapMentalSlotRow(row) : null;
  }

  public getMentalStateSnapshot(
    characterId = 'neeko',
    options?: { readonly allowedVisibilityScopes?: readonly string[] },
  ): MentalStateSnapshot {
    return {
      characterId,
      alreadyInjectedKernel: ['CORE.md', 'user_rules.md'],
      transientMoodDecoupled: true,
      slots: this.listMentalStateSlots(characterId, options),
      generatedAt: this.clock.nowIso(),
    };
  }

  public decayHypothesisConfidenceBySlot(
    slotId: number,
    nextConfidence = 0.2,
  ): MentalStateSlotRecord | null {
    const nowIso = this.clock.nowIso();
    return this.runInTransaction((db) => {
      const row = this.prepareCached('SELECT * FROM mental_state_slots WHERE id = ?').get(slotId) as
        | Parameters<SqliteMemoryRepository['mapMentalSlotRow']>[0]
        | undefined;
      if (!row) return null;

      const clamped = Math.max(0.05, Math.min(1, nextConfidence));
      const existingItems = JSON.parse(row.items_json) as MentalSlotItem[];
      const decayedItems = existingItems.map((item) =>
        item.epistemicKind === 'hypothesis'
          ? { ...item, confidence: Math.min(item.confidence, clamped), updatedAt: nowIso }
          : item,
      );

      db.prepare(
        `UPDATE mental_state_slots
         SET confidence = ?, items_json = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        row.epistemic_kind === 'hypothesis' ? Math.min(row.confidence, clamped) : row.confidence,
        JSON.stringify(decayedItems),
        nowIso,
        slotId,
      );

      this.mentalSlotsRevision += 1;

      const updated = this.prepareCached('SELECT * FROM mental_state_slots WHERE id = ?').get(
        slotId,
      ) as Parameters<SqliteMemoryRepository['mapMentalSlotRow']>[0];
      return this.mapMentalSlotRow(updated);
    });
  }
}

export const SqliteMemoryRepo = SqliteMemoryRepository;
export function createSqliteMemoryRepository(
  options: SqliteMemoryRepositoryOptions = {},
): SqliteMemoryRepository {
  return new SqliteMemoryRepository(options);
}
