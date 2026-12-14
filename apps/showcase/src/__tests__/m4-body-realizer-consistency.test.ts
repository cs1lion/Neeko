import {
  clampSomaticBiasProfile,
  createInitialEmotionState,
  emotionToAvatarHint,
  guardPerformanceCue,
  type PerformanceCue,
  type SomaticBiasProfile,
  type VoiceBodyState,
} from '@neeko/protocol';
import { VrmBodyRealizer, createSceneBridge } from '@neeko/client';
import { describe, expect, it } from 'vitest';
import {
  Live2DBodyRealizer,
  type Live2DBodyTarget,
} from '../adapters/live2d-body-realizer.js';
import type { ExpressionId, GestureId, RigParameters } from '../live2d/engine/types';
import type { LipSyncSample } from '../live2d/live/audio-lipsync';

class FakeLive2DTarget implements Live2DBodyTarget {
  public readonly expressions: ExpressionId[] = [];
  public readonly gestures: GestureId[] = [];
  public readonly params = new Map<string, unknown>();
  public readonly lipSamples: LipSyncSample[] = [];

  public setExpression(expr: ExpressionId): void {
    this.expressions.push(expr);
  }

  public triggerGesture(gesture: GestureId): void {
    this.gestures.push(gesture);
  }

  public setParamOverride<K extends keyof RigParameters>(
    key: K,
    value: RigParameters[K] | undefined,
  ): void {
    this.params.set(key, value);
  }

  public pushLipSync(sample: LipSyncSample): void {
    this.lipSamples.push(sample);
  }
}

const BODY: VoiceBodyState = { posture: 'stand', outfit: 'work', lastInteractionSec: 0 };

describe('M4.4 BodyRealizer multi-body convergence', () => {
  it('feeds the exact same PerformanceCue to VRM and Live2D with consistent mood/gaze/gesture/Foley', () => {
    const guarded = guardPerformanceCue(
      {
        mood: 'happy',
        gaze: 'avoid',
        gesture: 'wave',
        foleyCategory: 'emotion_giggle',
        fitPolicy: 'fit_audio',
        anticipationMs: 100,
      },
      { source: 'im_stage_b' },
    );
    expect(guarded.cue).not.toBeNull();
    const cue = guarded.cue as PerformanceCue;

    // 3D VRM body realizer through the real SceneBridge + ChoreographyEngine.
    const emotion = createInitialEmotionState('2026-12-14T12:00:00.000Z');
    const bridge = createSceneBridge(emotionToAvatarHint(emotion), 0.3);
    const vrmFoley: string[] = [];
    const vrmOutcomes: Array<{ accepted: boolean; source: string }> = [];
    const vrm = new VrmBodyRealizer({
      bridge,
      getTurnId: () => 1,
      getBodyState: () => BODY,
      onFoley: (category) => vrmFoley.push(category),
      onCueApplied: (outcome) =>
        vrmOutcomes.push({ accepted: outcome.accepted, source: outcome.source }),
      markActivity: () => {},
    });
    vrm.applyPerformanceCue(cue);
    expect(vrmFoley).toEqual(['emotion_giggle']);
    expect(vrmOutcomes.at(-1)).toEqual({ accepted: true, source: 'im_stage_b' });
    expect(bridge.inputs.command.gesture).toBe('wave');

    // 2D Live2D body realizer consuming the identical cue object.
    const target = new FakeLive2DTarget();
    const live2dFoley: string[] = [];
    const live2d = new Live2DBodyRealizer({
      target,
      onFoley: (category) => live2dFoley.push(category),
    });
    live2d.applyPerformanceCue(cue, { turnId: 1, source: 'llm' });
    expect(live2d.getLastPerformanceCue()).toBe(cue);
    expect(target.expressions).toEqual(['happy']);
    expect(target.gestures).toEqual(['tailSwish']);
    expect(target.params.get('angleX')).toBe(-18);
    expect(target.params.get('eyeBallX')).toBe(-0.65);
    expect(live2dFoley).toEqual(vrmFoley);
  });

  it('clamps SomaticBiasProfile to the [-1,1] physical envelope for both bodies', () => {
    const rawBias = {
      gazeDwellBias: 5,
      closenessBias: -3,
      blushSensitivity: 0.4,
      smileBaseline: Number.NaN,
      gestureTempoBias: -0.25,
      voiceSoftnessBias: 2,
    } as unknown as SomaticBiasProfile;
    const expected = clampSomaticBiasProfile(rawBias);
    expect(expected).toEqual({
      gazeDwellBias: 1,
      closenessBias: -1,
      blushSensitivity: 0.4,
      smileBaseline: 0,
      gestureTempoBias: -0.25,
      voiceSoftnessBias: 1,
    });

    const emotion = createInitialEmotionState('2026-12-14T12:00:00.000Z');
    const bridge = createSceneBridge(emotionToAvatarHint(emotion), 0.3);
    const vrm = new VrmBodyRealizer({
      bridge,
      getBodyState: () => BODY,
      markActivity: () => {},
    });
    vrm.applySomaticBias(rawBias);
    expect(bridge.inputs.somaticBias).toEqual(expected);

    const target = new FakeLive2DTarget();
    const observed: SomaticBiasProfile[] = [];
    const live2d = new Live2DBodyRealizer({
      target,
      onSomaticBias: (bias) => observed.push(bias),
    });
    live2d.applySomaticBias(rawBias);
    expect(live2d.getSomaticBias()).toEqual(expected);
    expect(observed).toEqual([expected]);
  });

  it('shares LipSyncSample reverse translation between VRM and Live2D and clears cleanly', () => {
    const emotion = createInitialEmotionState('2026-12-14T12:00:00.000Z');
    const bridge = createSceneBridge(emotionToAvatarHint(emotion), 0.3);
    const vrm = new VrmBodyRealizer({
      bridge,
      getBodyState: () => BODY,
      markActivity: () => {},
    });
    const target = new FakeLive2DTarget();
    const live2d = new Live2DBodyRealizer({ target });

    const sample = {
      active: true,
      amplitude: 0.72,
      viseme: 'aa' as const,
      weights: { aa: 0.6, ih: 0.1, ou: 0.1, ee: 0.1, oh: 0.1 },
    };
    vrm.applyLipSync(sample);
    live2d.applyLipSync(sample);

    expect(bridge.inputs.micActive).toBe(true);
    expect(bridge.inputs.micAmplitude).toBeCloseTo(0.72, 5);
    expect(bridge.inputs.micWeights?.aa).toBeCloseTo(0.6, 5);
    expect(target.lipSamples).toHaveLength(1);
    expect(target.lipSamples[0]?.speaking).toBe(true);
    expect(target.lipSamples[0]?.mouthOpenY).toBeCloseTo(0.72, 5);
    expect(target.lipSamples[0]?.vowels.a).toBeCloseTo(0.6, 5);

    vrm.applyLipSync(null);
    live2d.applyLipSync(null);
    expect(bridge.inputs.micActive).toBe(false);
    expect(bridge.inputs.micAmplitude).toBe(0);
    expect(target.lipSamples).toHaveLength(2);
    expect(target.lipSamples[1]?.speaking).toBe(false);
  });
});
