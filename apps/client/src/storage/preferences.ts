import { DEFAULT_LIVE2D_SET_ID, normalizeLive2DSetId, type Live2DAssetSetId } from '@neeko/live2d';
import type { CameraDirectorMode, RoomNeonTheme, RoomQualityTier } from '@neeko/protocol';
import { clamp } from '../engine/math.js';
import { DEFAULT_LOOK_TUNING, type CameraPreset, type LookTuning } from '../engine/types.js';

const STORAGE_KEY = 'neeko.client.preferences.v1';

export type ClientBodyMode = 'vrm3d' | 'live2d';
export type ClientNeekoVrmModelId = 'v3' | 'g7';

export interface ClientPreferences {
  lookTuning: LookTuning;
  cameraPreset: CameraPreset;
  cameraMode: CameraDirectorMode;
  qualityTier: RoomQualityTier;
  neonTheme: RoomNeonTheme;
  showTelemetry: boolean;
  bodyMode: ClientBodyMode;
  live2dSetId: Live2DAssetSetId;
  neekoModelId: ClientNeekoVrmModelId;
}

export const DEFAULT_CLIENT_PREFERENCES: Readonly<ClientPreferences> = {
  lookTuning: { ...DEFAULT_LOOK_TUNING },
  cameraPreset: 'bust',
  cameraMode: 'auto',
  qualityTier: 'standard',
  neonTheme: 'cream_daily',
  showTelemetry: false,
  bodyMode: 'vrm3d',
  live2dSetId: DEFAULT_LIVE2D_SET_ID,
  neekoModelId: 'v3',
};

function isValidNeekoModelId(value: unknown): value is ClientNeekoVrmModelId {
  return value === 'v3' || value === 'g7';
}

function isValidPreset(value: unknown): value is CameraPreset {
  return value === 'bust' || value === 'closeup' || value === 'room';
}

function isValidCameraMode(value: unknown): value is CameraDirectorMode {
  return (
    value === 'auto' ||
    value === 'wide' ||
    value === 'desk' ||
    value === 'follow' ||
    value === 'free_orbit'
  );
}

function isValidQualityTier(value: unknown): value is RoomQualityTier {
  return value === 'eco' || value === 'standard' || value === 'ultra';
}

function isValidNeonTheme(value: unknown): value is RoomNeonTheme {
  return (
    value === 'cream_daily' ||
    value === 'sakura_glow' ||
    value === 'ice_focus' ||
    value === 'party_pulse'
  );
}

function isValidBodyMode(value: unknown): value is ClientBodyMode {
  return value === 'vrm3d' || value === 'live2d';
}

function safeFiniteNumber(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return clamp(value, min, max);
}

function cloneDefaultPreferences(): ClientPreferences {
  return {
    lookTuning: { ...DEFAULT_LOOK_TUNING },
    cameraPreset: DEFAULT_CLIENT_PREFERENCES.cameraPreset,
    cameraMode: DEFAULT_CLIENT_PREFERENCES.cameraMode,
    qualityTier: DEFAULT_CLIENT_PREFERENCES.qualityTier,
    neonTheme: DEFAULT_CLIENT_PREFERENCES.neonTheme,
    showTelemetry: DEFAULT_CLIENT_PREFERENCES.showTelemetry,
    bodyMode: DEFAULT_CLIENT_PREFERENCES.bodyMode,
    live2dSetId: DEFAULT_CLIENT_PREFERENCES.live2dSetId,
    neekoModelId: DEFAULT_CLIENT_PREFERENCES.neekoModelId,
  };
}

/**
 * Fault-tolerant `localStorage` loader (guards Safari Private Mode, quota errors,
 * and corrupted/outdated payloads).
 */
export function loadClientPreferences(): ClientPreferences {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return cloneDefaultPreferences();
    }

    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return cloneDefaultPreferences();
    }

    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) {
      return cloneDefaultPreferences();
    }

    const record = parsed as Record<string, unknown>;
    const rawLook =
      typeof record.lookTuning === 'object' && record.lookTuning !== null
        ? (record.lookTuning as Record<string, unknown>)
        : {};

    return {
      lookTuning: {
        warmthOffset: safeFiniteNumber(rawLook.warmthOffset, DEFAULT_LOOK_TUNING.warmthOffset, -1, 1),
        brightnessMultiplier: safeFiniteNumber(
          rawLook.brightnessMultiplier,
          DEFAULT_LOOK_TUNING.brightnessMultiplier,
          0.5,
          1.5,
        ),
        rimLightIntensity: safeFiniteNumber(
          rawLook.rimLightIntensity,
          DEFAULT_LOOK_TUNING.rimLightIntensity,
          0,
          2,
        ),
        shadeSoftnessOffset: safeFiniteNumber(
          rawLook.shadeSoftnessOffset,
          DEFAULT_LOOK_TUNING.shadeSoftnessOffset,
          -0.5,
          0.5,
        ),
      },
      cameraPreset: isValidPreset(record.cameraPreset)
        ? record.cameraPreset
        : DEFAULT_CLIENT_PREFERENCES.cameraPreset,
      cameraMode: isValidCameraMode(record.cameraMode)
        ? record.cameraMode
        : DEFAULT_CLIENT_PREFERENCES.cameraMode,
      qualityTier: isValidQualityTier(record.qualityTier)
        ? record.qualityTier
        : DEFAULT_CLIENT_PREFERENCES.qualityTier,
      neonTheme: isValidNeonTheme(record.neonTheme)
        ? record.neonTheme
        : DEFAULT_CLIENT_PREFERENCES.neonTheme,
      showTelemetry:
        typeof record.showTelemetry === 'boolean'
          ? record.showTelemetry
          : DEFAULT_CLIENT_PREFERENCES.showTelemetry,
      bodyMode: isValidBodyMode(record.bodyMode)
        ? record.bodyMode
        : DEFAULT_CLIENT_PREFERENCES.bodyMode,
      live2dSetId:
        normalizeLive2DSetId(typeof record.live2dSetId === 'string' ? record.live2dSetId : null) ??
        DEFAULT_CLIENT_PREFERENCES.live2dSetId,
      neekoModelId: isValidNeekoModelId(record.neekoModelId)
        ? record.neekoModelId
        : DEFAULT_CLIENT_PREFERENCES.neekoModelId,
    };
  } catch {
    return cloneDefaultPreferences();
  }
}

export function saveClientPreferences(prefs: ClientPreferences): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Gracefully ignore Safari Private Mode / storage quota failures
  }
}
