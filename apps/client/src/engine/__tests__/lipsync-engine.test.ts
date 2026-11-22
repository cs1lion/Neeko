import { describe, expect, it } from 'vitest';
import { LipSyncEngine, type LipSyncStepInput, type LipSyncStepResult } from '../lipsync-engine.js';
import { createSeededRng } from '../math.js';
import type { VisemeWeightMap } from '../types.js';

function emptyVisemes(): VisemeWeightMap {
  return { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
}

function emptyResult(): LipSyncStepResult {
  return { activeSource: 'idle', amplitude: 0 };
}

describe('LipSyncEngine', () => {
  it('enforces strict priority order: manual > mic > moment > simulated > idle', () => {
    const engine = new LipSyncEngine(createSeededRng(77));
    const visemes = emptyVisemes();
    const result = emptyResult();

    engine.triggerMomentBurst(2.5);

    const allOn: LipSyncStepInput = {
      manualViseme: 'oh',
      micActive: true,
      micAmplitude: 0.75,
      micViseme: 'ee',
      simulatedSpeechActive: true,
    };

    // 1. Manual beats mic, moment, simulated
    for (let i = 0; i < 20; i++) engine.step(1 / 60, allOn, visemes, result);
    expect(result.activeSource).toBe('manual');
    expect(visemes.oh).toBeGreaterThan(0.7);

    // 2. Releasing manual drops to mic
    const micOn: LipSyncStepInput = { ...allOn, manualViseme: null };
    for (let i = 0; i < 20; i++) engine.step(1 / 60, micOn, visemes, result);
    expect(result.activeSource).toBe('mic');
    expect(visemes.ee).toBeGreaterThan(0.5);

    // 3. Turning off mic drops to active moment burst
    const momentOn: LipSyncStepInput = { ...micOn, micActive: false };
    engine.step(1 / 60, momentOn, visemes, result);
    expect(result.activeSource).toBe('moment');

    // 4. After Moment 2.5s expires, control smoothly hands over to simulated speech
    for (let i = 0; i < 160; i++) engine.step(1 / 60, momentOn, visemes, result);
    expect(engine.getMomentBurstRemainingSec()).toBe(0);
    expect(result.activeSource).toBe('simulated');

    // 5. Turning off simulated speech returns smoothly to idle (all visemes close to 0)
    const allOff: LipSyncStepInput = { ...momentOn, simulatedSpeechActive: false };
    for (let i = 0; i < 40; i++) engine.step(1 / 60, allOff, visemes, result);
    expect(result.activeSource).toBe('idle');
    expect(result.amplitude).toBe(0);
    expect(visemes).toEqual({ aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 });
  });

  it('generates deterministic multi-vowel speech cadences for the same PRNG seed', () => {
    const a = new LipSyncEngine(createSeededRng(2026));
    const b = new LipSyncEngine(createSeededRng(2026));
    const va = emptyVisemes();
    const vb = emptyVisemes();
    const ra = emptyResult();
    const rb = emptyResult();
    const input: LipSyncStepInput = {
      manualViseme: null,
      micActive: false,
      micAmplitude: 0,
      micViseme: 'aa',
      simulatedSpeechActive: true,
    };

    const seenActiveVowels = new Set<string>();
    for (let i = 0; i < 240; i++) {
      a.step(1 / 60, input, va, ra);
      b.step(1 / 60, input, vb, rb);
      expect(va).toEqual(vb);
      for (const [k, v] of Object.entries(va)) {
        if (v > 0.35) seenActiveVowels.add(k);
      }
    }

    expect(seenActiveVowels.size).toBeGreaterThanOrEqual(3);
  });
});
