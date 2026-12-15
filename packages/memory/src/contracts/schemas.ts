import {
  EpisodeRecordSchema,
  EpisodeModalitySchema,
  EpisodeOriginSchema,
  EpisodeRoleSchema,
  MemoryModeAffinitySchema,
  MemoryDiscretionSchema,
  MentalSlotFamilySchema,
  MentalSlotFormatSchema,
  EpistemicKindSchema,
  MentalSlotItemSchema,
  MentalStateSlotRecordSchema,
  MentalStateSnapshotSchema,
  MindPersonaGuidanceSchema,
  MindExplicitMemorySchema,
  MindLinkedEvidenceSchema,
  MindReasonerStrategySchema,
  MindReasonerEngineSchema,
  AnticipatoryTriggerCardSchema,
  PreVerbalSomaticPrimingSchema,
  SomaticBiasProfileSchema,
  SOMATIC_BIAS_DIMENSIONS,
  DEFAULT_SOMATIC_BIAS_PROFILE,
  clampSomaticBiasProfile,
  MENTAL_SLOT_CATALOG,
  type EpisodeRecord,
  type EpistemicKind,
  type EpisodeModality,
  type EpisodeOrigin,
  type EpisodeRole,
  type MemoryModeAffinity,
  type MentalSlotFamily,
  type MentalSlotFormat,
  type MentalSlotItem,
  type MentalStateSlotRecord,
  type MentalStateSnapshot,
  type MindPersonaGuidance,
  type MindExplicitMemory,
  type MindLinkedEvidence,
  type MindReasonerStrategy,
  type MindReasonerEngine,
  type AnticipatoryTriggerCard,
  type PreVerbalSomaticPriming,
  type SomaticBiasProfile,
  type SomaticBiasDimension,
  type EmotionState,
  type ReasoningModelProvider,
} from '@neeko/protocol';
import type { FileMemoryStore } from '../memory-store.js';
import type { DreamingEventInput } from '../schemas.js';
import type {
  DreamingTrace,
  LiveDeltaTrace,
  MemoryUpdatedEvent,
  MemoryTraceSink,
  ProvenanceAuditRecord,
  RecallTrace,
} from './ports.js';

// Re-export protocol memory-v2 schemas so `@neeko/memory` is a complete memory contract surface.
export {
  EpisodeRecordSchema,
  EpisodeModalitySchema,
  EpisodeOriginSchema,
  EpisodeRoleSchema,
  MemoryModeAffinitySchema,
  MemoryDiscretionSchema,
  MentalSlotFamilySchema,
  MentalSlotFormatSchema,
  EpistemicKindSchema,
  MentalSlotItemSchema,
  MentalStateSlotRecordSchema,
  MentalStateSnapshotSchema,
  MindPersonaGuidanceSchema,
  MindExplicitMemorySchema,
  MindLinkedEvidenceSchema,
  MindReasonerStrategySchema,
  MindReasonerEngineSchema,
  AnticipatoryTriggerCardSchema,
  PreVerbalSomaticPrimingSchema,
  SomaticBiasProfileSchema,
  SOMATIC_BIAS_DIMENSIONS,
  DEFAULT_SOMATIC_BIAS_PROFILE,
  clampSomaticBiasProfile,
  MENTAL_SLOT_CATALOG,
};
export type {
  EpisodeRecord,
  EpistemicKind,
  EpisodeModality,
  EpisodeOrigin,
  EpisodeRole,
  MemoryModeAffinity,
  MentalSlotFamily,
  MentalSlotFormat,
  MentalSlotItem,
  MentalStateSlotRecord,
  MentalStateSnapshot,
  MindPersonaGuidance,
  MindExplicitMemory,
  MindLinkedEvidence,
  MindReasonerStrategy,
  MindReasonerEngine,
  AnticipatoryTriggerCard,
  PreVerbalSomaticPriming,
  SomaticBiasProfile,
  SomaticBiasDimension,
  EmotionState,
  ReasoningModelProvider,
};

export interface MemoryConversationTurn {
  readonly id?: string;
  readonly role: 'user' | 'assistant';
  readonly channel?: string;
  readonly content: string;
  readonly createdAt?: string;
}

export interface IngestEpisodeInput {
  readonly id?: string;
  readonly modality: EpisodeModality;
  readonly source: string;
  readonly role: EpisodeRole;
  readonly channel: string;
  readonly summary: string;
  readonly content: string;
  readonly origin: EpisodeOrigin;
  readonly tainted?: boolean;
  readonly modeAffinity?: MemoryModeAffinity;
  readonly characterId?: string;
  readonly visibilityScope?: string;
  readonly sourceEventId?: string | null;
  readonly metadata?: Record<string, unknown>;
  readonly createdAt?: string;
}

export interface LinkedEvidence {
  readonly episodeId: string;
  readonly slotKey?: string;
  readonly excerpt: string;
}

export interface RecallInput {
  readonly userText: string;
  readonly recentTurns?: readonly MemoryConversationTurn[];
  readonly characterId?: string;
  readonly strategy?: MindReasonerStrategy;
  readonly fastConfidenceThreshold?: number;
  readonly dailyBudgetExhausted?: boolean;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly alwaysRunFts?: boolean;
  readonly maxSelectedSlots?: number;
  readonly allowedVisibilityScopes?: readonly string[];
  readonly excludeEpisodeIds?: readonly string[];
  /** Optional ISO-8601 causal cutoff: excludes future episodes and future slot items. */
  readonly asOfIso?: string;
  readonly turnIndex?: number;
  readonly turn?: number;
  readonly moodState?: EmotionState;
}

