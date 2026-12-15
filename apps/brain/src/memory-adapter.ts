import path from 'node:path';
import {
  NEEKO_DOMAIN_LEXICON,
  SqliteMemoryRepository,
  createMemoryEngine,
  type DomainLexicon,
  type FileMemoryStore,
  type LlmAdapter,
  type MemoryEngine,
  type MemoryRepository,
  type MemoryTraceSink,
  type ReasoningModelProvider,
} from '@neeko/memory';
import { systemClock, type Clock, type MindReasonerStrategy } from '@neeko/protocol';
import type { BrainStore } from './brain-store.js';

export interface BrainMemoryAdapterOptions {
  readonly brainStore: BrainStore;
  readonly memoryStore?: FileMemoryStore;
  readonly lexicon?: DomainLexicon;
  readonly llmAdapter?: LlmAdapter;
  readonly llm?: LlmAdapter;
  readonly reasoningProvider?: ReasoningModelProvider;
  /** Optional role-specific providers; both inherit `reasoningProvider`/`llmAdapter` when omitted. */
  readonly mindLlmAdapter?: LlmAdapter;
  readonly dreamingLlmAdapter?: LlmAdapter;
  readonly mindReasoningProvider?: ReasoningModelProvider;
  readonly dreamingReasoningProvider?: ReasoningModelProvider;
  readonly traceSink?: MemoryTraceSink;
  readonly clock?: Clock;
  readonly characterId?: string;
  readonly defaultStrategy?: MindReasonerStrategy;
  readonly fastConfidenceThreshold?: number;
  readonly visibilityScope?: string;
}

export interface BrainMemoryAdapter {
  readonly engine: MemoryEngine;
  readonly repository: MemoryRepository;
  readonly llmAdapter?: LlmAdapter;
  readonly brainStore: BrainStore;
  readonly memoryStore?: FileMemoryStore;
  readonly clock: Clock;
}

/** Thin structural bridge: BrainStore's memory subset already matches MemoryRepository. */
export function createMemoryRepositoryFromBrainStore(brainStore: BrainStore): MemoryRepository {
  return brainStore;
}

/** Thin structural bridge: ReasoningModelProvider already matches LlmAdapter. */
export function createLlmAdapterFromReasoningProvider(
  provider: ReasoningModelProvider,
): LlmAdapter {
  return provider;
}

/**
 * Thin Neeko Brain adapter (M3.1): injects the memory-only port subset, the
 * Neeko domain lexicon preset, optional FileMemoryStore, and creates the
 * 6-method MemoryEngine without touching GovernedBrain business logic.
 */
export function createBrainMemoryAdapter(options: BrainMemoryAdapterOptions): BrainMemoryAdapter {
  const repository = createMemoryRepositoryFromBrainStore(options.brainStore);
  const llmAdapter =
    options.llmAdapter ??
    options.llm ??
    (options.reasoningProvider
      ? createLlmAdapterFromReasoningProvider(options.reasoningProvider)
      : undefined);
  const mindAdapter =
    options.mindLlmAdapter ??
    (options.mindReasoningProvider
      ? createLlmAdapterFromReasoningProvider(options.mindReasoningProvider)
      : undefined) ??
    llmAdapter;
  const dreamingAdapter =
    options.dreamingLlmAdapter ??
    (options.dreamingReasoningProvider
      ? createLlmAdapterFromReasoningProvider(options.dreamingReasoningProvider)
      : undefined) ??
    llmAdapter;
  const engine = createMemoryEngine({
    repository,
    ...(options.memoryStore ? { memoryStore: options.memoryStore } : {}),
    lexicon: options.lexicon ?? NEEKO_DOMAIN_LEXICON,
    ...(llmAdapter ? { llmAdapter } : {}),
    ...(mindAdapter ? { mindLlmAdapter: mindAdapter } : {}),
    ...(dreamingAdapter ? { dreamingLlmAdapter: dreamingAdapter } : {}),
    ...(options.traceSink ? { traceSink: options.traceSink } : {}),
    clock: options.clock ?? systemClock,
    ...(options.characterId ? { characterId: options.characterId } : {}),
    ...(options.defaultStrategy ? { defaultStrategy: options.defaultStrategy } : {}),
    ...(options.fastConfidenceThreshold !== undefined
      ? { fastConfidenceThreshold: options.fastConfidenceThreshold }
      : {}),
    ...(options.visibilityScope ? { visibilityScope: options.visibilityScope } : {}),
  });
  return {
    engine,
    repository,
    ...(llmAdapter ? { llmAdapter } : {}),
    brainStore: options.brainStore,
    ...(options.memoryStore ? { memoryStore: options.memoryStore } : {}),
    clock: options.clock ?? systemClock,
  };
}

export function createBrainMemoryEngine(options: BrainMemoryAdapterOptions): MemoryEngine {
  return createBrainMemoryAdapter(options).engine;
}

