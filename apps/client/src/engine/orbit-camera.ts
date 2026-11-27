import { clamp } from './math.js';
import type { LocomotionFrameOutput, ModelMetrics } from './types.js';

export type OrbitFocusPreset = 'avatar' | 'room' | 'desk' | 'sofa' | 'door_window';

export interface OrbitVec3 {
  x: number;
  y: number;
  z: number;
}

export interface OrbitTargetBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export const DEFAULT_ORBIT_TARGET_BOUNDS: Readonly<OrbitTargetBounds> = {
  minX: -2.1,
  maxX: 2.1,
  minY: 0.22,
  maxY: 2.35,
  minZ: -1.7,
  maxZ: 1.7,
};

export const ORBIT_CONTROLS_CONFIG = {
  dampingFactor: 0.07,
  minDistance: 0.55,
  maxDistance: 5.4,
  minPolarAngle: 0.12,
  maxPolarAngle: Math.PI * 0.495,
  fov: 38,
} as const;

export function getOrbitPresetFov(preset: OrbitFocusPreset): number {
  switch (preset) {
    case 'avatar':
      return 36;
    case 'room':
    case 'door_window':
      return 46;
    case 'desk':
    case 'sofa':
      return 38;
  }
}

/**
 * Zero-allocation clamp keeping OrbitControls pan/look targets safely inside the Loft bounds.
 */
export function clampOrbitTargetInPlace(
  target: OrbitVec3,
  bounds: OrbitTargetBounds = DEFAULT_ORBIT_TARGET_BOUNDS,
): void {
  const safeX = Number.isFinite(target.x) ? target.x : 0;
  const safeY = Number.isFinite(target.y) ? target.y : 1;
  const safeZ = Number.isFinite(target.z) ? target.z : 0;

  target.x = clamp(safeX, bounds.minX, bounds.maxX);
  target.y = clamp(safeY, bounds.minY, bounds.maxY);
  target.z = clamp(safeZ, bounds.minZ, bounds.maxZ);
}

/**
 * Pure headless computation of inspection camera poses for 360° Free-Orbit presets.
 * Mutates `outPos` and `outTarget` in place (zero heap allocations).
 */
export function computeOrbitPresetPose(
  preset: OrbitFocusPreset,
  locomotion: LocomotionFrameOutput,
  metrics: ModelMetrics,
  aspectRatio: number,
  outPos: OrbitVec3,
  outTarget: OrbitVec3,
): void {
  const safeAspect = Number.isFinite(aspectRatio) && aspectRatio > 0.1 ? aspectRatio : 1;
  const safeHeight = clamp(metrics.height, 0.8, 2.4);
  const safeHeadY = clamp(metrics.headY, safeHeight * 0.55, safeHeight * 0.96);
  const heightScale = safeHeight / 1.55;
  const portraitSpread = safeAspect < 0.75 ? clamp(0.75 / Math.max(safeAspect, 0.42), 1, 1.45) : 1;

  switch (preset) {
    case 'avatar': {
      const headWorldY = clamp(safeHeadY + locomotion.seatOffsetY, 0.45, 2.1);
      outTarget.x = locomotion.x;
      outTarget.y = clamp(headWorldY - 0.14 * heightScale, 0.42, 1.95);
      outTarget.z = locomotion.z;
      clampOrbitTargetInPlace(outTarget, DEFAULT_ORBIT_TARGET_BOUNDS);

      const dist = (locomotion.posture === 'sit' ? 1.55 : 1.75) * heightScale * portraitSpread;
      // Bias slightly toward +Z/+X room center when seated at desk or facing walls
      let camAzimuth = locomotion.yaw + (locomotion.yaw > 0.4 ? -0.28 : 0.28);
      let rawX = outTarget.x + Math.sin(camAzimuth) * dist;
      let rawZ = outTarget.z + Math.cos(camAzimuth) * dist;

      if (rawZ < -1.45 || rawX < -2.05 || rawX > 2.05) {
        camAzimuth = Math.atan2(0.55 - outTarget.x, 0.85 - outTarget.z);
        rawX = outTarget.x + Math.sin(camAzimuth) * dist;
        rawZ = outTarget.z + Math.cos(camAzimuth) * dist;
      }

      outPos.x = clamp(rawX, -2.15, 2.15);
      outPos.y = clamp(headWorldY + 0.08 * heightScale, 0.55, 2.35);
      outPos.z = clamp(rawZ, -1.55, 2.35);
      break;
    }

    case 'room': {
      // Front-left elevated cutaway overview: FrontSide front wall & left wall cull cleanly
      // when orbiting outside, aligning sofa + Neeko, stage rug, and desk along the diagonal
      // so narrow portrait (390×844) keeps Neeko AND the loft interior cleanly in frame.
      if (safeAspect < 0.75) {
        outTarget.x = -0.34;
        outTarget.y = 0.92;
        outTarget.z = -0.22;
        clampOrbitTargetInPlace(outTarget, DEFAULT_ORBIT_TARGET_BOUNDS);

        outPos.x = -2.28;
        outPos.y = 2.62;
        outPos.z = 4.25;
      } else {
        outTarget.x = -0.18;
        outTarget.y = 0.98;
        outTarget.z = -0.22;
        clampOrbitTargetInPlace(outTarget, DEFAULT_ORBIT_TARGET_BOUNDS);

        outPos.x = -1.65;
        outPos.y = 2.42;
        outPos.z = 3.65;
      }
      break;
    }

    case 'desk': {
      outTarget.x = 0.28;
      outTarget.y = 0.96;
      outTarget.z = -1.16;
      clampOrbitTargetInPlace(outTarget, DEFAULT_ORBIT_TARGET_BOUNDS);

      outPos.x = clamp(0.96 * portraitSpread, -2.1, 2.1);
      outPos.y = 1.32;
      outPos.z = clamp(0.68 * portraitSpread, -1.2, 1.85);
      break;
    }

    case 'sofa': {
      outTarget.x = -1.18;
      outTarget.y = 0.68;
      outTarget.z = 0.34;
      clampOrbitTargetInPlace(outTarget, DEFAULT_ORBIT_TARGET_BOUNDS);

      outPos.x = clamp(0.48 * portraitSpread, -0.5, 1.9);
      outPos.y = 1.24 + (portraitSpread - 1) * 0.1;
      outPos.z = clamp(1.42 * portraitSpread, 0.6, 1.88);
      break;
    }

    case 'door_window': {
      // Architectural corner framing BOTH the panoramic bay window (back-left [-1.26, 1.54, -1.82])
      // and the cyber sliding door (right-back wall [2.37, 0, -1.15]).
      // On narrow portrait (390×844), view obliquely through the FrontSide-culled left wall so
      // both landmarks foreshorten cleanly inside the narrow horizontal frustum.
      if (safeAspect < 0.75) {
        outTarget.x = -0.15;
        outTarget.y = 1.28;
        outTarget.z = -1.55;
        clampOrbitTargetInPlace(outTarget, DEFAULT_ORBIT_TARGET_BOUNDS);

        outPos.x = -4.05;
        outPos.y = 1.65;
        outPos.z = -0.35;
      } else {
        outTarget.x = 0.42;
        outTarget.y = 1.25;
        outTarget.z = -1.45;
        clampOrbitTargetInPlace(outTarget, DEFAULT_ORBIT_TARGET_BOUNDS);

        outPos.x = -1.55;
        outPos.y = 1.56;
        outPos.z = 2.65;
      }
      break;
    }
  }
}
