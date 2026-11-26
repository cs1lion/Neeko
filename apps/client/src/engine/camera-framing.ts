import type { CameraDirectorMode, RoomBlueprint, RoomZoneId } from '@neeko/protocol';
import { clamp, clampDt } from './math.js';
import type { CameraPreset, LocomotionFrameOutput, ModelMetrics } from './types.js';

export interface CameraPose {
  positionX: number;
  positionY: number;
  positionZ: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  fov: number;
}

export const AUTO_CAMERA_MIN_DWELL_SEC = 12;

/**
 * Computes comfortable vertical-portrait camera framing anchored to the loaded model's
 * real `headY` and scaled proportionally to `height`.
 * Uses telephoto portrait FOV (30-32 deg) for closeup/bust to avoid wide-angle distortion,
 * and 45 deg panoramic FOV for full loft `room` view.
 */
export function computeCameraPoseForPreset(
  preset: CameraPreset,
  metrics: ModelMetrics,
  aspectRatio: number,
  out: CameraPose,
): void {
  const safeHeight = clamp(metrics.height, 0.8, 2.4);
  const safeHeadY = clamp(metrics.headY, safeHeight * 0.55, safeHeight * 0.96);
  const heightScale = safeHeight / 1.55;
  // Widen distance cleanly on narrow 9:19.5 iPhone portrait screens so head, cat ears, shoulders & desk props breathe
  const portraitSpread = aspectRatio < 0.75 ? clamp(0.75 / Math.max(aspectRatio, 0.42), 1, 1.48) : 1;

  switch (preset) {
    case 'closeup': {
      out.targetX = 0;
      out.targetY = safeHeadY + 0.02 * heightScale;
      out.targetZ = 0;
      out.positionX = 0;
      out.positionY = safeHeadY + 0.03 * heightScale;
      out.positionZ = 1.12 * heightScale * portraitSpread;
      out.fov = 30;
      break;
    }

    case 'bust': {
      out.targetX = 0;
      out.targetY = safeHeadY - 0.1 * heightScale;
      out.targetZ = 0;
      out.positionX = 0.04 * heightScale;
      out.positionY = safeHeadY - 0.01 * heightScale;
      out.positionZ = 1.85 * heightScale * portraitSpread;
      out.fov = 34;
      break;
    }

    case 'room': {
      out.targetX = 0;
      out.targetY = safeHeight * 0.56;
      out.targetZ = -0.35;
      out.positionX = 0.34 * heightScale;
      out.positionY = safeHeight * 0.82;
      out.positionZ = 2.45 * heightScale * portraitSpread;
      out.fov = 45;
      break;
    }
  }
}

/**
 * Computes vertical `camera.setViewOffset` pixel shift (`offsetY > 0` lifts the 3D subject
 * smoothly into the upper viewport above the half-height Bottom Sheet without tilting pitch).
 */
export function computeDrawerViewOffsetY(
  viewportHeightPx: number,
  drawerOpenAmount: number,
  preset: CameraPreset,
): number {
  const safeHeight = Math.max(1, viewportHeightPx);
  const amount = clamp(drawerOpenAmount, 0, 1);
  // Lift subject cleanly into the upper half while leaving comfortable headroom below top caption pill
  const fraction = preset === 'closeup' ? 0.145 : preset === 'room' ? 0.125 : 0.16;
  return safeHeight * fraction * amount;
}

export function computeDrawerViewOffsetYForMode(
  viewportHeightPx: number,
  drawerOpenAmount: number,
  mode: CameraDirectorMode,
): number {
  if (mode === 'free_orbit') return 0;
  const safeHeight = Math.max(1, viewportHeightPx);
  const amount = clamp(drawerOpenAmount, 0, 1);
  const fraction = mode === 'wide' ? 0.125 : 0.155;
  return safeHeight * fraction * amount;
}

/**
 * Pure TypeScript 5-mode Telephoto Smooth Camera Director:
 * - `auto`: tracks Neeko's active zone with a strict 12s minimum dwell lock
 * - `wide`: Cyber-Cream Loft panoramic shot (`fov = 46`) showing all 4 zones
 * - `desk`: telephoto workstation framing (`fov = 31`) showing Neeko + CRT monitors
 * - `follow`: telephoto portrait tracking live locomotion inside room bounds (`fov = 30`)
 * - `free_orbit`: OrbitControls mode (returns clean interior anchor on transition)
 */
export class CameraDirector {
  private readonly blueprint: RoomBlueprint;
  private lockedZone: RoomZoneId = 'stage';
  private initializedZone = false;
  private autoDwellSec = 0;
  private lastMode: CameraDirectorMode = 'auto';

  constructor(blueprint: RoomBlueprint) {
    this.blueprint = blueprint;
  }

  public getAutoLockedZone(): RoomZoneId {
    return this.lockedZone;
  }

