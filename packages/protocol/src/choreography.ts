import { z } from 'zod';

/**
 * Five mutually-disjoint skeletal animation channels managed by the System 1
 * EmbodimentArbiter and 5-mixer VRMA compositor.
 */
export const SKELETAL_CHANNELS = [
  'lowerBody',
  'torsoSpine',
  'leftArm',
  'rightArm',
  'headGaze',
] as const;

export const SkeletalChannelSchema = z.enum(SKELETAL_CHANNELS);
export type SkeletalChannel = z.infer<typeof SkeletalChannelSchema>;

/**
 * Protected facial channels never overwritten by skeletal motion clips.
 * - `faceUpper`: eyes, blink, gaze lookAt, brow micro-expressions, eye VFX
 * - `faceLower`: lip-sync visemes, pout, smirk, mouth expressions
 */
export const PROTECTED_FACIAL_CHANNELS = ['faceUpper', 'faceLower'] as const;
export const ProtectedFacialChannelSchema = z.enum(PROTECTED_FACIAL_CHANNELS);
export type ProtectedFacialChannel = z.infer<typeof ProtectedFacialChannelSchema>;

export const PostureConstraintSchema = z.enum(['any', 'stand_only', 'sit_only']);
export type PostureConstraint = z.infer<typeof PostureConstraintSchema>;

export const MotionSlotAnnotationSchema = z.object({
  channels: z.array(SkeletalChannelSchema).min(1),
  postureConstraint: PostureConstraintSchema,
  priority: z.number().int().min(0).max(10),
  interruptible: z.boolean(),
});
export type MotionSlotAnnotation = z.infer<typeof MotionSlotAnnotationSchema>;

export const CoSpeechBeatModeSchema = z.enum(['off', 'subtle', 'auto', 'emphatic']);
export type CoSpeechBeatMode = z.infer<typeof CoSpeechBeatModeSchema>;

/**
 * Cat-ear & ahoge sync tokens aligned with the 11-state cat-ear rig specification.
 */
export const EAR_DIRECTIVE_TOKENS = [
  'neutral',
  'radar',
  'curious',
  'happy_flick',
  'task_focus',
  'smug',
  'airplane',
  'perk',
  'droop',
  'flutter',
  'twitch',
] as const;

export const EarDirectiveTokenSchema = z.enum(EAR_DIRECTIVE_TOKENS);
export type EarDirectiveToken = z.infer<typeof EarDirectiveTokenSchema>;

/**
 * Structured multi-channel attributes parsed from `<act .../>` tags alongside legacy fields.
 */
export const StructuredDirectiveChannelsSchema = z.object({
  upper: z.string().min(1).optional(),
  leftArm: z.string().min(1).optional(),
  rightArm: z.string().min(1).optional(),
  lower: z.string().min(1).optional(),
  ear: EarDirectiveTokenSchema.optional(),
  beat: CoSpeechBeatModeSchema.optional(),
});
export type StructuredDirectiveChannels = z.infer<typeof StructuredDirectiveChannelsSchema>;

export const ChannelOwnerKindSchema = z.enum([
  'ground',
  'activity',
  'filler',
  'llm',
  'combo',
  'user_override',
]);
export type ChannelOwnerKind = z.infer<typeof ChannelOwnerKindSchema>;

export const ChannelOwnershipStateSchema = z.object({
  channel: SkeletalChannelSchema,
  clip: z.string().min(1).nullable(),
  owner: ChannelOwnerKindSchema,
  priority: z.number().int().min(0).max(10),
  turnId: z.number().int().nonnegative(),
  interruptible: z.boolean(),
  elapsedSec: z.number().nonnegative(),
  ttlSec: z.number().nonnegative(),
  degraded: z.boolean(),
});
export type ChannelOwnershipState = z.infer<typeof ChannelOwnershipStateSchema>;

export const EmbodimentSnapshotSchema = z.object({
  channels: z.record(SkeletalChannelSchema, ChannelOwnershipStateSchema),
  faceUpperProtected: z.boolean(),
  faceLowerProtected: z.boolean(),
  earDirective: EarDirectiveTokenSchema.nullable(),
  beatMode: CoSpeechBeatModeSchema,
});
export type EmbodimentSnapshot = z.infer<typeof EmbodimentSnapshotSchema>;

/**
 * Duration-alignment policy controlling how a 3D motion clip adapts to its segment's
 * real spoken audio duration:
 * - `auto`: deterministic solver picking `fit_audio`, `hold`, or `oneshot` from clip loop & ratio
 * - `fit_audio`: scale clip speed within safe bounds `[0.85, 1.35]`, hold or early-release at audio end
 * - `hold`: play at `1.0x` then sustain with co-speech micro-beats until audio finishes
 * - `oneshot`: play once at `1.0x` and release naturally
 */
export const SegmentFitPolicySchema = z.enum(['auto', 'fit_audio', 'hold', 'oneshot']);
export type SegmentFitPolicy = z.infer<typeof SegmentFitPolicySchema>;

export const SAFE_TIME_WARP_MIN = 0.85 as const;
export const SAFE_TIME_WARP_MAX = 1.35 as const;

export const PerformanceAudioTrackSchema = z.object({
  spokenText: z.string(),
  voiceEmotion: z.string().min(1).optional(),
  speechSpeed: z.number().min(0.5).max(2.0).optional(),
  prePauseMs: z.number().int().min(0).max(1_200).optional(),
  foleyCue: z.string().min(1).optional(),
});
export type PerformanceAudioTrack = z.infer<typeof PerformanceAudioTrackSchema>;

export const PerformanceSegmentTimingSchema = z.object({
  segmentId: z.number().int().nonnegative(),
  startByte: z.number().int().nonnegative(),
  byteLength: z.number().int().nonnegative().optional(),
  estStartMs: z.number().int().nonnegative(),
  estDurationMs: z.number().int().nonnegative(),
  actualStartMs: z.number().int().nonnegative().optional(),
  actualDurationMs: z.number().int().nonnegative().optional(),
});
export type PerformanceSegmentTiming = z.infer<typeof PerformanceSegmentTimingSchema>;
