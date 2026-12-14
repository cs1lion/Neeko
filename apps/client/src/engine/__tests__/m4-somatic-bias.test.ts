import { createInitialEmotionState, emotionToAvatarHint } from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import { AvatarRuntime } from '../avatar-runtime.js';
import {
  CAMERA_CLOSEUP_GUARD_RADIUS_MAX_M,
  CAMERA_CLOSEUP_GUARD_RADIUS_MIN_M,
  CAMERA_HOME_CLOSEUP_GUARD_RADIUS_M,
  CameraAwarenessEngine,
  resolveCloseupGuardRadiusM,
} from '../camera-awareness.js';
import { createZeroExpressionStateMap } from '../expression-mapper.js';
import {
  createInitialFacialMicroLifeFrameOutput,
  FacialMicroLifeEngine,
  type FacialMicroLifeStepInput,
} from '../facial-micro-life.js';
import { createSeededRng } from '../math.js';
import { DEFAULT_LOOK_TUNING, type AvatarRuntimeInputs } from '../types.js';

function makeMicroInput(overrides: Partial<FacialMicroLifeStepInput> = {}): FacialMicroLifeStepInput {
  return {
    dt: 0,
    breathingPhase: 0,
    eyePitch: 0,
    activeLipSyncSource: 'idle',
    lipSyncAmplitude: 0,
    mouseHoverActive: false,
    mouseX: 0,
    mouseY: 0,
    touchDragActive: false,
    isMoving: false,
    stageActive: false,
    cameraReflexActive: false,
    ...overrides,
  };
}

function makeInputs(overrides: Partial<AvatarRuntimeInputs> = {}): AvatarRuntimeInputs {
  const emotion = createInitialEmotionState('2026-12-14T12:00:00.000Z');
  return {
    command: {
      ...emotionToAvatarHint(emotion),
      expressions: {
        happy: 0,
        angry: 0,
        sad: 0,
        relaxed: 0,
        surprised: 0,
        neutral: 1,
      },
    },
    arousal: 0.25,
    lookTuning: { ...DEFAULT_LOOK_TUNING },
    touchDragActive: false,
    touchX: 0,
    touchY: 0,
    manualViseme: null,
    micActive: false,
    micAmplitude: 0,
    micViseme: 'aa',
    simulatedSpeechActive: false,
    ...overrides,
  };
}

