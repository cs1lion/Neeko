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
  type MindSelection,
  type ReasoningModelProvider,
} from '@neeko/protocol';
import { ATTR, hashContent, serializeAndTruncate, shouldCaptureContent, SPAN_NAMES } from '@neeko/telemetry';
import type { BrainStore, ConversationTurn } from './brain-store.js';
import { detectRecencyCorrection } from './memory-context.js';

export const MAX_LINKED_EVIDENCE = 16;
const DEFAULT_MIND_REASONER_TIMEOUT_MS = 4_000;

const WORK_MODE_REGEX =
  /(?:\bpr\b|\bci\b|\bgit\b|\bapi\b|\bsql\b|\btypescript\b|\bvitest\b|\bdebug\b|\bdeploy\b|\bissue\b|代码|报错|编译|构建|测试|合并|审批|仓库|邮件|部署|接口|文档审阅|修一下|看下.*pr|看下.*ci|pull request)/i;

const FATIGUE_OR_POSTPONE_REGEX =
  /(?:好累|累了|改天|下次|明天再|不想写|懒得|拖延|没时间|好忙|算了|疲惫|tired|later|procrastinat|exhausted)/i;

const PRIVATE_COMPANION_SLOTS: ReadonlySet<string> = new Set([
  'user.somatic_trace',
  'user.psychology_pattern',
  'user.support_pattern',
  'relationship.emotional_residue',
  'shared.emotional_event',
]);

export function detectInteractionMode(
  userText: string,
  recentTurns: readonly Pick<ConversationTurn, 'role' | 'content'>[] = [],
): MemoryModeAffinity {
  if (WORK_MODE_REGEX.test(userText)) {
    return 'work';
  }
  const latestTurn = recentTurns.at(-1)?.content ?? '';
  if (WORK_MODE_REGEX.test(latestTurn) && userText.length < 24) {
    return 'work';
  }
  return 'companion';
}

function extractSimpleCjkBigrams(text: string): string[] {
  const tokens: string[] = [];
  const lower = text.toLowerCase();
  for (const m of lower.matchAll(/[a-z0-9_]+/g)) {
    if (m[0].length >= 2) tokens.push(m[0]);
  }
  for (const m of lower.matchAll(/[\u4e00-\u9fff\u3400-\u4dbf]+/g)) {
    const run = m[0];
    for (let i = 0; i < run.length - 1; i += 1) {
      tokens.push(run.slice(i, i + 2));
    }
  }
  return tokens;
}

function slotExplicitlyReferencedInText(userText: string, slot: MentalStateSlotRecord): boolean {
  const queryBigrams = new Set(extractSimpleCjkBigrams(userText));
  if (queryBigrams.size === 0) return false;
  const slotBigrams = extractSimpleCjkBigrams(
    `${slot.summaryText} ${slot.items.map((i) => i.text).join(' ')}`,
  );
  let hits = 0;
  for (const bg of slotBigrams) {
    if (queryBigrams.has(bg)) hits += 1;
  }
  return hits >= 2;
}

function enforceContextualMembrane(
  slot: MentalStateSlotRecord,
  requestedDiscretion: MemoryDiscretion,
  interactionMode: MemoryModeAffinity,
  userText: string,
): MemoryDiscretion {
  if (requestedDiscretion === 'retain') return 'retain';
  if (interactionMode === 'work') {
    const isPrivateOrCompanion =
      PRIVATE_COMPANION_SLOTS.has(slot.slotKey) || slot.modeAffinity === 'companion';
    if (isPrivateOrCompanion && !slotExplicitlyReferencedInText(userText, slot)) {
      return 'silent_inform';
    }
  }
  return requestedDiscretion;
}

