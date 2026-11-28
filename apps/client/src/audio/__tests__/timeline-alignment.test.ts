import { describe, expect, it, vi } from 'vitest';
import { createInitialEmotionState, emotionToAvatarHint } from '@neeko/protocol';
import { createSceneBridge } from '../../scene/scene-bridge.js';
import { DefaultTurnInterruptBus } from '../turn-interrupt-bus.js';
import { VoiceAudioStitcher } from '../voice-audio-stitcher.js';
import {
  createInitialChoreographyFrameOutput,
  type ApplyDirectiveInput,
} from '../../engine/choreography-engine.js';

const SAMPLE_RATE_HZ = 24_000;
const BYTES_PER_MS = (SAMPLE_RATE_HZ * 2) / 1000; // 48 bytes per ms of PCM16 mono

function pcm(ms: number, value = 1000): Uint8Array {
  const samples = Math.round((ms * SAMPLE_RATE_HZ) / 1000);
  const arr = new Int16Array(samples);
  arr.fill(value);
  return new Uint8Array(arr.buffer);
}

/** Integration rig: real TurnInterruptBus + VoiceAudioStitcher + ChoreographyEngine. */
function createRig(options: { withFiller?: boolean } = {}) {
  const bus = new DefaultTurnInterruptBus(0);
  const onSegmentStart = vi.fn<(turnId: number, segmentId: number) => void>();
  const enqueued: Array<{ turnId: number; bytes: number }> = [];
  let choreo: { onSegmentStart: (turnId: number, segmentId: number) => unknown } | null = null;

  const stitcher = new VoiceAudioStitcher({
    manifestUrl: '/audio/fillers/manifest.json',
    enqueuePcm24: (turnId, bytes) => enqueued.push({ turnId, bytes: bytes.byteLength }),
    clearPlayback: () => {},
    turnBus: bus,
    // Same wiring App.tsx performs: playback clock drives the choreography cue flush.
    onSegmentStart: (turnId, segmentId) => {
      onSegmentStart(turnId, segmentId);
      choreo?.onSegmentStart(turnId, segmentId);
    },
  });

  const emotion = createInitialEmotionState('2026-11-28T10:00:00.000Z');
  const bridge = createSceneBridge(emotionToAvatarHint(emotion), emotion.current.arousal);
  const choreography = bridge.runtime.choreography;
  choreo = choreography;
  const detach = choreography.attachTurnBus(bus);

  const makeCue = (
    turnId: number,
    mood: string,
    priority: 1 | 2 = 2,
  ): ApplyDirectiveInput => ({
    turnId,
    source: 'llm',
    priority,
    directive: { mood },
    bodyState: { posture: 'stand', outfit: 'work', lastInteractionSec: 0 },
  });

  bus.resetSessionTurn(1);

  return { bus, stitcher, choreography, onSegmentStart, enqueued, makeCue, detach };
}

/** Simulates the TTS path: register boundary, feed PCM, advance the speaker clock. */
function feedSegment(
  rig: ReturnType<typeof createRig>,
  opts: {
    segmentId: number;
    startByte: number;
    estStartMs: number;
    pcmMs: number;
    playFromMs: number;
    playToMs: number;
  },
): void {
  rig.stitcher.registerSegmentBoundary(1, opts.segmentId, opts.startByte, opts.estStartMs);
  rig.stitcher.handleDownlinkTtsPcm(1, pcm(opts.pcmMs));
  // Worklet reports every 200ms; walk it so due triggers fire between ticks.
  for (let t = Math.ceil(opts.playFromMs / 200) * 200; t <= opts.playToMs; t += 200) {
    rig.stitcher.advancePlaybackClock(1, t);
  }
}

