import { z } from 'zod';
import { ApprovalStatusSchema } from './always-on.js';

/**
 * Self-awareness view contract shared between Gateway and the client.
 * Mirrors the deterministic M1/M2 engine in `@neeko/memory`; the view carries
 * grounded facts and provenance only — first-person wording belongs to the
 * persona layer.
 */

export const SelfProfileAxisSchema = z.enum([
  'identity',
  'preference',
  'stance',
  'capability_boundary',
  'relationship',
]);
export type SelfProfileAxis = z.infer<typeof SelfProfileAxisSchema>;

export const SelfProfileEntrySourceSchema = z.enum(['seed', 'live_delta', 'dreaming']);
export type SelfProfileEntrySource = z.infer<typeof SelfProfileEntrySourceSchema>;

export const SelfProfileEntrySchema = z.object({
  axis: SelfProfileAxisSchema,
  summary: z.string().min(1),
  provenanceEpisodeIds: z.array(z.string().min(1)),
  confidence: z.number().min(0).max(1),
  source: SelfProfileEntrySourceSchema,
  observedAt: z.string(),
  superseded: z.boolean(),
  lowConfidence: z.boolean(),
  slotKey: z.string().min(1).optional(),
  supersededBy: z.string().min(1).optional(),
  updatedAt: z.string().optional(),
});
export type SelfProfileEntry = z.infer<typeof SelfProfileEntrySchema>;

export const SelfProfileSchema = z.object({
  characterId: z.string().min(1),
  generatedAt: z.string(),
  revision: z.number().int().nonnegative(),
  entries: z.array(SelfProfileEntrySchema),
});
export type SelfProfile = z.infer<typeof SelfProfileSchema>;

export const IntrospectionEpisodeSchema = z.object({
  episodeId: z.string().min(1),
  slotKey: z.string().min(1),
  excerpt: z.string(),
});
export type IntrospectionEpisode = z.infer<typeof IntrospectionEpisodeSchema>;

export const IntrospectionMomentSchema = z.object({
  type: z.string().min(1),
  reason: z.string(),
});
export type IntrospectionMoment = z.infer<typeof IntrospectionMomentSchema>;

export const IntrospectionContextSchema = z.object({
  characterId: z.string().min(1),
  generatedAt: z.string(),
  mood: z.object({
    valence: z.number(),
    arousal: z.number(),
    affection: z.number(),
    activeMoment: IntrospectionMomentSchema.nullable(),
  }),
  openLoops: z.array(z.object({ slotKey: z.string().min(1), text: z.string().min(1) })),
  profileEntries: z.array(SelfProfileEntrySchema),
  relevantEpisodes: z.array(IntrospectionEpisodeSchema),
});
export type IntrospectionContext = z.infer<typeof IntrospectionContextSchema>;

export const IdeaOriginSchema = z.enum(['curiosity', 'reflection']);
export type IdeaOrigin = z.infer<typeof IdeaOriginSchema>;

export const IdeaStatusSchema = z.enum(['drafted', 'acted', 'skipped']);
export type IdeaStatus = z.infer<typeof IdeaStatusSchema>;

export const IdeaNoteSchema = z.object({
  id: z.string().min(1),
  origin: IdeaOriginSchema,
  text: z.string().min(1),
  status: IdeaStatusSchema,
  moodHint: z.string().min(1).optional(),
  provenanceEpisodeIds: z.array(z.string().min(1)),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type IdeaNote = z.infer<typeof IdeaNoteSchema>;

export const ProactiveGateReasonSchema = z.enum([
  'quiet_hours',
  'cooldown',
  'daily_cap',
  'allowed',
]);
export type ProactiveGateReason = z.infer<typeof ProactiveGateReasonSchema>;

export const ProactiveGateResultSchema = z.object({
  allowed: z.boolean(),
  reason: ProactiveGateReasonSchema,
  nextAllowedAtIso: z.string().optional(),
});
export type ProactiveGateResult = z.infer<typeof ProactiveGateResultSchema>;

/**
 * Emotion residue: current mood minus the baseline per axis. Rendered as a
 * passive chips row in the drawer; it carries no new assertion of its own.
 */
export const SelfResidueSchema = z.object({
  dValence: z.number(),
  dArousal: z.number(),
  dAffection: z.number(),
});
export type SelfResidue = z.infer<typeof SelfResidueSchema>;

/**
 * Read-only snapshot of a proactive candidate held behind DeferredApproval.
 * The drawer displays the approval state (pending / executing / executed /
 * rejected / expired / failed) and provenance; it never sends externally.
 */
export const SelfProactiveApprovalSchema = z.object({
  actionName: z.string().min(1),
  status: ApprovalStatusSchema,
  summary: z.string().min(1),
  provenanceEpisodeIds: z.array(z.string().min(1)),
});
export type SelfProactiveApproval = z.infer<typeof SelfProactiveApprovalSchema>;

/**
 * Read-only retained revision snapshot listed for the drawer. A rollback itself
 * stays behind the approval gate; the view exposes history only.
 */
export const SelfProfileHistoryEntrySchema = z.object({
  revision: z.number().int().nonnegative(),
  capturedAt: z.string(),
  source: z.enum(['dreaming', 'extracted', 'rollback']),
  entryCount: z.number().int().nonnegative(),
});
export type SelfProfileHistoryEntry = z.infer<typeof SelfProfileHistoryEntrySchema>;

export const SelfAwarenessViewSchema = z.object({
  generatedAt: z.string(),
  profile: SelfProfileSchema,
  introspection: IntrospectionContextSchema,
  ideas: z.array(IdeaNoteSchema),
  gate: ProactiveGateResultSchema,
  residue: SelfResidueSchema.optional(),
  proactiveApprovals: z.array(SelfProactiveApprovalSchema).optional(),
  profileHistory: z.array(SelfProfileHistoryEntrySchema).optional(),
});
export type SelfAwarenessView = z.infer<typeof SelfAwarenessViewSchema>;

/** Deterministic first-person introspection reply returned by the reply endpoint. */
export const IntrospectionReplySchema = z.object({
  reply: z.string().min(1),
  citedEpisodeIds: z.array(z.string().min(1)),
  lowConfidence: z.boolean(),
  matchedTopic: z.string().min(1).optional(),
});
export type IntrospectionReply = z.infer<typeof IntrospectionReplySchema>;
