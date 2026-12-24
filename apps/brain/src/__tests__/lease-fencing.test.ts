import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { FileMemoryStore, removeTreeRobust } from '@neeko/memory';
import {
  createFixedClock,
  type BrainDeltaEvent,
  type InboxEvent,
  type OutboxMessage,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AlwaysOnBrain } from '../brain-core.js';
import { LeaseLostError, SqliteBrainStore, type StoredInboxEvent } from '../brain-store.js';
import { GovernedBrain } from '../governed-brain.js';
import { OutboxDispatcher } from '../outbox.js';

function busyWait(ms: number): void {
  const wait = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(wait, 0, 0, ms);
}

function makeEvent(id: string, key: string): InboxEvent {
  return {
    id,
    source: 'user_im',
    idempotencyKey: key,
    timestamp: new Date().toISOString(),
    trustLevel: 'trusted',
    payload: { text: 'lease test' },
  };
}

function makeOutbox(id: string): OutboxMessage {
  return {
    id,
    channel: 'im',
    priority: 'normal',
    content: 'lease test outbox',
    suggestedMoment: null,
    createdAt: new Date().toISOString(),
  };
}

class GateAfterHeartbeatBrain extends AlwaysOnBrain {
  public enteredResolve!: () => void;
  public readonly entered = new Promise<void>((resolve) => {
    this.enteredResolve = resolve;
  });
  public releaseResolve!: () => void;
  public readonly release = new Promise<void>((resolve) => {
    this.releaseResolve = resolve;
  });
  public writeError: unknown = null;

  protected override async handleEvent(event: StoredInboxEvent): Promise<BrainDeltaEvent[]> {
    this.enteredResolve();
    await this.release;
    try {
      this.brainStore.enqueueOutbox(
        makeOutbox(`out_gate_${event.id}`),
        `gate:${event.id}`,
        'dispatched',
      );
    } catch (err) {
      this.writeError = err;
      throw err;
    }
    return [];
  }
}

class BlockingEventLoopBrain extends AlwaysOnBrain {
  public readonly blockFirst: boolean;
  public handleCalls = 0;

  constructor(
    options: ConstructorParameters<typeof AlwaysOnBrain>[0],
    blockFirst: boolean,
  ) {
    super(options);
    this.blockFirst = blockFirst;
  }

  protected override async handleEvent(event: StoredInboxEvent): Promise<BrainDeltaEvent[]> {
    this.handleCalls += 1;
    if (this.blockFirst && this.handleCalls === 1) {
      // Synchronous event-loop block: setInterval heartbeat cannot fire before
      // the lease expires, so the old worker must fail its write fence.
      busyWait(850);
    }
    const dispatcher = new OutboxDispatcher({
      brainStore: this.brainStore,
      memoryStore: this.memoryStore,
      clock: this.clock,
    });
    await dispatcher.dispatchOnceByEventId({
      eventId: event.id,
      content: 'single outbox delivery',
      topicKey: `topic:${event.id}`,
    });
    return [];
  }
}

