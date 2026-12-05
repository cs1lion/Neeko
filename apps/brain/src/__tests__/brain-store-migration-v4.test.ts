import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createFixedClock, type InboxEvent } from '@neeko/protocol';
import { SqliteBrainStore } from '../brain-store.js';

const TRACEPARENT = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';

/**
 * Migration v3 -> v4: a database created by the previous release must gain the
 * `traceparent` columns without losing inbox rows or remote tasks, and a fresh
 * database must skip straight to v4.
 */
describe('SqliteBrainStore migration v4 (traceparent)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function tempDbPath(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-migration-v4-'));
    tempDirs.push(dir);
    return path.join(dir, 'brain.sqlite');
  }

  function seedV3Database(dbPath: string): void {
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE worker_lease (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        lease_id TEXT NOT NULL,
        owner_pid TEXT NOT NULL,
        acquired_at TEXT NOT NULL,
        heartbeat_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE TABLE inbox_events (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        timestamp TEXT NOT NULL,
        trust_level TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL,
        lease_id TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        available_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        processed_at TEXT
      );
      CREATE TABLE timers (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        label TEXT NOT NULL,
        status TEXT NOT NULL,
        fire_at TEXT,
        cron TEXT,
        timezone TEXT NOT NULL DEFAULT 'UTC',
        next_fire_at TEXT,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE deferred_approvals (
        id TEXT PRIMARY KEY,
        action_type TEXT NOT NULL,
        target TEXT NOT NULL,
        summary TEXT NOT NULL,
        risk_level TEXT NOT NULL,
        status TEXT NOT NULL,
        action_invocation_json TEXT NOT NULL,
        task_progress_id TEXT,
        source_event_id TEXT,
        requested_at TEXT NOT NULL,
        expires_at TEXT,
        resolved_at TEXT,
        execution_summary TEXT,
        execution_error TEXT,
        payload_json TEXT
      );
      CREATE TABLE outbox_messages (
        id TEXT PRIMARY KEY,
        channel TEXT NOT NULL,
        priority TEXT NOT NULL,
        content TEXT NOT NULL,
        suggested_moment TEXT,
        metadata_json TEXT,
        status TEXT NOT NULL,
        dedup_key TEXT,
        created_at TEXT NOT NULL,
        dispatched_at TEXT
      );
      CREATE TABLE system_state (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE conversation_turns (
        id TEXT PRIMARY KEY,
        role TEXT NOT NULL,
        channel TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE remote_tasks (
        job_id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL UNIQUE,
        host_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        domain TEXT NOT NULL,
        status TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        artifact_refs_json TEXT NOT NULL DEFAULT '[]',
        approval_id TEXT,
        error_message TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        expires_at TEXT
      );
      PRAGMA user_version = 3;

      INSERT INTO inbox_events (
        id, source, idempotency_key, timestamp, trust_level, payload_json,
        status, attempts, available_at, created_at
      ) VALUES (
        'evt_legacy', 'user_im', 'idem_legacy', '2026-11-01T00:00:00.000Z',
        'trusted', '{"text":"legacy"}', 'pending', 0,        '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z'
      );

      INSERT INTO remote_tasks (
        job_id, request_id, host_id, tool_name, domain, status, summary,
        artifact_refs_json, created_at, updated_at, expires_at
      ) VALUES (
        'job_legacy', 'req_legacy', 'neeko-pc', 'coding.run_task', 'coding',
        'queued', '', '[]', '2026-11-01T00:00:00.000Z',
        '2026-11-01T00:00:00.000Z', '2026-11-01T01:00:00.000Z'
      );
    `);
    db.close();
  }

  it('upgrades a v3 database in place and keeps existing rows', () => {
    const dbPath = tempDbPath();
    seedV3Database(dbPath);

    const store = new SqliteBrainStore({
      dbPath,
      clock: createFixedClock('2026-12-03T00:00:00.000Z'),
    });
    store.init();
    expect(store.inspectPragmas().userVersion).toBeGreaterThanOrEqual(4);

    const leaseId = store.acquireLease('migration-test', 60_000);
    expect(leaseId).not.toBeNull();
    const pending = store.claimPendingEvents(leaseId!, 10);
    expect(pending.map((event) => event.id)).toContain('evt_legacy');
    expect(pending.find((event) => event.id === 'evt_legacy')?.traceparent).toBeUndefined();

    const legacyTask = store.getRemoteTask('job_legacy');
    expect(legacyTask?.jobId).toBe('job_legacy');
    expect(legacyTask?.traceparent).toBeUndefined();
    store.releaseLease(leaseId!);
    store.close();
  });

  it('persists traceparent for new inbox events and remote tasks after v4', () => {
    const dbPath = tempDbPath();
    seedV3Database(dbPath);

    const store = new SqliteBrainStore({
      dbPath,
      clock: createFixedClock('2026-12-03T00:00:00.000Z'),
    });
    store.init();

    const tracedEvent: InboxEvent = {
      id: 'evt_traced',
      source: 'user_im',
      idempotencyKey: 'idem_traced',
      timestamp: '2026-12-03T00:00:00.000Z',
      trustLevel: 'trusted',
      payload: { text: 'hello' },
      traceparent: TRACEPARENT,
    };
    store.enqueueEvent(tracedEvent);

    const leaseId = store.acquireLease('migration-test-2', 60_000)!;
    const claimed = store.claimPendingEvents(leaseId, 10).find((e) => e.id === 'evt_traced');
    expect(claimed?.traceparent).toBe(TRACEPARENT);

    const task = store.createRemoteTaskIdempotent({
      jobId: 'job_traced',
      requestId: 'req_traced',
      hostId: 'neeko-pc',
      toolName: 'coding.run_task',
      domain: 'coding',
      status: 'queued',
      summary: '',
      artifactRefs: [],
      createdAt: '2026-12-03T00:00:00.000Z',
      updatedAt: '2026-12-03T00:00:00.000Z',
      expiresAt: '2026-12-03T01:00:00.000Z',
      traceparent: TRACEPARENT,
    });
    expect(task.task.traceparent).toBe(TRACEPARENT);
    expect(store.getRemoteTask('job_traced')?.traceparent).toBe(TRACEPARENT);

    store.releaseLease(leaseId);
    store.close();
  });
});
