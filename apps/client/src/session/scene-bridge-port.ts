import {
  voiceDirectiveToPerformanceCue,
  type PerformanceCue,
  type PreVerbalSomaticPriming,
  type SomaticBiasProfile,
  type VoiceBodyState,
} from '@neeko/protocol';
import type { FoleyCategory } from '../audio/foley-bank.js';
import type { TurnInterruptBus } from '../audio/turn-interrupt-bus.js';
import type {
  VoiceDirectiveEvent,
  VoiceSessionController,
} from '../audio/voice-session-controller.js';
import type { SceneBridge } from '../scene/scene-bridge.js';
import type { BodyRealizer } from './body-realizer.js';
import type {
  SessionAlignmentSnapshot,
  SessionAnticipationOutcome,
  SessionDirectiveOutcome,
  SessionScenePort,
  SessionSegmentTiming,
} from './client-session-orchestrator.js';
import { VrmBodyRealizer } from './vrm-body-realizer.js';

export interface SceneBridgeSessionPortOptions {
  readonly getLastInteractionSec?: () => number;
  readonly realizer?: BodyRealizer;
}

export interface BodyRealizerSessionPortOptions {
  readonly attachVoiceController?: (controller: VoiceSessionController | null) => void;
  readonly markActivity?: () => void;
  readonly getTurnId?: () => number;
}

/**
 * Wraps any `BodyRealizer v2` (3D VRM, 2D Live2D, or Composite) into a headless
 * `SessionScenePort` with zero bypasses and hot-swap support (`setBodyRealizer`).
 */
export function createBodyRealizerSessionPort(
  initialRealizer: BodyRealizer,
  options: BodyRealizerSessionPortOptions = {},
): SessionScenePort {
  let activeRealizer: BodyRealizer = initialRealizer;
  let boundTurnBus: TurnInterruptBus | null = null;
  let detachRealizerTurnBus: (() => void) | null = null;
  let lastSomaticBias: SomaticBiasProfile | null = null;
  const markActivity = options.markActivity ?? (() => {});

  const rebindTurnBus = (next: BodyRealizer): void => {
    detachRealizerTurnBus?.();
    detachRealizerTurnBus = boundTurnBus ? next.attachTurnBus(boundTurnBus) : null;
  };

  const port: SessionScenePort = {
    getBodyRealizer(): BodyRealizer {
      return activeRealizer;
    },
    setBodyRealizer(next: BodyRealizer): void {
      if (next === activeRealizer) return;
      activeRealizer.clearMomentLipSyncBurst();
      activeRealizer.applyLipSync(null);
      activeRealizer = next;
      rebindTurnBus(next);
      if (lastSomaticBias !== null) {
        next.applySomaticBias(lastSomaticBias);
      }
      markActivity();
    },
    getBodyState(): VoiceBodyState {
      return activeRealizer.getBodyState();
    },
    applyVoiceDirective(event: VoiceDirectiveEvent): SessionDirectiveOutcome {
      const cue = voiceDirectiveToPerformanceCue(event.directive, {
        source: 'voice_seg',
        turnId: event.turnId,
        ...(event.segmentId !== undefined ? { segmentId: event.segmentId } : {}),
        priority: event.priority,
      });
      return activeRealizer.applyPerformanceCue(cue, {
        turnId: event.turnId,
        ...(event.segmentId !== undefined ? { segmentId: event.segmentId } : {}),
        priority: event.priority,
        source: event.source,
        bodyState: event.bodyState,
        ...(event.guardFlags ? { guardFlags: event.guardFlags } : {}),
      });
    },
    applySegmentAnticipation(
      turnId: number,
      segmentId: number,
      leadMs: number,
    ): SessionAnticipationOutcome | null {
      return activeRealizer.applySegmentAnticipation(turnId, segmentId, leadMs);
    },
    onSegmentStart(
      turnId: number,
      segmentId: number,
      timing: SessionSegmentTiming,
    ): SessionDirectiveOutcome | null {
      return activeRealizer.onSegmentStart(turnId, segmentId, timing);
    },
    onSegmentTimingUpdate(turnId: number, segmentId: number, actualDurationMs: number): void {
      activeRealizer.onSegmentTimingUpdate(turnId, segmentId, actualDurationMs);
    },
    onSegmentEnd(turnId: number, segmentId: number): SessionAlignmentSnapshot | null {
      return activeRealizer.onSegmentEnd(turnId, segmentId);
    },
    setWaitingForTts(waiting: boolean): void {
      activeRealizer.setWaitingForTts(waiting);
    },
    applySomaticPriming(priming: PreVerbalSomaticPriming): void {
      activeRealizer.applySomaticPriming(priming);
    },
    attachTurnBus(bus: TurnInterruptBus): () => void {
      boundTurnBus = bus;
      rebindTurnBus(activeRealizer);
      const unsubWake = bus.subscribe(() => {
        markActivity();
      });
      return () => {
        unsubWake();
        detachRealizerTurnBus?.();
        detachRealizerTurnBus = null;
        if (boundTurnBus === bus) {
          boundTurnBus = null;
        }
      };
    },
    attachVoiceController(controller: VoiceSessionController | null): void {
      options.attachVoiceController?.(controller);
    },
    markActivity,
    triggerMomentLipSyncBurst(durationSec: number): void {
      activeRealizer.triggerMomentLipSyncBurst(durationSec);
    },
    clearMomentLipSyncBurst(): void {
      activeRealizer.clearMomentLipSyncBurst();
    },
    applySomaticBias(bias: SomaticBiasProfile | null): void {
      lastSomaticBias = bias;
      activeRealizer.applySomaticBias(bias);
    },
    applyImPerformanceCue(cue: PerformanceCue): SessionDirectiveOutcome {
      const turnId = options.getTurnId?.() ?? boundTurnBus?.getCurrentTurnId() ?? 0;
      return activeRealizer.applyPerformanceCue(cue, {
        turnId,
        source: 'llm',
        priority: cue.priority ?? 2,
        bodyState: activeRealizer.getBodyState(),
      });
    },
  };
  return port;
}

