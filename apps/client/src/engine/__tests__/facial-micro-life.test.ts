import { describe, expect, it } from 'vitest';
import { createInitialEmotionState, emotionToAvatarHint } from '@neeko/protocol';
import { AvatarRuntime } from '../avatar-runtime.js';
import { createZeroExpressionStateMap } from '../expression-mapper.js';
import {
  createSynthesizedVrmWeights,
  resolveVrmExpressionBindings,
  synthesizeVrmWeightsInPlace,
} from '../../scene/vrm/expression-mapper.js';
import {
  createInitialFacialMicroLifeFrameOutput,
  FacialMicroLifeEngine,
  type FacialMicroLifeStepInput,
} from '../facial-micro-life.js';
import { createSeededRng } from '../math.js';
import { DEFAULT_LOOK_TUNING, type AvatarRuntimeInputs, type VisemeWeightMap } from '../types.js';

function makeMicroInput(overrides: Partial<FacialMicroLifeStepInput> = {}): FacialMicroLifeStepInput {
  return {
    dt: 1 / 60,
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

function makeVisemes(overrides: Partial<VisemeWeightMap> = {}): VisemeWeightMap {
  return { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0, ...overrides };
}

function makeRuntimeInputs(overrides: Partial<AvatarRuntimeInputs> = {}): AvatarRuntimeInputs {
  const emotion = createInitialEmotionState('2026-11-26T06:00:00.000Z');
  const cmd = emotionToAvatarHint(emotion);
  return {
    command: {
      ...cmd,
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

describe('FacialMicroLifeEngine', () => {
  it('applies warm neutral baseline under calm state and smoothly yields to 0 on active emotions', () => {
    const engine = new FacialMicroLifeEngine(createSeededRng(101));
    const out = createInitialFacialMicroLifeFrameOutput();
    const expr = createZeroExpressionStateMap();
    expr.neutral = 1;

    engine.step(makeMicroInput({ dt: 0 }), expr, makeVisemes(), out);
    expect(out.baselineRelaxed).toBeGreaterThan(0);
    expect(out.baselineHappy).toBeGreaterThan(0);
    expect(expr.relaxed).toBeGreaterThan(0);
    expect(expr.relaxed).toBeLessThanOrEqual(1);
    expect(expr.happy).toBeGreaterThan(0);
    expect(expr.happy).toBeLessThanOrEqual(1);

    // Smooth monotonic yield as an opposing expression ramps up
    const midExpr = createZeroExpressionStateMap();
    midExpr.angry = 0.16;
    const midOut = createInitialFacialMicroLifeFrameOutput();
    engine.step(makeMicroInput({ dt: 0 }), midExpr, makeVisemes(), midOut);
    expect(midOut.baselineRelaxed).toBeGreaterThan(0);
    expect(midOut.baselineRelaxed).toBeLessThan(out.baselineRelaxed);

    // Full yield to 0 on strong negative/serious expressions or strong explicit happy/relaxed
    const yieldCases: Array<Partial<typeof expr>> = [
      { angry: 0.4 },
      { sad: 0.4 },
      { surprised: 0.4 },
      { pout: 0.4 },
      { smirk: 0.4 },
      { happy: 0.5 },
      { relaxed: 0.5 },
    ];
    for (const patch of yieldCases) {
      const e = { ...createZeroExpressionStateMap(), ...patch };
      const o = createInitialFacialMicroLifeFrameOutput();
      engine.step(makeMicroInput({ dt: 0 }), e, makeVisemes(), o);
      expect(o.baselineRelaxed).toBe(0);
      expect(o.baselineHappy).toBe(0);
    }
  });

  it('couples downward gaze to eyelid droop monotonically, merges via Math.max, and gives 0 droop on upward gaze', () => {
    const engine = new FacialMicroLifeEngine(createSeededRng(202));
    const out = createInitialFacialMicroLifeFrameOutput();

    // Downward gaze -> positive bounded droop, monotonically deeper with stronger downward pitch
    const lowExpr = createZeroExpressionStateMap();
    engine.step(makeMicroInput({ dt: 0, eyePitch: -0.06 }), lowExpr, makeVisemes(), out);
    const droopLow = out.gazeEyelidDroop;
    expect(droopLow).toBeGreaterThan(0);
    expect(droopLow).toBeLessThanOrEqual(0.4);
    expect(lowExpr.blink).toBeCloseTo(droopLow, 5);

    const maxDownExpr = createZeroExpressionStateMap();
    engine.step(makeMicroInput({ dt: 0, eyePitch: -0.2 }), maxDownExpr, makeVisemes(), out);
    const droopDeep = out.gazeEyelidDroop;
    expect(droopDeep).toBeGreaterThan(droopLow);
    expect(droopDeep).toBeLessThanOrEqual(0.4);
    expect(maxDownExpr.blink).toBeCloseTo(droopDeep, 5);

    // Math.max merge boundary: existing blink (0.85) must NOT stack above 1 with droop
    const blinkingExpr = createZeroExpressionStateMap();
    blinkingExpr.blink = 0.85;
    engine.step(makeMicroInput({ dt: 0, eyePitch: -0.2 }), blinkingExpr, makeVisemes(), out);
    expect(blinkingExpr.blink).toBeCloseTo(0.85, 5);

    // Small existing blink takes max -> droopDeep
    const smallBlinkExpr = createZeroExpressionStateMap();
    smallBlinkExpr.blink = 0.02;
    engine.step(makeMicroInput({ dt: 0, eyePitch: -0.2 }), smallBlinkExpr, makeVisemes(), out);
    expect(smallBlinkExpr.blink).toBeCloseTo(droopDeep, 5);

    // Upward gaze: 0 droop and subtle eye-open/brow-lift micro-accent
    const upExpr = createZeroExpressionStateMap();
    engine.step(makeMicroInput({ dt: 0, eyePitch: 0.18 }), upExpr, makeVisemes(), out);
    expect(out.gazeEyelidDroop).toBe(0);
    expect(upExpr.blink).toBe(0);
    expect(out.upwardEyeBrighten).toBeGreaterThan(0);
    expect(upExpr.surprised).toBeCloseTo(out.upwardEyeBrighten, 5);

    // Upward micro-accent yields when angry, sad, or blinking
    for (const patch of [{ angry: 0.4 }, { sad: 0.4 }, { blink: 0.5 }]) {
      const blocked = { ...createZeroExpressionStateMap(), ...patch };
      engine.step(makeMicroInput({ dt: 0, eyePitch: 0.18 }), blocked, makeVisemes(), out);
      expect(out.upwardEyeBrighten).toBe(0);
    }
  });

  it('modulates active expressions gently without clipping or drift over 1000 frames', () => {
    const engine = new FacialMicroLifeEngine(createSeededRng(303));
    const heldHappy = 0.8;
    let minObserved = 1;
    let maxObserved = 0;
    let asymSeen = false;
    let allBounded = true;

    const dt = 1 / 60;
    for (let i = 0; i < 1000; i++) {
      const expr = createZeroExpressionStateMap();
      expr.happy = heldHappy;
      const phase = (i * dt * 0.28 * Math.PI * 2) % (Math.PI * 2);
      engine.step(makeMicroInput({ dt, breathingPhase: phase }), expr, makeVisemes());

      if (expr.happy < 0 || expr.happy > 1 || Math.abs(expr.happy - heldHappy) > 0.15) {
        allBounded = false;
        break;
      }
      if (expr.happy < minObserved) minObserved = expr.happy;
      if (expr.happy > maxObserved) maxObserved = expr.happy;
      if (Math.abs(expr.blinkLeft - expr.blinkRight) > 0.002) {
        asymSeen = true;
      }
    }

    expect(allBounded).toBe(true);
    expect(maxObserved - minObserved).toBeGreaterThan(0.02);
    expect(asymSeen).toBe(true);

    // Zero drift check: identical breathingPhase yields identical modulated weight after 1000 frames
    const afterExprA = createZeroExpressionStateMap();
    afterExprA.happy = heldHappy;
    engine.step(makeMicroInput({ dt: 0, breathingPhase: Math.PI / 2 }), afterExprA, makeVisemes());
    const afterExprB = createZeroExpressionStateMap();
    afterExprB.happy = heldHappy;
    engine.step(makeMicroInput({ dt: 0, breathingPhase: Math.PI / 2 }), afterExprB, makeVisemes());
    expect(afterExprA.happy).toBeGreaterThan(heldHappy);
    expect(afterExprA.happy).toBeLessThanOrEqual(1);
    expect(afterExprA.happy).toBe(afterExprB.happy);
  });

  it('triggers 0.25s mouse proximity reaction with 4–6s cooldown', () => {
    const engine = new FacialMicroLifeEngine(createSeededRng(404));
    const out = createInitialFacialMicroLifeFrameOutput();

    const e1 = createZeroExpressionStateMap();
    engine.step(
      makeMicroInput({ dt: 1 / 60, mouseHoverActive: true, mouseX: 0.04, mouseY: 0.16 }),
      e1,
      makeVisemes(),
      out,
    );
    expect(out.proximityActive).toBe(true);
    expect(out.proximityWeight).toBeGreaterThan(0);
    const cooldown = engine.getProximityCooldownSec();
    expect(cooldown).toBeGreaterThanOrEqual(3.95);
    expect(cooldown).toBeLessThanOrEqual(6.0);

    let peakHappy = 0;
    let peakSurprised = 0;
    for (let i = 0; i < 12; i++) {
      const e = createZeroExpressionStateMap();
      engine.step(
        makeMicroInput({ dt: 1 / 60, mouseHoverActive: true, mouseX: 0.04, mouseY: 0.16 }),
        e,
        makeVisemes(),
        out,
      );
      peakHappy = Math.max(peakHappy, e.happy);
      peakSurprised = Math.max(peakSurprised, e.surprised);
    }
    expect(peakHappy).toBeGreaterThan(0.1);
    expect(peakSurprised).toBeGreaterThan(0.03);

    for (let i = 0; i < 6; i++) {
      engine.step(
        makeMicroInput({ dt: 1 / 60, mouseHoverActive: true, mouseX: 0.04, mouseY: 0.16 }),
        createZeroExpressionStateMap(),
        makeVisemes(),
        out,
      );
    }
    expect(out.proximityActive).toBe(false);
    expect(out.proximityWeight).toBe(0);

    engine.step(
      makeMicroInput({ dt: 0.5, mouseHoverActive: false, mouseX: 0.9, mouseY: -0.8 }),
      createZeroExpressionStateMap(),
      makeVisemes(),
      out,
    );
    engine.step(
      makeMicroInput({ dt: 0.05, mouseHoverActive: true, mouseX: 0, mouseY: 0.16 }),
      createZeroExpressionStateMap(),
      makeVisemes(),
      out,
    );
    expect(out.proximityActive).toBe(false);

    for (let i = 0; i < 120; i++) {
      engine.step(
        makeMicroInput({ dt: 0.05, mouseHoverActive: false, mouseX: 0.9, mouseY: -0.8 }),
        createZeroExpressionStateMap(),
        makeVisemes(),
        out,
      );
    }
    engine.step(
      makeMicroInput({ dt: 1 / 60, mouseHoverActive: true, mouseX: 0, mouseY: 0.16 }),
      createZeroExpressionStateMap(),
      makeVisemes(),
      out,
    );
    expect(out.proximityActive).toBe(true);
  });

  it('triggers calm idle micro-ripples every 6–12s and never interferes with active lip-sync', () => {
    const engine = new FacialMicroLifeEngine(createSeededRng(505));
    const initialDelay = engine.getTimeUntilNextRippleSec();
    expect(initialDelay).toBeGreaterThanOrEqual(6.0);
    expect(initialDelay).toBeLessThanOrEqual(12.0);

    const seenKinds = new Set<string>();
    let maxSighOh = 0;
    const out = createInitialFacialMicroLifeFrameOutput();

    for (let i = 0; i < 1800; i++) {
      const expr = createZeroExpressionStateMap();
      const visemes = makeVisemes();
      engine.step(makeMicroInput({ dt: 1 / 30 }), expr, visemes, out);
      if (out.idleRippleKind !== 'none') {
        seenKinds.add(out.idleRippleKind);
      }
      if (out.idleRippleKind === 'sigh') {
        maxSighOh = Math.max(maxSighOh, visemes.oh);
      }
    }

    expect(seenKinds.has('squint')).toBe(true);
    expect(seenKinds.has('sigh')).toBe(true);
    expect(seenKinds.has('mouth_uptick')).toBe(true);
    expect(maxSighOh).toBeGreaterThan(0);
    expect(maxSighOh).toBeLessThan(0.2);

    // Lip-sync non-interference: active speech must NEVER let sigh alter visemes
    const speechEngine = new FacialMicroLifeEngine(createSeededRng(505));
    let speechInterfered = false;
    for (let i = 0; i < 1200; i++) {
      const expr = createZeroExpressionStateMap();
      const visemes = makeVisemes({ aa: 0.42, oh: 0.01 });
      speechEngine.step(
        makeMicroInput({
          dt: 1 / 30,
          activeLipSyncSource: 'simulated',
          lipSyncAmplitude: 0.42,
        }),
        expr,
        visemes,
        out,
      );
      if (visemes.oh !== 0.01 || visemes.aa !== 0.42 || out.idleRippleKind === 'sigh') {
        speechInterfered = true;
        break;
      }
    }
    expect(speechInterfered).toBe(false);
  });

  it('adds cheeky smirk and curiosity lift on face-proximity hover while yielding to angry/pout', () => {
    const engine = new FacialMicroLifeEngine(createSeededRng(606));
    const out = createInitialFacialMicroLifeFrameOutput();

    let peakSmirk = 0;
    for (let i = 0; i < 12; i++) {
      const expr = createZeroExpressionStateMap();
      engine.step(
        makeMicroInput({ dt: 1 / 60, mouseHoverActive: true, mouseX: 0.02, mouseY: 0.16 }),
        expr,
        makeVisemes(),
        out,
      );
      peakSmirk = Math.max(peakSmirk, expr.smirk);
    }
    expect(peakSmirk).toBeGreaterThan(0.06);
    expect(peakSmirk).toBeLessThanOrEqual(0.25);

    // Sustained hover keeps a gentle curiosity smirk even after the 0.25s proximity pop settles
    for (let i = 0; i < 30; i++) {
      engine.step(
        makeMicroInput({ dt: 1 / 60, mouseHoverActive: true, mouseX: 0.02, mouseY: 0.16 }),
        createZeroExpressionStateMap(),
        makeVisemes(),
        out,
      );
    }
    expect(out.proximityActive).toBe(false);
    const sustainedExpr = createZeroExpressionStateMap();
    engine.step(
      makeMicroInput({ dt: 1 / 60, mouseHoverActive: true, mouseX: 0.02, mouseY: 0.16 }),
      sustainedExpr,
      makeVisemes(),
      out,
    );
    expect(sustainedExpr.smirk).toBeGreaterThan(0.02);

    // Yields cleanly when angry or pouting
    const angryExpr = createZeroExpressionStateMap();
    angryExpr.angry = 0.6;
    engine.step(
      makeMicroInput({ dt: 0, mouseHoverActive: true, mouseX: 0.02, mouseY: 0.16 }),
      angryExpr,
      makeVisemes(),
      out,
    );
    expect(angryExpr.smirk).toBe(0);
  });

  it('suppresses gazeEyelidDroop and blink when eye-shaping expressions (happy/star_eyes/wink/overrideBlink) are active', () => {
    const engine = new FacialMicroLifeEngine(createSeededRng(707));
    const out = createInitialFacialMicroLifeFrameOutput();

    // Downward gaze with happy >= 0.35 -> gazeEyelidDroop must be 0
    const happyExpr = createZeroExpressionStateMap();
    happyExpr.happy = 0.65;
    engine.step(makeMicroInput({ dt: 0, eyePitch: -0.2 }), happyExpr, makeVisemes(), out);
    expect(out.gazeEyelidDroop).toBe(0);

    // Downward gaze with star_eyes -> both blink & gazeEyelidDroop suppressed to 0
    const starExpr = createZeroExpressionStateMap();
    starExpr.blink = 0.5;
    engine.step(
      makeMicroInput({ dt: 0, eyePitch: -0.2, eyeVfx: 'star_eyes' }),
      starExpr,
      makeVisemes(),
      out,
    );
    expect(out.gazeEyelidDroop).toBe(0);
    expect(starExpr.blink).toBe(0);

    // Downward gaze with single-eye wink -> blink suppressed to 0 while blinkLeft remains intact
    const winkExpr = createZeroExpressionStateMap();
    winkExpr.blink = 0.4;
    winkExpr.blinkLeft = 0.9;
    engine.step(makeMicroInput({ dt: 0, eyePitch: -0.2 }), winkExpr, makeVisemes(), out);
    expect(out.gazeEyelidDroop).toBe(0);
    expect(winkExpr.blink).toBe(0);
    expect(winkExpr.blinkLeft).toBeGreaterThanOrEqual(0.9);
  });
});

describe('AvatarRuntime + FacialMicroLife integration', () => {
  it('stays deterministic, zero-drift, and allows wantsHighFps to settle to false for 30fps idle step-down', () => {
    const a = new AvatarRuntime({ rng: createSeededRng(777) });
    const b = new AvatarRuntime({ rng: createSeededRng(777) });
    const inputs = makeRuntimeInputs();

    let deterministicAndBounded = true;
    for (let i = 0; i < 1000; i++) {
      const fa = a.step(1 / 60, inputs);
      const fb = b.step(1 / 60, inputs);
      if (
        fa.expressions.happy !== fb.expressions.happy ||
        fa.expressions.relaxed !== fb.expressions.relaxed ||
        fa.expressions.blink !== fb.expressions.blink
      ) {
        deterministicAndBounded = false;
        break;
      }
      for (const val of Object.values(fa.expressions)) {
        if (!Number.isFinite(val) || val < 0 || val > 1) {
          deterministicAndBounded = false;
          break;
        }
      }
      if (!deterministicAndBounded) break;
    }

    expect(deterministicAndBounded).toBe(true);
    // MUST KEEP: idle wantsHighFps === false guard so 30fps idle step-down works
    expect(a.frame.wantsHighFps).toBe(false);
    expect(a.frame.microLife.baselineRelaxed).toBeGreaterThan(0);
  });
});

describe('ExpressionMapper — VRM Expression Bindings & Fallback Synthesis', () => {
  it('matches VRM 1.0 standard presets, 0.x legacy aliases, and Japanese blush aliases', () => {
    const vrm1 = resolveVrmExpressionBindings([
      'happy',
      'angry',
      'sad',
      'relaxed',
      'surprised',
      'neutral',
      'blink',
      'blinkLeft',
      'blinkRight',
      'aa',
      'ih',
      'ou',
      'ee',
      'oh',
    ]);
    expect(vrm1.channels.happy).toBe('happy');
    expect(vrm1.channels.relaxed).toBe('relaxed');
    expect(vrm1.visemes.aa).toBe('aa');
    expect(vrm1.hasNativeBlush).toBe(false);
    expect(vrm1.hasNativePout).toBe(false);
    expect(vrm1.hasNativeSmirk).toBe(false);

    const vrm0 = resolveVrmExpressionBindings([
      'joy',
      'sorrow',
      'fun',
      'angry',
      'blink',
      'blink_l',
      'blink_r',
      'a',
      'i',
      'u',
      'e',
      'o',
    ]);
    expect(vrm0.channels.happy).toBe('joy');
    expect(vrm0.channels.sad).toBe('sorrow');
    expect(vrm0.channels.relaxed).toBe('fun');
    expect(vrm0.channels.blinkLeft).toBe('blink_l');
    expect(vrm0.channels.blinkRight).toBe('blink_r');
    expect(vrm0.visemes.aa).toBe('a');
    expect(vrm0.visemes.ou).toBe('u');

    expect(resolveVrmExpressionBindings(['happy', 'Tere']).channels.blush).toBe('Tere');
    expect(resolveVrmExpressionBindings(['happy', '赤面']).channels.blush).toBe('赤面');
    expect(resolveVrmExpressionBindings(['happy', '照れ顔']).channels.blush).toBe('照れ顔');
    expect(resolveVrmExpressionBindings(['happy', 'Face_Cheek']).channels.blush).toBe('Face_Cheek');
    expect(resolveVrmExpressionBindings(['happy', 'shy']).hasNativeBlush).toBe(true);
  });

  it('synthesizes fallback expressions when absent and preserves native blush/pout/smirk without viseme clash', () => {
    const fallbackBindings = resolveVrmExpressionBindings([
      'happy',
      'angry',
      'sad',
      'relaxed',
      'blinkLeft',
      'ou',
    ]);
    const logical = createZeroExpressionStateMap();
    logical.pout = 0.8;
    logical.blush = 0.7;
    logical.smirk = 0.5;

    const out = createSynthesizedVrmWeights();
    synthesizeVrmWeightsInPlace(
      logical,
      { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 },
      0,
      fallbackBindings,
      out,
    );

    expect(out.channels.sad).toBeGreaterThan(0.2);
    expect(out.channels.angry).toBeGreaterThan(0.15);
    expect(out.visemes.ou).toBeGreaterThan(0.15);
    expect(out.channels.happy).toBeGreaterThan(0.2);
    expect(out.channels.blinkLeft).toBeGreaterThan(0.05);
    expect(out.shyPostureFallbackBoost).toBeCloseTo(0.7, 5);

    const nativeBindings = resolveVrmExpressionBindings([
      'happy',
      'angry',
      'sad',
      'relaxed',
      'ou',
      '赤面',
      'pout',
      'smirk',
    ]);
    expect(nativeBindings.hasNativeBlush).toBe(true);
    expect(nativeBindings.hasNativePout).toBe(true);
    expect(nativeBindings.hasNativeSmirk).toBe(true);

    const nativeLogical = createZeroExpressionStateMap();
    nativeLogical.blush = 0.65;
    nativeLogical.pout = 0.75;
    nativeLogical.smirk = 0.4;

    const nativeOut = createSynthesizedVrmWeights();
    synthesizeVrmWeightsInPlace(
      nativeLogical,
      { aa: 0.8, ih: 0, ou: 0, ee: 0, oh: 0 },
      0.8,
      nativeBindings,
      nativeOut,
    );

    expect(nativeOut.channels.blush).toBeCloseTo(0.65, 5);
    expect(nativeOut.channels.pout).toBeCloseTo(0.75, 5);
    expect(nativeOut.channels.smirk).toBeCloseTo(0.4, 5);
    expect(nativeOut.shyPostureFallbackBoost).toBe(0);
    expect(nativeOut.visemes.ou).toBe(0);
  });
});
