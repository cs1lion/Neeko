import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createFixedClock, type RemoteTask } from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LeaseLostError, SqliteBrainStore } from '../brain-store.js';
import { RemoteTaskCoordinator } from '../remote-task-coordinator.js';

interface RemoteTaskLeaseView {
  readonly jobId: string;
  readonly leaseOwner: string | null;
  readonly leaseExpiresAt: string | null;
  readonly heartbeatAt: string | null;
  readonly attempt: number;
  readonly fencingEpoch: number;
  readonly checkpointSeq: number;
  readonly checkpointJson: string | null;
}

interface RemoteTaskLeaseApi {
  getRemoteTaskLease(jobId: string): RemoteTaskLeaseView | null;
  claimRemoteTaskLease(jobId: string, ttlMs?: number): RemoteTaskLeaseView | null;
  renewRemoteTaskLeases(ttlMs?: number): number;
}

function leaseApi(store: SqliteBrainStore): RemoteTaskLeaseApi {
  return store as unknown as RemoteTaskLeaseApi;
}

function makeRemoteTask(
  overrides: Partial<RemoteTask> & { readonly attempt?: number; readonly checkpointSeq?: number } = {},
): RemoteTask {
  return {
    jobId: 'job_lease',
    requestId: 'req_lease',
    hostId: 'host-1',
    toolName: 'coding.run_task',
    domain: 'coding',
    status: 'queued',
    summary: '',
    artifactRefs: [],
    createdAt: '2026-12-24T00:00:00.000Z',
    updatedAt: '2026-12-24T00:00:00.000Z',
    expiresAt: '2026-12-24T01:00:00.000Z',
    ...overrides,
  } as unknown as RemoteTask;
}