describe('M4.4 SomaticBiasProfile physical envelope & habit drift', () => {
  it('clamps closeness bias into the 0.62m..0.94m closeup guard envelope', () => {
    expect(resolveCloseupGuardRadiusM(undefined)).toBe(CAMERA_HOME_CLOSEUP_GUARD_RADIUS_M);
    expect(resolveCloseupGuardRadiusM(Number.NaN)).toBe(CAMERA_HOME_CLOSEUP_GUARD_RADIUS_M);
    expect(resolveCloseupGuardRadiusM(100)).toBeCloseTo(0.64, 5);
    expect(resolveCloseupGuardRadiusM(-100)).toBeCloseTo(0.92, 5);
    expect(resolveCloseupGuardRadiusM(100)).toBeGreaterThanOrEqual(
      CAMERA_CLOSEUP_GUARD_RADIUS_MIN_M,
    );
    expect(resolveCloseupGuardRadiusM(-100)).toBeLessThanOrEqual(
      CAMERA_CLOSEUP_GUARD_RADIUS_MAX_M,
    );

    const base = {
      cameraPos: { x: 0, y: 0, z: 0.7 },
      avatarHeadPos: { x: 0, y: 0, z: 0 },
      avatarYaw: 0,
      cameraMode: 'auto' as const,
      touchDragActive: false,
      speakingActive: false,
      stageActive: false,
      callInviteActive: false,
    };
    const guardedWarm = new CameraAwarenessEngine();
    let warmReaction = null;
    for (let i = 0; i < 32; i += 1) {
      warmReaction = guardedWarm.step(0.05, { ...base, closenessBias: 1 }) ?? warmReaction;
    }
    expect(warmReaction).toBeNull();

    const guardedShy = new CameraAwarenessEngine();
    let shyReaction = null;
    for (let i = 0; i < 32; i += 1) {
      shyReaction = guardedShy.step(0.05, { ...base, closenessBias: -1 }) ?? shyReaction;
    }
    expect(shyReaction?.kind).toBe('closeup_intrude');
  });

  it('clamps smileBaseline and gently scales the facial micro-life warm baseline', () => {
    const renderBaseline = (smileBaseline: number) => {
      const engine = new FacialMicroLifeEngine(createSeededRng(123));
      const out = createInitialFacialMicroLifeFrameOutput();
      engine.step(makeMicroInput({ smileBaseline }), createZeroExpressionStateMap(), { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 }, out);
      return { relaxed: out.baselineRelaxed, happy: out.baselineHappy };
    };
    const low = renderBaseline(-1);
    const neutral = renderBaseline(0);
    const high = renderBaseline(1);
    expect(low.relaxed).toBeGreaterThan(0);
    expect(neutral.relaxed).toBeGreaterThan(low.relaxed);
    expect(high.relaxed).toBeGreaterThan(neutral.relaxed);
    expect(low.happy).toBeGreaterThan(0);
    expect(neutral.happy).toBeGreaterThan(low.happy);
    expect(high.happy).toBeGreaterThan(neutral.happy);
    expect(renderBaseline(100)).toEqual(high);
    expect(renderBaseline(-100)).toEqual(low);
    expect(renderBaseline(Number.NaN)).toEqual(neutral);
  });

  it('clamps extreme SomaticBias inputs in AvatarRuntime and modulates blush + speech softness without NaN', () => {
    const runBias = (
      bias: AvatarRuntimeInputs['somaticBias'],
      configure?: (runtime: AvatarRuntime) => void,
    ) => {
      const runtime = new AvatarRuntime({ rng: createSeededRng(77) });
      configure?.(runtime);
      const inputs = makeInputs({
        somaticBias: bias,
        micActive: true,
        micAmplitude: 0.8,
        micViseme: 'aa',
        micWeights: { aa: 0.8, ih: 0.25, ou: 0.05, ee: 0.1, oh: 0.05 },
      });
      let frame = runtime.frame;
      for (let i = 0; i < 6; i += 1) {
        frame = runtime.step(1 / 60, inputs);
      }
      for (const v of Object.values(frame.visemes)) {
        expect(Number.isFinite(v)).toBe(true);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
      expect(Number.isFinite(frame.lipSyncAmplitude)).toBe(true);
      return { frame, runtime };
    };

    const baseBias = {
      gazeDwellBias: 0,
      closenessBias: 0,
      blushSensitivity: 0,
      smileBaseline: 0,
      gestureTempoBias: 0,
      voiceSoftnessBias: 0,
    };
    const softHigh = runBias({
      ...baseBias,
      voiceSoftnessBias: 1,
    });
    const softLow = runBias({
      ...baseBias,
      voiceSoftnessBias: -1,
    });
    expect(softHigh.frame.lipSyncAmplitude).toBeGreaterThan(0);
    expect(softLow.frame.lipSyncAmplitude).toBeGreaterThan(softHigh.frame.lipSyncAmplitude);
    // Extreme values are hard-clamped to the same physical result as +1.
    const softExtreme = runBias({
      ...baseBias,
      voiceSoftnessBias: 99,
      smileBaseline: Number.NaN,
      blushSensitivity: -99,
    });
    expect(softExtreme.frame.lipSyncAmplitude).toBeCloseTo(softHigh.frame.lipSyncAmplitude, 5);

    const shyHigh = runBias(
      { ...baseBias, blushSensitivity: 1 },
      (runtime) => {
        runtime.setModelLacksNativeBlush(true);
        runtime.triggerPoke('head');
      },
    );
    const shyLow = runBias(
      { ...baseBias, blushSensitivity: -1 },
      (runtime) => {
        runtime.setModelLacksNativeBlush(true);
        runtime.triggerPoke('head');
      },
    );
    expect(shyHigh.frame.expressions.blush).toBeGreaterThan(shyLow.frame.expressions.blush);
  });
});
