import { describe, expect, it } from 'vitest';
import {
  createInitialEmotionState,
  decayMood,
  emotionToAvatarHint,
  evaluateEmotionMoment,
} from '@neeko/protocol';
import { AvatarRuntime } from '../avatar-runtime.js';
import { BlinkEngine } from '../blink-engine.js';
import { clampDt, createSeededRng, MAX_DT_SECONDS, SpringScalar } from '../math.js';
import { getMomentPresetMeta, MOMENT_PRESETS } from '../moment-presets.js';
import { DEFAULT_LOOK_TUNING, type AvatarRuntimeInputs } from '../types.js';

function makeInputs(overrides: Partial<AvatarRuntimeInputs> = {}): AvatarRuntimeInputs {
  const emotion = createInitialEmotionState('2026-11-22T12:00:00.000Z');
  return {
    command: emotionToAvatarHint(emotion),
    arousal: emotion.current.arousal,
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

describe('SpringScalar & dt clamping', () => {
  it('clamps invalid and oversized dt values to MAX_DT_SECONDS (50ms)', () => {
    expect(clampDt(-1)).toBe(0);
    expect(clampDt(Number.NaN)).toBe(0);
    expect(clampDt(Number.POSITIVE_INFINITY)).toBe(0);
    expect(clampDt(0.016)).toBeCloseTo(0.016, 6);
    expect(clampDt(12.5)).toBe(MAX_DT_SECONDS);
  });

  it('converges smoothly across underdamped, critically damped, and overdamped springs without exploding', () => {
    for (const zeta of [0.75, 1.0, 1.4]) {
      const spring = new SpringScalar(0);
      for (let i = 0; i < 120; i++) {
        const v = spring.step(1, 1 / 60, 14, zeta);
        expect(Number.isFinite(v)).toBe(true);
        expect(v).toBeGreaterThan(-0.2);
        expect(v).toBeLessThan(1.25);
      }
      expect(spring.value).toBeCloseTo(1, 2);
      expect(spring.isSettled(1, 0.01)).toBe(true);
    }
  });
});

describe('BlinkEngine determinism', () => {
  it('produces identical Poisson blink timelines for identical PRNG seeds and stays bounded in [0, 1]', () => {
    const a = new BlinkEngine(createSeededRng(1337));
    const b = new BlinkEngine(createSeededRng(1337));

    let observedBlinkPeak = 0;
    let blinkTransitions = 0;
    let prevClosed = false;

    for (let i = 0; i < 60 * 20; i++) {
      const wa = a.step(1 / 60, 0);
      const wb = b.step(1 / 60, 0);
      expect(wa).toBe(wb);
      expect(wa).toBeGreaterThanOrEqual(0);
      expect(wa).toBeLessThanOrEqual(1);
      if (wa > observedBlinkPeak) observedBlinkPeak = wa;
      const closed = wa > 0.7;
      if (closed && !prevClosed) blinkTransitions += 1;
      prevClosed = closed;
    }

    expect(observedBlinkPeak).toBeGreaterThan(0.9);
    expect(blinkTransitions).toBeGreaterThanOrEqual(2);
    expect(blinkTransitions).toBeLessThanOrEqual(14);
  });
});

describe('AvatarRuntime end-to-end integration with @neeko/protocol', () => {
  it('reuses a single pre-allocated frame object across steps and stays stable after huge background dt', () => {
    const runtime = new AvatarRuntime({ rng: createSeededRng(42) });
    const inputs = makeInputs();

    const firstRef = runtime.step(1 / 60, inputs);
    const secondRef = runtime.step(10.0, inputs); // simulated 10s background pause

    expect(secondRef).toBe(firstRef);
    expect(secondRef.elapsedSec).toBeCloseTo(1 / 60 + MAX_DT_SECONDS, 6);

    for (const val of Object.values(secondRef.expressions)) {
      expect(Number.isFinite(val)).toBe(true);
      expect(val).toBeGreaterThanOrEqual(0);
      expect(val).toBeLessThanOrEqual(1);
    }
  });

  it('reacts to all 4 protocol Emotion Moments and decays cleanly back toward baseline', () => {
    const baseIso = '2026-11-22T17:00:00.000Z';
    const initial = createInitialEmotionState(baseIso);

    for (const preset of MOMENT_PRESETS) {
      const runtime = new AvatarRuntime({ rng: createSeededRng(99) });
      const nextEmotion = evaluateEmotionMoment(initial, preset.buildSignal(baseIso));
      expect(nextEmotion.activeMoment?.type).toBe(preset.type);

      const cmd = emotionToAvatarHint(nextEmotion);
      runtime.triggerMomentLipSyncBurst(preset.lipSyncBurstSec);

      const inputs = makeInputs({ command: cmd, arousal: nextEmotion.current.arousal });
      for (let i = 0; i < 60; i++) {
        runtime.step(1 / 60, inputs);
      }

      expect(runtime.frame.activeLipSyncSource).toBe('moment');
      expect(runtime.frame.wantsHighFps).toBe(true);

      if (preset.type === 'milestone_celebration') {
        expect(runtime.frame.expressions.happy).toBeGreaterThan(0.7);
      } else if (preset.type === 'caught_bluffing') {
        expect(runtime.frame.expressions.blush).toBeGreaterThan(0.45);
        expect(runtime.frame.gaze.headYaw).toBeGreaterThan(0.1);
      } else if (preset.type === 'long_time_no_see') {
        expect(runtime.frame.expressions.pout).toBeGreaterThan(0.5);
        expect(runtime.frame.gaze.headYaw).toBeLessThan(-0.08);
      } else if (preset.type === 'late_night_coding') {
        expect(runtime.frame.expressions.relaxed).toBeGreaterThan(0.35);
      }

      // Fast-forward decay beyond moment expiration
      const decayed = decayMood(nextEmotion, 120);
      expect(decayed.activeMoment).toBeNull();
    }
  });

  it('shows tsundere gaze resistance when dragging finger during avoid gaze mode', () => {
    const baseIso = '2026-11-22T17:00:00.000Z';
    const initial = createInitialEmotionState(baseIso);
    const bluffPreset = getMomentPresetMeta('caught_bluffing');
    const bluffState = evaluateEmotionMoment(initial, bluffPreset.buildSignal(baseIso));
    const bluffCmd = emotionToAvatarHint(bluffState);
    expect(bluffCmd.gazeTarget.mode).toBe('avoid');
    expect(bluffCmd.gazeTarget.x).toBeGreaterThan(0);

    const avoidRuntime = new AvatarRuntime({ rng: createSeededRng(7) });
    const cameraRuntime = new AvatarRuntime({ rng: createSeededRng(7) });
    const cameraCmd = emotionToAvatarHint(initial);

    // Drag hard to the opposite side (-1)
    for (let i = 0; i < 60; i++) {
      avoidRuntime.step(
        1 / 60,
        makeInputs({ command: bluffCmd, touchDragActive: true, touchX: -1, touchY: 0 }),
      );
      cameraRuntime.step(
        1 / 60,
        makeInputs({ command: cameraCmd, touchDragActive: true, touchX: -1, touchY: 0 }),
      );
    }

    // In camera mode, head turns strongly toward -1; in avoid mode, head resists and stays mostly averted (+)
    expect(cameraRuntime.frame.gaze.headYaw).toBeLessThan(-0.22);
    expect(avoidRuntime.frame.gaze.headYaw).toBeGreaterThan(0);
  });

  it('triggers blush pulse and blink on head poke', () => {
    const runtime = new AvatarRuntime({ rng: createSeededRng(123) });
    const inputs = makeInputs();
    runtime.triggerPoke('head');
    runtime.step(1 / 60, inputs);

    expect(runtime.frame.pokeBlushPulse).toBeGreaterThan(0.8);
    expect(runtime.frame.expressions.blink).toBeGreaterThan(0);
    expect(runtime.frame.wantsHighFps).toBe(true);
  });
});
