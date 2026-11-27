import { describe, expect, it } from 'vitest';
import {
  clampOrbitTargetInPlace,
  computeOrbitPresetPose,
  DEFAULT_ORBIT_TARGET_BOUNDS,
  getOrbitPresetFov,
  ORBIT_CONTROLS_CONFIG,
  type OrbitFocusPreset,
  type OrbitVec3,
} from '../orbit-camera.js';
import type { LocomotionFrameOutput, ModelMetrics } from '../types.js';

const BASE_METRICS: ModelMetrics = {
  height: 1.4313,
  headY: 1.2209,
  chestY: 0.92,
};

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

function distanceBetween(a: OrbitVec3, b: OrbitVec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

describe('orbit-camera', () => {
  it('clamps out-of-bounds and non-finite targets strictly inside room bounds in place', () => {
    const target: OrbitVec3 = { x: 10, y: -5, z: 99 };
    const returned = clampOrbitTargetInPlace(target, DEFAULT_ORBIT_TARGET_BOUNDS);
    expect(returned).toBeUndefined();
    expect(target.x).toBe(DEFAULT_ORBIT_TARGET_BOUNDS.maxX);
    expect(target.y).toBe(DEFAULT_ORBIT_TARGET_BOUNDS.minY);
    expect(target.z).toBe(DEFAULT_ORBIT_TARGET_BOUNDS.maxZ);

    const negTarget: OrbitVec3 = { x: -8, y: 12, z: -9 };
    clampOrbitTargetInPlace(negTarget);
    expect(negTarget).toEqual({
      x: -2.1,
      y: 2.35,
      z: -1.7,
    });

    const nanTarget: OrbitVec3 = { x: Number.NaN, y: Number.POSITIVE_INFINITY, z: Number.NEGATIVE_INFINITY };
    clampOrbitTargetInPlace(nanTarget);
    expect(Number.isFinite(nanTarget.x)).toBe(true);
    expect(Number.isFinite(nanTarget.y)).toBe(true);
    expect(Number.isFinite(nanTarget.z)).toBe(true);
    expect(nanTarget.x).toBeGreaterThanOrEqual(DEFAULT_ORBIT_TARGET_BOUNDS.minX);
    expect(nanTarget.x).toBeLessThanOrEqual(DEFAULT_ORBIT_TARGET_BOUNDS.maxX);
    expect(nanTarget.y).toBeGreaterThanOrEqual(DEFAULT_ORBIT_TARGET_BOUNDS.minY);
    expect(nanTarget.y).toBeLessThanOrEqual(DEFAULT_ORBIT_TARGET_BOUNDS.maxY);
  });

  it('computes valid in-bounds poses for all 5 presets across desktop and mobile portrait aspects', () => {
    const presets: readonly OrbitFocusPreset[] = ['avatar', 'room', 'desk', 'sofa', 'door_window'];
    const aspects = [1280 / 800, 390 / 844];
    const loco = makeLocomotion();
    const pos: OrbitVec3 = { x: 0, y: 0, z: 0 };
    const target: OrbitVec3 = { x: 0, y: 0, z: 0 };

    for (const aspect of aspects) {
      for (const preset of presets) {
        computeOrbitPresetPose(preset, loco, BASE_METRICS, aspect, pos, target);

        expect(Number.isFinite(pos.x)).toBe(true);
        expect(Number.isFinite(pos.y)).toBe(true);
        expect(Number.isFinite(pos.z)).toBe(true);
        expect(target.x).toBeGreaterThanOrEqual(DEFAULT_ORBIT_TARGET_BOUNDS.minX);
        expect(target.x).toBeLessThanOrEqual(DEFAULT_ORBIT_TARGET_BOUNDS.maxX);
        expect(target.y).toBeGreaterThanOrEqual(DEFAULT_ORBIT_TARGET_BOUNDS.minY);
        expect(target.y).toBeLessThanOrEqual(DEFAULT_ORBIT_TARGET_BOUNDS.maxY);
        expect(target.z).toBeGreaterThanOrEqual(DEFAULT_ORBIT_TARGET_BOUNDS.minZ);
        expect(target.z).toBeLessThanOrEqual(DEFAULT_ORBIT_TARGET_BOUNDS.maxZ);

        const dist = distanceBetween(pos, target);
        expect(dist).toBeGreaterThanOrEqual(ORBIT_CONTROLS_CONFIG.minDistance);
        expect(dist).toBeLessThanOrEqual(ORBIT_CONTROLS_CONFIG.maxDistance);
      }
    }
  });

  it('dynamically tracks Neeko standing and seated positions & seatOffsetY for avatar preset', () => {
    const standingPos: OrbitVec3 = { x: 0, y: 0, z: 0 };
    const standingTarget: OrbitVec3 = { x: 0, y: 0, z: 0 };
    computeOrbitPresetPose(
      'avatar',
      makeLocomotion({ x: 0, z: 0.08, yaw: 0, posture: 'stand', seatOffsetY: 0 }),
      BASE_METRICS,
      1.6,
      standingPos,
      standingTarget,
    );

    const sofaPos: OrbitVec3 = { x: 0, y: 0, z: 0 };
    const sofaTarget: OrbitVec3 = { x: 0, y: 0, z: 0 };
    computeOrbitPresetPose(
      'avatar',
      makeLocomotion({
        x: -1.18,
        z: 0.34,
        yaw: Math.PI / 2,
        zone: 'sofa',
        waypointId: 'wp_sofa_seat',
        posture: 'sit',
        seatOffsetY: -0.33,
      }),
      BASE_METRICS,
      1.6,
      sofaPos,
      sofaTarget,
    );

    expect(sofaTarget.x).toBeCloseTo(-1.18, 4);
    expect(sofaTarget.z).toBeCloseTo(0.34, 4);
    expect(sofaTarget.y).toBeLessThan(standingTarget.y - 0.25);
    expect(sofaPos.x).toBeGreaterThan(sofaTarget.x);

    const deskPos: OrbitVec3 = { x: 0, y: 0, z: 0 };
    const deskTarget: OrbitVec3 = { x: 0, y: 0, z: 0 };
    computeOrbitPresetPose(
      'avatar',
      makeLocomotion({
        x: 0.28,
        z: -0.84,
        yaw: Math.PI,
        zone: 'desk',
        waypointId: 'wp_desk_seat',
        posture: 'sit',
        seatOffsetY: -0.29,
      }),
      BASE_METRICS,
      1.6,
      deskPos,
      deskTarget,
    );

    expect(deskTarget.x).toBeCloseTo(0.28, 4);
    expect(deskTarget.z).toBeCloseTo(-0.84, 4);
    // Swings into room interior (+Z) instead of clipping behind the back wall/desk
    expect(deskPos.z).toBeGreaterThan(deskTarget.z);
    expect(deskTarget.y).toBeLessThan(standingTarget.y - 0.2);
  });

  it('keeps bay window + sliding door in frustum for door_window and sofa Neeko + desk in room on 390x844', () => {
    const pos: OrbitVec3 = { x: 0, y: 0, z: 0 };
    const target: OrbitVec3 = { x: 0, y: 0, z: 0 };
    const loco = makeLocomotion();

    const isInsideHorizFrustum = (camPos: OrbitVec3, camTarget: OrbitVec3, point: OrbitVec3, fovDeg: number, aspect: number) => {
      const dx = camTarget.x - camPos.x;
      const dz = camTarget.z - camPos.z;
      const len = Math.hypot(dx, dz);
      const fx = dx / len;
      const fz = dz / len;
      const rx = -fz;
      const rz = fx;
      const vx = point.x - camPos.x;
      const vz = point.z - camPos.z;
      const depth = vx * fx + vz * fz;
      const right = vx * rx + vz * rz;
      const maxRatio = Math.tan(((fovDeg * Math.PI) / 180) * 0.5) * aspect;
      return depth > 0 && Math.abs(right / depth) <= maxRatio;
    };

    const bayWindow: OrbitVec3 = { x: -1.26, y: 1.54, z: -1.82 };
    const slidingDoor: OrbitVec3 = { x: 2.37, y: 1.15, z: -1.15 };
    for (const aspect of [1280 / 800, 390 / 844]) {
      computeOrbitPresetPose('door_window', loco, BASE_METRICS, aspect, pos, target);
      const fov = getOrbitPresetFov('door_window');
      expect(isInsideHorizFrustum(pos, target, bayWindow, fov, aspect)).toBe(true);
      expect(isInsideHorizFrustum(pos, target, slidingDoor, fov, aspect)).toBe(true);
    }

    const sofaNeeko: OrbitVec3 = { x: -1.18, y: 0.76, z: 0.34 };
    const deskCenter: OrbitVec3 = { x: 0.28, y: 0.96, z: -1.3 };
    computeOrbitPresetPose('room', loco, BASE_METRICS, 390 / 844, pos, target);
    const roomFov = getOrbitPresetFov('room');
    expect(isInsideHorizFrustum(pos, target, sofaNeeko, roomFov, 390 / 844)).toBe(true);
    expect(isInsideHorizFrustum(pos, target, deskCenter, roomFov, 390 / 844)).toBe(true);
  });
});
