import type { AvatarCommand, SomaticBiasProfile, VoiceBodyState } from '@neeko/protocol';
import {
  createLive2DBodyRealizer,
  createZeroLive2DExpressionWeights,
  type Live2DBodyRealizer,
  type Live2DBodyTarget,
  type Live2DExpressionWeights,
  type Live2DEyeVfxMode,
} from '@neeko/live2d';
import type { VfxOverrideState, VowelViseme } from '../engine/types.js';
import type { SceneBridge } from '../scene/scene-bridge.js';
import type { ClientBodyMode } from '../storage/preferences.js';
import type { BodyLipSyncSample, BodyRealizer } from './body-realizer.js';

export interface BodyHotSwapPortLike {
  getBodyRealizer?(): BodyRealizer | null;
  setBodyRealizer?(realizer: BodyRealizer): void;
}

export interface BodyHotSwapControllerOptions {
  readonly vrmRealizer: BodyRealizer;
  readonly port: BodyHotSwapPortLike;
  readonly initialMode?: ClientBodyMode;
  readonly getBodyState?: () => VoiceBodyState;
  readonly onFoley?: (category: string) => void;
  readonly onSomaticBias?: (bias: SomaticBiasProfile) => void;
  readonly onModeChanged?: (mode: ClientBodyMode, activeKind: BodyRealizer['kind']) => void;
}

export interface BodyHotSwapStatus {
  readonly desiredMode: ClientBodyMode;
  readonly activeKind: BodyRealizer['kind'];
  readonly live2dReady: boolean;
}

/**
 * Pure headless 3D/2D body hot-swap controller.
 *
 * Swaps the active `BodyRealizer v2` inside `ClientSessionOrchestrator` / `SessionScenePort`
 * without ever tearing down `/ws`, `/ws/voice`, `VoiceSessionController`, or `TurnInterruptBus`.
 */
export class BodyHotSwapController {
  private readonly vrmRealizer: BodyRealizer;
  private readonly port: BodyHotSwapPortLike;
  private readonly getBodyState?: () => VoiceBodyState;
  private readonly onFoley?: (category: string) => void;
  private readonly onSomaticBias?: (bias: SomaticBiasProfile) => void;
  private readonly onModeChanged?: (mode: ClientBodyMode, activeKind: BodyRealizer['kind']) => void;

  private desiredMode: ClientBodyMode;
  private live2dRealizer: Live2DBodyRealizer | null = null;
  private live2dTarget: Live2DBodyTarget | null = null;

  constructor(options: BodyHotSwapControllerOptions) {
    this.vrmRealizer = options.vrmRealizer;
    this.port = options.port;
    this.getBodyState = options.getBodyState;
    this.onFoley = options.onFoley;
    this.onSomaticBias = options.onSomaticBias;
    this.onModeChanged = options.onModeChanged;
    this.desiredMode = options.initialMode ?? 'vrm3d';
  }

  public getStatus(): BodyHotSwapStatus {
    return {
      desiredMode: this.desiredMode,
      activeKind: this.port.getBodyRealizer?.()?.kind ?? this.vrmRealizer.kind,
      live2dReady: this.live2dRealizer !== null,
    };
  }

  public getDesiredMode(): ClientBodyMode {
    return this.desiredMode;
  }

  public getLive2DRealizer(): Live2DBodyRealizer | null {
    return this.live2dRealizer;
  }

  public setMode(mode: ClientBodyMode): BodyHotSwapStatus {
    this.desiredMode = mode;
    if (mode === 'vrm3d') {
      this.port.setBodyRealizer?.(this.vrmRealizer);
      const status = this.getStatus();
      this.onModeChanged?.(status.desiredMode, status.activeKind);
      return status;
    }

    if (this.live2dRealizer !== null) {
      this.port.setBodyRealizer?.(this.live2dRealizer);
    }
    const status = this.getStatus();
    this.onModeChanged?.(status.desiredMode, status.activeKind);
    return status;
  }

  public attachLive2DTarget(target: Live2DBodyTarget | null): Live2DBodyRealizer | null {
    if (target === this.live2dTarget) {
      return this.live2dRealizer;
    }

    const previous = this.live2dRealizer;
    this.live2dTarget = target;

    if (target === null) {
      this.live2dRealizer = null;
      if (this.port.getBodyRealizer?.() === previous) {
        this.port.setBodyRealizer?.(this.vrmRealizer);
      }
      previous?.dispose();
      const status = this.getStatus();
      this.onModeChanged?.(status.desiredMode, status.activeKind);
      return null;
    }

    const next = createLive2DBodyRealizer({
      target,
      ...(this.getBodyState ? { getBodyState: this.getBodyState } : {}),
      ...(this.onFoley ? { onFoley: this.onFoley } : {}),
      ...(this.onSomaticBias ? { onSomaticBias: this.onSomaticBias } : {}),
    });
    this.live2dRealizer = next;

    if (this.desiredMode === 'live2d') {
      this.port.setBodyRealizer?.(next);
    }
    previous?.dispose();

    const status = this.getStatus();
    this.onModeChanged?.(status.desiredMode, status.activeKind);
    return next;
  }

  public dispose(): void {
    const prev = this.live2dRealizer;
    this.live2dRealizer = null;
    this.live2dTarget = null;
    if (prev && this.port.getBodyRealizer?.() === prev) {
      this.port.setBodyRealizer?.(this.vrmRealizer);
    }
    prev?.dispose();
  }
}

const SIMULATED_SPEECH_VISEMES: readonly VowelViseme[] = ['aa', 'ee', 'oh', 'ih', 'ou'];

