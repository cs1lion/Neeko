import { describe, expect, it } from 'vitest';
import type { AvatarGesture } from '@neeko/protocol';
import {
  BONE_LIMITS,
  createZeroBonePoseMap,
  GestureEngine,
  writeRelaxedIdlePose,
} from '../gesture-engine.js';
import {
  NORMALIZED_BONE_NAMES,
  type BreathingFrameOutput,
  type GazeFrameOutput,
} from '../types.js';

const ALL_GESTURES: readonly AvatarGesture[] = [
  'idle',
  'wave',
  'nod',
  'shake_head',
  'shrug',
  'cheer',
  'peek',
  'think',
  'flustered',
];

const NEUTRAL_BREATH: BreathingFrameOutput = { phase: 0.5, chestLift: 0.5, shoulderLift: 0.3 };
const NEUTRAL_GAZE: GazeFrameOutput = {
  eyeYaw: 0,
  eyePitch: 0,
  headYaw: 0,
  headPitch: 0,
  torsoYaw: 0,
  parallaxX: 0,
  parallaxY: 0,
};

describe('GestureEngine', () => {
  it('initializes in a relaxed standing pose rather than rigid T-pose', () => {
    const bones = createZeroBonePoseMap();
    writeRelaxedIdlePose(bones);

    // Arms lowered comfortably along sides in VRM Normalized Bone axes
    expect(bones.leftUpperArm.z).toBeLessThan(-1.0);
    expect(bones.rightUpperArm.z).toBeGreaterThan(1.0);
    // Natural forward elbow flex
    expect(bones.leftLowerArm.y).toBeLessThan(-0.1);
    expect(bones.rightLowerArm.y).toBeGreaterThan(0.1);
  });

  it('keeps every bone strictly within safety joint limits across all 9 gestures and extreme gaze/poke', () => {
    const engine = new GestureEngine();
    const outBones = createZeroBonePoseMap();
    const extremeGaze: GazeFrameOutput = {
      eyeYaw: 0.28,
      eyePitch: 0.2,
      headYaw: 0.36,
      headPitch: 0.22,
      torsoYaw: 0.16,
      parallaxX: 1,
      parallaxY: 1,
    };

    for (const gesture of ALL_GESTURES) {
      engine.triggerPoke('head');
      for (let step = 0; step < 90; step++) {
        engine.step(1 / 60, gesture, NEUTRAL_BREATH, extremeGaze, 1.0, outBones);

        for (const boneName of NORMALIZED_BONE_NAMES) {
          const lim = BONE_LIMITS[boneName];
          const euler = outBones[boneName];
          expect(euler.x).toBeGreaterThanOrEqual(lim.minX - 1e-6);
          expect(euler.x).toBeLessThanOrEqual(lim.maxX + 1e-6);
          expect(euler.y).toBeGreaterThanOrEqual(lim.minY - 1e-6);
          expect(euler.y).toBeLessThanOrEqual(lim.maxY + 1e-6);
          expect(euler.z).toBeGreaterThanOrEqual(lim.minZ - 1e-6);
          expect(euler.z).toBeLessThanOrEqual(lim.maxZ + 1e-6);
        }
      }
    }
  });

  it('raises arms for cheer and lifts hips slightly compared to idle', () => {
    const engine = new GestureEngine();
    const outBones = createZeroBonePoseMap();

    let maxHipsOffset = 0;
    for (let i = 0; i < 45; i++) {
      const hipsY = engine.step(1 / 60, 'cheer', NEUTRAL_BREATH, NEUTRAL_GAZE, 0, outBones);
      if (hipsY > maxHipsOffset) maxHipsOffset = hipsY;
    }

    expect(outBones.leftUpperArm.z).toBeGreaterThan(0.2);
    expect(outBones.rightUpperArm.z).toBeLessThan(-0.2);
    expect(maxHipsOffset).toBeGreaterThan(0.01);
  });
});
