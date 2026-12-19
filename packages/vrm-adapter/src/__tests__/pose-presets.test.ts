import type { VRM } from '@pixiv/three-vrm';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  applyVrmPosePreset,
  createPoseBoneRotations,
  createZeroPoseBoneRotations,
  HEAD_PITCH_LIMIT_DEG,
  HEAD_YAW_LIMIT_DEG,
  POSE_BONE_NAMES,
  RELAXED_IDLE_POSE_OVERRIDES,
} from '../index.js';

describe('vrm-adapter pose presets', () => {
  it('returns an all-zero pose for T-Pose with no head offset', () => {
    const tPose = createPoseBoneRotations('t_pose');
    expect(Object.keys(tPose).sort()).toEqual([...POSE_BONE_NAMES].sort());
    for (const bone of POSE_BONE_NAMES) {
      expect(tPose[bone]).toEqual({ x: 0, y: 0, z: 0 });
    }
  });

  it('applies the relaxed stance overrides without mutating the shared table', () => {
    const relaxed = createPoseBoneRotations('relaxed');
    expect(relaxed.leftUpperArm.z).toBeCloseTo(-1.21, 6);
    expect(relaxed.rightUpperArm.z).toBeCloseTo(1.17, 6);
    expect(relaxed.leftLowerArm.y).toBeCloseTo(-0.32, 6);
    expect(relaxed.rightLowerArm.y).toBeCloseTo(0.48, 6);
    expect(relaxed.hips.y).toBeCloseTo(0.075, 6);
    // Unspecified bones stay at zero; shared override table stays immutable.
    expect(relaxed.upperChest).toEqual({ x: 0, y: 0, z: 0 });
    expect(RELAXED_IDLE_POSE_OVERRIDES.leftUpperArm?.z).toBe(-1.21);
  });

  it('adds clamped head yaw/pitch on top of the selected pose (radians)', () => {
    const deg = Math.PI / 180;
    const relaxedYaw = createPoseBoneRotations('relaxed', 30, -10);
    expect(relaxedYaw.head.y).toBeCloseTo(0.012 + 30 * deg, 6);
    expect(relaxedYaw.head.x).toBeCloseTo(0.018 - 10 * deg, 6);
    expect(relaxedYaw.head.z).toBeCloseTo(0.038, 6);

    const clamped = createPoseBoneRotations('t_pose', 999, -999);
    expect(clamped.head.y).toBeCloseTo(HEAD_YAW_LIMIT_DEG * deg, 6);
    expect(clamped.head.x).toBeCloseTo(-HEAD_PITCH_LIMIT_DEG * deg, 6);

    const nanSafe = createPoseBoneRotations('t_pose', Number.NaN, Number.NaN);
    expect(nanSafe.head).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('applyVrmPosePreset writes normalized bone rotations and calls humanoid.update()', () => {
    const nodes = new Map<string, THREE.Object3D>();
    for (const bone of POSE_BONE_NAMES) {
      if (bone === 'rightFoot') continue; // simulate a missing optional node
      nodes.set(bone, new THREE.Object3D());
    }
    let updateCalls = 0;
    let springResetCalls = 0;
    const vrm = {
      humanoid: {
        getNormalizedBoneNode: (name: string) => nodes.get(name) ?? null,
        update: () => {
          updateCalls += 1;
        },
      },
      springBoneManager: {
        reset: () => {
          springResetCalls += 1;
        },
      },
    } as unknown as VRM;

    applyVrmPosePreset(vrm, 'relaxed', 15, 5);
    expect(updateCalls).toBe(1);
    expect(springResetCalls).toBe(1);
    const head = nodes.get('head')!;
    expect(head.rotation.y).toBeCloseTo(0.012 + (15 * Math.PI) / 180, 6);
    expect(nodes.get('leftUpperArm')!.rotation.z).toBeCloseTo(-1.21, 6);
    expect(nodes.get('upperChest')!.rotation.x).toBe(0);

    applyVrmPosePreset(vrm, 't_pose', 0, 0);
    expect(nodes.get('leftUpperArm')!.rotation.z).toBe(0);
    expect(nodes.get('hips')!.rotation.y).toBe(0);
  });

  it('createZeroPoseBoneRotations returns an independent map each call', () => {
    const a = createZeroPoseBoneRotations();
    a.head.x = 1;
    const b = createZeroPoseBoneRotations();
    expect(b.head.x).toBe(0);
  });
});
