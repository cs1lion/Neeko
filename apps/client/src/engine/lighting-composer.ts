import type {
  RoomAmbientState,
  RoomLighting,
  RoomNeonTheme,
  RoomWeatherCondition,
} from '@neeko/protocol';
import {
  LOOKDEV_LIGHTING_MATRIX,
  type LookDevLightingPreset,
} from './lookdev-qa.js';
import { applyWarmthToRgbInPlace, clamp, damp, dampRgbInPlace, parseHexIntoRgb } from './math.js';
import type { ComputedLighting, LoftEnvironmentInputs, LookTuning } from './types.js';

export type BeijingTimePhase = 'morning' | 'day' | 'sunset' | 'night';

export function resolveBeijingTimePhase(hour: number): BeijingTimePhase {
  const h = ((Math.floor(hour) % 24) + 24) % 24;
  if (h >= 5 && h <= 10) return 'morning';
  if (h >= 11 && h <= 16) return 'day';
  if (h >= 17 && h <= 19) return 'sunset';
  return 'night';
}

const BEIJING_HOUR_FORMATTER: Intl.DateTimeFormat | null = (() => {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Shanghai',
      hour: 'numeric',
      hour12: false,
    });
  } catch {
    return null;
  }
})();

export function getCurrentBeijingHour(nowMsOrDate: Date | number = Date.now()): number {
  const ms = typeof nowMsOrDate === 'number' ? nowMsOrDate : nowMsOrDate.getTime();
  if (BEIJING_HOUR_FORMATTER) {
    try {
      const parsed = Number(BEIJING_HOUR_FORMATTER.format(ms));
      if (Number.isFinite(parsed)) {
        return parsed % 24;
      }
    } catch {
      // Fallback to UTC+8 offset below
    }
  }
  return (((Math.floor(ms / 3_600_000) + 8) % 24) + 24) % 24;
}

export interface PresetRoomPalette {
  readonly windowHex: string;
  readonly windowIntensity: number;
  readonly lampHex: string;
  readonly lampIntensity: number;
  readonly rimHex: string;
  readonly rimBaseIntensity: number;
  readonly monitorHex: string;
  readonly bgTopHex: string;
  readonly bgBottomHex: string;
}

export const ASTRAL_GEMINI_PALETTE = {
  blue: '#4285f4',
  violet: '#9b72cb',
  pink: '#f472b6',
} as const;

export const ROOM_PRESET_PALETTES: Readonly<Record<RoomLighting['preset'], PresetRoomPalette>> = {
  daylight: {
    windowHex: '#b8dcff',
    windowIntensity: 0.96,
    lampHex: '#e6d8ff',
    lampIntensity: 0.64,
    rimHex: '#9b72cb',
    rimBaseIntensity: 1.18,
    monitorHex: '#4285f4',
    bgTopHex: '#25214d',
    bgBottomHex: '#1e1938',
  },
  sunset: {
    windowHex: '#f472b6',
    windowIntensity: 1.02,
    lampHex: '#ffd1dc',
    lampIntensity: 0.9,
    rimHex: '#f472b6',
    rimBaseIntensity: 1.28,
    monitorHex: '#f472b6',
    bgTopHex: '#352254',
    bgBottomHex: '#221a40',
  },
  late_night_desk: {
    windowHex: '#4285f4',
    windowIntensity: 0.62,
    lampHex: '#d8c8ff',
    lampIntensity: 1.22,
    rimHex: '#4285f4',
    rimBaseIntensity: 1.26,
    monitorHex: '#9b72cb',
    bgTopHex: '#211d46',
    bgBottomHex: '#1e1938',
  },
  cozy_warm: {
    windowHex: '#dcd0ff',
    windowIntensity: 0.88,
    lampHex: '#ffe2c8',
    lampIntensity: 0.98,
    rimHex: '#9b72cb',
    rimBaseIntensity: 1.2,
    monitorHex: '#7cc4fa',
    bgTopHex: '#2c224e',
    bgBottomHex: '#1f1a3c',
  },
  neon_celebration: {
    windowHex: '#9b72cb',
    windowIntensity: 0.96,
    lampHex: '#f472b6',
    lampIntensity: 1.28,
    rimHex: '#4285f4',
    rimBaseIntensity: 1.45,
    monitorHex: '#f472b6',
    bgTopHex: '#321e5d',
    bgBottomHex: '#211842',
  },
  dim_sulk: {
    windowHex: '#5c6bc0',
    windowIntensity: 0.54,
    lampHex: '#9b72cb',
    lampIntensity: 0.68,
    rimHex: '#7cc4fa',
    rimBaseIntensity: 1.06,
    monitorHex: '#9b72cb',
    bgTopHex: '#241f46',
    bgBottomHex: '#1e1938',
  },
};

