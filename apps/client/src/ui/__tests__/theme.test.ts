import { createInitialEmotionState } from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import {
  cycleUiThemePreference,
  getUiThemePreferenceLabel,
  resolveMoodAura,
  resolveUiTheme,
} from '../theme.js';

describe('Porcelain Cream Atelier UI Theme Resolution', () => {
  it('respects explicit manual day/night preferences regardless of room lighting or hour', () => {
    expect(
      resolveUiTheme({
        preference: 'day',
        roomLightingPreset: 'late_night_desk',
        neonTheme: 'party_pulse',
        beijingHour: 23,
      }),
    ).toBe('day');

    expect(
      resolveUiTheme({
        preference: 'night',
        roomLightingPreset: 'daylight',
        neonTheme: 'cream_daily',
        beijingHour: 11,
      }),
    ).toBe('night');
  });

  it('adapts automatically to live room lighting presets and Beijing circadian hours', () => {
    expect(
      resolveUiTheme({
        preference: 'auto',
        roomLightingPreset: 'late_night_desk',
        beijingHour: 13,
      }),
    ).toBe('night');

    expect(
      resolveUiTheme({
        preference: 'auto',
        roomLightingPreset: 'neon_celebration',
        beijingHour: 10,
      }),
    ).toBe('night');

    expect(
      resolveUiTheme({
        preference: 'auto',
        neonTheme: 'party_pulse',
        beijingHour: 14,
      }),
    ).toBe('night');

    expect(
      resolveUiTheme({
        preference: 'auto',
        roomLightingPreset: 'daylight',
        beijingHour: 23,
      }),
    ).toBe('day');

    // Circadian fallback when preset is sunset/undefined
    expect(
      resolveUiTheme({
        preference: 'auto',
        beijingHour: 12,
      }),
    ).toBe('day');

    expect(
      resolveUiTheme({
        preference: 'auto',
        beijingHour: 22,
      }),
    ).toBe('night');
  });

  it('cycles preferences cleanly auto -> day -> night -> auto with Chinese labels', () => {
    expect(cycleUiThemePreference('auto')).toBe('day');
    expect(cycleUiThemePreference('day')).toBe('night');
    expect(cycleUiThemePreference('night')).toBe('auto');

    expect(getUiThemePreferenceLabel('auto')).toBe('随光自适应');
    expect(getUiThemePreferenceLabel('day')).toBe('昼间奶油');
    expect(getUiThemePreferenceLabel('night')).toBe('夜间曜石');
  });

  it('maps active EmotionMoment and valence/arousal vectors to editorial mood aura labels', () => {
    const base = createInitialEmotionState('2026-12-18T12:00:00.000Z');
    const defaultAura = resolveMoodAura(base);
    expect(defaultAura.label.length).toBeGreaterThan(0);

    const momentAura = resolveMoodAura({
      ...base,
      activeMoment: {
        type: 'caught_bluffing',
        intensity: 0.8,
        triggeredAt: '2026-12-18T12:00:00.000Z',
        expiresAt: '2026-12-18T12:01:00.000Z',
        reason: 'conversation',
      },
    });
    expect(momentAura.label).toBe('傲娇破防');
    expect(momentAura.tone).toBe('tender');

    const livelyAura = resolveMoodAura({
      ...base,
      activeMoment: null,
      current: { ...base.current, valence: 0.65, arousal: 0.5 },
    });
    expect(livelyAura.label).toBe('元气明朗');
  });
});
