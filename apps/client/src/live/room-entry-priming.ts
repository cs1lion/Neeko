import type { PreVerbalSomaticPriming, VoiceBodyState } from '@neeko/protocol';

export interface SomaticPrimingChoreographyPort {
  applySomaticPriming(priming: PreVerbalSomaticPriming, bodyState: VoiceBodyState): unknown;
}

/**
 * M2.2 — apply the `session.snapshot.somaticPriming` entry hint on 0ms room
 * entry (even without opening a voice call). Returns the next dedupe token so
 * repeated state notifications for the same priming do not replay it.
 */
export function applyRoomEntrySomaticPriming(params: {
  readonly priming: PreVerbalSomaticPriming | null | undefined;
  readonly lastAppliedGeneratedAt: string | null;
  readonly choreography: SomaticPrimingChoreographyPort;
  readonly bodyState: VoiceBodyState;
}): string | null {
  const { priming, lastAppliedGeneratedAt, choreography, bodyState } = params;
  if (!priming) return lastAppliedGeneratedAt;
  if (lastAppliedGeneratedAt === priming.generatedAt) return lastAppliedGeneratedAt;
  choreography.applySomaticPriming(priming, bodyState);
  return priming.generatedAt;
}
