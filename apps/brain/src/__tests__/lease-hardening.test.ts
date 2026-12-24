import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { FileMemoryStore } from '@neeko/memory';
import { createFixedClock, type RemoteTask } from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AlwaysOnBrain } from '../brain-core.js';
import { SqliteBrainStore } from '../brain-store.js';

function makeRemoteTask(jobId: string, expiresAt: string): RemoteTask {
  return {
    jobId,
    requestId: `req_${jobId}`,
    hostId: 'host-1',
    toolName: 'coding.run_task',
    domain: 'coding',
    status: 'running',
    summary: '',
    artifactRefs: [],
    createdAt: '2026-12-24T00:00:00.000Z',
    updatedAt: '2026-12-24T00:00:00.000Z',
    expiresAt,
  } as unknown as RemoteTask;
}

class RenewalProbeBrain extends AlwaysOnBrain {
  public renewNow(leaseId: string): boolean {
    return this.renewLeaseAndRemoteTasks(leaseId);
  }
}

describe('T8 F3/F4 lease hardening regressions', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-t08-hardening-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('releaseLease is atomic when detaching remote task leases fails', () => {
    const clock = createFixedClock('2026-12-24T00:00:00.000Z');
    const dbPath = path.join(tmpDir, 'release-atomic.sqlite');
    const store = new SqliteBrainStore({ dbPath, clock });
    store.init();
    const leaseId = store.acquireLease('worker-a', 60_000);
    expect(leaseId).not.toBeNull();
    store.createRemoteTaskIdempotent(
      makeRemoteTask('job_release_atomic', '2026-12-24T00:10:00.000Z'),
    );

    const inject = new DatabaseSync(dbPath);
    inject.exec(`
      CREATE TRIGGER fail_release_detach
      BEFORE UPDATE OF lease_owner ON remote_tasks
      WHEN NEW.lease_owner IS NULL
      BEGIN
        SELECT RAISE(ABORT, 'injected detach failure');
      END;
    `);
    inject.close();

    expect(() => store.releaseLease(leaseId!)).toThrow(/injected detach failure/);

    const inspect = new DatabaseSync(dbPath);
    const workerLease = inspect
      .prepare('SELECT lease_id FROM worker_lease WHERE id = 1')
      .get() as { lease_id: string } | undefined;
    const taskLease = inspect
      .prepare('SELECT lease_owner FROM remote_tasks WHERE job_id = ?')
      .get('job_release_atomic') as { lease_owner: string | null } | undefined;
    inspect.exec('DROP TRIGGER fail_release_detach');
    inspect.close();

    // Transaction rollback must preserve both the global lease and task lease.
    expect(workerLease?.lease_id).toBe(leaseId);
    expect(taskLease?.lease_owner).toBe(leaseId);
    store.releaseLease(leaseId!);
    store.close();
  });

  it('periodic renewal claims an unowned active remote task after releaseLease', () => {
    const clock = createFixedClock('2026-12-24T00:00:00.000Z');
    const dbPath = path.join(tmpDir, 'periodic-claim.sqlite');
    const store = new SqliteBrainStore({ dbPath, clock, remoteTaskLeaseTtlMs: 500 });
    store.init();
    const leaseA = store.acquireLease('worker-a', 60_000);
    expect(leaseA).not.toBeNull();
    store.createRemoteTaskIdempotent(
      makeRemoteTask('job_periodic_claim', '2026-12-24T00:10:00.000Z'),
    );
    expect(store.getRemoteTaskLease('job_periodic_claim')).toMatchObject({
      leaseOwner: leaseA,
      fencingEpoch: 1,
    });

    store.releaseLease(leaseA!);
    expect(store.getRemoteTaskLease('job_periodic_claim')?.leaseOwner).toBeNull();

    const leaseB = store.acquireLease('worker-b', 60_000);
    expect(leaseB).not.toBeNull();
    const probe = new RenewalProbeBrain({
      brainStore: store,
      memoryStore: new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory') }),
      workerId: 'worker-b',
      leaseTtlMs: 60_000,
    });
    expect(probe.renewNow(leaseB!)).toBe(true);

    expect(store.getRemoteTaskLease('job_periodic_claim')).toMatchObject({
      leaseOwner: leaseB,
      fencingEpoch: 2,
    });
    store.close();
  });

  it('expireStaleRemoteTasks skips an orphan unowned row and still expires owned rows', () => {
    const clock = createFixedClock('2026-12-24T00:00:00.000Z');
    const dbPath = path.join(tmpDir, 'expire-skip.sqlite');
    const store = new SqliteBrainStore({ dbPath, clock });
    store.init();
    const leaseId = store.acquireLease('worker-a', 60_000);
    expect(leaseId).not.toBeNull();
    store.createRemoteTaskIdempotent(
      makeRemoteTask('job_orphan_expired', '2026-12-24T00:00:00.100Z'),
    );
    store.createRemoteTaskIdempotent(
      makeRemoteTask('job_owned_expired', '2026-12-24T00:00:00.100Z'),
    );

    const detach = new DatabaseSync(dbPath);
    detach
      .prepare(
        `UPDATE remote_tasks
         SET lease_owner = NULL, lease_expires_at = NULL
         WHERE job_id = ?`,
      )
      .run('job_orphan_expired');
    detach.close();

    clock.advanceMs(200);
    const expired = store.expireStaleRemoteTasks('expired for hardening test');

    expect(expired.map((task) => task.jobId)).toEqual(['job_owned_expired']);
    expect(store.getRemoteTask('job_owned_expired')?.status).toBe('failed');
    expect(store.getRemoteTask('job_orphan_expired')?.status).toBe('running');
    expect(store.getRemoteTaskLease('job_orphan_expired')?.leaseOwner).toBeNull();
    store.close();
  });
});