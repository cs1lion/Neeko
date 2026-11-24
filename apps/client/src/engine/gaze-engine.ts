import type { GazeTarget } from '@neeko/protocol';
import { clamp, damp, SpringScalar } from './math.js';
import type { GazeFrameOutput, Rng } from './types.js';

const MAX_EYE_YAW_RAD = 0.28; // ~16 deg
const MAX_EYE_PITCH_RAD = 0.20; // ~11.5 deg
const MAX_HEAD_YAW_RAD = 0.36; // ~20.5 deg
const MAX_HEAD_PITCH_RAD = 0.22; // ~12.6 deg

/**
 * Procedural gaze & head LookAt engine with:
 * - Natural micro-saccades (deterministic PRNG)
 * - Protocol GazeTarget modes ('camera' | 'point' | 'wander' | 'avoid')
 * - Touch-drag follow with playful 'avoid' tsundere resistance
 * - Realistic fast-eye / lazy-head tracking split
 */
export class GazeEngine {
  private readonly rng: Rng;
  private readonly eyeYawSpring = new SpringScalar(0);
  private readonly eyePitchSpring = new SpringScalar(0);
  private readonly headYawSpring = new SpringScalar(0);
  private readonly headPitchSpring = new SpringScalar(0);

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
  ): void {
    if (dt > 0) {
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
          this.wanderTimerSec = 1.6 + this.rng() * 2.4;
          this.wanderX = (this.rng() * 2 - 1) * 0.65;
          this.wanderY = (this.rng() * 2 - 1) * 0.35;
        }
      }

      if (this.pokeGlanceTimerSec > 0) {
        this.pokeGlanceTimerSec = Math.max(0, this.pokeGlanceTimerSec - dt);
      }
    }

    // 1. Base target from AvatarCommand.gazeTarget
    let baseX = 0;
    let baseY = 0;
    switch (gazeTarget.mode) {
      case 'camera':
        baseX = clamp(gazeTarget.x * 0.35, -1, 1);
        baseY = clamp(gazeTarget.y * 0.35, -1, 1);
        break;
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

    // 2. Arbitrate touch drag & poke glance against protocol gaze mode
    let targetEyeX = baseX;
    let targetEyeY = baseY;
    let targetHeadX = baseX;
    let targetHeadY = baseY;

    const clampedTouchX = clamp(touchX, -1, 1);
    const clampedTouchY = clamp(touchY, -1, 1);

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
    }

    // 3. Add micro-saccades to eyes (subtly reduced while actively finger-tracking)
    const saccadeScale = touchDragActive ? 0.35 : 1;
    const desiredEyeYaw = clamp((targetEyeX + this.saccadeX * saccadeScale) * MAX_EYE_YAW_RAD, -MAX_EYE_YAW_RAD, MAX_EYE_YAW_RAD);
    const desiredEyePitch = clamp((targetEyeY + this.saccadeY * saccadeScale) * MAX_EYE_PITCH_RAD, -MAX_EYE_PITCH_RAD, MAX_EYE_PITCH_RAD);

    // VRM Normalized Bone head: +Y turns to model's left (viewer right = +screenX),
    // +X nods head DOWN (opposite of +screenY upward!).
    const desiredHeadYaw = clamp(targetHeadX * MAX_HEAD_YAW_RAD, -MAX_HEAD_YAW_RAD, MAX_HEAD_YAW_RAD);
    const desiredHeadPitch = clamp(-targetHeadY * MAX_HEAD_PITCH_RAD, -MAX_HEAD_PITCH_RAD, MAX_HEAD_PITCH_RAD);

    // Eyes snap faster; head follows smoothly with organic lag
    out.eyeYaw = this.eyeYawSpring.step(desiredEyeYaw, dt, 20, 0.88);
    out.eyePitch = this.eyePitchSpring.step(desiredEyePitch, dt, 20, 0.88);
    out.headYaw = this.headYawSpring.step(desiredHeadYaw, dt, 7.5, 0.92);
    out.headPitch = this.headPitchSpring.step(desiredHeadPitch, dt, 7.5, 0.92);
    out.torsoYaw = 0;

    // Subtle parallax target for Companion camera
    const parallaxTargetX = touchDragActive ? clampedTouchX : 0;
    const parallaxTargetY = touchDragActive ? clampedTouchY : 0;
    this.parallaxX = damp(this.parallaxX, parallaxTargetX, 5.0, dt);
    this.parallaxY = damp(this.parallaxY, parallaxTargetY, 5.0, dt);
    out.parallaxX = this.parallaxX;
    out.parallaxY = this.parallaxY;
  }
}
