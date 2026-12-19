export const MEMORY_PACKAGE_VERSION = '0.1.0' as const;

import {
  createInitialEmotionState,
  type Clock,
  type EpisodeRecord,
  type MindReasonerStrategy,
} from '@neeko/protocol';
import { runChunkedDreamingV2 } from './engine/dreaming-v2.js';
import { applyLiveDeltaCore, recordMentionCore } from './engine/live-delta.js';
import { recallWithMindReasoner } from './engine/mind-reasoner.js';
import { compileSpeculativeWorkingSelf } from './engine/working-self.js';
import type {
  DomainLexicon,
  LlmAdapter,
  MemoryEngine,
  MemoryRepository,
  MemoryTraceSink,
} from './contracts/ports.js';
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
} from './contracts/schemas.js';
import type { FileMemoryStore } from './memory-store.js';

export * from './atomic-fs.js';
export * from './frontmatter.js';
export * from './schemas.js';
export * from './memory-store.js';
export * from './dreaming.js';
export * from './contracts/ports.js';
export * from './contracts/schemas.js';
export * from './storage/sqlite-compat.js';
export * from './storage/fts-tokenizer.js';
export * from './storage/sqlite-repo.js';
export * from './storage/migrate-from-brain.js';
export * from './engine/fast-clock.js';
export * from './engine/evidence.js';
export * from './engine/context-budget.js';
export * from './engine/working-self.js';
export * from './engine/self-awareness.js';
export * from './engine/open-loop.js';
export * from './engine/live-delta.js';
export * from './engine/dreaming-v2.js';
export {
  MAX_LINKED_EVIDENCE as MIND_REASONER_MAX_LINKED_EVIDENCE,
  DEFAULT_MIND_REASONER_TIMEOUT_MS,
  DEFAULT_FAST_CONFIDENCE_THRESHOLD,
  TOP_LLM_CANDIDATE_EPISODES,
  evaluateMindEscalationGate,
  recallWithMindReasoner,
  runDualClockRecall,
  runImMindReasoner,
  type MindEscalationDecision,
  type RunImMindReasonerOptions,
} from './engine/mind-reasoner.js';
export {
  NEEKO_DOMAIN_LEXICON,
  resolveLexicon,
} from './presets/neeko-lexicon.js';

export interface MemoryEngineOptions {
  readonly repository: MemoryRepository;
  readonly memoryStore?: FileMemoryStore;
  readonly lexicon?: DomainLexicon;
  readonly llmAdapter?: LlmAdapter;
  readonly llm?: LlmAdapter;
  /** Legacy alias accepted for ReasoningModelProvider callers. */
  readonly reasoningProvider?: LlmAdapter;
  /**
   * Optional per-role LLM adapters. `mindLlmAdapter` serves online recall
   * reasoning; `dreamingLlmAdapter` serves offline consolidation. Both fall
   * back to `llmAdapter` / `llm` / `reasoningProvider` when omitted.
   */
  readonly mindLlmAdapter?: LlmAdapter;
  readonly dreamingLlmAdapter?: LlmAdapter;
  readonly traceSink?: MemoryTraceSink;
  readonly clock?: Clock;
  readonly characterId?: string;
  readonly defaultStrategy?: MindReasonerStrategy;
  readonly fastConfidenceThreshold?: number;
  readonly visibilityScope?: string;
}

/**
 * Public 6-method MemoryEngine factory (M3.1/M3.3):
 * ingestEpisode / recall / recordMention / applyLiveDelta / consolidate / compileWorkingSelf.
 * All persistence, LLM, lexicon, tracing and time access goes through the 5 injected ports.
 */
export function createMemoryEngine(options: MemoryEngineOptions): MemoryEngine {
  const { repository } = options;
  const characterId = options.characterId ?? 'neeko';
  const baseLlmAdapter = options.llmAdapter ?? options.llm ?? options.reasoningProvider;
  const mindLlmAdapter = options.mindLlmAdapter ?? baseLlmAdapter;
  const dreamingLlmAdapter = options.dreamingLlmAdapter ?? baseLlmAdapter;

  return {
    ingestEpisode(input: IngestEpisodeInput): EpisodeRecord {
      return repository.appendEpisode(input);
    },

    async recall(input: RecallInput): Promise<RecallResult> {
      const turnIndex = input.turnIndex ?? input.turn;
      return recallWithMindReasoner({
        repository,
        characterId: input.characterId ?? characterId,
        ...(options.lexicon ? { lexicon: options.lexicon } : {}),
        ...(mindLlmAdapter ? { llmAdapter: mindLlmAdapter } : {}),
        ...(options.traceSink ? { traceSink: options.traceSink } : {}),
        ...(options.clock ? { clock: options.clock } : {}),
        ...input,
        ...(turnIndex !== undefined ? { turnIndex } : {}),
        strategy: input.strategy ?? options.defaultStrategy ?? 'fast_first',
        ...(input.fastConfidenceThreshold !== undefined
          ? { fastConfidenceThreshold: input.fastConfidenceThreshold }
          : options.fastConfidenceThreshold !== undefined
            ? { fastConfidenceThreshold: options.fastConfidenceThreshold }
            : {}),
      });
    },

    recordMention(input: RecordMentionInput): RecordMentionResult {
      const turnIndex = input.turnIndex ?? input.turn;
      return recordMentionCore({
        repository,
        ...(options.lexicon ? { lexicon: options.lexicon } : {}),
        ...(options.clock ? { clock: options.clock } : {}),
        characterId: input.characterId ?? characterId,
        ...input,
        ...(turnIndex !== undefined ? { turnIndex } : {}),
      });
    },

    applyLiveDelta(input: ApplyLiveDeltaInput): ApplyLiveDeltaResult {
      const turnIndex = input.turnIndex ?? input.turn;
      return applyLiveDeltaCore({
        repository,
        ...(options.lexicon ? { lexicon: options.lexicon } : {}),
        ...(options.clock ? { clock: options.clock } : {}),
        ...(options.traceSink ? { traceSink: options.traceSink } : {}),
        characterId: input.characterId ?? characterId,
        ...(options.visibilityScope ? { visibilityScope: options.visibilityScope } : {}),
        ...input,
        ...(turnIndex !== undefined ? { turnIndex } : {}),
      });
    },

    async consolidate(input: ConsolidateInput = {}): Promise<ConsolidateResult> {
      return runChunkedDreamingV2({
        repository,
        memoryStore: input.memoryStore ?? options.memoryStore,
        ...(options.lexicon ? { lexicon: options.lexicon } : {}),
        ...(dreamingLlmAdapter ? { llmAdapter: dreamingLlmAdapter } : {}),
        ...(options.clock ? { clock: options.clock } : {}),
        traceSink: input.traceSink ?? options.traceSink,
        characterId: input.characterId ?? characterId,
        ...input,
      });
    },

    compileWorkingSelf(input: CompileWorkingSelfInput = {}): WorkingSelfBundle {
      const nowIso = input.nowIso ?? options.clock?.nowIso() ?? new Date().toISOString();
      const turnIndex = input.turnIndex ?? input.turn;
      return compileSpeculativeWorkingSelf({
        repository,
        ...(options.lexicon ? { lexicon: options.lexicon } : {}),
        ...(options.clock ? { clock: options.clock } : {}),
        characterId: input.characterId ?? characterId,
        moodState: input.moodState ?? createInitialEmotionState(nowIso),
        ...input,
        ...(turnIndex !== undefined ? { turnIndex } : {}),
      });
    },
  };
}
