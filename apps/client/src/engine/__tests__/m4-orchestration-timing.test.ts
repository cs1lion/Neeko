import { describe, expect, it } from 'vitest';
import { DefaultTurnInterruptBus } from '../../audio/turn-interrupt-bus.js';
import { VoiceAudioStitcher } from '../../audio/voice-audio-stitcher.js';
import {
  ChoreographyEngine,
  createInitialChoreographyFrameOutput,
} from '../choreography-engine.js';

const SAMPLE_RATE_HZ = 24_000;

function pcm(ms: number, value = 1000): Uint8Array {
  const samples = Math.round((ms * SAMPLE_RATE_HZ) / 1000);
  const arr = new Int16Array(samples);
  arr.fill(value);
  return new Uint8Array(arr.buffer);
}

describe('M4.1 segment start timing passthrough, real VRMA clip duration & anticipation', () => {
  it('passes { estDurationMs, actualDurationMs } from stitcher onSegmentStart and feeds real VRMA clipDurationsSec to SegmentDurationTracker', () => {
    const bus = new DefaultTurnInterruptBus(0);
    const engine = new ChoreographyEngine();
    engine.attachTurnBus(bus);
    // Real loaded VRMA duration for `wave.vrma` (not the old 1600/1800ms fallback).
    engine.setClipDuration('wave', 7.27);

    const starts: Array<{ estDurationMs: number | null; actualDurationMs: number | null }> = [];
    const ends: Array<{ turnId: number; segmentId: number }> = [];

    const stitcher = new VoiceAudioStitcher({
      enqueuePcm24: () => {},
      clearPlayback: () => {},
      turnBus: bus,
      onSegmentStart: (turnId, segmentId, timing) => {
        starts.push(timing);
        engine.onSegmentStart(turnId, segmentId, {
          ...(timing.estDurationMs !== null ? { estDurationMs: timing.estDurationMs } : {}),
          actualDurationMs: timing.actualDurationMs,
        });
      },
      onSegmentEnd: (turnId, segmentId) => {
        ends.push({ turnId, segmentId });
        engine.onSegmentEnd(turnId, segmentId);
      },
    });

    bus.resetSessionTurn(1);
    const bodyState = { posture: 'stand' as const, outfit: 'work' as const, lastInteractionSec: 0 };
    engine.queueDirectiveForSegment(
      {
        turnId: 1,
        source: 'llm',
        priority: 2,
        directive: { motion: 'wave', fitPolicy: 'fit_audio' },
        bodyState,
      },
      0,
    );
    stitcher.registerSegmentBoundary(1, 0, 0, 0, 2_000);
    stitcher.updateSegmentTiming(1, 0, 0, 2_100);
    stitcher.handleDownlinkTtsPcm(1, pcm(2_100));
    stitcher.advancePlaybackClock(1, 0);

    expect(starts).toEqual([{ estDurationMs: 2_000, actualDurationMs: 2_100 }]);
    const out = createInitialChoreographyFrameOutput();
    engine.step(0.016, 0.016, 'stand', 'work', out);
    expect(engine.getActiveSegmentTimeScale()).toBeGreaterThan(0);
    expect(engine.getActiveSegmentTimeScale()).toBeLessThanOrEqual(1.35);

    stitcher.advancePlaybackClock(1, 2_100);
    expect(ends).toEqual([{ turnId: 1, segmentId: 0 }]);
    engine.step(0.016, 0.032, 'stand', 'work', out);
    const snap = engine.getLastAlignmentSnapshot();
    expect(snap).not.toBeNull();
    expect(snap!.clipDurationMs).toBe(7_270);
    expect(snap!.actualDurationMs).toBe(2_100);
    expect(snap!.estDurationMs).toBe(2_000);
    stitcher.dispose();
  });

  it('applySegmentAnticipation gives micro gaze/head-ear motion + inhale Foley without stealing unreleased bone locks', () => {
    const engine = new ChoreographyEngine();
    const out = createInitialChoreographyFrameOutput();
    const bodyState = { posture: 'stand' as const, outfit: 'work' as const, lastInteractionSec: 0 };

    engine.applyDirective({
      turnId: 1,
      source: 'llm',
      priority: 2,
      directive: { motion: 'stretch' },
      bodyState,
    });
    engine.step(0.016, 0.016, 'stand', 'work', out);
    expect(out.motionSlot).toBe('stretch');
    const beforeClips = {
      torso: engine.getEmbodimentFrame().channels.torsoSpine.clip,
      left: engine.getEmbodimentFrame().channels.leftArm.clip,
      right: engine.getEmbodimentFrame().channels.rightArm.clip,
      head: engine.getEmbodimentFrame().channels.headGaze.clip,
    };
    expect(engine.getEmbodimentFrame().channels.torsoSpine.isExplicitLock).toBe(true);

    const anticipation = engine.applySegmentAnticipation(1, 1, 100);
    expect(anticipation).not.toBeNull();
    expect(anticipation!.accepted).toBe(true);
    expect(anticipation!.foleyCue).toBe('breath_inhale');
    expect(anticipation!.leadMs).toBe(100);

    engine.step(0.016, 0.032, 'stand', 'work', out);
    expect(out.anticipationActive).toBe(true);
    expect(out.anticipationFoley).toBe('breath_inhale');
    expect(out.anticipationGazeX).not.toBe(0);
    expect(out.anticipationHeadRollRad).not.toBe(0);
    expect(out.anticipationEarLiftRad).toBeGreaterThan(0);
    expect(out.anticipationProgress).toBeGreaterThan(0);
    // Prior segment's bone locks remain untouched.
    expect(out.motionSlot).toBe('stretch');
    expect(engine.getEmbodimentFrame().channels.torsoSpine.clip).toBe(beforeClips.torso);
    expect(engine.getEmbodimentFrame().channels.leftArm.clip).toBe(beforeClips.left);
    expect(engine.getEmbodimentFrame().channels.rightArm.clip).toBe(beforeClips.right);
    expect(engine.getEmbodimentFrame().channels.headGaze.clip).toBe(beforeClips.head);
    expect(engine.getEmbodimentFrame().channels.rightArm.isExplicitLock).toBe(true);

    engine.step(0.05, 0.082, 'stand', 'work', out);
    engine.step(0.05, 0.132, 'stand', 'work', out);
    engine.step(0.05, 0.182, 'stand', 'work', out);
    expect(out.anticipationActive).toBe(false);
    expect(out.anticipationFoley).toBeNull();
    expect(out.anticipationProgress).toBe(0);
    expect(out.motionSlot).toBe('stretch');

    // Stale turn anticipation is dropped.
    engine.applyDirective({
      turnId: 2,
      source: 'llm',
      priority: 2,
      directive: { mood: 'happy' },
      bodyState,
    });
    expect(engine.applySegmentAnticipation(1, 0, 100)).toBeNull();
  });

  it('clears anticipation on segment start and barge-in', () => {
    const engine = new ChoreographyEngine();
    const out = createInitialChoreographyFrameOutput();
    const bodyState = { posture: 'stand' as const, outfit: 'work' as const, lastInteractionSec: 0 };
    engine.applySegmentAnticipation(0, 0, 100);
    engine.step(0.016, 0.016, 'stand', 'work', out);
    expect(out.anticipationActive).toBe(true);

    engine.onBargeIn(1);
    engine.step(0.016, 0.032, 'stand', 'work', out);
    expect(out.anticipationActive).toBe(false);
    expect(out.anticipationFoley).toBeNull();

    engine.queueDirectiveForSegment(
      { turnId: 1, source: 'llm', priority: 2, directive: { mood: 'happy' }, bodyState },
      0,
    );
    engine.applySegmentAnticipation(1, 0, 100);
    engine.onSegmentStart(1, 0);
    engine.step(0.016, 0.048, 'stand', 'work', out);
    expect(out.anticipationActive).toBe(false);
  });

  it('uses real clip duration for upper-arm motion slots and falls back without hardcoded 1600/1800ms', () => {
    const engine = new ChoreographyEngine();
    engine.setClipDuration('adjust_glasses', 2.2);
    const out = createInitialChoreographyFrameOutput();
    const bodyState = { posture: 'stand' as const, outfit: 'work' as const, lastInteractionSec: 0 };
    engine.queueDirectiveForSegment(
      {
        turnId: 1,
        source: 'llm',
        priority: 2,
        directive: { rightArm: 'adjust_glasses', fitPolicy: 'fit_audio' },
        bodyState,
      },
      0,
    );
    engine.onSegmentStart(1, 0, { estDurationMs: 2_000, actualDurationMs: 2_100 });
    engine.step(0.05, 0.05, 'stand', 'work', out);
    const snap = engine.getActiveSegmentTimeScale();
    expect(snap).toBeGreaterThanOrEqual(0.85);
    expect(snap).toBeLessThanOrEqual(1.35);
    engine.onSegmentEnd(1, 0);
    expect(engine.getLastAlignmentSnapshot()?.clipDurationMs).toBe(2_200);
  });
});
