import { acquireTestLease } from './test-lease.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { removeTreeRobust } from '@neeko/memory';
import { createFixedClock } from '@neeko/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteBrainStore } from '../brain-store.js';
import {
  runMemRealScorecard,
  runMindMemLatencyScaleBenchmark,
} from '../memreal-bench-kit.js';

describe('MemReal-Bench-Aligned Eval Suite & 1000x Fast-Clock Benchmark', () => {
  const tmpDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tmpDirs.splice(0)) {
      await removeTreeRobust(dir);
    }
  });

  it('passes all 11 MemReal-Bench DQA, SMR 5-axis, Beyond-MindMem 5-axis & Stage-B cache checks with zero Recall Miss or Realization Failure', async () => {
    const scorecard = await runMemRealScorecard();

    expect(scorecard.dqaPassed).toBe(scorecard.dqaTotal);
    expect(scorecard.smrPassed).toBe(scorecard.smrTotal);
    expect(scorecard.beyondPassed).toBe(scorecard.beyondTotal);
    expect(scorecard.passedCases).toBe(scorecard.totalCases);
    expect(scorecard.recallMissCount).toBe(0);
    expect(scorecard.realizationFailureCount).toBe(0);
    expect(scorecard.promptPrefixCacheStable).toBe(true);
  });

  it('migrates SQLite schema v6 -> v7 cleanly and preserves existing mental_state_slots', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-v7-mig-'));
    tmpDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, 'legacy-v6.sqlite');

    const raw = new DatabaseSync(dbPath);
    raw.exec(`
      CREATE TABLE worker_lease (id INTEGER PRIMARY KEY CHECK (id = 1), lease_id TEXT NOT NULL, owner_pid TEXT NOT NULL, acquired_at TEXT NOT NULL, heartbeat_at TEXT NOT NULL, expires_at TEXT NOT NULL);
      CREATE TABLE inbox_events (id TEXT PRIMARY KEY, source TEXT NOT NULL, idempotency_key TEXT NOT NULL UNIQUE, timestamp TEXT NOT NULL, trust_level TEXT NOT NULL, payload_json TEXT NOT NULL, status TEXT NOT NULL, lease_id TEXT, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, available_at TEXT NOT NULL, created_at TEXT NOT NULL, processed_at TEXT, traceparent TEXT, tainted INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE timers (id TEXT PRIMARY KEY, kind TEXT NOT NULL, label TEXT NOT NULL, status TEXT NOT NULL, fire_at TEXT, cron TEXT, timezone TEXT NOT NULL DEFAULT 'UTC', next_fire_at TEXT, payload_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE deferred_approvals (id TEXT PRIMARY KEY, action_type TEXT NOT NULL, target TEXT NOT NULL, summary TEXT NOT NULL, risk_level TEXT NOT NULL, status TEXT NOT NULL, action_invocation_json TEXT NOT NULL, task_progress_id TEXT, source_event_id TEXT, requested_at TEXT NOT NULL, expires_at TEXT, resolved_at TEXT, execution_summary TEXT, execution_error TEXT, payload_json TEXT);
      CREATE TABLE outbox_messages (id TEXT PRIMARY KEY, channel TEXT NOT NULL, priority TEXT NOT NULL, content TEXT NOT NULL, suggested_moment TEXT, metadata_json TEXT, status TEXT NOT NULL, dedup_key TEXT, created_at TEXT NOT NULL, dispatched_at TEXT);
      CREATE TABLE system_state (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE conversation_turns (id TEXT PRIMARY KEY, role TEXT NOT NULL, channel TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE remote_tasks (job_id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, host_id TEXT NOT NULL, tool_name TEXT NOT NULL, domain TEXT NOT NULL, status TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', artifact_refs_json TEXT NOT NULL DEFAULT '[]', approval_id TEXT, error_message TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, expires_at TEXT, traceparent TEXT);
      CREATE TABLE episodes (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, modality TEXT NOT NULL, source TEXT NOT NULL, role TEXT NOT NULL, channel TEXT NOT NULL, summary TEXT NOT NULL, content TEXT NOT NULL, origin TEXT NOT NULL, tainted INTEGER NOT NULL DEFAULT 0, mode_affinity TEXT NOT NULL DEFAULT 'companion', character_id TEXT NOT NULL DEFAULT 'neeko', visibility_scope TEXT NOT NULL DEFAULT 'private:neeko', source_event_id TEXT, metadata_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
      CREATE VIRTUAL TABLE episodes_fts USING fts5(episode_id UNINDEXED, search_tokens, tokenize = 'unicode61 remove_diacritics 0');
      CREATE VIRTUAL TABLE user_notes_fts USING fts5(slug UNINDEXED, title UNINDEXED, summary UNINDEXED, tags_json UNINDEXED, search_tokens, tokenize = 'unicode61 remove_diacritics 0');
      CREATE TABLE mental_state_slots (id INTEGER PRIMARY KEY AUTOINCREMENT, slot_key TEXT NOT NULL, family TEXT NOT NULL, format TEXT NOT NULL, summary_text TEXT NOT NULL DEFAULT '', items_json TEXT NOT NULL DEFAULT '[]', epistemic_kind TEXT NOT NULL DEFAULT 'observation', confidence REAL NOT NULL DEFAULT 0.8, evidence_session_count INTEGER NOT NULL DEFAULT 1, mode_affinity TEXT NOT NULL DEFAULT 'companion', character_id TEXT NOT NULL DEFAULT 'neeko', visibility_scope TEXT NOT NULL DEFAULT 'private:neeko', provenance_episode_ids_json TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL, UNIQUE(character_id, slot_key));
      INSERT INTO mental_state_slots (slot_key, family, format, summary_text, updated_at)
      VALUES ('relationship.stage', 'relationship', 'text', 'v6 preserved relationship stage', '2026-12-01T00:00:00.000Z');
      PRAGMA user_version = 6;
    `);
    raw.close();

    const store = new SqliteBrainStore({
      dbPath,
      clock: createFixedClock('2026-12-06T20:00:00.000Z'),
    });
    store.init();
    acquireTestLease(store);

    expect(store.inspectPragmas().userVersion).toBeGreaterThanOrEqual(7);
    const existing = store.listMentalStateSlots('neeko');
    expect(existing).toHaveLength(1);
    expect(existing[0]?.summaryText).toBe('v6 preserved relationship stage');
    expect(existing[0]?.triggerCues).toEqual([]);

    const updated = store.upsertMentalStateSlot({
      slotKey: 'relationship.stage',
      summaryText: 'v7 relationship stage with compiled cues',
      triggerCues: ['我们之间', '默契'],
    });
    expect(updated.triggerCues).toEqual(['我们之间', '默契']);
    store.close();
  });

  it('achieves >= 1000x fast-clock speedup over MindMem 1700ms baseline on 1000 episodes x 21 slots', () => {
    const report = runMindMemLatencyScaleBenchmark({
      episodeCount: 1_000,
      queryCount: 100,
    });

    expect(report.p50Ms).toBeLessThan(1.5);
    expect(report.p95Ms).toBeLessThan(5.0);
    expect(report.speedupVsMindMem2B).toBeGreaterThanOrEqual(1_000);
  });
});
