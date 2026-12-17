import { SpanKind, SpanStatusCode, type Tracer } from '@opentelemetry/api';
import {
  MAX_LINKED_EVIDENCE,
  detectInteractionMode,
  runImMindReasoner as runImMindReasonerCore,
  type LlmAdapter,
  type MemoryTraceSink,
  type RecallTrace,
} from '@neeko/memory';
import type {
  MemoryModeAffinity,
  MindPersonaGuidance,
  MindReasonerStrategy,
  ReasoningModelProvider,
  ReasoningStructuredRequest,
  ReasoningStructuredResponse,
} from '@neeko/protocol';
import { ATTR, hashContent, serializeAndTruncate, shouldCaptureContent, SPAN_NAMES } from '@neeko/telemetry';
import type { BrainStore, ConversationTurn } from './brain-store.js';

export { MAX_LINKED_EVIDENCE, detectInteractionMode };

export interface RunImMindReasonerOptions {
  readonly brainStore: BrainStore;
  readonly reasoningProvider: ReasoningModelProvider;
  readonly userText: string;
  readonly recentTurns: readonly ConversationTurn[];
  readonly dailyBudgetExhausted?: boolean;
  readonly timeoutMs?: number;
  readonly tracer?: Tracer;
  readonly signal?: AbortSignal;
  readonly characterId?: string;
  readonly strategy?: MindReasonerStrategy;
  readonly fastConfidenceThreshold?: number;
  readonly allowedVisibilityScopes?: readonly string[];
  readonly excludeEpisodeIds?: readonly string[];
  /** Optional ISO-8601 causal cutoff: excludes future episodes and future slot items. */
  readonly asOfIso?: string;
  readonly traceSink?: MemoryTraceSink;
  readonly turnIndex?: number;
}

export function wrapReasoningProviderWithTracing(
  provider: ReasoningModelProvider,
  tracer: Tracer,
  stage: 'mind_reasoner' | 'dreaming',
): LlmAdapter {
  return {
    providerId: provider.providerId,
    ...(provider.modelId ? { modelId: provider.modelId } : {}),
    async generateStructured<TOutput>(
      request: ReasoningStructuredRequest<TOutput>,
    ): Promise<ReasoningStructuredResponse<TOutput>> {
      const systemPrompt = request.systemPrompt;
      const userPrompt = request.messages.map((m) => m.content).join('\n');
      const invokeLlm = () => provider.generateStructured(request);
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
              'neeko.brain.stage': stage,
            },
          },
          async (span) => {
            started = true;
            try {
              if (shouldCaptureContent()) {
                const { serialized } = serializeAndTruncate({ systemPrompt, userPrompt });
                span.setAttribute(ATTR.NEEKO_PROMPT_CONTENT, serialized);
              }
              const res = await invokeLlm();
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
        return invokeLlm();
      }
    },
  };
}

export async function runImMindReasoner(
  options: RunImMindReasonerOptions,
): Promise<MindPersonaGuidance | null> {
  const { tracer, reasoningProvider, ...rest } = options;
  const llmAdapter = tracer
    ? wrapReasoningProviderWithTracing(reasoningProvider, tracer, 'mind_reasoner')
    : reasoningProvider;
  const userTraceSink = options.traceSink;
  const recallTraceHolder: { value: RecallTrace | null } = { value: null };
  const readRecallTrace = (): RecallTrace | null => recallTraceHolder.value;
  const traceSink: MemoryTraceSink = {
    ...(userTraceSink ?? {}),
    onRecallTrace: (trace) => {
      recallTraceHolder.value = trace;
      userTraceSink?.onRecallTrace?.(trace);
    },
  };
  const run = () =>
    runImMindReasonerCore({
      ...rest,
      brainStore: options.brainStore,
      llmAdapter,
      traceSink,
    });

  if (!tracer) {
    return run();
  }

  const characterId = options.characterId ?? 'neeko';
  const interactionModeFallback: MemoryModeAffinity =
    detectInteractionMode(options.userText, options.recentTurns);
  const startMs = performance.now();
  return tracer.startActiveSpan(
    SPAN_NAMES.MEMORY_RETRIEVE,
    {
      kind: SpanKind.INTERNAL,
      attributes: {
        [ATTR.NEEKO_CHARACTER_ID]: characterId,
      },
    },
    async (span) => {
      try {
        const result = await run();
        const recallTrace = readRecallTrace();
        if (result) {
          span.setAttribute('neeko.memory.engine', result.engine ?? 'fast_clock');
          span.setAttribute('neeko.memory.latency_ms', result.latencyMs ?? 0);
          span.setAttribute('neeko.memory.confidence', result.confidence ?? 0);
          span.setAttribute('neeko.memory.interaction_mode', result.interactionMode);
          span.setAttribute('neeko.memory.slots_selected', result.explicitMemories.length);
          span.setAttribute(
            'neeko.memory.evidence_count',
            result.explicitMemories.reduce((acc, m) => acc + m.linkedExcerpts.length, 0) +
              (result.dqaExcerpts?.length ?? 0),
          );
        } else {
          span.setAttribute('neeko.memory.engine', 'fast_clock');
          span.setAttribute('neeko.memory.latency_ms', performance.now() - startMs);
          span.setAttribute('neeko.memory.confidence', 0);
          span.setAttribute('neeko.memory.slots_selected', 0);
          span.setAttribute('neeko.memory.evidence_count', 0);
          span.setAttribute('neeko.memory.interaction_mode', interactionModeFallback);
        }
        if (recallTrace) {
          if (
            typeof recallTrace.fastConfidence === 'number' &&
            Number.isFinite(recallTrace.fastConfidence)
          ) {
            span.setAttribute('neeko.memory.fast_confidence', recallTrace.fastConfidence);
          }
          span.setAttribute(
            'neeko.memory.escalated',
            recallTrace.escalatedToLlm || result?.engine === 'llm_escalated',
          );
          if (recallTrace.escalationReason) {
            span.setAttribute('neeko.memory.escalation_reason', recallTrace.escalationReason);
          }
          if (typeof recallTrace.escalationBenefit === 'number') {
            span.setAttribute('neeko.memory.escalation_benefit', recallTrace.escalationBenefit);
          }
        } else if (result) {
          span.setAttribute(
            'neeko.memory.escalated',
            result.engine === 'llm_escalated',
          );
        }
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
