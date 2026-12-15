import { computeFovCompensatedDistance } from '@neeko/rendering-core';
import type { VrmModelMetrics } from '@neeko/vrm-adapter';

export type CameraPresetId =
  | 'front_full'
  | 'face_closeup'
  | 'left_45'
  | 'right_45'
  | 'left_side'
  | 'right_side'
  | 'back'
  | 'hair_closeup'
  | 'eye_closeup';

export interface VrmMeasurement {
  readonly headY: number;
  readonly heightMeters: number;
}

export interface CameraPresetDefinition {
  readonly id: CameraPresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly baseFovDeg: number;
  /** Azimuth in degrees: 0° = +Z front, +90° = +X right, -90° = -X left, 180° = -Z back. */
  readonly azimuthDeg: number;
  /** Elevation in degrees above horizontal plane through target. */
  readonly elevationDeg: number;
  /** Base camera-to-target distance expressed as a multiple of `heightMeters`. */
  readonly distanceScale: number;
  /** Vertical target anchor mode. */
  readonly targetYMode: 'full_center' | 'head' | 'hair' | 'eye';
  /** Optional vertical offset in meters added to resolved target Y. */
  readonly targetYOffsetMeters?: number;
}

export interface CameraPresetPose {
  readonly presetId: CameraPresetId;
  readonly position: readonly [number, number, number];
  readonly target: readonly [number, number, number];
  readonly fov: number;
  readonly distance: number;
}

export const DEFAULT_VRM_MEASUREMENT: VrmMeasurement = {
  headY: 1.42,
  heightMeters: 1.56,
};

export const CAMERA_PRESETS: readonly CameraPresetDefinition[] = [
  {
    id: 'front_full',
    label: '正面全身',
    shortLabel: '正面全身',
    baseFovDeg: 34,
    azimuthDeg: 0,
    elevationDeg: 4,
    distanceScale: 1.92,
    targetYMode: 'full_center',
  },
  {
    id: 'face_closeup',
    label: '面部特写',
    shortLabel: '面部特写',
    baseFovDeg: 28,
    azimuthDeg: 0,
    elevationDeg: 2,
    distanceScale: 0.54,
    targetYMode: 'head',
    targetYOffsetMeters: 0.02,
  },
  {
    id: 'left_45',
    label: '左 45°',
    shortLabel: '左 45°',
    baseFovDeg: 34,
    azimuthDeg: -45,
    elevationDeg: 5,
    distanceScale: 1.45,
    targetYMode: 'full_center',
    targetYOffsetMeters: 0.14,
  },
  {
    id: 'right_45',
    label: '右 45°',
    shortLabel: '右 45°',
    baseFovDeg: 34,
    azimuthDeg: 45,
    elevationDeg: 5,
    distanceScale: 1.45,
    targetYMode: 'full_center',
    targetYOffsetMeters: 0.14,
  },
  {
    id: 'left_side',
    label: '左侧面',
    shortLabel: '左侧面',
    baseFovDeg: 34,
    azimuthDeg: -90,
    elevationDeg: 4,
    distanceScale: 1.85,
    targetYMode: 'full_center',
  },
  {
    id: 'right_side',
    label: '右侧面',
    shortLabel: '右侧面',
    baseFovDeg: 34,
    azimuthDeg: 90,
    elevationDeg: 4,
    distanceScale: 1.85,
    targetYMode: 'full_center',
  },
  {
    id: 'back',
    label: '背面',
    shortLabel: '背面',
    baseFovDeg: 34,
    azimuthDeg: 180,
    elevationDeg: 5,
    distanceScale: 1.92,
    targetYMode: 'full_center',
  },
  {
    id: 'hair_closeup',
    label: '头发特写',
    shortLabel: '头发特写',
    baseFovDeg: 28,
    azimuthDeg: 28,
    elevationDeg: 18,
    distanceScale: 0.56,
    targetYMode: 'hair',
    targetYOffsetMeters: 0.005,
  },
  {
    id: 'eye_closeup',
    label: '眼部特写',
    shortLabel: '眼部特写',
    baseFovDeg: 28,
    azimuthDeg: 6,
    elevationDeg: 1,
    distanceScale: 0.34,
    targetYMode: 'eye',
    targetYOffsetMeters: 0.002,
  },
] as const;

