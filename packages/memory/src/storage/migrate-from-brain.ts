import fs from 'node:fs';
import path from 'node:path';
import { systemClock, type Clock } from '@neeko/protocol';
import { tokenizeForFtsIndex } from './fts-tokenizer.js';
import { openDatabaseSync, type NodeSqlite } from './sqlite-compat.js';
import { SqliteMemoryRepository } from './sqlite-repo.js';

export const MIGRATED_FROM_BRAIN_V7_KEY = 'migrated_from_brain_v7' as const;

export interface BrainMigrationOptions {
  readonly brainDbPath?: string;
  readonly brainSqlitePath?: string;
  readonly memoryDbPath?: string;
  readonly memorySqlitePath?: string;
  readonly dataDir?: string;
  readonly repository?: Pick<
    SqliteMemoryRepository,
    'runInTransaction' | 'getSystemState' | 'setSystemState' | 'getDatabase' | 'init' | 'close'
  >;
  readonly clock?: Clock;
  readonly nowIso?: string;
}

export interface BrainMigrationResult {
  readonly migrated: boolean;
  readonly alreadyMigrated: boolean;
  readonly sourceFound: boolean;
  readonly episodesCopied: number;
  readonly slotsCopied: number;
  readonly userNotesFtsCopied: number;
  readonly cursorsCopied: number;
  readonly ftsRebuilt: number;
  readonly marker: typeof MIGRATED_FROM_BRAIN_V7_KEY;
}

const MEMORY_CURSOR_KEYS = new Set<string>([
  'user_notes_fts_versions',
  'speculative_working_self',
  'dreaming_state',
  'dreaming_state_v2',
  'mindmem_cursor',
  'memory_cursor',
]);

function isMemoryCursorKey(key: string): boolean {
  if (MEMORY_CURSOR_KEYS.has(key)) return true;
  return /^(?:memory[.:_]|dreaming[.:_]|mindmem[.:_]|mind_|user_notes_fts)/i.test(key);
}

function tableExists(db: NodeSqlite.DatabaseSync, tableName: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?")
    .get(tableName) as { name: string } | undefined;
  return Boolean(row);
}

