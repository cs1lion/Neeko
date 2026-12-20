import type { AvatarGesture } from '@neeko/protocol';
import { RELAXED_IDLE_POSE_OVERRIDES } from '@neeko/vrm-adapter/pose-presets';
import { clamp, damp, SpringScalar } from './math.js';
import {
  NORMALIZED_BONE_NAMES,
  type BonePoseMap,
  type BreathingFrameOutput,
  type EulerMutable,
  type GazeFrameOutput,
  type NormalizedBoneName,
  type PokeZone,
} from './types.js';

export interface BoneAxisLimits {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
}

/**
 * Safety joint limits (radians) in VRM Normalized Bone space (+Z forward, +Y up, +X model left).
 * Guarantees shoulder/arm rotations never clip through the torso or hyper-extend.
 */
export const BONE_LIMITS: Readonly<Record<NormalizedBoneName, BoneAxisLimits>> = {
  hips: { minX: -0.18, maxX: 0.18, minY: -0.25, maxY: 0.25, minZ: -0.14, maxZ: 0.14 },
  spine: { minX: -0.22, maxX: 0.24, minY: -0.25, maxY: 0.25, minZ: -0.18, maxZ: 0.18 },
  chest: { minX: -0.22, maxX: 0.22, minY: -0.22, maxY: 0.22, minZ: -0.16, maxZ: 0.16 },
  upperChest: { minX: -0.18, maxX: 0.18, minY: -0.18, maxY: 0.18, minZ: -0.14, maxZ: 0.14 },
  neck: { minX: -0.25, maxX: 0.25, minY: -0.35, maxY: 0.35, minZ: -0.22, maxZ: 0.22 },
  head: { minX: -0.35, maxX: 0.35, minY: -0.52, maxY: 0.52, minZ: -0.32, maxZ: 0.32 },
  leftShoulder: { minX: -0.2, maxX: 0.2, minY: -0.22, maxY: 0.25, minZ: -0.15, maxZ: 0.32 },
  rightShoulder: { minX: -0.2, maxX: 0.2, minY: -0.25, maxY: 0.22, minZ: -0.32, maxZ: 0.15 },
  // Left arm extends along +X in T-pose: negative Z lowers arm toward body (-1.26 max down to avoid torso clip), positive Z raises it.
  leftUpperArm: { minX: -0.65, maxX: 0.85, minY: -0.65, maxY: 0.85, minZ: -1.26, maxZ: 1.15 },
  // Right arm extends along -X in T-pose: positive Z lowers arm toward body (+1.26 max down to avoid torso clip), negative Z raises it.
  rightUpperArm: { minX: -0.65, maxX: 0.85, minY: -0.85, maxY: 0.65, minZ: -1.15, maxZ: 1.26 },
  // Forearm natural elbow hinge: left bends forward with negative Y; right bends forward with positive Y.
  leftLowerArm: { minX: -0.35, maxX: 0.35, minY: -1.75, maxY: 0.08, minZ: -0.35, maxZ: 0.35 },
  rightLowerArm: { minX: -0.35, maxX: 0.35, minY: -0.08, maxY: 1.75, minZ: -0.35, maxZ: 0.35 },
  // Legs in VRM Normalized Bone space (+Z forward): negative X swings thigh forward (sitting/stepping), positive X swings back.
  leftUpperLeg: { minX: -1.55, maxX: 0.55, minY: -0.35, maxY: 0.35, minZ: -0.35, maxZ: 0.35 },
  rightUpperLeg: { minX: -1.55, maxX: 0.55, minY: -0.35, maxY: 0.35, minZ: -0.35, maxZ: 0.35 },
  // Knee hinge bends backward (positive X in VRM Normalized space).
  leftLowerLeg: { minX: -0.05, maxX: 1.75, minY: -0.15, maxY: 0.15, minZ: -0.15, maxZ: 0.15 },
  rightLowerLeg: { minX: -0.05, maxX: 1.75, minY: -0.15, maxY: 0.15, minZ: -0.15, maxZ: 0.15 },
  leftFoot: { minX: -0.55, maxX: 0.55, minY: -0.25, maxY: 0.25, minZ: -0.25, maxZ: 0.25 },
  rightFoot: { minX: -0.55, maxX: 0.55, minY: -0.25, maxY: 0.25, minZ: -0.25, maxZ: 0.25 },
};