function runFallbackMindSelection(options: {
  readonly userText: string;
  readonly interactionMode: MemoryModeAffinity;
  readonly slots: readonly MentalStateSlotRecord[];
}): MindReasonerOutput {
  const { userText, interactionMode, slots } = options;
  const isFatigueOrPostpone = FATIGUE_OR_POSTPONE_REGEX.test(userText);
  const queryBigrams = new Set(extractSimpleCjkBigrams(userText));

  const selections: MindSelection[] = [];
  const seenIds = new Set<number>();

  const pushSelection = (slot: MentalStateSlotRecord, discretion: MemoryDiscretion, c?: number[]) => {
    if (seenIds.has(slot.id)) return;
    seenIds.add(slot.id);
    selections.push({
      id: slot.id,
      ...(c && c.length > 0 ? { c } : {}),
      discretion,
    });
  };

  // 1. Situational Conway bridge: fatigue/procrastination activates open_loop/goal even at 0 keyword overlap
  if (isFatigueOrPostpone && interactionMode !== 'work') {
    for (const slot of slots) {
      if (
        slot.slotKey === 'relationship.open_loop' ||
        slot.slotKey === 'user.goal' ||
        slot.slotKey === 'relationship.gift'
      ) {
        const activeIndices = slot.items
          .map((item, idx) => ({ item, idx }))
          .filter((pair) => pair.item.resolved !== true)
          .slice(0, 3)
          .map((pair) => pair.idx);
        pushSelection(slot, 'explicit_mention', activeIndices);
      }
    }
  }

  // 2. Lexical / 2-gram resonance across slots
  for (const slot of slots) {
    if (seenIds.has(slot.id)) continue;
    const slotText = `${slot.summaryText} ${slot.items.map((i) => i.text).join(' ')}`;
    const slotTokens = extractSimpleCjkBigrams(slotText);
    const matches = slotTokens.filter((t) => queryBigrams.has(t));
    if (matches.length >= 2) {
      pushSelection(
        slot,
        interactionMode === 'work' && PRIVATE_COMPANION_SLOTS.has(slot.slotKey)
          ? 'silent_inform'
          : 'explicit_mention',
      );
    }
  }

  // 3. In work mode, privately surface active fatigue/emotional/somatic slots as silent_inform only
  if (interactionMode === 'work') {
    for (const slot of slots) {
      if (seenIds.has(slot.id)) continue;
      if (PRIVATE_COMPANION_SLOTS.has(slot.slotKey) && slot.summaryText.trim().length > 0) {
        pushSelection(slot, 'silent_inform');
      }
    }
  }

  const thinking =
    isFatigueOrPostpone && selections.some((s) => s.discretion === 'explicit_mention')
      ? '先共情主人的疲惫，不要机械顺着劝躺平，也不要生硬说教；用嘴硬心软的朋友口吻轻轻点出之前的约定，提议先试着做一小步。'
      : interactionMode === 'work'
        ? '当前处于工作模式：优先干练准确地协助解决代码/PR/事务，私人情绪或作息状态保持 silent_inform，只体现在体贴与节奏控制上，绝不突兀点破。'
        : '结合当下的关系脉络与共同经历自然接话，把命中的记忆融进语气和态度里，严禁机械复述档案。';

  return {
    thinking,
    interactionMode,
    selectedSlots: selections.slice(0, 6),
  };
}

function resolveLinkedExcerpts(options: {
  readonly brainStore: BrainStore;
  readonly slot: MentalStateSlotRecord;
  readonly selection: MindSelection;
  readonly ftsSupplemental: readonly EpisodeRecord[];
}): string[] {
  const { brainStore, slot, selection, ftsSupplemental } = options;

  let candidateEpisodeIds: string[] = [];
  if (selection.c && selection.c.length > 0) {
    for (const idx of selection.c) {
      const item = slot.items[idx];
      if (item && item.episodeIds.length > 0) {
        candidateEpisodeIds.push(...item.episodeIds);
      }
    }
  }
  if (candidateEpisodeIds.length === 0) {
    candidateEpisodeIds = [...slot.provenanceEpisodeIds];
  }

  const resolvedEpisodes = brainStore.getEpisodesByIds(candidateEpisodeIds, {
    excludeTainted: true,
    excludeExternalUntrusted: true,
  });

  const excerpts: string[] = [];
  const seen = new Set<string>();
  for (const ep of [...resolvedEpisodes, ...ftsSupplemental]) {
    if (seen.has(ep.id)) continue;
    seen.add(ep.id);
    const snippet = ep.content.replace(/\s+/g, ' ').trim().slice(0, 220);
    if (snippet) {
      excerpts.push(`[${ep.createdAt.slice(0, 10)}] ${snippet}`);
    }
  }
  return excerpts;
}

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
}

/**
 * Conway Self-Memory System / MindMem "Think-Before-Search" IM Reasoner (#68):
 * 1) Reads compact ~21-slot MentalStateSnapshot FIRST.
 * 2) Reflects on identity/relationship/commitments before searching archives.
 * 3) Enforces Contextual Membrane (`silent_inform` in work mode).
 * 4) Resolves clean LinkedEvidence (<= 16 excerpts) and applies Recency Override.
 */
