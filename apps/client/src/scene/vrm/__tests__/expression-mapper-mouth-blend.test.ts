import { describe, expect, it } from 'vitest';
import { createZeroExpressionStateMap } from '../../../engine/expression-mapper.js';
import {
  applyOverrideBlinkGuardInPlace,
  createSynthesizedVrmWeights,
  resolveVrmExpressionBindings,
  synthesizeVrmWeightsInPlace,
} from '../expression-mapper.js';

const ZERO_VISEMES = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
const SPEAKING_VISEMES = { aa: 0.72, ih: 0.1, ou: 0, ee: 0, oh: 0.15 };

/** Bindings where every mouth-affecting channel is native, so no fallback synthesis runs. */
function nativeBindings(
  overrides: Partial<Record<'happy' | 'relaxed' | 'surprised' | 'pout' | 'smirk', 'none' | 'blend' | 'block'>> = {},
) {
  return resolveVrmExpressionBindings([
    { name: 'happy', overrideMouth: overrides.happy ?? 'none' },
    { name: 'relaxed', overrideMouth: overrides.relaxed ?? 'none' },
    { name: 'surprised', overrideMouth: overrides.surprised ?? 'none' },
    { name: 'angry', overrideMouth: overrides.happy ?? 'none' },
    { name: 'sad', overrideMouth: overrides.happy ?? 'none' },
    { name: 'blush' },
    { name: 'pout', overrideMouth: overrides.pout ?? 'none' },
    { name: 'smirk', overrideMouth: overrides.smirk ?? 'none' },
    { name: 'aa' },
  ]);
}

