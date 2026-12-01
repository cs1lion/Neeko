import { BONE_LIMITS, createZeroBonePoseMap, writeRelaxedIdlePose } from './gesture-engine.js';
import { clamp, damp } from './math.js';
import {
  NORMALIZED_BONE_NAMES,
  type BonePoseMap,
  type ChoreographyMotionSlot,
  type StageMotionInput,
} from './types.js';

export const MOTION_CROSS_FADE_SEC = 0.35;
export const AVATAR_FADE_IN_SEC = 0.45;

/**
 * Pure TypeScript procedural base-motion fallback & cross-fade engine (zero GC).
 * Covers all 6 standard motion slots (`idle`, `walk`, `sit_idle`, `wave`, `stretch`,
 * `hands_on_hips`) plus `stage_perform` rhythmic fallback when `.vrma` clips are absent.
 */
export class MotionTrackEngine {
  private readonly fromPose: BonePoseMap = createZeroBonePoseMap();
  private readonly toPose: BonePoseMap = createZeroBonePoseMap();
  private readonly blendedPose: BonePoseMap = createZeroBonePoseMap();

  private activeSlot: ChoreographyMotionSlot = 'idle';
  private crossFadeElapsedSec = MOTION_CROSS_FADE_SEC;
  private slotClockSec = 0;

  public fadeOpacity = 1;

  constructor() {
    writeRelaxedIdlePose(this.fromPose);
    writeRelaxedIdlePose(this.toPose);
    writeRelaxedIdlePose(this.blendedPose);
  }

  public resetFade(): void {
    this.fadeOpacity = 0;
  }

  public stepFade(dt: number): number {
    if (this.fadeOpacity >= 1) return 1;
    if (dt > 0) {
      this.fadeOpacity = clamp(this.fadeOpacity + dt / AVATAR_FADE_IN_SEC, 0, 1);
    }
    return this.fadeOpacity;
  }

  public isCrossFading(): boolean {
    return this.crossFadeElapsedSec < MOTION_CROSS_FADE_SEC;
  }

  public step(
    dt: number,
    slot: ChoreographyMotionSlot,
    stage: StageMotionInput,
    outBones: BonePoseMap,
  ): void {
    if (slot !== this.activeSlot) {
      // Snapshot current blended output as cross-fade source
      for (let i = 0; i < NORMALIZED_BONE_NAMES.length; i++) {
        const bone = NORMALIZED_BONE_NAMES[i]!;
        this.fromPose[bone].x = this.blendedPose[bone].x;
        this.fromPose[bone].y = this.blendedPose[bone].y;
        this.fromPose[bone].z = this.blendedPose[bone].z;
      }
      this.activeSlot = slot;
      this.crossFadeElapsedSec = 0;
      this.slotClockSec = 0;
    }

    if (dt > 0) {
      this.slotClockSec += dt;
      if (this.crossFadeElapsedSec < MOTION_CROSS_FADE_SEC) {
        this.crossFadeElapsedSec = Math.min(MOTION_CROSS_FADE_SEC, this.crossFadeElapsedSec + dt);
      }
    }

    const t = stage.active && stage.audioTimeSec !== undefined ? stage.audioTimeSec : this.slotClockSec;
    this.writeSlotPoseInPlace(slot, t, stage.beatPulse, this.toPose);

    const rawAlpha =
      MOTION_CROSS_FADE_SEC > 0 ? clamp(this.crossFadeElapsedSec / MOTION_CROSS_FADE_SEC, 0, 1) : 1;
    // Smoothstep S-curve for organic acceleration/deceleration
    const alpha = rawAlpha * rawAlpha * (3 - 2 * rawAlpha);

    for (let i = 0; i < NORMALIZED_BONE_NAMES.length; i++) {
      const bone = NORMALIZED_BONE_NAMES[i]!;
      const lim = BONE_LIMITS[bone];
      const f = this.fromPose[bone];
      const dest = this.toPose[bone];
      const x = clamp(f.x + (dest.x - f.x) * alpha, lim.minX, lim.maxX);
      const y = clamp(f.y + (dest.y - f.y) * alpha, lim.minY, lim.maxY);
      const z = clamp(f.z + (dest.z - f.z) * alpha, lim.minZ, lim.maxZ);

      this.blendedPose[bone].x = x;
      this.blendedPose[bone].y = y;
      this.blendedPose[bone].z = z;

      // Damped write into caller buffer (zero allocation)
      outBones[bone].x = dt > 0 ? damp(outBones[bone].x, x, 18, dt) : x;
      outBones[bone].y = dt > 0 ? damp(outBones[bone].y, y, 18, dt) : y;
      outBones[bone].z = dt > 0 ? damp(outBones[bone].z, z, 18, dt) : z;

      outBones[bone].x = clamp(outBones[bone].x, lim.minX, lim.maxX);
      outBones[bone].y = clamp(outBones[bone].y, lim.minY, lim.maxY);
      outBones[bone].z = clamp(outBones[bone].z, lim.minZ, lim.maxZ);
    }
  }