  public step(
    rawDtSeconds: number,
    mode: CameraDirectorMode,
    locomotion: LocomotionFrameOutput,
    metrics: ModelMetrics,
    aspectRatio: number,
    out: CameraPose,
  ): void {
    const dt = clampDt(rawDtSeconds);
    const safeHeight = clamp(metrics.height, 0.8, 2.4);
    const safeHeadY = clamp(metrics.headY, safeHeight * 0.55, safeHeight * 0.96);
    const heightScale = safeHeight / 1.55;
    const portraitSpread = aspectRatio < 0.75 ? clamp(0.75 / Math.max(aspectRatio, 0.42), 1, 1.48) : 1;

    if (!this.initializedZone) {
      this.initializedZone = true;
      this.lockedZone = locomotion.zone;
      this.autoDwellSec = 0;
    }

    if (mode !== this.lastMode) {
      this.lastMode = mode;
      if (mode === 'auto') {
        this.lockedZone = locomotion.zone;
        this.autoDwellSec = 0;
      }
    }

    if (mode === 'auto') {
      if (locomotion.zone !== this.lockedZone) {
        this.autoDwellSec += dt;
        if (this.autoDwellSec >= AUTO_CAMERA_MIN_DWELL_SEC) {
          this.lockedZone = locomotion.zone;
          this.autoDwellSec = 0;
        }
      } else {
        this.autoDwellSec = 0;
      }
    }

    const headWorldY = clamp(safeHeadY + locomotion.seatOffsetY, 0.65, 2.1);

    if (mode === 'wide') {
      const wideSpread = aspectRatio < 0.75 ? clamp(0.75 / Math.max(aspectRatio, 0.45), 1, 1.32) : 1;
      out.targetX = -0.14;
      out.targetY = 0.94 * heightScale;
      out.targetZ = -0.34;
      out.positionX = clamp(1.38 * wideSpread, this.blueprint.bounds.minX + 0.2, this.blueprint.bounds.maxX - 0.2);
      out.positionY = 1.66 * heightScale;
      out.positionZ = 2.38 * wideSpread;
      out.fov = 46;
      return;
    }

    if (mode === 'desk') {
      out.targetX = 0.22;
      out.targetY = 1.02 * heightScale;
      out.targetZ = -1.04;
      out.positionX = 0.88 * portraitSpread;
      out.positionY = 1.24 * heightScale;
      out.positionZ = 0.68 * portraitSpread;
      out.fov = 31;
      return;
    }

    if (mode === 'follow' || (mode === 'auto' && locomotion.isMoving && this.lockedZone === locomotion.zone)) {
      this.computeFollowPose(locomotion, headWorldY, heightScale, portraitSpread, out);
      return;
    }

    // `auto` (locked zone) or fallback target for `free_orbit`
    const zoneToFrame: RoomZoneId = mode === 'auto' ? this.lockedZone : locomotion.zone;
    switch (zoneToFrame) {
      case 'desk': {
        out.targetX = 0.22;
        out.targetY = 1.02 * heightScale;
        out.targetZ = -1.04;
        out.positionX = 0.86 * portraitSpread;
        out.positionY = 1.24 * heightScale;
        out.positionZ = 0.66 * portraitSpread;
        out.fov = 31;
        break;
      }

      case 'sofa': {
        out.targetX = -1.16;
        out.targetY = 0.92 * heightScale;
        out.targetZ = 0.34;
        out.positionX = 0.34 * portraitSpread;
        out.positionY = 1.18 * heightScale;
        out.positionZ = 1.22 * portraitSpread;
        out.fov = 31;
        break;
      }

      case 'window': {
        out.targetX = -1.14;
        out.targetY = 1.18 * heightScale;
        out.targetZ = -1.14;
        out.positionX = 0.26 * portraitSpread;
        out.positionY = 1.32 * heightScale;
        out.positionZ = 0.42 * portraitSpread;
        out.fov = 31;
        break;
      }

      case 'stage':
      default: {
        out.targetX = locomotion.zone === 'stage' ? locomotion.x : 0;
        out.targetY = (headWorldY - 0.1) * heightScale;
        out.targetZ = locomotion.zone === 'stage' ? locomotion.z : 0.08;
        out.positionX = 0.04 * heightScale;
        out.positionY = (headWorldY - 0.01) * heightScale;
        out.positionZ = 1.85 * heightScale * portraitSpread;
        out.fov = 34;
        break;
      }
    }
  }

  private computeFollowPose(
    locomotion: LocomotionFrameOutput,
    headWorldY: number,
    heightScale: number,
    portraitSpread: number,
    out: CameraPose,
  ): void {
    const dist = (locomotion.posture === 'sit' ? 1.56 : 1.78) * heightScale * portraitSpread;
    let camAzimuth = locomotion.yaw + 0.22;

    // Keep camera inside room bounds: if avatar faces back/side wall (-Z), swing toward room interior (+Z)
    let rawX = locomotion.x + Math.sin(camAzimuth) * dist;
    let rawZ = locomotion.z + Math.cos(camAzimuth) * dist;
    const minSafeZ = this.blueprint.bounds.minZ + 0.25;
    if (rawZ < minSafeZ) {
      camAzimuth = Math.atan2(0.25 - locomotion.x, 1.35 - locomotion.z);
      rawX = locomotion.x + Math.sin(camAzimuth) * dist;
      rawZ = locomotion.z + Math.cos(camAzimuth) * dist;
    }

    out.targetX = locomotion.x;
    out.targetY = headWorldY - 0.09 * heightScale;
    out.targetZ = locomotion.z;
    out.positionX = clamp(rawX, this.blueprint.bounds.minX + 0.22, this.blueprint.bounds.maxX - 0.22);
    out.positionY = headWorldY + 0.04 * heightScale;
    out.positionZ = clamp(rawZ, minSafeZ, 2.48);
    out.fov = 30;
  }
}
