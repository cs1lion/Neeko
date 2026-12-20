import type { EmotionState, RoomLighting, RoomNeonTheme } from '@neeko/protocol';
import { resolveBeijingTimePhase } from '../engine/lighting-composer.js';

export type UiThemePreference = 'auto' | 'day' | 'night';
export type ResolvedUiTheme = 'day' | 'night';

const THEME_PREF_KEY = 'neeko.client.uiTheme.v1';

export function loadUiThemePreference(): UiThemePreference {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'auto';
    const raw = window.localStorage.getItem(THEME_PREF_KEY);
    if (raw === 'day' || raw === 'night' || raw === 'auto') return raw;
    return 'auto';
  } catch {
    return 'auto';
  }
}

export function saveUiThemePreference(pref: UiThemePreference): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(THEME_PREF_KEY, pref);
  } catch {
    // Ignore storage quota or private mode failures
  }
}

export function cycleUiThemePreference(current: UiThemePreference): UiThemePreference {
  if (current === 'auto') return 'day';
  if (current === 'day') return 'night';
  return 'auto';
}

export function getUiThemePreferenceLabel(pref: UiThemePreference): string {
  if (pref === 'day') return '昼间奶油';
  if (pref === 'night') return '夜间曜石';
  return '随光自适应';
}

export interface ResolveUiThemeInput {
  readonly preference: UiThemePreference;
  readonly roomLightingPreset?: RoomLighting['preset'];
  readonly neonTheme?: RoomNeonTheme;
  readonly beijingHour: number;
}

/**
 * Resolves the active Porcelain Cream (day) vs Warm Obsidian (night) UI surface.
 * In `auto` mode, follows Neeko's live room lighting preset and Beijing circadian clock.
 */
export function resolveUiTheme(input: ResolveUiThemeInput): ResolvedUiTheme {
  if (input.preference === 'day') return 'day';
  if (input.preference === 'night') return 'night';

  if (
    input.roomLightingPreset === 'late_night_desk' ||
    input.roomLightingPreset === 'neon_celebration' ||
    input.neonTheme === 'party_pulse'
  ) {
    return 'night';
  }

  if (input.roomLightingPreset === 'daylight') {
    return 'day';
  }

  const phase = resolveBeijingTimePhase(input.beijingHour);
  return phase === 'night' ? 'night' : 'day';
}

export interface MoodAuraVisual {
  readonly label: string;
  readonly accentHex: string;
  readonly tone: 'warm' | 'calm' | 'lively' | 'tender';
}

const MOMENT_AURA_LABELS: Readonly<Record<string, MoodAuraVisual>> = {
  late_night_coding: { label: '深夜共战', accentHex: '#2E8696', tone: 'calm' },
  long_time_no_see: { label: '久别重逢', accentHex: '#D6684C', tone: 'lively' },
  milestone_celebration: { label: '欢呼时刻', accentHex: '#D97B48', tone: 'lively' },
  caught_bluffing: { label: '傲娇破防', accentHex: '#E06C78', tone: 'tender' },
};

/**
 * Maps Neeko's live EmotionState to a quiet, editorial mood aura indicator
 * used in the Live2D anime stage and companion header.
 */
export function resolveMoodAura(emotionState: EmotionState): MoodAuraVisual {
  const active = emotionState.activeMoment;
  if (active) {
    const matched = MOMENT_AURA_LABELS[active.type];
    if (matched) return matched;
    return { label: active.type, accentHex: '#D6684C', tone: 'warm' };
  }

  const { valence, arousal } = emotionState.current;
  if (valence >= 0.3 && arousal >= 0.35) {
    return { label: '元气明朗', accentHex: '#D6684C', tone: 'lively' };
  }
  if (valence >= 0.2) {
    return { label: '舒展惬意', accentHex: '#2A937C', tone: 'calm' };
  }
  if (valence <= -0.25) {
    return { label: '有点小情绪', accentHex: '#D15B69', tone: 'tender' };
  }
  if (arousal <= -0.25) {
    return { label: '安静放空', accentHex: '#8E7D70', tone: 'warm' };
  }
  return { label: '日常发呆', accentHex: '#C87855', tone: 'warm' };
}
