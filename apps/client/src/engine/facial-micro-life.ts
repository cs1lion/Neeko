import { clamp, damp, lerp, smoothstep } from './math.js';
import type {
  ExpressionChannel,
  ExpressionStateMap,
  EyeVfxChannel,
  FacialMicroLifeFrameOutput,
  FacialMicroLifeRippleKind,
  LipSyncSource,
  Rng,
  VisemeWeightMap,
} from './types.js';

const TWO_PI = Math.PI * 2;
const MAX_EYE_PITCH_RAD = 0.2; // Must stay aligned with GazeEngine MAX_EYE_PITCH_RAD

const BASE_WARM_RELAXED = 0.08;
const BASE_WARM_HAPPY = 0.065;
const BREATH_MOD_DEPTH = 0.05; // ±5% organic variation on active expressions

const PROXIMITY_DURATION_SEC = 0.25;
const PROXIMITY_COOLDOWN_MIN_SEC = 4.0;
const PROXIMITY_COOLDOWN_RANGE_SEC = 2.0;

const RIPPLE_MIN_INTERVAL_SEC = 6.0;
const RIPPLE_INTERVAL_RANGE_SEC = 6.0;
const RIPPLE_DURATION_SEC = 0.75;

const MODULATED_CHANNELS: readonly { ch: ExpressionChannel; phaseOffset: number }[] = [
  { ch: 'happy', phaseOffset: 0 },
  { ch: 'angry', phaseOffset: 0.4 },
  { ch: 'sad', phaseOffset: 0.8 },
  { ch: 'relaxed', phaseOffset: 0.25 },
  { ch: 'surprised', phaseOffset: 0.6 },
  { ch: 'blush', phaseOffset: 1.05 },
  { ch: 'pout', phaseOffset: 0.5 },
  { ch: 'smirk', phaseOffset: 0.9 },
];

export interface FacialMicroLifeStepInput {
  dt: number;
  breathingPhase: number;
  eyePitch: number;
  activeLipSyncSource: LipSyncSource;
  lipSyncAmplitude: number;
  mouseHoverActive: boolean;
  mouseX: number;
  mouseY: number;
  touchDragActive: boolean;
  isMoving: boolean;
  stageActive: boolean;
  cameraReflexActive: boolean;
  eyeVfx?: EyeVfxChannel | null;
  overrideBlinkActive?: boolean;
  /** M4.4 habit drift: gentle smile baseline bias in [-1, 1]. */
  smileBaseline?: number;
}

export function createInitialFacialMicroLifeFrameOutput(): FacialMicroLifeFrameOutput {
  return {
    baselineRelaxed: 0,
    baselineHappy: 0,
    gazeEyelidDroop: 0,
    upwardEyeBrighten: 0,
    proximityActive: false,
    proximityWeight: 0,
    idleRippleKind: 'none',
    idleRippleWeight: 0,
  };
}

function isInFaceVicinity(mouseX: number, mouseY: number): boolean {
  const dx = mouseX / 0.38;
  const dy = (mouseY - 0.16) / 0.38;
  return dx * dx + dy * dy <= 1;
}

/**
 * Pure TypeScript, deterministic, zero-allocation facial micro-life layer:
 * - Warm neutral baseline (6%–10% soft relaxed/happy lift that yields to active emotions)
 * - Eyelid-gaze coupling (downward gaze droop 0.10–0.22 merged via Math.max, upward brighten)
 * - Breathing-synced living expression modulation (±5% bounded variation + subtle asymmetry)
 * - Mouse face-proximity reaction (~0.25s with 4–6s cooldown) & 6–12s calm idle micro-ripples
 */
export class FacialMicroLifeEngine {
  private readonly rng: Rng;

  private asymmetryPhase = 0;

  private wasInFaceVicinity = false;
  private proximityCooldownSec = 0;
  private proximityActive = false;
  private proximityElapsedSec = 0;
  private hoverCuriosityBlend = 0;

  private timeUntilNextRippleSec: number;
  private activeRippleKind: FacialMicroLifeRippleKind = 'none';
  private rippleElapsedSec = 0;

  constructor(rng: Rng) {
    this.rng = rng;
    this.timeUntilNextRippleSec = this.sampleRippleDelay();
  }

  private sampleRippleDelay(): number {
    return RIPPLE_MIN_INTERVAL_SEC + this.rng() * RIPPLE_INTERVAL_RANGE_SEC;
  }

  private sampleProximityCooldown(): number {
    return PROXIMITY_COOLDOWN_MIN_SEC + this.rng() * PROXIMITY_COOLDOWN_RANGE_SEC;
  }

