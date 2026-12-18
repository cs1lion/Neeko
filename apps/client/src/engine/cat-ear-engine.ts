import type { EarDirectiveToken } from '@neeko/protocol';
import { clamp, clampDt, damp, smoothstep, SpringScalar } from './math.js';
import type { EulerMutable, EyeVfxChannel, HeadVfxChannel, LifeMode, Rng } from './types.js';

const DEG_TO_RAD = Math.PI / 180;
const TWO_PI = Math.PI * 2;

const IDLE_TWITCH_MIN_SEC = 6.0;
const IDLE_TWITCH_RANGE_SEC = 6.0;
const IDLE_TWITCH_DURATION_SEC = 0.14;

const SACCADE_SNAP_THRESHOLD_RAD = 0.08;
const SACCADE_SNAP_DURATION_SEC = 0.18;
const SACCADE_DECAY_SEC = 0.22;

const HAPPY_FLICK_DURATION_SEC = 0.45;
const SURPRISED_SNAP_DURATION_SEC = 0.08;
const SURPRISED_PERK_END_SEC = 0.28;

const HIGHLIGHT_SPRING_OMEGA = 22;
const HIGHLIGHT_SPRING_ZETA = 0.42;
const MAX_HIGHLIGHT_SHIFT_MM = 0.28;
const MAX_HIGHLIGHT_UV_OFFSET = 0.012;

export type CatEarStateId =
  | 'warm_neutral'
  | 'saccade_snap'
  | 'curiosity'
  | 'happy_flick'
  | 'task_focus'
  | 'smug_tilt'
  | 'pout_anger'
  | 'surprised_perk'
  | 'gloom_droop'
  | 'tearful_flutter'
  | 'idle_twitch';

export interface CatEarStepInput {
  dt: number;
  elapsedSec: number;
  breathingPhase: number;
  lifeMode: LifeMode;
  eyeYaw: number;
  eyePitch: number;
  headRollRad: number;
  blink: number;
  happy: number;
  angry: number;
  sad: number;
  surprised: number;
  pout: number;
  smirk: number;
  blush: number;
  jitoHalfLid?: number;
  tearGlint?: number;
  browOuterUp?: number;
  headVfx: HeadVfxChannel | null;
  eyeVfx: EyeVfxChannel | null;
  gazeAvoidActive?: boolean;
  tripRecoverActive?: boolean;
  eurekaActive?: boolean;
  badgeThinkingPulse?: boolean;
  mouseHoverActive?: boolean;
  earDirective?: EarDirectiveToken | null;
  /** Pre-speech anticipation micro ear lift (radians), additive and bounded. */
  anticipationEarLift?: number;
}

export interface CatEarFrameOutput {
  activeState: CatEarStateId;
  leftEar: EulerMutable;
  rightEar: EulerMutable;
  ahoge: EulerMutable;
  earCuff: EulerMutable;
  highlightShiftXMm: number;
  highlightShiftYMm: number;
  highlightUvOffsetX: number;
  highlightUvOffsetY: number;
  idleTwitchSide: 'none' | 'left' | 'right';
}

export function createInitialCatEarFrameOutput(): CatEarFrameOutput {
  return {
    activeState: 'warm_neutral',
    leftEar: { x: 0, y: 0, z: 0 },
    rightEar: { x: 0, y: 0, z: 0 },
    ahoge: { x: 0, y: 0, z: 0 },
    earCuff: { x: 0, y: 0, z: 0 },
    highlightShiftXMm: 0,
    highlightShiftYMm: 0,
    highlightUvOffsetX: 0,
    highlightUvOffsetY: 0,
    idleTwitchSide: 'none',
  };
}

/**
 * AIRI-inspired segmented saccade interval distribution:
 * - 55% quick micro-glances (0.38–1.10s)
 * - 33% medium attentive holds (1.10–2.55s)
 * - 12% long calm stares (2.55–4.50s)
 */
