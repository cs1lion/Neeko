import type { PerformanceCue, SomaticBiasProfile, VoiceBodyState } from '@neeko/protocol';
import type { VisemeWeightMap, VowelViseme } from '../engine/types.js';

/**
 * M4.4 — Narrow body realizer contract shared by 3D VRM (`VrmBodyRealizer`) and
 * 2D Live2D (`Live2DBodyRealizer`). Both consume the exact same `PerformanceCue`
 * IR and `SomaticBiasProfile` so expressiveness never forks per renderer.
 */
export interface BodyLipSyncSample {
  readonly active: boolean;
  readonly amplitude: number;
  readonly viseme: VowelViseme;
  readonly weights: Readonly<VisemeWeightMap>;
}

export interface BodyCueContext {
  readonly turnId?: number;
  readonly segmentId?: number;
  readonly priority?: 1 | 2;
  readonly source?: 'filler' | 'llm';
  readonly bodyState?: VoiceBodyState;
}

export interface BodyRealizer {
  applyPerformanceCue(cue: PerformanceCue, context?: BodyCueContext): void;
  applySomaticBias(bias: SomaticBiasProfile): void;
  applyLipSync(sample: BodyLipSyncSample | null): void;
}
