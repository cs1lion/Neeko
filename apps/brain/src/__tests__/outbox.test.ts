import { acquireTestLease } from './test-lease.js';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFixedClock } from '@neeko/protocol';
import { FileMemoryStore, removeTreeRobust } from '@neeko/memory';
import { SqliteBrainStore } from '../brain-store.js';
import { OutboxDispatcher } from '../outbox.js';

describe('OutboxDispatcher.dispatchOnceByEventId (D5)', () => {
  let tmpDir: string;
  let clock: ReturnType<typeof createFixedClock>;
  let brainStore: SqliteBrainStore;
  let memoryStore: FileMemoryStore;

  beforeEach(async () => {
    tmpDir = await import('node:fs/promises').then((fs) => fs.mkdtemp(path.join(os.tmpdir(), 'neeko-outbox-')));
    clock = createFixedClock('2026-11-28T00:00:00.000Z');
    brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'brain.sqlite'), clock });
    brainStore.init();
    acquireTestLease(brainStore);
    memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory'), clock });
  });

  afterEach(async () => {
    brainStore.close();
    await removeTreeRobust(tmpDir);
  });

  function dispatcher(): OutboxDispatcher {
    return new OutboxDispatcher({ brainStore, memoryStore, clock });
  }

  it('eventId is idempotent across repeated and concurrent emits; deterministic row id', async () => {
    const d = dispatcher();
    const input = {
      eventId: 'approval_forward_exhausted:appr_1',
      content: 'alert',
      topicKey: 'approval_forward_alert:job_1',
      priority: 'high' as const,
    };
    const first = await d.dispatchOnceByEventId(input);
    const second = await d.dispatchOnceByEventId(input);
    const [c1, c2] = await Promise.all([d.dispatchOnceByEventId(input), d.dispatchOnceByEventId(input)]);
    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(c1.message.id).toBe(first.message.id);
    expect(c2.message.id).toBe(first.message.id);
    expect(first.message.id).toBe(OutboxDispatcher.eventMessageId(input.eventId));
    expect(first.message.metadata).toMatchObject({ eventId: input.eventId });
    expect(brainStore.listRecentOutbox(100)).toHaveLength(1);
  });

  it('persistent recovery: a fresh dispatcher over the same store sees duplicate and keeps one row', async () => {
    const input = {
      eventId: 'approval_forward_exhausted:appr_recover',
      content: 'alert after restart',
      topicKey: 'approval_forward_alert:job_recover',
    };
    const first = await dispatcher().dispatchOnceByEventId(input);
    expect(first.duplicate).toBe(false);
    brainStore.close();
    brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'brain.sqlite'), clock });
    brainStore.init();
    acquireTestLease(brainStore);
    memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory'), clock });
    const recovered = await dispatcher().dispatchOnceByEventId(input);
    expect(recovered.duplicate).toBe(true);
    expect(recovered.message.id).toBe(first.message.id);
    expect(brainStore.listRecentOutbox(100)).toHaveLength(1);
  });

  it('different eventIds are isolated even with identical content', async () => {
    const d = dispatcher();
    const a = await d.dispatchOnceByEventId({
      eventId: 'approval_forward_exhausted:appr_a',
      content: 'same text',
      topicKey: 'same-topic',
    });
    const b = await d.dispatchOnceByEventId({
      eventId: 'approval_forward_exhausted:appr_b',
      content: 'same text',
      topicKey: 'same-topic',
    });
    expect(a.duplicate).toBe(false);
    expect(b.duplicate).toBe(false);
    expect(a.message.id).not.toBe(b.message.id);
    expect(brainStore.listRecentOutbox(100)).toHaveLength(2);
  });

  it('transient persistence failure rejects, then retry succeeds once (no false duplicate)', async () => {
    const d = dispatcher();
    const input = {
      eventId: 'approval_forward_exhausted:appr_fail',
      content: 'alert retry',
      topicKey: 'approval_forward_alert:job_fail',
    };
    const spy = vi.spyOn(brainStore, 'enqueueOutbox').mockImplementationOnce(() => {
      throw new Error('simulated sqlite busy');
    });
    await expect(d.dispatchOnceByEventId(input)).rejects.toThrow('simulated sqlite busy');
    spy.mockRestore();
    const retry = await d.dispatchOnceByEventId(input);
    expect(retry.duplicate).toBe(false);
    expect(brainStore.listRecentOutbox(100)).toHaveLength(1);
  });
});