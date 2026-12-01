import { z } from 'zod';
import { VoiceBodyStateSchema, VoiceVadProfileSchema } from './voice.js';

/**
 * Turn-level duplex action decided by the Jev-class fast decision layer while
 * Neeko is listening or mid-utterance during TTS playback.
 */
export const FastTurnActionSchema = z.enum([
  'yield_and_listen',
  'backchannel_only',
  'interrupt_and_reply',
  'ignore_noise',
]);
export type FastTurnAction = z.infer<typeof FastTurnActionSchema>;

export const FastDecisionSourceSchema = z.enum(['remote', 'fallback']);
export type FastDecisionSource = z.infer<typeof FastDecisionSourceSchema>;

export const FastReactionSchema = z.object({
  foleyCategory: z.string().min(1).optional(),
  fillerCategory: z.string().min(1).optional(),
  immediateMood: z.string().min(1).optional(),
  gazeShift: z.string().min(1).optional(),
});
export type FastReaction = z.infer<typeof FastReactionSchema>;

export const FastDecisionTurnHistoryEntrySchema = z.object({
  role: z.enum(['user', 'assistant']),
  text: z.string(),
});
export type FastDecisionTurnHistoryEntry = z.infer<typeof FastDecisionTurnHistoryEntrySchema>;

export const FastDecisionInputSchema = z.object({
  sessionId: z.string().min(1),
  inputTurnId: z.number().int().nonnegative(),
  activeOutputTurnId: z.number().int().nonnegative(),
  transcript: z.string(),
  isFinal: z.boolean(),
  assistantBusy: z.boolean(),
  playedMs: z.number().nonnegative().default(0),
  assistantTextSoFar: z.string().optional(),
  vadProfile: VoiceVadProfileSchema.optional(),
  bodyState: VoiceBodyStateSchema.optional(),
  recentHistory: z.array(FastDecisionTurnHistoryEntrySchema).optional(),
  /** Optional rolling 16kHz PCM16 mono audio slice (base64) for acoustic Jev models. */
  audioClip16kPcmBase64: z.string().min(1).optional(),
  audioSampleRateHz: z.number().int().positive().optional(),
});
export type FastDecisionInput = z.infer<typeof FastDecisionInputSchema>;

export const FastDecisionOutputSchema = z.object({
  turnAction: FastTurnActionSchema,
  fastReaction: FastReactionSchema.optional(),
  escalateToSlowBrain: z.boolean(),
  confidence: z.number().min(0).max(1),
  latencyMs: z.number().nonnegative(),
  source: FastDecisionSourceSchema,
});
export type FastDecisionOutput = z.infer<typeof FastDecisionOutputSchema>;

/**
 * Provider-agnostic sub-250ms full-duplex turn-taking & micro-reaction classifier.
 * Zero network I/O and zero vendor SDK dependencies live in `@neeko/protocol`.
 */
export interface FastDecisionProvider {
  readonly providerId: string;
  readonly acceptsAudioWindow?: boolean;
  decide(input: FastDecisionInput, signal?: AbortSignal): Promise<FastDecisionOutput>;
}