export function createZeroBonePoseMap(): BonePoseMap {
  return {
    hips: { x: 0, y: 0, z: 0 },
    spine: { x: 0, y: 0, z: 0 },
    chest: { x: 0, y: 0, z: 0 },
    upperChest: { x: 0, y: 0, z: 0 },
    neck: { x: 0, y: 0, z: 0 },
    head: { x: 0, y: 0, z: 0 },
    leftShoulder: { x: 0, y: 0, z: 0 },
    rightShoulder: { x: 0, y: 0, z: 0 },
    leftUpperArm: { x: 0, y: 0, z: 0 },
    rightUpperArm: { x: 0, y: 0, z: 0 },
    leftLowerArm: { x: 0, y: 0, z: 0 },
    rightLowerArm: { x: 0, y: 0, z: 0 },
    leftUpperLeg: { x: 0, y: 0, z: 0 },
    rightUpperLeg: { x: 0, y: 0, z: 0 },
    leftLowerLeg: { x: 0, y: 0, z: 0 },
    rightLowerLeg: { x: 0, y: 0, z: 0 },
    leftFoot: { x: 0, y: 0, z: 0 },
    rightFoot: { x: 0, y: 0, z: 0 },
  };
}

/**
 * Populates a relaxed natural standing pose (non-T-pose) in place.
 * Called both at runtime baseline and on VRM load before SpringBone.reset().
 */
export function writeRelaxedIdlePose(out: BonePoseMap): void {
  for (let i = 0; i < NORMALIZED_BONE_NAMES.length; i++) {
    const bone = NORMALIZED_BONE_NAMES[i]!;
    out[bone].x = 0;
    out[bone].y = 0;
    out[bone].z = 0;
  }

  // Graceful asymmetric anime contrapposto stance (poised & natural, never stiff mannequin T/A-pose).
  // Rotation values live in `@neeko/vrm-adapter` so the Rendering Lab shares the exact same stance.
  for (const bone of NORMALIZED_BONE_NAMES) {
    const rotation = RELAXED_IDLE_POSE_OVERRIDES[bone];
    if (!rotation) continue;
    out[bone].x = rotation.x;
    out[bone].y = rotation.y;
    out[bone].z = rotation.z;
  }
}

function clampBoneEuler(name: NormalizedBoneName, euler: EulerMutable): void {
  const lim = BONE_LIMITS[name];
  euler.x = clamp(euler.x, lim.minX, lim.maxX);
  euler.y = clamp(euler.y, lim.minY, lim.maxY);
  euler.z = clamp(euler.z, lim.minZ, lim.maxZ);
}

/** Smoothstep eased ramp from 0 to 1 over [a, b], flat outside. */
function easeInOut(t: number, a: number, b: number): number {
  if (b <= a) return 0;
  const u = clamp((t - a) / (b - a), 0, 1);
  return u * u * (3 - 2 * u);
}

/**
 * Bow envelope for `bow_grateful`: lean forward over the first 35% of the clip,
 * hold briefly, then return upright. Pure scalar, no per-frame allocation.
 * Returns 0 once the single-shot bow has fully returned to neutral.
 */
export const BOW_DURATION_SEC = 1.6;
export function bowEnvelope(t: number): number {
  if (t <= 0) return 0;
  if (t >= BOW_DURATION_SEC) return 0;
  const lean = easeInOut(t, 0, 0.35 * BOW_DURATION_SEC);
  const returnBack = easeInOut(t, 0.55 * BOW_DURATION_SEC, BOW_DURATION_SEC);
  return Math.max(0, Math.min(1, lean - returnBack));
}

