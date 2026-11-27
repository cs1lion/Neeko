import type { RoomLighting, RoomNeonTheme } from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import {
  DEEP_INDIGO_SHADOW_FLOOR_RGB,
  LightingComposer,
  NEON_THEME_HEX,
  ROOM_PRESET_PALETTES,
  TIME_SKY_PALETTES,
  createInitialComputedLighting,
  resolveBeijingTimePhase,
} from '../lighting-composer.js';
import { DEFAULT_LOOK_TUNING, type ComputedLighting } from '../types.js';

const ALL_PRESETS: readonly RoomLighting[] = [
  { preset: 'daylight', colorHex: '#fff4e6', intensity: 0.8, ambientColorHex: '#cfe0f5' },
  { preset: 'sunset', colorHex: '#ff8a5b', intensity: 0.65, ambientColorHex: '#3b2437' },
  { preset: 'late_night_desk', colorHex: '#ffbe76', intensity: 0.45, ambientColorHex: '#1e2746' },
  { preset: 'cozy_warm', colorHex: '#ffd1a9', intensity: 0.75, ambientColorHex: '#3d2c2e' },
  { preset: 'neon_celebration', colorHex: '#ff6bcb', intensity: 0.9, ambientColorHex: '#2d1b69' },
  { preset: 'dim_sulk', colorHex: '#7c83db', intensity: 0.4, ambientColorHex: '#25263d' },
];

const ALL_NEON_THEMES: readonly RoomNeonTheme[] = [
  'cream_daily',
  'sakura_glow',
  'ice_focus',
  'party_pulse',
];

function expectValidComputedLighting(lighting: ComputedLighting): void {
  const tuples = [
    lighting.keyColorRgb,
    lighting.ambientColorRgb,
    lighting.shadowTintRgb,
    lighting.rimColorRgb,
    lighting.windowColorRgb,
    lighting.skyTopRgb,
    lighting.skyBottomRgb,
    lighting.lampColorRgb,
    lighting.monitorColorRgb,
    lighting.neonColorRgb,
    lighting.screenBounceRgb,
    lighting.bgTopRgb,
    lighting.bgBottomRgb,
  ];
  for (const rgb of tuples) {
    expect(rgb).toHaveLength(3);
    for (const channel of rgb) {
      expect(Number.isFinite(channel)).toBe(true);
      expect(channel).toBeGreaterThanOrEqual(0);
      expect(channel).toBeLessThanOrEqual(1);
    }
  }
  const scalars = [
    lighting.keyIntensity,
    lighting.ambientIntensity,
    lighting.rimIntensity,
    lighting.windowIntensity,
    lighting.starOpacity,
    lighting.lampIntensity,
    lighting.neonIntensity,
  ];
  for (const value of scalars) {
    expect(Number.isFinite(value)).toBe(true);
    expect(value).toBeGreaterThanOrEqual(0);
  }
}

