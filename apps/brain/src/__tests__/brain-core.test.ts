import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileMemoryStore, removeTreeRobust } from '@neeko/memory';
import {
  createFixedClock,
  type PersonaExpressionProvider,
  type ToolFact,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AlwaysOnBrain,
  containsBannedCustomerServiceTone,
  expressWithGuardrails,
  LeaseLostError,
  SqliteBrainStore,
  StubPersonaProvider,
} from '../index.js';
import { TEST_LEASE_TTL_MS } from './test-lease.js';

describe('@neeko/brain core loop', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-brain-core-'));
  });

  afterEach(async () => {
    await removeTreeRobust(tmpDir);
  });

  it('configures WAL/PRAGMAs/indexes and enforces single-active lease + fencing checks', async () => {
    const clock = createFixedClock('2026-11-22T10:00:00.000Z');
    const dbPath = path.join(tmpDir, 'brain.sqlite');
    const store = new SqliteBrainStore({ dbPath, clock });
    store.init();

    const pragmas = store.inspectPragmas();
    expect(pragmas.journalMode.toLowerCase()).toBe('wal');
    expect(pragmas.foreignKeys).toBe(1);
    expect(pragmas.busyTimeout).toBe(5000);
    expect(pragmas.userVersion).toBeGreaterThanOrEqual(1);

    const leaseA = store.acquireLease('worker-a', 30_000);
    expect(leaseA).not.toBeNull();
    expect(store.acquireLease('worker-b', 30_000)).toBeNull();

    // Enqueue event and claim under leaseA
    const enq = store.enqueueEvent({
      id: 'evt_1',
      source: 'user_im',
      idempotencyKey: 'key_1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { text: 'hello' },
    });
    expect(enq.inserted).toBe(true);

    // Duplicate idempotencyKey is ignored
    const dup = store.enqueueEvent({
      id: 'evt_1_dup',
      source: 'user_im',
      idempotencyKey: 'key_1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { text: 'hello again' },
    });
    expect(dup.inserted).toBe(false);

    const claimed = store.claimPendingEvents(leaseA!, 10);
    expect(claimed).toHaveLength(1);

    // Advance past lease TTL so worker-b steals lease
    clock.advanceMs(35_000);
    const leaseB = store.acquireLease('worker-b', 30_000);
    expect(leaseB).not.toBeNull();
    store.reclaimExpiredProcessingEvents();

    // Stale worker-a must be rejected by fencing check
    expect(() => store.completeEvent('evt_1', leaseA!)).toThrow(LeaseLostError);

    store.releaseLease(leaseB!);
    expect(store.acquireLease('worker-c', 30_000)).not.toBeNull();
    store.close();
  });

  it('isolates poison-pill events into dead_letter without blocking healthy siblings and avoids double mood writes', async () => {
    const clock = createFixedClock('2026-11-22T14:00:00.000Z');
    const memoryDir = path.join(tmpDir, 'memory');
    const dbPath = path.join(tmpDir, 'brain.sqlite');
    const memoryStore = new FileMemoryStore({ rootDir: memoryDir, clock });
    const brainStore = new SqliteBrainStore({ dbPath, clock });

    const brain = new AlwaysOnBrain({
      brainStore,
      memoryStore,
      clock,
      workerId: 'worker-1',
    });
    await brain.start();

    // Seed one poison event (missing required simulation handler or throwing during processing)
    // and one healthy late-night commit event
    await brain.enqueueEvent({
      id: 'evt_poison',
      source: 'system',
      idempotencyKey: 'poison:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { __forceThrow: true },
    });
    await brain.enqueueEvent({
      id: 'evt_healthy',
      source: 'system',
      idempotencyKey: 'commit:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: {
        kind: 'late_night_commit',
        localHour: 2,
        codingDurationMinutes: 90,
      },
    });

    // Run 3 flushes advancing past retry backoff so poison hits dead_letter (attempts = 3)
    await brain.flush();
    clock.advanceMs(5_000);
    await brain.flush();
    clock.advanceMs(5_000);
    await brain.flush();

    expect(brainStore.getEventStatus('evt_healthy')).toBe('completed');
    expect(brainStore.getEventStatus('evt_poison')).toBe('dead_letter');

    // Replay protection: even if the same event ID is injected again with new idempotencyKey, mood_state ignores duplicate eventId
    const moodBefore = (await memoryStore.loadMoodState()).state;
    expect(moodBefore.activeMoment?.type).toBe('late_night_coding');
    const savedAgain = await memoryStore.saveMoodState(
      { ...moodBefore, current: { ...moodBefore.current, valence: -0.99 } },
      'evt_healthy',
    );
    expect(savedAgain).toBe(false);

    await brain.stop();
  });

  it('seeds default nightly Dreaming schedule, fires due timers atomically, and guards persona output', async () => {
    const clock = createFixedClock('2026-11-22T15:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory'), clock });
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });

    const brain = new AlwaysOnBrain({
      brainStore,
      memoryStore,
      clock,
      workerId: 'worker-timers',
      leaseTtlMs: TEST_LEASE_TTL_MS,
    });
    await brain.start();

    // Default nightly dreaming timer should exist
    const timers = brainStore.listTimers();
    expect(timers.some((t) => t.kind === 'schedule' && t.label.includes('Dreaming'))).toBe(true);

    // Schedule a one-shot follow_up timer 10 minutes out
    brain.scheduleFollowUp({
      id: 'tmr_followup_1',
      label: 'Check hydration',
      fireAt: '2026-11-22T15:10:00.000Z',
      payload: { kind: 'follow_up_check', note: '记得喝水' },
    });

    await brain.tick();
    expect(brainStore.getTimer('tmr_followup_1')?.status).toBe('pending');

    clock.advanceMs(11 * 60_000);
    await brain.tick();
    expect(brainStore.getTimer('tmr_followup_1')?.status).toBe('fired');

    await brain.flush();
    const outbox = brainStore.listRecentOutbox(10);
    expect(outbox.some((m) => m.content.includes('喝水'))).toBe(true);

    // Persona guardrail test: banned customer-service phrasing falls back cleanly
    const brokenPersona: PersonaExpressionProvider = {
      providerId: 'broken-bot',
      async express() {
        return {
          utterance: '好的，我明白了，非常抱歉给您带来不便，请问还有什么可以帮您？',
          channel: 'im',
          priority: 'normal',
        };
      },
    };
    const fact: ToolFact = {
      factId: 'f1',
      source: 'github',
      category: 'ci_status',
      summary: 'CI failed on main',
      severity: 'critical',
      details: {},
      untrusted: true,
      injectionSuspected: false,
      timestamp: clock.nowIso(),
    };
    const safeOut = await expressWithGuardrails(brokenPersona, {
      facts: [fact],
      soulExcerpt: '',
      emotionState: (await memoryStore.loadMoodState()).state,
      recentMessages: [],
      nowIso: clock.nowIso(),
    });
    expect(safeOut.utterance).not.toContain('请问还有什么可以帮您');
    expect(safeOut.utterance).toContain('CI failed on main');

    // StubPersonaProvider produces SOUL.md tone across core ToolFact categories
    const stubProvider = new StubPersonaProvider();
    const coreFacts: ToolFact[] = [
      fact,
      {
        factId: 'f_inj',
        source: 'website',
        category: 'security_injection_blocked',
        summary: 'blocked suspicious instruction',
        severity: 'critical',
        details: {},
        untrusted: true,
        injectionSuspected: true,
        timestamp: clock.nowIso(),
      },
      {
        factId: 'f_night',
        source: 'system',
        category: 'late_night_commit',
        summary: 'late night coding',
        severity: 'info',
        details: {},
        untrusted: false,
        injectionSuspected: false,
        timestamp: clock.nowIso(),
      },
      {
        factId: 'f_chat',
        source: 'user_im',
        category: 'user_chat',
        summary: '早点休息哦',
        severity: 'info',
        details: {},
        untrusted: false,
        injectionSuspected: false,
        timestamp: clock.nowIso(),
      },
    ];
    for (const f of coreFacts) {
      const stubOut = await expressWithGuardrails(stubProvider, {
        facts: [f],
        soulExcerpt: '',
        emotionState: (await memoryStore.loadMoodState()).state,
        recentMessages: [],
        nowIso: clock.nowIso(),
      });
      expect(stubOut.utterance.length).toBeGreaterThan(0);
      expect(containsBannedCustomerServiceTone(stubOut.utterance)).toBe(false);
    }

    // Positive & negative checks for the single-source customer-service detector
    for (const banned of [
      '很高兴为您服务，请问还有什么可以帮您？',
      '作为一名AI助手，感谢您的耐心等待。',
      '如有任何问题，请随时联系，祝您生活愉快！',
    ]) {
      expect(containsBannedCustomerServiceTone(banned)).toBe(true);
    }
    for (const natural of [
      '好呀，等我一下，马上帮你看。',
      '没问题，刚才顺手帮你把日志翻完了。',
    ]) {
      expect(containsBannedCustomerServiceTone(natural)).toBe(false);
    }

    await brain.stop();
  });

  it('aborts tick() cleanly on lost lease and never poisons flushChain when an onDelta listener throws', async () => {
    const clock = createFixedClock('2026-11-22T15:00:00.000Z');
    const dbPath = path.join(tmpDir, 'resilience.sqlite');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem-res'), clock });
    const brainStore = new SqliteBrainStore({ dbPath, clock });

    const brain = new AlwaysOnBrain({
      brainStore,
      memoryStore,
      clock,
      workerId: 'worker-res',
      leaseTtlMs: 30_000,
    });
    await brain.start();

    // Throwing delta listener must not poison subsequent flushes or stop()
    brain.onDelta(() => {
      throw new Error('Transient listener crash');
    });

    await brain.enqueueEvent({
      id: 'evt_ok_1',
      source: 'system',
      idempotencyKey: 'ok:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { summary: 'First event' },
    });
    await expect(brain.flush()).resolves.toBe(1);
    expect(brainStore.getEventStatus('evt_ok_1')).toBe('completed');

    // Enqueue a follow_up timer due now, then let another worker steal the expired lease
    brain.scheduleFollowUp({
      id: 'tmr_stolen',
      label: 'Should not fire without lease',
      fireAt: '2026-11-22T15:00:00.000Z',
    });
    clock.advanceMs(35_000);
    const rivalStore = new SqliteBrainStore({ dbPath, clock });
    rivalStore.init();
    const rivalLease = rivalStore.acquireLease('rival-worker', 30_000);
    expect(rivalLease).not.toBeNull();

    // Stale-lease tick() must abort before firing timers
    await brain.tick();
    expect(brainStore.getTimer('tmr_stolen')?.status).toBe('pending');

    rivalStore.releaseLease(rivalLease!);
    rivalStore.close();
    await brain.stop();
  });
});