export async function runImMindReasoner(
  options: RunImMindReasonerOptions,
): Promise<MindPersonaGuidance | null> {
  if (options.signal?.aborted) {
    return null;
  }
  const snapshot = options.brainStore.getMentalStateSnapshot(options.characterId ?? 'neeko');
  if (snapshot.slots.length === 0) {
    return null;
  }

  const detectedMode = detectInteractionMode(options.userText, options.recentTurns);
  const slotById = new Map<number, MentalStateSlotRecord>(
    snapshot.slots.map((s) => [s.id, s]),
  );

  let reasonerOutput: MindReasonerOutput | null = null;
  const canCallLlm =
    options.reasoningProvider.providerId !== 'stub-deterministic-reasoning' &&
    options.dailyBudgetExhausted !== true;

  if (canCallLlm) {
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
  }

  if (!reasonerOutput) {
    reasonerOutput = runFallbackMindSelection({
      userText: options.userText,
      interactionMode: detectedMode,
      slots: snapshot.slots,
    });
  }

  const interactionMode: MemoryModeAffinity =
    detectedMode === 'work' ? 'work' : reasonerOutput.interactionMode;

  const retrieveEvidence = (): MindPersonaGuidance => {
    // Post-thinking FTS5 supplemental retrieval (strictly non-tainted)
    const ftsSupplemental: EpisodeRecord[] = [];
    for (const hint of reasonerOutput!.ftsHints ?? []) {
      const hits = options.brainStore.searchEpisodesFts(hint, 3, {
        excludeTainted: true,
        excludeExternalUntrusted: true,
        characterId: options.characterId ?? 'neeko',
      });
      ftsSupplemental.push(...hits);
    }

    const recencyCorrection = detectRecencyCorrection(options.recentTurns);
    const explicitMemories: MindExplicitMemory[] = [];
    const silentInformCues: string[] = [];
    let totalEvidenceCount = 0;

    for (const sel of reasonerOutput!.selectedSlots) {
      const slot = slotById.get(sel.id);
      if (!slot) continue;

      // Recency Override: live owner correction decays stale hypothesis confidence
      if (recencyCorrection && slot.epistemicKind === 'hypothesis') {
        options.brainStore.decayHypothesisConfidenceBySlot(slot.id, 0.25);
      }

      const finalDiscretion = enforceContextualMembrane(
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

      const remainingBudget = Math.max(0, MAX_LINKED_EVIDENCE - totalEvidenceCount);
      const excerpts =
        remainingBudget > 0
          ? resolveLinkedExcerpts({
              brainStore: options.brainStore,
              slot,
              selection: sel,
              ftsSupplemental,
            }).slice(0, remainingBudget)
          : [];
      totalEvidenceCount += excerpts.length;

      const summary =
        slot.summaryText.trim() ||
        slot.items
          .slice(0, 3)
          .map((i) => i.text)
          .join('; ');

      explicitMemories.push({
        slotKey: slot.slotKey,
        summary,
        linkedExcerpts: excerpts,
      });
    }

    // Enforce Contextual Membrane even if LLM neglected to select private slots in work mode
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

    return {
      interactionMode,
      directorNote: reasonerOutput!.thinking,
      explicitMemories,
      silentInformCues: silentInformCues.slice(0, 4),
      ...(recencyCorrection ? { recencyOverrideNote: recencyCorrection } : {}),
    };
  };

  if (!options.tracer) {
    return retrieveEvidence();
  }

  return options.tracer.startActiveSpan(
    SPAN_NAMES.MEMORY_RETRIEVE,
    {
      kind: SpanKind.INTERNAL,
      attributes: {
        'neeko.memory.mode': interactionMode,
        'neeko.memory.slots_total': snapshot.slots.length,
        'neeko.memory.selected_count': reasonerOutput.selectedSlots.length,
      },
    },
    (span) => {
      try {
        const result = retrieveEvidence();
        const totalEvidence = result.explicitMemories.reduce(
          (sum, m) => sum + m.linkedExcerpts.length,
          0,
        );
        span.setAttribute('neeko.memory.explicit_count', result.explicitMemories.length);
        span.setAttribute('neeko.memory.silent_inform_count', result.silentInformCues.length);
        span.setAttribute('neeko.memory.linked_evidence_count', totalEvidence);
        span.setAttribute('neeko.memory.has_recency_override', Boolean(result.recencyOverrideNote));
        span.end();
        return result;
      } catch (err) {
        try {
          span.recordException(err instanceof Error ? err : new Error(String(err)));
          span.setStatus({ code: SpanStatusCode.ERROR });
        } catch {
          // ignore
        }
        span.end();
        throw err;
      }
    },
  );
}
