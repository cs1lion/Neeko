import {
  LIVE2D_EXPRESSION_CHANNELS,
  type ExpressionId,
  type Live2DEarPoseMode,
  type Live2DExpressionSetOptions,
  type Live2DExpressionWeights,
  type Live2DEyeVfxMode,
  type LiveSignalFrame,
  type RigParameters,
} from "../engine/types.js";
import { clampUnit } from "../engine/math.js";
import type { AudioLipSyncDriver } from "./audio-lipsync.js";
import type { PointerTracker } from "./pointer-tracker.js";


function inferFallbackPreset(weights: Partial<Live2DExpressionWeights>): ExpressionId {
  const happy = Math.max(weights.happy ?? 0, weights.CatSmile ?? 0, weights.WinkTongue ?? 0);
  const surprised = Math.max(weights.surprised ?? 0, (weights.angry ?? 0) * 0.7);
  const shy = Math.max(weights.blush ?? 0, weights.pout ?? 0, (weights.smirk ?? 0) * 0.7);
  if (happy >= 0.35 && happy >= surprised && happy >= shy) return "happy";
  if (surprised >= 0.35 && surprised >= shy) return "surprised";
  if (shy >= 0.35) return "shy";
  return "neutral";
}

/**
 * Signal Layer: Consolidates pointer gaze, real-time audio lip-sync, 4-dim & 19-dim
 * expressions, eye VFX, cat-ear pose, manual slider overrides, transient physical
 * impulses, and turnId interruption fences.
 */
export class SignalBus {
  expression: ExpressionId = "neutral";
  expressionTargets: Partial<Live2DExpressionWeights> | null = null;
  comboExpression: string | null = null;
  eyeVfx: Live2DEyeVfxMode = "none";
  earMode: Live2DEarPoseMode = "neutral";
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

  setExpression(expr: ExpressionId): void {
    this.expression = expr;
    this.expressionTargets = null;
    this.comboExpression = null;
    this.eyeVfx = "none";
    this.earMode = "neutral";
  }

  setComboExpression(id: string | null): void {
    this.comboExpression = id;
    if (id !== null) {
      this.expressionTargets = null;
    }
  }

  setExpressionWeights(
    weights: Partial<Live2DExpressionWeights> | null,
    options?: Live2DExpressionSetOptions,
  ): void {
    if (weights === null) {
      this.expressionTargets = null;
      if (options?.fallbackPreset !== undefined) {
        this.expression = options.fallbackPreset;
      }
      if (options?.eyeVfx !== undefined) {
        this.eyeVfx = options.eyeVfx;
      }
      if (options?.earMode !== undefined) {
        this.earMode = options.earMode;
      }
      return;
    }

    const sanitized: Partial<Live2DExpressionWeights> = {};
    for (const ch of LIVE2D_EXPRESSION_CHANNELS) {
      const raw = weights[ch];
      if (typeof raw === "number" && Number.isFinite(raw)) {
        sanitized[ch] = clampUnit(raw);
      }
    }
    this.expressionTargets = sanitized;
    this.comboExpression = null;
    this.expression = options?.fallbackPreset ?? inferFallbackPreset(sanitized);
    if (options?.eyeVfx !== undefined) {
      this.eyeVfx = options.eyeVfx;
    }
    if (options?.earMode !== undefined) {
      this.earMode = options.earMode;
    }
  }

  setEyeVfx(vfx: Live2DEyeVfxMode): void {
    this.eyeVfx = vfx;
  }

  setEarMode(earMode: Live2DEarPoseMode): void {
    this.earMode = earMode;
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
      ...(this.expressionTargets !== null
        ? { expressionTargets: { ...this.expressionTargets } }
        : {}),
      comboExpression: this.comboExpression,
      eyeVfx: this.eyeVfx,
      earMode: this.earMode,
      turnId: this.turnId,
      overrides: { ...this.overrides },
      impulseX: ix,
      impulseY: iy,
    };
  }
}