/**
 * Bounce envelope for `bounce_happy`: two small vertical hops on the toes with
 * an exponential fade-out. Pure scalar, no per-frame allocation.
 */
export const BOUNCE_DURATION_SEC = 1.8;
export function bounceEnvelope(t: number): number {
  if (t <= 0 || t >= BOUNCE_DURATION_SEC) return 0;
  const hops = Math.abs(Math.sin(2 * Math.PI * t));
  const fade = Math.exp(-Math.max(0, t - 1.4) * 0.5);
  return hops * fade;
}

interface BoneSpringTriple {
  readonly x: SpringScalar;
  readonly y: SpringScalar;
  readonly z: SpringScalar;
}

/**
 * Pure procedural Humanoid Normalized Bone pose & gesture engine.
 * Pre-allocates all target buffers and springs for zero hot-path allocations.
 */
export class GestureEngine {
  private readonly springs: Record<NormalizedBoneName, BoneSpringTriple>;
  private readonly deltaSprings: Record<NormalizedBoneName, BoneSpringTriple>;
  private readonly targets: BonePoseMap;
  private readonly baselineScratch: BonePoseMap;

  private activeGesture: AvatarGesture = 'idle';
  private gestureClockSec = 0;
  private idleSwayClockSec = 0;

  private pokeZone: PokeZone | null = null;
  private pokeTimerSec = 0;

  private hipsOffsetY = 0;
  public hipsOffsetYOut = 0;

  constructor() {
    this.targets = createZeroBonePoseMap();
    this.baselineScratch = createZeroBonePoseMap();
    writeRelaxedIdlePose(this.targets);

    const springRecord = {} as Record<NormalizedBoneName, BoneSpringTriple>;
    const deltaSpringRecord = {} as Record<NormalizedBoneName, BoneSpringTriple>;
    for (let i = 0; i < NORMALIZED_BONE_NAMES.length; i++) {
      const name = NORMALIZED_BONE_NAMES[i]!;
      const init = this.targets[name];
      springRecord[name] = {
        x: new SpringScalar(init.x),
        y: new SpringScalar(init.y),
        z: new SpringScalar(init.z),
      };
      deltaSpringRecord[name] = {
        x: new SpringScalar(0),
        y: new SpringScalar(0),
        z: new SpringScalar(0),
      };
    }
    this.springs = springRecord;
    this.deltaSprings = deltaSpringRecord;
  }

  public setGesture(gesture: AvatarGesture): void {
    if (this.activeGesture !== gesture) {
      this.activeGesture = gesture;
      this.gestureClockSec = 0;
    }
  }

  public triggerPoke(zone: PokeZone): void {
    this.pokeZone = zone;
    this.pokeTimerSec = zone === 'head' ? 0.95 : 0.75;
  }

  public isGestureTransitioning(): boolean {
    if (this.pokeTimerSec > 0) return true;
    return this.activeGesture !== 'idle' && this.gestureClockSec < 2.2;
  }