/** Thin class-shaped facade matching DESIGN.md's `NeekoMemoryAdapter` name. */
export class NeekoMemoryAdapter implements BrainMemoryAdapter {
  public readonly engine: MemoryEngine;
  public readonly repository: MemoryRepository;
  public readonly llmAdapter?: LlmAdapter;
  public readonly brainStore: BrainStore;
  public readonly memoryStore?: FileMemoryStore;
  public readonly clock: Clock;

  constructor(options: BrainMemoryAdapterOptions) {
    const adapter = createBrainMemoryAdapter(options);
    this.engine = adapter.engine;
    this.repository = adapter.repository;
    this.llmAdapter = adapter.llmAdapter;
    this.brainStore = adapter.brainStore;
    this.memoryStore = adapter.memoryStore;
    this.clock = adapter.clock;
  }
}

export interface StandaloneMemoryAdapterOptions {
  readonly dataRoot?: string;
  readonly memoryDbPath?: string;
  readonly brainDbPath?: string;
  readonly memoryStore?: FileMemoryStore;
  readonly lexicon?: DomainLexicon;
  readonly llmAdapter?: LlmAdapter;
  readonly llm?: LlmAdapter;
  readonly reasoningProvider?: ReasoningModelProvider;
  readonly mindLlmAdapter?: LlmAdapter;
  readonly dreamingLlmAdapter?: LlmAdapter;
  readonly mindReasoningProvider?: ReasoningModelProvider;
  readonly dreamingReasoningProvider?: ReasoningModelProvider;
  readonly traceSink?: MemoryTraceSink;
  readonly clock?: Clock;
  readonly characterId?: string;
  readonly defaultStrategy?: MindReasonerStrategy;
  readonly autoMigrateFromBrain?: boolean;
}

export interface StandaloneMemoryAdapter {
  readonly repository: SqliteMemoryRepository;
  readonly engine: MemoryEngine;
}

/**
 * Opens the independent `data/memory/memory.sqlite` owned by `@neeko/memory`
 * (with first-start idempotent migration from `brain.sqlite` when present)
 * and wires a standalone 6-method MemoryEngine.
 */
export function createStandaloneMemoryAdapter(
  options: StandaloneMemoryAdapterOptions = {},
): StandaloneMemoryAdapter {
  const clock = options.clock ?? systemClock;
  const repository = options.dataRoot
    ? new SqliteMemoryRepository({
        dataDir: options.dataRoot,
        ...(options.brainDbPath ? { brainDbPath: options.brainDbPath } : {}),
        ...(options.autoMigrateFromBrain !== undefined
          ? { autoMigrateFromBrain: options.autoMigrateFromBrain }
          : {}),
        clock,
      })
    : new SqliteMemoryRepository({
        dbPath: options.memoryDbPath ?? path.resolve('data', 'memory', 'memory.sqlite'),
        ...(options.brainDbPath ? { brainDbPath: options.brainDbPath } : {}),
        ...(options.autoMigrateFromBrain !== undefined
          ? { autoMigrateFromBrain: options.autoMigrateFromBrain }
          : options.brainDbPath
            ? { autoMigrateFromBrain: true }
            : {}),
        clock,
      });
  repository.init();
  const llmAdapter =
    options.llmAdapter ??
    options.llm ??
    (options.reasoningProvider
      ? createLlmAdapterFromReasoningProvider(options.reasoningProvider)
      : undefined);
  const mindAdapter =
    options.mindLlmAdapter ??
    (options.mindReasoningProvider
      ? createLlmAdapterFromReasoningProvider(options.mindReasoningProvider)
      : undefined) ??
    llmAdapter;
  const dreamingAdapter =
    options.dreamingLlmAdapter ??
    (options.dreamingReasoningProvider
      ? createLlmAdapterFromReasoningProvider(options.dreamingReasoningProvider)
      : undefined) ??
    llmAdapter;
  const engine = createMemoryEngine({
    repository,
    ...(options.memoryStore ? { memoryStore: options.memoryStore } : {}),
    lexicon: options.lexicon ?? NEEKO_DOMAIN_LEXICON,
    ...(llmAdapter ? { llmAdapter } : {}),
    ...(mindAdapter ? { mindLlmAdapter: mindAdapter } : {}),
    ...(dreamingAdapter ? { dreamingLlmAdapter: dreamingAdapter } : {}),
    ...(options.traceSink ? { traceSink: options.traceSink } : {}),
    clock,
    ...(options.characterId ? { characterId: options.characterId } : {}),
    ...(options.defaultStrategy ? { defaultStrategy: options.defaultStrategy } : {}),
  });
  return { repository, engine };
}

export { NEEKO_DOMAIN_LEXICON, SqliteMemoryRepository };
export const createStandaloneMemoryEngine = (
  options: StandaloneMemoryAdapterOptions,
): MemoryEngine => createStandaloneMemoryAdapter(options).engine;
