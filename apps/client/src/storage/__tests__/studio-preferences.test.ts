import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STUDIO_PREFERENCES,
  loadStudioPreferences,
  resolveEffectiveOutputGain,
  saveStudioPreferences,
  sanitizeStudioPreferences,
} from '../studio-preferences.js';

function createMemoryStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

describe('studio-preferences', () => {
  it('returns safe defaults when storage is empty or corrupted', () => {
    const store = createMemoryStorage();
    expect(loadStudioPreferences(store)).toEqual(DEFAULT_STUDIO_PREFERENCES);

    store.setItem('neeko.client.studioPrefs.v1', '{bad json');
    expect(loadStudioPreferences(store)).toEqual(DEFAULT_STUDIO_PREFERENCES);
  });

  it('round-trips extended dynamic ids, roam lock, rendering profile, and audio settings', () => {
    const store = createMemoryStorage();
    const prefs = {
      autonomousRoam: false,
      audioMuted: true,
      audioVolume: 0.65,
      renderingProfileId: 'g4_anime' as const,
      live2dSetId: 'summer-kimono-v4',
      activeVrmModelId: 'custom_neeko_lab',
    };
    saveStudioPreferences(prefs, store);
    expect(loadStudioPreferences(store)).toEqual(prefs);
  });

  it('clamps out-of-range volume and sanitizes invalid rendering profile / oversized ids', () => {
    const sanitized = sanitizeStudioPreferences({
      autonomousRoam: 'invalid',
      audioMuted: 1,
      audioVolume: 4.5,
      renderingProfileId: 'unknown_profile',
      live2dSetId: '   ',
      activeVrmModelId: 'x'.repeat(120),
    });
    expect(sanitized).toEqual({
      autonomousRoam: true,
      audioMuted: false,
      audioVolume: 1,
      renderingProfileId: 'g7_anime',
      live2dSetId: null,
      activeVrmModelId: null,
    });

    expect(sanitizeStudioPreferences({ audioVolume: -0.5 }).audioVolume).toBe(0);
    expect(sanitizeStudioPreferences({ audioVolume: Number.NaN }).audioVolume).toBe(1);
  });

  it('resolves effective master output gain cleanly', () => {
    expect(resolveEffectiveOutputGain(true, 0.8)).toBe(0);
    expect(resolveEffectiveOutputGain(false, 0.45)).toBe(0.45);
    expect(resolveEffectiveOutputGain(false, 2)).toBe(1);
  });

  it('gracefully ignores storage read/write exceptions (e.g. Safari private mode)', () => {
    const throwingStore = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(loadStudioPreferences(throwingStore)).toEqual(DEFAULT_STUDIO_PREFERENCES);
    expect(() => saveStudioPreferences(DEFAULT_STUDIO_PREFERENCES, throwingStore)).not.toThrow();
  });
});
