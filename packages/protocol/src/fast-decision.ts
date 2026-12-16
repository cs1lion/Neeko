import { z } from 'zod';
import {
  FastReactionSchema,
  VoiceBodyStateSchema,
  VoiceVadProfileSchema,
  type FastReaction,
} from './voice.js';

export { FastReactionSchema, type FastReaction };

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

/**
 * 0ms deterministic voice control commands routed prior to LLM generation.
 * Reserved contract for Fast Brain v2 Slice 3 (`docs/FAST_BRAIN_V2_PLAN.md`).
 * TODO(fast-brain-v2/slice-3): wire `InstantCommandRouter` in `apps/gateway/src/voice`.
 */
export const InstantCommandKindSchema = z.enum([
  'barge_in_stop',
  'cancel_bg_task',
  'toggle_mute',
  'switch_body_mode',
  'switch_outfit',
  'toggle_camera',
]);
export type InstantCommandKind = z.infer<typeof InstantCommandKindSchema>;

/**
 * Coarse memory/task domain hint used to guide read-only partial `fast-recall` prewarm.
 * Reserved contract for Fast Brain v2 Slice 3 & P1 typed decision providers.
 */
export const FastDecisionMemoryHintDomainSchema = z.enum([
  'none',
  'companion',
  'work',
  'open_loop',
]);
export type FastDecisionMemoryHintDomain = z.infer<typeof FastDecisionMemoryHintDomainSchema>;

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
  /**
   * Optional calibrated probability [0, 1] that the utterance is addressed to Neeko.
   * Reserved for speaker/multi-person gating (Q4=B: disabled by default via env flag).
   * TODO(fast-brain-v2/slice-3): consume when `NEEKO_FAST_DECISION_REQUIRE_ADDRESSED=true`.
   */
  addressedToAgentProb: z.number().min(0).max(1).optional(),
  /**
   * Optional calibrated probability [0, 1] that the current partial utterance is complete.
   * Reserved for P1 adaptive VAD endpoint shortening (`docs/FAST_BRAIN_V2_PLAN.md`).
   */
  intentCompleteProb: z.number().min(0).max(1).optional(),
  /**
   * Optional 0ms deterministic instant command matched before remote/LLM invocation.
   * TODO(fast-brain-v2/slice-3): emit from `InstantCommandRouter` / fallback classifier.
   */
  instantCommand: InstantCommandKindSchema.optional(),
  /**
   * Optional memory/task domain hint for read-only partial `fast-recall` prewarming.
   * TODO(fast-brain-v2/slice-3): consume during partial prewarm & P1 typed providers.
   */
  memoryHintDomain: FastDecisionMemoryHintDomainSchema.optional(),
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