/**
 * Samples live lip-sync (voice playback > mic analyzer > manual viseme > simulated speech)
 * directly from `SceneBridge` and drives `Live2DBodyRealizer.applyLipSync(...)`.
 * Used when 2D Live2D is mounted and R3F `RenderController` is inactive.
 */
export function syncLive2DLipSyncFromBridge(
  bridge: Pick<SceneBridge, 'voiceController' | 'micAnalyzer' | 'micSampleScratch' | 'inputs'>,
  realizer: Pick<BodyRealizer, 'applyLipSync'>,
  nowMs: number = typeof performance !== 'undefined' ? performance.now() : Date.now(),
): void {
  const scratch = bridge.micSampleScratch;
  if (bridge.voiceController?.isPlaybackLipSyncActive()) {
    bridge.voiceController.samplePlaybackLipSyncInto(scratch);
    const sample: BodyLipSyncSample = {
      active: scratch.amplitude > 0.02,
      amplitude: scratch.amplitude,
      viseme: scratch.viseme,
      weights: {
        aa: scratch.weights?.aa ?? 0,
        ih: scratch.weights?.ih ?? 0,
        ou: scratch.weights?.ou ?? 0,
        ee: scratch.weights?.ee ?? 0,
        oh: scratch.weights?.oh ?? 0,
      },
    };
    realizer.applyLipSync(sample);
    return;
  }

  if (bridge.micAnalyzer.isActive()) {
    bridge.micAnalyzer.sampleInto(scratch);
    const sample: BodyLipSyncSample = {
      active: scratch.amplitude > 0.02,
      amplitude: scratch.amplitude,
      viseme: scratch.viseme,
      weights: {
        aa: scratch.weights?.aa ?? 0,
        ih: scratch.weights?.ih ?? 0,
        ou: scratch.weights?.ou ?? 0,
        ee: scratch.weights?.ee ?? 0,
        oh: scratch.weights?.oh ?? 0,
      },
    };
    realizer.applyLipSync(sample);
    return;
  }

  if (bridge.inputs.manualViseme) {
    const v = bridge.inputs.manualViseme;
    realizer.applyLipSync({
      active: true,
      amplitude: 0.72,
      viseme: v,
      weights: {
        aa: v === 'aa' ? 1 : 0,
        ih: v === 'ih' ? 1 : 0,
        ou: v === 'ou' ? 1 : 0,
        ee: v === 'ee' ? 1 : 0,
        oh: v === 'oh' ? 1 : 0,
      },
    });
    return;
  }

  if (bridge.inputs.simulatedSpeechActive) {
    const t = nowMs / 1000;
    const amp = Math.max(0.15, Math.min(0.82, 0.48 + 0.3 * Math.sin(t * 9.2)));
    const idx = Math.floor(t * 5.5) % SIMULATED_SPEECH_VISEMES.length;
    const viseme = SIMULATED_SPEECH_VISEMES[idx] ?? 'aa';
    realizer.applyLipSync({
      active: true,
      amplitude: amp,
      viseme,
      weights: {
        aa: viseme === 'aa' ? 0.85 : 0.05,
        ih: viseme === 'ih' ? 0.85 : 0.05,
        ou: viseme === 'ou' ? 0.85 : 0.05,
        ee: viseme === 'ee' ? 0.85 : 0.05,
        oh: viseme === 'oh' ? 0.85 : 0.05,
      },
    });
    return;
  }

  realizer.applyLipSync(null);
}

/**
 * Converts `AvatarCommand` + drawer `VfxOverrideState` into 19-dim Live2D expression
 * weights and eye VFX mode so ambient mood & creator-drawer controls mirror 1:1 in 2D.
 */
export function mapAvatarCommandToLive2D(
  command: AvatarCommand,
  vfxOverride?: VfxOverrideState,
): {
  readonly weights: Live2DExpressionWeights;
  readonly eyeVfx: Live2DEyeVfxMode;
} {
  const weights = createZeroLive2DExpressionWeights();
  const expr = command.expressions;
  weights.happy = expr.happy;
  weights.angry = expr.angry;
  weights.sad = expr.sad;
  weights.relaxed = expr.relaxed;
  weights.surprised = expr.surprised;
  weights.neutral = expr.neutral;
  weights.blink = expr.blink ?? 0;
  weights.blinkLeft = expr.winkLeft ?? 0;
  weights.blinkRight = expr.winkRight ?? 0;
  weights.blush = expr.blush ?? 0;
  weights.pout = expr.pout ?? 0;
  weights.smirk = expr.smirk ?? 0;

  const custom = expr.custom;
  if (custom) {
    const readCustom = (keys: readonly string[]): number => {
      for (const k of keys) {
        const v = (custom as Record<string, unknown>)[k];
        if (typeof v === "number" && Number.isFinite(v)) return Math.max(0, Math.min(1, v));
      }
      return 0;
    };
    weights.CatSmile = readCustom(["CatSmile", "cat_smile"]);
    weights.WinkTongue = readCustom(["WinkTongue", "wink_tongue"]);
    weights.TongueOut = readCustom(["TongueOut", "tongue_out"]);
    weights.EyeDilate = readCustom(["EyeDilate", "eye_dilate"]);
    weights.EyeShrink = readCustom(["EyeShrink", "eye_shrink"]);
    weights.EyeSquint = readCustom(["EyeSquint", "eye_squint"]);
    weights.EyeCross = readCustom(["EyeCross", "eye_cross"]);
  }

  if (vfxOverride?.forceBlushPout) {
    weights.pout = Math.max(weights.pout, 0.95);
    weights.blush = Math.max(weights.blush, 0.92);
  }

  const eyeVfx: Live2DEyeVfxMode = vfxOverride?.eye ?? "none";
  return { weights, eyeVfx };
}