describe('Brain worker_lease fencing', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-t08-lease-'));
  });

  afterEach(async () => {
    await removeTreeRobust(tmpDir);
  });

  it('rejects renewLease after the lease has expired', () => {
    const clock = createFixedClock('2026-12-24T00:00:00.000Z');
    const store = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'renew.sqlite'), clock });
    store.init();
    const leaseId = store.acquireLease('worker-a', 1_000);
    expect(leaseId).not.toBeNull();
    clock.advanceMs(1_001);

    expect(store.renewLease(leaseId!, 1_000)).toBe(false);

    const db = new DatabaseSync(path.join(tmpDir, 'renew.sqlite'));
    const row = db.prepare('SELECT expires_at FROM worker_lease WHERE id = 1').get() as
      | { expires_at: string }
      | undefined;
    db.close();
    expect(row?.expires_at).toBe('2026-12-24T00:00:01.000Z');
    store.close();
  });

  it('rejects expired-lease business writes (outbox, timers, approvals, memory, budget)', () => {
    const clock = createFixedClock('2026-12-24T00:00:00.000Z');
    const store = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'writes.sqlite'), clock });
    store.init();
    const leaseId = store.acquireLease('worker-a', 1_000);
    expect(leaseId).not.toBeNull();
    clock.advanceMs(1_001);

    expect(() => store.enqueueOutbox(makeOutbox('out_expired'), 'dedup:expired', 'dispatched')).toThrow(
      LeaseLostError,
    );
    expect(() =>
      store.appendEpisode({
        modality: 'dialogue',
        source: 'test',
        role: 'user',
        channel: 'test',
        summary: 'expired write',
        content: 'expired write',
        origin: 'owner_trusted',
      }),
    ).toThrow(LeaseLostError);
    expect(() => store.addDailyTokenUsage('2026-12-24', 10, 20)).toThrow(LeaseLostError);
    expect(() => store.setSystemState('expired-key', { value: 1 })).toThrow(LeaseLostError);
    store.close();
  });

  it('fails assertActiveLeaseForOutbox closed when leaseId is null', () => {
    const proto = GovernedBrain.prototype as unknown as {
      assertActiveLeaseForOutbox(this: {
        leaseId: string | null;
        brainStore: { renewLease: () => boolean };
        leaseTtlMs: number;
      }): void;
    };
    expect(() =>
      proto.assertActiveLeaseForOutbox.call({
        leaseId: null,
        brainStore: { renewLease: () => true },
        leaseTtlMs: 1_000,
      }),
    ).toThrow(LeaseLostError);
  });

  it('stops business writes after heartbeat renewal fails', async () => {
    const dbPath = path.join(tmpDir, 'heartbeat.sqlite');
    const brainStore = new SqliteBrainStore({ dbPath });
    const brain = new GateAfterHeartbeatBrain({
      brainStore,
      memoryStore: new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory-heartbeat') }),
      workerId: 'heartbeat-test',
      leaseTtlMs: 300,
    });
    try {
      await brain.start();
      await brain.enqueueEvent(makeEvent('evt_heartbeat_gate', 'im:heartbeat:gate'));
      const flushPromise = brain.flush();
      await brain.entered;

      // A foreign worker replaces the lease while this handler is parked.
      const db = new DatabaseSync(dbPath);
      db.prepare(
        'UPDATE worker_lease SET lease_id = ?, owner_pid = ?, expires_at = ? WHERE id = 1',
      ).run('foreign-lease', 'foreign-worker', new Date(Date.now() + 60_000).toISOString());
      db.close();

      // Allow the 250ms heartbeat interval to run and fail against the foreign lease.
      await new Promise((resolve) => setTimeout(resolve, 330));
      brain.releaseResolve();
      await flushPromise;

      expect(brain.writeError).toBeInstanceOf(LeaseLostError);
      expect(brainStore.listRecentOutbox(100)).toHaveLength(0);
    } finally {
      await brain.stop().catch(() => {});
    }
  });

  it('requeues an event after a synchronous event-loop block exceeds TTL and delivers exactly one outbox', async () => {
    const dbPath = path.join(tmpDir, 'blocked.sqlite');
    const memoryRoot = path.join(tmpDir, 'memory-blocked');
    const store1 = new SqliteBrainStore({ dbPath });
    const brain1 = new BlockingEventLoopBrain(
      {
        brainStore: store1,
        memoryStore: new FileMemoryStore({ rootDir: memoryRoot }),
        workerId: 'blocked-worker-1',
        leaseTtlMs: 500,
      },
      true,
    );
    await brain1.start();
    await brain1.enqueueEvent(makeEvent('evt_blocked', 'im:blocked:1'));
    await brain1.flush();

    expect(store1.getEventStatus('evt_blocked')).toBe('pending');
    expect(store1.listRecentOutbox(100)).toHaveLength(0);
    await brain1.stop();

    const store2 = new SqliteBrainStore({ dbPath });
    const brain2 = new BlockingEventLoopBrain(
      {
        brainStore: store2,
        memoryStore: new FileMemoryStore({ rootDir: memoryRoot }),
        workerId: 'blocked-worker-2',
        leaseTtlMs: 500,
      },
      false,
    );
    try {
      await brain2.start();
      await brain2.flush();
      expect(store2.getEventStatus('evt_blocked')).toBe('completed');
      expect(store2.listRecentOutbox(100)).toHaveLength(1);
    } finally {
      await brain2.stop().catch(() => {});
    }
  });
});