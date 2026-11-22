import { clamp } from '../engine/math.js';
import { DEFAULT_LOOK_TUNING, type CameraPreset, type LookTuning } from '../engine/types.js';

const STORAGE_KEY = 'neeko.client.preferences.v1';

export interface ClientPreferences {
  lookTuning: LookTuning;
  cameraPreset: CameraPreset;
  showTelemetry: boolean;
}

export const DEFAULT_CLIENT_PREFERENCES: Readonly<ClientPreferences> = {
  lookTuning: { ...DEFAULT_LOOK_TUNING },
  cameraPreset: 'bust',
  showTelemetry: false,
};

function isValidPreset(value: unknown): value is CameraPreset {
  return value === 'bust' || value === 'closeup' || value === 'room';
}

function safeFiniteNumber(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return clamp(value, min, max);
}

/**
 * Fault-tolerant `localStorage` loader (guards Safari Private Mode, quota errors,
 * and corrupted/outdated payloads).
 */
export function loadClientPreferences(): ClientPreferences {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return {
        lookTuning: { ...DEFAULT_LOOK_TUNING },
        cameraPreset: DEFAULT_CLIENT_PREFERENCES.cameraPreset,
        showTelemetry: DEFAULT_CLIENT_PREFERENCES.showTelemetry,
      };
    }

    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return {
        lookTuning: { ...DEFAULT_LOOK_TUNING },
        cameraPreset: DEFAULT_CLIENT_PREFERENCES.cameraPreset,
        showTelemetry: DEFAULT_CLIENT_PREFERENCES.showTelemetry,
      };
    }

    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) {
      return {
        lookTuning: { ...DEFAULT_LOOK_TUNING },
        cameraPreset: DEFAULT_CLIENT_PREFERENCES.cameraPreset,
        showTelemetry: DEFAULT_CLIENT_PREFERENCES.showTelemetry,
      };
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
      showTelemetry:
        typeof record.showTelemetry === 'boolean'
          ? record.showTelemetry
          : DEFAULT_CLIENT_PREFERENCES.showTelemetry,
    };
  } catch {
    return {
      lookTuning: { ...DEFAULT_LOOK_TUNING },
      cameraPreset: DEFAULT_CLIENT_PREFERENCES.cameraPreset,
      showTelemetry: DEFAULT_CLIENT_PREFERENCES.showTelemetry,
    };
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