describe('Cyber-Neon LightingComposer', () => {
  it('enforces non-black #1e1938 deep indigo-violet shadow floor and luminous character key across all 6 presets', () => {
    for (const roomLighting of ALL_PRESETS) {
      const composer = new LightingComposer();
      const out = createInitialComputedLighting();
      composer.step(0, roomLighting, DEFAULT_LOOK_TUNING, out, undefined, 0, {
        beijingHour: 22,
        weatherCondition: 'clear',
        neonTheme: 'cream_daily',
        beatPulse: 0,
      });

      expectValidComputedLighting(out);

      // Non-black #1e1938 backdrop floor + non-black lavender-indigo shadowTint
      expect(out.bgTopRgb[0]).toBeGreaterThanOrEqual(DEEP_INDIGO_SHADOW_FLOOR_RGB[0] - 1e-5);
      expect(out.bgTopRgb[1]).toBeGreaterThanOrEqual(DEEP_INDIGO_SHADOW_FLOOR_RGB[1] - 1e-5);
      expect(out.bgTopRgb[2]).toBeGreaterThanOrEqual(DEEP_INDIGO_SHADOW_FLOOR_RGB[2] - 1e-5);
      expect(out.bgBottomRgb[0]).toBeGreaterThanOrEqual(DEEP_INDIGO_SHADOW_FLOOR_RGB[0] - 1e-5);
      expect(out.bgBottomRgb[1]).toBeGreaterThanOrEqual(DEEP_INDIGO_SHADOW_FLOOR_RGB[1] - 1e-5);
      expect(out.bgBottomRgb[2]).toBeGreaterThanOrEqual(DEEP_INDIGO_SHADOW_FLOOR_RGB[2] - 1e-5);
      expect(out.shadowTintRgb[0]).toBeGreaterThan(0.15);
      expect(out.shadowTintRgb[2]).toBeGreaterThan(0.25);

      // Luminous character key (>= 0.7) and bright facial fill even in late_night_desk / dim_sulk
      expect(out.keyIntensity).toBeGreaterThanOrEqual(0.7);
      const keyLum = 0.2126 * out.keyColorRgb[0] + 0.7152 * out.keyColorRgb[1] + 0.0722 * out.keyColorRgb[2];
      expect(keyLum).toBeGreaterThan(0.65);
      expect(out.ambientColorRgb[0]).toBeGreaterThanOrEqual(0.55);
      expect(out.ambientColorRgb[2]).toBeGreaterThanOrEqual(0.65);
      expect(out.rimIntensity).toBeGreaterThan(0.9);
    }
  });

  it('keeps #1e1938 backdrop floor even under dark QA night_lamp preset and zero protocol intensity', () => {
    const composer = new LightingComposer();
    const out = createInitialComputedLighting();
    composer.step(
      0,
      { preset: 'dim_sulk', colorHex: '#4a4e8a', intensity: 0, ambientColorHex: '#050508' },
      DEFAULT_LOOK_TUNING,
      out,
    );
    expect(out.keyIntensity).toBeGreaterThanOrEqual(0.7);
    expect(out.bgBottomRgb[2]).toBeGreaterThanOrEqual(DEEP_INDIGO_SHADOW_FLOOR_RGB[2] - 1e-5);

    const qaOut = createInitialComputedLighting();
    composer.step(0, ALL_PRESETS[2]!, DEFAULT_LOOK_TUNING, qaOut, undefined, 0, undefined, 'night_lamp');
    expect(qaOut.bgBottomRgb[0]).toBeGreaterThanOrEqual(DEEP_INDIGO_SHADOW_FLOOR_RGB[0] - 1e-5);
    expect(qaOut.bgBottomRgb[1]).toBeGreaterThanOrEqual(DEEP_INDIGO_SHADOW_FLOOR_RGB[1] - 1e-5);
    expect(qaOut.bgBottomRgb[2]).toBeGreaterThanOrEqual(DEEP_INDIGO_SHADOW_FLOOR_RGB[2] - 1e-5);
  });

  it('produces distinct vivid cyber-neon colors for all 4 NEON_THEME_HEX themes and boosts neonIntensity with beatPulse', () => {
    expect(NEON_THEME_HEX.cream_daily).toBe('#5ce1e6');
    expect(NEON_THEME_HEX.sakura_glow).toBe('#ff66c4');
    expect(NEON_THEME_HEX.ice_focus).toBe('#4ff3ff');
    expect(NEON_THEME_HEX.party_pulse).toBe('#c678ff');

    const observedColors: string[] = [];
    for (const theme of ALL_NEON_THEMES) {
      const composer = new LightingComposer();
      const baseOut = createInitialComputedLighting();
      const beatOut = createInitialComputedLighting();

      composer.step(0, ALL_PRESETS[0]!, DEFAULT_LOOK_TUNING, baseOut, undefined, 0, {
        beijingHour: 20,
        weatherCondition: 'clear',
        neonTheme: theme,
        beatPulse: 0,
      });
      composer.step(0, ALL_PRESETS[0]!, DEFAULT_LOOK_TUNING, beatOut, undefined, 0, {
        beijingHour: 20,
        weatherCondition: 'clear',
        neonTheme: theme,
        beatPulse: 1,
      });

      expect(beatOut.neonIntensity).toBeGreaterThan(baseOut.neonIntensity + 0.4);
      observedColors.push(baseOut.neonColorRgb.map((v) => v.toFixed(2)).join(','));
    }

    expect(new Set(observedColors).size).toBe(4);
  });

  it('mutates ComputedLighting tuples in-place during damped steps without regression on fields or sky phases', () => {
    expect(Object.keys(ROOM_PRESET_PALETTES)).toHaveLength(6);
    expect(Object.keys(TIME_SKY_PALETTES)).toEqual(['morning', 'day', 'sunset', 'night']);
    expect(resolveBeijingTimePhase(8)).toBe('morning');
    expect(resolveBeijingTimePhase(14)).toBe('day');
    expect(resolveBeijingTimePhase(18)).toBe('sunset');
    expect(resolveBeijingTimePhase(23)).toBe('night');

    const composer = new LightingComposer();
    const out = createInitialComputedLighting();
    const keyTupleRef = out.keyColorRgb;
    const neonTupleRef = out.neonColorRgb;
    const bgBottomTupleRef = out.bgBottomRgb;

    composer.step(0, ALL_PRESETS[0]!, DEFAULT_LOOK_TUNING, out, undefined, 0, {
      beijingHour: 14,
      weatherCondition: 'clear',
      neonTheme: 'ice_focus',
      beatPulse: 0,
      lampOn: true,
    });
    const daylightLamp = out.lampIntensity;
    expect(daylightLamp).toBeGreaterThan(0);

    composer.step(0.016, ALL_PRESETS[4]!, DEFAULT_LOOK_TUNING, out, undefined, 0.5, {
      beijingHour: 23,
      weatherCondition: 'rain',
      neonTheme: 'sakura_glow',
      beatPulse: 0.85,
      lampOn: false,
    });

    expect(out.keyColorRgb).toBe(keyTupleRef);
    expect(out.neonColorRgb).toBe(neonTupleRef);
    expect(out.bgBottomRgb).toBe(bgBottomTupleRef);
    expect(out.lampIntensity).toBeLessThan(daylightLamp);
    expect(out.starOpacity).toBeGreaterThan(0);
    expectValidComputedLighting(out);
  });
});
