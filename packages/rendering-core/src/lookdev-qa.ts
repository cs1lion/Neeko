export type LookDevLightingPreset = 'default' | 'studio' | 'sunset_room' | 'night_lamp';
export type LookDevToneMappingMode = 'AgX' | 'Neutral' | 'ACES';
export type LookDevFovPreset = 28 | 34 | 45;
export type LookDevViewMode = 'normal' | 'silhouette' | 'unlit';

export interface LookDevQaState {
  lightingPreset: LookDevLightingPreset;
  toneMapping: LookDevToneMappingMode;
  turntableAzimuthDeg: number;
  turntableElevationDeg: number;
  turntableAutoSpin: boolean;
  fovOverride: LookDevFovPreset | null;
  viewMode: LookDevViewMode;
  grayscale: boolean;
  faceReceiveShadow: boolean;
  bloomGuard: boolean;
  faceSdfEnabled: boolean;
  faceSdfSoftness: number;
  faceSdfSssIntensity: number;
  iblEnabled: boolean;
  timeScale: number;
}

export const DEFAULT_LOOKDEV_QA_STATE: LookDevQaState = {
  lightingPreset: 'default',
  toneMapping: 'AgX',
  turntableAzimuthDeg: 36,
  turntableElevationDeg: 44,
  turntableAutoSpin: false,
  fovOverride: null,
  viewMode: 'normal',
  grayscale: false,
  faceReceiveShadow: true,
  bloomGuard: false,
  faceSdfEnabled: true,
  faceSdfSoftness: 0.075,
  faceSdfSssIntensity: 0.16,
  iblEnabled: true,
  timeScale: 1,
};

export interface LookDevLightingConfig {
  label: string;
  keyColorHex: number;
  keyIntensity: number;
  rimColorHex: number;
  rimIntensity: number;
  hemiSkyHex: number;
  hemiGroundHex: number;
  hemiIntensity: number;
  bgColorHex: number;
  floorTintHex: number;
  ambientBoost: number;
}

export const LOOKDEV_LIGHTING_MATRIX: Record<
  Exclude<LookDevLightingPreset, 'default'>,
  LookDevLightingConfig
> = {
  studio: {
    label: '棚拍三点光',
    keyColorHex: 0xfff8f1,
    keyIntensity: 1.12,
    rimColorHex: 0xc2d8ff,
    rimIntensity: 0.96,
    hemiSkyHex: 0xf4f3ff,
    hemiGroundHex: 0x4c415e,
    hemiIntensity: 0.48,
    bgColorHex: 0x1a1728,
    floorTintHex: 0xd8d2e2,
    ambientBoost: 0.08,
  },
  sunset_room: {
    label: '日落房间',
    keyColorHex: 0xffb38a,
    keyIntensity: 1.28,
    rimColorHex: 0x8ea4ff,
    rimIntensity: 1.24,
    hemiSkyHex: 0xffcbb0,
    hemiGroundHex: 0x3b2c4e,
    hemiIntensity: 0.54,
    bgColorHex: 0x201526,
    floorTintHex: 0xd0b0a4,
    ambientBoost: 0.1,
  },
  night_lamp: {
    label: '台灯夜景',
    keyColorHex: 0xffcb99,
    keyIntensity: 0.86,
    rimColorHex: 0x88b4ff,
    rimIntensity: 1.48,
    hemiSkyHex: 0x62739e,
    hemiGroundHex: 0x261f38,
    hemiIntensity: 0.34,
    bgColorHex: 0x0c0b16,
    floorTintHex: 0x8e86aa,
    ambientBoost: 0.04,
  },
};

export const TONE_MAPPING_EXPOSURE: Record<LookDevToneMappingMode, number> = {
  AgX: 0.98,
  Neutral: 1.0,
  ACES: 0.94,
};

export const PORTRAIT_BASE_FOV_DEG = 34;

export function createDefaultLookDevQaState(): LookDevQaState {
  return { ...DEFAULT_LOOKDEV_QA_STATE };
}

/**
 * Compute spherical directional light coordinates around character center `[0, 1.1, 0]`
 * so 0° illuminates straight front (+Z), +90° side (+X), +180° pure rim (-Z).
 */
export function computeTurntableLightPosition(
  azimuthDeg: number,
  elevationDeg: number,
  radius = 3.4,
  targetY = 1.1,
): [number, number, number] {
  const az = (azimuthDeg * Math.PI) / 180;
  const el = (Math.max(5, Math.min(82, elevationDeg)) * Math.PI) / 180;
  const cosEl = Math.cos(el);
  const x = radius * cosEl * Math.sin(az);
  const y = targetY + radius * Math.sin(el);
  const z = radius * cosEl * Math.cos(az);
  return [x, y, z];
}

export interface MutableVec3Like {
  x: number;
  y: number;
  z: number;
}

/**
 * Zero-allocation variant of {@link computeTurntableLightPosition} for 60fps `useFrame` loops.
 * Writes spherical directional light coordinates directly into `out` and returns it.
 */
export function computeTurntableLightPositionInto<T extends MutableVec3Like>(
  out: T,
  azimuthDeg: number,
  elevationDeg: number,
  radius = 3.4,
  targetY = 1.1,
): T {
  const az = (azimuthDeg * Math.PI) / 180;
  const el = (Math.max(5, Math.min(82, elevationDeg)) * Math.PI) / 180;
  const cosEl = Math.cos(el);
  out.x = radius * cosEl * Math.sin(az);
  out.y = targetY + radius * Math.sin(el);
  out.z = radius * cosEl * Math.cos(az);
  return out;
}

/**
 * Scale camera-to-subject distance cleanly so portrait subject height stays steady across FOVs.
 */
export function computeFovCompensatedDistance(
  baseDistance: number,
  baseFovDeg: number,
  targetFovDeg: number,
): number {
  const safeBase = Math.max(10, Math.min(85, baseFovDeg));
  const safeTarget = Math.max(10, Math.min(85, targetFovDeg));
  const baseTan = Math.tan((safeBase * Math.PI) / 360);
  const targetTan = Math.tan((safeTarget * Math.PI) / 360);
  return baseDistance * (baseTan / Math.max(1e-4, targetTan));
}

export function clampAnimationTimeScale(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(0.05, Math.min(1.5, value));
}