export interface RecallResult {
  readonly guidance: MindPersonaGuidance | null;
  readonly interactionMode: MemoryModeAffinity;
  readonly confidence: number;
  readonly latencyMs: number;
  readonly visibleSlotCount: number;
  readonly ftsHitCount: number;
  readonly selectedEpisodeIds: readonly string[];
  readonly linkedEvidence: readonly MindLinkedEvidence[];
  readonly trace: RecallTrace;
  /** Convenience top-level mirrors of `guidance` fields for simple callers. */
  readonly directorNote?: string;
  readonly explicitMemories?: readonly MindExplicitMemory[];
  readonly silentInformCues?: readonly string[];
  readonly dqaExcerpts?: readonly string[];
}

export interface RecordMentionInput {
  readonly slotId?: number;
  readonly slotKey?: string;
  readonly itemIndex?: number;
  readonly itemText?: string;
  readonly matchText?: string;
  readonly text?: string;
  readonly userText?: string;
  readonly turnIndex?: number;
  readonly turn?: number;
  readonly mentionedAt?: string;
  readonly characterId?: string;
  readonly cooldownTurns?: number;
  readonly cooldownMinutes?: number;
}

export interface RecordMentionResult {
  readonly updated: boolean;
  readonly cooledDown: boolean;
  readonly slotKey?: string;
  readonly itemIndex?: number;
  readonly mentionCount: number;
  readonly lastMentionedAt?: string;
  readonly cooldownUntilAt?: string;
  readonly effectiveWeightMultiplier: number;
  readonly confidence: number;
  readonly slot?: MentalStateSlotRecord;
}

export interface LiveDeltaSomaticEvent {
  readonly kind: string;
  readonly zone: string;
  readonly count?: number;
  readonly maxEscalationLevel?: number;
  readonly summary: string;
}

export interface ApplyLiveDeltaInput {
  readonly userText?: string;
  readonly text?: string;
  readonly recentTurns?: readonly MemoryConversationTurn[];
  /** Aggregated somatic interactions (room / voice call) for deduplicated `user.somatic_trace` updates. */
  readonly somaticEvents?: readonly LiveDeltaSomaticEvent[];
  readonly episodeId?: string;
  readonly episodeIds?: readonly string[];
  readonly characterId?: string;
  readonly visibilityScope?: string;
  readonly turnIndex?: number;
  readonly turn?: number;
  readonly nowIso?: string;
  readonly moodState?: EmotionState;
  readonly voiceMemoryTokensUsed?: number;
  readonly emitMemoryUpdated?: boolean;
  readonly signal?: AbortSignal;
}

export interface ApplyLiveDeltaResult {
  readonly applied: boolean;
  readonly updatedSlotKeys: readonly string[];
  readonly supersededItemCount: number;
  readonly resolvedOpenLoopCount: number;
  readonly addedOpenLoopCount: number;
  readonly preferenceUpdated: boolean;
  readonly milestoneUpdated?: boolean;
  readonly somaticUpdated?: boolean;
  readonly workingSelf: WorkingSelfBundle;
  readonly memoryUpdatedEvent?: MemoryUpdatedEvent;
  readonly trace: LiveDeltaTrace;
}

export interface WorkingSelfBundle {
  readonly anticipatoryCards: readonly AnticipatoryTriggerCard[];
  readonly somaticPriming: PreVerbalSomaticPriming;
  readonly cardsTokensEst: number;
  readonly somaticBias: SomaticBiasProfile;
  /** Byte-stable deterministic memory prefix for LLM prefix caching (R10). */
  readonly prefixContext: string;
  /** SHA-256 hex digest of `prefixContext`. */
  readonly prefixSha256: string;
}

export interface CompileWorkingSelfInput {
  readonly characterId?: string;
  readonly allowedVisibilityScopes?: readonly string[];
  readonly moodState?: EmotionState;
  readonly voiceMemoryTokensUsed?: number;
  readonly turnIndex?: number;
  readonly turn?: number;
  readonly nowIso?: string;
}

export interface ConsolidateInput {
  readonly memoryStore?: FileMemoryStore;
  readonly diaryDate?: string;
  readonly soulExcerpt?: string;
  readonly dailyTokenBudget?: number;
  readonly batchSize?: number;
  readonly batchTimeoutMs?: number;
  readonly maxBatchesPerNight?: number;
  readonly signal?: AbortSignal;
  readonly legacyCompletedEvents?: readonly DreamingEventInput[];
  readonly characterId?: string;
  readonly traceSink?: MemoryTraceSink;
  readonly turnIndex?: number;
}

export interface ConsolidateResult {
  readonly executed: boolean;
  readonly skipped: boolean;
  readonly diaryDate: string;
  readonly digestedCount: number;
  readonly batchesExecuted: number;
  readonly lastDigestedEpisodeSeq: number;
  readonly updatedNoteSlugs: readonly string[];
  readonly updatedSlotKeys: readonly string[];
  readonly compactedPastMessages: number;
  readonly rejectedSlotUpdates: readonly ProvenanceAuditRecord[];
  readonly rejectedSlotUpdateCount: number;
  readonly candidateEpisodes: number;
  readonly batchesPlanned: number;
  readonly trace: DreamingTrace;
}

export type { MemoryTraceSink, RecallTrace, DreamingTrace, LiveDeltaTrace, MemoryUpdatedEvent, ProvenanceAuditRecord };
