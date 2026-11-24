import { describe, expect, it } from 'vitest';
import {
  INTERACTION_AGGREGATE_WINDOW_MS,
  ROOM_IDLE_SILENCE_MS,
  RoomInteractionAggregator,
} from '../room-interaction-aggregator.js';

describe('RoomInteractionAggregator (3-min window & 5-min idle silence)', () => {
  it('merges same-kind interactions within 3 minutes and flushes one compact silent_remember payload', () => {
    expect(INTERACTION_AGGREGATE_WINDOW_MS).toBe(180_000);
    expect(ROOM_IDLE_SILENCE_MS).toBe(300_000);

    let nowMs = 10_000;
    const agg = new RoomInteractionAggregator({ nowMs: () => nowMs });

    agg.recordActivity(nowMs);
    agg.enqueue({
      interactionKind: 'prop_toggle',
      zone: 'desk',
      propId: 'desk_lamp',
      escalationLevel: 1,
      summary: '主人关了第 1 次台灯',
      deliveryMode: 'silent_remember',
    });

    nowMs += 30_000;
    agg.recordActivity(nowMs);
    agg.enqueue({
      interactionKind: 'prop_toggle',
      zone: 'desk',
      propId: 'desk_lamp',
      escalationLevel: 2,
      summary: '主人 60 秒内第 2 次关了台灯',
      deliveryMode: 'silent_remember',
    });

    // Not flushed yet at +30s
    expect(agg.drainReady(nowMs)).toEqual([]);

    // Past 3-minute window (+180s from first enqueue) -> drains 1 merged payload
    nowMs = 10_000 + INTERACTION_AGGREGATE_WINDOW_MS + 100;
    agg.recordActivity(nowMs);
    const flushed = agg.drainReady(nowMs);
    expect(flushed).toHaveLength(1);
    expect(flushed[0]!.count).toBe(2);
    expect(flushed[0]!.escalationLevel).toBe(2);
    expect(flushed[0]!.deliveryMode).toBe('silent_remember');
    expect(flushed[0]!.summary).toContain('第 2 次关了台灯');
  });

  it('silences all outbound reporting when user is inactive for >= 5 minutes (protects InstaBox idle sleep)', () => {
    let nowMs = 50_000;
    const agg = new RoomInteractionAggregator({ nowMs: () => nowMs });

    agg.recordActivity(nowMs);
    agg.enqueue({
      interactionKind: 'camera_reflex',
      zone: 'stage',
      escalationLevel: 0,
      summary: '主人一直在盯镜头看',
      deliveryMode: 'silent_remember',
    });

    // User leaves phone untouched for 5 minutes + 1s -> drainReady returns []
    nowMs += ROOM_IDLE_SILENCE_MS + 1_000;
    expect(agg.isUserIdleSilent(nowMs)).toBe(true);
    expect(agg.drainReady(nowMs)).toEqual([]);

    // User returns -> activity recorded -> resumes cleanly
    nowMs += 5_000;
    agg.recordActivity(nowMs);
    expect(agg.isUserIdleSilent(nowMs)).toBe(false);
    expect(agg.drainReady(nowMs)).toHaveLength(1);
  });

  it('flushes reply_in_room high-peak triggers immediately while active and preserves room-only upgrade', () => {
    const nowMs = 100_000;
    const agg = new RoomInteractionAggregator({ nowMs: () => nowMs });
    agg.recordActivity(nowMs);

    agg.enqueue({
      interactionKind: 'prop_toggle',
      zone: 'sofa',
      propId: 'desk_lamp',
      escalationLevel: 3,
      summary: '主人连续关掉台灯 3 次，Neeko 去沙发装死了',
      deliveryMode: 'reply_in_room',
    });

    const immediate = agg.drainReady(nowMs);
    expect(immediate).toHaveLength(1);
    expect(immediate[0]!.deliveryMode).toBe('reply_in_room');
    expect(immediate[0]!.escalationLevel).toBe(3);
  });
});