function tableColumns(db: NodeSqlite.DatabaseSync, tableName: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${tableName});`).all() as Array<{ name: string }>;
  return new Set(rows.map((r) => r.name));
}

function emptyResult(
  partial: Partial<BrainMigrationResult> = {},
): BrainMigrationResult {
  return {
    migrated: false,
    alreadyMigrated: false,
    sourceFound: false,
    episodesCopied: 0,
    slotsCopied: 0,
    userNotesFtsCopied: 0,
    cursorsCopied: 0,
    ftsRebuilt: 0,
    marker: MIGRATED_FROM_BRAIN_V7_KEY,
    ...partial,
  };
}

/**
 * First-start idempotent single-transaction migration from legacy `brain.sqlite`
 * memory tables (episodes, mental_state_slots, user_notes_fts, cursors) into the
 * standalone `memory.sqlite` owned by `@neeko/memory`. The legacy DB is opened
 * read-only and never modified.
 */
export function migrateFromBrainV7(options: BrainMigrationOptions): BrainMigrationResult {
  const clock = options.clock ?? systemClock;
  const nowIso = options.nowIso ?? clock.nowIso();
  const brainDbPath =
    options.brainDbPath ??
    options.brainSqlitePath ??
    (options.dataDir ? path.join(options.dataDir, 'brain', 'brain.sqlite') : undefined);
  const memoryDbPath =
    options.memoryDbPath ??
    options.memorySqlitePath ??
    (options.dataDir ? path.join(options.dataDir, 'memory', 'memory.sqlite') : undefined);

  if (!brainDbPath || !fs.existsSync(brainDbPath)) {
    return emptyResult({ sourceFound: false });
  }

  const ownedRepository = !options.repository;
  let repository = options.repository;
  if (!repository) {
    if (!memoryDbPath) {
      throw new Error('migrateFromBrainV7 requires either repository or memoryDbPath');
    }
    const created = new SqliteMemoryRepository({
      dbPath: memoryDbPath,
      clock,
      autoMigrateFromBrain: false,
    });
    created.init();
    repository = created;
  }

  let sourceDb: NodeSqlite.DatabaseSync | null = null;
  try {
    sourceDb = openDatabaseSync(brainDbPath, { readOnly: true });

    // Fast idempotency check before opening a write transaction.
    const existingMarker = repository.getSystemState<unknown>(MIGRATED_FROM_BRAIN_V7_KEY);
    if (existingMarker === true || existingMarker === 'true') {
      return emptyResult({ sourceFound: true, alreadyMigrated: true });
    }

    const result = repository.runInTransaction((targetDb) => {
      // Re-check inside the transaction for concurrent/retried startup races.
      const markerRow = targetDb
        .prepare('SELECT value_json FROM memory_meta WHERE key = ?')
        .get(MIGRATED_FROM_BRAIN_V7_KEY) as { value_json: string } | undefined;
      if (markerRow) {
        let parsed: unknown = markerRow.value_json;
        try {
          parsed = JSON.parse(markerRow.value_json);
        } catch {
          // keep raw
        }
        if (parsed === true || parsed === 'true') {
          return emptyResult({ sourceFound: true, alreadyMigrated: true });
        }
      }

      let episodesCopied = 0;
      let slotsCopied = 0;
      let userNotesFtsCopied = 0;
      let cursorsCopied = 0;

      // 1) Copy episodes preserving seq/id/history.
      if (tableExists(sourceDb!, 'episodes')) {
        const episodeCols = tableColumns(sourceDb!, 'episodes');
        const rows = sourceDb!.prepare('SELECT * FROM episodes ORDER BY seq ASC, rowid ASC').all() as Array<
          Record<string, unknown>
        >;
        const insertEpisode = targetDb.prepare(
          `INSERT OR IGNORE INTO episodes (
            seq, id, modality, source, role, channel, summary, content,
            origin, tainted, mode_affinity, character_id, visibility_scope,
            source_event_id, metadata_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const row of rows) {
          const res = insertEpisode.run(
            Number(row.seq),
            String(row.id),
            String(row.modality ?? 'dialogue'),
            String(row.source ?? 'legacy'),
            String(row.role ?? 'user'),
            String(row.channel ?? 'im'),
            String(row.summary ?? ''),
            String(row.content ?? ''),
            String(row.origin ?? 'owner_trusted'),
            Number(row.tainted ?? 0) ? 1 : 0,
            String(row.mode_affinity ?? 'companion'),
            String(row.character_id ?? 'neeko'),
            String(row.visibility_scope ?? 'private:neeko'),
            episodeCols.has('source_event_id') && row.source_event_id !== undefined
              ? (row.source_event_id as string | null)
              : null,
            episodeCols.has('metadata_json')
              ? String(row.metadata_json ?? '{}')
              : '{}',
            String(row.created_at ?? nowIso),
          );
          if (Number(res.changes ?? 0) > 0) episodesCopied += 1;
        }
      }

      // 2) Copy mental_state_slots (backward-compatible column set).
      if (tableExists(sourceDb!, 'mental_state_slots')) {
        const slotCols = tableColumns(sourceDb!, 'mental_state_slots');
        const rows = sourceDb!
          .prepare('SELECT * FROM mental_state_slots ORDER BY id ASC, rowid ASC')
          .all() as Array<Record<string, unknown>>;
        const pick = (row: Record<string, unknown>, col: string, fallback: unknown) =>
          slotCols.has(col) && row[col] !== undefined ? row[col] : fallback;
        const insertSlot = targetDb.prepare(
          `INSERT OR IGNORE INTO mental_state_slots (
            id, slot_key, family, format, summary_text, items_json,
            epistemic_kind, confidence, evidence_session_count,
            mode_affinity, character_id, visibility_scope,
            provenance_episode_ids_json, updated_at, trigger_cues_json,
            situational_scope, superseded, superseded_by, valid_from, valid_until,
            last_mentioned_at, mention_count, salience, decay_half_life_days
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const row of rows) {
          const res = insertSlot.run(
            Number(row.id),
            String(row.slot_key),
            String(row.family ?? 'user'),
            String(row.format ?? 'text'),
            String(row.summary_text ?? ''),
            String(pick(row, 'items_json', '[]')),
            String(row.epistemic_kind ?? 'observation'),
            Number(row.confidence ?? 0.8),
            Number(row.evidence_session_count ?? 1),
            String(row.mode_affinity ?? 'companion'),
            String(row.character_id ?? 'neeko'),
            String(row.visibility_scope ?? 'private:neeko'),
            String(row.provenance_episode_ids_json ?? '[]'),
            String(row.updated_at ?? nowIso),
            String(pick(row, 'trigger_cues_json', '[]')),
            pick(row, 'situational_scope', null) as string | null,
            Number(pick(row, 'superseded', 0)) ? 1 : 0,
            pick(row, 'superseded_by', null) as string | null,
            pick(row, 'valid_from', null) as string | null,
            pick(row, 'valid_until', null) as string | null,
            pick(row, 'last_mentioned_at', null) as string | null,
            Number(pick(row, 'mention_count', 0)),
            pick(row, 'salience', null) as number | null,
            pick(row, 'decay_half_life_days', null) as number | null,
          );
          if (Number(res.changes ?? 0) > 0) slotsCopied += 1;
        }
      }

      // 3) Copy user_notes_fts index rows.
      if (tableExists(sourceDb!, 'user_notes_fts')) {
        const rows = sourceDb!
          .prepare('SELECT slug, title, summary, tags_json, search_tokens FROM user_notes_fts')
          .all() as Array<{
          slug: string;
          title: string;
          summary: string;
          tags_json: string;
          search_tokens: string;
        }>;
        const insertNote = targetDb.prepare(
          `INSERT INTO user_notes_fts (slug, title, summary, tags_json, search_tokens)
           VALUES (?, ?, ?, ?, ?)`,
        );
        for (const row of rows) {
          insertNote.run(row.slug, row.title, row.summary, row.tags_json, row.search_tokens);
          userNotesFtsCopied += 1;
        }
      }

      // 4) Copy memory cursors from legacy system_state.
      if (tableExists(sourceDb!, 'system_state')) {
        const rows = sourceDb!
          .prepare('SELECT key, value_json, updated_at FROM system_state ORDER BY key ASC')
          .all() as Array<{ key: string; value_json: string; updated_at: string }>;
        const upsertMeta = targetDb.prepare(
          `INSERT INTO memory_meta (key, value_json, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        );
        for (const row of rows) {
          if (!isMemoryCursorKey(row.key)) continue;
          upsertMeta.run(row.key, row.value_json, row.updated_at ?? nowIso);
          cursorsCopied += 1;
        }
      }

      // 5) Rebuild episodes_fts deterministically from target episodes.
      targetDb.prepare('DELETE FROM episodes_fts').run();
      const allEpisodes = targetDb
        .prepare('SELECT seq, id, summary, content, created_at FROM episodes ORDER BY seq ASC, rowid ASC')
        .all() as Array<{ seq: number; id: string; summary: string; content: string; created_at: string }>;
      const insertFts = targetDb.prepare(
        'INSERT INTO episodes_fts (rowid, episode_id, search_tokens) VALUES (?, ?, ?)',
      );
      for (const ep of allEpisodes) {
        insertFts.run(
          ep.seq,
          ep.id,
          tokenizeForFtsIndex(`${ep.summary}\n${ep.content}\n${ep.created_at}`),
        );
      }
      const ftsRebuilt = allEpisodes.length;

      // 6) Write idempotency marker inside the same single transaction.
      targetDb
        .prepare(
          `INSERT INTO memory_meta (key, value_json, updated_at)
           VALUES (?, 'true', ?)
           ON CONFLICT(key) DO UPDATE SET value_json = 'true', updated_at = excluded.updated_at`,
        )
        .run(MIGRATED_FROM_BRAIN_V7_KEY, nowIso);
      targetDb
        .prepare(
          `INSERT INTO memory_meta (key, value_json, updated_at)
           VALUES ('migrated_from_brain_at', ?, ?)
           ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        )
        .run(JSON.stringify(nowIso), nowIso);

      return emptyResult({
        migrated: true,
        sourceFound: true,
        episodesCopied,
        slotsCopied,
        userNotesFtsCopied,
        cursorsCopied,
        ftsRebuilt,
      });
    });

    return result;
  } finally {
    if (sourceDb) {
      try {
        sourceDb.close();
      } catch {
        // ignore
      }
    }
    if (ownedRepository && repository) {
      try {
        repository.close();
      } catch {
        // ignore
      }
    }
  }
}

export const migrateFromBrain = migrateFromBrainV7;
export const migrateFromBrainToMemory = migrateFromBrainV7;
export const runBrainMemoryMigration = migrateFromBrainV7;
export const migrateBrainDatabase = migrateFromBrainV7;

export function resolveMemoryPaths(dataRoot: string): {
  readonly memoryDbPath: string;
  readonly brainDbPath: string;
} {
  return {
    memoryDbPath: path.join(dataRoot, 'memory', 'memory.sqlite'),
    brainDbPath: path.join(dataRoot, 'brain', 'brain.sqlite'),
  };
}

export function resolveMemoryDbPath(dataRoot: string = path.resolve('data')): string {
  return path.join(dataRoot, 'memory', 'memory.sqlite');
}

export const resolveBrainDbPath = (dataRoot: string = path.resolve('data')): string =>
  path.join(dataRoot, 'brain', 'brain.sqlite');

export function isMigratedFromBrainV7(repository: {
  getSystemState<T>(key: string): T | null;
}): boolean {
  const marker = repository.getSystemState<unknown>(MIGRATED_FROM_BRAIN_V7_KEY);
  return marker === true || marker === 'true';
}