export const NEON_THEME_HEX: Readonly<Record<RoomNeonTheme, string>> = {
  cream_daily: '#9b72cb',
  sakura_glow: '#f472b6',
  ice_focus: '#4285f4',
  party_pulse: '#c084fc',
};

export const TIME_SKY_PALETTES: Readonly<
  Record<BeijingTimePhase, { readonly top: string; readonly bottom: string; readonly stars: number }>
> = {
  morning: { top: '#5e8ee8', bottom: '#f4a8d0', stars: 0.08 },
  day: { top: '#4285f4', bottom: '#a8d8ff', stars: 0.0 },
  sunset: { top: '#4b2d7a', bottom: '#f472b6', stars: 0.32 },
  night: { top: '#141536', bottom: '#432873', stars: 0.96 },
};

// Deep indigo-violet backdrop floor (#1e1938): strictly non-black evening floor
export const DEEP_INDIGO_SHADOW_FLOOR_RGB: readonly [number, number, number] = [
  30 / 255,
  25 / 255,
  56 / 255,
];
// Indigo-lavender hemisphere ground bounce (#322858): keeps anime underside shadows luminous & non-black
const LAVENDER_SHADOW_RGB: readonly [number, number, number] = [50 / 255, 40 / 255, 88 / 255];
// Warm cyber-cream key anchor (#FFF5E8)
const CREAM_KEY_RGB: readonly [number, number, number] = [1.0, 0.961, 0.91];

export function createInitialComputedLighting(): ComputedLighting {
  return {
    keyColorRgb: [1, 0.96, 0.91],
    keyIntensity: 1.15,
    ambientColorRgb: [0.95, 0.85, 0.94],
    ambientIntensity: 0.72,
    shadowTintRgb: [LAVENDER_SHADOW_RGB[0], LAVENDER_SHADOW_RGB[1], LAVENDER_SHADOW_RGB[2]],
    rimColorRgb: [0.62, 0.47, 1],
    rimIntensity: 1.15,
    windowColorRgb: [0.87, 0.96, 1],
    windowIntensity: 0.96,
    skyTopRgb: [0.35, 0.58, 0.92],
    skyBottomRgb: [0.66, 0.9, 1],
    starOpacity: 0,
    lampColorRgb: [1, 0.88, 0.72],
    lampIntensity: 0.75,
    monitorColorRgb: [0.31, 0.95, 1],
    neonColorRgb: [0.36, 0.88, 0.9],
    neonIntensity: 1.15,
    screenBounceRgb: [0.47, 0.78, 0.89],
    bgTopRgb: [0.17, 0.14, 0.31],
    bgBottomRgb: [0.13, 0.11, 0.24],
  };
}

function mixWeatherIntoSky(
  weather: RoomWeatherCondition,
  skyTop: [number, number, number],
  skyBottom: [number, number, number],
  starOpacity: number,
): number {
  switch (weather) {
    case 'cloudy':
      skyTop[0] *= 0.84;
      skyTop[1] *= 0.85;
      skyTop[2] *= 0.9;
      skyBottom[0] *= 0.88;
      skyBottom[1] *= 0.88;
      skyBottom[2] *= 0.92;
      return starOpacity * 0.35;
    case 'rain':
      skyTop[0] *= 0.68;
      skyTop[1] *= 0.72;
      skyTop[2] *= 0.86;
      skyBottom[0] *= 0.7;
      skyBottom[1] *= 0.74;
      skyBottom[2] *= 0.88;
      return starOpacity * 0.12;
    case 'snow':
      skyTop[0] = clamp(skyTop[0] * 0.82 + 0.14, 0, 1);
      skyTop[1] = clamp(skyTop[1] * 0.84 + 0.14, 0, 1);
      skyTop[2] = clamp(skyTop[2] * 0.88 + 0.14, 0, 1);
      skyBottom[0] = clamp(skyBottom[0] * 0.82 + 0.14, 0, 1);
      skyBottom[1] = clamp(skyBottom[1] * 0.84 + 0.14, 0, 1);
      skyBottom[2] = clamp(skyBottom[2] * 0.88 + 0.14, 0, 1);
      return starOpacity * 0.2;
    case 'storm':
      skyTop[0] *= 0.56;
      skyTop[1] *= 0.54;
      skyTop[2] *= 0.76;
      skyBottom[0] *= 0.58;
      skyBottom[1] *= 0.56;
      skyBottom[2] *= 0.78;
      return starOpacity * 0.05;
    case 'clear':
    default:
      return starOpacity;
  }
}

