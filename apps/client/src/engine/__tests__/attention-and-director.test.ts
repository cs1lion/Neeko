import { DEFAULT_CYBER_CREAM_LOFT_BLUEPRINT } from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import {
  CameraDirector,
  computeDrawerViewOffsetYForMode,
  type CameraPose,
} from '../camera-framing.js';
import { GazeEngine } from '../gaze-engine.js';
import { createSeededRng } from '../math.js';
import type { GazeFrameOutput, LocomotionFrameOutput, ModelMetrics } from '../types.js';

const DEFAULT_METRICS: ModelMetrics = {
  height: 1.52,
  headY: 1.32,
  chestY: 0.96,
};

function makePose(): CameraPose {
  return {
    positionX: 0,
    positionY: 1.2,
    positionZ: 1.6,
    targetX: 0,
    targetY: 1.1,
    targetZ: 0,
    fov: 32,
  };
}

function makeLocomotion(overrides: Partial<LocomotionFrameOutput> = {}): LocomotionFrameOutput {
  return {
    x: 0,
    y: 0,
    z: 0.08,
    yaw: 0,
    zone: 'stage',
    waypointId: 'wp_stage_center',
    posture: 'stand',
    isMoving: false,
    speedMps: 0,
    seatOffsetY: 0,
    ...overrides,
  };
}

describe('GazeEngine biomechanical 80ms -> 200ms -> 400ms delay chain & AttentionArbiter', () => {
  it('moves eyes (~80ms) before head (~200ms) before torso (~400ms) on sudden target shifts', () => {
    const engine = new GazeEngine(createSeededRng(7));
    const out: GazeFrameOutput = {
      eyeYaw: 0,
      eyePitch: 0,
      headYaw: 0,
      headPitch: 0,
      torsoYaw: 0,
      parallaxX: 0,
      parallaxY: 0,
    };

    const cmdTarget = { mode: 'point' as const, x: 1, y: 0, z: 0 };

    // Step 80ms (4 x 20ms)
    for (let i = 0; i < 4; i++) {
      engine.step(0.02, cmdTarget, false, 0, 0, out);
    }
    const eyeRatio80 = Math.abs(out.eyeYaw) / 0.28;
    const headRatio80 = Math.abs(out.headYaw) / 0.36;
    const torsoRatio80 = Math.abs(out.torsoYaw) / 0.16;

    expect(eyeRatio80).toBeGreaterThan(0.35);
    expect(headRatio80).toBeLessThan(0.18);
    expect(torsoRatio80).toBeLessThan(0.08);

    // Step to 220ms total (7 more x 20ms)
    for (let i = 0; i < 7; i++) {
      engine.step(0.02, cmdTarget, false, 0, 0, out);
    }
    const headRatio220 = Math.abs(out.headYaw) / 0.36;
    const torsoRatio220 = Math.abs(out.torsoYaw) / 0.16;

    expect(headRatio220).toBeGreaterThan(0.35);
    expect(torsoRatio220).toBeLessThan(headRatio220 * 0.65);

    // Step to 700ms total (24 more x 20ms) -> smooth convergence within safe bounds
    for (let i = 0; i < 24; i++) {
      engine.step(0.02, cmdTarget, false, 0, 0, out);
    }
    expect(out.eyeYaw).toBeGreaterThan(0.18);
    expect(out.headYaw).toBeGreaterThan(0.24);
    expect(out.torsoYaw).toBeGreaterThan(0.08);
    expect(Math.abs(out.torsoYaw)).toBeLessThanOrEqual(0.18);
  });

  it('arbitrates attention between quiet_living focus and task_focus rather than staring blankly at camera', () => {
    const engine = new GazeEngine(createSeededRng(11));
    const out: GazeFrameOutput = {
      eyeYaw: 0,
      eyePitch: 0,
      headYaw: 0,
      headPitch: 0,
      torsoYaw: 0,
      parallaxX: 0,
      parallaxY: 0,
    };

    // During task_focus at desk, gaze tilts downward toward the CRT monitor screen
    for (let i = 0; i < 25; i++) {
      engine.step(0.02, { mode: 'camera', x: 0, y: 0, z: 0 }, false, 0, 0, out, {
        lifeMode: 'task_focus',
        focusKind: 'monitor',
        focusPointX: 0.52,
        focusPointY: 1.04,
        focusPointZ: -1.32,
        avatarX: 0.28,
        avatarY: 0,
        avatarZ: -0.84,
        avatarYaw: Math.PI,
      });
    }
    expect(Math.abs(out.headPitch) + Math.abs(out.eyePitch)).toBeGreaterThan(0.04);

    // Touch drag always overrides quiet_living focus immediately
    for (let i = 0; i < 20; i++) {
      engine.step(0.02, { mode: 'camera', x: 0, y: 0, z: 0 }, true, -0.95, 0.2, out, {
        lifeMode: 'quiet_living',
        focusKind: 'projection',
        focusPointX: 1.74,
        focusPointY: 1.45,
        focusPointZ: 0.34,
        avatarX: -1.18,
        avatarY: 0,
        avatarZ: 0.34,
        avatarYaw: Math.PI / 2,
      });
    }
    expect(out.eyeYaw).toBeLessThan(-0.15);
  });
});

