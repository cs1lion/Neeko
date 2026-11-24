import { clamp } from './math.js';
import type { CameraPreset, ModelMetrics } from './types.js';

export interface CameraPose {
  positionX: number;
  positionY: number;
  positionZ: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  fov: number;
}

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
      out.positionZ = 1.96 * heightScale * portraitSpread;
      out.fov = 32;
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