/**
 * Composes protocol `AvatarCommand.roomLighting`, Beijing time-of-day sky,
 * `RoomWeatherState`, cyber-cream neon theme, `beatPulse`, and `LookTuning`
 * into pre-allocated `ComputedLighting` (zero per-frame GC).
 */
export class LightingComposer {
  private readonly rawKey: [number, number, number] = [1, 1, 1];
  private readonly rawAmbient: [number, number, number] = [0.95, 0.85, 0.94];
  private readonly rawRim: [number, number, number] = [1, 1, 1];
  private readonly rawWindow: [number, number, number] = [1, 1, 1];
  private readonly rawLamp: [number, number, number] = [1, 1, 1];
  private readonly rawMonitor: [number, number, number] = [0.5, 0.8, 1];
  private readonly rawNeon: [number, number, number] = [1, 0.89, 0.77];
  private readonly rawBgTop: [number, number, number] = [0.26, 0.21, 0.38];
  private readonly rawBgBottom: [number, number, number] = [0.18, 0.14, 0.27];
  private readonly rawSkyTop: [number, number, number] = [0.5, 0.7, 0.94];
  private readonly rawSkyBottom: [number, number, number] = [0.85, 0.92, 1];

  private readonly targetKey: [number, number, number] = [1, 1, 1];
  private readonly targetAmbient: [number, number, number] = [0.95, 0.85, 0.94];
  private readonly targetRim: [number, number, number] = [1, 1, 1];
  private readonly targetWindow: [number, number, number] = [1, 1, 1];
  private readonly targetLamp: [number, number, number] = [1, 1, 1];
  private readonly targetMonitor: [number, number, number] = [0.5, 0.8, 1];
  private readonly targetNeon: [number, number, number] = [1, 0.89, 0.77];
  private readonly targetBounce: [number, number, number] = [0.55, 0.76, 0.98];

  private initialized = false;

  private hexNumIntoRgb(hex: number, out: [number, number, number]): void {
    out[0] = ((hex >> 16) & 0xff) / 255;
    out[1] = ((hex >> 8) & 0xff) / 255;
    out[2] = (hex & 0xff) / 255;
  }

