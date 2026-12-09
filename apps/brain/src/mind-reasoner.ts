import { SpanKind, SpanStatusCode, type Tracer } from '@opentelemetry/api';
import {
  MindReasonerOutputSchema,
  type EpisodeRecord,
  type MemoryDiscretion,
  type MemoryModeAffinity,
  type MentalStateSlotRecord,
  type MindExplicitMemory,
  type MindPersonaGuidance,
  type MindReasonerOutput,
  type MindReasonerStrategy,
  type MindSelection,
  type ReasoningModelProvider,
} from '@neeko/protocol';
import { ATTR, hashContent, serializeAndTruncate, shouldCaptureContent, SPAN_NAMES } from '@neeko/telemetry';
import type { BrainStore, ConversationTurn } from './brain-store.js';
import {
  MAX_LINKED_EVIDENCE,
  PRIVATE_COMPANION_SLOTS,
  detectInteractionMode,
  enforceContextualMembrane,
  formatEpisodeSnippet,
  queryFastMindEngine,
  slotExplicitlyReferencedInText,
} from './fast-mind-engine.js';
import { detectRecencyCorrection } from './memory-context.js';

export { MAX_LINKED_EVIDENCE, detectInteractionMode };

const DEFAULT_MIND_REASONER_TIMEOUT_MS = 4_000;
const DEFAULT_FAST_CONFIDENCE_THRESHOLD = 0.72;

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
}

