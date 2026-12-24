import { acquireTestLease } from './test-lease.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { removeTreeRobust } from '@neeko/memory';
import {
  createFixedClock,
  type AgentSessionRecord,
  type ProjectionEvent,
} from '@neeko/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteBrainStore } from '../brain-store.js';
import {
  UnifiedProjectionBus,
  projectSessionUpdate,
  statusToProjectionKind,
} from '../projection-bus.js';

function makeSession(overrides: Partial<AgentSessionRecord> = {}): AgentSessionRecord {
  return {
    sessionId: 'sess_001',
    jobId: 'job_001',
    requestId: 'req_001',
    hostId: 'host_mac_01',
    mode: 'coding',
    status: 'queued',
    title: 'Implement Slice 2A',
    summary: 'Queued on host',
    worktreePath: '/tmp/wt-001',
    approvalId: null,
    costUsdMicros: 0,
    budgetUsdMicros: 5_000_000,
    inputTokens: 0,
    outputTokens: 0,
    artifactRefs: [],
    errorMessage: null,
    createdAt: '2026-12-14T00:00:00.000Z',
    updatedAt: '2026-12-14T00:00:00.000Z',
    endedAt: null,
    ...overrides,
  };
}

describe('Agent Sessions v8 Migration & <2ms UnifiedProjectionBus', () => {
  const tmpDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tmpDirs.splice(0)) {
      await removeTreeRobust(dir);
    }
  });

  it('migrates SQLite schema v7 -> v8 cleanly and preserves pre-existing mental_state_slots and episodes', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-v8-mig-'));
    tmpDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, 'legacy-v7.sqlite');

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
      CREATE TABLE mental_state_slots (id INTEGER PRIMARY KEY AUTOINCREMENT, slot_key TEXT NOT NULL, family TEXT NOT NULL, format TEXT NOT NULL, summary_text TEXT NOT NULL DEFAULT '', items_json TEXT NOT NULL DEFAULT '[]', epistemic_kind TEXT NOT NULL DEFAULT 'observation', confidence REAL NOT NULL DEFAULT 0.8, evidence_session_count INTEGER NOT NULL DEFAULT 1, mode_affinity TEXT NOT NULL DEFAULT 'companion', character_id TEXT NOT NULL DEFAULT 'neeko', visibility_scope TEXT NOT NULL DEFAULT 'private:neeko', provenance_episode_ids_json TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL, trigger_cues_json TEXT NOT NULL DEFAULT '[]', UNIQUE(character_id, slot_key));

      INSERT INTO mental_state_slots (slot_key, family, format, summary_text, trigger_cues_json, updated_at)
      VALUES ('relationship.stage', 'relationship', 'text', 'v7 preserved slot', '["cue-a"]', '2026-12-10T00:00:00.000Z');

      INSERT INTO episodes (id, modality, source, role, channel, summary, content, origin, created_at)
      VALUES ('ep_v7_1', 'dialogue', 'im', 'user', 'im', 'v7 episode summary', 'v7 episode content', 'owner_trusted', '2026-12-10T00:01:00.000Z');

      PRAGMA user_version = 7;
    `);
    raw.close();

    const store = new SqliteBrainStore({
      dbPath,
      clock: createFixedClock('2026-12-14T01:00:00.000Z'),
    });
    store.init();
    acquireTestLease(store);
    try {
      expect(store.inspectPragmas().userVersion).toBeGreaterThanOrEqual(8);

      const slots = store.listMentalStateSlots('neeko');
      expect(slots).toHaveLength(1);
      expect(slots[0]?.summaryText).toBe('v7 preserved slot');
      expect(slots[0]?.triggerCues).toEqual(['cue-a']);

      const episodes = store.listEpisodesAfterSeq(0);
      expect(episodes).toHaveLength(1);
      expect(episodes[0]?.id).toBe('ep_v7_1');
      expect(episodes[0]?.summary).toBe('v7 episode summary');

      // Verify new v8 tables are ready for immediate reads/writes
      const inserted = store.upsertAgentSession(makeSession());
      expect(store.getAgentSession(inserted.sessionId)?.jobId).toBe('job_001');
      expect(store.getAgentSessionByJobId('job_001')?.sessionId).toBe('sess_001');
      expect(store.listAgentSessions({ statuses: ['queued'], limit: 10 })).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  it('executes 100 consecutive projectSessionUpdate calls with p95 < 2ms, monotonic seq, terminal-state protection, and throwing subscriber isolation', () => {
    const store = new SqliteBrainStore({
      dbPath: ':memory:',
      clock: createFixedClock('2026-12-14T02:00:00.000Z'),
    });
    store.init();
    acquireTestLease(store);

    const bus = new UnifiedProjectionBus({ maxHistory: 50 });
    const received: ProjectionEvent[] = [];

    // Register a throwing subscriber before a healthy subscriber to verify isolation
    bus.subscribe(() => {
      throw new Error('boom from faulty HUD subscriber');
    });
    const unsubHealthy = bus.subscribe((ev) => {
      received.push(ev);
    });

    store.upsertAgentSession(makeSession());

    const durationsMs: number[] = [];
    for (let i = 1; i <= 100; i += 1) {
      const t0 = performance.now();
      const res = projectSessionUpdate(store, bus, 'sess_001', {
        status: 'running',
        summary: `Step ${i} completed`,
        costUsdMicros: i * 1_000,
        inputTokens: i * 100,
        outputTokens: i * 50,
      });
      const dt = performance.now() - t0;
      durationsMs.push(dt);

      expect(res.session).not.toBeNull();
      expect(res.event).not.toBeNull();
      expect(res.event?.seq).toBe(i);
    }

    const sorted = [...durationsMs].sort((a, b) => a - b);
    const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
    expect(p95).toBeLessThan(2);

    expect(bus.latestSeq()).toBe(100);
    expect(received).toHaveLength(100);
    expect(received[0]?.kind).toBe('session.started');
    expect(received[1]?.kind).toBe('session.progress');

    // Ring buffer bounded at maxHistory = 50
    const recentAll = bus.listRecent();
    expect(recentAll).toHaveLength(50);
    expect(recentAll[0]?.seq).toBe(51);
    expect(recentAll[49]?.seq).toBe(100);
    expect(bus.listRecent(5).map((e) => e.seq)).toEqual([96, 97, 98, 99, 100]);

    // Transition to terminal 'completed'
    const done = projectSessionUpdate(store, bus, 'sess_001', {
      status: 'completed',
      summary: 'All checks passed',
    });
    expect(done.session?.status).toBe('completed');
    expect(done.session?.endedAt).not.toBeNull();
    expect(done.event?.kind).toBe('session.completed');
    expect(done.event?.seq).toBe(101);

    // Terminal-state protection: cannot revert 'completed' -> 'running'
    const blocked = projectSessionUpdate(store, bus, 'sess_001', {
      status: 'running',
      summary: 'Stale late progress packet',
    });
    expect(blocked.session?.status).toBe('completed');
    expect(blocked.session?.summary).toBe('All checks passed');
    expect(blocked.event).toBeNull();
    expect(bus.latestSeq()).toBe(101);

    // Direct store fast-path also enforces strict terminal-state immutability
    const directBlocked = store.updateAgentSessionFastPath('sess_001', {
      status: 'running',
      summary: 'Should not overwrite',
    });
    expect(directBlocked?.status).toBe('completed');
    expect(directBlocked?.summary).toBe('All checks passed');

    // Late patch omitting status or repeating terminal status neither mutates nor emits duplicates
    const lateMetadataPatch = projectSessionUpdate(store, bus, 'sess_001', {
      summary: 'Late summary after completion',
      costUsdMicros: 999_999,
    });
    expect(lateMetadataPatch.session?.summary).toBe('All checks passed');
    expect(lateMetadataPatch.session?.costUsdMicros).toBe(100_000);
    expect(lateMetadataPatch.event).toBeNull();
    expect(bus.latestSeq()).toBe(101);

    const lateRepeatTerminal = projectSessionUpdate(store, bus, 'sess_001', {
      status: 'completed',
      summary: 'Duplicate completion packet',
    });
    expect(lateRepeatTerminal.session?.summary).toBe('All checks passed');
    expect(lateRepeatTerminal.event).toBeNull();
    expect(bus.latestSeq()).toBe(101);

    // Unsubscribe stops delivery
    const receivedBeforeUnsub = received.length;
    unsubHealthy();
    bus.emit({
      kind: 'hud.delta',
      sessionId: 'sess_001',
      mode: 'coding',
      status: 'completed',
      summary: 'Post-unsubscribe HUD delta',
      costUsdMicros: 100_000,
      timestamp: '2026-12-14T02:05:00.000Z',
    });
    expect(bus.latestSeq()).toBe(102);
    expect(received).toHaveLength(receivedBeforeUnsub);

    expect(statusToProjectionKind('durable_sleep')).toBe('session.sleeping');
    expect(statusToProjectionKind('waiting_approval')).toBe('session.waiting_approval');
    expect(statusToProjectionKind('failed')).toBe('session.failed');
    expect(statusToProjectionKind('cancelled')).toBe('session.cancelled');

    store.close();
  });

  it('persists addDailyUsdUsage / getDailyUsdUsage across close() and reopen on disk', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-daily-usd-'));
    tmpDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, 'brain-usd.sqlite');

    const store1 = new SqliteBrainStore({
      dbPath,
      clock: createFixedClock('2026-12-14T03:00:00.000Z'),
    });
    store1.init();
    acquireTestLease(store1);

    expect(store1.getDailyUsdUsage('2026-12-14')).toEqual({
      dateStr: '2026-12-14',
      costUsdMicros: 0,
      requests: 0,
    });

    const first = store1.addDailyUsdUsage('2026-12-14', 125_000);
    expect(first).toEqual({
      dateStr: '2026-12-14',
      costUsdMicros: 125_000,
      requests: 1,
    });

    const second = store1.addDailyUsdUsage('2026-12-14', 375_000);
    expect(second).toEqual({
      dateStr: '2026-12-14',
      costUsdMicros: 500_000,
      requests: 2,
    });

    store1.close();

    const store2 = new SqliteBrainStore({
      dbPath,
      clock: createFixedClock('2026-12-14T04:00:00.000Z'),
    });
    store2.init();
    acquireTestLease(store2);

    expect(store2.getDailyUsdUsage('2026-12-14')).toEqual({
      dateStr: '2026-12-14',
      costUsdMicros: 500_000,
      requests: 2,
    });

    const third = store2.addDailyUsdUsage('2026-12-14', 50_000);
    expect(third).toEqual({
      dateStr: '2026-12-14',
      costUsdMicros: 550_000,
      requests: 3,
    });

    store2.close();
  });
});
