export interface CameraState {
  panX: number;
  panY: number;
  zoom: number;
}

export type CameraPresetId = "full" | "bust" | "face";

/**
 * Signal Layer: Mouse/Touch gaze follower + smooth animated camera pan/zoom controller.
 * Improvements:
 *   - Freezes gaze pointer updates while dragging/panning canvas (prevents head spasm).
 *   - Smoothly glides pointer back to neutral center after pointer leaves instead of snapping.
 *   - Smoothly animates camera presets (Full / Bust / Face Close-up).
 */
export class PointerTracker {
  pointerX = 0;
  pointerY = 0;
  pointerActive = false;

  readonly camera: CameraState = { panX: 0, panY: 0, zoom: 1.0 };

  private targetCam: CameraState = { panX: 0, panY: 0, zoom: 1.0 };
  private readonly el: HTMLElement;
  private dragging = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private camStartX = 0;
  private camStartY = 0;
  private lastMoveAt = 0;
  private smoothPtrX = 0;
  private smoothPtrY = 0;
  private lastSampleAt = 0;
  private impulseCallback?: (ix: number, iy: number) => void;

  private readonly onMove = (ev: PointerEvent) => {
    if (this.dragging) {
      const dx = ev.clientX - this.dragStartX;
      const dy = ev.clientY - this.dragStartY;
      this.camera.panX = this.camStartX + dx;
      this.camera.panY = this.camStartY + dy;
      this.targetCam.panX = this.camera.panX;
      this.targetCam.panY = this.camera.panY;
      return;
    }

    const rect = this.el.getBoundingClientRect();
    const nx = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    const ny = -(((ev.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1);
    this.pointerX = Math.max(-1, Math.min(1, nx));
    this.pointerY = Math.max(-1, Math.min(1, ny));
    this.pointerActive = true;
    this.lastMoveAt = performance.now();
  };

  private readonly onDown = (ev: PointerEvent) => {
    if (ev.button !== 0) return;
    this.dragging = true;
    this.dragStartX = ev.clientX;
    this.dragStartY = ev.clientY;
    this.camStartX = this.camera.panX;
    this.camStartY = this.camera.panY;
    this.targetCam.panX = this.camera.panX;
    this.targetCam.panY = this.camera.panY;
    this.targetCam.zoom = this.camera.zoom;
    this.el.setPointerCapture(ev.pointerId);
  };

  private readonly onUp = (ev: PointerEvent) => {
    if (!this.dragging) return;
    const moved = Math.hypot(ev.clientX - this.dragStartX, ev.clientY - this.dragStartY);
    this.dragging = false;
    if (this.el.hasPointerCapture(ev.pointerId)) {
      this.el.releasePointerCapture(ev.pointerId);
    }
    if (moved < 6 && this.impulseCallback) {
      this.impulseCallback(this.pointerX * 0.85, this.pointerY * 0.55);
    }
  };

  private readonly onLeave = () => {
    this.pointerActive = false;
  };

  private readonly onWheel = (ev: WheelEvent) => {
    ev.preventDefault();
    const factor = ev.deltaY < 0 ? 1.09 : 1 / 1.09;
    const nextZoom = Math.max(0.55, Math.min(3.5, this.targetCam.zoom * factor));
    this.targetCam.zoom = nextZoom;
  };

  private readonly onDblClick = () => {
    this.resetCamera();
  };

  constructor(el: HTMLElement, onPokeImpulse?: (ix: number, iy: number) => void) {
    this.el = el;
    this.impulseCallback = onPokeImpulse;
    window.addEventListener("pointermove", this.onMove);
    this.el.addEventListener("pointerdown", this.onDown);
    this.el.addEventListener("pointerup", this.onUp);
    this.el.addEventListener("pointercancel", this.onUp);
    this.el.addEventListener("pointerleave", this.onLeave);
    this.el.addEventListener("wheel", this.onWheel, { passive: false });
    this.el.addEventListener("dblclick", this.onDblClick);
  }

  resetCamera(): void {
    this.setCameraPreset("full");
  }

  setCameraPreset(preset: CameraPresetId): void {
    const h = Math.max(400, this.el.getBoundingClientRect().height || 800);
    if (preset === "full") {
      this.targetCam = { panX: 0, panY: 0, zoom: 1.0 };
    } else if (preset === "bust") {
      this.targetCam = { panX: 0, panY: h * 0.24, zoom: 1.58 };
    } else if (preset === "face") {
      this.targetCam = { panX: 0, panY: h * 0.54, zoom: 2.38 };
    }
  }

  /** Step smooth camera easing each animation frame. */
  stepCamera(dt: number): void {
    if (this.dragging) return;
    const k = 1 - Math.exp(-10.5 * Math.max(0, Math.min(0.1, dt)));
    this.camera.panX += (this.targetCam.panX - this.camera.panX) * k;
    this.camera.panY += (this.targetCam.panY - this.camera.panY) * k;
    this.camera.zoom += (this.targetCam.zoom - this.camera.zoom) * k;
  }

  /** Smoothly follow active pointer and gently decay back to center after inactivity. */
  getSmoothedTarget(nowMs: number): { x: number; y: number; active: boolean } {
    const dt = this.lastSampleAt > 0 ? Math.min(0.1, Math.max(0.001, (nowMs - this.lastSampleAt) / 1000)) : 1 / 60;
    this.lastSampleAt = nowMs;

    const inactive = !this.pointerActive && nowMs - this.lastMoveAt > 2800;
    const tx = inactive ? 0 : this.pointerX;
    const ty = inactive ? 0 : this.pointerY;
    const rate = inactive ? 2.4 : 18.0;
    const k = 1 - Math.exp(-rate * dt);

    this.smoothPtrX += (tx - this.smoothPtrX) * k;
    this.smoothPtrY += (ty - this.smoothPtrY) * k;

    return {
      x: this.smoothPtrX,
      y: this.smoothPtrY,
      active: !inactive,
    };
  }

  dispose(): void {
    window.removeEventListener("pointermove", this.onMove);
    this.el.removeEventListener("pointerdown", this.onDown);
    this.el.removeEventListener("pointerup", this.onUp);
    this.el.removeEventListener("pointercancel", this.onUp);
    this.el.removeEventListener("pointerleave", this.onLeave);
    this.el.removeEventListener("wheel", this.onWheel);
    this.el.removeEventListener("dblclick", this.onDblClick);
  }
}
