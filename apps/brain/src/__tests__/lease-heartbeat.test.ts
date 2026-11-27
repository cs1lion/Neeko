import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileMemoryStore } from '@neeko/memory';
import type {
  BrainDeltaEvent,
  ReasoningModelProvider,
  ReasoningStructuredRequest,
  ReasoningStructuredResponse,
  ReasoningToolRequest,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlwaysOnBrain } from '../brain-core.js';
import { SqliteBrainStore, type StoredInboxEvent } from '../brain-store.js';

class SlowHandlerBrain extends AlwaysOnBrain {
  protected override async handleEvent(_event: StoredInboxEvent): Promise<BrainDeltaEvent[]> {
    // Simulates a slow reasoning/persona LLM call that outlives the lease TTL.
    await new Promise((resolve) => setTimeout(resolve, 700));
    return [];
  }
}

describe('Brain worker lease resilience under slow model calls', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-lease-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('keeps the lease alive during a slow handler and commits the event instead of leaving it processing', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
    const brainStore = new SqliteBrainStore({
      dbPath: path.join(tmpDir, 'brain.sqlite'),
    });
    const brain = new SlowHandlerBrain({
      brainStore,
      memoryStore: new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory') }),
      workerId: 'lease-test',
      leaseTtlMs: 400,
    });
    try {
      vi.setSystemTime(new Date('2026-11-26T00:00:00.000Z'));
      await brain.start();

      await brain.enqueueEvent({
        id: 'evt_slow_1',
        source: 'user_im',
        idempotencyKey: 'im:feishu:om_slow_1',
        timestamp: new Date().toISOString(),
        trustLevel: 'trusted',
        payload: { channelId: 'feishu', text: '帮我看看仓库状态' },
      });

      let done = false;
      const flushPromise = brain.flush().finally(() => {
        done = true;
      });
      for (let i = 0; !done && i < 10_000; i += 1) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (vi.getTimerCount() >= 2) {
          await vi.advanceTimersByTimeAsync(250);
        }
      }
      const processed = await flushPromise;
      expect(processed).toBe(1);
      expect(brainStore.getEventStatus('evt_slow_1')).toBe('completed');
    } finally {
      await brain.stop().catch(() => {});
      vi.useRealTimers();
    }
  });

  it('requeues an event to pending when the lease fencing check can no longer commit it', async () => {
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:' });
    brainStore.init();
    const leaseId = brainStore.acquireLease('requeue-test', 30_000);
    expect(leaseId).not.toBeNull();
    if (!leaseId) return;

    brainStore.enqueueEvent({
      id: 'evt_stuck_1',
      source: 'user_im',
      idempotencyKey: 'im:feishu:om_stuck_1',
      timestamp: new Date().toISOString(),
      trustLevel: 'trusted',
      payload: { text: 'hi' },
    });
    const claimed = brainStore.claimPendingEvents(leaseId, 5);
    expect(claimed).toHaveLength(1);
    expect(brainStore.getEventStatus('evt_stuck_1')).toBe('processing');

    const requeued = brainStore.requeueEventAfterLeaseLoss(
      'evt_stuck_1',
      leaseId,
      'Lease expired before committing event',
    );
    expect(requeued).toBe(true);
    expect(brainStore.getEventStatus('evt_stuck_1')).toBe('pending');

    brainStore.releaseLease(leaseId);
    brainStore.close();
  });

  it('claims user_im and approval_decision before timer and nightly_dreaming events', () => {
    const store = new SqliteBrainStore({ dbPath: ':memory:' });
    store.init();
    const leaseId = store.acquireLease('priority-test', 30_000);
    expect(leaseId).not.toBeNull();
    if (!leaseId) return;

    const enqueue = (id: string, source: 'timer' | 'user_im' | 'approval_decision', payload: Record<string, unknown>) => {
      store.enqueueEvent({
        id,
        source,
        idempotencyKey: `key:${id}`,
        timestamp: new Date().toISOString(),
        trustLevel: 'trusted',
        payload,
      });
    };

    enqueue('evt_dream', 'timer', { kind: 'nightly_dreaming' });
    enqueue('evt_timer', 'timer', { kind: 'gateway_patrol' });
    enqueue('evt_im', 'user_im', { text: 'hi' });
    enqueue('evt_appr', 'approval_decision', { approvalId: 'appr_1', decision: 'approved' });

    const claimed = store.claimPendingEvents(leaseId, 10);
    expect(claimed.map((e) => e.id)).toEqual([
      'evt_im',
      'evt_appr',
      'evt_timer',
      'evt_dream',
    ]);

    store.releaseLease(leaseId);
    store.close();
  });

  it('bounds nightly_dreaming with its own timeout instead of blocking the queue with retries', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
    const hangingReasoning: ReasoningModelProvider = {
      providerId: 'mock-hanging-dreaming',
      async generateStructured<TOutput>(
        _req: ReasoningStructuredRequest<TOutput>,
      ): Promise<ReasoningStructuredResponse<TOutput>> {
        return new Promise(() => {
          // Never resolves: simulates a hung upstream dreaming call.
        });
      },
      async generateWithTools(_req: ReasoningToolRequest): Promise<never> {
        throw new Error('not used');
      },
    };

    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'brain-timeout.sqlite') });
    const brain = new AlwaysOnBrain({
      brainStore,
      memoryStore: new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory-timeout') }),
      workerId: 'dreaming-timeout-test',
      reasoningProvider: hangingReasoning,
      dreamingTimeoutMs: 1_000,
    });
    try {
      vi.setSystemTime(new Date('2026-11-26T00:00:00.000Z'));
      await brain.start();

      await brain.enqueueEvent({
        id: 'evt_dream_timeout',
        source: 'timer',
        idempotencyKey: 'timer:nightly_dreaming:timeout_test',
        timestamp: new Date().toISOString(),
        trustLevel: 'trusted',
        payload: { kind: 'nightly_dreaming' },
      });

      const startedAt = Date.now();
      let done = false;
      const flushPromise = brain.flush().finally(() => {
        done = true;
      });
      for (let i = 0; !done && i < 10_000; i += 1) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (vi.getTimerCount() >= 2) {
          await vi.advanceTimersByTimeAsync(250);
        }
      }
      await flushPromise;
      const elapsedMs = Date.now() - startedAt;

      expect(brainStore.getEventStatus('evt_dream_timeout')).toBe('completed');
      expect(elapsedMs).toBeLessThan(4_000);
    } finally {
      await brain.stop().catch(() => {});
      vi.useRealTimers();
    }
  });
});
