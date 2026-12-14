import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createFixedClock } from '@neeko/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MIGRATED_FROM_BRAIN_V7_KEY,
  SqliteMemoryRepository,
  migrateFromBrainV7,
  openDatabaseSync,
  removeTreeRobust,
} from '../index.js';

function createBrainFixture(dbPath: string): void {
  const db = openDatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE episodes (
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
    CREATE VIRTUAL TABLE episodes_fts USING fts5(
      episode_id UNINDEXED,
      search_tokens,
      tokenize = 'unicode61 remove_diacritics 0'
    );
    CREATE TABLE user_notes_fts (
      slug TEXT,
      title TEXT,
      summary TEXT,
      tags_json TEXT,
      search_tokens TEXT
    );
    CREATE TABLE mental_state_slots (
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
      UNIQUE(character_id, slot_key)
    );
    CREATE TABLE system_state (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  db.prepare(
    `INSERT INTO episodes (
      id, modality, source, role, channel, summary, content,
      origin, tainted, mode_affinity, character_id, visibility_scope,
      source_event_id, metadata_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    'ep_mig_1',
    'dialogue',
    'user_im',
    'user',
    'im',
    '买了 Keychron Q1 Pro 机械键盘',
    '上周刚入手一把 Keychron Q1 Pro 茶轴机械键盘。',
    'owner_trusted',
    0,
    'companion',
    'neeko',
    'private:neeko',
    null,
    '{"source":"migration"}',
    '2026-11-28T10:00:00.000Z',
  );
  db.prepare(
    `INSERT INTO episodes (
      id, modality, source, role, channel, summary, content,
      origin, tainted, mode_affinity, character_id, visibility_scope,
      source_event_id, metadata_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    'ep_mig_2',
    'dialogue',
    'user_im',
    'user',
    'im',
    '2026-12-03 调试 C++ 与猫耳',
    '2026-12-03 折腾 C++ 模板报错和猫耳发箍。',
    'owner_trusted',
    0,
    'companion',
    'neeko',
    'private:neeko',
    'evt_src_2',
    '{}',
    '2026-12-03T10:00:00.000Z',
  );
  // Deliberately stale FTS rows (migration must rebuild episodes_fts from episodes).
  db.prepare('INSERT INTO episodes_fts (episode_id, search_tokens) VALUES (?, ?)').run(
    'ep_mig_1',
    'stale_token_only',
  );
  db.prepare('INSERT INTO user_notes_fts (slug, title, summary, tags_json, search_tokens) VALUES (?, ?, ?, ?, ?)').run(
    'cat-ears',
    '猫耳随记',
    '关于 C++ 与猫耳发箍',
    '["neko"]',
    '猫耳 cplus2x',
  );
  db.prepare(
    `INSERT INTO mental_state_slots (
      slot_key, family, format, summary_text, items_json, epistemic_kind, confidence,
      evidence_session_count, mode_affinity, character_id, visibility_scope,
      provenance_episode_ids_json, updated_at, trigger_cues_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    'relationship.gift',
    'relationship',
    'structured',
    '主人送过蓝白猫爪马克杯',
    JSON.stringify([
      {
        text: '蓝白猫爪马克杯',
        epistemicKind: 'observation',
        confidence: 0.95,
        episodeIds: ['ep_mig_1'],
        updatedAt: '2026-11-25T21:00:00.000Z',
      },
    ]),
    'observation',
    0.95,
    2,
    'companion',
    'neeko',
    'private:neeko',
    JSON.stringify(['ep_mig_1']),
    '2026-11-25T21:00:00.000Z',
    JSON.stringify(['马克杯', '小物件']),
  );
  db.prepare(
    'INSERT INTO system_state (key, value_json, updated_at) VALUES (?, ?, ?)',
  ).run(
    'user_notes_fts_versions',
    JSON.stringify({ 'cat-ears': '2026-12-01T00:00:00.000Z' }),
    '2026-12-01T00:00:00.000Z',
  );
  db.prepare(
    'INSERT INTO system_state (key, value_json, updated_at) VALUES (?, ?, ?)',
  ).run(
    'speculative_working_self',
    JSON.stringify({ anticipatoryCards: [] }),
    '2026-12-02T00:00:00.000Z',
  );
  db.prepare(
    'INSERT INTO system_state (key, value_json, updated_at) VALUES (?, ?, ?)',
  ).run('unrelated_brain_key', JSON.stringify({ keep: false }), '2026-12-02T00:00:00.000Z');
  db.close();
}

describe('M3.1 brain.sqlite -> standalone memory.sqlite migration', () => {
  const tmpDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tmpDirs.splice(0)) {
      await removeTreeRobust(dir);
    }
  });

  it('copies episodes/slots/user_notes_fts/cursors, rebuilds episodes_fts, marks migrated_from_brain_v7, and is idempotent', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-m3-mig-'));
    tmpDirs.push(tmpDir);
    const brainDbPath = path.join(tmpDir, 'brain', 'brain.sqlite');
    const memoryDbPath = path.join(tmpDir, 'memory', 'memory.sqlite');
    await fs.mkdir(path.dirname(brainDbPath), { recursive: true });
    createBrainFixture(brainDbPath);
    const clock = createFixedClock('2026-12-14T10:00:00.000Z');

    const first = migrateFromBrainV7({ brainDbPath, memoryDbPath, clock });
    expect(first.migrated).toBe(true);
    expect(first.alreadyMigrated).toBe(false);
    expect(first.sourceFound).toBe(true);
    expect(first.episodesCopied).toBe(2);
    expect(first.slotsCopied).toBe(1);
    expect(first.userNotesFtsCopied).toBe(1);
    expect(first.cursorsCopied).toBe(2);
    expect(first.ftsRebuilt).toBe(2);
    expect(first.marker).toBe(MIGRATED_FROM_BRAIN_V7_KEY);

    const repo = new SqliteMemoryRepository({
      dbPath: memoryDbPath,
      clock,
      autoMigrateFromBrain: false,
    });
    repo.init();
    expect(repo.getSystemState<boolean>(MIGRATED_FROM_BRAIN_V7_KEY)).toBe(true);
    expect(repo.getSystemState<Record<string, string>>('user_notes_fts_versions')).toEqual({
      'cat-ears': '2026-12-01T00:00:00.000Z',
    });
    expect(repo.getSystemState<unknown>('unrelated_brain_key')).toBeNull();

    // Preserved episodes with original seq/order and working FTS rebuild.
    const episodes = repo.listEpisodesAfterSeq(0);
    expect(episodes.map((e) => e.id)).toEqual(['ep_mig_1', 'ep_mig_2']);
    expect(episodes[1]?.sourceEventId).toBe('evt_src_2');
    expect(repo.searchEpisodesFts('Keychron').map((e) => e.id)).toContain('ep_mig_1');
    expect(repo.searchEpisodesFts('2026-12-03 C++').map((e) => e.id)).toContain('ep_mig_2');
    expect(repo.searchEpisodesFts('stale_token_only')).toHaveLength(0);

    const slots = repo.listMentalStateSlots('neeko');
    expect(slots).toHaveLength(1);
    expect(slots[0]?.slotKey).toBe('relationship.gift');
    expect(slots[0]?.triggerCues).toEqual(['马克杯', '小物件']);
    expect(slots[0]?.evidenceSessionCount).toBe(2);
    expect(slots[0]?.items[0]?.text).toBe('蓝白猫爪马克杯');

    expect(repo.searchUserNotesFts('C++').map((n) => n.slug)).toContain('cat-ears');
    repo.close();

    // Idempotent second call is a no-op.
    const second = migrateFromBrainV7({ brainDbPath, memoryDbPath, clock });
    expect(second.migrated).toBe(false);
    expect(second.alreadyMigrated).toBe(true);
    expect(second.episodesCopied).toBe(0);
    expect(second.slotsCopied).toBe(0);

    // Legacy DB stays untouched/read-only.
    const sourceCheck = openDatabaseSync(brainDbPath, { readOnly: true });
    const sourceEpisodes = sourceCheck.prepare('SELECT COUNT(*) AS n FROM episodes').get() as {
      n: number;
    };
    const sourceSlots = sourceCheck.prepare('SELECT COUNT(*) AS n FROM mental_state_slots').get() as {
      n: number;
    };
    expect(sourceEpisodes.n).toBe(2);
    expect(sourceSlots.n).toBe(1);
    sourceCheck.close();
  });

  it('auto-migrates on first start from dataDir layout into independent data/memory/memory.sqlite', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-m3-mig-auto-'));
    tmpDirs.push(tmpDir);
    const dataRoot = path.join(tmpDir, 'data');
    const brainDbPath = path.join(dataRoot, 'brain', 'brain.sqlite');
    await fs.mkdir(path.dirname(brainDbPath), { recursive: true });
    createBrainFixture(brainDbPath);
    const clock = createFixedClock('2026-12-14T10:00:00.000Z');
    const memoryDbPath = path.join(dataRoot, 'memory', 'memory.sqlite');
    expect(memoryDbPath.endsWith(path.join('memory', 'memory.sqlite'))).toBe(true);

    const repo = new SqliteMemoryRepository({ dataDir: dataRoot, clock });
    repo.init();
    expect(repo.getDbPath()).toBe(memoryDbPath);
    expect(repo.getSystemState<boolean>(MIGRATED_FROM_BRAIN_V7_KEY)).toBe(true);
    expect(repo.listEpisodesAfterSeq(0)).toHaveLength(2);
    expect(repo.listMentalStateSlots('neeko')).toHaveLength(1);
    repo.close();

    // Second start remains idempotent.
    const repo2 = new SqliteMemoryRepository({ dataDir: dataRoot, clock });
    repo2.init();
    expect(repo2.listEpisodesAfterSeq(0)).toHaveLength(2);
    expect(repo2.listMentalStateSlots('neeko')).toHaveLength(1);
    repo2.close();
  });

  it('rolls back the single migration transaction cleanly on mid-migration failure', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-m3-mig-rollback-'));
    tmpDirs.push(tmpDir);
    const brainDbPath = path.join(tmpDir, 'brain.sqlite');
    const memoryDbPath = path.join(tmpDir, 'memory.sqlite');
    const db = openDatabaseSync(brainDbPath);
    db.exec(`
      CREATE TABLE episodes (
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
      -- Malformed table: missing search_tokens column forces migration error after episodes copy.
      CREATE TABLE user_notes_fts (slug TEXT, title TEXT);
    `);
    db.prepare(
      `INSERT INTO episodes (
        id, modality, source, role, channel, summary, content, origin, tainted,
        mode_affinity, character_id, visibility_scope, metadata_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'ep_rb',
      'dialogue',
      'user_im',
      'user',
      'im',
      'rollback test',
      'rollback test content',
      'owner_trusted',
      0,
      'companion',
      'neeko',
      'private:neeko',
      '{}',
      '2026-12-01T00:00:00.000Z',
    );
    db.close();

    const clock = createFixedClock('2026-12-14T10:00:00.000Z');
    expect(() => migrateFromBrainV7({ brainDbPath, memoryDbPath, clock })).toThrow();

    const repo = new SqliteMemoryRepository({
      dbPath: memoryDbPath,
      clock,
      autoMigrateFromBrain: false,
    });
    repo.init();
    expect(repo.listEpisodesAfterSeq(0)).toHaveLength(0);
    expect(repo.listMentalStateSlots('neeko')).toHaveLength(0);
    expect(repo.getSystemState<unknown>(MIGRATED_FROM_BRAIN_V7_KEY)).toBeNull();
    repo.close();
  });
});
