import {
  clampSomaticBiasProfile,
  PERFORMANCE_FOLEY_CATEGORIES,
  performanceCueToVoiceDirective,
  type AvatarGesture,
  type PerformanceCue,
  type PreVerbalSomaticPriming,
  type SomaticBiasProfile,
  type VoiceBodyOutfit,
  type VoiceBodyState,
} from '@neeko/protocol';
import type { SceneBridge } from '../scene/scene-bridge.js';
import type {
  BodyAlignmentSnapshot,
  BodyAnticipationOutcome,
  BodyCueContext,
  BodyCueOutcome,
  BodyLipSyncSample,
  BodyRealizer,
  BodySegmentTiming,
  BodyTurnBusLike,
} from './body-realizer.js';

const FOLEY_SET = new Set<string>(PERFORMANCE_FOLEY_CATEGORIES);

const GESTURE_TO_MOTION: Readonly<Partial<Record<AvatarGesture, string>>> = {
  wave: 'wave',
  cheer: 'cheer_jump',
  peek: 'peek',
  think: 'thinking_chin',
};

export interface VrmCueOutcome extends BodyCueOutcome {
  readonly source: string;
}

export interface VrmBodyRealizerOptions {
  readonly bridge: SceneBridge;
  readonly characterId?: string;
  readonly getTurnId?: () => number;
  readonly getBodyState?: () => VoiceBodyState;
  readonly onFoley?: (category: string) => void;
  readonly onCueApplied?: (outcome: VrmCueOutcome) => void;
  readonly markActivity?: () => void;
}

/**
 * 3D VRM body realizer (BodyRealizer v2) unifying `ChoreographyEngine`,
 * `AvatarRuntime`, and `SceneBridge.inputs` under the shared lifecycle contract.
 */
export class VrmBodyRealizer implements BodyRealizer {
  public readonly kind = 'vrm3d' as const;
  public readonly characterId?: string;

  private readonly bridge: SceneBridge;
  private readonly getTurnIdFn: () => number;
  private readonly getBodyStateFn: () => VoiceBodyState;
  private readonly onFoley?: (category: string) => void;
  private readonly onCueApplied?: (outcome: VrmCueOutcome) => void;
  private readonly markActivity: () => void;
  private detachTurnBusFn: (() => void) | null = null;

