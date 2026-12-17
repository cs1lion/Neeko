import { describe, expect, it } from 'vitest';
import { DEFAULT_CLIENT_PREFERENCES, loadClientPreferences, saveClientPreferences } from '../preferences.js';

describe('Client preferences storage fault tolerance', () => {
  it('returns safe defaults when window/localStorage is absent (Node or restricted Safari context)', () => {
    const prefs = loadClientPreferences();
    expect(prefs).toEqual(DEFAULT_CLIENT_PREFERENCES);
    expect(() => saveClientPreferences(prefs)).not.toThrow();
  });

  it('gracefully falls back to defaults when localStorage throws or contains corrupted JSON', () => {
    const originalWindow = globalThis.window;

    try {
      // Simulate Safari Private Mode throwing SecurityError on getItem/setItem
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: {
          localStorage: {
            getItem: () => {
              throw new Error('SecurityError: storage denied');
            },
            setItem: () => {
              throw new Error('QuotaExceededError');
            },
          },
        },
      });

      expect(loadClientPreferences()).toEqual(DEFAULT_CLIENT_PREFERENCES);
      expect(() => saveClientPreferences({ ...DEFAULT_CLIENT_PREFERENCES })).not.toThrow();

      // Simulate corrupted JSON + out-of-range values
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: {
          localStorage: {
            getItem: () =>
              JSON.stringify({
                cameraPreset: 'invalid_preset',
                showTelemetry: true,
                lookTuning: {
                  warmthOffset: 999,
                  brightnessMultiplier: -5,
                  rimLightIntensity: Number.NaN,
                  shadeSoftnessOffset: -0.25,
                },
              }),
            setItem: () => {},
          },
        },
      });

      const sanitized = loadClientPreferences();
      expect(sanitized.cameraPreset).toBe('bust');
      expect(sanitized.qualityTier).toBe('standard');
      expect(sanitized.neonTheme).toBe('cream_daily');
      expect(sanitized.showTelemetry).toBe(true);
      expect(sanitized.lookTuning.warmthOffset).toBe(1);
      expect(sanitized.lookTuning.brightnessMultiplier).toBe(0.5);
      expect(sanitized.lookTuning.rimLightIntensity).toBe(1);
      expect(sanitized.lookTuning.shadeSoftnessOffset).toBe(-0.25);
      expect(sanitized.live2dSetId).toBe('v3');
      expect(sanitized.neekoModelId).toBe('v3');
    } finally {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: originalWindow,
      });
    }
  });

  it('persists valid qualityTier and neonTheme while rejecting invalid values', () => {
    const originalWindow = globalThis.window;
    const store = new Map<string, string>();
    try {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: {
          localStorage: {
            getItem: (k: string) => store.get(k) ?? null,
            setItem: (k: string, v: string) => {
              store.set(k, v);
            },
          },
        },
      });

      saveClientPreferences({
        ...DEFAULT_CLIENT_PREFERENCES,
        cameraMode: 'follow',
        qualityTier: 'ultra',
        neonTheme: 'sakura_glow',
        live2dSetId: 'classic-v2',
        neekoModelId: 'g7',
      });
      const loaded = loadClientPreferences();
      expect(loaded.cameraMode).toBe('follow');
      expect(loaded.qualityTier).toBe('ultra');
      expect(loaded.neonTheme).toBe('sakura_glow');
      expect(loaded.live2dSetId).toBe('classic-v2');
      expect(loaded.neekoModelId).toBe('g7');
    } finally {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: originalWindow,
      });
    }
  });
});
