import {
  MindReasonerOutputSchema,
  type EpisodeRecord,
  type MemoryDiscretion,
  type MemoryModeAffinity,
  type MentalStateSlotRecord,
  type MindExplicitMemory,
  type MindLinkedEvidence,
  type MindPersonaGuidance,
  type MindReasonerOutput,
  type MindReasonerStrategy,
  type Clock,
} from '@neeko/protocol';
import type { DomainLexicon, LlmAdapter, MemoryRepository } from '../contracts/ports.js';
import type {
  MemoryConversationTurn,
  MemoryTraceSink,
  RecallResult,
  RecallTrace,
} from '../contracts/schemas.js';
import { resolveLexicon } from '../presets/neeko-lexicon.js';
import {
  MAX_LINKED_EVIDENCE,
  PRIVATE_COMPANION_SLOTS,
  detectInteractionMode,
  enforceContextualMembrane,
  formatEpisodeSnippet,
  queryFastClock,
  slotExplicitlyReferencedInText,
} from './fast-clock.js';
import { detectRecencyCorrection } from './context-budget.js';

export { MAX_LINKED_EVIDENCE, detectInteractionMode, PRIVATE_COMPANION_SLOTS };

export const DEFAULT_MIND_REASONER_TIMEOUT_MS = 4_000;
export const DEFAULT_FAST_CONFIDENCE_THRESHOLD = 0.72;
export const TOP_LLM_CANDIDATE_EPISODES = 8;

export interface RunImMindReasonerOptions {
  readonly repository?: MemoryRepository;
  /** Legacy alias accepted for BrainStore callers. */
  readonly brainStore?: MemoryRepository;
  readonly llmAdapter?: LlmAdapter;
  /** Legacy alias accepted for ReasoningModelProvider callers. */
  readonly reasoningProvider?: LlmAdapter;
  readonly lexicon?: DomainLexicon;
  readonly traceSink?: MemoryTraceSink;
  readonly userText: string;
  readonly recentTurns?: readonly MemoryConversationTurn[];
  readonly dailyBudgetExhausted?: boolean;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly characterId?: string;
  readonly strategy?: MindReasonerStrategy;
  readonly fastConfidenceThreshold?: number;
  readonly allowedVisibilityScopes?: readonly string[];
  readonly excludeEpisodeIds?: readonly string[];
  readonly turnIndex?: number;
  readonly turn?: number;
  readonly clock?: Clock;
  readonly alwaysRunFts?: boolean;
  readonly maxSelectedSlots?: number;
}

function emitRecallTrace(traceSink: MemoryTraceSink | undefined, trace: RecallTrace): void {
  try {
    traceSink?.onRecallTrace?.(trace);
  } catch {
    // Observability must never break recall.
  }
}

function buildFastRecallResult(options: {
  readonly fastResult: ReturnType<typeof queryFastClock>;
  readonly strategy: MindReasonerStrategy;
  readonly traceSink?: MemoryTraceSink;
  readonly interactionMode: MemoryModeAffinity;
  readonly escalationReason?: string;
}): RecallResult {
  const { fastResult, strategy, interactionMode } = options;
  const guidance = fastResult.guidance;
  const latencyMs = guidance?.latencyMs ?? fastResult.latencyMs;
  const trace: RecallTrace = {
    strategy,
    engine: 'fast_clock',
    interactionMode,
    confidence: guidance?.confidence ?? fastResult.confidence,
    fastConfidence: guidance?.confidence ?? fastResult.confidence,
    latencyMs,
    visibleSlotCount: fastResult.visibleSlotCount,
    ftsHitCount: fastResult.ftsHitCount,
    selectedSlotIds: fastResult.selectedSlotIds,
    escalatedToLlm: false,
    ...(options.escalationReason ? { escalationReason: options.escalationReason } : {}),
    ftsCandidateIds: fastResult.ftsCandidateIds,
    selectedEpisodeIds: [],
    linkedEvidenceCount: 0,
  };
  emitRecallTrace(options.traceSink, trace);
  return {
    guidance,
    interactionMode,
    confidence: guidance?.confidence ?? fastResult.confidence,
    latencyMs,
    visibleSlotCount: fastResult.visibleSlotCount,
    ftsHitCount: fastResult.ftsHitCount,
    selectedEpisodeIds: [],
    linkedEvidence: [],
    trace,
    ...(guidance
      ? {
          directorNote: guidance.directorNote,
          explicitMemories: guidance.explicitMemories,
          silentInformCues: guidance.silentInformCues,
          ...(guidance.dqaExcerpts ? { dqaExcerpts: guidance.dqaExcerpts } : {}),
        }
      : {}),
  };
}

