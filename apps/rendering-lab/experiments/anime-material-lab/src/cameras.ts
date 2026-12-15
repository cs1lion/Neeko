import * as THREE from 'three';
import type { CameraId } from './config.js';

export interface LabModelMetrics {
  readonly height: number;
  readonly headY: number;
  readonly chestY: number;
}

export const FALLBACK_METRICS: LabModelMetrics = { height: 1.56, headY: 1.42, chestY: 1.05 };

export type CameraTargetKind = 'head' | 'hair' | 'full_center' | 'chest' | 'accessory_head';

export interface LabCameraDefinition {
  readonly az: number;
  readonly el: number;
  readonly fov: number;
  /** Camera-to-target distance as a multiple of model height. */
  readonly distanceScale: number;
  readonly targetKind: CameraTargetKind;
  /** Vertical target offset in meters. */
  readonly offsetMeters: number;
  /** Additional vertical target offset as a multiple of model height. */
  readonly offsetScale?: number;
}

/**
 * Camera framing is derived only from measured model metrics (`height`,
 * `headY`, `chestY`) and fixed constants — never from wall-clock time or random
 * state.
 *
 * Azimuth: 0 = +Z (front), +90 = +X (model left / viewer-right from front),
 * -90 = -X (model right / viewer-left from front), 180 = -Z (back).
 */
export const CAMERA_DEFINITIONS: Readonly<Record<CameraId, LabCameraDefinition>> = {
  front_bust: { az: 0, el: 3, fov: 30, distanceScale: 0.95, targetKind: 'head', offsetMeters: 0.03 },
  three_quarter: {
    az: -32,
    el: 6,
    fov: 30,
    distanceScale: 0.95,
    targetKind: 'head',
    offsetMeters: 0.03,
  },
  side_left: { az: -80, el: 4, fov: 30, distanceScale: 0.95, targetKind: 'head', offsetMeters: 0.03 },
  side_right: { az: 80, el: 4, fov: 30, distanceScale: 0.95, targetKind: 'head', offsetMeters: 0.03 },
  back_bust: { az: 180, el: 3, fov: 30, distanceScale: 0.95, targetKind: 'head', offsetMeters: 0.03 },
  full_front: { az: 0, el: 4, fov: 34, distanceScale: 1.92, targetKind: 'full_center', offsetMeters: 0 },
  full_34: { az: -28, el: 5, fov: 34, distanceScale: 1.9, targetKind: 'full_center', offsetMeters: 0 },
  full_back: { az: 180, el: 4, fov: 34, distanceScale: 1.92, targetKind: 'full_center', offsetMeters: 0 },
  hair_macro: {
    az: 22,
    el: 14,
    fov: 26,
    distanceScale: 0.56,
    targetKind: 'hair',
    offsetMeters: 0,
    offsetScale: 0.06,
  },
  accessory_head: {
    az: -18,
    el: 6,
    fov: 24,
    distanceScale: 0.52,
    targetKind: 'accessory_head',
    offsetMeters: 0.04,
  },
  accessory_torso: {
    az: -18,
    el: 4,
    fov: 30,
    distanceScale: 0.72,
    targetKind: 'chest',
    offsetMeters: 0.05,
  },
  backlit_bust: { az: 0, el: 3, fov: 30, distanceScale: 0.95, targetKind: 'head', offsetMeters: 0.03 },
  // Legacy Lab `hair_closeup` preset (az 28, el 18, fov 28, scale 0.56, hair
  // target). Kept 1:1 for pixel comparisons against qa_g3/relaxed_hair_closeup.
  qa_hair_closeup: {
    az: 28,
    el: 18,
    fov: 28,
    distanceScale: 0.56,
    targetKind: 'hair',
    offsetMeters: 0.005,
    offsetScale: 0.035,
  },
};

export interface ResolvedCameraPose {
  readonly cameraId: CameraId;
  readonly position: readonly [number, number, number];
  readonly target: readonly [number, number, number];
  readonly fov: number;
  readonly distance: number;
  readonly azimuthDeg: number;
  readonly elevationDeg: number;
  readonly targetY: number;
}

export function resolveCameraTargetY(def: LabCameraDefinition, metrics: LabModelMetrics): number {
  const safeHeight = Math.max(0.4, Number.isFinite(metrics.height) ? metrics.height : FALLBACK_METRICS.height);
  const fallbackHeadY = safeHeight * 0.9;
  const safeHeadY = Math.min(
    safeHeight,
    Math.max(0.3, Number.isFinite(metrics.headY) ? metrics.headY : fallbackHeadY),
  );
  const safeChestY = Math.max(
    0.2,
    Math.min(safeHeight, Number.isFinite(metrics.chestY) ? metrics.chestY : safeHeight * 0.65),
  );
  const extraScale = (def.offsetScale ?? 0) * safeHeight;
  switch (def.targetKind) {
    case 'full_center':
      return safeHeight * 0.54 + def.offsetMeters + extraScale;
    case 'chest':
      return safeChestY + def.offsetMeters + extraScale;
    case 'accessory_head':
    case 'head':
      return safeHeadY + def.offsetMeters + extraScale;
    case 'hair':
      return Math.min(safeHeight, safeHeadY + extraScale + def.offsetMeters);
  }
}

export function computeLabCameraPose(
  cameraId: CameraId,
  metrics: LabModelMetrics,
): ResolvedCameraPose {
  const def = CAMERA_DEFINITIONS[cameraId];
  const safeHeight = Math.max(0.4, Number.isFinite(metrics.height) ? metrics.height : FALLBACK_METRICS.height);
  const distance = safeHeight * def.distanceScale;
  const targetY = resolveCameraTargetY(def, metrics);
  const azRad = (def.az * Math.PI) / 180;
  const elRad = (def.el * Math.PI) / 180;
  const cosEl = Math.cos(elRad);
  const posX = distance * cosEl * Math.sin(azRad);
  const posY = targetY + distance * Math.sin(elRad);
  const posZ = distance * cosEl * Math.cos(azRad);
  return {
    cameraId,
    position: [posX, posY, posZ],
    target: [0, targetY, 0],
    fov: def.fov,
    distance,
    azimuthDeg: def.az,
    elevationDeg: def.el,
    targetY,
  };
}

export function applyCameraPose(
  camera: THREE.PerspectiveCamera,
  pose: ResolvedCameraPose,
): void {
  camera.position.set(pose.position[0], pose.position[1], pose.position[2]);
  camera.fov = pose.fov;
  camera.near = 0.05;
  camera.far = 40;
  camera.aspect = 1080 / 852;
  camera.updateProjectionMatrix();
  camera.lookAt(pose.target[0], pose.target[1], pose.target[2]);
  camera.updateMatrixWorld(true);
}
