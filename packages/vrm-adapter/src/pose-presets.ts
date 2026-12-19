import type { VRM } from '@pixiv/three-vrm';

/**
 * Shared normalized-bone pose presets for VRM avatars (pure data + one thin
 * applier). Kept in `@neeko/vrm-adapter` so the Rendering Lab and `apps/client`
 * share a single source of truth for the relaxed idle stance.
 *
 * Space: three-vrm normalized humanoid bone space (+Y up, +Z forward, +X model left).
 */
export const POSE_BONE_NAMES = [
  'hips',
  'spine',
  'chest',
  'upperChest',
  'neck',
  'head',
  'leftShoulder',
  'rightShoulder',
  'leftUpperArm',
  'rightUpperArm',
  'leftLowerArm',
  'rightLowerArm',
  'leftUpperLeg',
  'rightUpperLeg',
  'leftLowerLeg',
  'rightLowerLeg',
  'leftFoot',
  'rightFoot',
] as const;

export type PoseBoneName = (typeof POSE_BONE_NAMES)[number];

export interface PoseBoneEuler {
  x: number;
  y: number;
  z: number;
}

export type PoseBoneRotations = Record<PoseBoneName, PoseBoneEuler>;

/** Pose presets offered by the Rendering Lab (T-Pose is the native VRM rest pose). */
export type LabPoseMode = 't_pose' | 'relaxed';

/** Head rotation limits (degrees) exposed by the Lab to inspect face/bang shadows. */
export const HEAD_YAW_LIMIT_DEG = 45;
export const HEAD_PITCH_LIMIT_DEG = 20;

/**
 * Relaxed natural standing pose overrides (radians), mirroring the original
 * `writeRelaxedIdlePose` values shipped in `apps/client/src/engine/gesture-engine.ts`.
 */
export const RELAXED_IDLE_POSE_OVERRIDES: Readonly<
  Partial<Record<PoseBoneName, Readonly<PoseBoneEuler>>>
> = {
  // Graceful asymmetric anime contrapposto (replaces stiff A-pose mannequin baseline)
  hips: { x: 0.01, y: 0.075, z: -0.042 },
  spine: { x: 0.022, y: -0.045, z: 0.030 },
  chest: { x: -0.020, y: -0.025, z: 0.014 },
  neck: { x: 0.010, y: -0.018, z: -0.010 },
  head: { x: 0.018, y: 0.012, z: 0.038 },
  leftShoulder: { x: 0.015, y: 0.015, z: -0.085 },
  rightShoulder: { x: 0.012, y: -0.012, z: 0.068 },
  // Natural arm drape (clears sheer puff sleeves & skirt while eliminating stiff 30° wing-out)
  leftUpperArm: { x: 0.13, y: 0.14, z: -1.21 },
  rightUpperArm: { x: 0.17, y: -0.18, z: 1.17 },
  // Asymmetric soft elbow bend (left -Y, right +Y in VRM normalized space)
  leftLowerArm: { x: 0.04, y: -0.32, z: -0.04 },
  rightLowerArm: { x: 0.05, y: 0.48, z: 0.05 },
  // Subtle contrapposto legs: left bears weight softly, right releases knee slightly forward
  leftUpperLeg: { x: 0.015, y: 0.065, z: -0.042 },
  leftLowerLeg: { x: 0.025, y: 0, z: 0 },
  leftFoot: { x: -0.025, y: 0.04, z: 0.025 },
  rightUpperLeg: { x: -0.085, y: -0.095, z: 0.052 },
  rightLowerLeg: { x: 0.135, y: 0, z: 0 },
  rightFoot: { x: -0.045, y: -0.075, z: -0.022 },
};

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(min, Math.min(max, value));
}

/** Creates a fresh zero pose map for all 18 normalized humanoid bones. */
export function createZeroPoseBoneRotations(): PoseBoneRotations {
  const out = {} as PoseBoneRotations;
  for (const bone of POSE_BONE_NAMES) {
    out[bone] = { x: 0, y: 0, z: 0 };
  }
  return out;
}

/**
 * Computes normalized-bone rotations for a pose preset plus optional head
 * yaw (left/right) and pitch (down/up), clamped to the Lab limits.
 */
export function createPoseBoneRotations(
  mode: LabPoseMode,
  headYawDeg = 0,
  headPitchDeg = 0,
): PoseBoneRotations {
  const out = createZeroPoseBoneRotations();
  if (mode === 'relaxed') {
    for (const bone of POSE_BONE_NAMES) {
      const override = RELAXED_IDLE_POSE_OVERRIDES[bone];
      if (!override) continue;
      out[bone].x = override.x;
      out[bone].y = override.y;
      out[bone].z = override.z;
    }
  }
  const deg2rad = Math.PI / 180;
  // +yaw turns the head toward the model's left (+X); +pitch nods the chin down.
  out.head.y += clamp(headYawDeg, -HEAD_YAW_LIMIT_DEG, HEAD_YAW_LIMIT_DEG) * deg2rad;
  out.head.x += clamp(headPitchDeg, -HEAD_PITCH_LIMIT_DEG, HEAD_PITCH_LIMIT_DEG) * deg2rad;
  return out;
}

/**
 * Applies a pose preset (and head rotation) onto a loaded VRM's normalized
 * humanoid bones, syncs raw bones and resets SpringBone momentum. Expression /
 * BlendShape state is untouched; callers keep driving expressions and
 * `vrm.update(dt)`.
 */
export function applyVrmPosePreset(
  vrm: VRM,
  mode: LabPoseMode,
  headYawDeg = 0,
  headPitchDeg = 0,
): PoseBoneRotations {
  const rotations = createPoseBoneRotations(mode, headYawDeg, headPitchDeg);
  const humanoid = vrm.humanoid;
  if (!humanoid) return rotations;
  for (const bone of POSE_BONE_NAMES) {
    const node = humanoid.getNormalizedBoneNode(bone as never);
    if (!node) continue;
    const euler = rotations[bone];
    node.rotation.set(euler.x, euler.y, euler.z);
  }
  humanoid.update();
  // Reset spring-bone simulation so switching poses in the Lab is deterministic
  // (no leftover momentum from the previous stance/turntable).
  vrm.springBoneManager?.reset();
  return rotations;
}
