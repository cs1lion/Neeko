import { describe, expect, it } from 'vitest';
import { createInitialEmotionState, emotionToAvatarHint } from '@neeko/protocol';
import { AvatarRuntime } from '../avatar-runtime.js';
import { createZeroExpressionStateMap } from '../expression-mapper.js';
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
  it('applies 6%–10% warm neutral baseline under calm state and smoothly yields to 0 on active emotions', () => {
    const engine = new FacialMicroLifeEngine(createSeededRng(101));
    const out = createInitialFacialMicroLifeFrameOutput();
    const expr = createZeroExpressionStateMap();
    expr.neutral = 1;

    engine.step(makeMicroInput({ dt: 0 }), expr, makeVisemes(), out);
    expect(out.baselineRelaxed).toBeGreaterThanOrEqual(0.06);
    expect(out.baselineRelaxed).toBeLessThanOrEqual(0.1);
    expect(out.baselineHappy).toBeGreaterThanOrEqual(0.06);
    expect(out.baselineHappy).toBeLessThanOrEqual(0.1);
    expect(expr.relaxed).toBeGreaterThanOrEqual(0.06);
    expect(expr.relaxed).toBeLessThanOrEqual(0.1);
    expect(expr.happy).toBeGreaterThanOrEqual(0.06);
    expect(expr.happy).toBeLessThanOrEqual(0.1);

    // Smooth monotonic transition as an opposing expression ramps up
    const midExpr = createZeroExpressionStateMap();
    midExpr.angry = 0.16;
    const midOut = createInitialFacialMicroLifeFrameOutput();
    engine.step(makeMicroInput({ dt: 0 }), midExpr, makeVisemes(), midOut);
    expect(midOut.baselineRelaxed).toBeGreaterThan(0);
    expect(midOut.baselineRelaxed).toBeLessThan(out.baselineRelaxed);

    // Full yield to 0 on strong/negative/serious expressions or strong explicit happy/relaxed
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

  it('couples downward gaze to 0.10–0.22 eyelid droop, merges via Math.max, and gives 0 droop on upward gaze', () => {
    const engine = new FacialMicroLifeEngine(createSeededRng(202));
    const out = createInitialFacialMicroLifeFrameOutput();

    // Moderate to full downward gaze -> droop scaled smoothly inside [0.10, 0.22]
    const lowExpr = createZeroExpressionStateMap();
    engine.step(makeMicroInput({ dt: 0, eyePitch: -0.06 }), lowExpr, makeVisemes(), out);
    const droopLow = out.gazeEyelidDroop;
    expect(droopLow).toBeGreaterThanOrEqual(0.1);
    expect(droopLow).toBeLessThanOrEqual(0.22);
    expect(lowExpr.blink).toBeCloseTo(droopLow, 6);

    const maxDownExpr = createZeroExpressionStateMap();
    engine.step(makeMicroInput({ dt: 0, eyePitch: -0.2 }), maxDownExpr, makeVisemes(), out);
    expect(out.gazeEyelidDroop).toBeCloseTo(0.22, 6);
    expect(out.gazeEyelidDroop).toBeGreaterThan(droopLow);
    expect(maxDownExpr.blink).toBeCloseTo(0.22, 6);

    // Math.max merge boundary: existing blink (0.85) must NOT stack with droop (0.22)
    const blinkingExpr = createZeroExpressionStateMap();
    blinkingExpr.blink = 0.85;
    engine.step(makeMicroInput({ dt: 0, eyePitch: -0.2 }), blinkingExpr, makeVisemes(), out);
    expect(blinkingExpr.blink).toBeCloseTo(0.85, 6);

    // Small existing blink (0.08) takes max -> 0.22
    const smallBlinkExpr = createZeroExpressionStateMap();
    smallBlinkExpr.blink = 0.08;
    engine.step(makeMicroInput({ dt: 0, eyePitch: -0.2 }), smallBlinkExpr, makeVisemes(), out);
    expect(smallBlinkExpr.blink).toBeCloseTo(0.22, 6);

    // Upward gaze: 0 droop and subtle eye-open/brow-lift micro-accent
    const upExpr = createZeroExpressionStateMap();
    engine.step(makeMicroInput({ dt: 0, eyePitch: 0.18 }), upExpr, makeVisemes(), out);
    expect(out.gazeEyelidDroop).toBe(0);
    expect(upExpr.blink).toBe(0);
    expect(out.upwardEyeBrighten).toBeGreaterThan(0.01);
    expect(upExpr.surprised).toBeCloseTo(out.upwardEyeBrighten, 6);

    // Upward micro-accent yields when angry, sad, or blinking
    for (const patch of [{ angry: 0.4 }, { sad: 0.4 }, { blink: 0.5 }]) {
      const blocked = { ...createZeroExpressionStateMap(), ...patch };
      engine.step(makeMicroInput({ dt: 0, eyePitch: 0.18 }), blocked, makeVisemes(), out);
      expect(out.upwardEyeBrighten).toBe(0);
    }
  });

  it('modulates active expressions within ±6% of active weight with subtle asymmetry and zero drift over 1000 frames', () => {
    const engine = new FacialMicroLifeEngine(createSeededRng(303));
    const heldHappy = 0.8;
    let minObserved = 1;
    let maxObserved = 0;
    let asymSeen = false;

    const dt = 1 / 60;
    for (let i = 0; i < 1000; i++) {
      const expr = createZeroExpressionStateMap();
      expr.happy = heldHappy;
      const phase = ((i * dt * 0.28 * Math.PI * 2) % (Math.PI * 2));
      engine.step(makeMicroInput({ dt, breathingPhase: phase }), expr, makeVisemes());

      expect(expr.happy).toBeGreaterThanOrEqual(heldHappy * 0.94);
      expect(expr.happy).toBeLessThanOrEqual(heldHappy * 1.06);
      expect(expr.happy).toBeGreaterThanOrEqual(0);
      expect(expr.happy).toBeLessThanOrEqual(1);
      if (expr.happy < minObserved) minObserved = expr.happy;
      if (expr.happy > maxObserved) maxObserved = expr.happy;
      if (Math.abs(expr.blinkLeft - expr.blinkRight) > 0.002) {
        asymSeen = true;
      }
    }

    expect(maxObserved - minObserved).toBeGreaterThan(0.05);
    expect(asymSeen).toBe(true);

    // Zero drift check: same breathingPhase yields identical modulated value after 1000 frames
    const afterExprA = createZeroExpressionStateMap();
    afterExprA.happy = heldHappy;
    engine.step(makeMicroInput({ dt: 0, breathingPhase: Math.PI / 2 }), afterExprA, makeVisemes());
    expect(afterExprA.happy).toBeCloseTo(heldHappy * 1.05, 5);
  });

  it('triggers 0.25s mouse proximity reaction with 4–6s cooldown', () => {
    const engine = new FacialMicroLifeEngine(createSeededRng(404));
    const out = createInitialFacialMicroLifeFrameOutput();

    // Entering face region triggers ~0.25s reaction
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

    // Peak near ~0.125s lifts both surprised (eye brighten) and happy (smile flash)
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
    expect(peakHappy).toBeGreaterThan(0.12);
    expect(peakSurprised).toBeGreaterThan(0.05);

    // Complete 0.25s window -> reaction finishes cleanly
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

    // Leave and re-enter within 1s -> blocked by 4–6s cooldown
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

    // Advance past max cooldown (6s) outside, then re-enter -> triggers again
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

    // Run 60 seconds of calm idle at 30fps (1800 steps)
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
    expect(maxSighOh).toBeGreaterThan(0.05);
    expect(maxSighOh).toBeLessThanOrEqual(0.085);

    // Lip-sync non-interference: simulated speech or mic amplitude >= 0.02 must NEVER let sigh alter visemes
    const speechEngine = new FacialMicroLifeEngine(createSeededRng(505));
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
      expect(visemes.oh).toBe(0.01);
      expect(visemes.aa).toBe(0.42);
      expect(out.idleRippleKind).not.toBe('sigh');
    }
  });
});