  constructor(options: VrmBodyRealizerOptions) {
    this.bridge = options.bridge;
    if (options.characterId !== undefined) {
      this.characterId = options.characterId;
    }
    this.getTurnIdFn =
      options.getTurnId ??
      (() =>
        this.bridge.voiceController?.turnBus.getCurrentTurnId() ??
        this.bridge.runtime.choreography.getActiveTurnId());
    this.getBodyStateFn =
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

  public getBodyState(): VoiceBodyState {
    return this.getBodyStateFn();
  }

  public attachTurnBus(bus: BodyTurnBusLike): () => void {
    this.detachTurnBusFn?.();
    const choreoBus = {
      isStale: (turnId: number) => bus.isStale(turnId),
      subscribe: (listener: (event: { minValidTurnId: number }) => void) =>
        bus.subscribe((ev) => listener({ minValidTurnId: ev.minValidTurnId })),
      subscribeReset: (listener: (event: { activeTurnId: number }) => void) =>
        bus.subscribeReset ? bus.subscribeReset(listener) : () => {},
    };
    const detachChoreo = this.bridge.runtime.choreography.attachTurnBus(choreoBus);
    const unsubWake = bus.subscribe(() => {
      this.markActivity();
    });
    const detach = () => {
      unsubWake();
      detachChoreo();
      if (this.detachTurnBusFn === detach) {
        this.detachTurnBusFn = null;
      }
    };
    this.detachTurnBusFn = detach;
    return detach;
  }

  public applyPerformanceCue(
    cue: PerformanceCue,
    context: BodyCueContext = {},
  ): BodyCueOutcome {
    const directive = performanceCueToVoiceDirective(cue);
    if (directive.motion === undefined && cue.gesture !== undefined) {
      const mappedMotion = GESTURE_TO_MOTION[cue.gesture];
      if (mappedMotion) directive.motion = mappedMotion;
    }
    const turnId = context.turnId ?? cue.turnId ?? this.getTurnIdFn();
    const bodyState = context.bodyState ?? this.getBodyStateFn();
    const segmentId = cue.segmentId ?? context.segmentId;
    const input = {
      turnId,
      source: context.source ?? 'llm',
      priority: context.priority ?? cue.priority ?? 2,
      directive,
      bodyState,
      ...(context.guardFlags ? { guardFlags: context.guardFlags } : {}),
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

    if (cue.source !== 'voice_seg' && cue.foleyCategory && FOLEY_SET.has(cue.foleyCategory)) {
      this.onFoley?.(cue.foleyCategory);
    }

    const outcome: BodyCueOutcome = {
      accepted: result.accepted,
      ...(result.reason !== undefined ? { reason: result.reason } : {}),
      clientGuardFlags: result.clientGuardFlags,
    };

    this.onCueApplied?.({
      ...outcome,
      source: cue.source,
    });
    this.markActivity();
    return outcome;
  }

  public applySegmentAnticipation(
    turnId: number,
    segmentId: number,
    leadMs: number,
  ): BodyAnticipationOutcome | null {
    return this.bridge.runtime.choreography.applySegmentAnticipation(turnId, segmentId, leadMs);
  }

  public onSegmentStart(
    turnId: number,
    segmentId: number,
    timing: BodySegmentTiming = {},
  ): BodyCueOutcome | null {
    return this.bridge.runtime.choreography.onSegmentStart(turnId, segmentId, {
      ...(timing.estDurationMs !== undefined ? { estDurationMs: timing.estDurationMs } : {}),
      actualDurationMs: timing.actualDurationMs ?? null,
    });
  }

  public onSegmentTimingUpdate(
    turnId: number,
    segmentId: number,
    actualDurationMs: number,
  ): void {
    this.bridge.runtime.choreography.onSegmentTimingUpdate(turnId, segmentId, actualDurationMs);
  }

  public onSegmentEnd(turnId: number, segmentId: number): BodyAlignmentSnapshot | null {
    return this.bridge.runtime.choreography.onSegmentEnd(turnId, segmentId);
  }

  public setWaitingForTts(waiting: boolean): void {
    this.bridge.runtime.choreography.setWaitingForTts(waiting);
  }

  public applySomaticPriming(priming: PreVerbalSomaticPriming): void {
    this.bridge.runtime.choreography.applySomaticPriming(priming, this.getBodyStateFn());
  }

  public applySomaticBias(bias: SomaticBiasProfile | null): void {
    this.bridge.inputs.somaticBias = bias ? clampSomaticBiasProfile(bias) : null;
  }

  public triggerPokeReaction(zone: 'head' | 'body'): void {
    this.bridge.runtime.triggerPoke(zone);
    this.bridge.runtime.choreography.triggerPokeReaction(zone, this.getBodyStateFn());
    this.markActivity();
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

  public triggerMomentLipSyncBurst(durationSec: number): void {
    this.bridge.runtime.triggerMomentLipSyncBurst(durationSec);
  }

  public clearMomentLipSyncBurst(): void {
    this.bridge.runtime.clearMomentLipSyncBurst();
  }

  public resetTurn(): void {
    this.bridge.runtime.choreography.onBargeIn();
    this.clearMomentLipSyncBurst();
    this.applyLipSync(null);
  }

  public dispose(): void {
    this.detachTurnBusFn?.();
    this.clearMomentLipSyncBurst();
    this.applyLipSync(null);
  }
}

export interface CompositeBodyRealizerOptions {
  readonly characterId?: string;
  readonly onError?: (error: unknown, realizer: BodyRealizer, method: string) => void;
}

/**
 * Fans full-lifecycle `BodyRealizer v2` calls out to multiple bodies (e.g.
 * simultaneous 3D VRM + 2D Live2D) while keeping each realizer's failures isolated.
 */
export class CompositeBodyRealizer implements BodyRealizer {
  public readonly kind = 'composite' as const;
  public readonly characterId?: string;

  private readonly realizers: readonly BodyRealizer[];
  private readonly onError?: (error: unknown, realizer: BodyRealizer, method: string) => void;

  constructor(
    realizers: readonly BodyRealizer[],
    options: CompositeBodyRealizerOptions = {},
  ) {
    this.realizers = [...realizers];
    if (options.characterId !== undefined) {
      this.characterId = options.characterId;
    }
    this.onError = options.onError;
  }

  private runIsolated<T>(
    realizer: BodyRealizer,
    method: string,
    fn: () => T,
    fallback: T,
  ): T {
    try {
      return fn();
    } catch (err) {
      this.onError?.(err, realizer, method);
      return fallback;
    }
  }

  public getBodyState(): VoiceBodyState {
    for (const r of this.realizers) {
      const state = this.runIsolated<VoiceBodyState | null>(
        r,
        'getBodyState',
        () => r.getBodyState(),
        null,
      );
      if (state) return state;
    }
    return { posture: 'stand', outfit: 'work', lastInteractionSec: 0 };
  }

  public attachTurnBus(bus: BodyTurnBusLike): () => void {
    const detachers: Array<() => void> = [];
    for (const r of this.realizers) {
      const detach = this.runIsolated<(() => void) | null>(
        r,
        'attachTurnBus',
        () => r.attachTurnBus(bus),
        null,
      );
      if (detach) detachers.push(detach);
    }
    return () => {
      for (const detach of detachers) {
        try {
          detach();
        } catch {
          // Ignore teardown errors across sibling realizers.
        }
      }
    };
  }

  public applyPerformanceCue(
    cue: PerformanceCue,
    context: BodyCueContext = {},
  ): BodyCueOutcome {
    const mergedFlags: string[] = [];
    let anyAccepted = false;
    let firstReason: string | undefined;

    for (const r of this.realizers) {
      const res = this.runIsolated<BodyCueOutcome | null>(
        r,
        'applyPerformanceCue',
        () => r.applyPerformanceCue(cue, context),
        null,
      );
      if (!res) continue;
      if (res.accepted) anyAccepted = true;
      else if (firstReason === undefined && res.reason !== undefined) firstReason = res.reason;
      for (const flag of res.clientGuardFlags) {
        if (!mergedFlags.includes(flag)) mergedFlags.push(flag);
      }
    }

    return {
      accepted: this.realizers.length === 0 ? true : anyAccepted,
      ...(!anyAccepted && firstReason !== undefined ? { reason: firstReason } : {}),
      clientGuardFlags: mergedFlags,
    };
  }

  public applySegmentAnticipation(
    turnId: number,
    segmentId: number,
    leadMs: number,
  ): BodyAnticipationOutcome | null {
    let firstOutcome: BodyAnticipationOutcome | null = null;
    for (const r of this.realizers) {
      const res = this.runIsolated<BodyAnticipationOutcome | null>(
        r,
        'applySegmentAnticipation',
        () => r.applySegmentAnticipation(turnId, segmentId, leadMs),
        null,
      );
      if (res && !firstOutcome) firstOutcome = res;
    }
    return firstOutcome;
  }

  public onSegmentStart(
    turnId: number,
    segmentId: number,
    timing: BodySegmentTiming = {},
  ): BodyCueOutcome | null {
    const mergedFlags: string[] = [];
    let anyOutcome = false;
    let anyAccepted = false;
    let firstReason: string | undefined;

    for (const r of this.realizers) {
      const res = this.runIsolated<BodyCueOutcome | null>(
        r,
        'onSegmentStart',
        () => r.onSegmentStart(turnId, segmentId, timing),
        null,
      );
      if (!res) continue;
      anyOutcome = true;
      if (res.accepted) anyAccepted = true;
      else if (firstReason === undefined && res.reason !== undefined) firstReason = res.reason;
      for (const flag of res.clientGuardFlags) {
        if (!mergedFlags.includes(flag)) mergedFlags.push(flag);
      }
    }

    if (!anyOutcome) return null;
    return {
      accepted: anyAccepted,
      ...(!anyAccepted && firstReason !== undefined ? { reason: firstReason } : {}),
      clientGuardFlags: mergedFlags,
    };
  }

  public onSegmentTimingUpdate(
    turnId: number,
    segmentId: number,
    actualDurationMs: number,
  ): void {
    for (const r of this.realizers) {
      this.runIsolated(
        r,
        'onSegmentTimingUpdate',
        () => r.onSegmentTimingUpdate(turnId, segmentId, actualDurationMs),
        undefined,
      );
    }
  }

  public onSegmentEnd(turnId: number, segmentId: number): BodyAlignmentSnapshot | null {
    let primary: BodyAlignmentSnapshot | null = null;
    for (const r of this.realizers) {
      const snap = this.runIsolated<BodyAlignmentSnapshot | null>(
        r,
        'onSegmentEnd',
        () => r.onSegmentEnd(turnId, segmentId),
        null,
      );
      if (snap && !primary) primary = snap;
    }
    return primary;
  }

  public setWaitingForTts(waiting: boolean): void {
    for (const r of this.realizers) {
      this.runIsolated(r, 'setWaitingForTts', () => r.setWaitingForTts(waiting), undefined);
    }
  }

  public applySomaticPriming(priming: PreVerbalSomaticPriming): void {
    for (const r of this.realizers) {
      this.runIsolated(
        r,
        'applySomaticPriming',
        () => r.applySomaticPriming(priming),
        undefined,
      );
    }
  }

  public applySomaticBias(bias: SomaticBiasProfile | null): void {
    for (const r of this.realizers) {
      this.runIsolated(r, 'applySomaticBias', () => r.applySomaticBias(bias), undefined);
    }
  }

  public triggerPokeReaction(zone: 'head' | 'body'): void {
    for (const r of this.realizers) {
      this.runIsolated(
        r,
        'triggerPokeReaction',
        () => r.triggerPokeReaction(zone),
        undefined,
      );
    }
  }

  public applyLipSync(sample: BodyLipSyncSample | null): void {
    for (const r of this.realizers) {
      this.runIsolated(r, 'applyLipSync', () => r.applyLipSync(sample), undefined);
    }
  }

  public triggerMomentLipSyncBurst(durationSec: number): void {
    for (const r of this.realizers) {
      this.runIsolated(
        r,
        'triggerMomentLipSyncBurst',
        () => r.triggerMomentLipSyncBurst(durationSec),
        undefined,
      );
    }
  }

  public clearMomentLipSyncBurst(): void {
    for (const r of this.realizers) {
      this.runIsolated(
        r,
        'clearMomentLipSyncBurst',
        () => r.clearMomentLipSyncBurst(),
        undefined,
      );
    }
  }

  public resetTurn(): void {
    for (const r of this.realizers) {
      this.runIsolated(r, 'resetTurn', () => r.resetTurn?.(), undefined);
    }
  }

  public dispose(): void {
    for (const r of this.realizers) {
      this.runIsolated(r, 'dispose', () => r.dispose?.(), undefined);
    }
  }
}
