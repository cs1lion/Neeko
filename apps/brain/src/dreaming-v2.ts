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
  type LlmAdapter,
  type MemoryTraceSink,
  type DreamingEventInput,
} from '@neeko/memory';
import type { Clock, ReasoningModelProvider, ReasoningStructuredRequest, ReasoningStructuredResponse } from '@neeko/protocol';
import { ATTR, hashContent, serializeAndTruncate, shouldCaptureContent, SPAN_NAMES } from '@neeko/telemetry';
import { systemClock } from '@neeko/protocol';
import type { BrainStore } from './brain-store.js';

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

function wrapReasoningProviderWithTracing(
  provider: ReasoningModelProvider,
  tracer: Tracer,
): LlmAdapter {
  return {
    providerId: provider.providerId,
    ...(provider.modelId ? { modelId: provider.modelId } : {}),
    async generateStructured<TOutput>(
      request: ReasoningStructuredRequest<TOutput>,
    ): Promise<ReasoningStructuredResponse<TOutput>> {
      const systemPrompt = request.systemPrompt;
      const userPrompt = request.messages.map((m) => m.content).join('\n');
      const runCall = () => provider.generateStructured(request);
      let started = false;
      try {
        return await tracer.startActiveSpan(
          SPAN_NAMES.GEN_AI_CHAT,
          {
            kind: SpanKind.CLIENT,
            attributes: {
              [ATTR.GEN_AI_SYSTEM]: provider.providerId,
              ...(provider.modelId ? { [ATTR.GEN_AI_REQUEST_MODEL]: provider.modelId } : {}),
              [ATTR.NEEKO_PROMPT_HASH]: hashContent(systemPrompt),
              'neeko.brain.stage': 'dreaming',
            },
          },
          async (span) => {
            started = true;
            try {
              if (shouldCaptureContent()) {
                const { serialized } = serializeAndTruncate({ systemPrompt, userPrompt });
                span.setAttribute(ATTR.NEEKO_PROMPT_CONTENT, serialized);
              }
              const res = await runCall();
              if (res.usage) {
                span.setAttribute(ATTR.GEN_AI_USAGE_INPUT_TOKENS, res.usage.inputTokens);
                span.setAttribute(ATTR.GEN_AI_USAGE_OUTPUT_TOKENS, res.usage.outputTokens);
                if (typeof res.usage.cachedInputTokens === 'number') {
                  span.setAttribute(
                    ATTR.GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS,
                    res.usage.cachedInputTokens,
                  );
                }
              }
              if (shouldCaptureContent()) {
                const { serialized } = serializeAndTruncate(res.data);
                span.setAttribute(ATTR.NEEKO_COMPLETION_CONTENT, serialized);
              }
              return res;
            } catch (err) {
              try {
                span.recordException(err instanceof Error ? err : new Error(String(err)));
                span.setStatus({ code: SpanStatusCode.ERROR });
              } catch {
                // ignore telemetry error
              }
              throw err;
            } finally {
              try {
                span.end();
              } catch {
                // ignore telemetry error
              }
            }
          },
        );
      } catch (err) {
        if (started) throw err;
        return runCall();
      }
    },
  };
}

export async function runChunkedDreamingV2(
  options: RunChunkedDreamingV2Options,
): Promise<ChunkedDreamingV2Result> {
  const { tracer, reasoningProvider, ...rest } = options;
  const llmAdapter = tracer
    ? wrapReasoningProviderWithTracing(reasoningProvider, tracer)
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
