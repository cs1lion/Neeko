import {
  clampSomaticBiasProfile,
  PERFORMANCE_FOLEY_CATEGORIES,
  performanceCueToVoiceDirective,
  type PerformanceCue,
  type SomaticBiasProfile,
  type VoiceBodyState,
} from '@neeko/protocol';
import type { VoiceBodyOutfit } from '@neeko/protocol';
import type { SceneBridge } from '../scene/scene-bridge.js';
import type { AvatarGesture } from '@neeko/protocol';
import type { BodyCueContext, BodyLipSyncSample, BodyRealizer } from './body-realizer.js';

const FOLEY_SET = new Set<string>(PERFORMANCE_FOLEY_CATEGORIES);

const GESTURE_TO_MOTION: Readonly<Partial<Record<AvatarGesture, string>>> = {
  wave: 'wave',
  cheer: 'cheer_jump',
  peek: 'peek',
  think: 'thinking_chin',
};

export interface VrmCueOutcome {
  readonly accepted: boolean;
  readonly reason?: string;
  readonly clientGuardFlags: readonly string[];
  readonly source: string;
}

export interface VrmBodyRealizerOptions {
  readonly bridge: SceneBridge;
  readonly getTurnId?: () => number;
  readonly getBodyState?: () => VoiceBodyState;
  readonly onFoley?: (category: string) => void;
  readonly onCueApplied?: (outcome: VrmCueOutcome) => void;
  readonly markActivity?: () => void;
}

/**
 * 3D VRM body realizer adapting the existing `ChoreographyEngine` / `AvatarRuntime`
 * / `SceneBridge.inputs` pipeline to the shared `BodyRealizer` contract.
 */
export class VrmBodyRealizer implements BodyRealizer {
  private readonly bridge: SceneBridge;
  private readonly getTurnId: () => number;
  private readonly getBodyState: () => VoiceBodyState;
  private readonly onFoley?: (category: string) => void;
  private readonly onCueApplied?: (outcome: VrmCueOutcome) => void;
  private readonly markActivity: () => void;

  constructor(options: VrmBodyRealizerOptions) {
    this.bridge = options.bridge;
    this.getTurnId =
      options.getTurnId ??
      (() => this.bridge.voiceController?.turnBus.getCurrentTurnId() ?? 0);
    this.getBodyState =
      options.getBodyState ??
      (() => ({
        posture: this.bridge.runtime.frame.locomotion.posture,
        outfit: (this.bridge.inputs.outfit ?? 'work') as VoiceBodyOutfit,
        lastInteractionSec: 0,
      }));
    this.onFoley = options.onFoley;
    this.onCueApplied = options.onCueApplied;
    this.markActivity =
      options.markActivity ??
      (() => {
        this.bridge.scheduler.markActivity(
          typeof performance !== 'undefined' ? performance.now() : Date.now(),
        );
      });
  }

  public applyPerformanceCue(cue: PerformanceCue, context: BodyCueContext = {}): void {
    const directive = performanceCueToVoiceDirective(cue);
    if (directive.motion === undefined && cue.gesture !== undefined) {
      const mappedMotion = GESTURE_TO_MOTION[cue.gesture];
      if (mappedMotion) directive.motion = mappedMotion;
    }
    const turnId = context.turnId ?? cue.turnId ?? this.getTurnId();
    const bodyState = context.bodyState ?? this.getBodyState();
    const segmentId = cue.segmentId ?? context.segmentId;
    const input = {
      turnId,
      source: context.source ?? 'llm',
      priority: context.priority ?? cue.priority ?? 2,
      directive,
      bodyState,
    } as const;
    const result =
      segmentId !== undefined
        ? this.bridge.runtime.choreography.queueDirectiveForSegment(input, segmentId)
        : this.bridge.runtime.choreography.applyDirective(input);

    if (cue.gesture !== undefined) {
      const command = this.bridge.inputs.command;
      this.bridge.inputs.command = {
        ...command,
        gesture: cue.gesture,
      };
    }

    if (cue.foleyCategory && FOLEY_SET.has(cue.foleyCategory)) {
      this.onFoley?.(cue.foleyCategory);
    }

    this.onCueApplied?.({
      accepted: result.accepted,
      ...(result.reason !== undefined ? { reason: result.reason } : {}),
      clientGuardFlags: result.clientGuardFlags,
      source: cue.source,
    });
    this.markActivity();
  }

  public applySomaticBias(bias: SomaticBiasProfile): void {
    this.bridge.inputs.somaticBias = clampSomaticBiasProfile(bias);
  }

  public applyLipSync(sample: BodyLipSyncSample | null): void {
    const inputs = this.bridge.inputs;
    const active = sample !== null && sample.active && sample.amplitude > 0.02;
    if (!inputs.micWeights) {
      inputs.micWeights = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    }
    const weights = inputs.micWeights;
    if (active && sample) {
      inputs.micActive = true;
      inputs.micAmplitude = Math.max(0, Math.min(1, sample.amplitude));
      inputs.micViseme = sample.viseme;
      weights.aa = Math.max(0, Math.min(1, sample.weights.aa));
      weights.ih = Math.max(0, Math.min(1, sample.weights.ih));
      weights.ou = Math.max(0, Math.min(1, sample.weights.ou));
      weights.ee = Math.max(0, Math.min(1, sample.weights.ee));
      weights.oh = Math.max(0, Math.min(1, sample.weights.oh));
    } else {
      inputs.micActive = false;
      inputs.micAmplitude = 0;
      inputs.micViseme = 'aa';
      weights.aa = 0;
      weights.ih = 0;
      weights.ou = 0;
      weights.ee = 0;
      weights.oh = 0;
    }
  }
}
