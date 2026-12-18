import { describe, expect, it } from 'vitest';
import { LipSyncEngine, type LipSyncStepInput, type LipSyncStepResult } from '../lipsync-engine.js';
import { VOWEL_VISEMES, type VisemeWeightMap } from '../types.js';

function createSpeech(fps = 60) {
  const engine = new LipSyncEngine(() => 0.4);
  const input: LipSyncStepInput = {
    manualViseme: null,
    micActive: true,
    micAmplitude: 0.8,
    micViseme: 'aa',
    simulatedSpeechActive: false,
  };
  const weights: VisemeWeightMap = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  const result: LipSyncStepResult = { activeSource: 'idle', amplitude: 0 };
  function advance(frames = 1) {
    for (let i = 0; i < frames; i++) engine.step(1 / fps, input, weights, result);
    return weights.aa + weights.ih + weights.ou + weights.ee + weights.oh;
  }
  return { engine, input, weights, result, advance };
}

describe('LipSyncEngine vowel transitions and closure', () => {
  it.each([30, 60, 120])('blends all five vowels without a false dip in steady speech at %i fps', (fps) => {
    const { input, weights, result, advance } = createSpeech(fps);
    const onset = advance(fps / 30);
    expect(onset).toBeGreaterThan(0.4);
    expect(onset).toBeLessThan(input.micAmplitude);
    advance(fps / 3);
    for (const next of VOWEL_VISEMES.slice(1)) {
      const previous = input.micViseme;
      input.micViseme = next;
      expect(advance(fps / 30)).toBeCloseTo(0.8, 2);
      expect(result.amplitude).toBeCloseTo(0.8, 2);
      expect(weights[previous]).toBeGreaterThan(0.1);
      expect(weights[next]).toBeGreaterThan(0.2);
      advance(fps / 15);
      expect(weights[next]).toBeGreaterThan(0.7);
    }
  });

  it('keeps MFCC proportions within one opening even when the smoothed weights lag the audio level', () => {
    const { input, weights, result, advance } = createSpeech();
    input.micWeights = Object.freeze({ aa: 0.48, ih: 0.04, ou: 0.02, ee: 0.12, oh: 0.24 });
    expect(advance()).toBeLessThan(0.8);
    expect(result.amplitude).toBe(0.8); // Audio onset still reaches the co-speech beat detector.
    expect(advance(19)).toBeCloseTo(0.8, 3);
    expect(weights.aa).toBeCloseTo(2 * weights.oh, 3);
    expect(weights.ee).toBeCloseTo(weights.oh / 2, 3);
    input.micWeights = { aa: 0, ih: 0.8, ou: 0.8, ee: 0, oh: 0.4 };
    for (let frame = 0; frame < 20; frame++) {
      expect(advance()).toBeCloseTo(0.8, 3);
    }
    expect(weights.ih).toBeCloseTo(weights.ou, 3);
    expect(weights.aa).toBeCloseTo(0, 3);
  });

  it('bounds full-volume transitions at the 50 ms frame limit and ignores invalid samples', () => {
    const { input, result, weights, advance } = createSpeech(20);
    input.micAmplitude = 1.2;
    input.micWeights = { aa: 1, ih: 1, ou: 0, ee: 0, oh: 0 };
    expect(advance(8)).toBeCloseTo(1, 4);
    input.micViseme = 'oh';
    input.micWeights = { aa: 0, ih: 0, ou: 0, ee: Number.NaN, oh: 1 };
    expect(advance()).toBeLessThanOrEqual(1);
    expect(weights.oh).toBeGreaterThan(0.5);
    expect(weights.aa).toBeGreaterThan(0);
    expect(result.amplitude).toBe(1);
    input.micAmplitude = Number.NaN;
    expect(advance(3)).toBe(0);
    expect(result.amplitude).toBe(0);
  });

  it('keeps a quiet five-way blend above the audio gate at 120 fps', () => {
    const { input, advance } = createSpeech(120);
    input.micAmplitude = 0.012;
    input.micWeights = { aa: 0.0024, ih: 0.0024, ou: 0.0024, ee: 0.0024, oh: 0.0024 };
    expect(advance(30)).toBeCloseTo(0.012, 4);
    input.micAmplitude = 0;
    expect(advance(18)).toBe(0);
  });

  it('closes on gated audio despite stale weights and restarts without the old vowel', () => {
    const { input, weights, result, advance } = createSpeech();
    input.micWeights = { aa: 0.7, ih: 0, ou: 0, ee: 0, oh: 0.1 };
    const open = advance(10);
    input.micAmplitude = 0.01;
    const releasing = advance();
    expect(releasing).toBeGreaterThan(0);
    expect(releasing).toBeLessThan(open);
    expect(advance(8)).toBe(0); // 150 ms including the first release frame.
    expect(result.activeSource).toBe('mic');
    expect(result.amplitude).toBe(0);
    input.micWeights = null;
    input.micViseme = 'ee';
    input.micAmplitude = 0.65;
    expect(advance()).toBeGreaterThan(0);
    expect(weights.aa).toBe(0);
    expect(weights.oh).toBe(0);
  });

  it('never opens further after playback is interrupted mid-attack', () => {
    const { input, result, advance } = createSpeech();
    const onset = advance();
    input.micActive = false;
    expect(advance()).toBeLessThan(onset);
    expect(result.activeSource).toBe('idle');
    expect(advance(5)).toBe(0);
    expect(result.amplitude).toBe(0);
  });

  it('overlaps adjacent generated syllables, closes during phrase pauses and releases a cancelled burst', () => {
    const { engine, input, weights, result, advance } = createSpeech();
    input.micActive = false;
    input.simulatedSpeechActive = true;
    advance(10); // First 140 ms syllable (aa) transitioning to oh.
    expect(weights.aa).toBeGreaterThan(0.04);
    expect(weights.oh).toBeGreaterThan(0.04);
    expect(advance(46)).toBe(0); // Five syllables followed by a 276 ms pause.
    expect(result.activeSource).toBe('simulated');
    input.simulatedSpeechActive = false;
    engine.triggerMomentBurst();
    expect(advance(4)).toBeGreaterThan(0.2);
    engine.clearMomentBurst();
    expect(advance(6)).toBe(0);
    expect(result.activeSource).toBe('idle');
  });

  it('keeps manual inspection isolated while the overridden burst timer advances', () => {
    const { engine, input, weights, result, advance } = createSpeech();
    input.micWeights = { aa: 0.4, ih: 0.4, ou: 0, ee: 0, oh: 0 };
    advance(10);
    engine.triggerMomentBurst(0.2);
    input.manualViseme = 'ou';
    expect(advance(20)).toBeCloseTo(0.92, 2);
    expect(result.activeSource).toBe('manual');
    expect(weights.ou).toBeCloseTo(0.92, 2);
    expect(weights.aa + weights.ih).toBe(0);
    expect(engine.getMomentBurstRemainingSec()).toBe(0);
    input.manualViseme = null;
    input.micActive = false;
    expect(advance(6)).toBe(0);
  });
});