  public step(
    dt: number,
    gesture: AvatarGesture,
    breathing: BreathingFrameOutput,
    gaze: GazeFrameOutput,
    shyBodyBoost: number,
    outBones: BonePoseMap,
    basePoseOverride?: BonePoseMap | null,
    outGestureDeltas?: BonePoseMap,
  ): number {
    this.setGesture(gesture);

    if (dt > 0) {
      this.gestureClockSec += dt;
      this.idleSwayClockSec += dt;
      if (this.pokeTimerSec > 0) {
        this.pokeTimerSec = Math.max(0, this.pokeTimerSec - dt);
        if (this.pokeTimerSec === 0) {
          this.pokeZone = null;
        }
      }
    }

    // 1. Start from procedural BaseMotion slot if active, otherwise relaxed idle baseline
    if (basePoseOverride) {
      for (let i = 0; i < NORMALIZED_BONE_NAMES.length; i++) {
        const bone = NORMALIZED_BONE_NAMES[i]!;
        this.targets[bone].x = basePoseOverride[bone].x;
        this.targets[bone].y = basePoseOverride[bone].y;
        this.targets[bone].z = basePoseOverride[bone].z;
      }
    } else {
      writeRelaxedIdlePose(this.targets);
    }
    let targetHipsOffsetY = 0;

    // 2. Organic poised breathing + natural arm/head micro-life (grounded hips, zero seasick swaying)
    const swaySlow = Math.sin(this.idleSwayClockSec * 0.36);
    const swayCross = Math.sin(this.idleSwayClockSec * 0.24 + 1.1);
    const headMicro = Math.sin(this.idleSwayClockSec * 0.52 + 0.7);
    const armBreath = Math.sin(this.idleSwayClockSec * 0.78 + 0.35);
    this.targets.hips.z += swaySlow * 0.004;
    this.targets.hips.y += swayCross * 0.006;
    this.targets.spine.z -= swaySlow * 0.003;
    this.targets.spine.x += breathing.chestLift * 0.014;
    this.targets.chest.x -= breathing.chestLift * 0.028;
    this.targets.upperChest.x -= breathing.chestLift * 0.016;
    this.targets.leftShoulder.z += breathing.shoulderLift * 0.026;
    this.targets.rightShoulder.z -= breathing.shoulderLift * 0.026;
    this.targets.leftUpperArm.z += breathing.chestLift * 0.018;
    this.targets.rightUpperArm.z -= breathing.chestLift * 0.018;
    this.targets.leftLowerArm.y -= breathing.chestLift * 0.032 + armBreath * 0.018;
    this.targets.rightLowerArm.y += breathing.chestLift * 0.036 - armBreath * 0.020;
    this.targets.head.z += headMicro * 0.018;
    this.targets.head.x += Math.sin(this.idleSwayClockSec * 0.38 + 2.1) * 0.012;
    this.targets.neck.y += swayCross * 0.014;

    if (outGestureDeltas) {
      for (let i = 0; i < NORMALIZED_BONE_NAMES.length; i++) {
        const name = NORMALIZED_BONE_NAMES[i]!;
        const t = this.targets[name];
        const b = this.baselineScratch[name];
        b.x = t.x;
        b.y = t.y;
        b.z = t.z;
      }
    }

    // 3. Apply procedural gesture choreography
    const t = this.gestureClockSec;
    switch (this.activeGesture) {
      case 'idle':
        break;

      case 'nod': {
        // Gentle attentive nod (used by late_night_coding)
        const pulse = Math.sin(t * 3.1) * Math.exp(-t * 0.45);
        const gentleBob = Math.sin(t * 1.4) * 0.025;
        this.targets.head.x += 0.05 + pulse * 0.14 + gentleBob;
        this.targets.neck.x += 0.03 + pulse * 0.06;
        this.targets.head.z += -0.05;
        this.targets.spine.x += 0.04;
        // Relaxed comforting arm poise slightly forward
        this.targets.leftUpperArm.x += 0.14;
        this.targets.leftLowerArm.y -= 0.25;
        this.targets.rightUpperArm.x += 0.14;
        this.targets.rightLowerArm.y += 0.25;
        break;
      }

      case 'shrug': {
        // Pouting shoulder lift + slight guarded side-turn (used by long_time_no_see)
        const envelope = 0.55 + 0.45 * Math.exp(-t * 0.5);
        this.targets.hips.y -= 0.12 * envelope;
        this.targets.spine.y -= 0.08 * envelope;
        this.targets.head.z += 0.12 * envelope;
        this.targets.head.x += 0.04;
        this.targets.leftShoulder.z += 0.18 * envelope;
        this.targets.rightShoulder.z -= 0.18 * envelope;
        this.targets.leftUpperArm.z = -0.82;
        this.targets.leftUpperArm.x = 0.24;
        this.targets.leftLowerArm.y = -0.78;
        this.targets.rightUpperArm.z = 0.82;
        this.targets.rightUpperArm.x = 0.24;
        this.targets.rightLowerArm.y = 0.78;
        break;
      }

      case 'cheer': {
        // Energetic raised arms & joyful bounce (used by milestone_celebration)
        const wave = Math.sin(t * 7.2);
        const bounce = Math.abs(Math.sin(t * 5.2)) * Math.exp(-Math.max(0, t - 2.0) * 0.4);
        targetHipsOffsetY += bounce * 0.038;
        this.targets.spine.x -= 0.06;
        this.targets.chest.x -= 0.05;
        this.targets.head.x -= 0.08;
        this.targets.head.z += wave * 0.08;
        this.targets.leftShoulder.z += 0.16;
        this.targets.rightShoulder.z -= 0.16;
        this.targets.leftUpperArm.z = 0.62 + wave * 0.16;
        this.targets.leftUpperArm.x = 0.18;
        this.targets.leftLowerArm.y = -0.58 + wave * 0.15;
        this.targets.rightUpperArm.z = -0.62 + wave * 0.16;
        this.targets.rightUpperArm.x = 0.18;
        this.targets.rightLowerArm.y = 0.58 + wave * 0.15;
        break;
      }

      case 'flustered': {
        // Rapid embarrassed hand-wave + hunched shoulders (used by caught_bluffing)
        const frantic = Math.sin(t * 11.5) * Math.exp(-Math.max(0, t - 1.6) * 0.45);
        const fidget = Math.sin(t * 4.2);
        this.targets.spine.x += 0.06;
        this.targets.hips.y += fidget * 0.06;
        this.targets.head.z += -0.1 + fidget * 0.06;
        this.targets.leftShoulder.z += 0.15;
        this.targets.rightShoulder.z -= 0.15;
        // Both hands up in front waving defensively
        this.targets.leftUpperArm.z = -0.35;
        this.targets.leftUpperArm.x = 0.55;
        this.targets.leftUpperArm.y = 0.25;
        this.targets.leftLowerArm.y = -1.25 + frantic * 0.28;
        this.targets.rightUpperArm.z = 0.35;
        this.targets.rightUpperArm.x = 0.55;
        this.targets.rightUpperArm.y = -0.25;
        this.targets.rightLowerArm.y = 1.25 + frantic * 0.28;
        break;
      }

      case 'wave': {
        const wave = Math.sin(t * 6.5);
        this.targets.head.z -= 0.08;
        this.targets.rightShoulder.z -= 0.12;
        this.targets.rightUpperArm.z = -0.45;
        this.targets.rightUpperArm.x = 0.28;
        this.targets.rightLowerArm.y = 1.15 + wave * 0.3;
        this.targets.rightLowerArm.z = wave * 0.18;
        break;
      }

      case 'shake_head': {
        const shake = Math.sin(t * 7.8) * Math.exp(-t * 0.65);
        this.targets.head.y += shake * 0.28;
        this.targets.neck.y += shake * 0.1;
        break;
      }

      case 'bow_grateful': {
        // Grateful bow: trunk folds forward, head follows down, then returns upright.
        // Arms stay relaxed at the sides; this layer only drives spine/chest/head.
        const bow = bowEnvelope(t);
        this.targets.spine.x += 0.15 * bow;
        this.targets.chest.x += 0.14 * bow;
        this.targets.upperChest.x += 0.12 * bow;
        this.targets.neck.x += 0.07 * bow;
        this.targets.head.x += 0.16 * bow;
        break;
      }

      case 'bounce_happy': {
        // Two small happy hops on the toes; knees flex lightly, trunk stays upright.
        // Arms hang loose at the sides (no arm raise), matching the posture-only brief.
        const bounce = bounceEnvelope(t);
        targetHipsOffsetY += bounce * 0.028;
        this.targets.leftUpperLeg.x += 0.05 * bounce;
        this.targets.rightUpperLeg.x += 0.05 * bounce;
        this.targets.leftLowerLeg.x += 0.09 * bounce;
        this.targets.rightLowerLeg.x += 0.09 * bounce;
        break;
      }

      case 'think': {
        this.targets.head.z += 0.11;
        this.targets.head.x -= 0.05;
        this.targets.rightUpperArm.z = 0.55;
        this.targets.rightUpperArm.x = 0.52;
        this.targets.rightLowerArm.y = 1.42;
        break;
      }

      case 'peek': {
        this.targets.spine.x += 0.12;
        this.targets.spine.z += 0.08;
        this.targets.head.z -= 0.12;
        this.targets.head.x -= 0.08;
        break;
      }
    }

    // 4. Subtle shy posture boost (especially helpful when VRM lacks native blush blendshape)
    if (shyBodyBoost > 0.01) {
      const shy = clamp(shyBodyBoost, 0, 1);
      this.targets.leftShoulder.z += shy * 0.06;
      this.targets.rightShoulder.z -= shy * 0.06;
      this.targets.head.z -= shy * 0.07;
    }

    // 5. Apply Tap-to-Poke micro-reactions (before gaze so gestureDeltas excludes gaze)
    if (this.pokeTimerSec > 0 && this.pokeZone !== null) {
      if (this.pokeZone === 'head') {
        const pulse = Math.sin((this.pokeTimerSec / 0.95) * Math.PI);
        this.targets.head.z += 0.19 * pulse;
        this.targets.head.x += 0.06 * pulse;
        this.targets.leftShoulder.z += 0.08 * pulse;
        this.targets.rightShoulder.z -= 0.08 * pulse;
      } else {
        const pulse = Math.sin((this.pokeTimerSec / 0.75) * Math.PI);
        targetHipsOffsetY += 0.022 * pulse;
        this.targets.spine.z -= 0.06 * pulse;
        this.targets.head.z -= 0.08 * pulse;
      }
    }

    const boneOmega = this.activeGesture === 'flustered' || this.activeGesture === 'cheer' ? 14 : 9.5;
    const boneZeta = 0.86;

    if (outGestureDeltas) {
      for (let i = 0; i < NORMALIZED_BONE_NAMES.length; i++) {
        const name = NORMALIZED_BONE_NAMES[i]!;
        const rawDeltaX = this.targets[name].x - this.baselineScratch[name].x;
        const rawDeltaY = this.targets[name].y - this.baselineScratch[name].y;
        const rawDeltaZ = this.targets[name].z - this.baselineScratch[name].z;
        const dSpring = this.deltaSprings[name];
        const dOut = outGestureDeltas[name];
        dOut.x = dSpring.x.step(rawDeltaX, dt, boneOmega, boneZeta);
        dOut.y = dSpring.y.step(rawDeltaY, dt, boneOmega, boneZeta);
        dOut.z = dSpring.z.step(rawDeltaZ, dt, boneOmega, boneZeta);
      }
    }

    // 6. Compose Gaze head/neck/torso biomechanical chain on top (spine+chest lead body slightly behind head)
    this.targets.spine.y += gaze.torsoYaw * 0.55;
    this.targets.chest.y += gaze.torsoYaw * 0.45;
    this.targets.neck.y += gaze.headYaw * 0.35;
    this.targets.neck.x += gaze.headPitch * 0.35;
    this.targets.head.y += gaze.headYaw * 0.65;
    this.targets.head.x += gaze.headPitch * 0.65;

    // 7. Clamp every bone target and step second-order springs into pre-allocated outBones
    for (let i = 0; i < NORMALIZED_BONE_NAMES.length; i++) {
      const name = NORMALIZED_BONE_NAMES[i]!;
      const target = this.targets[name];
      clampBoneEuler(name, target);

      const spring = this.springs[name];
      const dest = outBones[name];
      dest.x = spring.x.step(target.x, dt, boneOmega, boneZeta);
      dest.y = spring.y.step(target.y, dt, boneOmega, boneZeta);
      dest.z = spring.z.step(target.z, dt, boneOmega, boneZeta);
      clampBoneEuler(name, dest);
    }

    this.hipsOffsetY = damp(this.hipsOffsetY, targetHipsOffsetY, 10, dt);
    this.hipsOffsetYOut = this.hipsOffsetY;
    return this.hipsOffsetYOut;
  }
}