describe('timeline-aligned emotion cues (#31 integration)', () => {
  it('does NOT apply a queued mood before its segment audio starts playing (no more 先变脸后出声)', () => {
    const rig = createRig();
    rig.choreography.queueDirectiveForSegment(rig.makeCue(1, 'happy'), 0);

    // No audio yet: engine must still be on its baseline, not happy.
    rig.stitcher.advancePlaybackClock(1, 0);
    rig.stitcher.advancePlaybackClock(1, 300);
    expect(rig.choreography.getActiveSource()).toBeNull();
    expect(rig.onSegmentStart).not.toHaveBeenCalled();

    // First TTS PCM arrives and the speaker clock starts: cue fires at playback start.
    rig.stitcher.registerSegmentBoundary(1, 0, 0, 0);
    rig.stitcher.handleDownlinkTtsPcm(1, pcm(400));
    expect(rig.onSegmentStart).toHaveBeenCalledWith(1, 0);
    expect(rig.choreography.getActiveSource()).toBe('llm');

    // Runtime actually applied the happy mood.
    const out = createInitialChoreographyFrameOutput();
    rig.choreography.step(0.016, 1, 'stand', 'work', out);
    expect(out.expressionOverrides.happy).toBeGreaterThan(0.3);
  });

  it('fires segment 1 exactly when its audio position is reached, not at cue arrival (two-sentence mood swing)', () => {
    const rig = createRig();
    // Segment 0: 1s of audio. Segment 1 starts at byte 48000 (=1000ms into TTS stream).
    rig.stitcher.registerSegmentBoundary(1, 0, 0, 0);
    rig.stitcher.registerSegmentBoundary(1, 1, 48_000, 1000);

    rig.choreography.queueDirectiveForSegment(rig.makeCue(1, 'relaxed'), 0);
    rig.choreography.queueDirectiveForSegment(rig.makeCue(1, 'surprised'), 1);

    rig.stitcher.handleDownlinkTtsPcm(1, pcm(1000)); // seg 0 audio
    rig.stitcher.advancePlaybackClock(1, 0);
    expect(rig.onSegmentStart).toHaveBeenCalledTimes(1);
    expect(rig.onSegmentStart).toHaveBeenLastCalledWith(1, 0);

    // Halfway through segment 0: only seg 0 fired.
    rig.stitcher.advancePlaybackClock(1, 500);
    expect(rig.onSegmentStart).toHaveBeenCalledTimes(1);

    // Segment 1 audio is queued AFTER its boundary byte exists (vendor streamed it),
    // then the clock crosses 1000ms: only now does the surprised cue apply.
    rig.stitcher.handleDownlinkTtsPcm(1, pcm(800));
    rig.stitcher.advancePlaybackClock(1, 1000);
    expect(rig.onSegmentStart).toHaveBeenCalledTimes(2);
    expect(rig.onSegmentStart).toHaveBeenLastCalledWith(1, 1);
    expect(rig.choreography.getActiveSource()).toBe('llm');
  });

  it('drops cached future-segment cues on barge-in and never fires them afterwards', () => {
    const rig = createRig();
    rig.stitcher.registerSegmentBoundary(1, 0, 0, 0);
    rig.stitcher.registerSegmentBoundary(1, 1, 48_000, 1000);
    rig.choreography.queueDirectiveForSegment(rig.makeCue(1, 'happy'), 0);
    rig.choreography.queueDirectiveForSegment(rig.makeCue(1, 'surprised'), 1);

    rig.stitcher.handleDownlinkTtsPcm(1, pcm(1000));
    rig.stitcher.advancePlaybackClock(1, 300); // seg 0 fired, seg 1 still queued
    expect(rig.choreography.getPendingSegmentCueCount()).toBe(1);

    // User interrupts mid-sentence.
    rig.bus.abortCurrentTurn('barge_in');

    // Late worklet progress and a stray segment start must not resurrect the cue.
    rig.stitcher.advancePlaybackClock(1, 1200);
    rig.choreography.onSegmentStart(1, 1);
    expect(rig.onSegmentStart).toHaveBeenCalledTimes(1); // stitcher side sealed
    expect(rig.choreography.getPendingSegmentCueCount()).toBe(0);
    // The interrupted turn's mood must not be applied.
    expect(rig.choreography.getActiveSource()).toBeNull();
  });

  it('applies a cue immediately when it arrives after its segment already started', () => {
    const rig = createRig();
    rig.stitcher.registerSegmentBoundary(1, 0, 0, 0);
    rig.stitcher.handleDownlinkTtsPcm(1, pcm(300));
    rig.stitcher.advancePlaybackClock(1, 0);
    expect(rig.onSegmentStart).toHaveBeenCalledWith(1, 0);

    // Directive arrives late (network jitter) — must not be dropped.
    const result = rig.choreography.queueDirectiveForSegment(rig.makeCue(1, 'happy'), 0);
    expect(result.accepted).toBe(true);
    expect(result.clientGuardFlags).not.toContain('segment_cue_queued');
    expect(rig.choreography.getActiveSource()).toBe('llm');
  });

  it('accounts for filler + breath lead-in so segment 0 fires after the filler finishes, not during it', () => {
    const rig = createRig();
    // Filler plays first (600ms), breath pause 180ms, then TTS starts.
    rig.bus.advanceTurn(1);
    rig.stitcher.handleFiller({
      turnId: 1,
      fillerId: 'confirm_01',
      audioUrl: '/audio/fillers/confirm_01.pcm',
    });
    rig.stitcher.registerSegmentBoundary(1, 0, 0, 0);

    // Simulate filler PCM queued while fetch resolves (network mocked inline).
    rig.stitcher.handleDownlinkTtsPcm(1, pcm(600));
    rig.stitcher.advancePlaybackClock(1, 0);
    rig.stitcher.advancePlaybackClock(1, 400);

    // Segment 0 must not fire while the filler is still playing (before 780ms).
    expect(rig.onSegmentStart).not.toHaveBeenCalledWith(1, 0);
  });

  it('resets segment clocks on session reset so a new turn starts from byte 0', () => {
    const rig = createRig();
    rig.stitcher.registerSegmentBoundary(1, 0, 0, 0);
    rig.stitcher.handleDownlinkTtsPcm(1, pcm(500));
    rig.stitcher.advancePlaybackClock(1, 500);

    // Fresh session: new activeTurnId resets the byte timeline.
    rig.bus.resetSessionTurn(1);
    rig.stitcher.registerSegmentBoundary(2, 0, 0, 0);
    expect(rig.stitcher.getPendingSegmentCount()).toBe(1);
    rig.stitcher.handleDownlinkTtsPcm(2, pcm(200));
    rig.stitcher.advancePlaybackClock(2, 0);
    expect(rig.onSegmentStart).toHaveBeenCalledWith(2, 0);
  });
});
