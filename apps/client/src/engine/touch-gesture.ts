import { clamp } from './math.js';

export const TAP_MAX_DISTANCE_PX = 10;
export const TAP_MAX_DURATION_MS = 300;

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
 * Pure tap vs drag classifier enforcing crisp separation (`< 10px && < 300ms`,
 * single-touch only) so camera orbit / gaze dragging and pinch gestures NEVER
 * trigger accidental head/prop taps on iPhone Safari.
 */
export class TouchGestureTracker {
  private readonly activePointers = new Set<number>();
  private primaryPointerId: number | null = null;
  private startX = 0;
  private startY = 0;
  private startTimeMs = 0;
  private maxDistanceSq = 0;
  private dragging = false;
  private multiTouchDetected = false;

  public gazeX = 0;
  public gazeY = 0;

  public isDragging(): boolean {
    return this.dragging;
  }

  public hasActivePointer(): boolean {
    return this.primaryPointerId !== null;
  }

  public onPointerDown(sample: PointerSample): void {
    this.activePointers.add(sample.pointerId);
    if (this.activePointers.size > 1) {
      this.multiTouchDetected = true;
      this.dragging = false;
      return;
    }

    if (this.primaryPointerId !== null) return;
    this.primaryPointerId = sample.pointerId;
    this.startX = sample.clientX;
    this.startY = sample.clientY;
    this.startTimeMs = sample.timeMs;
    this.maxDistanceSq = 0;
    this.dragging = false;
    this.multiTouchDetected = false;
  }

  /**
   * Updates tracking state. Returns `true` ONLY once single-finger drag threshold is crossed.
   */
  public onPointerMove(sample: PointerSample, rect: ViewportRect): boolean {
    if (this.multiTouchDetected || this.primaryPointerId !== sample.pointerId) {
      return false;
    }

    const dx = sample.clientX - this.startX;
    const dy = sample.clientY - this.startY;
    const distSq = dx * dx + dy * dy;
    if (distSq > this.maxDistanceSq) {
      this.maxDistanceSq = distSq;
    }

    const elapsedMs = sample.timeMs - this.startTimeMs;
    if (!this.dragging) {
      if (
        this.maxDistanceSq >= TAP_MAX_DISTANCE_PX * TAP_MAX_DISTANCE_PX ||
        elapsedMs >= TAP_MAX_DURATION_MS
      ) {
        this.dragging = true;
      } else {
        return false;
      }
    }

    this.updateNormalizedGaze(sample.clientX, sample.clientY, rect);
    return true;
  }

  public onPointerUp(sample: PointerSample): PointerEndOutcome {
    const existed = this.activePointers.delete(sample.pointerId);

    if (this.primaryPointerId !== sample.pointerId) {
      if (this.activePointers.size === 0) {
        this.reset();
      }
      return existed ? { kind: 'none' } : { kind: 'none' };
    }

    const dx = sample.clientX - this.startX;
    const dy = sample.clientY - this.startY;
    const finalDistSq = Math.max(this.maxDistanceSq, dx * dx + dy * dy);
    const elapsedMs = sample.timeMs - this.startTimeMs;
    const wasDragging = this.dragging;
    const hadMultiTouch = this.multiTouchDetected || this.activePointers.size > 0;

    this.primaryPointerId = null;
    this.dragging = false;
    this.maxDistanceSq = 0;
    if (this.activePointers.size === 0) {
      this.multiTouchDetected = false;
    }

    if (
      !hadMultiTouch &&
      !wasDragging &&
      finalDistSq < TAP_MAX_DISTANCE_PX * TAP_MAX_DISTANCE_PX &&
      elapsedMs < TAP_MAX_DURATION_MS
    ) {
      return { kind: 'tap', clientX: sample.clientX, clientY: sample.clientY };
    }

    return { kind: 'drag_end' };
  }

  public onPointerCancel(pointerId: number): void {
    this.activePointers.delete(pointerId);
    if (this.primaryPointerId === pointerId || this.activePointers.size === 0) {
      this.reset();
    }
  }

  public reset(): void {
    this.activePointers.clear();
    this.primaryPointerId = null;
    this.dragging = false;
    this.multiTouchDetected = false;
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