/**
 * Adapts an existing `SceneBridge` (AvatarRuntime + ChoreographyEngine + scheduler)
 * into the headless `SessionScenePort`, delegating ALL voice, timeline, priming,
 * bias, lip-sync, and IM performance flows through `BodyRealizer v2` with zero bypasses.
 */
export function createSceneBridgeSessionPort(
  bridge: SceneBridge,
  options: SceneBridgeSessionPortOptions = {},
): SessionScenePort {
  const markActivity = (): void => {
    bridge.scheduler.markActivity(
      typeof performance !== 'undefined' ? performance.now() : Date.now(),
    );
  };
  const getBodyState = (): VoiceBodyState => ({
    posture: bridge.runtime.frame.locomotion.posture,
    outfit: bridge.inputs.outfit ?? 'work',
    lastInteractionSec: options.getLastInteractionSec?.() ?? 0,
  });
  const getTurnId = (): number =>
    bridge.voiceController?.turnBus.getCurrentTurnId() ??
    bridge.runtime.choreography.getActiveTurnId();

  const realizer: BodyRealizer =
    options.realizer ??
    new VrmBodyRealizer({
      bridge,
      getBodyState,
      getTurnId,
      onFoley: (category) => {
        const controller = bridge.voiceController;
        if (!controller) return;
        void controller.playFoley(category as FoleyCategory, getBodyState().outfit);
      },
      markActivity,
    });

  return createBodyRealizerSessionPort(realizer, {
    attachVoiceController(controller: VoiceSessionController | null): void {
      bridge.voiceController = controller ?? undefined;
    },
    markActivity,
    getTurnId,
  });
}