const CAMERA_PRESET_MAP: ReadonlyMap<CameraPresetId, CameraPresetDefinition> = new Map(
  CAMERA_PRESETS.map((preset) => [preset.id, preset]),
);

export function toVrmMeasurement(metrics: VrmModelMetrics): VrmMeasurement {
  return {
    headY: metrics.headY,
    heightMeters: metrics.height,
  };
}

export function getCameraPresetDefinition(presetId: CameraPresetId): CameraPresetDefinition {
  const found = CAMERA_PRESET_MAP.get(presetId);
  if (!found) {
    throw new Error(`Unknown camera preset: ${presetId}`);
  }
  return found;
}

function resolveTargetY(preset: CameraPresetDefinition, measurement: VrmMeasurement): number {
  const safeHeight = Math.max(0.4, Number.isFinite(measurement.heightMeters) ? measurement.heightMeters : 1.56);
  const fallbackHeadY = safeHeight * 0.9;
  const rawHeadY = Number.isFinite(measurement.headY) ? measurement.headY : fallbackHeadY;
  // Head anchor can never sit above the model height (clamped before offsets are applied).
  const safeHeadY = Math.min(safeHeight, Math.max(0.3, rawHeadY));
  const offset = preset.targetYOffsetMeters ?? 0;

  switch (preset.targetYMode) {
    case 'full_center':
      return safeHeight * 0.54 + offset;
    case 'head':
      return Math.min(safeHeight, safeHeadY + offset);
    case 'hair':
      // Anchor at head center (hair mass), not above the crown: the measured
      // head bone sits near eye level, so the earlier `+5% height + 0.04m`
      // offset pushed the whole head into the bottom half of the frame.
      // Clamp AFTER adding the offset so the target can never exceed model height.
      return Math.min(safeHeight, safeHeadY + safeHeight * 0.035 + offset);
    case 'eye':
      // Eye centers sit at the measured head bone height (~headY); any extra
      // +1.5%..2.5% height offset dropped the eyes ~300px below frame center.
      return Math.min(safeHeight, safeHeadY + offset);
  }
}

/**
 * Computes deterministic world-space camera position, look target, and effective FOV
 * for any of the 9 fixed look-dev presets, scaling dynamically from normalized VRM
 * measurements (`headY`, `heightMeters`) and compensating distance when `fovOverride` is active.
 */
export function computeCameraPresetPose(
  presetId: CameraPresetId,
  measurement: VrmMeasurement,
  fovOverride: number | null = null,
): CameraPresetPose {
  const preset = getCameraPresetDefinition(presetId);
  const safeHeight = Math.max(0.4, Number.isFinite(measurement.heightMeters) ? measurement.heightMeters : 1.56);
  const effectiveFov =
    fovOverride !== null && Number.isFinite(fovOverride)
      ? Math.max(10, Math.min(85, fovOverride))
      : preset.baseFovDeg;

  const baseDistance = safeHeight * preset.distanceScale;
  const distance = computeFovCompensatedDistance(baseDistance, preset.baseFovDeg, effectiveFov);

  const targetY = resolveTargetY(preset, measurement);
  const azRad = (preset.azimuthDeg * Math.PI) / 180;
  const elRad = (preset.elevationDeg * Math.PI) / 180;
  const cosEl = Math.cos(elRad);

  const posX = distance * cosEl * Math.sin(azRad);
  const posY = targetY + distance * Math.sin(elRad);
  const posZ = distance * cosEl * Math.cos(azRad);

  return {
    presetId,
    position: [posX, posY, posZ],
    target: [0, targetY, 0],
    fov: effectiveFov,
    distance,
  };
}
