import type { ExpressionId, LiveSignalFrame, RigParameters } from "../engine/types.js";
import type { AudioLipSyncDriver } from "./audio-lipsync.js";
import type { PointerTracker } from "./pointer-tracker.js";

/**
 * Signal Layer: Consolidates pointer gaze, real-time audio lip-sync, expression presets,
 * manual slider overrides, transient physical impulses, and turnId interruption fences.
 */
export class SignalBus {
  expression: ExpressionId = "neutral";
  turnId = 0;
  readonly overrides: Partial<RigParameters> = {};

  private pendingImpulseX = 0;
  private pendingImpulseY = 0;
  private readonly pointer: PointerTracker;
  private readonly lipSync: AudioLipSyncDriver;

  constructor(pointer: PointerTracker, lipSync: AudioLipSyncDriver) {
    this.pointer = pointer;
    this.lipSync = lipSync;
  }

  triggerImpulse(ix: number, iy: number): void {
    this.pendingImpulseX += ix;
    this.pendingImpulseY += iy;
  }

  setOverride<K extends keyof RigParameters>(key: K, value: RigParameters[K] | undefined): void {
    if (value === undefined) {
      delete this.overrides[key];
    } else {
      this.overrides[key] = value;
    }
  }

  clearOverrides(): void {
    for (const k of Object.keys(this.overrides) as Array<keyof RigParameters>) {
      delete this.overrides[k];
    }
  }

  advanceTurn(): number {
    this.turnId += 1;
    return this.turnId;
  }

  sample(nowMs: number): LiveSignalFrame {
    const ptr = this.pointer.getSmoothedTarget(nowMs);
    const lip = this.lipSync.sample(nowMs);

    const ix = this.pendingImpulseX;
    const iy = this.pendingImpulseY;
    // Exponentially decay transient impulse each frame
    this.pendingImpulseX *= 0.72;
    this.pendingImpulseY *= 0.72;
    if (Math.abs(this.pendingImpulseX) < 0.005) this.pendingImpulseX = 0;
    if (Math.abs(this.pendingImpulseY) < 0.005) this.pendingImpulseY = 0;

    return {
      pointerX: ptr.x,
      pointerY: ptr.y,
      pointerActive: ptr.active,
      speaking: lip.speaking,
      mouthOpenY: lip.mouthOpenY,
      mouthForm: lip.mouthForm,
      vowels: lip.vowels,
      expression: this.expression,
      turnId: this.turnId,
      overrides: { ...this.overrides },
      impulseX: ix,
      impulseY: iy,
    };
  }
}