describe('VRM speech vs emotion-mouth attenuation (#30)', () => {
  it('keeps emotion weights 100% untouched when silent (lipSyncAmplitude <= 0.06)', () => {
    const bindings = nativeBindings({ happy: 'none', relaxed: 'blend', surprised: 'block' });
    const logical = createZeroExpressionStateMap();
    logical.happy = 0.95;
    logical.relaxed = 0.85;
    logical.surprised = 0.9;
    logical.blush = 0.7;

    const out = createSynthesizedVrmWeights();
    synthesizeVrmWeightsInPlace(logical, ZERO_VISEMES, 0.04, bindings, out);

    expect(out.channels.happy).toBeCloseTo(0.95, 5);
    expect(out.channels.relaxed).toBeCloseTo(0.85, 5);
    expect(out.channels.surprised).toBeCloseTo(0.9, 5);
    expect(out.channels.blush).toBeCloseTo(0.7, 5);
    expect(out.shyPostureFallbackBoost).toBe(0);
  });

  it('is exactly pass-through at the silent threshold boundary (0.06)', () => {
    const bindings = nativeBindings();
    const logical = createZeroExpressionStateMap();
    logical.happy = 1;
    logical.surprised = 0.9;

    const out = createSynthesizedVrmWeights();
    synthesizeVrmWeightsInPlace(logical, ZERO_VISEMES, 0.06, bindings, out);

    expect(out.channels.happy).toBeCloseTo(1, 5);
    expect(out.channels.surprised).toBeCloseTo(0.9, 5);
  });

  it('soft-caps peak emotion weights while speaking for overrideMouth=none and leaves visemes alone', () => {
    const bindings = nativeBindings();
    const logical = createZeroExpressionStateMap();
    logical.happy = 1;
    logical.relaxed = 0.9;
    logical.surprised = 0.9;
    logical.blush = 0.8;
    logical.blink = 0.75;
    logical.blinkLeft = 0.4;
    logical.neutral = 0.6;

    const out = createSynthesizedVrmWeights();
    synthesizeVrmWeightsInPlace(logical, SPEAKING_VISEMES, 0.5, bindings, out);

    expect(out.channels.happy).toBeCloseTo(0.55, 5);
    expect(out.channels.relaxed).toBeCloseTo(0.62, 5);
    expect(out.channels.surprised).toBeCloseTo(0.5, 5);
    // Non-mouth channels never participate in the attenuation.
    expect(out.channels.blush).toBeCloseTo(0.8, 5);
    expect(out.channels.blink).toBeCloseTo(0.75, 5);
    expect(out.channels.blinkLeft).toBeCloseTo(0.4, 5);
    expect(out.channels.neutral).toBeCloseTo(0.6, 5);
    // Visemes pass through untouched: the adapter only lowers the emotion side.
    expect(out.visemes.aa).toBeCloseTo(0.72, 5);
    expect(out.visemes.oh).toBeCloseTo(0.15, 5);
  });

  it('applies the tighter ceiling when overrideMouth is blend or block and sum-clamps multi-channel blend/block <= 0.65', () => {
    const bindings = nativeBindings({ happy: 'block', relaxed: 'blend', surprised: 'none' });

    // Single-channel blend/block uses the per-channel ceiling (0.45 <= 0.65)
    const singleLogical = createZeroExpressionStateMap();
    singleLogical.happy = 0.95;
    const singleOut = createSynthesizedVrmWeights();
    synthesizeVrmWeightsInPlace(singleLogical, SPEAKING_VISEMES, 0.5, bindings, singleOut);
    expect(singleOut.channels.happy).toBeCloseTo(0.45, 5);

    // Multi-channel blend/block scales proportionally so Σ <= 0.65 (>= 35% viseme authority)
    const logical = createZeroExpressionStateMap();
    logical.happy = 0.95;
    logical.relaxed = 0.9;
    logical.surprised = 0.9;

    const out = createSynthesizedVrmWeights();
    synthesizeVrmWeightsInPlace(logical, SPEAKING_VISEMES, 0.5, bindings, out);

    // Loader downgrades the runtime override, but bindings keep the authored metadata.
    expect(bindings.overrideMouth.happy).toBe('block');
    expect(bindings.overrideMouth.relaxed).toBe('blend');
    const blendSum = out.channels.happy + out.channels.relaxed;
    expect(blendSum).toBeCloseTo(0.65, 5);
    expect(out.channels.happy / out.channels.relaxed).toBeCloseTo(0.45 / 0.5, 5);
    expect(out.channels.surprised).toBeCloseTo(0.5, 5);
  });

  it('sum-clamps compound fallback emotions (pout/blush) and native pout/smirk with blend/block', () => {
    // Fallback pout on a model where sad & angry carry overrideMouth='blend'
    const fallbackBindings = resolveVrmExpressionBindings([
      { name: 'happy', overrideMouth: 'blend' },
      { name: 'relaxed', overrideMouth: 'blend' },
      { name: 'sad', overrideMouth: 'blend' },
      { name: 'angry', overrideMouth: 'blend' },
      { name: 'aa' },
    ]);
    const logicalFallback = createZeroExpressionStateMap();
    logicalFallback.sad = 0.4;
    logicalFallback.angry = 0.4;
    logicalFallback.pout = 0.9; // adds +0.252 sad, +0.198 angry -> would exceed 0.65 without sum-clamp
    const outFb = createSynthesizedVrmWeights();
    synthesizeVrmWeightsInPlace(logicalFallback, SPEAKING_VISEMES, 0.5, fallbackBindings, outFb);
    expect(outFb.channels.sad + outFb.channels.angry).toBeCloseTo(0.65, 5);

    // Native pout & smirk with overrideMouth='blend' | 'block' are capped & sum-clamped,
    // while overrideMouth='none' remains untouched.
    const nativeBlend = nativeBindings({ happy: 'blend', pout: 'blend', smirk: 'block' });
    const logicalNative = createZeroExpressionStateMap();
    logicalNative.happy = 0.8;
    logicalNative.pout = 0.9;
    logicalNative.smirk = 0.9;
    const outNative = createSynthesizedVrmWeights();
    synthesizeVrmWeightsInPlace(logicalNative, SPEAKING_VISEMES, 0.5, nativeBlend, outNative);
    const totalBlend = outNative.channels.happy + outNative.channels.pout + outNative.channels.smirk;
    expect(totalBlend).toBeCloseTo(0.65, 5);
    expect(outNative.channels.pout).toBeCloseTo(outNative.channels.smirk, 5);

    const nativeNone = nativeBindings({ pout: 'none', smirk: 'none' });
    const outNone = createSynthesizedVrmWeights();
    synthesizeVrmWeightsInPlace(logicalNative, SPEAKING_VISEMES, 0.5, nativeNone, outNone);
    expect(outNone.channels.pout).toBeCloseTo(0.9, 5);
    expect(outNone.channels.smirk).toBeCloseTo(0.9, 5);
  });

  it('ramps smoothly between silent and peak speech (no hard clamp jump)', () => {
    const bindings = nativeBindings();
    const logical = createZeroExpressionStateMap();
    logical.happy = 1;

    const outLow = createSynthesizedVrmWeights();
    const outMid = createSynthesizedVrmWeights();
    const outHigh = createSynthesizedVrmWeights();

    synthesizeVrmWeightsInPlace(logical, SPEAKING_VISEMES, 0.06, bindings, outLow);
    synthesizeVrmWeightsInPlace(logical, SPEAKING_VISEMES, 0.205, bindings, outMid);
    synthesizeVrmWeightsInPlace(logical, SPEAKING_VISEMES, 0.35, bindings, outHigh);

    expect(outLow.channels.happy).toBeCloseTo(1, 5);
    expect(outMid.channels.happy).toBeGreaterThan(0.55);
    expect(outMid.channels.happy).toBeLessThan(1);
    expect(outHigh.channels.happy).toBeCloseTo(0.55, 5);
  });

  it('does not dim subtle smiles that already sit below the active ceiling', () => {
    const bindings = nativeBindings();
    const logical = createZeroExpressionStateMap();
    logical.happy = 0.25;
    logical.relaxed = 0.3;

    const out = createSynthesizedVrmWeights();
    synthesizeVrmWeightsInPlace(logical, SPEAKING_VISEMES, 0.5, bindings, out);

    expect(out.channels.happy).toBeCloseTo(0.25, 5);
    expect(out.channels.relaxed).toBeCloseTo(0.3, 5);
  });

  it('caps fallback-synthesized happy/relaxed from missing smirk/blush too', () => {
    // Bare-name bindings (VRM 0.x style): no native smirk/blush, so the fallback
    // branches inject smile weight which must still obey the speech ceiling.
    const bindings = resolveVrmExpressionBindings(['happy', 'relaxed', 'sad', 'angry', 'aa']);
    expect(bindings.overrideMouth.happy).toBe('none');
    expect(bindings.hasNativeSmirk).toBe(false);
    expect(bindings.hasNativeBlush).toBe(false);

    const logical = createZeroExpressionStateMap();
    logical.happy = 0.5;
    logical.relaxed = 0.9;
    logical.smirk = 0.9; // fallback adds +0.324 to happy -> 0.824 before the cap
    logical.blush = 0.8; // fallback adds +0.08 to happy, +0.112 to relaxed

    const out = createSynthesizedVrmWeights();
    synthesizeVrmWeightsInPlace(logical, SPEAKING_VISEMES, 0.5, bindings, out);

    expect(out.channels.happy).toBeCloseTo(0.55, 5);
    expect(out.channels.relaxed).toBeCloseTo(0.62, 5);
    expect(out.shyPostureFallbackBoost).toBeCloseTo(0.8, 5);
    expect(out.channels.blush).toBe(0);
  });

  it('leaves fallback contributions that already sit under the ceiling intact', () => {
    // Same missing-blush model, but a faint smile: the blush-driven +0.112 must survive.
    const bindings = resolveVrmExpressionBindings(['happy', 'relaxed', 'sad', 'angry', 'aa']);
    const logical = createZeroExpressionStateMap();
    logical.blush = 0.8;

    const out = createSynthesizedVrmWeights();
    synthesizeVrmWeightsInPlace(logical, SPEAKING_VISEMES, 0.5, bindings, out);

    expect(out.channels.relaxed).toBeCloseTo(0.112, 5);
    expect(out.channels.happy).toBeCloseTo(0.08, 5);
    expect(out.shyPostureFallbackBoost).toBeCloseTo(0.8, 5);
  });

  describe('speech envelope follower (anti-syllable-flicker)', () => {
    // `lipSyncAmplitude` is a per-syllable arch that returns to 0 between syllables, so
    // reading it raw would pulse the emotion ceiling ~6x/sec and visibly flicker the
    // smile. The follower keeps the ceiling clamped across dips and only recovers after
    // a genuine pause.
    const DT = 1 / 60;

    function driveSyllables(
      amplitudes: number[],
      dt: number | undefined,
      overrides?: Partial<Record<'happy' | 'relaxed' | 'surprised', 'none' | 'blend' | 'block'>>,
    ): number[] {
      const bindings = nativeBindings(overrides);
      const logical = createZeroExpressionStateMap();
      logical.happy = 1;
      const out = createSynthesizedVrmWeights();
      const happy: number[] = [];
      for (const amp of amplitudes) {
        synthesizeVrmWeightsInPlace(logical, SPEAKING_VISEMES, amp, bindings, out, dt);
        happy.push(out.channels.happy);
      }
      return happy;
    }

    /** 8 syllables of 150ms: rise to 0.8 mid-syllable, drop to 0 at the boundary. */
    function syllableTrain(syllableCount: number): number[] {
      const amps: number[] = [];
      for (let s = 0; s < syllableCount; s++) {
        amps.push(0.15, 0.55, 0.8, 0.6, 0.3, 0, 0, 0);
      }
      return amps;
    }

    it('keeps the smile ceiling stable across inter-syllable dips', () => {
      const happy = driveSyllables(syllableTrain(10), DT).slice(40);
      const min = Math.min(...happy);
      const max = Math.max(...happy);

      // Steady-state speech: capped well below 1 but never snapping back up.
      expect(max).toBeLessThan(0.75);
      expect(min).toBeGreaterThanOrEqual(0.55 - 1e-9);
      expect(max - min).toBeLessThan(0.15);
    });

    it('would flicker without the follower (documents why dt is required in the render loop)', () => {
      const raw = driveSyllables(syllableTrain(10), undefined).slice(40);
      expect(Math.max(...raw) - Math.min(...raw)).toBeGreaterThan(0.4);
    });

    it('attacks quickly when speech starts and releases slowly after it stops', () => {
      const out = createSynthesizedVrmWeights();
      const bindings = nativeBindings();
      const logical = createZeroExpressionStateMap();
      logical.happy = 1;

      // Silence first: the envelope parks at the untouched passthrough level.
      for (let i = 0; i < 30; i++) {
        synthesizeVrmWeightsInPlace(logical, ZERO_VISEMES, 0, bindings, out, DT);
      }
      expect(out.channels.happy).toBeCloseTo(1, 5);

      // First syllable onset: within ~5 frames (83ms) the ceiling is already engaged.
      let engagedAt = -1;
      for (let i = 0; i < 12; i++) {
        synthesizeVrmWeightsInPlace(logical, SPEAKING_VISEMES, 0.8, bindings, out, DT);
        if (engagedAt === -1 && out.channels.happy < 0.8) engagedAt = i;
      }
      expect(engagedAt).toBeGreaterThanOrEqual(0);
      expect(engagedAt).toBeLessThan(6);

      // Speech ends: the follower eases the smile back up rather than snapping.
      const afterSpeech = out.channels.happy;
      synthesizeVrmWeightsInPlace(logical, ZERO_VISEMES, 0, bindings, out, DT);
      // One frame of silence moves the expression by ~3.6% only (release tau = 450ms).
      expect(out.channels.happy).toBeGreaterThanOrEqual(afterSpeech);
      expect(out.channels.happy).toBeLessThan(afterSpeech + 0.03);
      for (let i = 0; i < 60; i++) {
        synthesizeVrmWeightsInPlace(logical, ZERO_VISEMES, 0, bindings, out, DT);
      }
      expect(out.channels.happy).toBeGreaterThan(afterSpeech + 0.1);
      expect(out.channels.happy).toBeLessThan(1);
      // ~1s of silence fully recovers the expression.
      for (let i = 0; i < 60; i++) {
        synthesizeVrmWeightsInPlace(logical, ZERO_VISEMES, 0, bindings, out, DT);
      }
      expect(out.channels.happy).toBeGreaterThan(0.95);
    });

    it('never mutates the envelope when dt is omitted (stateless single-shot callers)', () => {
      const out = createSynthesizedVrmWeights();
      const bindings = nativeBindings();
      const logical = createZeroExpressionStateMap();
      logical.happy = 1;

      synthesizeVrmWeightsInPlace(logical, SPEAKING_VISEMES, 0.8, bindings, out);
      expect(out.speechEnvelope).toBe(0);
      expect(out.channels.happy).toBeCloseTo(0.55, 5);

      synthesizeVrmWeightsInPlace(logical, ZERO_VISEMES, 0, bindings, out);
      expect(out.speechEnvelope).toBe(0);
      expect(out.channels.happy).toBeCloseTo(1, 5);
    });
  });

  describe('overrideBlink runtime guard (#70)', () => {
    it('extracts overrideBlink metadata and suppresses blink when eye-shaping expressions or eyeVfx are active', () => {
      const bindings = resolveVrmExpressionBindings([
        { name: 'happy', overrideMouth: 'none', overrideBlink: 'block' },
        { name: 'surprised', overrideMouth: 'none', overrideBlink: 'blend' },
        { name: 'relaxed', overrideMouth: 'none', overrideBlink: 'none' },
        { name: 'blink' },
        { name: 'blinkLeft' },
        { name: 'blinkRight' },
        { name: 'star_eyes', overrideBlink: 'none' },
        { name: 'spiral_eyes', overrideBlink: 'none' },
        { name: 'aa' },
      ]);

      expect(bindings.overrideBlink.happy).toBe('block');
      expect(bindings.overrideBlink.surprised).toBe('blend');
      expect(bindings.overrideBlinkEyeVfx.star_eyes).toBe('none');

      // 1. overrideBlink: 'block' on happy suppresses blink & bilateral droop
      const logical = createZeroExpressionStateMap();
      logical.happy = 0.7;
      logical.blink = 0.85;
      logical.blinkLeft = 0.1;
      logical.blinkRight = 0.1;
      const out = createSynthesizedVrmWeights();
      synthesizeVrmWeightsInPlace(logical, ZERO_VISEMES, 0, bindings, out);
      expect(out.channels.blink).toBe(0);
      expect(out.channels.blinkLeft).toBe(0);
      expect(out.channels.blinkRight).toBe(0);

      // 2. star_eyes / spiral_eyes even with overrideBlink='none' suppress blink via guard
      const eyeLogical = createZeroExpressionStateMap();
      eyeLogical.blink = 0.9;
      eyeLogical.blinkLeft = 0.15;
      eyeLogical.blinkRight = 0.15;
      const eyeOut = createSynthesizedVrmWeights();
      synthesizeVrmWeightsInPlace(eyeLogical, ZERO_VISEMES, 0, bindings, eyeOut, undefined, {
        star_eyes: 0.9,
      });
      expect(eyeOut.channels.blink).toBe(0);
      expect(eyeOut.channels.blinkLeft).toBe(0);
      expect(eyeOut.channels.blinkRight).toBe(0);

      // 3. Single-eye wink preserves the wink channel while suppressing full blink
      const winkLogical = createZeroExpressionStateMap();
      winkLogical.blink = 0.7;
      winkLogical.blinkLeft = 0.95;
      winkLogical.blinkRight = 0;
      const winkOut = createSynthesizedVrmWeights();
      synthesizeVrmWeightsInPlace(winkLogical, ZERO_VISEMES, 0, bindings, winkOut);
      applyOverrideBlinkGuardInPlace(winkOut, bindings, undefined, true);
      expect(winkOut.channels.blink).toBe(0);
      expect(winkOut.channels.blinkLeft).toBeCloseTo(0.95, 5);
      expect(winkOut.channels.blinkRight).toBe(0);

      // 4. Threshold heuristic suppresses blink when happy >= 0.55 even if VRM authored overrideBlink='none'
      const noneBindings = nativeBindings();
      const heuristicLogical = createZeroExpressionStateMap();
      heuristicLogical.happy = 0.8;
      heuristicLogical.blink = 0.75;
      const heuristicOut = createSynthesizedVrmWeights();
      synthesizeVrmWeightsInPlace(heuristicLogical, ZERO_VISEMES, 0, noneBindings, heuristicOut);
      applyOverrideBlinkGuardInPlace(heuristicOut, noneBindings, undefined, true);
      expect(heuristicOut.channels.blink).toBe(0);
    });

    it('resolves DevilSmirk -> smirk and EyeDarken -> dark_eyes aliases', () => {
      const bindings = resolveVrmExpressionBindings(['happy', 'DevilSmirk', 'EyeDarken', 'aa']);
      expect(bindings.channels.smirk).toBe('DevilSmirk');
      expect(bindings.hasNativeSmirk).toBe(true);
      expect(bindings.eyeVfx.dark_eyes).toBe('EyeDarken');
    });
  });
});
