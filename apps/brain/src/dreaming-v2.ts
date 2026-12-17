import { SpanKind, SpanStatusCode, type Tracer } from '@opentelemetry/api';
import {
  DREAMING_V2_BATCH_SIZE,
  DREAMING_V2_BATCH_TIMEOUT_MS,
  DREAMING_V2_BUDGET_RATIO,
  DREAMING_V2_MAX_BATCHES_PER_NIGHT,
  DreamingV2BatchOutputSchema,
  DreamingV2SlotUpdateSchema,
  runChunkedDreamingV2 as runChunkedDreamingV2Core,
  type ChunkedDreamingV2Result,
  type DreamingV2BatchOutput,
  type FileMemoryStore,
  type MemoryTraceSink,
  type DreamingEventInput,
} from '@neeko/memory';
import { systemClock, type Clock, type ReasoningModelProvider } from '@neeko/protocol';
import { SPAN_NAMES } from '@neeko/telemetry';
import type { BrainStore } from './brain-store.js';
import { wrapReasoningProviderWithTracing } from './mind-reasoner.js';

export {
  DREAMING_V2_BATCH_SIZE,
  DREAMING_V2_BATCH_TIMEOUT_MS,
  DREAMING_V2_MAX_BATCHES_PER_NIGHT,
  DREAMING_V2_BUDGET_RATIO,
  DreamingV2SlotUpdateSchema,
  DreamingV2BatchOutputSchema,
  type ChunkedDreamingV2Result,
  type DreamingV2BatchOutput,
};

export interface RunChunkedDreamingV2Options {
  readonly brainStore: BrainStore;
  readonly memoryStore: FileMemoryStore;
  readonly reasoningProvider: ReasoningModelProvider;
  readonly clock?: Clock;
  readonly diaryDate?: string;
  readonly soulExcerpt?: string;
  readonly dailyTokenBudget?: number;
  readonly batchSize?: number;
  readonly batchTimeoutMs?: number;
  readonly maxBatchesPerNight?: number;
  readonly signal?: AbortSignal;
  readonly tracer?: Tracer;
  readonly traceSink?: MemoryTraceSink;
  /** Backwards-compatible fallback events for legacy inbox-only callers. */
  readonly legacyCompletedEvents?: readonly DreamingEventInput[];
}

export async function runChunkedDreamingV2(
  options: RunChunkedDreamingV2Options,
): Promise<ChunkedDreamingV2Result> {
  const { tracer, reasoningProvider, ...rest } = options;
  const llmAdapter = tracer
    ? wrapReasoningProviderWithTracing(reasoningProvider, tracer, 'dreaming')
    : reasoningProvider;
  const run = () =>
    runChunkedDreamingV2Core({
      ...rest,
      brainStore: options.brainStore,
      llmAdapter,
    });

  if (!tracer) {
    return run();
  }

  const clock = options.clock ?? systemClock;
  const diaryDate = options.diaryDate ?? clock.nowIso().slice(0, 10);
  return tracer.startActiveSpan(
    SPAN_NAMES.MEMORY_CONSOLIDATE,
    {
      kind: SpanKind.INTERNAL,
      attributes: {
        'neeko.dreaming.diary_date': diaryDate,
      },
    },
    async (span) => {
      try {
        const result = await run();
        span.setAttribute('neeko.dreaming.candidate_episodes', result.candidateEpisodes);
        span.setAttribute('neeko.dreaming.batches_planned', result.batchesPlanned);
        span.setAttribute('neeko.dreaming.batches_executed', result.batchesExecuted);
        span.setAttribute('neeko.dreaming.digested_count', result.digestedCount);
        span.setAttribute('neeko.dreaming.slots_updated', result.updatedSlotKeys.length);
        span.setAttribute('neeko.dreaming.notes_updated', result.updatedNoteSlugs.length);
        span.setAttribute('neeko.dreaming.compacted_past_messages', result.compactedPastMessages);
        span.end();
        return result;
      } catch (err) {
        try {
          span.recordException(err instanceof Error ? err : new Error(String(err)));
          span.setStatus({ code: SpanStatusCode.ERROR });
        } catch {
          // ignore telemetry error
        }
        span.end();
        throw err;
      }
    },
  );
}
