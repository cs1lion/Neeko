import { z } from 'zod';

export const EpisodeModalitySchema = z.enum([
  'dialogue',
  'voice_prosody',
  'room_somatic',
  'agency_event',
]);
export type EpisodeModality = z.infer<typeof EpisodeModalitySchema>;

export const EpisodeOriginSchema = z.enum([
  'owner_trusted',
  'agent_inferred',
  'external_untrusted',
]);
export type EpisodeOrigin = z.infer<typeof EpisodeOriginSchema>;

export const MemoryModeAffinitySchema = z.enum(['work', 'companion', 'bridge']);
export type MemoryModeAffinity = z.infer<typeof MemoryModeAffinitySchema>;

export const MemoryDiscretionSchema = z.enum([
  'retain',
  'silent_inform',
  'explicit_mention',
]);
export type MemoryDiscretion = z.infer<typeof MemoryDiscretionSchema>;

export const EpisodeRoleSchema = z.enum(['user', 'assistant', 'system', 'external']);
export type EpisodeRole = z.infer<typeof EpisodeRoleSchema>;

export const EpisodeRecordSchema = z.object({
  seq: z.number().int().positive(),
  id: z.string().min(1),
  modality: EpisodeModalitySchema,
  source: z.string().min(1),
  role: EpisodeRoleSchema,
  channel: z.string().min(1),
  summary: z.string().min(1),
  content: z.string(),
  origin: EpisodeOriginSchema,
  tainted: z.boolean(),
  modeAffinity: MemoryModeAffinitySchema,
  characterId: z.string().min(1).default('neeko'),
  visibilityScope: z.string().min(1).default('private:neeko'),
  sourceEventId: z.string().min(1).nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).default({}),
  createdAt: z.string().datetime(),
});
export type EpisodeRecord = z.infer<typeof EpisodeRecordSchema>;