  private pickIdleRippleKind(canSigh: boolean): FacialMicroLifeRippleKind {
    const r = this.rng();
    if (canSigh) {
      if (r < 1 / 3) return 'squint';
      if (r < 2 / 3) return 'sigh';
      return 'mouth_uptick';
    }
    return r < 0.5 ? 'squint' : 'mouth_uptick';
  }

  public getTimeUntilNextRippleSec(): number {
    return this.timeUntilNextRippleSec;
  }

  public getProximityCooldownSec(): number {
    return this.proximityCooldownSec;
  }

  /**
   * Non-destructively applies micro-life onto already-computed `expressions` and `visemes`
   * for the current frame without feeding back into springs or allocating heap memory.
   */
  public step(
    input: FacialMicroLifeStepInput,
    expressions: ExpressionStateMap,
    visemes: VisemeWeightMap,
    out?: FacialMicroLifeFrameOutput,
  ): void {
    const dt = Number.isFinite(input.dt) && input.dt > 0 ? input.dt : 0;

    // Snapshot pre-micro-life expression weights for clean yield gating
    const baseHappy = expressions.happy;
    const baseAngry = expressions.angry;
    const baseSad = expressions.sad;
    const baseRelaxed = expressions.relaxed;
    const baseSurprised = expressions.surprised;
    const basePout = expressions.pout;
    const baseSmirk = expressions.smirk;
    const baseBlink = expressions.blink;

    const hasEyeVfx = input.eyeVfx !== null && input.eyeVfx !== undefined;
    const hasWink = Math.abs(expressions.blinkLeft - expressions.blinkRight) >= 0.3;
    const eyeShapingActive =
      input.overrideBlinkActive === true ||
      hasEyeVfx ||
      hasWink ||
      baseHappy >= 0.35 ||
      baseSurprised >= 0.35 ||
      baseRelaxed >= 0.55;
    const hardBlinkSuppress = input.overrideBlinkActive === true || hasEyeVfx || hasWink;

    const canSigh = input.activeLipSyncSource === 'idle' && input.lipSyncAmplitude < 0.02;
    const isCalmIdle =
      !input.isMoving &&
      !input.stageActive &&
      !input.touchDragActive &&
      Math.max(baseAngry, baseSad, baseSurprised, basePout, baseSmirk) < 0.28 &&
      baseHappy < 0.35 &&
      baseRelaxed < 0.45;

    const inFaceVicinity = input.mouseHoverActive && isInFaceVicinity(input.mouseX, input.mouseY);

    if (dt > 0) {
      this.asymmetryPhase = (this.asymmetryPhase + dt * 0.9) % TWO_PI;

      if (this.proximityCooldownSec > 0) {
        this.proximityCooldownSec = Math.max(0, this.proximityCooldownSec - dt);
      }

      if (this.proximityActive) {
        this.proximityElapsedSec += dt;
        if (this.proximityElapsedSec >= PROXIMITY_DURATION_SEC) {
          this.proximityActive = false;
          this.proximityElapsedSec = 0;
        }
      }

      if (
        inFaceVicinity &&
        !this.wasInFaceVicinity &&
        this.proximityCooldownSec <= 0 &&
        !input.touchDragActive &&
        !input.cameraReflexActive
      ) {
        this.proximityActive = true;
        this.proximityElapsedSec = Math.min(dt, 0.02);
        this.proximityCooldownSec = this.sampleProximityCooldown();
      }
      this.wasInFaceVicinity = inFaceVicinity;

      const targetCuriosity =
        inFaceVicinity && !input.touchDragActive && !input.cameraReflexActive ? 1 : 0;
      this.hoverCuriosityBlend = damp(this.hoverCuriosityBlend, targetCuriosity, 8, dt);
      if (this.hoverCuriosityBlend < 0.002 && targetCuriosity === 0) {
        this.hoverCuriosityBlend = 0;
      }

      if (this.activeRippleKind !== 'none') {
        this.rippleElapsedSec += dt;
        if (!isCalmIdle || this.rippleElapsedSec >= RIPPLE_DURATION_SEC) {
          this.activeRippleKind = 'none';
          this.rippleElapsedSec = 0;
        }
      } else if (isCalmIdle) {
        this.timeUntilNextRippleSec -= dt;
        if (this.timeUntilNextRippleSec <= 0) {
          this.timeUntilNextRippleSec = this.sampleRippleDelay();
          this.activeRippleKind = this.pickIdleRippleKind(canSigh);
          this.rippleElapsedSec = Math.min(dt, 0.02);
        }
      }
    }

    // 1. Warm Neutral Baseline (6%–10% soft relaxed/happy lift yielding smoothly to strong/negative/serious states)
    const opposingExpr = Math.max(baseAngry, baseSad, baseSurprised, basePout, baseSmirk);
    const explicitWarm = Math.max(baseHappy, baseRelaxed);
    const opposingYield = 1 - smoothstep(0.05, 0.3, opposingExpr);
    const warmYield = 1 - smoothstep(0.08, 0.38, explicitWarm);
    const baselineFactor = opposingYield * warmYield;
    const smileBaselineBias =
      typeof input.smileBaseline === 'number' && Number.isFinite(input.smileBaseline)
        ? clamp(input.smileBaseline, -1, 1)
        : 0;
    const relaxedBaselineGain = clamp(1 + 0.25 * smileBaselineBias, 0.75, 1.25);
    const happyBaselineGain = clamp(1 + 0.75 * smileBaselineBias, 0.25, 1.75);
    const baselineRelaxed = BASE_WARM_RELAXED * relaxedBaselineGain * baselineFactor;
    const baselineHappy = BASE_WARM_HAPPY * happyBaselineGain * baselineFactor;

    expressions.relaxed = clamp(expressions.relaxed + baselineRelaxed, 0, 1);
    expressions.happy = clamp(expressions.happy + baselineHappy, 0, 1);

    // 2. Living Expression Modulation (breathing-synced ±5% variation on active weights,
    //    soft-tapered upward near 1.0 so high weights don't flat-top clip at 1.0)
    for (let i = 0; i < MODULATED_CHANNELS.length; i++) {
      const entry = MODULATED_CHANNELS[i]!;
      const w = expressions[entry.ch];
      if (w > 0.005) {
        const sinVal = Math.sin(input.breathingPhase + entry.phaseOffset);
        const delta =
          sinVal >= 0
            ? Math.min(w * BREATH_MOD_DEPTH, Math.max(0, (1 - w) * 0.5)) * sinVal
            : w * BREATH_MOD_DEPTH * sinVal;
        expressions[entry.ch] = clamp(w + delta, 0, 1);
      }
    }

    // 3. Eyelid-Gaze Coupling (downward droop 0.10–0.22 merged via Math.max; upward eye-open/brow-lift)
    // Suppressed whenever eye-shaping expressions (happy, star_eyes, spiral_eyes, wink, overrideBlink)
    // are active above threshold so upper eyelids never double-clip.
    const eyePitch = Number.isFinite(input.eyePitch) ? input.eyePitch : 0;
    let gazeEyelidDroop = 0;
    let upwardEyeBrighten = 0;

    if (eyePitch < 0 && !eyeShapingActive) {
      const downRatio = clamp(-eyePitch / MAX_EYE_PITCH_RAD, 0, 1);
      gazeEyelidDroop =
        lerp(0.1, 0.22, smoothstep(0.2, 1.0, downRatio)) * smoothstep(0, 0.25, downRatio);
    }
    expressions.blink = hardBlinkSuppress
      ? 0
      : clamp(Math.max(baseBlink, gazeEyelidDroop), 0, 1);

    if (eyePitch > 0) {
      const upRatio = clamp(eyePitch / MAX_EYE_PITCH_RAD, 0, 1);
      const upYield =
        (1 - smoothstep(0.05, 0.25, Math.max(baseAngry, baseSad))) *
        (1 - smoothstep(0.05, 0.3, expressions.blink)) *
        (1 - smoothstep(0.25, 0.6, baseSurprised));
      upwardEyeBrighten = 0.045 * smoothstep(0.08, 1.0, upRatio) * upYield;
      expressions.surprised = clamp(expressions.surprised + upwardEyeBrighten, 0, 1);
    }

    // 4. Mouse face-proximity "noticed you" micro-reaction (~0.25s) + cheeky smirk/curiosity lift
    let proximityWeight = 0;
    const proxYield = 1 - smoothstep(0.05, 0.25, Math.max(baseAngry, baseSad));
    const proxBlinkYield = 1 - smoothstep(0.1, 0.45, expressions.blink);
    const smirkYield = 1 - smoothstep(0.1, 0.4, Math.max(basePout, baseSad, baseAngry));
    if (this.proximityActive) {
      const u = clamp(this.proximityElapsedSec / PROXIMITY_DURATION_SEC, 0, 1);
      proximityWeight = Math.sin(Math.PI * u);
      expressions.surprised = clamp(
        expressions.surprised + 0.075 * proximityWeight * proxYield * proxBlinkYield,
        0,
        1,
      );
      expressions.happy = clamp(
        expressions.happy + 0.095 * proximityWeight * proxYield,
        0,
        1,
      );
      expressions.smirk = clamp(
        expressions.smirk + 0.115 * proximityWeight * proxYield * smirkYield,
        0,
        1,
      );
      if (!eyeShapingActive) {
        const maxExtraLeft = Math.max(0, 1 - expressions.blink);
        expressions.blinkLeft = clamp(
          Math.max(
            expressions.blinkLeft,
            Math.min(0.045 * proximityWeight * proxYield * proxBlinkYield, maxExtraLeft),
          ),
          0,
          1,
        );
      }
    }
    if (this.hoverCuriosityBlend > 0.002) {
      const hoverLift = this.hoverCuriosityBlend * proxYield * smirkYield;
      expressions.smirk = clamp(expressions.smirk + 0.06 * hoverLift, 0, 1);
      expressions.happy = clamp(expressions.happy + 0.03 * hoverLift, 0, 1);
    }

    // 5. Calm idle micro-ripple (6–12s): cheeky squint, gentle sigh, or playful mouth uptick
    let idleRippleWeight = 0;
    if (this.activeRippleKind !== 'none') {
      const u = clamp(this.rippleElapsedSec / RIPPLE_DURATION_SEC, 0, 1);
      idleRippleWeight = Math.sin(Math.PI * u);
      switch (this.activeRippleKind) {
        case 'squint': {
          if (!eyeShapingActive) {
            const squintYield = 1 - smoothstep(0.1, 0.4, expressions.blink);
            const maxExtra = Math.max(0, 1 - expressions.blink);
            expressions.blinkLeft = clamp(
              Math.max(expressions.blinkLeft, Math.min(0.16 * idleRippleWeight * squintYield, maxExtra)),
              0,
              1,
            );
            expressions.blinkRight = clamp(
              Math.max(expressions.blinkRight, Math.min(0.09 * idleRippleWeight * squintYield, maxExtra)),
              0,
              1,
            );
          }
          expressions.relaxed = clamp(expressions.relaxed + 0.04 * idleRippleWeight, 0, 1);
          expressions.smirk = clamp(expressions.smirk + 0.055 * idleRippleWeight * smirkYield, 0, 1);
          break;
        }
        case 'sigh': {
          // Strictly gated on silent idle lip-sync so speech is never perturbed
          if (canSigh) {
            visemes.oh = clamp(Math.max(visemes.oh, 0.08 * idleRippleWeight), 0, 1);
            visemes.aa = clamp(Math.max(visemes.aa, 0.04 * idleRippleWeight), 0, 1);
          }
          expressions.relaxed = clamp(expressions.relaxed + 0.055 * idleRippleWeight, 0, 1);
          break;
        }
        case 'mouth_uptick': {
          expressions.happy = clamp(expressions.happy + 0.09 * idleRippleWeight, 0, 1);
          expressions.smirk = clamp(expressions.smirk + 0.105 * idleRippleWeight, 0, 1);
          expressions.blush = clamp(expressions.blush + 0.025 * idleRippleWeight * proxYield, 0, 1);
          break;
        }
      }
    }

    // 6. Subtle phase-shifted eyelid asymmetry (yielded during blink, eye-VFX, wink, or wide-eyed surprise)
    const openEyeGate = 1 - smoothstep(0.05, 0.4, expressions.blink);
    const surpriseGate = 1 - smoothstep(0.2, 0.55, baseSurprised);
    const asymGate = hardBlinkSuppress ? 0 : openEyeGate * surpriseGate;
    const asymAmp =
      (0.014 + 0.012 * Math.max(expressions.happy, expressions.relaxed, expressions.smirk)) *
      asymGate;
    const maxSafeAsym = Math.max(0, 1 - expressions.blink);
    const asymLeft = Math.min((0.5 + 0.5 * Math.sin(this.asymmetryPhase)) * asymAmp, maxSafeAsym);
    const asymRight = Math.min(
      (0.5 + 0.5 * Math.sin(this.asymmetryPhase + 1.35)) * asymAmp,
      maxSafeAsym,
    );
    expressions.blinkLeft = clamp(Math.max(expressions.blinkLeft, asymLeft), 0, 1);
    expressions.blinkRight = clamp(Math.max(expressions.blinkRight, asymRight), 0, 1);

    if (out) {
      out.baselineRelaxed = baselineRelaxed;
      out.baselineHappy = baselineHappy;
      out.gazeEyelidDroop = gazeEyelidDroop;
      out.upwardEyeBrighten = upwardEyeBrighten;
      out.proximityActive = this.proximityActive;
      out.proximityWeight = proximityWeight;
      out.idleRippleKind = this.activeRippleKind;
      out.idleRippleWeight = idleRippleWeight;
    }
  }
}
