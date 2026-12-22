import { describe, expect, it } from 'vitest';
import {
  recordTurnLlmUsage,
  recordTurnMemoryUsage,
  recordTurnToolUsage,
  runWithTurnStats,
  snapshotTurnStats,
  type TurnReplyStats,
} from '../turn-stats.js';

const EVENT_TIMESTAMP = '2026-12-21T00:00:00.000Z';
const EVENT_MS = Date.parse(EVENT_TIMESTAMP);

const BASE_STATE = {
  moodCue: '心情平稳偏暖、挺放松',
  valence: 0.32,
  arousal: 0.45,
  affection: 0.78,
  recentTurns: 8,
  pendingApprovals: 0,
} as const;

const BASE_TODAY = {
  usedTokens: 238_450,
  budgetTokens: 2_000_000,
} as const;

describe('turn-stats AsyncLocalStorage aggregation', () => {
  it('merges LLM usage by routed model and snapshots tools, memory, timing and state', async () => {
    const stats = await runWithTurnStats(EVENT_MS + 800, async () => {
      recordTurnLlmUsage(
        { inputTokens: 10_000, outputTokens: 500, cachedInputTokens: 7_000 },
        { model: 'gemini-3.8-flash' },
      );
      recordTurnLlmUsage(
        { inputTokens: 1_000, outputTokens: 100, cachedInputTokens: 0 },
        { model: 'gemini-3.8-flash' },
      );
      recordTurnLlmUsage(
        { inputTokens: 1_345, outputTokens: 78 },
        { model: 'gemini-3.8-flash-lite' },
      );
      recordTurnToolUsage({ name: 'web.search', status: 'ok', durationMs: 412 });
      recordTurnToolUsage({ name: 'email.send', status: 'pending_approval' });
      recordTurnMemoryUsage({
        engine: 'fast_clock',
        latencyMs: 2,
        confidence: 0.78,
        hits: 2,
        evidence: 3,
        matchedNotes: 1,
        interactionMode: 'companion',
      });

      return snapshotTurnStats({
        nowMs: EVENT_MS + 4_200,
        eventTimestamp: EVENT_TIMESTAMP,
        turnId: 'evt_1234f3a9c2d1',
        state: { ...BASE_STATE, pendingApprovals: 1 },
        today: BASE_TODAY,
      });
    });

    expect(stats).not.toBeNull();
    const snap = stats as TurnReplyStats;
    expect(snap.processingMs).toBe(3_400);
    expect(snap.endToEndMs).toBe(4_200);
    expect(snap.queueMs).toBe(800);
    expect(snap.turnId).toBe('f3a9c2d1');
    expect(snap.models).toEqual([
      {
        model: 'gemini-3.8-flash',
        calls: 2,
        inputTokens: 11_000,
        outputTokens: 600,
        cachedInputTokens: 7_000,
      },
      {
        model: 'gemini-3.8-flash-lite',
        calls: 1,
        inputTokens: 1_345,
        outputTokens: 78,
        cachedInputTokens: 0,
      },
    ]);
    expect(snap.inputTokens).toBe(12_345);
    expect(snap.outputTokens).toBe(678);
    expect(snap.cachedInputTokens).toBe(7_000);
    expect(snap.totalTokens).toBe(13_023);
    expect(snap.tools).toEqual([
      { name: 'web.search', status: 'ok', durationMs: 412 },
      { name: 'email.send', status: 'pending_approval' },
    ]);
    expect(snap.memory).toEqual({
      engine: 'fast_clock',
      latencyMs: 2,
      confidence: 0.78,
      hits: 2,
      evidence: 3,
      matchedNotes: 1,
      interactionMode: 'companion',
    });
    expect(snap.state).toEqual({ ...BASE_STATE, pendingApprovals: 1 });
    expect(snap.today).toEqual(BASE_TODAY);
  });

  it('ignores negative or non-finite token usage and omits zero queue timing', async () => {
    const stats = await runWithTurnStats(1_000, async () => {
      recordTurnLlmUsage(
        { inputTokens: -5, outputTokens: Number.NaN, cachedInputTokens: -1 },
        { model: 'model-a' },
      );
      return snapshotTurnStats({
        nowMs: 2_000,
        eventTimestamp: new Date(1_000).toISOString(),
        turnId: 'evt_55556666',
        state: BASE_STATE,
        today: BASE_TODAY,
      });
    });
    expect(stats?.models).toEqual([
      {
        model: 'model-a',
        calls: 1,
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
      },
    ]);
    expect(stats?.totalTokens).toBe(0);
    expect(stats?.endToEndMs).toBe(1_000);
    expect(stats?.queueMs).toBeUndefined();
  });

  it('is a no-op outside an active turn and returns null snapshots', () => {
    expect(() => {
      recordTurnLlmUsage({ inputTokens: 1, outputTokens: 1 }, { model: 'x' });
      recordTurnToolUsage({ name: 'web.search', status: 'ok' });
      recordTurnMemoryUsage({ hits: 1, evidence: 1, matchedNotes: 0 });
    }).not.toThrow();
    expect(
      snapshotTurnStats({
        nowMs: 10,
        eventTimestamp: EVENT_TIMESTAMP,
        turnId: 'evt_1',
        state: BASE_STATE,
        today: BASE_TODAY,
      }),
    ).toBeNull();
  });

  it('isolates concurrent async turns', async () => {
    const first = runWithTurnStats(1_000, async () => {
      recordTurnLlmUsage({ inputTokens: 100, outputTokens: 10 }, { model: 'model-a' });
      await new Promise((resolve) => setTimeout(resolve, 15));
      return snapshotTurnStats({
        nowMs: 3_000,
        turnId: 'evt_aaaaaaaa',
        state: BASE_STATE,
        today: BASE_TODAY,
      });
    });
    const second = runWithTurnStats(2_000, async () => {
      recordTurnLlmUsage({ inputTokens: 200, outputTokens: 20 }, { model: 'model-b' });
      return snapshotTurnStats({
        nowMs: 2_500,
        turnId: 'evt_bbbbbbbb',
        state: BASE_STATE,
        today: BASE_TODAY,
      });
    });

    const [a, b] = await Promise.all([first, second]);
    expect(a?.models.map((m) => m.model)).toEqual(['model-a']);
    expect(a?.processingMs).toBe(2_000);
    expect(a?.endToEndMs).toBeUndefined();
    expect(a?.queueMs).toBeUndefined();
    expect(a?.turnId).toBe('aaaaaaaa');
    expect(b?.models.map((m) => m.model)).toEqual(['model-b']);
    expect(b?.processingMs).toBe(500);
    expect(b?.turnId).toBe('bbbbbbbb');
  });

  it('omits end-to-end and queue timing when the event timestamp is invalid or queue is negative', async () => {
    const invalid = await runWithTurnStats(1_000, async () => {
      return snapshotTurnStats({
        nowMs: 2_000,
        eventTimestamp: 'not-a-timestamp',
        turnId: 'evt_11112222',
        state: BASE_STATE,
        today: BASE_TODAY,
      });
    });
    expect(invalid?.processingMs).toBe(1_000);
    expect(invalid?.endToEndMs).toBeUndefined();
    expect(invalid?.queueMs).toBeUndefined();

    const negativeQueue = await runWithTurnStats(EVENT_MS - 1_000, async () => {
      return snapshotTurnStats({
        nowMs: EVENT_MS + 500,
        eventTimestamp: EVENT_TIMESTAMP,
        turnId: 'evt_33334444',
        state: BASE_STATE,
        today: BASE_TODAY,
      });
    });
    expect(negativeQueue?.processingMs).toBe(1_500);
    expect(negativeQueue?.endToEndMs).toBe(500);
    expect(negativeQueue?.queueMs).toBeUndefined();
  });
});