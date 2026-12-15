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

// =============================================================================
// MindMem ~21-Slot Mental State Layer (#67)
// =============================================================================

export const MentalSlotFamilySchema = z.enum([
  'user',
  'role',
  'relationship',
  'shared',
]);
export type MentalSlotFamily = z.infer<typeof MentalSlotFamilySchema>;

export const MentalSlotFormatSchema = z.enum(['text', 'structured']);
export type MentalSlotFormat = z.infer<typeof MentalSlotFormatSchema>;

export const EpistemicKindSchema = z.enum(['observation', 'hypothesis']);
export type EpistemicKind = z.infer<typeof EpistemicKindSchema>;

export interface MentalSlotCatalogEntry {
  readonly slotKey: string;
  readonly family: MentalSlotFamily;
  readonly format: MentalSlotFormat;
  readonly defaultModeAffinity: MemoryModeAffinity;
  readonly description: string;
}

/**
 * 21 Neeko-tailored MindMem slots (7 User incl. somatic_trace, 5 Role,
 * 6 Relationship incl. gift/emotional_residue/open_loop, 3 Shared).
 */
export const MENTAL_SLOT_CATALOG: readonly MentalSlotCatalogEntry[] = [
  // User (7)
  { slotKey: 'user.reality_context', family: 'user', format: 'text', defaultModeAffinity: 'bridge', description: 'Owner real-life work/study context & active environment' },
  { slotKey: 'user.preference_life', family: 'user', format: 'structured', defaultModeAffinity: 'companion', description: 'Daily life habits, tastes, schedule preferences' },
  { slotKey: 'user.goal', family: 'user', format: 'structured', defaultModeAffinity: 'bridge', description: 'Short & mid-term goals, commitments, personal aspirations' },
  { slotKey: 'user.preference_interaction', family: 'user', format: 'structured', defaultModeAffinity: 'bridge', description: 'How the owner prefers Neeko to communicate & collaborate' },
  { slotKey: 'user.psychology_pattern', family: 'user', format: 'text', defaultModeAffinity: 'companion', description: 'Emotional rhythms, stress triggers, coping tendencies' },
  { slotKey: 'user.support_pattern', family: 'user', format: 'text', defaultModeAffinity: 'companion', description: 'What kind of encouragement or nudging works best' },
  { slotKey: 'user.somatic_trace', family: 'user', format: 'structured', defaultModeAffinity: 'companion', description: '3D room interaction habits & non-verbal somatic cues' },

  // Role (5)
  { slotKey: 'role.values_principles', family: 'role', format: 'structured', defaultModeAffinity: 'bridge', description: 'Neeko evolved behavioral principles & boundaries' },
  { slotKey: 'role.inner_landscape', family: 'role', format: 'text', defaultModeAffinity: 'companion', description: 'Neeko internal thoughts, moods, and ongoing reflections' },
  { slotKey: 'role.goal', family: 'role', format: 'structured', defaultModeAffinity: 'bridge', description: 'What Neeko wants to look after or follow through on' },
  { slotKey: 'role.life_pattern', family: 'role', format: 'text', defaultModeAffinity: 'companion', description: 'Neeko loft daily routines and autonomous habits' },
  { slotKey: 'role.affection_style', family: 'role', format: 'text', defaultModeAffinity: 'companion', description: 'How Neeko balances tsundere teasing with genuine care' },

  // Relationship (6)
  { slotKey: 'relationship.stage', family: 'relationship', format: 'text', defaultModeAffinity: 'companion', description: 'Current closeness & trust baseline between owner and Neeko' },
  { slotKey: 'relationship.framework', family: 'relationship', format: 'structured', defaultModeAffinity: 'bridge', description: 'Shared agreements, norms, and unspoken rules' },
  { slotKey: 'relationship.turning_point', family: 'relationship', format: 'structured', defaultModeAffinity: 'companion', description: 'Key shared milestones & turning-point moments' },
  { slotKey: 'relationship.gift', family: 'relationship', format: 'structured', defaultModeAffinity: 'companion', description: 'Shared objects, promises, or keepsakes given/kept' },
  { slotKey: 'relationship.emotional_residue', family: 'relationship', format: 'text', defaultModeAffinity: 'companion', description: 'Lingering emotional afterglow or tension from recent interactions' },
  { slotKey: 'relationship.open_loop', family: 'relationship', format: 'structured', defaultModeAffinity: 'bridge', description: 'Pending commitments, promises, and unfinished follow-ups' },

  // Shared (3)
  { slotKey: 'shared.emotional_event', family: 'shared', format: 'structured', defaultModeAffinity: 'companion', description: 'High-contrast emotional events anchored to episodes' },
  { slotKey: 'shared.storyworld_state', family: 'shared', format: 'text', defaultModeAffinity: 'companion', description: 'Current Cyber-Cream Loft state & shared world details' },
  { slotKey: 'shared.storyworld_open_loop', family: 'shared', format: 'structured', defaultModeAffinity: 'companion', description: 'Ongoing loft threads & multi-character world hooks' },
] as const;