async function runImMindReasonerInner(
  options: RunImMindReasonerOptions,
): Promise<MindPersonaGuidance | null> {
  if (options.signal?.aborted) {
    return null;
  }

  const startMs = performance.now();
  const characterId = options.characterId ?? 'neeko';
  const strategy: MindReasonerStrategy = options.strategy ?? 'fast_first';
  const threshold = options.fastConfidenceThreshold ?? DEFAULT_FAST_CONFIDENCE_THRESHOLD;

  const fastResult = queryFastMindEngine({
    brainStore: options.brainStore,
    userText: options.userText,
    recentTurns: options.recentTurns,
    characterId,
    ...(options.allowedVisibilityScopes
      ? { allowedVisibilityScopes: options.allowedVisibilityScopes }
      : {}),
    ...(options.excludeEpisodeIds ? { excludeEpisodeIds: options.excludeEpisodeIds } : {}),
  });

  if (!fastResult.guidance) {
    return null;
  }

  const canCallLlm =
    options.reasoningProvider.providerId !== 'stub-deterministic-reasoning' &&
    options.dailyBudgetExhausted !== true;

  const useFastDirect =
    strategy === 'fast_only' ||
    !canCallLlm ||
    (strategy === 'fast_first' && fastResult.confidence >= threshold);

  if (useFastDirect) {
    return fastResult.guidance;
  }

  const snapshot = options.brainStore.getMentalStateSnapshot(
    characterId,
    options.allowedVisibilityScopes
      ? { allowedVisibilityScopes: options.allowedVisibilityScopes }
      : undefined,
  );
  if (snapshot.slots.length === 0) {
    return fastResult.guidance;
  }

  const detectedMode = fastResult.interactionMode;
  const slotById = new Map<number, MentalStateSlotRecord>(
    snapshot.slots.map((s) => [s.id, s]),
  );

  const slotMenu = snapshot.slots
    .map((s) => {
      const itemsPreview =
        s.items.length > 0
          ? '\n' +
            s.items
              .slice(0, 8)
              .map((it, idx) => `  [${idx}] ${it.text.slice(0, 90)}${it.resolved ? ' (resolved)' : ''}`)
              .join('\n')
          : '';
      return `[id=${s.id}] ${s.slotKey} (${s.epistemicKind}, mode=${s.modeAffinity}): ${s.summaryText.slice(0, 160)}${itemsPreview}`;
    })
    .join('\n');

  const systemPrompt = [
    'You are the Conway Self-Memory Mind Reasoner for Neeko.',
    'THINK BEFORE SEARCH: Do NOT match literal keywords first. Reflect on who Neeko is, who the owner is, and what shared commitments, promises, turning points, or emotional residue are touched by the user message — even with ZERO keyword overlap (e.g., saying "I am tired, maybe write later" touches a prior writing-practice promise).',
    'Set Neeko’s stance in `thinking` (be an authentic caring friend, NOT a sycophant who just agrees).',
    'Select relevant slot IDs in `selectedSlots` (use `c` indices for structured lists). Use discretion="silent_inform" for private emotional/fatigue states during work tasks so Neeko adjusts tone without awkwardly bringing them up.',
    'Optionally output up to 3 short `ftsHints` for post-thinking archive detail lookup.',
  ].join('\n\n');

  const recentText = options.recentTurns
    .slice(-6)
    .map((t) => `${t.role === 'user' ? '主人' : 'Neeko'}: ${t.content}`)
    .join('\n');

  const timeoutSignal = AbortSignal.timeout(
    options.timeoutMs ?? DEFAULT_MIND_REASONER_TIMEOUT_MS,
  );
  const combinedSignal = options.signal
    ? AbortSignal.any([timeoutSignal, options.signal])
    : timeoutSignal;

  const userPrompt = [
    `Detected Mode: ${detectedMode}`,
    `Mental State Slots:\n${slotMenu}`,
    recentText ? `Recent Dialogue:\n${recentText}` : '',
    `Current Owner Message:\n${options.userText}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const invokeLlm = async () =>
    options.reasoningProvider.generateStructured({
      systemPrompt,
      messages: [
        {
          role: 'user',
          content: userPrompt,
        },
      ],
      outputSchema: MindReasonerOutputSchema,
      temperature: 0.2,
      signal: combinedSignal,
    });

  let reasonerOutput: MindReasonerOutput | null = null;
  try {
    if (options.tracer) {
      reasonerOutput = await options.tracer.startActiveSpan(
        SPAN_NAMES.GEN_AI_CHAT,
        {
          kind: SpanKind.CLIENT,
          attributes: {
            [ATTR.GEN_AI_SYSTEM]: options.reasoningProvider.providerId,
            [ATTR.NEEKO_PROMPT_HASH]: hashContent(systemPrompt),
            'neeko.brain.stage': 'mind_reasoner',
          },
        },
        async (span) => {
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
            span.end();
            return res.data;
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
    } else {
      reasonerOutput = (await invokeLlm()).data;
    }
  } catch {
    reasonerOutput = null;
  }

  if (!reasonerOutput) {
    return fastResult.guidance;
  }

  const interactionMode: MemoryModeAffinity =
    detectedMode === 'work' ? 'work' : reasonerOutput.interactionMode;

  const ftsSupplemental: EpisodeRecord[] = [];
  for (const hint of reasonerOutput.ftsHints ?? []) {
    const hits = options.brainStore.searchEpisodesFts(hint, 3, {
      excludeTainted: true,
      excludeExternalUntrusted: true,
      characterId,
      ...(options.allowedVisibilityScopes
        ? { allowedVisibilityScopes: options.allowedVisibilityScopes }
        : {}),
    });
    ftsSupplemental.push(...hits);
  }

  const recencyCorrection = detectRecencyCorrection([
    ...options.recentTurns,
    { role: 'user', content: options.userText },
  ]);

  const silentInformCues: string[] = [];
  const explicitSpecs: Array<{
    readonly slot: MentalStateSlotRecord;
    readonly candidateEpisodeIds: readonly string[];
  }> = [];
  const allCandidateEpisodeIds = new Set<string>();

  for (const sel of reasonerOutput.selectedSlots) {
    const slot = slotById.get(sel.id);
    if (!slot) continue;

    if (recencyCorrection && slot.epistemicKind === 'hypothesis') {
      options.brainStore.decayHypothesisConfidenceBySlot(slot.id, 0.25);
    }

    const finalDiscretion: MemoryDiscretion = enforceContextualMembrane(
      slot,
      sel.discretion,
      interactionMode,
      options.userText,
    );

    if (finalDiscretion === 'retain') {
      continue;
    }

    if (finalDiscretion === 'silent_inform') {
      const cueSummary =
        slot.summaryText.trim() ||
        slot.items
          .slice(0, 2)
          .map((i) => i.text)
          .join('; ');
      if (cueSummary) {
        silentInformCues.push(`[${slot.slotKey}] ${cueSummary.slice(0, 140)}`);
      }
      continue;
    }

    const candidateIds: string[] = [];
    if (sel.c && sel.c.length > 0) {
      for (const idx of sel.c) {
        const item = slot.items[idx];
        if (item && item.episodeIds.length > 0) {
          candidateIds.push(...item.episodeIds);
        }
      }
    }
    if (candidateIds.length === 0) {
      candidateIds.push(...slot.provenanceEpisodeIds);
    }
    const dedupedIds = Array.from(new Set(candidateIds));
    for (const id of dedupedIds) {
      allCandidateEpisodeIds.add(id);
    }
    explicitSpecs.push({ slot, candidateEpisodeIds: dedupedIds });
  }

  if (interactionMode === 'work') {
    for (const slot of snapshot.slots) {
      if (
        PRIVATE_COMPANION_SLOTS.has(slot.slotKey) &&
        slot.summaryText.trim().length > 0 &&
        !slotExplicitlyReferencedInText(options.userText, slot) &&
        !silentInformCues.some((c) => c.startsWith(`[${slot.slotKey}]`))
      ) {
        silentInformCues.push(`[${slot.slotKey}] ${slot.summaryText.slice(0, 140)}`);
      }
    }
  }

  const batchedEpisodes =
    allCandidateEpisodeIds.size > 0
      ? options.brainStore.getEpisodesByIds(Array.from(allCandidateEpisodeIds), {
          excludeTainted: true,
          excludeExternalUntrusted: true,
          ...(options.allowedVisibilityScopes
            ? { allowedVisibilityScopes: options.allowedVisibilityScopes }
            : {}),
        })
      : [];
  const episodeById = new Map(batchedEpisodes.map((ep) => [ep.id, ep]));

  const explicitMemories: MindExplicitMemory[] = [];
  let totalEvidenceCount = 0;

  for (const spec of explicitSpecs) {
    const remainingBudget = Math.max(0, MAX_LINKED_EVIDENCE - totalEvidenceCount);
    const linkedExcerpts: string[] = [];
    const seen = new Set<string>();

    if (remainingBudget > 0) {
      for (const epId of spec.candidateEpisodeIds) {
        if (linkedExcerpts.length >= remainingBudget) break;
        if (seen.has(epId)) continue;
        const ep = episodeById.get(epId);
        if (!ep) continue;
        seen.add(epId);
        const snippet = formatEpisodeSnippet(ep);
        if (snippet) {
          linkedExcerpts.push(snippet);
        }
      }
      for (const ep of ftsSupplemental) {
        if (linkedExcerpts.length >= remainingBudget) break;
        if (seen.has(ep.id)) continue;
        seen.add(ep.id);
        const snippet = formatEpisodeSnippet(ep);
        if (snippet) {
          linkedExcerpts.push(snippet);
        }
      }
    }

    totalEvidenceCount += linkedExcerpts.length;
    const summary =
      spec.slot.summaryText.trim() ||
      spec.slot.items
        .slice(0, 3)
        .map((i) => i.text)
        .join('; ');

    explicitMemories.push({
      slotKey: spec.slot.slotKey,
      summary,
      linkedExcerpts,
    });
  }

  const dqaExcerpts = fastResult.guidance.dqaExcerpts;

  return {
    interactionMode,
    directorNote: reasonerOutput.thinking,
    explicitMemories,
    silentInformCues: silentInformCues.slice(0, 4),
    ...(recencyCorrection ? { recencyOverrideNote: recencyCorrection } : {}),
    ...(dqaExcerpts && dqaExcerpts.length > 0 ? { dqaExcerpts } : {}),
    engine: 'llm_escalated',
    latencyMs: Number((performance.now() - startMs).toFixed(4)),
    confidence: 1,
  };
}

/**
 * Dual-Clock Mind Reasoner (#68 + FastMindEngine):
 * 1) Runs the <1.5ms compiled fast-clock engine first (slots + compiled cues + FTS5 + 1-hop graph).
 * 2) When confidence meets threshold (or `fast_only` / stub / budget-exhausted), returns at 0ms-1.5ms without an LLM roundtrip.
 * 3) Escalates low-confidence complex companion turns to the structured LLM reasoner when available.
 */
export async function runImMindReasoner(
  options: RunImMindReasonerOptions,
): Promise<MindPersonaGuidance | null> {
  if (!options.tracer) {
    return runImMindReasonerInner(options);
  }

  return options.tracer.startActiveSpan(
    SPAN_NAMES.MEMORY_RETRIEVE,
    {
      kind: SpanKind.INTERNAL,
      attributes: {
        [ATTR.NEEKO_CHARACTER_ID]: options.characterId ?? 'neeko',
      },
    },
    async (span) => {
      try {
        const result = await runImMindReasonerInner(options);
        if (result) {
          span.setAttribute('neeko.memory.engine', result.engine ?? 'fast_clock');
          span.setAttribute('neeko.memory.latency_ms', result.latencyMs ?? 0);
          span.setAttribute('neeko.memory.confidence', result.confidence ?? 0);
          span.setAttribute('neeko.memory.slots_selected', result.explicitMemories.length);
          span.setAttribute(
            'neeko.memory.evidence_count',
            result.explicitMemories.reduce((acc, m) => acc + m.linkedExcerpts.length, 0) +
              (result.dqaExcerpts?.length ?? 0),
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
