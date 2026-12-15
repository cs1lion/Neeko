import type {
  Clock,
  EpistemicKind,
  EpisodeModality,
  EpisodeOrigin,
  EpisodeRecord,
  EpisodeRole,
  MemoryModeAffinity,
  MentalSlotFamily,
  MentalSlotFormat,
  MentalSlotItem,
  MentalStateSlotRecord,
  MentalStateSnapshot,
  MindReasonerStrategy,
  ReasoningStructuredRequest,
  ReasoningStructuredResponse,
  ReasoningToolRequest,
  ReasoningToolResponse,
} from '@neeko/protocol';
import type {
  ApplyLiveDeltaInput,
  ApplyLiveDeltaResult,
  CompileWorkingSelfInput,
  ConsolidateInput,
  ConsolidateResult,
  IngestEpisodeInput,
  RecallInput,
  RecallResult,
  RecordMentionInput,
  RecordMentionResult,
  WorkingSelfBundle,
} from './schemas.js';

export type { Clock } from '@neeko/protocol';

// =============================================================================
// MemoryRepository — pure subset of BrainStore memory tables
// =============================================================================

export interface AppendEpisodeInput {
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

export interface EpisodeQueryOptions {
  readonly limit?: number;
  readonly excludeTainted?: boolean;
  readonly excludeExternalUntrusted?: boolean;
  readonly characterId?: string;
  readonly allowedVisibilityScopes?: readonly string[];
  /** Optional ISO-8601 causal cutoff (`created_at <= asOfIso`) for replay/evaluation. */
  readonly asOfIso?: string;
}

export interface UserNoteFtsHit {
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
  readonly tags: string[];
}

export interface UpsertMentalStateSlotInput {
  readonly slotKey: string;
  readonly family?: MentalSlotFamily;
  readonly format?: MentalSlotFormat;
  readonly summaryText: string;
  readonly items?: readonly MentalSlotItem[];
  readonly epistemicKind?: EpistemicKind;
  readonly confidence?: number;
  readonly evidenceSessionCount?: number;
  readonly modeAffinity?: MemoryModeAffinity;
  readonly characterId?: string;
  readonly visibilityScope?: string;
  readonly triggerCues?: readonly string[];
  readonly provenanceEpisodeIds?: readonly string[];
  readonly updatedAt?: string;
}

/**
 * Port 1 — pure memory persistence surface. Structurally compatible with the
 * memory subset of `BrainStore` so the Brain adapter stays a thin bridge.
 * `system_state` is used by this port as the `memory_meta` key/value store.
 */
export interface MemoryRepository {
  appendEpisode(input: AppendEpisodeInput): EpisodeRecord;
  listEpisodesAfterSeq(afterSeq: number, options?: EpisodeQueryOptions): EpisodeRecord[];
  getEpisodesByIds(
    ids: readonly string[],
    options?: Pick<
      EpisodeQueryOptions,
      | 'excludeTainted'
      | 'excludeExternalUntrusted'
      | 'characterId'
      | 'allowedVisibilityScopes'
      | 'asOfIso'
    >,
  ): EpisodeRecord[];
  searchEpisodesFts(
    query: string,
    limit?: number,
    options?: Omit<EpisodeQueryOptions, 'limit'>,
  ): EpisodeRecord[];
  syncUserNoteFts(note: {
    readonly slug: string;
    readonly title: string;
    readonly summary: string;
    readonly tags: readonly string[];
    readonly content: string;
    readonly updatedAt?: string;
  }): void;
  deleteUserNoteFts(slug: string): void;
  searchUserNotesFts(query: string, limit?: number): UserNoteFtsHit[];
  upsertMentalStateSlot(input: UpsertMentalStateSlotInput): MentalStateSlotRecord;
  listMentalStateSlots(
    characterId?: string,
    options?: { readonly allowedVisibilityScopes?: readonly string[] },
  ): MentalStateSlotRecord[];
  getMentalStateSlotById(slotId: number): MentalStateSlotRecord | null;
  getMentalStateSnapshot(
    characterId?: string,
    options?: { readonly allowedVisibilityScopes?: readonly string[] },
  ): MentalStateSnapshot;
  decayHypothesisConfidenceBySlot(
    slotId: number,
    nextConfidence?: number,
  ): MentalStateSlotRecord | null;
  getMentalSlotsRevision?(): number;
  getSystemState<T>(key: string): T | null;
  setSystemState(key: string, value: unknown): void;
  deleteSystemState(key: string): void;
}

// =============================================================================
// DomainLexicon — injected domain regexes/cues (Neeko preset lives in presets/)
// =============================================================================

export interface SituationalBridgeRule {
  readonly axis: string;
  readonly pattern: RegExp;
  readonly slotKeys: readonly string[];
  readonly boost: number;
  readonly preferUnresolvedItems?: boolean;
  readonly excludeInWorkMode?: boolean;
}

export interface SituationalScopeRule {
  readonly scope: string;
  readonly pattern: RegExp;
}

export interface DomainLexicon {
  readonly id?: string;
  readonly workModeRegex?: RegExp;
  readonly fatigueOrPostponeRegex?: RegExp;
  readonly distressOrSupportRegex?: RegExp;
  readonly giftOrKeepsakeRegex?: RegExp;
  readonly historyOrRelationshipRegex?: RegExp;
  readonly worldRuleRegex?: RegExp;
  readonly roleConsistencyRegex?: RegExp;
  readonly bareGreetingRegex?: RegExp;
  readonly resolutionCueRegex?: RegExp;
  readonly privateCompanionSlots?: ReadonlySet<string>;
  readonly situationalBridges?: readonly SituationalBridgeRule[];
  readonly recencyCorrectionPatterns?: readonly RegExp[];
  readonly workingSelfCues?: Readonly<Record<string, readonly string[]>>;
  readonly preferenceReversalCueRegex?: RegExp;
  readonly preferenceStatementRegex?: RegExp;
  readonly preferenceNegationRegex?: RegExp;
  readonly preferenceExtractionRegex?: RegExp;
  readonly commitmentCueRegex?: RegExp;
  readonly commitmentExtractionRegex?: RegExp;
  readonly situationalScopeRules?: readonly SituationalScopeRule[];
  readonly preferenceSynonyms?: readonly (readonly string[])[];
  readonly liveDeltaPreferenceCues?: readonly string[];
  readonly liveDeltaOpenLoopCues?: readonly string[];
  readonly milestoneKeywordsRegex?: RegExp;
  readonly milestoneSlotKeys?: readonly string[];
}

// =============================================================================
// LlmAdapter — provider-agnostic structured generation port (zero vendor SDKs)
// =============================================================================

export interface LlmAdapter {
  readonly providerId: string;
  /** Optional model identifier surfaced on OTel `gen_ai.chat` spans. */
  readonly modelId?: string;
  generateStructured<TOutput>(
    request: ReasoningStructuredRequest<TOutput>,
  ): Promise<ReasoningStructuredResponse<TOutput>>;
  generateWithTools?(
    request: ReasoningToolRequest,
  ): Promise<ReasoningToolResponse>;
}

// =============================================================================
// MemoryTraceSink — structured observability port (no OTel dependency here)
// =============================================================================

export interface ProvenanceAuditRecord {
  readonly slotKey: string;
  readonly reason: 'missing_or_invalid_provenance';
  readonly providedProvenanceEpisodeIds: readonly string[];
  readonly timestamp: string;
  readonly summaryPreview?: string;
}

export interface RecallTrace {
  readonly strategy: MindReasonerStrategy;
  readonly engine: 'fast_clock' | 'llm_escalated';
  readonly interactionMode: MemoryModeAffinity;
  readonly confidence: number;
  /** Fast-clock confidence before any LLM escalation (for threshold calibration). */
  readonly fastConfidence?: number;
  readonly latencyMs: number;
  readonly visibleSlotCount: number;
  readonly ftsHitCount: number;
  readonly selectedSlotIds: readonly number[];
  readonly escalatedToLlm: boolean;
  readonly escalationReason?: string;
  /** Pure numeric outcome signal for offline telemetry calibration: +1 improved, 0 neutral, -1 fallback/error. */
  readonly escalationBenefit?: -1 | 0 | 1;
  readonly ftsCandidateIds?: readonly string[];
  readonly selectedEpisodeIds?: readonly string[];
  readonly linkedEvidenceCount?: number;
}

export interface DreamingTrace {
  readonly diaryDate?: string;
  readonly stage?: 'consolidate' | 'provenance_rejected';
  readonly digestedCount: number;
  readonly batchesExecuted: number;
  readonly updatedSlotKeys: readonly string[];
  readonly updatedNoteSlugs: readonly string[];
  readonly rejectedSlotUpdates: readonly ProvenanceAuditRecord[];
  readonly latencyMs?: number;
}

export interface LiveDeltaTrace {
  readonly applied: boolean;
  readonly updatedSlotKeys: readonly string[];
  readonly supersededItemCount: number;
  readonly resolvedOpenLoopCount: number;
  readonly addedOpenLoopCount: number;
  readonly latencyMs: number;
}

export interface MemoryUpdatedEvent {
  readonly kind: 'memory.updated';
  readonly reason: 'live_delta' | 'consolidate' | 'record_mention';
  readonly timestamp: string;
  readonly updatedSlotKeys: readonly string[];
}

export interface MemoryTraceSink {
  onRecallTrace?(trace: RecallTrace): void;
  onDreamingTrace?(trace: DreamingTrace): void;
  onLiveDeltaTrace?(trace: LiveDeltaTrace): void;
  onMemoryUpdated?(event: MemoryUpdatedEvent): void;
}

// =============================================================================
// MemoryEngine — six-method pure memory core
// =============================================================================

export interface MemoryEngine {
  ingestEpisode(input: IngestEpisodeInput): EpisodeRecord;
  recall(input: RecallInput): Promise<RecallResult>;
  recordMention(input: RecordMentionInput): RecordMentionResult;
  applyLiveDelta(input: ApplyLiveDeltaInput): ApplyLiveDeltaResult;
  consolidate(input: ConsolidateInput): Promise<ConsolidateResult>;
  compileWorkingSelf(input: CompileWorkingSelfInput): WorkingSelfBundle;
}

export type {
  ApplyLiveDeltaInput,
  ApplyLiveDeltaResult,
  CompileWorkingSelfInput,
  ConsolidateInput,
  ConsolidateResult,
  IngestEpisodeInput,
  RecallInput,
  RecallResult,
  RecordMentionInput,
  RecordMentionResult,
  WorkingSelfBundle,
};