export const MentalSlotItemSchema = z.object({
  text: z.string().min(1),
  epistemicKind: EpistemicKindSchema.default('observation'),
  confidence: z.number().min(0).max(1).default(0.8),
  episodeIds: z.array(z.string().min(1)).default([]),
  resolved: z.boolean().optional(),
  updatedAt: z.string().datetime(),
  /** Optional context in which this item applies (allows situational coexistence). */
  situationalScope: z.string().min(1).optional(),
  /** True when a newer owner statement/consolidation superseded this item (W02). */
  superseded: z.boolean().optional(),
  supersededBy: z.string().min(1).optional(),
  validFrom: z.string().datetime().optional(),
  validUntil: z.string().datetime().optional(),
  lastMentionedAt: z.string().datetime().optional(),
  mentionCount: z.number().int().nonnegative().optional(),
  /** FadeMem semantic salience in [0, 1]. */
  salience: z.number().min(0).max(1).optional(),
  /** FadeMem differential half-life in days (milestone ~180d vs trivia ~21d, W08). */
  decayHalfLifeDays: z.number().positive().optional(),
});
export type MentalSlotItem = z.infer<typeof MentalSlotItemSchema>;

export const MentalStateSlotRecordSchema = z.object({
  id: z.number().int().positive(),
  slotKey: z.string().min(1),
  family: MentalSlotFamilySchema,
  format: MentalSlotFormatSchema,
  summaryText: z.string(),
  items: z.array(MentalSlotItemSchema),
  epistemicKind: EpistemicKindSchema,
  confidence: z.number().min(0).max(1),
  evidenceSessionCount: z.number().int().nonnegative(),
  modeAffinity: MemoryModeAffinitySchema,
  characterId: z.string().min(1).default('neeko'),
  visibilityScope: z.string().min(1).default('private:neeko'),
  triggerCues: z.array(z.string().min(1)).max(24).default([]),
  provenanceEpisodeIds: z.array(z.string().min(1)),
  updatedAt: z.string().datetime(),
});
export type MentalStateSlotRecord = z.infer<typeof MentalStateSlotRecordSchema>;

export const MentalStateSnapshotSchema = z.object({
  characterId: z.string().min(1),
  alreadyInjectedKernel: z.array(z.string()),
  transientMoodDecoupled: z.literal(true),
  slots: z.array(MentalStateSlotRecordSchema),
  generatedAt: z.string().datetime(),
});
export type MentalStateSnapshot = z.infer<typeof MentalStateSnapshotSchema>;

// =============================================================================
// Think-Before-Search IM Mind Reasoner & Contextual Membrane (#68)
// =============================================================================

