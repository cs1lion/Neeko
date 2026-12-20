import { createInitialEmotionState, emotionToAvatarHint } from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import { AvatarRuntime } from '../avatar-runtime.js';
import { createSeededRng } from '../math.js';
import { DEFAULT_LOOK_TUNING, type AvatarRuntimeInputs } from '../types.js';

function createBaseInputs(autonomousRoam: boolean): AvatarRuntimeInputs {
  const emotion = createInitialEmotionState('2026-01-01T12:00:00.000Z');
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
    autonomousRoam,
  };
}

describe('AvatarRuntime room guidance & roam lock', () => {
  it('smoothly guides Neeko to a requested room zone and arrives via Dijkstra waypoints', () => {
    const runtime = new AvatarRuntime({ rng: createSeededRng(42) });
    const inputs = createBaseInputs(false);

    runtime.guideToZone('sofa');
    for (let i = 0; i < 240; i += 1) {
      runtime.step(1 / 30, inputs);
    }

    expect(runtime.frame.activity.activeZone).toBe('sofa');
    expect(runtime.frame.locomotion.zone).toBe('sofa');
    expect(runtime.frame.locomotion.posture).toBe('sit');
  });

  it('keeps Neeko anchored in the chosen window zone when autonomousRoam is paused', () => {
    const runtime = new AvatarRuntime({ rng: createSeededRng(7) });
    const inputs = createBaseInputs(false);

    runtime.guideToZone('window');
    for (let i = 0; i < 240; i += 1) {
      runtime.step(1 / 30, inputs);
    }
    expect(runtime.frame.locomotion.zone).toBe('window');

    // Advance 90 simulated seconds while autonomousRoam is false: must stay at window
    for (let i = 0; i < 1800; i += 1) {
      runtime.step(0.05, inputs);
    }
    expect(runtime.frame.locomotion.zone).toBe('window');
    expect(runtime.frame.activity.activeZone).toBe('window');
  });
});
