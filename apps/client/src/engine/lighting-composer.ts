import type { RoomAmbientState, RoomLighting } from '@neeko/protocol';
import { applyWarmthToRgbInPlace, clamp, damp, dampRgbInPlace, parseHexIntoRgb } from './math.js';
import type { ComputedLighting, LookTuning } from './types.js';

interface PresetRoomPalette {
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

const ROOM_PRESET_PALETTES: Readonly<Record<RoomLighting['preset'], PresetRoomPalette>> = {
  daylight: {
    windowHex: '#fff5e4',
    windowIntensity: 0.9,
    lampHex: '#ffd8a8',
    lampIntensity: 0.45,
    rimHex: '#cfe7ff',
    rimBaseIntensity: 0.85,
    monitorHex: '#7cc6fe',
    bgTopHex: '#25324a',
    bgBottomHex: '#151b29',
  },
  sunset: {
    windowHex: '#ff9666',
    windowIntensity: 1.0,
    lampHex: '#ffb07c',
    lampIntensity: 0.72,
    rimHex: '#ff9b7d',
    rimBaseIntensity: 1.1,
    monitorHex: '#ffa87a',
    bgTopHex: '#3f2338',
    bgBottomHex: '#1a1322',
  },
  late_night_desk: {
    windowHex: '#4f6d9a',
    windowIntensity: 0.35,
    lampHex: '#ffbf75',
    lampIntensity: 1.15,
    rimHex: '#ffcf96',
    rimBaseIntensity: 0.95,
    monitorHex: '#6bd4cd',
    bgTopHex: '#151d36',
    bgBottomHex: '#0b0e1b',
  },
  cozy_warm: {
    windowHex: '#ffd7b0',
    windowIntensity: 0.78,
    lampHex: '#ffc58f',
    lampIntensity: 0.88,
    rimHex: '#ffe0bd',
    rimBaseIntensity: 0.95,
    monitorHex: '#94d2ff',
    bgTopHex: '#352630',
    bgBottomHex: '#19131b',
  },
  neon_celebration: {
    windowHex: '#c084fc',
    windowIntensity: 0.88,
    lampHex: '#ff70cc',
    lampIntensity: 1.25,
    rimHex: '#7ef9ff',
    rimBaseIntensity: 1.35,
    monitorHex: '#ff7ee2',
    bgTopHex: '#30175c',
    bgBottomHex: '#120d26',
  },
  dim_sulk: {
    windowHex: '#7180c9',
    windowIntensity: 0.42,
    lampHex: '#8d94dc',
    lampIntensity: 0.52,
    rimHex: '#9aa4f0',
    rimBaseIntensity: 0.8,
    monitorHex: '#7b8cde',
    bgTopHex: '#1e2138',
    bgBottomHex: '#101120',
  },
};

export function createInitialComputedLighting(): ComputedLighting {
  return {
    keyColorRgb: [1, 0.96, 0.9],
    keyIntensity: 1.1,
    ambientColorRgb: [0.81, 0.88, 0.96],
    ambientIntensity: 0.65,
    rimColorRgb: [0.81, 0.91, 1],
    rimIntensity: 0.85,
    windowColorRgb: [1, 0.96, 0.89],
    windowIntensity: 0.9,
    lampColorRgb: [1, 0.85, 0.66],
    lampIntensity: 0.45,
    monitorColorRgb: [0.49, 0.78, 1],
    bgTopRgb: [0.15, 0.2, 0.29],
    bgBottomRgb: [0.08, 0.11, 0.16],
  };
}

/**
 * Composes protocol `AvatarCommand.roomLighting` with non-destructive user `LookTuning`
 * offsets/multipliers and smoothly damps into pre-allocated `ComputedLighting` (zero GC).
 */
export class LightingComposer {
  // Pre-allocated scratch buffers
  private readonly rawKey: [number, number, number] = [1, 1, 1];
  private readonly rawAmbient: [number, number, number] = [0.5, 0.5, 0.5];
  private readonly rawRim: [number, number, number] = [1, 1, 1];
  private readonly rawWindow: [number, number, number] = [1, 1, 1];
  private readonly rawLamp: [number, number, number] = [1, 1, 1];
  private readonly rawMonitor: [number, number, number] = [0.5, 0.8, 1];
  private readonly rawBgTop: [number, number, number] = [0.15, 0.2, 0.3];
  private readonly rawBgBottom: [number, number, number] = [0.08, 0.1, 0.16];

  private readonly targetKey: [number, number, number] = [1, 1, 1];
  private readonly targetAmbient: [number, number, number] = [0.5, 0.5, 0.5];
  private readonly targetRim: [number, number, number] = [1, 1, 1];
  private readonly targetWindow: [number, number, number] = [1, 1, 1];
  private readonly targetLamp: [number, number, number] = [1, 1, 1];
  private readonly targetMonitor: [number, number, number] = [0.5, 0.8, 1];

  private initialized = false;

  public step(
    dt: number,
    roomLighting: RoomLighting,
    tuning: LookTuning,
    out: ComputedLighting,
    ambientState?: RoomAmbientState,
    elapsedSec = 0,
  ): void {
    const palette = ROOM_PRESET_PALETTES[roomLighting.preset];
    const brightness = clamp(tuning.brightnessMultiplier, 0.5, 1.5);
    const rimMult = clamp(tuning.rimLightIntensity, 0, 2);

    parseHexIntoRgb(roomLighting.colorHex, this.rawKey);
    parseHexIntoRgb(roomLighting.ambientColorHex ?? '#2b3248', this.rawAmbient);
    parseHexIntoRgb(palette.rimHex, this.rawRim);
    parseHexIntoRgb(palette.windowHex, this.rawWindow);
    parseHexIntoRgb(palette.lampHex, this.rawLamp);
    parseHexIntoRgb(palette.monitorHex, this.rawMonitor);
    parseHexIntoRgb(palette.bgTopHex, this.rawBgTop);
    parseHexIntoRgb(palette.bgBottomHex, this.rawBgBottom);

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

    const targetKeyIntensity = (0.55 + roomLighting.intensity * 1.05) * brightness;
    const targetAmbientIntensity = (0.42 + roomLighting.intensity * 0.45) * brightness;
    const targetRimIntensity = palette.rimBaseIntensity * rimMult * (0.75 + roomLighting.intensity * 0.35);
    const targetWindowIntensity = palette.windowIntensity * brightness;
    const targetLampIntensity = palette.lampIntensity * brightness;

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

      out.lampColorRgb[0] = this.targetLamp[0];
      out.lampColorRgb[1] = this.targetLamp[1];
      out.lampColorRgb[2] = this.targetLamp[2];
      out.lampIntensity = targetLampIntensity;

      out.monitorColorRgb[0] = this.targetMonitor[0];
      out.monitorColorRgb[1] = this.targetMonitor[1];
      out.monitorColorRgb[2] = this.targetMonitor[2];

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

    dampRgbInPlace(out.lampColorRgb, this.targetLamp, lambda, dt);
    out.lampIntensity = damp(out.lampIntensity, targetLampIntensity, lambda, dt);

    dampRgbInPlace(out.monitorColorRgb, this.targetMonitor, lambda, dt);
    dampRgbInPlace(out.bgTopRgb, this.rawBgTop, lambda, dt);
    dampRgbInPlace(out.bgBottomRgb, this.rawBgBottom, lambda, dt);
  }
}
