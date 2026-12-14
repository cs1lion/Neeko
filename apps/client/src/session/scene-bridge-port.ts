import {
  clampSomaticBiasProfile,
  type PerformanceCue,
  type VoiceBodyState,
} from '@neeko/protocol';
import type { FoleyCategory } from '../audio/foley-bank.js';
import type { TurnInterruptBus } from '../audio/turn-interrupt-bus.js';
import type { VoiceSessionController } from '../audio/voice-session-controller.js';
import type { SceneBridge } from '../scene/scene-bridge.js';
import type {
  SessionAlignmentSnapshot,
  SessionAnticipationOutcome,
  SessionDirectiveOutcome,
  SessionScenePort,
  SessionSegmentTiming,
} from './client-session-orchestrator.js';
import { VrmBodyRealizer, type VrmCueOutcome } from './vrm-body-realizer.js';
import type { VoiceDirectiveEvent } from '../audio/voice-session-controller.js';

export interface SceneBridgeSessionPortOptions {
  readonly getLastInteractionSec?: () => number;
}

/**
 * Adapts an existing `SceneBridge` (AvatarRuntime + ChoreographyEngine + scheduler)
 * into the headless `SessionScenePort`, delegating IM performance cues through
 * the pluggable `VrmBodyRealizer`.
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
  const outcomeHolder: { value: VrmCueOutcome | null } = { value: null };
  const readOutcome = (): VrmCueOutcome | null => outcomeHolder.value;
  const realizer = new VrmBodyRealizer({
    bridge,
    getBodyState,
    getTurnId: () =>
      bridge.voiceController?.turnBus.getCurrentTurnId() ??
      bridge.runtime.choreography.getActiveTurnId(),
    onFoley: (category) => {
      const controller = bridge.voiceController;
      if (!controller) return;
      void controller.playFoley(category as FoleyCategory, getBodyState().outfit);
    },
    onCueApplied: (outcome) => {
      outcomeHolder.value = outcome;
    },
    markActivity,
  });

  const port: SessionScenePort = {
    getBodyState,
    applyVoiceDirective(event: VoiceDirectiveEvent): SessionDirectiveOutcome {
      const res =
        event.segmentId !== undefined
          ? bridge.runtime.choreography.queueDirectiveForSegment(event, event.segmentId)
          : bridge.runtime.choreography.applyDirective(event);
      return res;
    },
    applySegmentAnticipation(
      turnId: number,
      segmentId: number,
      leadMs: number,
    ): SessionAnticipationOutcome | null {
      return bridge.runtime.choreography.applySegmentAnticipation(turnId, segmentId, leadMs);
    },
    onSegmentStart(
      turnId: number,
      segmentId: number,
      timing: SessionSegmentTiming,
    ): SessionDirectiveOutcome | null {
      return bridge.runtime.choreography.onSegmentStart(turnId, segmentId, {
        ...(timing.estDurationMs !== undefined ? { estDurationMs: timing.estDurationMs } : {}),
        actualDurationMs: timing.actualDurationMs ?? null,
      });
    },
    onSegmentTimingUpdate(turnId: number, segmentId: number, actualDurationMs: number): void {
      bridge.runtime.choreography.onSegmentTimingUpdate(turnId, segmentId, actualDurationMs);
    },
    onSegmentEnd(turnId: number, segmentId: number): SessionAlignmentSnapshot | null {
      return bridge.runtime.choreography.onSegmentEnd(turnId, segmentId);
    },
    setWaitingForTts(waiting: boolean): void {
      bridge.runtime.choreography.setWaitingForTts(waiting);
    },
    applySomaticPriming(priming): void {
      bridge.runtime.choreography.applySomaticPriming(priming, getBodyState());
    },
    attachTurnBus(bus: TurnInterruptBus): () => void {
      const detach = bridge.runtime.choreography.attachTurnBus(bus);
      const unsubscribeWake = bus.subscribe(() => {
        markActivity();
      });
      return () => {
        unsubscribeWake();
        detach();
      };
    },
    attachVoiceController(controller: VoiceSessionController | null): void {
      bridge.voiceController = controller ?? undefined;
    },
    markActivity,
    triggerMomentLipSyncBurst(durationSec: number): void {
      bridge.runtime.triggerMomentLipSyncBurst(durationSec);
    },
    clearMomentLipSyncBurst(): void {
      bridge.runtime.clearMomentLipSyncBurst();
    },
    applySomaticBias(bias): void {
      bridge.inputs.somaticBias = bias ? clampSomaticBiasProfile(bias) : null;
    },
    applyImPerformanceCue(cue: PerformanceCue): SessionDirectiveOutcome {
      outcomeHolder.value = null;
      realizer.applyPerformanceCue(cue, {
        turnId:
          bridge.voiceController?.turnBus.getCurrentTurnId() ??
          bridge.runtime.choreography.getActiveTurnId(),
        source: 'llm',
        priority: cue.priority ?? 2,
        bodyState: getBodyState(),
      });
      const outcome = readOutcome();
      if (!outcome) {
        return { accepted: true, clientGuardFlags: [] };
      }
      return {
        accepted: outcome.accepted,
        ...(outcome.reason !== undefined ? { reason: outcome.reason } : {}),
        clientGuardFlags: outcome.clientGuardFlags,
      };
    },
  };
  return port;
}