describe('Persisted single-machine remote task lease', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-t08-remote-lease-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('migrates an existing user_version 12 database to 13 and preserves remote_tasks rows', () => {
    const dbPath = path.join(tmpDir, 'legacy-v12.sqlite');
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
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
        expires_at TEXT,
        traceparent TEXT,
        git_receipt_json TEXT,
        verification_receipt_json TEXT
      );
      INSERT INTO remote_tasks (
        job_id, request_id, host_id, tool_name, domain, status, summary,
        artifact_refs_json, created_at, updated_at, expires_at
      ) VALUES (
        'job_legacy', 'req_legacy', 'host-1', 'coding.run_task', 'coding', 'running',
        'legacy task', '[]', '2026-12-24T00:00:00.000Z', '2026-12-24T00:00:01.000Z',
        '2026-12-24T01:00:00.000Z'
      );
      PRAGMA user_version = 12;
    `);
    legacy.close();

    const store = new SqliteBrainStore({ dbPath });
    store.init();

    expect(store.inspectPragmas().userVersion).toBe(13);
    const inspect = new DatabaseSync(dbPath);
    const columns = (
      inspect.prepare('PRAGMA table_info(remote_tasks)').all() as Array<{ name: string }>
    ).map((row) => row.name);
    const row = inspect
      .prepare(
        `SELECT lease_owner, lease_expires_at, heartbeat_at, attempt, fencing_epoch,
                checkpoint_seq, checkpoint_json, status, summary
         FROM remote_tasks WHERE job_id = ?`,
      )
      .get('job_legacy') as Record<string, unknown>;
    inspect.close();

    expect(columns).toEqual(
      expect.arrayContaining([
        'lease_owner',
        'lease_expires_at',
        'heartbeat_at',
        'attempt',
        'fencing_epoch',
        'checkpoint_seq',
        'checkpoint_json',
      ]),
    );
    expect(row).toEqual({
      lease_owner: null,
      lease_expires_at: null,
      heartbeat_at: null,
      attempt: 1,
      fencing_epoch: 0,
      checkpoint_seq: 0,
      checkpoint_json: null,
      status: 'running',
      summary: 'legacy task',
    });
    expect(store.getRemoteTask('job_legacy')?.summary).toBe('legacy task');
    store.close();
  });

  it('expires, takes over by CAS with fencing_epoch increment, and rejects old owner/epoch writes', () => {
    const clock = createFixedClock('2026-12-24T00:00:00.000Z');
    const dbPath = path.join(tmpDir, 'takeover.sqlite');
    const storeA = new SqliteBrainStore({
      dbPath,
      clock,
      remoteTaskLeaseTtlMs: 500,
    });
    storeA.init();
    const leaseA = storeA.acquireLease('worker-a', 1_000);
    expect(leaseA).not.toBeNull();
    storeA.createRemoteTaskIdempotent(makeRemoteTask({ jobId: 'job_take', requestId: 'req_take' }));

    const first = leaseApi(storeA).getRemoteTaskLease('job_take');
    expect(first).toMatchObject({
      jobId: 'job_take',
      leaseOwner: leaseA,
      leaseExpiresAt: '2026-12-24T00:00:00.500Z',
      heartbeatAt: '2026-12-24T00:00:00.000Z',
      attempt: 1,
      fencingEpoch: 1,
      checkpointSeq: 0,
    });

    // Expired task leases must not be renewed by the old worker heartbeat,
    // while the global Brain lease is still live.
    clock.advanceMs(501);
    expect(leaseApi(storeA).renewRemoteTaskLeases(1_000)).toBe(0);
    expect(leaseApi(storeA).getRemoteTaskLease('job_take')?.leaseExpiresAt).toBe(
      '2026-12-24T00:00:00.500Z',
    );

    clock.advanceMs(500);
    const storeB = new SqliteBrainStore({ dbPath, clock });
    storeB.init();
    const leaseB = storeB.acquireLease('worker-b', 1_000);
    expect(leaseB).not.toBeNull();
    const claimed = leaseApi(storeB).claimRemoteTaskLease('job_take', 1_000);
    expect(claimed).toMatchObject({
      leaseOwner: leaseB,
      leaseExpiresAt: '2026-12-24T00:00:02.001Z',
      fencingEpoch: 2,
    });

    expect(() =>
      storeA.transitionRemoteTaskStatus('job_take', 'running', { summary: 'stale owner' }),
    ).toThrow(LeaseLostError);
    expect(() =>
      storeA.transitionRemoteTaskStatus('job_take', 'running', {
        summary: 'stale epoch',
      }),
    ).toThrow(LeaseLostError);

    // Current owner succeeds; explicit stale epoch is rejected by the CAS fence.
    expect(() =>
      (
        storeB.transitionRemoteTaskStatus as unknown as (
          jobId: string,
          status: RemoteTask['status'],
          patch: Record<string, unknown>,
          fence: Record<string, unknown>,
        ) => unknown
      )('job_take', 'running', { summary: 'stale epoch check' }, { expectedFencingEpoch: 1 }),
    ).toThrow(LeaseLostError);
    const applied = storeB.transitionRemoteTaskStatus('job_take', 'running', {
      summary: 'new owner',
    });
    expect(applied.applied).toBe(true);
    expect(applied.task?.summary).toBe('new owner');
    storeA.close();
    storeB.close();
  });

  it('host progress callback does not extend the Brain task lease; stale attempt and older checkpointSeq are rejected', async () => {
    const clock = createFixedClock('2026-12-24T00:00:00.000Z');
    const dbPath = path.join(tmpDir, 'callback.sqlite');
    const store = new SqliteBrainStore({ dbPath, clock, remoteTaskLeaseTtlMs: 500 });
    store.init();
    const leaseId = store.acquireLease('worker-a', 1_000);
    expect(leaseId).not.toBeNull();
    store.createRemoteTaskIdempotent(
      makeRemoteTask({
        jobId: 'job_cb',
        requestId: 'req_cb',
        attempt: 2,
      }),
    );
    const initial = leaseApi(store).getRemoteTaskLease('job_cb');
    expect(initial).toMatchObject({
      leaseOwner: leaseId,
      leaseExpiresAt: '2026-12-24T00:00:00.500Z',
      heartbeatAt: '2026-12-24T00:00:00.000Z',
      attempt: 2,
      checkpointSeq: 0,
    });

    const coordinator = new RemoteTaskCoordinator({
      brainStore: store,
      clock,
      hostId: 'host-1',
    });

    clock.advanceMs(300);
    const baseEvent = {
      jobId: 'job_cb',
      requestId: 'req_cb',
      hostId: 'host-1',
      timestamp: '2026-12-24T00:00:00.300Z',
      artifactRefs: [],
    };
    const first = await coordinator.handleTaskEvent({
      ...baseEvent,
      eventId: 'evt_p1',
      kind: 'progress',
      summary: 'progress one',
      attempt: 2,
      checkpointSeq: 5,
    });
    expect(first.applied).toBe(true);
    const afterFirst = leaseApi(store).getRemoteTaskLease('job_cb');
    expect(afterFirst).toMatchObject({
      checkpointSeq: 5,
      leaseExpiresAt: initial!.leaseExpiresAt,
      heartbeatAt: initial!.heartbeatAt,
    });
    expect(JSON.parse(afterFirst!.checkpointJson ?? '{}')).toMatchObject({
      seq: 5,
      summary: 'progress one',
    });

    const staleAttempt = await coordinator.handleTaskEvent({
      ...baseEvent,
      eventId: 'evt_stale_attempt',
      kind: 'progress',
      summary: 'old attempt callback',
      attempt: 1,
      checkpointSeq: 6,
    });
    expect(staleAttempt.applied).toBe(false);
    expect(store.getRemoteTask('job_cb')?.summary).toBe('progress one');

    const staleCheckpoint = await coordinator.handleTaskEvent({
      ...baseEvent,
      eventId: 'evt_stale_checkpoint',
      kind: 'progress',
      summary: 'out of order progress',
      attempt: 2,
      checkpointSeq: 3,
    });
    expect(staleCheckpoint.applied).toBe(false);
    expect(store.getRemoteTask('job_cb')?.summary).toBe('progress one');
    expect(leaseApi(store).getRemoteTaskLease('job_cb')?.checkpointSeq).toBe(5);

    const newer = await coordinator.handleTaskEvent({
      ...baseEvent,
      eventId: 'evt_newer',
      kind: 'progress',
      summary: 'progress two',
      attempt: 2,
      checkpointSeq: 6,
    });
    expect(newer.applied).toBe(true);
    expect(store.getRemoteTask('job_cb')?.summary).toBe('progress two');
    expect(leaseApi(store).getRemoteTaskLease('job_cb')).toMatchObject({
      checkpointSeq: 6,
      leaseExpiresAt: initial!.leaseExpiresAt,
      heartbeatAt: initial!.heartbeatAt,
    });

    clock.advanceMs(201);
    expect(leaseApi(store).renewRemoteTaskLeases(1_000)).toBe(0);
    expect(leaseApi(store).getRemoteTaskLease('job_cb')?.leaseExpiresAt).toBe(
      initial!.leaseExpiresAt,
    );
    store.close();
  });
});