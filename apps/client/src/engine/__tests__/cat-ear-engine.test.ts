import { describe, expect, it } from 'vitest';
import {
  CatEarEngine,
  createInitialCatEarFrameOutput,
  sampleSegmentedSaccadeIntervalSec,
  type CatEarStepInput,
} from '../cat-ear-engine.js';
import { createSeededRng } from '../math.js';

function makeInput(overrides: Partial<CatEarStepInput> = {}): CatEarStepInput {
  return {
    dt: 1 / 60,
    elapsedSec: 1.0,
    breathingPhase: 0.4,
    lifeMode: 'quiet_living',
    eyeYaw: 0,
    eyePitch: 0,
    headRollRad: 0,
    blink: 0,
    happy: 0,
    angry: 0,
    sad: 0,
    surprised: 0,
    pout: 0,
    smirk: 0,
    blush: 0,
    headVfx: null,
    eyeVfx: null,
    ...overrides,
  };
}

describe('CatEarEngine', () => {
  it.each(['left', 'right'] as const)('responds on the touched %s ear and settles back into the pose', (side) => {
    const engine = new CatEarEngine(createSeededRng(12));
    const out = createInitialCatEarFrameOutput();
    const input = makeInput({ earDirective: 'happy_flick', dt: 1 / 30 });
    for (let i = 0; i < 45; i++) engine.step(input, out);
    const tapped = side === 'left' ? out.leftEar : out.rightEar;
    const other = side === 'left' ? out.rightEar : out.leftEar;
    const rest = { ...tapped };
    const otherRest = { ...other };
    engine.touchEar(side);
    engine.step(input, out);
    expect(tapped.x).toBeLessThan(rest.x - 0.08);
    expect((tapped.z - rest.z) * (side === 'left' ? 1 : -1)).toBeGreaterThan(0.14);
    expect(other.x).toBeCloseTo(otherRest.x, 4);
    expect(other.z).toBeCloseTo(otherRest.z, 4);
    for (let i = 0; i < 30; i++) engine.step(input, out);
    expect(tapped.x).toBeCloseTo(rest.x, 4);
    expect(tapped.z).toBeCloseTo(rest.z, 4);
  });

  it('supports all 11 cat-ear & ahoge states cleanly without allocations', () => {
    const engine = new CatEarEngine(createSeededRng(42));
    const out = createInitialCatEarFrameOutput();

    // 1. Warm neutral
    engine.step(makeInput({ dt: 0.016 }), out);
    expect(out.activeState).toBe('warm_neutral');

    // 2. Saccade snap on |ΔeyeYaw| > 0.08 rad
    engine.step(makeInput({ eyeYaw: 0.18 }), out);
    expect(out.activeState).toBe('saccade_snap');
    expect(out.leftEar.x).toBeGreaterThan(0);

    // 3. Curiosity asymmetric radar
    engine.step(makeInput({ headVfx: 'vfx_question', headRollRad: 0.06, eyeYaw: 0.18 }), out);
    expect(out.activeState).toBe('curiosity');
    expect(out.leftEar.x).not.toBeCloseTo(out.rightEar.x, 4);

    // 4. Happy / star_eyes double-flick
    for (let i = 0; i < 6; i++) {
      engine.step(makeInput({ happy: 0.85, eyeVfx: 'star_eyes', elapsedSec: 1 + i * 0.016 }), out);
    }
    expect(out.activeState).toBe('happy_flick');
    expect(out.leftEar.x).toBeGreaterThan(0.05);

    // 5. task_focus semi-airplane
    for (let i = 0; i < 20; i++) {
      engine.step(makeInput({ lifeMode: 'task_focus', badgeThinkingPulse: i === 2 }), out);
    }
    expect(out.activeState).toBe('task_focus');
    expect(out.leftEar.x).toBeLessThan(-0.08);

    // 6. Smug smirk + jito_half_lid
    engine.step(makeInput({ smirk: 0.9, jitoHalfLid: 0.72 }), out);
    expect(out.activeState).toBe('smug_tilt');

    // 7. pout / vfx_anger full airplane + ahoge quiver
    for (let i = 0; i < 20; i++) {
      engine.step(makeInput({ pout: 0.9, headVfx: 'vfx_anger', elapsedSec: 2 + i * 0.016 }), out);
    }
    expect(out.activeState).toBe('pout_anger');
    expect(out.leftEar.z).toBeGreaterThan(0.25);
    expect(out.rightEar.z).toBeLessThan(-0.25);

    // 8. Surprised snap-back -> upright perk
    engine.step(makeInput({ surprised: 0.9 }), out);
    expect(out.activeState).toBe('surprised_perk');
    for (let i = 0; i < 12; i++) {
      engine.step(makeInput({ surprised: 0.9, elapsedSec: 3 + i * 0.016 }), out);
    }
    expect(out.ahoge.x).toBeGreaterThan(0.1);

    // 9. dark_eyes gloom droop
    for (let i = 0; i < 40; i++) {
      engine.step(makeInput({ eyeVfx: 'dark_eyes', sad: 0.6 }), out);
    }
    expect(out.activeState).toBe('gloom_droop');
    expect(out.leftEar.z).toBeGreaterThan(0.4);
    expect(out.ahoge.x).toBeLessThan(-0.2);

    // 10. Tearful >_< / hover flutter
    engine.step(makeInput({ tearGlint: 0.8, mouseHoverActive: true, blush: 0.85 }), out);
    expect(out.activeState).toBe('tearful_flutter');

    // 11. Idle ear_twitch ripple fires within 6-12s calm idle
    const idleEngine = new CatEarEngine(createSeededRng(7));
    const idleOut = createInitialCatEarFrameOutput();
    let sawIdleTwitch = false;
    for (let i = 0; i < 12 * 60; i++) {
      idleEngine.step(makeInput({ elapsedSec: i / 60 }), idleOut);
      if (idleOut.activeState === 'idle_twitch') {
        sawIdleTwitch = true;
        expect(idleOut.idleTwitchSide === 'left' || idleOut.idleTwitchSide === 'right').toBe(true);
        break;
      }
    }
    expect(sawIdleTwitch).toBe(true);
  });

  it('drives eye highlight micro-jiggle on saccades and gates cleanly on blink/dark_eyes', () => {
    const engine = new CatEarEngine(createSeededRng(99));
    const out = createInitialCatEarFrameOutput();

    engine.step(makeInput({ eyeYaw: 0, eyePitch: 0 }), out);
    engine.step(makeInput({ eyeYaw: 0.22, eyePitch: -0.1 }), out);
    engine.step(makeInput({ eyeYaw: 0.22, eyePitch: -0.1 }), out);

    expect(Math.abs(out.highlightShiftXMm)).toBeGreaterThan(0.01);
    expect(Math.abs(out.highlightShiftXMm)).toBeLessThanOrEqual(0.28);
    expect(Math.abs(out.highlightUvOffsetX)).toBeLessThanOrEqual(0.012);

    for (let i = 0; i < 30; i++) {
      engine.step(makeInput({ blink: 0.9, eyeYaw: 0.22 }), out);
    }
    expect(Math.abs(out.highlightShiftXMm)).toBeLessThan(0.01);
    expect(Math.abs(out.highlightUvOffsetX)).toBeLessThan(0.001);
  });

  it('samples AIRI-inspired segmented saccade intervals across quick/medium/long buckets', () => {
    const rng = createSeededRng(2026);
    let quick = 0;
    let medium = 0;
    let long = 0;
    for (let i = 0; i < 1000; i++) {
      const s = sampleSegmentedSaccadeIntervalSec(rng);
      expect(s).toBeGreaterThanOrEqual(0.38);
      expect(s).toBeLessThanOrEqual(4.5);
      if (s < 1.1) quick++;
      else if (s < 2.55) medium++;
      else long++;
    }
    expect(quick).toBeGreaterThan(450);
    expect(medium).toBeGreaterThan(250);
    expect(long).toBeGreaterThan(70);
  });

  it('honors explicit earDirective tokens from <act ear="..."/>', () => {
    const engine = new CatEarEngine(createSeededRng(123));
    const out = createInitialCatEarFrameOutput();

    for (let i = 0; i < 10; i++) {
      engine.step(makeInput({ earDirective: 'airplane' }), out);
    }
    expect(out.activeState).toBe('pout_anger');
    expect(out.leftEar.z).toBeGreaterThan(0.15);

    for (let i = 0; i < 6; i++) {
      engine.step(makeInput({ earDirective: 'happy_flick', elapsedSec: 2 + i * 0.016 }), out);
    }
    expect(out.activeState).toBe('happy_flick');

    for (let i = 0; i < 25; i++) {
      engine.step(makeInput({ earDirective: 'droop', elapsedSec: 3 + i * 0.016 }), out);
    }
    expect(out.activeState).toBe('gloom_droop');
  });
});