  public step(
    dt: number,
    roomLighting: RoomLighting,
    tuning: LookTuning,
    out: ComputedLighting,
    ambientState?: RoomAmbientState,
    elapsedSec = 0,
    env?: LoftEnvironmentInputs,
    lookDevPreset?: LookDevLightingPreset,
  ): void {
    const palette = ROOM_PRESET_PALETTES[roomLighting.preset];
    const qaPreset =
      lookDevPreset && lookDevPreset !== 'default'
        ? LOOKDEV_LIGHTING_MATRIX[lookDevPreset]
        : null;
    const brightness = clamp(tuning.brightnessMultiplier, 0.5, 1.5);
    const rimMult = clamp(tuning.rimLightIntensity, 0, 2);

    if (qaPreset) {
      this.hexNumIntoRgb(qaPreset.keyColorHex, this.rawKey);
      this.hexNumIntoRgb(qaPreset.hemiSkyHex, this.rawAmbient);
      this.hexNumIntoRgb(qaPreset.rimColorHex, this.rawRim);
    } else {
      parseHexIntoRgb(roomLighting.colorHex, this.rawKey);
      // Blend warm cream key (#FFF5E8) so Neeko's face, eyes, and skin stay bright & clean
      this.rawKey[0] = this.rawKey[0] * 0.5 + CREAM_KEY_RGB[0] * 0.5;
      this.rawKey[1] = this.rawKey[1] * 0.5 + CREAM_KEY_RGB[1] * 0.5;
      this.rawKey[2] = this.rawKey[2] * 0.5 + CREAM_KEY_RGB[2] * 0.5;

      // Soft lavender/cream upper fill so facial shadows stay airy even in late_night_desk / dim_sulk
      parseHexIntoRgb(roomLighting.ambientColorHex ?? '#f3d9f0', this.rawAmbient);
      this.rawAmbient[0] = Math.max(0.58, this.rawAmbient[0] * 0.62 + 0.36);
      this.rawAmbient[1] = Math.max(0.54, this.rawAmbient[1] * 0.62 + 0.34);
      this.rawAmbient[2] = Math.max(0.68, this.rawAmbient[2] * 0.62 + 0.36);

      // Vivid cyber-neon rim light lifted slightly with soft lavender-white for crisp silhouette read
      parseHexIntoRgb(palette.rimHex, this.rawRim);
      this.rawRim[0] = this.rawRim[0] * 0.88 + 0.957 * 0.12;
      this.rawRim[1] = this.rawRim[1] * 0.88 + 0.941 * 0.12;
      this.rawRim[2] = this.rawRim[2] * 0.88 + 1.0 * 0.12;
    }
    parseHexIntoRgb(palette.windowHex, this.rawWindow);
    parseHexIntoRgb(palette.lampHex, this.rawLamp);
    parseHexIntoRgb(palette.monitorHex, this.rawMonitor);
    parseHexIntoRgb(palette.bgTopHex, this.rawBgTop);
    parseHexIntoRgb(palette.bgBottomHex, this.rawBgBottom);

    // Ensure room backdrop never collapses into pure black (#1e1938 deep indigo-violet floor)
    if (qaPreset) {
      this.hexNumIntoRgb(qaPreset.bgColorHex, this.rawBgTop);
      this.hexNumIntoRgb(qaPreset.bgColorHex, this.rawBgBottom);
    }
    this.rawBgTop[0] = Math.max(DEEP_INDIGO_SHADOW_FLOOR_RGB[0], this.rawBgTop[0]);
    this.rawBgTop[1] = Math.max(DEEP_INDIGO_SHADOW_FLOOR_RGB[1], this.rawBgTop[1]);
    this.rawBgTop[2] = Math.max(DEEP_INDIGO_SHADOW_FLOOR_RGB[2], this.rawBgTop[2]);
    this.rawBgBottom[0] = Math.max(DEEP_INDIGO_SHADOW_FLOOR_RGB[0], this.rawBgBottom[0]);
    this.rawBgBottom[1] = Math.max(DEEP_INDIGO_SHADOW_FLOOR_RGB[1], this.rawBgBottom[1]);
    this.rawBgBottom[2] = Math.max(DEEP_INDIGO_SHADOW_FLOOR_RGB[2], this.rawBgBottom[2]);

    const beijingHour = env?.beijingHour ?? getCurrentBeijingHour();
    const phase = resolveBeijingTimePhase(beijingHour);
    const skyPalette = TIME_SKY_PALETTES[phase];
    parseHexIntoRgb(skyPalette.top, this.rawSkyTop);
    parseHexIntoRgb(skyPalette.bottom, this.rawSkyBottom);
    const targetStars = mixWeatherIntoSky(
      env?.weatherCondition ?? 'clear',
      this.rawSkyTop,
      this.rawSkyBottom,
      skyPalette.stars,
    );

    const neonTheme = env?.neonTheme ?? 'cream_daily';
    parseHexIntoRgb(NEON_THEME_HEX[neonTheme], this.rawNeon);
    const beatPulse = clamp(env?.beatPulse ?? 0, 0, 1);
    const targetNeonIntensity = 1.1 + beatPulse * 0.55;

    if (env?.screenBounceRgb) {
      this.targetBounce[0] = clamp(env.screenBounceRgb[0], 0, 1);
      this.targetBounce[1] = clamp(env.screenBounceRgb[1], 0, 1);
      this.targetBounce[2] = clamp(env.screenBounceRgb[2], 0, 1);
    } else {
      this.targetBounce[0] = this.rawNeon[0] * 0.6 + 0.25;
      this.targetBounce[1] = this.rawNeon[1] * 0.6 + 0.25;
      this.targetBounce[2] = this.rawNeon[2] * 0.6 + 0.35;
    }

    if (ambientState && ambientState.monitorMode !== 'idle') {
      parseHexIntoRgb(ambientState.accentHex, this.rawMonitor);
      let pulseScale = 1;
      if (ambientState.pulse === 'alert_blink') {
        pulseScale = 0.42 + 0.58 * (0.5 + 0.5 * Math.sin(elapsedSec * 7.5));
      } else if (ambientState.pulse === 'breathe') {
        pulseScale = 0.55 + 0.45 * (0.5 + 0.5 * Math.sin(elapsedSec * 2.6));
      }
      this.targetMonitor[0] = clamp(this.rawMonitor[0] * pulseScale, 0, 1);
      this.targetMonitor[1] = clamp(this.rawMonitor[1] * pulseScale, 0, 1);
      this.targetMonitor[2] = clamp(this.rawMonitor[2] * pulseScale, 0, 1);
    } else {
      this.targetMonitor[0] = this.rawMonitor[0];
      this.targetMonitor[1] = this.rawMonitor[1];
      this.targetMonitor[2] = this.rawMonitor[2];
    }

    applyWarmthToRgbInPlace(this.rawKey, tuning.warmthOffset, this.targetKey);
    applyWarmthToRgbInPlace(this.rawAmbient, tuning.warmthOffset * 0.65, this.targetAmbient);
    applyWarmthToRgbInPlace(this.rawRim, tuning.warmthOffset * 0.45, this.targetRim);
    applyWarmthToRgbInPlace(this.rawWindow, tuning.warmthOffset * 0.8, this.targetWindow);
    applyWarmthToRgbInPlace(this.rawLamp, tuning.warmthOffset * 0.5, this.targetLamp);
    applyWarmthToRgbInPlace(this.rawNeon, tuning.warmthOffset * 0.35, this.targetNeon);

    const targetKeyIntensity = qaPreset
      ? qaPreset.keyIntensity * brightness
      : (0.84 + roomLighting.intensity * 0.92) * brightness;
    const targetAmbientIntensity = qaPreset
      ? (qaPreset.hemiIntensity + qaPreset.ambientBoost) * brightness
      : (0.36 + roomLighting.intensity * 0.24) * brightness;
    const targetRimIntensity = qaPreset
      ? qaPreset.rimIntensity * rimMult
      : palette.rimBaseIntensity * rimMult * (0.85 + roomLighting.intensity * 0.3);
    const targetWindowIntensity = palette.windowIntensity * brightness;
    const lampOn = env?.lampOn ?? true;
    const targetLampIntensity = lampOn ? palette.lampIntensity * brightness : 0;

    // Shadow tint stays non-black indigo-lavender (never #000000), honoring QA ground hex when active
    if (qaPreset) {
      this.hexNumIntoRgb(qaPreset.hemiGroundHex, out.shadowTintRgb);
      out.shadowTintRgb[0] = Math.max(LAVENDER_SHADOW_RGB[0] * 0.8, out.shadowTintRgb[0]);
      out.shadowTintRgb[1] = Math.max(LAVENDER_SHADOW_RGB[1] * 0.8, out.shadowTintRgb[1]);
      out.shadowTintRgb[2] = Math.max(LAVENDER_SHADOW_RGB[2] * 0.8, out.shadowTintRgb[2]);
    } else {
      out.shadowTintRgb[0] = LAVENDER_SHADOW_RGB[0];
      out.shadowTintRgb[1] = LAVENDER_SHADOW_RGB[1];
      out.shadowTintRgb[2] = LAVENDER_SHADOW_RGB[2];
    }

    if (!this.initialized || dt <= 0) {
      this.initialized = true;
      out.keyColorRgb[0] = this.targetKey[0];
      out.keyColorRgb[1] = this.targetKey[1];
      out.keyColorRgb[2] = this.targetKey[2];
      out.keyIntensity = targetKeyIntensity;

      out.ambientColorRgb[0] = this.targetAmbient[0];
      out.ambientColorRgb[1] = this.targetAmbient[1];
      out.ambientColorRgb[2] = this.targetAmbient[2];
      out.ambientIntensity = targetAmbientIntensity;

      out.rimColorRgb[0] = this.targetRim[0];
      out.rimColorRgb[1] = this.targetRim[1];
      out.rimColorRgb[2] = this.targetRim[2];
      out.rimIntensity = targetRimIntensity;

      out.windowColorRgb[0] = this.targetWindow[0];
      out.windowColorRgb[1] = this.targetWindow[1];
      out.windowColorRgb[2] = this.targetWindow[2];
      out.windowIntensity = targetWindowIntensity;

      out.skyTopRgb[0] = this.rawSkyTop[0];
      out.skyTopRgb[1] = this.rawSkyTop[1];
      out.skyTopRgb[2] = this.rawSkyTop[2];
      out.skyBottomRgb[0] = this.rawSkyBottom[0];
      out.skyBottomRgb[1] = this.rawSkyBottom[1];
      out.skyBottomRgb[2] = this.rawSkyBottom[2];
      out.starOpacity = targetStars;

      out.lampColorRgb[0] = this.targetLamp[0];
      out.lampColorRgb[1] = this.targetLamp[1];
      out.lampColorRgb[2] = this.targetLamp[2];
      out.lampIntensity = targetLampIntensity;

      out.monitorColorRgb[0] = this.targetMonitor[0];
      out.monitorColorRgb[1] = this.targetMonitor[1];
      out.monitorColorRgb[2] = this.targetMonitor[2];

      out.neonColorRgb[0] = this.targetNeon[0];
      out.neonColorRgb[1] = this.targetNeon[1];
      out.neonColorRgb[2] = this.targetNeon[2];
      out.neonIntensity = targetNeonIntensity;

      out.screenBounceRgb[0] = this.targetBounce[0];
      out.screenBounceRgb[1] = this.targetBounce[1];
      out.screenBounceRgb[2] = this.targetBounce[2];

      out.bgTopRgb[0] = this.rawBgTop[0];
      out.bgTopRgb[1] = this.rawBgTop[1];
      out.bgTopRgb[2] = this.rawBgTop[2];
      out.bgBottomRgb[0] = this.rawBgBottom[0];
      out.bgBottomRgb[1] = this.rawBgBottom[1];
      out.bgBottomRgb[2] = this.rawBgBottom[2];
      return;
    }

    const lambda = 4.5;
    dampRgbInPlace(out.keyColorRgb, this.targetKey, lambda, dt);
    out.keyIntensity = damp(out.keyIntensity, targetKeyIntensity, lambda, dt);

    dampRgbInPlace(out.ambientColorRgb, this.targetAmbient, lambda, dt);
    out.ambientIntensity = damp(out.ambientIntensity, targetAmbientIntensity, lambda, dt);

    dampRgbInPlace(out.rimColorRgb, this.targetRim, lambda, dt);
    out.rimIntensity = damp(out.rimIntensity, targetRimIntensity, lambda, dt);

    dampRgbInPlace(out.windowColorRgb, this.targetWindow, lambda, dt);
    out.windowIntensity = damp(out.windowIntensity, targetWindowIntensity, lambda, dt);

    dampRgbInPlace(out.skyTopRgb, this.rawSkyTop, lambda, dt);
    dampRgbInPlace(out.skyBottomRgb, this.rawSkyBottom, lambda, dt);
    out.starOpacity = damp(out.starOpacity, targetStars, lambda, dt);

    dampRgbInPlace(out.lampColorRgb, this.targetLamp, lambda, dt);
    out.lampIntensity = damp(out.lampIntensity, targetLampIntensity, lambda, dt);

    dampRgbInPlace(out.monitorColorRgb, this.targetMonitor, lambda, dt);
    dampRgbInPlace(out.neonColorRgb, this.targetNeon, lambda, dt);
    out.neonIntensity = damp(out.neonIntensity, targetNeonIntensity, 8.0, dt);
    dampRgbInPlace(out.screenBounceRgb, this.targetBounce, 5.0, dt);

    dampRgbInPlace(out.bgTopRgb, this.rawBgTop, lambda, dt);
    dampRgbInPlace(out.bgBottomRgb, this.rawBgBottom, lambda, dt);
  }
}
