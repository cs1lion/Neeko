import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileMemoryStore } from '@neeko/memory';
import { QuotaExhaustedError } from '@neeko/model-pool';
import type {
  BrainDeltaEvent,
  Clock,
  InboxEvent,
  PersonaExpressionInput,
  PersonaExpressionOutput,
  PersonaExpressionProvider,
  ReasoningModelProvider,
  ReasoningStructuredRequest,
  ReasoningStructuredResponse,
  ReasoningToolRequest,
  ReasoningToolResponse,
} from '@neeko/protocol';
import { AlwaysOnBrain } from '../brain-core.js';
import { SqliteBrainStore } from '../brain-store.js';
import { GovernedBrain } from '../governed-brain.js';

function createClock(iso = '2026-12-22T02:00:00.000Z'): Clock & { advance(ms: number): void } {
  let ms = Date.parse(iso);
  return {
    nowMs: () => ms,
    now: () => new Date(ms),
    nowIso: () => new Date(ms).toISOString(),
    advance: (delta: number) => {
      ms += delta;
    },
  };
}

function makeUserImEvent(id: string, text: string, timestamp: string): InboxEvent {
  return {
    id,
    source: 'user_im',
    idempotencyKey: `im:${id}`,
    timestamp,
    trustLevel: 'trusted',
    payload: { text, channelId: 'im' },
  };
}