  private writeSlotPoseInPlace(
    slot: ChoreographyMotionSlot,
    t: number,
    beatPulse: number,
    out: BonePoseMap,
  ): void {
    writeRelaxedIdlePose(out);

    switch (slot) {
      case 'idle': {
        const sway = Math.sin(t * 0.8);
        out.hips.z = sway * 0.014;
        out.spine.z = -sway * 0.01;
        break;
      }

      case 'walk': {
        const stride = Math.sin(t * 5.2);
        const bounce = Math.abs(Math.cos(t * 5.2));
        out.hips.y = stride * 0.05;
        out.hips.z = stride * 0.025;
        out.spine.x = 0.05;
        out.spine.y = -stride * 0.04;
        // Alternating legs
        out.leftUpperLeg.x = -stride * 0.38 - 0.04;
        out.rightUpperLeg.x = stride * 0.38 - 0.04;
        out.leftLowerLeg.x = Math.max(0.05, Math.sin(t * 5.2 + 0.9) * 0.48 + 0.14);
        out.rightLowerLeg.x = Math.max(0.05, Math.sin(t * 5.2 + Math.PI + 0.9) * 0.48 + 0.14);
        out.leftFoot.x = -out.leftUpperLeg.x * 0.32;
        out.rightFoot.x = -out.rightUpperLeg.x * 0.32;
        // Counter-swing arms
        out.leftUpperArm.x = stride * 0.32 + 0.04;
        out.rightUpperArm.x = -stride * 0.32 + 0.04;
        out.leftLowerArm.y = -0.35 - bounce * 0.12;
        out.rightLowerArm.y = 0.35 + bounce * 0.12;
        break;
      }

      case 'sit_idle': {
        const swing = Math.sin(t * 1.9);
        out.spine.x = -0.04;
        out.chest.x = 0.03;
        out.head.z = Math.sin(t * 0.65) * 0.04;
        // Thighs bent forward ~82deg for sofa/desk seat contact
        out.leftUpperLeg.x = -1.36;
        out.rightUpperLeg.x = -1.36;
        out.leftUpperLeg.y = 0.06;
        out.rightUpperLeg.y = -0.06;
        // Subtle playful alternating calf swing
        out.leftLowerLeg.x = 1.24 + swing * 0.16;
        out.rightLowerLeg.x = 1.24 - swing * 0.16;
        out.leftFoot.x = 0.18 + swing * 0.08;
        out.rightFoot.x = 0.18 - swing * 0.08;
        // Hands resting comfortably near lap
        out.leftUpperArm.x = 0.24;
        out.leftUpperArm.z = -1.04;
        out.leftLowerArm.y = -0.58;
        out.rightUpperArm.x = 0.24;
        out.rightUpperArm.z = 1.04;
        out.rightLowerArm.y = 0.58;
        break;
      }

      case 'wave': {
        const wave = Math.sin(t * 6.4);
        out.head.z = -0.07;
        out.rightShoulder.z = -0.12;
        out.rightUpperArm.z = -0.42;
        out.rightUpperArm.x = 0.28;
        out.rightLowerArm.y = 1.18 + wave * 0.28;
        out.rightLowerArm.z = wave * 0.16;
        break;
      }

      case 'stretch': {
        const reach = 0.5 + 0.5 * Math.sin(Math.min(t, Math.PI / 2) * 1.4);
        out.spine.x = -0.09 * reach;
        out.chest.x = -0.08 * reach;
        out.head.x = -0.1 * reach;
        out.leftShoulder.z = 0.2 * reach;
        out.rightShoulder.z = -0.2 * reach;
        out.leftUpperArm.z = 0.85 * reach;
        out.leftUpperArm.x = 0.22 * reach;
        out.rightUpperArm.z = -0.85 * reach;
        out.rightUpperArm.x = 0.22 * reach;
        out.leftLowerArm.y = -0.25;
        out.rightLowerArm.y = 0.25;
        break;
      }

      case 'hands_on_hips': {
        out.hips.z = 0.04;
        out.spine.x = -0.04;
        out.head.z = 0.09;
        out.leftShoulder.z = 0.08;
        out.rightShoulder.z = -0.08;
        out.leftUpperArm.z = -0.56;
        out.leftUpperArm.x = 0.14;
        out.leftLowerArm.y = -1.28;
        out.rightUpperArm.z = 0.56;
        out.rightUpperArm.x = 0.14;
        out.rightLowerArm.y = 1.28;
        break;
      }

      case 'trip_recover': {
        const stumble = Math.sin(Math.min(t, 1.4) * Math.PI) * Math.exp(-t * 0.8);
        const steady = clamp((t - 0.9) / 0.8, 0, 1);
        out.spine.x = stumble * 0.16;
        out.chest.x = stumble * 0.08;
        out.head.z = stumble * 0.14;
        out.leftUpperArm.z = -0.35 + stumble * 0.4;
        out.rightUpperArm.z = 0.35 - stumble * 0.4 + steady * -0.45;
        out.rightUpperArm.x = 0.25 + steady * 0.35;
        out.rightLowerArm.y = 0.6 + steady * 0.85;
        break;
      }

      case 'peek': {
        out.spine.x = 0.12;
        out.spine.z = 0.07;
        out.head.z = -0.11;
        out.head.x = -0.07;
        out.rightUpperArm.z = 0.48;
        out.rightUpperArm.x = 0.42;
        out.rightLowerArm.y = 1.25;
        break;
      }

      case 'thinking_chin': {
        const ponder = Math.sin(t * 1.4);
        out.spine.x = 0.04;
        out.head.z = 0.12 + ponder * 0.03;
        out.head.x = 0.06;
        out.leftUpperArm.z = -0.82;
        out.leftUpperArm.x = 0.18;
        out.leftLowerArm.y = -1.15;
        out.rightUpperArm.z = 0.52;
        out.rightUpperArm.x = 0.55;
        out.rightLowerArm.y = 1.52;
        break;
      }

      case 'typing_desk': {
        const tap = Math.sin(t * 9.5);
        out.spine.x = 0.09;
        out.head.x = 0.12;
        out.leftUpperArm.z = -0.78;
        out.leftUpperArm.x = 0.48 + tap * 0.04;
        out.leftLowerArm.y = -1.18;
        out.rightUpperArm.z = 0.78;
        out.rightUpperArm.x = 0.48 - tap * 0.04;
        out.rightLowerArm.y = 1.18;
        break;
      }

      case 'adjust_glasses': {
        const lift = Math.sin(Math.min(t, 1.4) * Math.PI * 0.7);
        out.head.x = -0.05 * lift;
        out.head.z = -0.06 * lift;
        out.rightShoulder.z = -0.1 * lift;
        out.rightUpperArm.z = 0.42 - lift * 0.15;
        out.rightUpperArm.x = 0.52 + lift * 0.25;
        out.rightLowerArm.y = 1.48;
        break;
      }

      case 'shy_fidget': {
        const sway = Math.sin(t * 2.6);
        out.hips.z = sway * 0.03;
        out.spine.z = -sway * 0.04;
        out.head.z = 0.11;
        out.head.x = 0.08;
        out.leftUpperArm.z = -0.92;
        out.leftUpperArm.x = 0.28 + sway * 0.04;
        out.leftLowerArm.y = -1.12;
        out.rightUpperArm.z = 0.92;
        out.rightUpperArm.x = 0.28 - sway * 0.04;
        out.rightLowerArm.y = 1.12;
        break;
      }

      case 'cheer_jump': {
        const hop = Math.abs(Math.sin(t * 4.8));
        out.hips.y = hop * 0.09;
        out.spine.x = -0.06 * hop;
        out.head.x = -0.08 * hop;
        out.leftShoulder.z = 0.18;
        out.rightShoulder.z = -0.18;
        out.leftUpperArm.z = 0.65 + hop * 0.28;
        out.rightUpperArm.z = -0.65 - hop * 0.28;
        out.leftLowerArm.y = -0.35;
        out.rightLowerArm.y = 0.35;
        break;
      }

      case 'sleepy_nod': {
        const nod = Math.max(0, Math.sin(t * 1.1));
        out.spine.x = 0.05 * nod;
        out.head.x = 0.16 * nod;
        out.head.z = Math.sin(t * 0.55) * 0.06;
        out.leftUpperArm.z = -1.08;
        out.rightUpperArm.z = 1.08;
        break;
      }

      case 'head_pat_happy': {
        const cozy = Math.sin(Math.min(t, 2.2) * Math.PI * 0.45);
        out.head.z = 0.16 * cozy;
        out.head.x = -0.08 * cozy;
        out.leftUpperArm.z = -0.88;
        out.leftUpperArm.x = 0.32;
        out.leftLowerArm.y = -1.25;
        out.rightUpperArm.z = 0.88;
        out.rightUpperArm.x = 0.32;
        out.rightLowerArm.y = 1.25;
        break;
      }

      case 'cheek_poke_shy': {
        const flinch = Math.sin(Math.min(t, 2.0) * Math.PI * 0.5);
        out.head.y = -0.18 * flinch;
        out.head.z = 0.18 * flinch;
        out.rightUpperArm.z = 0.46;
        out.rightUpperArm.x = 0.56;
        out.rightLowerArm.y = 1.48;
        break;
      }

      case 'eureka_point': {
        const lift = Math.sin(Math.min(t, 2.2) * Math.PI * 0.45);
        out.chest.x = -0.06 * lift;
        out.head.x = -0.06 * lift;
        out.rightShoulder.z = -0.14 * lift;
        out.rightUpperArm.z = -0.58 * lift;
        out.rightUpperArm.x = 0.42 * lift;
        out.rightLowerArm.y = 0.85 * lift;
        out.leftUpperArm.z = -0.56;
        out.leftUpperArm.x = 0.14;
        out.leftLowerArm.y = -1.24;
        break;
      }

      case 'cat_ear_pose': {
        const sway = Math.sin(t * 2.2);
        out.hips.z = sway * 0.04;
        out.head.z = -sway * 0.12;
        out.leftUpperArm.z = -0.35;
        out.leftUpperArm.x = 0.48;
        out.leftLowerArm.y = -1.38;
        out.rightUpperArm.z = 0.35;
        out.rightUpperArm.x = 0.48;
        out.rightLowerArm.y = 1.38;
        break;
      }

      case 'stage_perform': {
        const groove = Math.sin(t * 4.4);
        const pulse = clamp(beatPulse, 0, 1);
        out.hips.y = groove * 0.12;
        out.hips.z = groove * 0.06;
        out.spine.y = -groove * 0.09;
        out.head.z = -groove * 0.08;
        out.head.x = pulse * 0.06;
        out.leftUpperArm.z = -0.35 + groove * 0.45 + pulse * 0.2;
        out.leftUpperArm.x = 0.26;
        out.leftLowerArm.y = -0.78 - pulse * 0.25;
        out.rightUpperArm.z = 0.35 + groove * 0.45 - pulse * 0.2;
        out.rightUpperArm.x = 0.26;
        out.rightLowerArm.y = 0.78 + pulse * 0.25;
        out.leftUpperLeg.x = -Math.max(0, groove) * 0.18;
        out.rightUpperLeg.x = -Math.max(0, -groove) * 0.18;
        out.leftLowerLeg.x = Math.max(0, groove) * 0.24;
        out.rightLowerLeg.x = Math.max(0, -groove) * 0.24;
        break;
      }
    }
  }
}
