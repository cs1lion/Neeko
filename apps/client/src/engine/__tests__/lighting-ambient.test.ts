import {
  createIdleAmbientState,
  createInitialEmotionState,
  emotionToAvatarHint,
  type RoomAmbientState,
} from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import { AvatarRuntime } from '../avatar-runtime.js';
import { LightingComposer, resolveBeijingTimePhase } from '../lighting-composer.js';
import { createSeededRng } from '../math.js';
import { createInitialComputedLighting } from '../lighting-composer.js';
import { DEFAULT_LOOK_TUNING, type AvatarRuntimeInputs } from '../types.js';

function makeInputs(ambientState?: RoomAmbientState): AvatarRuntimeInputs {
  const emotion = createInitialEmotionState('2026-11-22T12:00:00.000Z');
  return {
    command: emotionToAvatarHint(emotion),
    arousal: emotion.current.arousal,
    lookTuning: { ...DEFAULT_LOOK_TUNING },
    ambientState,
    touchDragActive: false,
    touchX: 0,
    touchY: 0,
    manualViseme: null,
    micActive: false,
    micAmplitude: 0,
    micViseme: 'aa',
    simulatedSpeechActive: false,
  };
}

describe('Retro monitor environmental storytelling & 30fps preservation', () => {
  it('pulses monitorColorRgb for ci_alert without pinning wantsHighFps to true', () => {
    const runtime = new AvatarRuntime({ rng: createSeededRng(10) });

    // Settle initial expressions/gestures completely (e.g., 4s)
    const idleInputs = makeInputs(createIdleAmbientState('2026-11-22T12:00:00.000Z'));
    for (let i = 0; i < 240; i++) {
      runtime.step(1 / 60, idleInputs);
    }
    expect(runtime.frame.wantsHighFps).toBe(false);

    // Switch monitor to ci_alert red blink
    const alertInputs = makeInputs({
      monitorMode: 'ci_alert',
      accentHex: '#ff4d6d',
      pulse: 'alert_blink',
      label: 'CI Failed',
      updatedAt: '2026-11-22T12:01:00.000Z',
    });

    const samples: number[] = [];
    for (let i = 0; i < 40; i++) {
      runtime.step(1 / 30, alertInputs);
      samples.push(runtime.frame.lighting.monitorColorRgb[0]);
    }

    // Monitor shifts strongly toward red (#ff4d6d -> r ~ 1.0) and oscillates across frames
    const maxR = Math.max(...samples);
    const minR = Math.min(...samples);
    expect(maxR).toBeGreaterThan(0.7);
    expect(maxR - minR).toBeGreaterThan(0.05);

    // Crucially, background monitor alerts NEVER block 30fps idle step-down
    expect(runtime.frame.wantsHighFps).toBe(false);
  });

  it('enforces Visual Craft cyber-cream palette, non-black lavender shadows (#3A2E5C), Beijing time & weather synthesis', () => {
    expect(resolveBeijingTimePhase(7)).toBe('morning');
    expect(resolveBeijingTimePhase(13)).toBe('day');
    expect(resolveBeijingTimePhase(18)).toBe('sunset');
    expect(resolveBeijingTimePhase(23)).toBe('night');

    const composer = new LightingComposer();
    const out = createInitialComputedLighting();
    const baseLighting = {
      preset: 'cozy_warm' as const,
      colorHex: '#fff5e8',
      intensity: 0.7,
      ambientColorHex: '#3a2e5c',
    };

    composer.step(
      0,
      baseLighting,
      DEFAULT_LOOK_TUNING,
      out,
      undefined,
      0,
      {
        beijingHour: 22,
        weatherCondition: 'rain',
        neonTheme: 'sakura_glow',
        beatPulse: 0.9,
        screenBounceRgb: [0.3, 0.7, 0.95],
      },
    );

    // Shadow ground and background MUST NEVER be dead black (#000000)
    expect(out.shadowTintRgb[0]).toBeGreaterThan(0.15);
    expect(out.shadowTintRgb[2]).toBeGreaterThan(0.25);
    expect(out.bgBottomRgb[0] + out.bgBottomRgb[1] + out.bgBottomRgb[2]).toBeGreaterThan(0.22);
    expect(out.neonIntensity).toBeGreaterThan(1.0);
    expect(out.screenBounceRgb[2]).toBeGreaterThan(0.6);
  });
});