describe('CameraDirector (5 modes, 12s auto dwell, telephoto Visual Craft FOV)', () => {
  it('enforces telephoto portrait FOV (28-34 deg) on desk/follow/auto and 44-48 deg on wide', () => {
    const director = new CameraDirector(DEFAULT_CYBER_CREAM_LOFT_BLUEPRINT);
    const pose = makePose();
    const loc = makeLocomotion();

    director.step(0.016, 'desk', loc, DEFAULT_METRICS, 390 / 844, pose);
    expect(pose.fov).toBeGreaterThanOrEqual(28);
    expect(pose.fov).toBeLessThanOrEqual(34);

    director.step(0.016, 'follow', loc, DEFAULT_METRICS, 390 / 844, pose);
    expect(pose.fov).toBeGreaterThanOrEqual(28);
    expect(pose.fov).toBeLessThanOrEqual(34);

    director.step(0.016, 'auto', loc, DEFAULT_METRICS, 390 / 844, pose);
    expect(pose.fov).toBeGreaterThanOrEqual(28);
    expect(pose.fov).toBeLessThanOrEqual(34);

    director.step(0.016, 'wide', loc, DEFAULT_METRICS, 390 / 844, pose);
    expect(pose.fov).toBeGreaterThanOrEqual(44);
    expect(pose.fov).toBeLessThanOrEqual(48);
  });

  it('enforces 12s minimum dwell lock in auto mode before switching zones', () => {
    const director = new CameraDirector(DEFAULT_CYBER_CREAM_LOFT_BLUEPRINT);
    const pose = makePose();

    const stageLoc = makeLocomotion({ zone: 'stage', x: 0, z: 0.08 });
    director.step(0.016, 'auto', stageLoc, DEFAULT_METRICS, 1280 / 800, pose);
    expect(director.getAutoLockedZone()).toBe('stage');

    // Neeko walks over to sofa at t = 3s -> auto camera stays locked on stage until 12s dwell expires
    const sofaLoc = makeLocomotion({
      zone: 'sofa',
      x: -1.18,
      z: 0.34,
      yaw: Math.PI / 2,
      posture: 'sit',
      seatOffsetY: -0.22,
    });
    for (let i = 0; i < 60; i++) {
      director.step(0.05, 'auto', sofaLoc, DEFAULT_METRICS, 1280 / 800, pose);
    }
    expect(director.getAutoLockedZone()).toBe('stage');

    // Advance past 12s dwell -> cleanly updates lockedZone to sofa
    for (let i = 0; i < 200; i++) {
      director.step(0.05, 'auto', sofaLoc, DEFAULT_METRICS, 1280 / 800, pose);
    }
    expect(director.getAutoLockedZone()).toBe('sofa');
  });

  it('tracks live locomotion inside room bounds in follow mode without wall clipping', () => {
    const director = new CameraDirector(DEFAULT_CYBER_CREAM_LOFT_BLUEPRINT);
    const poseStage = makePose();
    const poseWindow = makePose();

    director.step(0.016, 'follow', makeLocomotion({ x: 0, z: 0.08, yaw: 0 }), DEFAULT_METRICS, 0.5, poseStage);
    director.step(
      0.016,
      'follow',
      makeLocomotion({ x: -1.14, z: -1.12, yaw: Math.PI, zone: 'window', isMoving: true }),
      DEFAULT_METRICS,
      0.5,
      poseWindow,
    );

    expect(poseWindow.targetX).toBeCloseTo(-1.14, 3);
    expect(poseWindow.targetZ).toBeCloseTo(-1.12, 3);
    expect(poseWindow.positionX).toBeGreaterThanOrEqual(-2.22);
    expect(poseWindow.positionX).toBeLessThanOrEqual(2.22);
    expect(poseWindow.positionZ).toBeGreaterThanOrEqual(-1.72);
    expect(poseWindow.positionZ).toBeLessThanOrEqual(2.22);
    expect(
      Math.hypot(poseWindow.positionX - poseStage.positionX, poseWindow.positionZ - poseStage.positionZ),
    ).toBeGreaterThan(0.3);
  });

  it('provides positive drawer view offset across all fixed camera modes', () => {
    for (const mode of ['auto', 'wide', 'desk', 'follow'] as const) {
      expect(computeDrawerViewOffsetYForMode(844, 0, mode)).toBe(0);
      expect(computeDrawerViewOffsetYForMode(844, 1, mode)).toBeGreaterThan(80);
    }
    expect(computeDrawerViewOffsetYForMode(844, 1, 'free_orbit')).toBe(0);
  });
});
