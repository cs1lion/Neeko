import { z } from 'zod';

/**
 * 3D emotional state vector for Neeko.
 * - valence:   [-1, 1]  negative (sulk/flustered/sad) to positive (playful/joyful)
 * - arousal:   [0, 1]   calm/sleepy to excited/alert
 * - affection: [0, 1]   guarded/distant to warm/close
 */
export const MoodVectorSchema = z.object({
  valence: z.number().min(-1).max(1),
  arousal: z.number().min(0).max(1),
  affection: z.number().min(0).max(1),
});
export type MoodVector = z.infer<typeof MoodVectorSchema>;

/**
 * Rare, high-contrast emotional moments defined in soul/SOUL.md.
 */
export const EmotionMomentTypeSchema = z.enum([
  'late_night_coding',
  'long_time_no_see',
  'milestone_celebration',
  'caught_bluffing',
]);
export type EmotionMomentType = z.infer<typeof EmotionMomentTypeSchema>;

export const ActiveMomentSchema = z
  .object({
    type: EmotionMomentTypeSchema,
    triggeredAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
    intensity: z.number().min(0).max(1),
    reason: z.string().min(1),
  })
  .refine((val) => Date.parse(val.expiresAt) > Date.parse(val.triggeredAt), {
    message: 'expiresAt must be strictly after triggeredAt',
    path: ['expiresAt'],
  });
export type ActiveMoment = z.infer<typeof ActiveMomentSchema>;

export const EmotionStateSchema = z.object({
  baseline: MoodVectorSchema,
  current: MoodVectorSchema,
  activeMoment: ActiveMomentSchema.nullable(),
  updatedAt: z.string().datetime(),
});
export type EmotionState = z.infer<typeof EmotionStateSchema>;
