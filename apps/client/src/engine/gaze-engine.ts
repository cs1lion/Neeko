import type { GazeTarget } from '@neeko/protocol';
import { clamp, damp, SpringScalar } from './math.js';
import type { ActivityFocusKind, GazeFrameOutput, LifeMode, Rng } from './types.js';

const MAX_EYE_YAW_RAD = 0.28; // ~16 deg
const MAX_EYE_PITCH_RAD = 0.20; // ~11.5 deg
const MAX_HEAD_YAW_RAD = 0.36; // ~20.5 deg
const MAX_HEAD_PITCH_RAD = 0.22; // ~12.6 deg
const MAX_TORSO_YAW_RAD = 0.16; // ~9.2 deg gentle upper-body follow

const DELAY_STEP_SEC = 0.01;
const DELAY_BUFFER_LEN = 48;
const HEAD_DELAY_SLOTS = 9; // ~90ms onset delay before head follows eyes (~200ms peak)
const TORSO_DELAY_SLOTS = 20; // ~200ms onset delay before torso follows head (~400ms peak)

export interface AttentionContext {
  lifeMode: LifeMode;
  focusKind: ActivityFocusKind;
  focusPointX: number;
  focusPointY: number;
  focusPointZ: number;
  avatarX: number;
  avatarY: number;
  avatarZ: number;
  avatarYaw: number;
  /** Eye/head height above avatar root in meters (defaults to 1.24 for backward compatibility). */
  headHeightOffsetM?: number;
  /** Optional live camera world coordinates for accurate eye-contact lock. */
  cameraX?: number;
  cameraY?: number;
  cameraZ?: number;
  /** M4.4 habit drift: gentle gaze dwell modulation in [-1, 1] (clamped). */
  gazeDwellBias?: number;
}

export interface MouseGazeContext {
  hoverActive: boolean;
  x: number;
  y: number;
  idleSec: number;
}

/**
 * Procedural gaze, biomechanical delay chain (`80ms eye -> 200ms head -> 400ms torso`),
 * and multi-source AttentionArbiter (touch > poke > mouse hover > protocol/choreo gaze > task_focus > quiet_living).
 * Zero per-frame heap allocations.
 */
export class GazeEngine {
  private readonly rng: Rng;
  private readonly eyeYawSpring = new SpringScalar(0);
  private readonly eyePitchSpring = new SpringScalar(0);
  private readonly headYawSpring = new SpringScalar(0);
  private readonly headPitchSpring = new SpringScalar(0);
  private readonly torsoYawSpring = new SpringScalar(0);

  // Pre-allocated ring buffers for biomechanical delay chain
  private readonly headDelayBufX = new Float64Array(DELAY_BUFFER_LEN);
  private readonly headDelayBufY = new Float64Array(DELAY_BUFFER_LEN);
  private readonly torsoDelayBufX = new Float64Array(DELAY_BUFFER_LEN);
  private delayWriteIdx = 0;
  private delayAccumSec = 0;

  private saccadeX = 0;
  private saccadeY = 0;
  private saccadeTimerSec = 1.2;

  private wanderX = 0;
  private wanderY = 0;
  private wanderTimerSec = 2.0;

  private parallaxX = 0;
  private parallaxY = 0;

  private pokeGlanceTimerSec = 0;
  private pokeGlanceX = 0;
  private pokeGlanceY = 0;

  // Periodic warm glance at camera during calm quiet_living
  private cameraGlanceCooldownSec = 10.5;
  private cameraGlanceActiveSec = 0;

  constructor(rng: Rng) {
    this.rng = rng;
    this.saccadeTimerSec = this.sampleSaccadeDelay();
  }

  private sampleSaccadeDelay(): number {
    return 0.85 + this.rng() * 2.35;
  }

  public triggerPokeGlance(x: number, y: number, durationSec = 0.85): void {
    this.pokeGlanceX = clamp(x, -1, 1);
    this.pokeGlanceY = clamp(y, -1, 1);
    this.pokeGlanceTimerSec = durationSec;
  }

