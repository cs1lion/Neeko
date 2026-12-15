import type {
  PerformanceCue,
  PreVerbalSomaticPriming,
  SomaticBiasProfile,
  VoiceBodyState,
} from '@neeko/protocol';
import type {
  Live2DAlignmentSnapshot,
  Live2DAnticipationOutcome,
  Live2DBodyCueContext,
  Live2DBodyLipSyncSample,
  Live2DCueOutcome,
  Live2DSegmentTiming,
  Live2DTurnBusLike,
  Live2DVisemeWeightMap,
  Live2DVowelViseme,
} from '@neeko/live2d';

/**
 * M4.4 / M8.4 — Full-lifecycle BodyRealizer v2 contract shared by 3D VRM
 * (`VrmBodyRealizer`), 2D Live2D (`Live2DBodyRealizer`), and multi-body fan-out
 * (`CompositeBodyRealizer`). Strictly DOM/React/three-free.
 */
export type BodyRealizerKind = 'vrm3d' | 'live2d' | 'composite';
export type BodyLipSyncSample = Live2DBodyLipSyncSample;
export type BodyCueContext = Live2DBodyCueContext;
export type BodyCueOutcome = Live2DCueOutcome;
export type BodyAnticipationOutcome = Live2DAnticipationOutcome;
export type BodyAlignmentSnapshot = Live2DAlignmentSnapshot;
export type BodySegmentTiming = Live2DSegmentTiming;
export type BodyTurnBusLike = Live2DTurnBusLike;
export type { Live2DVisemeWeightMap, Live2DVowelViseme };

export interface BodyRealizer {
  readonly kind: BodyRealizerKind;
  readonly characterId?: string;

  /** Identity & turn interruption fence. */
  getBodyState(): VoiceBodyState;
  attachTurnBus(bus: BodyTurnBusLike): () => void;

  /** Unified SAIBA PerformanceCue consumption (voice `<seg/>`, IM Stage B, milestones). */
  applyPerformanceCue(cue: PerformanceCue, context?: BodyCueContext): BodyCueOutcome;

  /** Voice segment timeline synchronization. */
  applySegmentAnticipation(
    turnId: number,
    segmentId: number,
    leadMs: number,
  ): BodyAnticipationOutcome | null;
  onSegmentStart(
    turnId: number,
    segmentId: number,
    timing?: BodySegmentTiming,
  ): BodyCueOutcome | null;
  onSegmentTimingUpdate(turnId: number, segmentId: number, actualDurationMs: number): void;
  onSegmentEnd(turnId: number, segmentId: number): BodyAlignmentSnapshot | null;
  setWaitingForTts(waiting: boolean): void;

  /** Embodied memory & direct interaction hooks. */
  applySomaticPriming(priming: PreVerbalSomaticPriming): void;
  applySomaticBias(bias: SomaticBiasProfile | null): void;
  triggerPokeReaction(zone: 'head' | 'body'): void;

  /** Real-time 5-vowel lip-sync & text-adaptive IM lip-sync burst. */
  applyLipSync(sample: BodyLipSyncSample | null): void;
  triggerMomentLipSyncBurst(durationSec: number): void;
  clearMomentLipSyncBurst(): void;

  /** Optional turn/session cleanup hooks. */
  resetTurn?(): void;
  dispose?(): void;
}
