import {
  MindReasonerOutputSchema,
  type EpisodeRecord,
  type MemoryDiscretion,
  type MemoryModeAffinity,
  type MentalSlotItem,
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
import {
  activeUnresolvedSlotItems,
  resolveSlotEvidenceEpisodeIds,
  resolveSlotMenuSelection,
  selectableSlotItems,
} from './evidence.js';

export { MAX_LINKED_EVIDENCE, detectInteractionMode, PRIVATE_COMPANION_SLOTS };

export const DEFAULT_MIND_REASONER_TIMEOUT_MS = 4_000;
export const DEFAULT_FAST_CONFIDENCE_THRESHOLD = 0.72;
export const TOP_LLM_CANDIDATE_EPISODES = 8;

const PREMISE_ASSERTION_RE =
  /(?:上次(?:我们|咱们|咱俩|你我)|记得(?:我们|咱们|咱俩)(?:一起|去过|看过|吃过|聊过|说过)|不是说好(?:我们|咱们|咱俩)?|之前(?:我们|咱们|咱俩)一起|(?:我们|咱们|咱俩)(?:上次|之前|那次|去年|上个月|以前)(?:一起|去过|看过|吃过|聊过|说过|在)|didn'?t\s+we|remember\s+when\s+we|last\s+time\s+we)/i;

const ENTITY_EXTRACTION_RE =
  /\b\d{4}[-/]\d{1,2}[-/]\d{1,2}\b|\d{1,2}月\d{1,2}[日号]|(?:20\d{2})\s*年|[A-Za-z][A-Za-z0-9+#._-]{1,}/g;

const TRIVIAL_ASCII_ENTITY_STOPWORDS = new Set([
  'neeko',
  'hi',
  'hey',
  'hello',
  'ok',
  'okay',
  'yes',
  'no',
  'good',
  'morning',
  'night',
  'gn',
  'thx',
  'thanks',
  'im',
  'pr',
  'ci',
  'am',
  'pm',
  'bug',
]);

function extractQueryEntitiesForCoverage(userText: string): string[] {
  const matches = userText.match(ENTITY_EXTRACTION_RE) ?? [];
  const out: string[] = [];
  for (const raw of matches) {
    const norm = raw.trim().toLowerCase();
    if (norm.length < 2) continue;
    if (TRIVIAL_ASCII_ENTITY_STOPWORDS.has(norm)) continue;
    if (!out.includes(norm)) out.push(norm);
  }
  return out;
}

export type MindEscalationDecision =
  | {
      readonly escalate: false;
      readonly reason:
        | 'fast_only'
        | 'llm_unavailable'
        | 'bare_greeting_fast_pass'
        | 'fast_high_confidence';
    }
  | {
      readonly escalate: true;
      readonly reason: string;
    };

/**
 * Four-state hybrid active recall gate (M7.1):
 *   1. Zero-overhead bare-greeting pass (never escalates pure greetings).
 *   2. Deterministic high-confidence direct pass.
 *   3. Semantic-risk forced escalation (premise assertion, recency conflict,
 *      uncovered mixed/technical/date entities, or indirect relational ambiguity)
 *      even when fast-clock score >= threshold.
 *   4. Low-confidence tail escalation (< threshold).
 */
export function evaluateMindEscalationGate(options: {
  readonly strategy: MindReasonerStrategy;
  readonly canCallLlm: boolean;
  readonly threshold: number;
  readonly userText: string;
  readonly fastResult: ReturnType<typeof queryFastClock>;
  readonly recencyCorrection: string | null;
  readonly lexicon: ReturnType<typeof resolveLexicon>;
  /** True when the character has an active unresolved `relationship.open_loop` item. */
  readonly hasActiveOpenLoop?: boolean;
}): MindEscalationDecision {
  const {
    strategy,
    canCallLlm,
    threshold,
    userText,
    fastResult,
    recencyCorrection,
    lexicon,
    hasActiveOpenLoop,
  } = options;
  if (strategy === 'fast_only') {
    return { escalate: false, reason: 'fast_only' };
  }
  if (!canCallLlm) {
    return { escalate: false, reason: 'llm_unavailable' };
  }
  if (strategy === 'llm_preferred') {
    return { escalate: true, reason: 'strategy_llm_preferred' };
  }

  const trimmed = userText.trim();
  const isBareGreeting = lexicon.bareGreetingRegex.test(trimmed);
  if (isBareGreeting && !recencyCorrection && !hasActiveOpenLoop) {
    return { escalate: false, reason: 'bare_greeting_fast_pass' };
  }

  if (PREMISE_ASSERTION_RE.test(trimmed)) {
    return { escalate: true, reason: 'premise_assertion' };
  }

  const explicitMemories = fastResult.guidance?.explicitMemories ?? [];
  if (recencyCorrection && explicitMemories.length > 0) {
    return { escalate: true, reason: 'recency_conflict' };
  }

  if (fastResult.forcedFts) {
    const queryEntities = extractQueryEntitiesForCoverage(trimmed);
    if (queryEntities.length > 0) {
      const surfacedText = [
        ...explicitMemories.flatMap((m) => [m.summary, ...m.linkedExcerpts]),
        ...(fastResult.guidance?.dqaExcerpts ?? []),
      ]
        .join(' ')
        .toLowerCase();
      const hasUncoveredEntity = queryEntities.some((entity) => !surfacedText.includes(entity));
      if (hasUncoveredEntity) {
        return { escalate: true, reason: 'mixed_entity_uncovered' };
      }
    }
  }

  if (explicitMemories.length > 0) {
    const allHypothesisOrLowConf = explicitMemories.every(
      (m) =>
        m.epistemicKind === 'hypothesis' ||
        (typeof m.confidence === 'number' && m.confidence < 0.7),
    );
    const workBoundaryOverlap =
      fastResult.interactionMode === 'work' &&
      explicitMemories.some((m) => lexicon.privateCompanionSlots.has(m.slotKey));
    if (allHypothesisOrLowConf || workBoundaryOverlap) {
      return { escalate: true, reason: 'indirect_relational_ambiguity' };
    }
  }

  if (fastResult.confidence < threshold) {
    return { escalate: true, reason: `fast_confidence_below_${threshold}` };
  }

  return { escalate: false, reason: 'fast_high_confidence' };
}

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
  /** Optional ISO-8601 causal cutoff: excludes future episodes and future slot items. */
  readonly asOfIso?: string;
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
  readonly escalationBenefit?: -1 | 0 | 1;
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
    ...(options.escalationBenefit !== undefined
      ? { escalationBenefit: options.escalationBenefit }
      : {}),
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
    ...(options.asOfIso ? { asOfIso: options.asOfIso } : {}),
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

  const recencyCorrection = detectRecencyCorrection(
    [...recentTurns, { role: 'user', content: options.userText }],
    lex.recencyCorrectionPatterns,
  );

  const parsedAsOfMs = options.asOfIso ? Date.parse(options.asOfIso) : NaN;
  const enforceCausalCutoff = Boolean(options.asOfIso && Number.isFinite(parsedAsOfMs));
  const effectiveAsOfIso = enforceCausalCutoff ? options.asOfIso : undefined;
  const cutoffOpts = enforceCausalCutoff ? { enforceCausalCutoff: true } : undefined;
  const nowMs = enforceCausalCutoff ? parsedAsOfMs : (options.clock?.nowMs() ?? Date.now());
  const hasActiveOpenLoop =
    lex.bareGreetingRegex.test(options.userText.trim()) &&
    repository
      .listMentalStateSlots(
        characterId,
        options.allowedVisibilityScopes
          ? { allowedVisibilityScopes: options.allowedVisibilityScopes }
          : undefined,
      )
      .some(
        (slot) =>
          slot.slotKey === 'relationship.open_loop' &&
          activeUnresolvedSlotItems(slot, nowMs, cutoffOpts).length > 0,
      );

  const escalationDecision = evaluateMindEscalationGate({
    strategy,
    canCallLlm,
    threshold,
    userText: options.userText,
    fastResult,
    recencyCorrection,
    lexicon: lex,
    hasActiveOpenLoop,
  });

  if (!escalationDecision.escalate) {
    return buildFastRecallResult({
      fastResult,
      strategy,
      traceSink: options.traceSink,
      interactionMode: fastResult.interactionMode,
      ...(escalationDecision.reason !== 'fast_high_confidence' &&
      escalationDecision.reason !== 'fast_only' &&
      escalationDecision.reason !== 'llm_unavailable'
        ? { escalationReason: escalationDecision.reason }
        : {}),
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
      ...(effectiveAsOfIso ? { asOfIso: effectiveAsOfIso } : {}),
    },
  )) {
    if (excludedSet?.has(ep.id)) continue;
    if (topCandidateEpisodes.some((c) => c.id === ep.id)) continue;
    topCandidateEpisodes.push(ep);
    if (topCandidateEpisodes.length >= TOP_LLM_CANDIDATE_EPISODES) break;
  }

  const slotMenu = snapshot.slots
    .filter((s) => {
      if (!enforceCausalCutoff) return true;
      if (s.items.length > 0) return selectableSlotItems(s, nowMs, cutoffOpts).length > 0;
      const updatedMs = Date.parse(s.updatedAt);
      return !Number.isFinite(updatedMs) || updatedMs <= nowMs;
    })
    .map((s) => {
      const activeItems = selectableSlotItems(s, nowMs, cutoffOpts);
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
      const slotUpdatedInFuture =
        enforceCausalCutoff &&
        Number.isFinite(Date.parse(s.updatedAt)) &&
        Date.parse(s.updatedAt) > nowMs;
      const displaySummary = slotUpdatedInFuture
        ? activeItems.map((i) => i.text).join('；').slice(0, 160)
        : s.summaryText.slice(0, 160);
      return `[id=${s.id}] ${s.slotKey} (${s.epistemicKind}, conf=${s.confidence.toFixed(2)}, mode=${s.modeAffinity}): ${displaySummary}${itemsPreview}`;
    })
    .join('\n');

  const candidateMenu = topCandidateEpisodes
    .map(
      (ep) =>
        `- [id=${ep.id}] (${ep.createdAt.slice(0, 10)}) ${ep.summary.replace(/\s+/g, ' ').slice(0, 90)}`,
    )
    .join('\n');

  const systemPrompt = [
    'You are the Conway Self-Memory Mind Reasoner for Neeko. You do NOT write the final reply, continue the plot, or edit memory. You produce a tentative memory-use plan for the foreground responder.',
    'THINK BEFORE SEARCH: Do NOT match literal keywords first. Infer the current situation, relationship context, and latent need from the current message, recent dialogue, and visible mental states even with ZERO keyword overlap (e.g., saying "I am tired, maybe write later" touches a prior writing-practice promise).',
    'SELECTION PRIORITY (highest first): (1) hard facts/current explicit requests, boundaries, refusals, authorizations and commitments; (2) preferences, habits, relationship distance, support style and interaction rules; (3) stable character motives/conflicts and role principles; (4) open loops, shared agreements and ongoing story threads; (5) object callbacks: when a previously given/kept object is mentioned, check relationship.gift first.',
    'In `thinking`, give a concise grounded stance (an authentic caring friend, NOT a sycophant). In optional `tentativeIntent`, state the tentative response direction in one sentence — it is a hypothesis to verify against cited evidence and the current explicit request, never a historical fact. Use optional `uncertainty` (low|medium|high) and `evidenceGaps` when evidence is missing.',
    'Select relevant slot IDs in `selectedSlots`; `c` indices refer to the numbered active item list shown for that slot. Use discretion="silent_inform" for private emotional/fatigue states during work tasks so the responder adjusts tone without mentioning them. Empty selections are allowed and preferred for pure greetings/small talk with no memory need.',
    'Optionally pick up to 16 `selectedEpisodeIds` from the compact candidate episodes, and up to 3 short `ftsHints` for archive detail lookup. Do not invent facts or infer unsupported relationship changes; keep tentative intentions grounded.',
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
      escalationBenefit: -1,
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
      ...(effectiveAsOfIso ? { asOfIso: effectiveAsOfIso } : {}),
    });
    ftsSupplemental.push(...hits);
  }

  const rawSelectedEpisodeIds = reasonerOutput.selectedEpisodeIds ?? [];
  const selectedCleanEpisodes =
    rawSelectedEpisodeIds.length > 0
      ? repository.getEpisodesByIds(rawSelectedEpisodeIds, {
          excludeTainted: true,
          excludeExternalUntrusted: true,
          characterId,
          ...(options.allowedVisibilityScopes
            ? { allowedVisibilityScopes: options.allowedVisibilityScopes }
            : {}),
          ...(effectiveAsOfIso ? { asOfIso: effectiveAsOfIso } : {}),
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
      nowMs,
      enforceCausalCutoff,
    );

    if (finalDiscretion === 'retain') {
      continue;
    }

    if (finalDiscretion === 'silent_inform') {
      const activeItems = selectableSlotItems(slot, nowMs, cutoffOpts);
      const slotUpdatedInFuture =
        enforceCausalCutoff &&
        Number.isFinite(Date.parse(slot.updatedAt)) &&
        Date.parse(slot.updatedAt) > nowMs;
      const cueSummary =
        (!slotUpdatedInFuture ? slot.summaryText.trim() : '') ||
        activeItems
          .slice(0, 2)
          .map((i) => i.text)
          .join('; ');
      if (cueSummary) {
        silentInformCues.push(`[${slot.slotKey}] ${cueSummary.slice(0, 140)}`);
      }
      continue;
    }

    const selectedItems: MentalSlotItem[] = resolveSlotMenuSelection(
      slot,
      sel.c,
      nowMs,
      cutoffOpts,
    );
    const dedupedIds = resolveSlotEvidenceEpisodeIds(slot, {
      selectedItems,
      nowMs,
      ...(enforceCausalCutoff ? { enforceCausalCutoff: true } : {}),
    });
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
        !slotExplicitlyReferencedInText(options.userText, slot, nowMs, enforceCausalCutoff) &&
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
          characterId,
          ...(options.allowedVisibilityScopes
            ? { allowedVisibilityScopes: options.allowedVisibilityScopes }
            : {}),
          ...(effectiveAsOfIso ? { asOfIso: effectiveAsOfIso } : {}),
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
    const activeItems = selectableSlotItems(spec.slot, nowMs, cutoffOpts).filter(
      (item) => item.resolved !== true,
    );
    const slotUpdatedInFuture =
      enforceCausalCutoff &&
      Number.isFinite(Date.parse(spec.slot.updatedAt)) &&
      Date.parse(spec.slot.updatedAt) > nowMs;
    const summary =
      (!slotUpdatedInFuture ? spec.slot.summaryText.trim() : '') ||
      activeItems
        .slice(0, 3)
        .map((i) => i.text)
        .join('; ');

    explicitMemories.push({
      slotKey: spec.slot.slotKey,
      summary,
      linkedExcerpts,
      epistemicKind: spec.slot.epistemicKind,
      confidence: spec.slot.confidence,
      ...(spec.candidateEpisodeIds.length > 0
        ? { provenanceEpisodeIds: spec.candidateEpisodeIds.slice(0, 16) }
        : {}),
    });
  }

  // Merge selectedEpisodeIds + ftsHints into LinkedEvidence (dedupe & cap 16).
  // Supplemental episodes belong to the shared retrieval layer, not to the first
  // selected slot's explicit evidence bucket.
  const dqaExcerpts: string[] = [...(fastResult.guidance.dqaExcerpts ?? [])];
  for (const ep of supplementalEpisodes) {
    if (totalEvidenceCount >= MAX_LINKED_EVIDENCE) break;
    if (usedEvidenceEpisodeIds.has(ep.id)) continue;
    const snippet = formatEpisodeSnippet(ep);
    if (!snippet) continue;
    if (!dqaExcerpts.includes(snippet) && dqaExcerpts.length < 8) {
      dqaExcerpts.push(snippet);
    }
    usedEvidenceEpisodeIds.add(ep.id);
    linkedEvidenceList.push({ episodeId: ep.id, excerpt: snippet });
    totalEvidenceCount += 1;
  }

  const collectedConfidences = reasonerOutput.selectedSlots
    .map((selection) => slotById.get(selection.id)?.confidence)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  const escalatedConfidence =
    collectedConfidences.length > 0
      ? Math.min(1, Math.max(0.5, Math.max(...collectedConfidences)))
      : 0.6;
  const latencyMs = Number((performance.now() - startMs).toFixed(4));
  const guidance: MindPersonaGuidance = {
    interactionMode,
    directorNote: reasonerOutput.thinking,
    ...(reasonerOutput.tentativeIntent
      ? { tentativeIntent: reasonerOutput.tentativeIntent }
      : {}),
    ...(reasonerOutput.uncertainty ? { uncertainty: reasonerOutput.uncertainty } : {}),
    ...(reasonerOutput.evidenceGaps && reasonerOutput.evidenceGaps.length > 0
      ? { evidenceGaps: reasonerOutput.evidenceGaps }
      : {}),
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
    confidence: escalatedConfidence,
  };

  const escalatedSlotIds = reasonerOutput.selectedSlots.map((s) => s.id);
  const fastSlotKey = [...fastResult.selectedSlotIds].sort((a, b) => a - b).join(',');
  const escalatedSlotKey = [...escalatedSlotIds].sort((a, b) => a - b).join(',');
  const fastExcerptCount =
    fastResult.guidance.explicitMemories.reduce((acc, m) => acc + m.linkedExcerpts.length, 0) +
    (fastResult.guidance.dqaExcerpts?.length ?? 0);
  const escalatedExcerptCount =
    explicitMemories.reduce((acc, m) => acc + m.linkedExcerpts.length, 0) + dqaExcerpts.length;
  const escalationImproved =
    escalatedSlotKey !== fastSlotKey ||
    escalatedExcerptCount > fastExcerptCount ||
    validSelectedEpisodeIds.length > 0 ||
    (reasonerOutput.evidenceGaps?.length ?? 0) > 0 ||
    escalationDecision.reason === 'premise_assertion' ||
    escalationDecision.reason === 'recency_conflict';
  const escalationBenefit: 0 | 1 = escalationImproved ? 1 : 0;

  const trace: RecallTrace = {
    strategy,
    engine: 'llm_escalated',
    interactionMode,
    confidence: escalatedConfidence,
    fastConfidence: fastResult.confidence,
    latencyMs,
    visibleSlotCount: fastResult.visibleSlotCount,
    ftsHitCount: fastResult.ftsHitCount,
    selectedSlotIds: escalatedSlotIds,
    escalatedToLlm: true,
    escalationReason: escalationDecision.reason,
    escalationBenefit,
    ftsCandidateIds: topCandidateEpisodes.map((ep) => ep.id),
    selectedEpisodeIds: validSelectedEpisodeIds,
    linkedEvidenceCount: linkedEvidenceList.length,
  };
  emitRecallTrace(options.traceSink, trace);

  return {
    guidance,
    interactionMode,
    confidence: escalatedConfidence,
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
