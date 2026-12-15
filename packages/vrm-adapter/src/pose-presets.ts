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
  hips: { x: 0, y: 0.055, z: -0.018 },
  spine: { x: 0.024, y: -0.035, z: 0.014 },
  chest: { x: -0.018, y: -0.022, z: 0 },
  neck: { x: 0, y: -0.015, z: 0 },
  head: { x: 0.016, y: 0, z: 0.028 },
  leftShoulder: { x: 0, y: 0, z: -0.05 },
  rightShoulder: { x: 0, y: 0, z: 0.04 },
  leftUpperArm: { x: 0.11, y: 0.1, z: -1.08 },
  rightUpperArm: { x: 0.15, y: -0.14, z: 1.05 },
  leftLowerArm: { x: 0, y: -0.36, z: -0.06 },
  rightLowerArm: { x: 0, y: 0.44, z: 0.06 },
  leftUpperLeg: { x: 0, y: 0.045, z: -0.022 },
  rightUpperLeg: { x: -0.045, y: -0.065, z: 0.024 },
  rightLowerLeg: { x: 0.065, y: 0, z: 0 },
  rightFoot: { x: -0.02, y: 0, z: 0 },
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
