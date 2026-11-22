import { clamp } from './math.js';

export const TAP_MAX_DISTANCE_PX = 8;
export const TAP_MAX_DURATION_MS = 260;

export interface PointerSample {
  pointerId: number;
  clientX: number;
  clientY: number;
  timeMs: number;
}

export interface ViewportRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export type PointerEndOutcome =
  | { kind: 'tap'; clientX: number; clientY: number }
  | { kind: 'drag_end' }
  | { kind: 'none' };

/**
 * Pure tap vs drag classifier enforcing crisp separation so quick taps on Neeko
 * NEVER trigger an accidental eye-follow twitch.
 */
export class TouchGestureTracker {
  private activePointerId: number | null = null;
  private startX = 0;
  private startY = 0;
  private startTimeMs = 0;
  private maxDistanceSq = 0;
  private dragging = false;

  public gazeX = 0;
  public gazeY = 0;

  public isDragging(): boolean {
    return this.dragging;
  }

  public hasActivePointer(): boolean {
    return this.activePointerId !== null;
  }

  public onPointerDown(sample: PointerSample): void {
    if (this.activePointerId !== null) return;
    this.activePointerId = sample.pointerId;
    this.startX = sample.clientX;
    this.startY = sample.clientY;
    this.startTimeMs = sample.timeMs;
    this.maxDistanceSq = 0;
    this.dragging = false;
  }

  /**
   * Updates tracking state. Returns `true` ONLY once drag threshold is crossed.
   */
  public onPointerMove(sample: PointerSample, rect: ViewportRect): boolean {
    if (this.activePointerId !== sample.pointerId) return false;

    const dx = sample.clientX - this.startX;
    const dy = sample.clientY - this.startY;
    const distSq = dx * dx + dy * dy;
    if (distSq > this.maxDistanceSq) {
      this.maxDistanceSq = distSq;
    }

    const elapsedMs = sample.timeMs - this.startTimeMs;
    if (!this.dragging) {
      if (this.maxDistanceSq > TAP_MAX_DISTANCE_PX * TAP_MAX_DISTANCE_PX || elapsedMs > TAP_MAX_DURATION_MS) {
        this.dragging = true;
      } else {
        return false;
      }
    }

    this.updateNormalizedGaze(sample.clientX, sample.clientY, rect);
    return true;
  }

  public onPointerUp(sample: PointerSample): PointerEndOutcome {
    if (this.activePointerId !== sample.pointerId) {
      return { kind: 'none' };
    }

    const dx = sample.clientX - this.startX;
    const dy = sample.clientY - this.startY;
    const finalDistSq = Math.max(this.maxDistanceSq, dx * dx + dy * dy);
    const elapsedMs = sample.timeMs - this.startTimeMs;
    const wasDragging = this.dragging;

    this.reset();

    if (
      !wasDragging &&
      finalDistSq <= TAP_MAX_DISTANCE_PX * TAP_MAX_DISTANCE_PX &&
      elapsedMs <= TAP_MAX_DURATION_MS
    ) {
      return { kind: 'tap', clientX: sample.clientX, clientY: sample.clientY };
    }

    return { kind: 'drag_end' };
  }

  public onPointerCancel(pointerId: number): void {
    if (this.activePointerId === pointerId) {
      this.reset();
    }
  }

  public reset(): void {
    this.activePointerId = null;
    this.dragging = false;
    this.maxDistanceSq = 0;
  }

  private updateNormalizedGaze(clientX: number, clientY: number, rect: ViewportRect): void {
    const safeW = rect.width > 1 ? rect.width : 1;
    const safeH = rect.height > 1 ? rect.height : 1;
    const normX = ((clientX - rect.left) / safeW) * 2 - 1;
    const normY = -(((clientY - rect.top) / safeH) * 2 - 1);
    this.gazeX = clamp(normX, -1, 1);
    this.gazeY = clamp(normY, -1, 1);
  }
}
