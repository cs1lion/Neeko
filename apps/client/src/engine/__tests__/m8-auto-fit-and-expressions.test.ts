import { SAFE_TIME_WARP_MAX, SAFE_TIME_WARP_MIN } from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import {
  ChoreographyEngine,
  createInitialChoreographyFrameOutput,
} from '../choreography-engine.js';
import { computeSegmentTimeWarp, SegmentDurationTracker } from '../duration-aligner.js';

describe('M8.2 deterministic Auto-Fit solver & 7 new expressions', () => {
  it('resolves fit="auto" across all 4 physical branches deterministically', () => {
    // 1. Looping clip -> `hold` at 1.0x regardless of ratio
    const loopPlan = computeSegmentTimeWarp(2000, 5000, 'auto', { isLoop: true });
    expect(loopPlan.fitPolicy).toBe('hold');
    expect(loopPlan.timeScale).toBe(1);
    expect(loopPlan.holdActive).toBe(true);
    expect(loopPlan.releaseAtMs).toBe(4840);

    // 2. Non-looping in-range clip (0.85 <= r <= 1.35) -> `fit_audio`
    const inRangePlan = computeSegmentTimeWarp(2400, 2000, 'auto', { isLoop: false });
    expect(inRangePlan.fitPolicy).toBe('fit_audio');
    expect(inRangePlan.timeScale).toBe(1.2);
    expect(inRangePlan.timeScale).toBeGreaterThanOrEqual(SAFE_TIME_WARP_MIN);
    expect(inRangePlan.timeScale).toBeLessThanOrEqual(SAFE_TIME_WARP_MAX);

    // 3. Non-looping short clip (r < 0.85) -> `hold` at 0.85x with co-speech beat hold
    const shortClipPlan = computeSegmentTimeWarp(1000, 3000, 'auto', { isLoop: false });
    expect(shortClipPlan.fitPolicy).toBe('hold');
    expect(shortClipPlan.timeScale).toBe(SAFE_TIME_WARP_MIN);
    expect(shortClipPlan.holdActive).toBe(true);
    expect(shortClipPlan.releaseAtMs).toBe(2840);

    // 4. Non-looping long clip (r > 1.35, e.g. 7.27s wave on 1.8s audio) -> `oneshot` at 1.0x
    const longClipPlan = computeSegmentTimeWarp(7270, 1800, 'auto', { isLoop: false });
    expect(longClipPlan.fitPolicy).toBe('oneshot');
    expect(longClipPlan.timeScale).toBe(1);
    expect(longClipPlan.holdActive).toBe(false);
    expect(longClipPlan.releaseAtMs).toBe(1920);
  });

  it('SegmentDurationTracker defaults to auto and updates resolved policy when actualDurationMs arrives', () => {
    const tracker = new SegmentDurationTracker();
    // Initially estimated at 2000ms for 2200ms clip (r = 1.1 -> fit_audio)
    const initial = tracker.startSegment({
      turnId: 1,
      segmentId: 0,
      clipDurationMs: 2200,
      estDurationMs: 2000,
      isLoop: false,
    });
    expect(initial.fitPolicy).toBe('fit_audio');
    expect(initial.timeScale).toBe(1.1);

    // Actual TTS turns out much shorter (1000ms -> r = 2.2 > 1.35) -> switches to oneshot @ 1.0x
    const updated = tracker.updateActualDuration(1, 0, 1000);
    expect(updated).not.toBeNull();
    expect(updated!.fitPolicy).toBe('oneshot');
    expect(updated!.timeScale).toBe(1);
    expect(tracker.getActiveSnapshot()?.fitPolicy).toBe('oneshot');
  });

  it('ChoreographyEngine uses MOTION_SLOT_METADATA.loop for auto-fit and drives all 7 new expressions', () => {
    const engine = new ChoreographyEngine();
    engine.setClipDuration('hands_on_hips', 6.0);
    engine.setClipDuration('wave', 7.27);
    const bodyState = { posture: 'stand' as const, outfit: 'work' as const, lastInteractionSec: 0 };

    // Looping clip (`hands_on_hips`, 6000ms) on 8000ms audio with omitted fitPolicy -> auto resolves to `hold` @ 1.0x
    engine.queueDirectiveForSegment(
      {
        turnId: 1,
        source: 'llm',
        priority: 2,
        directive: { motion: 'hands_on_hips' },
        bodyState,
      },
      0,
    );
    engine.onSegmentStart(1, 0, { estDurationMs: 8000, actualDurationMs: 8000 });
    expect(engine.getActiveSegmentTimeScale()).toBe(1);
    expect(engine.isSegmentHoldActive()).toBe(true);
    engine.onSegmentEnd(1, 0);

    // Non-looping long clip (`wave`, 7270ms) on 1800ms audio -> auto resolves to `oneshot` @ 1.0x
    engine.queueDirectiveForSegment(
      {
        turnId: 1,
        source: 'llm',
        priority: 2,
        directive: { motion: 'wave' },
        bodyState,
      },
      1,
    );
    engine.onSegmentStart(1, 1, { estDurationMs: 1800, actualDurationMs: 1800 });
    expect(engine.getActiveSegmentTimeScale()).toBe(1);
    expect(engine.isSegmentHoldActive()).toBe(false);
    engine.onSegmentEnd(1, 1);

    // Exercise all 7 new v2.4.0 expressions through ChoreographyEngine
    const out = createInitialChoreographyFrameOutput();
    const newMoods = ['CatSmile', 'WinkTongue', 'TongueOut'] as const;
    for (const mood of newMoods) {
      engine.applyDirective({
        turnId: 2,
        source: 'llm',
        priority: 2,
        directive: { mood },
        bodyState,
      });
      engine.step(0.016, 0.016, 'stand', 'work', out);
      expect(out.expressionOverrides[mood]).toBeGreaterThan(0.7);
    }

    const newEyes = ['EyeDilate', 'EyeShrink', 'EyeSquint', 'EyeCross'] as const;
    for (const eye of newEyes) {
      engine.applyDirective({
        turnId: 3,
        source: 'llm',
        priority: 2,
        directive: { eye },
        bodyState,
      });
      engine.step(0.016, 0.032, 'stand', 'work', out);
      expect(out.expressionOverrides[eye]).toBeGreaterThan(0.7);
    }
  });
});