describe('AvatarRuntime + FacialMicroLife integration', () => {
  it('stays deterministic, zero-drift, and allows wantsHighFps to settle to false for 30fps idle step-down', () => {
    const a = new AvatarRuntime({ rng: createSeededRng(777) });
    const b = new AvatarRuntime({ rng: createSeededRng(777) });
    const inputs = makeRuntimeInputs();

    // Run 1000 frames of calm idle (16.67s > 6s idle step-down threshold)
    for (let i = 0; i < 1000; i++) {
      const fa = a.step(1 / 60, inputs);
      const fb = b.step(1 / 60, inputs);
      expect(fa.expressions.happy).toBe(fb.expressions.happy);
      expect(fa.expressions.relaxed).toBe(fb.expressions.relaxed);
      expect(fa.expressions.blink).toBe(fb.expressions.blink);
      for (const val of Object.values(fa.expressions)) {
        expect(Number.isFinite(val)).toBe(true);
        expect(val).toBeGreaterThanOrEqual(0);
        expect(val).toBeLessThanOrEqual(1);
      }
    }

    // After settling in calm idle, wantsHighFps MUST be false so 30fps idle step-down works
    expect(a.frame.wantsHighFps).toBe(false);
    expect(a.frame.microLife.baselineRelaxed).toBeGreaterThanOrEqual(0.06);
  });
});