export function sampleSegmentedSaccadeIntervalSec(rng: Rng): number {
  const u = clamp(rng(), 0, 0.999999);
  if (u < 0.55) {
    return 0.38 + (u / 0.55) * 0.72;
  }
  if (u < 0.88) {
    return 1.1 + ((u - 0.55) / 0.33) * 1.45;
  }
  return 2.55 + ((u - 0.88) / 0.12) * 1.95;
}

/**
 * Pure TypeScript, zero-allocation procedural Cat-Ear, Ear-Cuff, Ahoge, and
 * Eye Highlight saccade micro-jiggle solver implementing FACIAL_EYE_RIG_SPEC §4.3 & §5.
 */
export class CatEarEngine {
  private readonly rng: Rng;

  private readonly leftPitchSpring = new SpringScalar(0);
  private readonly leftYawSpring = new SpringScalar(0);
  private readonly leftRollSpring = new SpringScalar(2 * DEG_TO_RAD);

  private readonly rightPitchSpring = new SpringScalar(0);
  private readonly rightYawSpring = new SpringScalar(0);
  private readonly rightRollSpring = new SpringScalar(-2 * DEG_TO_RAD);

  private readonly ahogePitchSpring = new SpringScalar(0);
  private readonly ahogeRollSpring = new SpringScalar(0);
  private readonly earCuffRollSpring = new SpringScalar(0);

  private readonly hlSpringX = new SpringScalar(0);
  private readonly hlSpringY = new SpringScalar(0);

  private prevEyeYaw = 0;
  private prevEyePitch = 0;
  private hasPrevEye = false;

  private saccadeRemainingSec = 0;
  private saccadeDirSign = 1;

  private happyFlickActive = false;
  private happyFlickElapsedSec = 0;
  private wasHappyActive = false;

  private surprisedActive = false;
  private surprisedElapsedSec = 0;
  private wasSurprisedActive = false;

  private toolTwitchRemainingSec = 0;
  private wasBadgePulse = false;

  private timeUntilIdleTwitchSec: number;
  private idleTwitchRemainingSec = 0;
  private idleTwitchSide: 'none' | 'left' | 'right' = 'none';

  private highlightGate = 1;

  constructor(rng: Rng) {
    this.rng = rng;
    this.timeUntilIdleTwitchSec = this.sampleIdleTwitchDelay();
  }

  private sampleIdleTwitchDelay(): number {
    return IDLE_TWITCH_MIN_SEC + this.rng() * IDLE_TWITCH_RANGE_SEC;
  }

  public touchEar(side: 'left' | 'right'): void {
    // A short impulse lets the existing springs return to the current emotional pose.
    const pitch = side === 'left' ? this.leftPitchSpring : this.rightPitchSpring;
    const roll = side === 'left' ? this.leftRollSpring : this.rightRollSpring;
    pitch.velocity = -6;
    roll.velocity = side === 'left' ? 9 : -9;
  }

  public getTimeUntilIdleTwitchSec(): number {
    return this.timeUntilIdleTwitchSec;
  }