export const MindSelectionSchema = z.object({
  id: z.number().int().positive(),
  c: z.array(z.number().int().nonnegative()).optional(),
  discretion: MemoryDiscretionSchema.default('explicit_mention'),
});
export type MindSelection = z.infer<typeof MindSelectionSchema>;

export const MindReasonerOutputSchema = z.object({
  thinking: z.string().min(1),
  /** Optional tentative response intention (τ): hypothesis to verify, never a historical fact. */
  tentativeIntent: z.string().min(1).max(240).optional(),
  interactionMode: MemoryModeAffinitySchema,
  selectedSlots: z.array(MindSelectionSchema).default([]),
  ftsHints: z.array(z.string().min(1)).max(5).optional(),
  uncertainty: z.enum(['low', 'medium', 'high']).optional(),
  evidenceGaps: z.array(z.string().min(1)).max(5).optional(),
  /** LLM-picked episode IDs from the Top-8 compact FTS candidates (merged & capped at 16). */
  selectedEpisodeIds: z.array(z.string().min(1)).default([]),
});
export type MindReasonerOutput = z.infer<typeof MindReasonerOutputSchema>;

export const MindExplicitMemorySchema = z.object({
  slotKey: z.string().min(1),
  summary: z.string(),
  linkedExcerpts: z.array(z.string()),
  /** Optional epistemic metadata preserved from the source slot for calibrated rendering. */
  epistemicKind: EpistemicKindSchema.optional(),
  confidence: z.number().min(0).max(1).optional(),
  validUntil: z.string().datetime().optional(),
  provenanceEpisodeIds: z.array(z.string().min(1)).max(16).optional(),
});
export type MindExplicitMemory = z.infer<typeof MindExplicitMemorySchema>;

export const MindLinkedEvidenceSchema = z.object({
  episodeId: z.string().min(1),
  slotKey: z.string().min(1).optional(),
  excerpt: z.string(),
});
export type MindLinkedEvidence = z.infer<typeof MindLinkedEvidenceSchema>;

export const MindReasonerStrategySchema = z.enum([
  'fast_first',
  'llm_preferred',
  'fast_only',
]);
export type MindReasonerStrategy = z.infer<typeof MindReasonerStrategySchema>;

export const MindReasonerEngineSchema = z.enum(['fast_clock', 'llm_escalated']);
export type MindReasonerEngine = z.infer<typeof MindReasonerEngineSchema>;

export const MindPersonaGuidanceSchema = z.object({
  interactionMode: MemoryModeAffinitySchema,
  directorNote: z.string().min(1),
  /** Optional tentative response intention; generator must verify against evidence/current request. */
  tentativeIntent: z.string().min(1).max(240).optional(),
  uncertainty: z.enum(['low', 'medium', 'high']).optional(),
  evidenceGaps: z.array(z.string().min(1)).max(5).optional(),
  explicitMemories: z.array(MindExplicitMemorySchema),
  silentInformCues: z.array(z.string()),
  recencyOverrideNote: z.string().optional(),
  dqaExcerpts: z.array(z.string()).optional(),
  selectedEpisodeIds: z.array(z.string().min(1)).max(16).optional(),
  linkedEvidence: z.array(MindLinkedEvidenceSchema).max(16).optional(),
  engine: MindReasonerEngineSchema.optional(),
  latencyMs: z.number().nonnegative().optional(),
  confidence: z.number().min(0).max(1).optional(),
});
export type MindPersonaGuidance = z.infer<typeof MindPersonaGuidanceSchema>;

/**
 * M3.4 — sub-25ms voice hot-path recall micro endpoint contract.
 * Brain forces `fast_only` (0 LLM) and returns a compact <=180-token note for
 * the voice prompt dynamic tail.
 */
export const FastRecallRequestSchema = z.object({
  userText: z.string().min(1).max(4_000),
  recentTurns: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        text: z.string().min(1).max(800),
      }),
    )
    .max(12)
    .optional(),
});
export type FastRecallRequest = z.infer<typeof FastRecallRequestSchema>;