  public step(
    dt: number,
    gazeTarget: GazeTarget,
    touchDragActive: boolean,
    touchX: number,
    touchY: number,
    out: GazeFrameOutput,
    attentionContext?: AttentionContext,
    mouseContext?: MouseGazeContext,
  ): void {
    if (dt > 0) {
      const rawDwellBias = attentionContext?.gazeDwellBias;
      const dwellBias =
        typeof rawDwellBias === 'number' && Number.isFinite(rawDwellBias)
          ? clamp(rawDwellBias, -1, 1)
          : 0;
      const wanderDwellScale = clamp(1 + 0.35 * dwellBias, 0.65, 1.35);
      const glanceOccupancyScale = clamp(1 + 0.25 * dwellBias, 0.75, 1.25);

      // Micro-saccades keep eyes alive even during static gazes
      this.saccadeTimerSec -= dt;
      if (this.saccadeTimerSec <= 0) {
        this.saccadeTimerSec = this.sampleSaccadeDelay();
        this.saccadeX = (this.rng() * 2 - 1) * 0.11;
        this.saccadeY = (this.rng() * 2 - 1) * 0.07;
      }

      if (gazeTarget.mode === 'wander') {
        this.wanderTimerSec -= dt;
        if (this.wanderTimerSec <= 0) {
          this.wanderTimerSec = (1.6 + this.rng() * 2.4) * wanderDwellScale;
          this.wanderX = (this.rng() * 2 - 1) * 0.65;
          this.wanderY = (this.rng() * 2 - 1) * 0.35;
        }
      }

      if (this.pokeGlanceTimerSec > 0) {
        this.pokeGlanceTimerSec = Math.max(0, this.pokeGlanceTimerSec - dt);
      }

      if (attentionContext && attentionContext.lifeMode === 'quiet_living' && attentionContext.focusKind !== 'camera') {
        if (this.cameraGlanceActiveSec > 0) {
          this.cameraGlanceActiveSec = Math.max(0, this.cameraGlanceActiveSec - dt);
        } else {
          this.cameraGlanceCooldownSec -= dt;
          if (this.cameraGlanceCooldownSec <= 0) {
            this.cameraGlanceActiveSec = 2.2 * glanceOccupancyScale;
            this.cameraGlanceCooldownSec = 12 + this.rng() * 6;
          }
        }
      } else {
        this.cameraGlanceActiveSec = 0;
      }
    }

    // 1. Base target from AttentionArbiter + AvatarCommand.gazeTarget
    let baseX = 0;
    let baseY = 0;
    switch (gazeTarget.mode) {
      case 'camera': {
        const headOffset =
          attentionContext?.headHeightOffsetM !== undefined &&
          Number.isFinite(attentionContext.headHeightOffsetM)
            ? attentionContext.headHeightOffsetM
            : 1.24;
        if (
          attentionContext &&
          (attentionContext.lifeMode === 'task_focus' ||
            (attentionContext.focusKind !== 'camera' && this.cameraGlanceActiveSec <= 0))
        ) {
          const dx = attentionContext.focusPointX - attentionContext.avatarX;
          const dy = attentionContext.focusPointY - (attentionContext.avatarY + headOffset);
          const dz = attentionContext.focusPointZ - attentionContext.avatarZ;
          const cosY = Math.cos(attentionContext.avatarYaw);
          const sinY = Math.sin(attentionContext.avatarYaw);
          const localX = dx * cosY - dz * sinY;
          const localZ = dx * sinY + dz * cosY;
          const horizDist = Math.hypot(localX, localZ);
          const yawRad = Math.atan2(localX, Math.max(0.25, localZ));
          const pitchRad = Math.atan2(dy, Math.max(0.25, horizDist));
          baseX = clamp(yawRad / 0.75, -1, 1);
          baseY = clamp(pitchRad / 0.55, -1, 1);
        } else if (
          attentionContext &&
          attentionContext.cameraX !== undefined &&
          attentionContext.cameraY !== undefined &&
          attentionContext.cameraZ !== undefined
        ) {
          const dx = attentionContext.cameraX - attentionContext.avatarX;
          const dy = attentionContext.cameraY - (attentionContext.avatarY + headOffset);
          const dz = attentionContext.cameraZ - attentionContext.avatarZ;
          const cosY = Math.cos(attentionContext.avatarYaw);
          const sinY = Math.sin(attentionContext.avatarYaw);
          const localX = dx * cosY - dz * sinY;
          const localZ = dx * sinY + dz * cosY;
          if (localZ > 0.1) {
            const horizDist = Math.hypot(localX, localZ);
            const yawRad = Math.atan2(localX, Math.max(0.25, localZ));
            const pitchRad = Math.atan2(dy, Math.max(0.25, horizDist));
            baseX = clamp(yawRad / 0.75 + gazeTarget.x * 0.25, -1, 1);
            baseY = clamp(pitchRad / 0.55 + gazeTarget.y * 0.25, -1, 1);
          } else {
            baseX = clamp(gazeTarget.x * 0.35, -1, 1);
            baseY = clamp(gazeTarget.y * 0.35, -1, 1);
          }
        } else {
          baseX = clamp(gazeTarget.x * 0.35, -1, 1);
          baseY = clamp(gazeTarget.y * 0.35, -1, 1);
        }
        break;
      }
      case 'point':
        baseX = clamp(gazeTarget.x, -1, 1);
        baseY = clamp(gazeTarget.y, -1, 1);
        break;
      case 'wander':
        baseX = clamp(gazeTarget.x * 0.4 + this.wanderX, -1, 1);
        baseY = clamp(gazeTarget.y * 0.4 + this.wanderY, -1, 1);
        break;
      case 'avoid': {
        // Ensure a noticeable shy/flustered aversion even if target x is near 0
        const defaultSide = gazeTarget.x >= 0 ? 0.55 : -0.55;
        baseX = Math.abs(gazeTarget.x) > 0.15 ? clamp(gazeTarget.x, -1, 1) : defaultSide;
        baseY = clamp(gazeTarget.y, -1, 1);
        break;
      }
    }

    // 2. Arbitrate touch drag > poke glance > mouse hover > protocol/choreo gaze mode
    let targetEyeX = baseX;
    let targetEyeY = baseY;
    let targetHeadX = baseX;
    let targetHeadY = baseY;

    const clampedTouchX = clamp(touchX, -1, 1);
    const clampedTouchY = clamp(touchY, -1, 1);
    const hoverActive = mouseContext?.hoverActive === true;
    const hoverIdleSec = mouseContext?.idleSec ?? 10;

    if (touchDragActive) {
      if (gazeTarget.mode === 'avoid') {
        // Tsundere resistance: head stays mostly averted while eyes steal a hesitant peek
        const avoidSign = baseX >= 0 ? 1 : -1;
        const resistPush = clampedTouchX * avoidSign < 0 ? 0.28 : 0.4;
        targetEyeX = clamp(baseX * (1 - resistPush) + clampedTouchX * resistPush, -1, 1);
        targetEyeY = clamp(baseY * 0.65 + clampedTouchY * 0.35, -1, 1);
        targetHeadX = clamp(baseX * 0.84 + clampedTouchX * 0.16, -1, 1);
        targetHeadY = clamp(baseY * 0.8 + clampedTouchY * 0.2, -1, 1);
      } else {
        targetEyeX = clampedTouchX;
        targetEyeY = clampedTouchY;
        targetHeadX = clampedTouchX * 0.9;
        targetHeadY = clampedTouchY * 0.85;
      }
    } else if (this.pokeGlanceTimerSec > 0) {
      const blend = clamp(this.pokeGlanceTimerSec / 0.85, 0, 1);
      if (gazeTarget.mode === 'avoid') {
        targetEyeX = clamp(baseX * (1 - 0.3 * blend) + this.pokeGlanceX * 0.3 * blend, -1, 1);
        targetEyeY = clamp(baseY * (1 - 0.3 * blend) + this.pokeGlanceY * 0.3 * blend, -1, 1);
      } else {
        targetEyeX = clamp(baseX * (1 - blend) + this.pokeGlanceX * blend, -1, 1);
        targetEyeY = clamp(baseY * (1 - blend) + this.pokeGlanceY * blend, -1, 1);
        targetHeadX = clamp(baseX * (1 - 0.7 * blend) + this.pokeGlanceX * 0.7 * blend, -1, 1);
        targetHeadY = clamp(baseY * (1 - 0.7 * blend) + this.pokeGlanceY * 0.7 * blend, -1, 1);
      }
    } else if (hoverActive && mouseContext && gazeTarget.mode !== 'avoid') {
      const mx = clamp(mouseContext.x, -1, 1);
      const my = clamp(mouseContext.y, -1, 1);
      if (hoverIdleSec < 3.0) {
        // Eyes lead rapidly; delayed head follows gently inside comfortable neck bounds
        targetEyeX = mx * 0.88;
        targetEyeY = my * 0.72;
        targetHeadX = mx * 0.68;
        targetHeadY = my * 0.56;
      } else {
        // Cursor still >3s: soften lingering glance while eye micro-saccades resume
        targetEyeX = mx * 0.52;
        targetEyeY = my * 0.42;
        targetHeadX = mx * 0.38;
        targetHeadY = my * 0.32;
      }
    }

    // 3. Push targets into biomechanical ring buffers (`80ms eye -> 200ms head -> 400ms torso`)
    const targetTorsoX = targetHeadX * 0.92;
    if (dt > 0) {
      this.delayAccumSec += dt;
      while (this.delayAccumSec >= DELAY_STEP_SEC) {
        this.delayAccumSec -= DELAY_STEP_SEC;
        this.delayWriteIdx = (this.delayWriteIdx + 1) % DELAY_BUFFER_LEN;
        this.headDelayBufX[this.delayWriteIdx] = targetHeadX;
        this.headDelayBufY[this.delayWriteIdx] = targetHeadY;
        this.torsoDelayBufX[this.delayWriteIdx] = targetTorsoX;
      }
    }

    const headReadIdx = (this.delayWriteIdx - HEAD_DELAY_SLOTS + DELAY_BUFFER_LEN) % DELAY_BUFFER_LEN;
    const torsoReadIdx = (this.delayWriteIdx - TORSO_DELAY_SLOTS + DELAY_BUFFER_LEN) % DELAY_BUFFER_LEN;

    // 4. Add micro-saccades to eyes (subtly reduced while actively finger/cursor tracking, full after >3s still)
    const saccadeScale =
      touchDragActive || (hoverActive && hoverIdleSec < 3.0) ? 0.3 : 1;
    const desiredEyeYaw = clamp((targetEyeX + this.saccadeX * saccadeScale) * MAX_EYE_YAW_RAD, -MAX_EYE_YAW_RAD, MAX_EYE_YAW_RAD);
    const desiredEyePitch = clamp((targetEyeY + this.saccadeY * saccadeScale) * MAX_EYE_PITCH_RAD, -MAX_EYE_PITCH_RAD, MAX_EYE_PITCH_RAD);

    // VRM Normalized Bone head: +Y turns to model's left (viewer right = +screenX),
    // +X nods head DOWN (opposite of +screenY upward!).
    const delayedHeadX = this.headDelayBufX[headReadIdx]!;
    const delayedHeadY = this.headDelayBufY[headReadIdx]!;
    const delayedTorsoX = this.torsoDelayBufX[torsoReadIdx]!;

    const desiredHeadYaw = clamp(delayedHeadX * MAX_HEAD_YAW_RAD, -MAX_HEAD_YAW_RAD, MAX_HEAD_YAW_RAD);
    const desiredHeadPitch = clamp(-delayedHeadY * MAX_HEAD_PITCH_RAD, -MAX_HEAD_PITCH_RAD, MAX_HEAD_PITCH_RAD);
    const desiredTorsoYaw = clamp(delayedTorsoX * MAX_TORSO_YAW_RAD, -MAX_TORSO_YAW_RAD, MAX_TORSO_YAW_RAD);

    // Biomechanical spring cascade: fast eyes -> delayed head -> lazy torso follow
    out.eyeYaw = this.eyeYawSpring.step(desiredEyeYaw, dt, 25, 0.88);
    out.eyePitch = this.eyePitchSpring.step(desiredEyePitch, dt, 25, 0.88);
    out.headYaw = this.headYawSpring.step(desiredHeadYaw, dt, 9.0, 0.92);
    out.headPitch = this.headPitchSpring.step(desiredHeadPitch, dt, 9.0, 0.92);
    out.torsoYaw = this.torsoYawSpring.step(desiredTorsoYaw, dt, 5.2, 0.94);

    // Subtle parallax target for Companion camera
    const parallaxTargetX = touchDragActive ? clampedTouchX : 0;
    const parallaxTargetY = touchDragActive ? clampedTouchY : 0;
    this.parallaxX = damp(this.parallaxX, parallaxTargetX, 5.0, dt);
    this.parallaxY = damp(this.parallaxY, parallaxTargetY, 5.0, dt);
    out.parallaxX = this.parallaxX;
    out.parallaxY = this.parallaxY;
  }
}