  public step(rawInput: CatEarStepInput, out: CatEarFrameOutput): void {
    const dt = clampDt(rawInput.dt);
    const eyeYaw = Number.isFinite(rawInput.eyeYaw) ? rawInput.eyeYaw : 0;
    const eyePitch = Number.isFinite(rawInput.eyePitch) ? rawInput.eyePitch : 0;

    let deltaEyeYaw = 0;
    let deltaEyePitch = 0;
    if (this.hasPrevEye) {
      deltaEyeYaw = eyeYaw - this.prevEyeYaw;
      deltaEyePitch = eyePitch - this.prevEyePitch;
    } else {
      this.hasPrevEye = true;
    }
    this.prevEyeYaw = eyeYaw;
    this.prevEyePitch = eyePitch;

    const ed = rawInput.earDirective ?? null;
    const happyTrigger =
      ed === 'happy_flick' ||
      rawInput.happy > 0.45 ||
      rawInput.eyeVfx === 'star_eyes' ||
      rawInput.eurekaActive === true;
    const surprisedTrigger =
      ed === 'perk' || rawInput.surprised > 0.45 || rawInput.tripRecoverActive === true;
    const gloomActive =
      ed === 'droop' || rawInput.eyeVfx === 'dark_eyes' || rawInput.sad > 0.55;
    const angerOrPoutActive =
      ed === 'airplane' ||
      rawInput.pout > 0.45 ||
      rawInput.angry > 0.45 ||
      rawInput.headVfx === 'vfx_anger' ||
      rawInput.gazeAvoidActive === true;
    const tearfulActive =
      ed === 'flutter' ||
      (rawInput.tearGlint ?? 0) > 0.3 ||
      (rawInput.mouseHoverActive === true && rawInput.blush > 0.6);
    const smugActive =
      ed === 'smug' ||
      rawInput.smirk > 0.45 ||
      ((rawInput.jitoHalfLid ?? 0) > 0.45 && !gloomActive && !angerOrPoutActive);
    const curiosityActive =
      ed === 'curious' ||
      rawInput.headVfx === 'vfx_question' ||
      Math.abs(rawInput.headRollRad) > 0.04 ||
      (rawInput.browOuterUp ?? 0) > 0.35;
    const taskFocusActive = ed === 'task_focus' || rawInput.lifeMode === 'task_focus';

    if (dt > 0) {
      // Saccade impulse tracking
      if (Math.abs(deltaEyeYaw) > SACCADE_SNAP_THRESHOLD_RAD || ed === 'radar') {
        this.saccadeRemainingSec = SACCADE_SNAP_DURATION_SEC + SACCADE_DECAY_SEC;
        this.saccadeDirSign = deltaEyeYaw !== 0 ? (deltaEyeYaw >= 0 ? 1 : -1) : this.saccadeDirSign;
      } else if (this.saccadeRemainingSec > 0) {
        this.saccadeRemainingSec = Math.max(0, this.saccadeRemainingSec - dt);
      }

      // Happy double-flick latch
      if (happyTrigger && !this.wasHappyActive) {
        this.happyFlickActive = true;
        this.happyFlickElapsedSec = 0;
      }
      this.wasHappyActive = happyTrigger;
      if (this.happyFlickActive) {
        this.happyFlickElapsedSec += dt;
        if (
          !happyTrigger &&
          (this.happyFlickElapsedSec >= HAPPY_FLICK_DURATION_SEC ||
            taskFocusActive ||
            smugActive)
        ) {
          this.happyFlickActive = false;
        }
      }

      // Surprised snap-back -> perk latch
      if (surprisedTrigger && !this.wasSurprisedActive) {
        this.surprisedActive = true;
        this.surprisedElapsedSec = 0;
      }
      this.wasSurprisedActive = surprisedTrigger;
      if (this.surprisedActive) {
        this.surprisedElapsedSec += dt;
        if (!surprisedTrigger && this.surprisedElapsedSec >= SURPRISED_PERK_END_SEC) {
          this.surprisedActive = false;
        }
      }

      // Tool event micro-twitch in task_focus
      const badgePulse = rawInput.badgeThinkingPulse === true;
      if (badgePulse && !this.wasBadgePulse) {
        this.toolTwitchRemainingSec = 0.22;
      } else if (this.toolTwitchRemainingSec > 0) {
        this.toolTwitchRemainingSec = Math.max(0, this.toolTwitchRemainingSec - dt);
      }
      this.wasBadgePulse = badgePulse;

      // Idle ear_twitch ripple (suppressed when gloomy or angry)
      const canIdleTwitch =
        !gloomActive &&
        !angerOrPoutActive &&
        !surprisedTrigger &&
        !tearfulActive &&
        !happyTrigger &&
        !taskFocusActive;
      if (this.idleTwitchRemainingSec > 0) {
        this.idleTwitchRemainingSec = Math.max(0, this.idleTwitchRemainingSec - dt);
        if (this.idleTwitchRemainingSec === 0) {
          this.idleTwitchSide = 'none';
        }
      } else if (ed === 'twitch') {
        this.idleTwitchRemainingSec = IDLE_TWITCH_DURATION_SEC;
        this.idleTwitchSide = this.rng() < 0.5 ? 'left' : 'right';
      } else if (canIdleTwitch) {
        this.timeUntilIdleTwitchSec -= dt;
        if (this.timeUntilIdleTwitchSec <= 0) {
          this.timeUntilIdleTwitchSec = this.sampleIdleTwitchDelay();
          this.idleTwitchRemainingSec = IDLE_TWITCH_DURATION_SEC;
          this.idleTwitchSide = this.rng() < 0.5 ? 'left' : 'right';
        }
      }
    }

    // Determine primary state & base ear/ahoge targets (in degrees first, then converted)
    let state: CatEarStateId = 'warm_neutral';
    let lPitchDeg = 0;
    let lYawDeg = 0;
    let lRollDeg = 2;
    let rPitchDeg = 0;
    let rYawDeg = 0;
    let rRollDeg = -2;
    let ahogePitchDeg = Math.sin(rawInput.breathingPhase * 0.5) * 3.0;
    let ahogeRollDeg = 0;
    let omega = 16;
    let zeta = 0.68;

    // Slow breathing sway (±1.5°)
    const breathSwayDeg = Math.sin(rawInput.breathingPhase) * 1.5;
    lRollDeg += breathSwayDeg;
    rRollDeg -= breathSwayDeg;

    if (gloomActive) {
      state = 'gloom_droop';
      lPitchDeg = -26;
      rPitchDeg = -26;
      lRollDeg = 34;
      rRollDeg = -34;
      ahogePitchDeg = -22;
      omega = 7.5;
      zeta = 0.92; // high drag (0.85+ feeling, zero bounce)
    } else if (surprisedTrigger || this.surprisedActive) {
      state = 'surprised_perk';
      if (this.surprisedElapsedSec < SURPRISED_SNAP_DURATION_SEC) {
        lPitchDeg = -14;
        rPitchDeg = -14;
      } else {
        lPitchDeg = 16;
        rPitchDeg = 16;
      }
      lRollDeg = 2;
      rRollDeg = -2;
      ahogePitchDeg = 24;
      omega = 26;
      zeta = 0.52;
    } else if (angerOrPoutActive) {
      state = 'pout_anger';
      lPitchDeg = -18;
      rPitchDeg = -18;
      lRollDeg = 28;
      rRollDeg = -28;
      lYawDeg = -12;
      rYawDeg = 12;
      const quiver =
        rawInput.headVfx === 'vfx_anger' ? Math.sin(rawInput.elapsedSec * TWO_PI * 11) * 3.5 : 0;
      ahogePitchDeg = 10 + quiver;
      omega = 20;
      zeta = 0.65;
    } else if (tearfulActive) {
      state = 'tearful_flutter';
      const flutter = Math.sin(rawInput.elapsedSec * TWO_PI * 4) * 3.0;
      lPitchDeg = -12 + flutter;
      rPitchDeg = -12 - flutter;
      lRollDeg = 20;
      rRollDeg = -20;
      ahogePitchDeg = -10;
      omega = 15;
      zeta = 0.65;
    } else if (happyTrigger || this.happyFlickActive) {
      state = 'happy_flick';
      const flickGate =
        this.happyFlickElapsedSec <= HAPPY_FLICK_DURATION_SEC
          ? Math.sin(this.happyFlickElapsedSec * TWO_PI * 6.5) * 4.0
          : 0;
      lPitchDeg = 10 + flickGate;
      rPitchDeg = 10 + flickGate;
      lRollDeg = 3;
      rRollDeg = -3;
      const bulbOsc =
        rawInput.headVfx === 'vfx_bulb' || rawInput.eurekaActive
          ? Math.sin(rawInput.elapsedSec * 9.0) * 4.0
          : 0;
      ahogePitchDeg = 15 + bulbOsc;
      omega = 22;
      zeta = 0.56;
    } else if (smugActive) {
      state = 'smug_tilt';
      lPitchDeg = -8;
      rPitchDeg = -6;
      lRollDeg = 6;
      rRollDeg = -6;
      ahogePitchDeg = -6;
      omega = 13;
      zeta = 0.74;
    } else if (taskFocusActive) {
      state = 'task_focus';
      const toolTwitch =
        this.toolTwitchRemainingSec > 0
          ? Math.sin((this.toolTwitchRemainingSec / 0.22) * Math.PI) * 5.0
          : 0;
      lPitchDeg = -12 + toolTwitch;
      rPitchDeg = -12 + toolTwitch;
      lRollDeg = 16;
      rRollDeg = -16;
      ahogePitchDeg = -8;
      omega = 15;
      zeta = 0.72;
    } else if (curiosityActive) {
      state = 'curiosity';
      const tiltLeft = rawInput.headRollRad >= 0;
      if (tiltLeft) {
        lPitchDeg = 8;
        rPitchDeg = -6;
        rRollDeg = -10;
        ahogeRollDeg = 12;
      } else {
        rPitchDeg = 8;
        lPitchDeg = -6;
        lRollDeg = 10;
        ahogeRollDeg = -12;
      }
      omega = 17;
      zeta = 0.64;
    } else if (this.idleTwitchRemainingSec > 0 && this.idleTwitchSide !== 'none') {
      state = 'idle_twitch';
      const phase = 1 - this.idleTwitchRemainingSec / IDLE_TWITCH_DURATION_SEC;
      const pulse = Math.sin(phase * Math.PI) * 14.0;
      if (this.idleTwitchSide === 'left') {
        lPitchDeg += pulse;
      } else {
        rPitchDeg += pulse;
      }
      ahogePitchDeg += Math.sin(phase * Math.PI) * 3.0;
      omega = 28;
      zeta = 0.58;
    }

    // Additive saccade micro-orientation twitch (when not gloomy)
    if (!gloomActive && this.saccadeRemainingSec > 0) {
      const totalWindow = SACCADE_SNAP_DURATION_SEC + SACCADE_DECAY_SEC;
      const elapsedSaccade = totalWindow - this.saccadeRemainingSec;
      const env =
        elapsedSaccade < SACCADE_SNAP_DURATION_SEC
          ? 1.0
          : 1.0 - smoothstep(SACCADE_SNAP_DURATION_SEC, totalWindow, elapsedSaccade);
      if (this.saccadeDirSign > 0) {
        lPitchDeg += 4.0 * env;
        lYawDeg += 3.0 * env;
      } else {
        rPitchDeg += 4.0 * env;
        rYawDeg -= 3.0 * env;
      }
      ahogeRollDeg -= (eyeYaw * 0.12) / DEG_TO_RAD;
      if (state === 'warm_neutral') {
        state = 'saccade_snap';
      }
    }

    // Additive pre-speech anticipation micro ear lift (zero when inactive)
    const anticipationLift = Math.max(0, rawInput.anticipationEarLift ?? 0);
    if (anticipationLift > 0) {
      const liftDeg = clamp(anticipationLift / DEG_TO_RAD, 0, 8);
      lPitchDeg += liftDeg;
      rPitchDeg += liftDeg;
      lYawDeg += liftDeg * 0.35;
      rYawDeg -= liftDeg * 0.35;
      ahogePitchDeg += liftDeg * 0.4;
    }

    // Step ear & ahoge springs
    out.activeState = state;
    out.idleTwitchSide = this.idleTwitchSide;

    out.leftEar.x = this.leftPitchSpring.step(lPitchDeg * DEG_TO_RAD, dt, omega, zeta);
    out.leftEar.y = this.leftYawSpring.step(lYawDeg * DEG_TO_RAD, dt, omega, zeta);
    out.leftEar.z = this.leftRollSpring.step(lRollDeg * DEG_TO_RAD, dt, omega, zeta);

    out.rightEar.x = this.rightPitchSpring.step(rPitchDeg * DEG_TO_RAD, dt, omega, zeta);
    out.rightEar.y = this.rightYawSpring.step(rYawDeg * DEG_TO_RAD, dt, omega, zeta);
    out.rightEar.z = this.rightRollSpring.step(rRollDeg * DEG_TO_RAD, dt, omega, zeta);

    out.ahoge.x = this.ahogePitchSpring.step(ahogePitchDeg * DEG_TO_RAD, dt, omega * 1.05, zeta * 0.9);
    out.ahoge.y = 0;
    out.ahoge.z = this.ahogeRollSpring.step(ahogeRollDeg * DEG_TO_RAD, dt, omega * 1.05, zeta * 0.9);

    // Passive ear-cuff sway trailing left ear roll
    out.earCuff.x = out.leftEar.x * 0.35;
    out.earCuff.y = 0;
    out.earCuff.z = this.earCuffRollSpring.step(out.leftEar.z * 0.65, dt, 11, 0.55);

    // Eye highlight saccade micro-jiggle springs (FACIAL_EYE_RIG_SPEC §4.3)
    const shouldSuppressHl =
      rawInput.blink > 0.35 ||
      rawInput.eyeVfx === 'dark_eyes' ||
      rawInput.eyeVfx === 'spiral_eyes';
    const targetGate = shouldSuppressHl ? 0 : 1;
    this.highlightGate = dt > 0 ? damp(this.highlightGate, targetGate, 18, dt) : targetGate;

    // Velocity kick from eye saccade deltas + subtle breathing ripple
    if (dt > 0) {
      this.hlSpringX.velocity += clamp(deltaEyeYaw * 16.0, -3.5, 3.5);
      this.hlSpringY.velocity += clamp(deltaEyePitch * 16.0, -3.5, 3.5);
    }
    const breathRippleY = Math.sin(rawInput.breathingPhase * 2.0) * 0.04;
    const rawHlX = this.hlSpringX.step(0, dt, HIGHLIGHT_SPRING_OMEGA, HIGHLIGHT_SPRING_ZETA);
    const rawHlY = this.hlSpringY.step(breathRippleY, dt, HIGHLIGHT_SPRING_OMEGA, HIGHLIGHT_SPRING_ZETA);

    const gatedX = clamp(rawHlX, -1, 1) * this.highlightGate;
    const gatedY = clamp(rawHlY, -1, 1) * this.highlightGate;

    out.highlightShiftXMm = clamp(gatedX * MAX_HIGHLIGHT_SHIFT_MM, -MAX_HIGHLIGHT_SHIFT_MM, MAX_HIGHLIGHT_SHIFT_MM);
    out.highlightShiftYMm = clamp(gatedY * MAX_HIGHLIGHT_SHIFT_MM, -MAX_HIGHLIGHT_SHIFT_MM, MAX_HIGHLIGHT_SHIFT_MM);
    out.highlightUvOffsetX = clamp(gatedX * MAX_HIGHLIGHT_UV_OFFSET, -MAX_HIGHLIGHT_UV_OFFSET, MAX_HIGHLIGHT_UV_OFFSET);
    out.highlightUvOffsetY = clamp(gatedY * MAX_HIGHLIGHT_UV_OFFSET, -MAX_HIGHLIGHT_UV_OFFSET, MAX_HIGHLIGHT_UV_OFFSET);
  }
}
