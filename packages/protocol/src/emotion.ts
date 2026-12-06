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

/**
 * Converts numeric MoodVector dimensions into a natural plain-language Chinese cue
 * so Voice / Stage B Persona never relies on raw float telemetry.
 */
export function formatMoodCue(emotionState: EmotionState): string {
  const { valence, arousal, affection } = emotionState.current;
  const parts: string[] = [];

  if (valence <= -0.35) {
    parts.push(arousal >= 0.65 ? '有点恼火、嘴上带刺' : '有点低落、不太想多说');
  } else if (valence < -0.1) {
    parts.push(arousal >= 0.6 ? '微微炸毛、小脾气上来了' : '有一点小闷、情绪偏淡');
  } else if (valence >= 0.45) {
    parts.push(arousal >= 0.65 ? '兴致很高、元气满满' : '心情不错、语气温柔轻松');
  } else if (valence >= 0.15) {
    parts.push(arousal >= 0.65 ? '蛮有精神、想接梗玩闹' : '心情平稳偏暖、挺放松');
  } else {
    parts.push(
      arousal >= 0.65 ? '有点警觉认真、注意力集中' : arousal <= 0.25 ? '懒洋洋的、有点犯困' : '平静自然',
    );
  }

  if (affection >= 0.75) {
    parts.push('对主人很亲近依恋');
  } else if (affection <= 0.25) {
    parts.push('带着一点傲娇防备');
  }

  if (emotionState.activeMoment) {
    const momentMap: Record<NonNullable<EmotionState['activeMoment']>['type'], string> = {
      late_night_coding: '深夜心疼主人，收起毒舌认真关心',
      long_time_no_see: '久别重逢的小委屈，嘴硬心软',
      milestone_celebration: '重大里程碑兴奋庆祝中',
      caught_bluffing: '刚被拆穿有点心虚，想嘴硬狡辩一下再认错',
    };
    parts.push(`触发时刻：${momentMap[emotionState.activeMoment.type]}（${emotionState.activeMoment.reason}）`);
  }

  return parts.join('；');
}