/**
 * Dual-clock Mind Reasoner (#68 + FastClock + M3.2):
 * 1) Runs the <1.5ms compiled fast-clock engine first (slots + compiled cues + FTS5 + 1-hop graph).
 * 2) Returns immediately when confidence meets threshold (or `fast_only` / stub / budget-exhausted).
 * 3) Escalates low-confidence turns to LLM with Top-8 compact FTS episode candidates; the LLM's
 *    `selectedEpisodeIds` are merged & deduped with deterministic LinkedEvidence capped at 16.
 */
export async function recallWithMindReasoner(
  options: RunImMindReasonerOptions,
): Promise<RecallResult> {
  const repository = options.repository ?? options.brainStore;
  if (!repository) {
    throw new Error('recallWithMindReasoner requires repository or brainStore');
  }
  const lex = resolveLexicon(options.lexicon);
  const strategy: MindReasonerStrategy = options.strategy ?? 'fast_first';
  const characterId = options.characterId ?? 'neeko';
  const recentTurns = options.recentTurns ?? [];

  if (options.signal?.aborted) {
    const interactionMode = detectInteractionMode(options.userText, recentTurns, options.lexicon);
    const trace: RecallTrace = {
      strategy,
      engine: 'fast_clock',
      interactionMode,
      confidence: 0,
      fastConfidence: 0,
      latencyMs: 0,
      visibleSlotCount: 0,
      ftsHitCount: 0,
      selectedSlotIds: [],
      escalatedToLlm: false,
      escalationReason: 'aborted',
    };
    emitRecallTrace(options.traceSink, trace);
    return {
      guidance: null,
      interactionMode,
      confidence: 0,
      latencyMs: 0,
      visibleSlotCount: 0,
      ftsHitCount: 0,
      selectedEpisodeIds: [],
      linkedEvidence: [],
      trace,
    };
  }

  const startMs = performance.now();
  const threshold = options.fastConfidenceThreshold ?? DEFAULT_FAST_CONFIDENCE_THRESHOLD;
  const llm = options.reasoningProvider ?? options.llmAdapter;
  const turnIndex = options.turnIndex ?? options.turn;

  const fastResult = queryFastClock({
    repository,
    ...(options.lexicon ? { lexicon: options.lexicon } : {}),
    userText: options.userText,
    recentTurns,
    characterId,
    ...(options.allowedVisibilityScopes
      ? { allowedVisibilityScopes: options.allowedVisibilityScopes }
      : {}),
    ...(options.excludeEpisodeIds ? { excludeEpisodeIds: options.excludeEpisodeIds } : {}),
    ...(options.alwaysRunFts !== undefined ? { alwaysRunFts: options.alwaysRunFts } : {}),
    ...(options.maxSelectedSlots !== undefined
      ? { maxSelectedSlots: options.maxSelectedSlots }
      : {}),
    ...(turnIndex !== undefined ? { turnIndex } : {}),
    ...(options.clock ? { clock: options.clock } : {}),
  });

  if (!fastResult.guidance) {
    return buildFastRecallResult({
      fastResult,
      strategy,
      traceSink: options.traceSink,
      interactionMode: fastResult.interactionMode,
    }) as RecallResult;
  }

  const canCallLlm =
    Boolean(llm) &&
    llm!.providerId !== 'stub-deterministic-reasoning' &&
    options.dailyBudgetExhausted !== true;

  const useFastDirect =
    strategy === 'fast_only' ||
    !canCallLlm ||
    (strategy === 'fast_first' && fastResult.confidence >= threshold);

  if (useFastDirect) {
    return buildFastRecallResult({
      fastResult,
      strategy,
      traceSink: options.traceSink,
      interactionMode: fastResult.interactionMode,
    });
  }

  const snapshot = repository.getMentalStateSnapshot(
    characterId,
    options.allowedVisibilityScopes
      ? { allowedVisibilityScopes: options.allowedVisibilityScopes }
      : undefined,
  );
  if (snapshot.slots.length === 0) {
    return buildFastRecallResult({
      fastResult,
      strategy,
      traceSink: options.traceSink,
      interactionMode: fastResult.interactionMode,
      escalationReason: 'no_slots',
    });
  }

  const detectedMode = fastResult.interactionMode;
  const slotById = new Map<number, MentalStateSlotRecord>(
    snapshot.slots.map((s) => [s.id, s]),
  );

  const topCandidateEpisodes: EpisodeRecord[] = [];
  const excludedSet = options.excludeEpisodeIds ? new Set(options.excludeEpisodeIds) : null;
  for (const ep of repository.searchEpisodesFts(
    options.userText,
    TOP_LLM_CANDIDATE_EPISODES + (excludedSet?.size ?? 0),
    {
      excludeTainted: true,
      excludeExternalUntrusted: true,
      characterId,
      ...(options.allowedVisibilityScopes
        ? { allowedVisibilityScopes: options.allowedVisibilityScopes }
        : {}),
    },
  )) {
    if (excludedSet?.has(ep.id)) continue;
    if (topCandidateEpisodes.some((c) => c.id === ep.id)) continue;
    topCandidateEpisodes.push(ep);
    if (topCandidateEpisodes.length >= TOP_LLM_CANDIDATE_EPISODES) break;
  }

  const slotMenu = snapshot.slots
    .map((s) => {
      const activeItems = s.items.filter((item) => item.superseded !== true);
      const itemsPreview =
        activeItems.length > 0
          ? '\n' +
            activeItems
              .slice(0, 8)
              .map(
                (it, idx) =>
                  `  [${idx}] ${it.text.slice(0, 90)}${it.resolved ? ' (resolved)' : ''}`,
              )
              .join('\n')
          : '';
      return `[id=${s.id}] ${s.slotKey} (${s.epistemicKind}, mode=${s.modeAffinity}): ${s.summaryText.slice(0, 160)}${itemsPreview}`;
    })
    .join('\n');

  const candidateMenu = topCandidateEpisodes
    .map(
      (ep) =>
        `- [id=${ep.id}] (${ep.createdAt.slice(0, 10)}) ${ep.summary.replace(/\s+/g, ' ').slice(0, 90)}`,
    )
    .join('\n');

  const systemPrompt = [
    'You are the Conway Self-Memory Mind Reasoner for Neeko.',
    'THINK BEFORE SEARCH: Do NOT match literal keywords first. Reflect on who Neeko is, who the owner is, and what shared commitments, promises, turning points, or emotional residue are touched by the user message — even with ZERO keyword overlap (e.g., saying "I am tired, maybe write later" touches a prior writing-practice promise).',
    'Set Neeko’s stance in `thinking` (be an authentic caring friend, NOT a sycophant who just agrees).',
    'Select relevant slot IDs in `selectedSlots` (use `c` indices for structured lists). Use discretion="silent_inform" for private emotional/fatigue states during work tasks so Neeko adjusts tone without awkwardly bringing them up.',
    'Optionally pick up to 16 `selectedEpisodeIds` from the compact candidate episodes, and up to 3 short `ftsHints` for archive detail lookup.',
  ].join('\n\n');

  const recentText = recentTurns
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
    candidateMenu ? `Candidate Episodes (Top ${TOP_LLM_CANDIDATE_EPISODES}):\n${candidateMenu}` : '',
    recentText ? `Recent Dialogue:\n${recentText}` : '',
    `Current Owner Message:\n${options.userText}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  let reasonerOutput: MindReasonerOutput | null = null;
  try {
    const res = await llm!.generateStructured({
      systemPrompt,
      messages: [{ role: 'user', content: userPrompt }],
      outputSchema: MindReasonerOutputSchema,
      temperature: 0.2,
      signal: combinedSignal,
    });
    reasonerOutput = res.data;
  } catch {
    reasonerOutput = null;
  }

  if (!reasonerOutput) {
    return buildFastRecallResult({
      fastResult,
      strategy,
      traceSink: options.traceSink,
      interactionMode: fastResult.interactionMode,
      escalationReason: 'llm_error',
    });
  }

  const interactionMode: MemoryModeAffinity =
    detectedMode === 'work' ? 'work' : reasonerOutput.interactionMode;

  const ftsSupplemental: EpisodeRecord[] = [];
  for (const hint of reasonerOutput.ftsHints ?? []) {
    const hits = repository.searchEpisodesFts(hint, 3, {
      excludeTainted: true,
      excludeExternalUntrusted: true,
      characterId,
      ...(options.allowedVisibilityScopes
        ? { allowedVisibilityScopes: options.allowedVisibilityScopes }
        : {}),
    });
    ftsSupplemental.push(...hits);
  }

  const rawSelectedEpisodeIds = reasonerOutput.selectedEpisodeIds ?? [];
  const selectedCleanEpisodes =
    rawSelectedEpisodeIds.length > 0
      ? repository.getEpisodesByIds(rawSelectedEpisodeIds, {
          excludeTainted: true,
          excludeExternalUntrusted: true,
          ...(options.allowedVisibilityScopes
            ? { allowedVisibilityScopes: options.allowedVisibilityScopes }
            : {}),
        })
      : [];
  const selectedOrderMap = new Map(rawSelectedEpisodeIds.map((id, idx) => [id, idx]));
  selectedCleanEpisodes.sort(
    (a, b) => (selectedOrderMap.get(a.id) ?? 999) - (selectedOrderMap.get(b.id) ?? 999),
  );
  const validSelectedEpisodeIds = selectedCleanEpisodes
    .map((ep) => ep.id)
    .filter((id, idx, arr) => arr.indexOf(id) === idx)
    .slice(0, MAX_LINKED_EVIDENCE);

  const recencyCorrection = detectRecencyCorrection(
    [...recentTurns, { role: 'user', content: options.userText }],
    lex.recencyCorrectionPatterns,
  );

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
      repository.decayHypothesisConfidenceBySlot(slot.id, 0.25);
    }

    const finalDiscretion: MemoryDiscretion = enforceContextualMembrane(
      slot,
      sel.discretion,
      interactionMode,
      options.userText,
      options.lexicon,
    );

    if (finalDiscretion === 'retain') {
      continue;
    }

    if (finalDiscretion === 'silent_inform') {
      const activeItems = slot.items.filter((item) => item.superseded !== true);
      const cueSummary =
        slot.summaryText.trim() ||
        activeItems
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
        if (item && item.superseded !== true && item.episodeIds.length > 0) {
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
        lex.privateCompanionSlots.has(slot.slotKey) &&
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
      ? repository.getEpisodesByIds(Array.from(allCandidateEpisodeIds), {
          excludeTainted: true,
          excludeExternalUntrusted: true,
          ...(options.allowedVisibilityScopes
            ? { allowedVisibilityScopes: options.allowedVisibilityScopes }
            : {}),
        })
      : [];
  const episodeById = new Map(batchedEpisodes.map((ep) => [ep.id, ep]));

  const supplementalEpisodes: EpisodeRecord[] = [];
  const supplementalSeen = new Set<string>();
  for (const ep of [...selectedCleanEpisodes, ...ftsSupplemental]) {
    if (supplementalSeen.has(ep.id)) continue;
    supplementalSeen.add(ep.id);
    supplementalEpisodes.push(ep);
  }

  const explicitMemories: MindExplicitMemory[] = [];
  const linkedEvidenceList: MindLinkedEvidence[] = [];
  const usedEvidenceEpisodeIds = new Set<string>();
  let totalEvidenceCount = 0;

  const pushEvidence = (
    slotKey: string,
    episode: EpisodeRecord,
    excerptsBucket: string[],
  ): boolean => {
    if (totalEvidenceCount >= MAX_LINKED_EVIDENCE) return false;
    if (usedEvidenceEpisodeIds.has(episode.id)) return false;
    const snippet = formatEpisodeSnippet(episode);
    if (!snippet) return false;
    usedEvidenceEpisodeIds.add(episode.id);
    excerptsBucket.push(snippet);
    linkedEvidenceList.push({
      episodeId: episode.id,
      slotKey,
      excerpt: snippet,
    });
    totalEvidenceCount += 1;
    return true;
  };

  for (const spec of explicitSpecs) {
    const linkedExcerpts: string[] = [];
    for (const epId of spec.candidateEpisodeIds) {
      if (totalEvidenceCount >= MAX_LINKED_EVIDENCE) break;
      const ep = episodeById.get(epId);
      if (!ep) continue;
      pushEvidence(spec.slot.slotKey, ep, linkedExcerpts);
    }
    const activeItems = spec.slot.items.filter((item) => item.superseded !== true);
    const summary =
      spec.slot.summaryText.trim() ||
      activeItems
        .slice(0, 3)
        .map((i) => i.text)
        .join('; ');

    explicitMemories.push({
      slotKey: spec.slot.slotKey,
      summary,
      linkedExcerpts,
    });
  }

  // Merge selectedEpisodeIds + ftsHints into LinkedEvidence (dedupe & cap 16).
  const dqaExcerpts: string[] = [...(fastResult.guidance.dqaExcerpts ?? [])];
  for (const ep of supplementalEpisodes) {
    if (totalEvidenceCount >= MAX_LINKED_EVIDENCE) break;
    if (usedEvidenceEpisodeIds.has(ep.id)) continue;
    if (explicitMemories.length > 0) {
      const bucket = explicitMemories[0]!.linkedExcerpts as string[];
      pushEvidence(explicitMemories[0]!.slotKey, ep, bucket);
    } else {
      const snippet = formatEpisodeSnippet(ep);
      if (!snippet) continue;
      if (!dqaExcerpts.includes(snippet) && dqaExcerpts.length < 8) {
        dqaExcerpts.push(snippet);
      }
      usedEvidenceEpisodeIds.add(ep.id);
      linkedEvidenceList.push({ episodeId: ep.id, excerpt: snippet });
      totalEvidenceCount += 1;
    }
  }

  const latencyMs = Number((performance.now() - startMs).toFixed(4));
  const guidance: MindPersonaGuidance = {
    interactionMode,
    directorNote: reasonerOutput.thinking,
    explicitMemories,
    silentInformCues: silentInformCues.slice(0, 4),
    ...(recencyCorrection ? { recencyOverrideNote: recencyCorrection } : {}),
    ...(dqaExcerpts.length > 0 ? { dqaExcerpts } : {}),
    ...(validSelectedEpisodeIds.length > 0
      ? { selectedEpisodeIds: validSelectedEpisodeIds }
      : {}),
    ...(linkedEvidenceList.length > 0
      ? { linkedEvidence: linkedEvidenceList.slice(0, MAX_LINKED_EVIDENCE) }
      : {}),
    engine: 'llm_escalated',
    latencyMs,
    confidence: 1,
  };

  const trace: RecallTrace = {
    strategy,
    engine: 'llm_escalated',
    interactionMode,
    confidence: 1,
    fastConfidence: fastResult.confidence,
    latencyMs,
    visibleSlotCount: fastResult.visibleSlotCount,
    ftsHitCount: fastResult.ftsHitCount,
    selectedSlotIds: reasonerOutput.selectedSlots.map((s) => s.id),
    escalatedToLlm: true,
    escalationReason: `fast_confidence_below_${threshold}`,
    ftsCandidateIds: topCandidateEpisodes.map((ep) => ep.id),
    selectedEpisodeIds: validSelectedEpisodeIds,
    linkedEvidenceCount: linkedEvidenceList.length,
  };
  emitRecallTrace(options.traceSink, trace);

  return {
    guidance,
    interactionMode,
    confidence: 1,
    latencyMs,
    visibleSlotCount: fastResult.visibleSlotCount,
    ftsHitCount: fastResult.ftsHitCount,
    selectedEpisodeIds: validSelectedEpisodeIds,
    linkedEvidence: linkedEvidenceList.slice(0, MAX_LINKED_EVIDENCE),
    trace,
    directorNote: guidance.directorNote,
    explicitMemories: guidance.explicitMemories,
    silentInformCues: guidance.silentInformCues,
    ...(guidance.dqaExcerpts ? { dqaExcerpts: guidance.dqaExcerpts } : {}),
  };
}

export const runDualClockRecall = recallWithMindReasoner;

export async function runImMindReasoner(
  options: RunImMindReasonerOptions,
): Promise<MindPersonaGuidance | null> {
  const result = await recallWithMindReasoner(options);
  return result.guidance;
}
