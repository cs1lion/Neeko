import { describe, expect, it } from 'vitest';
import {
  CoSpeechBeatEngine,
  createInitialCoSpeechBeatInput,
  createInitialCoSpeechBeatOutput,
} from '../co-speech-beat.js';

describe('CoSpeechBeatEngine', () => {
  it('decays beatEnvelope cleanly to zero when not speaking and resets state', () => {
    const engine = new CoSpeechBeatEngine();
    const input = createInitialCoSpeechBeatInput();
    const out = createInitialCoSpeechBeatOutput();

    input.isSpeaking = true;
    input.lipSyncAmplitude = 0.8;
    for (let i = 0; i < 20; i += 1) {
      input.elapsedSec = i * (1 / 60);
      engine.step(1 / 60, input, out);
    }
    expect(out.beatEnvelope).toBeGreaterThan(0.5);

    input.isSpeaking = false;
    input.lipSyncAmplitude = 0;
    for (let i = 0; i < 120; i += 1) {
      input.elapsedSec += 1 / 60;
      engine.step(1 / 60, input, out);
    }
    expect(out.beatEnvelope).toBe(0);
    expect(out.headNodRad).toBe(0);
    expect(out.leftUpperArmPitchRad).toBe(0);
    expect(out.rightUpperArmPitchRad).toBe(0);

    // Immediate reset zeroes internal state on next silent step
    input.isSpeaking = true;
    input.lipSyncAmplitude = 0.9;
    engine.step(1 / 60, input, out);
    expect(out.beatEnvelope).toBeGreaterThan(0);

    engine.reset();
    input.isSpeaking = false;
    engine.step(1 / 60, input, out);
    expect(out.beatEnvelope).toBe(0);
  });

  it('scales output envelope monotonically across off < subtle < auto < emphatic', () => {
    const modes = ['off', 'subtle', 'auto', 'emphatic'] as const;
    const peaks = modes.map((mode) => {
      const engine = new CoSpeechBeatEngine();
      const input = createInitialCoSpeechBeatInput();
      const out = createInitialCoSpeechBeatOutput();
      input.isSpeaking = true;
      input.lipSyncAmplitude = 0.65;
      input.beatMode = mode;

      let peakNod = 0;
      for (let i = 0; i < 30; i += 1) {
        input.elapsedSec = i * (1 / 60);
        engine.step(1 / 60, input, out);
        peakNod = Math.max(peakNod, Math.abs(out.headNodRad));
      }
      return peakNod;
    });

    expect(peaks[0]).toBe(0);
    expect(peaks[1]).toBeGreaterThan(0);
    expect(peaks[2]).toBeGreaterThan(peaks[1]!);
    expect(peaks[3]).toBeGreaterThan(peaks[2]!);
  });

  it('yields head, torso, leftArm, and rightArm independently when locked by explicit clips', () => {
    const engine = new CoSpeechBeatEngine();
    const input = createInitialCoSpeechBeatInput();
    const out = createInitialCoSpeechBeatOutput();
    input.isSpeaking = true;
    input.lipSyncAmplitude = 0.75;
    input.beatMode = 'emphatic';

    for (let i = 0; i < 15; i += 1) {
      input.elapsedSec = i * (1 / 60);
      engine.step(1 / 60, input, out);
    }

    input.headOwnedByExplicitClip = true;
    input.torsoOwnedByExplicitClip = true;
    input.leftArmOwnedByExplicitClip = true;
    input.rightArmOwnedByExplicitClip = false;
    input.elapsedSec += 1 / 60;
    engine.step(1 / 60, input, out);

    expect(out.headNodRad).toBe(0);
    expect(out.headTiltRad).toBe(0);
    expect(out.chestPitchRad).toBe(0);
    expect(out.chestYawRad).toBe(0);
    expect(out.leftArmYielded).toBe(true);
    expect(out.leftShoulderRollRad).toBe(0);
    expect(out.leftUpperArmPitchRad).toBe(0);
    expect(out.leftLowerArmBendRad).toBe(0);
    expect(out.rightArmYielded).toBe(false);
    expect(Math.abs(out.rightUpperArmPitchRad)).toBeGreaterThan(0);
  });

  it('sanitizes non-finite inputs and keeps all radian outputs strictly bounded', () => {
    const engine = new CoSpeechBeatEngine();
    const input = createInitialCoSpeechBeatInput();
    const out = createInitialCoSpeechBeatOutput();

    input.isSpeaking = true;
    input.elapsedSec = Number.NaN;
    input.lipSyncAmplitude = Number.POSITIVE_INFINITY;
    input.arousal = Number.NaN;
    engine.step(Number.NaN, input, out);

    for (const value of Object.values(out)) {
      if (typeof value === 'number') {
        expect(Number.isFinite(value)).toBe(true);
      }
    }

    input.lipSyncAmplitude = 1.0;
    input.arousal = 1.0;
    input.beatMode = 'emphatic';
    for (let i = 0; i < 120; i += 1) {
      input.elapsedSec = i * (1 / 60);
      engine.step(1 / 60, input, out);
      expect(Math.abs(out.headNodRad)).toBeLessThanOrEqual(0.05 + 1e-9);
      expect(Math.abs(out.headTiltRad)).toBeLessThanOrEqual(0.035 + 1e-9);
      expect(Math.abs(out.chestPitchRad)).toBeLessThanOrEqual(0.03 + 1e-9);
      expect(Math.abs(out.chestYawRad)).toBeLessThanOrEqual(0.025 + 1e-9);
      expect(Math.abs(out.leftUpperArmPitchRad)).toBeLessThanOrEqual(0.09 + 1e-9);
      expect(Math.abs(out.rightUpperArmPitchRad)).toBeLessThanOrEqual(0.09 + 1e-9);
    }
  });
});