describe('Inbound turn resilience & anti-HoL retry ordering', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-inbound-resilience-'));
  });

  afterEach(async () => {
    vi.useRealTimers();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('claims fresh user_im events ahead of older retrying user_im events', () => {
    const clock = createClock('2026-12-22T02:00:00.000Z');
    const store = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'brain.sqlite'), clock });
    store.init();
    const leaseId = store.acquireLease('worker-order', 30_000)!;
    expect(leaseId).toBeTruthy();

    // Older event fails once and is requeued as pending (attempts = 1).
    store.enqueueEvent(makeUserImEvent('evt_old_retry', 'old failing msg', clock.nowIso()));
    const firstClaim = store.claimPendingEvents(leaseId, 1);
    expect(firstClaim.map((e) => e.id)).toEqual(['evt_old_retry']);
    const retryRes = store.retryOrDeadLetterEvent('evt_old_retry', leaseId, 'transient boom', 3, 1_000);
    expect(retryRes).toEqual({ deadLettered: false, attempts: 1 });

    // Advance past backoff and enqueue a fresh user_im event.
    clock.advance(2_000);
    store.enqueueEvent(makeUserImEvent('evt_fresh', 'fresh msg', clock.nowIso()));

    const secondClaim = store.claimPendingEvents(leaseId, 10);
    expect(secondClaim.map((e) => e.id)).toEqual(['evt_fresh', 'evt_old_retry']);

    store.releaseLease(leaseId);
    store.close();
  });

  it('automatically schedules a retry flush without external tick() calls (cloudSleepMode)', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
    vi.setSystemTime(new Date('2026-12-22T02:00:00.000Z'));

    let attempts = 0;
    class FlakyBrain extends AlwaysOnBrain {
      protected override async handleEvent(): Promise<BrainDeltaEvent[]> {
        attempts += 1;
        if (attempts === 1) {
          throw new Error('temporary failure');
        }
        return [];
      }
    }

    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'retry.sqlite') });
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory') });
    const brain = new FlakyBrain({
      brainStore,
      memoryStore,
      workerId: 'retry-wakeup-test',
      coalesceWindowMs: 50,
    });
    await brain.start();
    try {
      await brain.enqueueEvent(makeUserImEvent('evt_flaky', 'hello', new Date().toISOString()));
      // First flush fails -> schedules retryFlushTimer for 1_000ms.
      await brain.flush();
      expect(attempts).toBe(1);
      expect(brainStore.getEventStatus('evt_flaky')).toBe('pending');

      // Advance past the 1_000ms retry timer without calling brain.tick() or brain.flush().
      await vi.advanceTimersByTimeAsync(1_200);
      // Let queued microtasks/flush complete.
      await new Promise<void>((resolve) => setImmediate(resolve));
      await vi.advanceTimersByTimeAsync(50);

      expect(attempts).toBe(2);
      expect(brainStore.getEventStatus('evt_flaky')).toBe('completed');
    } finally {
      await brain.stop();
    }
  });

  it('degrades gracefully to StubPersonaProvider when Stage A throws QuotaExhaustedError', async () => {
    const clock = createClock('2026-12-22T02:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'degrade.sqlite'), clock });
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory-degrade'), clock });
    let personaCalls = 0;

    const failingReasoning: ReasoningModelProvider = {
      providerId: 'mock-failing-reasoning',
      async generateStructured<TOutput>(
        _req: ReasoningStructuredRequest<TOutput>,
      ): Promise<ReasoningStructuredResponse<TOutput>> {
        throw new QuotaExhaustedError('text.reason', 2, null);
      },
      async generateWithTools(_req: ReasoningToolRequest): Promise<ReasoningToolResponse> {
        throw new QuotaExhaustedError('text.reason', 2, null);
      },
    };
    const countingPersona: PersonaExpressionProvider = {
      providerId: 'mock-persona',
      async express(_input: PersonaExpressionInput): Promise<PersonaExpressionOutput> {
        personaCalls += 1;
        throw new Error('persona LLM must not be called after Stage A degradation');
      },
    };

    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      workerId: 'degrade-test',
      reasoningProvider: failingReasoning,
      personaProvider: countingPersona,
      mindStrategy: 'fast_only',
    });
    const deltas: BrainDeltaEvent[] = [];
    brain.onDelta((events) => {
      deltas.push(...events);
    });

    await brain.start();
    try {
      await brain.enqueueEvent(makeUserImEvent('evt_quota', '帮我看看日程', clock.nowIso()));
      await brain.flush();

      expect(brainStore.getEventStatus('evt_quota')).toBe('completed');
      expect(personaCalls).toBe(0);
      const outboxEvents = deltas.filter((d) => d.kind === 'outbox.message');
      expect(outboxEvents.length).toBe(1);
      const content =
        outboxEvents[0]?.kind === 'outbox.message' ? outboxEvents[0].message.content : '';
      expect(content).toContain('模型通道');
    } finally {
      await brain.stop();
    }
  });

  it('aborts hung Stage A at userImTurnDeadlineMs with fallback reply, while explicit cancelEvent stays silent', async () => {
    const clock = createClock('2026-12-22T02:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'deadline.sqlite'), clock });
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory-deadline'), clock });
    let sawAbortSignal = false;
    let cancelSignalTriggered!: () => void;
    const cancelStarted = new Promise<void>((resolve) => {
      cancelSignalTriggered = resolve;
    });

    const hungReasoning: ReasoningModelProvider = {
      providerId: 'mock-hung-reasoning',
      async generateStructured<TOutput>(
        _req: ReasoningStructuredRequest<TOutput>,
      ): Promise<ReasoningStructuredResponse<TOutput>> {
        throw new Error('not used');
      },
      async generateWithTools(req: ReasoningToolRequest): Promise<ReasoningToolResponse> {
        cancelSignalTriggered();
        return new Promise((_resolve, reject) => {
          req.signal?.addEventListener(
            'abort',
            () => {
              sawAbortSignal = true;
              reject(req.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
            },
            { once: true },
          );
        });
      },
    };

    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      workerId: 'deadline-test',
      reasoningProvider: hungReasoning,
      mindStrategy: 'fast_only',
      userImTurnDeadlineMs: 120,
    });
    const deltas: BrainDeltaEvent[] = [];
    brain.onDelta((events) => {
      deltas.push(...events);
    });

    await brain.start();
    try {
      // Subcase A: Deadline fires -> fallback reply delivered, event completed.
      await brain.enqueueEvent(makeUserImEvent('evt_hung', '帮我查一下今天的工作进度', clock.nowIso()));
      const t0 = Date.now();
      await brain.flush();
      const elapsedMs = Date.now() - t0;

      expect(sawAbortSignal).toBe(true);
      expect(elapsedMs).toBeLessThan(2_000);
      expect(brainStore.getEventStatus('evt_hung')).toBe('completed');
      const deadlineOutbox = deltas.filter((d) => d.kind === 'outbox.message');
      expect(deadlineOutbox.length).toBe(1);
      expect(
        deadlineOutbox[0]?.kind === 'outbox.message' ? deadlineOutbox[0].message.content : '',
      ).toContain('超时');

      // Subcase B: Explicit cancelEvent -> no fallback reply emitted.
      const beforeCancelCount = deltas.filter((d) => d.kind === 'outbox.message').length;
      let startedOnce = false;
      cancelSignalTriggered = () => {
        if (!startedOnce) {
          startedOnce = true;
          setTimeout(() => {
            void brain.cancelEvent('evt_cancelled');
          }, 20);
        }
      };
      await brain.enqueueEvent(makeUserImEvent('evt_cancelled', '取消我', clock.nowIso()));
      await brain.flush();
      await cancelStarted;

      expect(brainStore.getEventStatus('evt_cancelled')).toBe('completed');
      expect(deltas.filter((d) => d.kind === 'outbox.message').length).toBe(beforeCancelCount);
    } finally {
      await brain.stop();
    }
  });
});
