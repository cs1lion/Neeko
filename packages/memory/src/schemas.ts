import {
  EmotionStateSchema,
  EpisodeModalitySchema,
  EpisodeOriginSchema,
  OutboxChannelSchema,
} from '@neeko/protocol';
import { z } from 'zod';

export const UserNoteIndexEntrySchema = z.object({
  id: z.string().min(1),
  slug: z.string().min(1),
  title: z.string().min(1),
  tags: z.array(z.string()),
  summary: z.string(),
  updatedAt: z.string().datetime(),
  links: z.array(z.string()).optional(),
  provenanceEpisodeIds: z.array(z.string()).optional(),
});
export type UserNoteIndexEntry = z.infer<typeof UserNoteIndexEntrySchema>;

export const UserNoteIndexFileSchema = z.object({
  version: z.literal(1),
  notes: z.array(UserNoteIndexEntrySchema),
});
export type UserNoteIndexFile = z.infer<typeof UserNoteIndexFileSchema>;

export interface UserNoteDocument extends UserNoteIndexEntry {
  readonly content: string;
}

export const PastMessageEntrySchema = z.object({
  id: z.string().min(1),
  channel: OutboxChannelSchema,
  topicKey: z.string().min(1),
  contentHash: z.string().min(1),
  snippet: z.string().min(1),
  createdAt: z.string().datetime(),
});
export type PastMessageEntry = z.infer<typeof PastMessageEntrySchema>;

export const PastMessagesFileSchema = z.object({
  version: z.literal(1),
  messages: z.array(PastMessageEntrySchema),
});
export type PastMessagesFile = z.infer<typeof PastMessagesFileSchema>;

export const TaskProgressStatusSchema = z.enum([
  'in_progress',
  'waiting_approval',
  'completed',
  'cancelled',
  'failed',
]);
export type TaskProgressStatus = z.infer<typeof TaskProgressStatusSchema>;

export const TaskProgressRecordSchema = z.object({
  taskId: z.string().min(1),
  title: z.string().min(1),
  status: TaskProgressStatusSchema,
  approvalId: z.string().min(1).nullable().optional(),
  steps: z.array(z.string()),
  context: z.record(z.string(), z.unknown()).default({}),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type TaskProgressRecord = z.infer<typeof TaskProgressRecordSchema>;

export const PersistedMoodFileSchema = z.object({
  version: z.literal(1),
  state: EmotionStateSchema,
  lastAppliedEventIds: z.array(z.string().min(1)),
});
export type PersistedMoodFile = z.infer<typeof PersistedMoodFileSchema>;

export const DreamingStateSchema = z.object({
  version: z.literal(1),
  lastDigestedEventId: z.string().min(1).nullable(),
  lastDigestedAt: z.string().datetime().nullable(),
  lastDiaryDate: z.string().nullable(),
  lastMoodDecayAt: z.string().datetime().nullable(),
  digestedEventIds: z.array(z.string().min(1)),
  lastDigestedEpisodeSeq: z.number().int().nonnegative().default(0),
});
export type DreamingState = z.infer<typeof DreamingStateSchema>;

export const DreamingEventInputSchema = z.object({
  id: z.string().min(1),
  source: z.string().min(1),
  summary: z.string().min(1),
  timestamp: z.string().datetime(),
  tags: z.array(z.string()).default([]),
  tainted: z.boolean().optional(),
  origin: EpisodeOriginSchema.optional(),
  modality: EpisodeModalitySchema.optional(),
  episodeSeq: z.number().int().positive().optional(),
});
export type DreamingEventInput = z.infer<typeof DreamingEventInputSchema>;

export const DreamingDigestOutputSchema = z.object({
  diaryTitle: z.string().min(1),
  diaryHighlights: z.array(z.string().min(1)),
  reflection: z.string().min(1),
  noteUpdates: z.array(
    z.object({
      slug: z.string().min(1),
      title: z.string().min(1),
      tags: z.array(z.string()),
      summary: z.string().min(1),
      content: z.string().min(1),
      links: z.array(z.string()).optional(),
      provenanceEpisodeIds: z.array(z.string()).optional(),
    }),
  ),
});
export type DreamingDigestOutput = z.infer<typeof DreamingDigestOutputSchema>;