export const FastRecallResponseSchema = z.object({
  hit: z.boolean(),
  note: z.string().max(1_600),
  latencyMs: z.number().nonnegative(),
  confidence: z.number().min(0).max(1).optional(),
  guidance: MindPersonaGuidanceSchema.nullable(),
});
export type FastRecallResponse = z.infer<typeof FastRecallResponseSchema>;

// =============================================================================
// Dual-Clock Speculative Working Self & Pre-Verbal Somatic Priming (#75)
// =============================================================================

export const AnticipatoryTriggerCardSchema = z.object({
  cardId: z.string().min(1),
  slotKey: z.string().min(1),
  title: z.string().min(1),
  situationCues: z.array(z.string().min(1)).max(12),
  timeWindowHours: z
    .object({
      start: z.number().int().min(0).max(23),
      end: z.number().int().min(0).max(23),
    })
    .optional(),
  evidenceSummary: z.string().min(1),
  directorNote: z.string().min(1),
  discretion: MemoryDiscretionSchema,
  somaticHint: z.string().optional(),
  provenanceEpisodeIds: z.array(z.string().min(1)).default([]),
});
export type AnticipatoryTriggerCard = z.infer<typeof AnticipatoryTriggerCardSchema>;

export const PreVerbalSomaticPrimingSchema = z.object({
  emotionalResidue: z.string(),
  topOpenLoop: z.string().nullable(),
  openingPostureHint: z.enum(['relaxed', 'attentive', 'pout_avoid', 'warm_lean']),
  openingExpressionHint: z.string().min(1),
  foleyCueHint: z.string().optional(),
  generatedAt: z.string().datetime(),
});
export type PreVerbalSomaticPriming = z.infer<typeof PreVerbalSomaticPrimingSchema>;

/**
 * Pure semantic embodied-habit bias compiled from durable memory slots
 * (no 3D/DOM dependencies). Every dimension is hard-clamped to [-1, 1].
 */
export const SOMATIC_BIAS_DIMENSIONS = [
  'gazeDwellBias',
  'closenessBias',
  'blushSensitivity',
  'smileBaseline',
  'gestureTempoBias',
  'voiceSoftnessBias',
] as const;
export type SomaticBiasDimension = (typeof SOMATIC_BIAS_DIMENSIONS)[number];

export const SomaticBiasProfileSchema = z.object({
  gazeDwellBias: z.number().min(-1).max(1),
  closenessBias: z.number().min(-1).max(1),
  blushSensitivity: z.number().min(-1).max(1),
  smileBaseline: z.number().min(-1).max(1),
  gestureTempoBias: z.number().min(-1).max(1),
  voiceSoftnessBias: z.number().min(-1).max(1),
});
export type SomaticBiasProfile = z.infer<typeof SomaticBiasProfileSchema>;

export const DEFAULT_SOMATIC_BIAS_PROFILE: SomaticBiasProfile = {
  gazeDwellBias: 0,
  closenessBias: 0,
  blushSensitivity: 0,
  smileBaseline: 0,
  gestureTempoBias: 0,
  voiceSoftnessBias: 0,
};

/** Clamp a partial/raw bias profile into the physical [-1, 1] envelope. */
export function clampSomaticBiasProfile(
  input: Partial<Record<SomaticBiasDimension, number>>,
): SomaticBiasProfile {
  const clamp = (value: number | undefined): number => {
    if (value === undefined || !Number.isFinite(value)) return 0;
    return Math.round(Math.max(-1, Math.min(1, value)) * 1000) / 1000;
  };
  return {
    gazeDwellBias: clamp(input.gazeDwellBias),
    closenessBias: clamp(input.closenessBias),
    blushSensitivity: clamp(input.blushSensitivity),
    smileBaseline: clamp(input.smileBaseline),
    gestureTempoBias: clamp(input.gestureTempoBias),
    voiceSoftnessBias: clamp(input.voiceSoftnessBias),
  };
}
