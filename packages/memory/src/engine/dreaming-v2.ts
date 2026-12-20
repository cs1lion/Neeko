import {
  decayMood,
  EpistemicKindSchema,
  MemoryModeAffinitySchema,
  SelfProfileAxisSchema,
  systemClock,
  type Clock,
  type EpisodeRecord,
  type MentalSlotItem,
} from '@neeko/protocol';
import { z } from 'zod';
import type { DomainLexicon, LlmAdapter, MemoryRepository } from '../contracts/ports.js';
import type {
  ConsolidateResult,
  DreamingTrace,
  MemoryTraceSink,
  ProvenanceAuditRecord,
} from '../contracts/schemas.js';
import type { DreamingEventInput } from '../schemas.js';
import { mergeUserNoteContent } from '../dreaming.js';
import { mergeExtractedProfileEntries } from './self-awareness.js';
import type { FileMemoryStore } from '../memory-store.js';
import { NEEKO_DOMAIN_LEXICON, resolveLexicon } from '../presets/neeko-lexicon.js';
import {
  classifyDecayHalfLifeDays,
  defaultFadeMemSalience,
} from './live-delta.js';

export const DREAMING_V2_BATCH_SIZE = 40;
export const DREAMING_V2_BATCH_TIMEOUT_MS = 25_000;
export const DREAMING_V2_MAX_BATCHES_PER_NIGHT = 3;
export const DREAMING_V2_BUDGET_RATIO = 0.10;
export const DREAMING_PROVENANCE_AUDIT_META_KEY = 'dreaming_provenance_audit';
export const EVIDENCE_SESSION_GAP_MS = 4 * 60 * 60_000;
const SENSITIVE_CORE_SLOTS = new Set<string>([
  'user.psychology_pattern',
  'user.support_pattern',
  'user.preference_interaction',
  'role.values_principles',
  'role.affection_style',
  'role.inner_landscape',
  'relationship.stage',
  'relationship.framework',
]);

export const DreamingV2SlotUpdateSchema = z.object({
  slotKey: z.string().min(1),
  summaryText: z.string().min(1),
  items: z
    .array(
      z.object({
        text: z.string().min(1),
        epistemicKind: EpistemicKindSchema.default('observation'),
        confidence: z.number().min(0).max(1).default(0.8),
        episodeIds: z.array(z.string().min(1)).default([]),
        resolved: z.boolean().optional(),
        situationalScope: z.string().min(1).optional(),
        superseded: z.boolean().optional(),
        supersededBy: z.string().min(1).optional(),
        validFrom: z.string().datetime().optional(),
        validUntil: z.string().datetime().optional(),
        lastMentionedAt: z.string().datetime().optional(),
        mentionCount: z.number().int().nonnegative().optional(),
        salience: z.number().min(0).max(1).optional(),
        decayHalfLifeDays: z.number().positive().optional(),
      }),
    )
    .default([]),
  epistemicKind: EpistemicKindSchema.default('observation'),
  confidence: z.number().min(0).max(1).default(0.8),
  modeAffinity: MemoryModeAffinitySchema.optional(),
  triggerCues: z.array(z.string().min(1)).max(12).default([]),
  provenanceEpisodeIds: z.array(z.string().min(1)).default([]),
});

export const DreamingV2BatchOutputSchema = z.object({
  diaryTitle: z.string().min(1),
  diaryHighlights: z.array(z.string().min(1)),
  reflection: z.string().min(1),
  noteUpdates: z
    .array(
      z.object({
        slug: z.string().min(1),
        title: z.string().min(1),
        tags: z.array(z.string()),
        summary: z.string().min(1),
        content: z.string().min(1),
        links: z.array(z.string()).optional(),
        provenanceEpisodeIds: z.array(z.string()).optional(),
      }),
    )
    .default([]),
  slotUpdates: z.array(DreamingV2SlotUpdateSchema).default([]),
  profileEntries: z
    .array(
      z.object({
        axis: SelfProfileAxisSchema,
        summary: z.string().min(1),
        confidence: z.number().min(0).max(1),
        provenanceEpisodeIds: z.array(z.string().min(1)),
      }),
    )
    .default([]),
});
export type DreamingV2BatchOutput = z.infer<typeof DreamingV2BatchOutputSchema>;

export interface RunChunkedDreamingV2Options {
  readonly repository?: MemoryRepository;
  /** Legacy alias accepted for BrainStore callers. */
  readonly brainStore?: MemoryRepository;
  readonly memoryStore?: FileMemoryStore;
  readonly llmAdapter?: LlmAdapter;
  /** Legacy alias accepted for ReasoningModelProvider callers. */
  readonly reasoningProvider?: LlmAdapter;
  readonly lexicon?: DomainLexicon;
  readonly traceSink?: MemoryTraceSink;
  readonly clock?: Clock;
  readonly characterId?: string;
  readonly diaryDate?: string;
  readonly soulExcerpt?: string;
  readonly dailyTokenBudget?: number;
  readonly batchSize?: number;
  readonly batchTimeoutMs?: number;
  readonly maxBatchesPerNight?: number;
  readonly signal?: AbortSignal;
  readonly legacyCompletedEvents?: readonly DreamingEventInput[];
}

export type ChunkedDreamingV2Result = ConsolidateResult;

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

/**
 * Counts independent evidence sessions across clean provenance episodes:
 * a new session starts on a different calendar date OR when consecutive
 * episodes are >= 4h apart (R06 real evidenceSessionCount).
 */
export function computeEvidenceSessionCount(episodes: readonly EpisodeRecord[]): number {
  const clean = episodes
    .filter((ep) => ep.tainted !== true && ep.origin !== 'external_untrusted')
    .slice()
    .sort((a, b) => {
      const ta = Date.parse(a.createdAt);
      const tb = Date.parse(b.createdAt);
      if (ta !== tb) return ta - tb;
      return a.seq - b.seq;
    });
  const seenIds = new Set<string>();
  let sessions = 0;
  let prevMs: number | null = null;
  let prevDate: string | null = null;
  for (const ep of clean) {
    if (seenIds.has(ep.id)) continue;
    seenIds.add(ep.id);
    const ms = Date.parse(ep.createdAt);
    if (!Number.isFinite(ms)) continue;
    const date = ep.createdAt.slice(0, 10);
    if (
      prevMs === null ||
      prevDate === null ||
      date !== prevDate ||
      ms - prevMs >= EVIDENCE_SESSION_GAP_MS
    ) {
      sessions += 1;
    }
    prevMs = ms;
    prevDate = date;
  }
  return sessions;
}

function appendProvenanceAudit(
  repository: MemoryRepository,
  records: readonly ProvenanceAuditRecord[],
): void {
  if (records.length === 0) return;
  try {
    const existing =
      repository.getSystemState<ProvenanceAuditRecord[]>(DREAMING_PROVENANCE_AUDIT_META_KEY) ?? [];
    const merged = [...existing, ...records].slice(-50);
    repository.setSystemState(DREAMING_PROVENANCE_AUDIT_META_KEY, merged);
  } catch {
    // Audit persistence must never block consolidation.
  }
}

/**
 * Chunked, cursor-anchored Dreaming v2 (#68 + M3.2/M3.3):
 * - Processes clean episodes (`tainted = 0 AND origin != 'external_untrusted'`) in batches of <= 40.
 * - Enforces hard per-batch AbortSignal, <= 3 batches/night, and <= 10% daily token budget.
 * - Yields `setImmediate` between batches so live `user_im` is never starved.
 * - HaluMem R02 provenance gate rejects slot updates without valid clean batch provenance.
 * - R06 real evidenceSessionCount (distinct date or >=4h gap, promotion requires >=2).
 * - W08 FadeMem differential 180d milestone vs 21d trivia half-life.
 */
export async function runChunkedDreamingV2(
  options: RunChunkedDreamingV2Options,
): Promise<ChunkedDreamingV2Result> {
  const repository = options.repository ?? options.brainStore;
  if (!repository) {
    throw new Error('runChunkedDreamingV2 requires repository or brainStore');
  }
  const llm = options.reasoningProvider ?? options.llmAdapter;
  if (!llm) {
    throw new Error('runChunkedDreamingV2 requires reasoningProvider or llmAdapter');
  }
  const lex = resolveLexicon(options.lexicon);
  const clock = options.clock ?? systemClock;
  const characterId = options.characterId ?? 'neeko';
  const startMs = performance.now();
  const nowIso = clock.nowIso();
  const diaryDate = options.diaryDate ?? nowIso.slice(0, 10);
  const batchSize = Math.max(
    1,
    Math.min(DREAMING_V2_BATCH_SIZE, options.batchSize ?? DREAMING_V2_BATCH_SIZE),
  );
  const maxBatches = Math.max(
    1,
    options.maxBatchesPerNight ?? DREAMING_V2_MAX_BATCHES_PER_NIGHT,
  );
  const batchTimeoutMs = Math.max(
    50,
    Math.min(60_000, options.batchTimeoutMs ?? DREAMING_V2_BATCH_TIMEOUT_MS),
  );
  const memoryStore = options.memoryStore;

  const fallbackState = {
    lastDigestedEventId: null as string | null,
    lastDigestedAt: null as string | null,
    lastDiaryDate: null as string | null,
    lastMoodDecayAt: null as string | null,
    digestedEventIds: [] as string[],
    lastDigestedEpisodeSeq: 0,
  };

  const dreamStateMetaKey =
    characterId === 'neeko' ? 'dreaming_state' : `dreaming_state:${characterId}`;
  const useFileDreamState = Boolean(memoryStore) && characterId === 'neeko';
  const dreamState = useFileDreamState
    ? await memoryStore!.loadDreamingState()
    : repository.getSystemState<typeof fallbackState>(dreamStateMetaKey) ?? fallbackState;
  const moodFile = memoryStore ? await memoryStore.loadLiveMoodState(clock) : null;
  const existingNotes = memoryStore ? await memoryStore.listUserNoteIndex() : [];

  let cursorSeq = dreamState.lastDigestedEpisodeSeq ?? 0;
  const digestedSet = new Set(dreamState.digestedEventIds);

  const cleanEpisodes = repository.listEpisodesAfterSeq(cursorSeq, {
    limit: batchSize * maxBatches,
    excludeTainted: true,
    excludeExternalUntrusted: true,
    characterId,
  });

  const candidateLegacyEvents = (options.legacyCompletedEvents ?? []).filter(
    (evt) =>
      !digestedSet.has(evt.id) &&
      evt.tainted !== true &&
      evt.origin !== 'external_untrusted',
  );

  // Track clean episodes already representing an inbox event ONLY when there are
  // candidate legacyCompletedEvents that need deduplication.
  const epSourceIds = new Set<string>();
  if (candidateLegacyEvents.length > 0) {
    for (const ep of cleanEpisodes) {
      if (ep.sourceEventId) epSourceIds.add(ep.sourceEventId);
    }
    let scanAfterSeq = 0;
    let scannedEpisodes = 0;
    while (scannedEpisodes < 20_000) {
      const page = repository.listEpisodesAfterSeq(scanAfterSeq, {
        limit: 500,
        excludeTainted: true,
        excludeExternalUntrusted: true,
        characterId,
      });
      for (const ep of page) {
        if (ep.sourceEventId) epSourceIds.add(ep.sourceEventId);
      }
      scannedEpisodes += page.length;
      if (page.length < 500) break;
      const lastSeq = page[page.length - 1]?.seq ?? scanAfterSeq;
      if (lastSeq <= scanAfterSeq) break;
      scanAfterSeq = lastSeq;
    }
  }
  const legacyEvents = candidateLegacyEvents.filter((evt) => !epSourceIds.has(evt.id));

  if (
    dreamState.lastDiaryDate === diaryDate &&
    cleanEpisodes.length === 0 &&
    legacyEvents.length === 0
  ) {
    const skipped: ConsolidateResult = {
      executed: false,
      skipped: true,
      diaryDate,
      digestedCount: 0,
      batchesExecuted: 0,
      lastDigestedEpisodeSeq: cursorSeq,
      updatedNoteSlugs: [],
      updatedSlotKeys: [],
      compactedPastMessages: 0,
      rejectedSlotUpdates: [],
      rejectedSlotUpdateCount: 0,
      candidateEpisodes: 0,
      batchesPlanned: 0,
      trace: {
        diaryDate,
        stage: 'consolidate',
        digestedCount: 0,
        batchesExecuted: 0,
        updatedSlotKeys: [],
        updatedNoteSlugs: [],
        rejectedSlotUpdates: [],
        latencyMs: Number((performance.now() - startMs).toFixed(4)),
      },
    };
    return skipped;
  }

  interface DreamItem {
    readonly id: string;
    readonly source: string;
    readonly summary: string;
    readonly timestamp: string;
    readonly episode?: EpisodeRecord;
  }

  const workQueue: DreamItem[] = [
    ...cleanEpisodes.map((ep) => ({
      id: ep.id,
      source: ep.source,
      summary: `${ep.modality}: ${ep.summary}`,
      timestamp: ep.createdAt,
      episode: ep,
    })),
    ...legacyEvents.map((evt) => ({
      id: evt.id,
      source: evt.source,
      summary: evt.summary,
      timestamp: evt.timestamp,
    })),
  ];

  const batches: DreamItem[][] = [];
  if (workQueue.length === 0) {
    batches.push([]);
  } else {
    for (let i = 0; i < workQueue.length && batches.length < maxBatches; i += batchSize) {
      batches.push(workQueue.slice(i, i + batchSize));
    }
  }

  const dailyBudget = Math.max(100, options.dailyTokenBudget ?? 500_000);
  const nightlyBudgetCap = Math.max(50, Math.floor(dailyBudget * DREAMING_V2_BUDGET_RATIO));
  let tonightTokens = 0;

  const updatedNoteSlugs = new Set<string>();
  const updatedSlotKeys = new Set<string>();
  const rejectedSlotUpdates: ProvenanceAuditRecord[] = [];
  let totalDigested = 0;
  let batchesExecuted = 0;

  const existingSlotPreview = repository
    .listMentalStateSlots(characterId)
    .map((s) => {
      const activeItemsPreview = s.items
        .filter((it) => it.superseded !== true)
        .slice(0, 4)
        .map(
          (it) =>
            `${it.text.slice(0, 60)}${it.situationalScope ? ` [scope=${it.situationalScope}]` : ''}${it.resolved ? ' (resolved)' : ''}`,
        )
        .join(' | ');
      return `* ${s.slotKey}: ${s.summaryText.slice(0, 120)}${activeItemsPreview ? ` :: items=[${activeItemsPreview}]` : ''}`;
    })
    .join('\n');

  const existingNoteSummaries = await Promise.all(
    existingNotes.slice(0, 12).map(async (n) => {
      const doc = memoryStore
        ? await memoryStore.readUserNoteBySlug(n.slug).catch(() => null)
        : null;
      const excerpt = doc?.content ? ` — ${doc.content.replace(/\s+/g, ' ').slice(0, 120)}` : '';
      return `* [${n.slug}] ${n.title} (tags: ${n.tags.join(', ')})${excerpt}`;
    }),
  );

  for (let bIdx = 0; bIdx < batches.length; bIdx += 1) {
    if (options.signal?.aborted) {
      if (batchesExecuted === 0) {
        throw options.signal.reason instanceof Error
          ? options.signal.reason
          : new Error('Dreaming v2 aborted before batch execution');
      }
      break;
    }
    if (bIdx > 0 && tonightTokens >= nightlyBudgetCap) {
      break;
    }

    const batch = batches[bIdx]!;
    const batchAbort = new AbortController();
    const batchTimer = setTimeout(() => {
      batchAbort.abort(
        new Error(`Dreaming v2 batch ${bIdx + 1} timed out after ${batchTimeoutMs}ms`),
      );
    }, batchTimeoutMs);
    batchTimer.unref?.();

    const combinedSignal = options.signal
      ? AbortSignal.any([options.signal, batchAbort.signal])
      : batchAbort.signal;

    const systemParts = [
      'Distill clean owner-trusted episodes into Neeko diary highlights, Wiki-hygiene user notes (reuse existing slugs and merge incrementally), and MindMem mental-state slot updates (commitments/open_loops, goals, turning points, somatic traces, relationship residue, role stance).',
      'For each updated slot, include 3-8 short situational/semantic `triggerCues` (including indirect mood or context paraphrases that should recall this slot at 0ms online latency).',
      'Always attach valid `provenanceEpisodeIds` from the episode IDs provided in this batch. Never fabricate provenance.',
      'Durable self-profile observations (`profileEntries`: preference / stance / relationship / identity): extract only what the clean episodes in this batch directly support; each entry must cite provenanceEpisodeIds from this batch; do not invent shared experiences, preferences or relationships.',
    ];
    if (options.soulExcerpt?.trim()) {
      systemParts.push(`Persona voice & style guidance:\n${options.soulExcerpt.trim()}`);
    }

    const eventLines = batch.map(
      (item) => `- [${item.id}] [${item.source}] ${item.summary} (${item.timestamp})`,
    );
    const userParts = [`Date: ${diaryDate} (Batch ${bIdx + 1}/${batches.length})`];
    if (existingNoteSummaries.length > 0) {
      userParts.push(
        `Existing user_notes (Wiki hygiene, prefer merging):\n${existingNoteSummaries.join('\n')}`,
      );
    }
    if (existingSlotPreview) {
      userParts.push(`Existing mental_state_slots:\n${existingSlotPreview}`);
    }
    userParts.push(
      eventLines.length > 0 ? `Clean episodes:\n${eventLines.join('\n')}` : 'No new events today.',
    );

    const systemPrompt = systemParts.join('\n\n');
    const userPrompt = userParts.join('\n\n');

    let response;
    try {
      response = await llm.generateStructured({
        systemPrompt,
        messages: [{ role: 'user', content: userPrompt }],
        outputSchema: DreamingV2BatchOutputSchema,
        temperature: 0.2,
        signal: combinedSignal,
      });
    } catch (err) {
      clearTimeout(batchTimer);
      if (batchesExecuted === 0) {
        throw err;
      }
      break;
    } finally {
      clearTimeout(batchTimer);
    }

    if (combinedSignal.aborted) {
      if (batchesExecuted === 0) {
        throw combinedSignal.reason instanceof Error
          ? combinedSignal.reason
          : new Error('Dreaming v2 batch aborted before persistence');
      }
      break;
    }

    if (response.usage) {
      tonightTokens += response.usage.inputTokens + response.usage.outputTokens;
    }

    const batchIds = new Set(batch.map((b) => b.id));
    const batchEpisodeById = new Map<string, EpisodeRecord>();
    for (const item of batch) {
      if (item.episode) batchEpisodeById.set(item.episode.id, item.episode);
    }
    const digest = response.data;
    const batchNowIso = clock.nowIso();

    // Persist diary batch
    if (memoryStore) {
      const moodAnchorIso =
        dreamState.lastMoodDecayAt ?? moodFile?.state.updatedAt ?? batchNowIso;
      const elapsedMinutes = Math.max(0, (clock.nowMs() - Date.parse(moodAnchorIso)) / 60_000);
      const baseMood = moodFile?.state;
      const decayedMood = baseMood ? decayMood(baseMood, elapsedMinutes) : null;
      const moodSummary = decayedMood
        ? `valence=${decayedMood.current.valence.toFixed(2)}, arousal=${decayedMood.current.arousal.toFixed(2)}, affection=${decayedMood.current.affection.toFixed(2)}`
        : 'mood=unavailable';

      const sectionLines = [
        `## ${batchNowIso}`,
        ...digest.diaryHighlights.map((h) => `- ${h}`),
        '',
        digest.reflection,
      ];
      await memoryStore.writeOrAppendDiary({
        dateStr: diaryDate,
        title: digest.diaryTitle,
        watermarkAt: batchNowIso,
        digestedCount: batch.length,
        moodSummary,
        sectionBody: sectionLines.join('\n'),
      });

      for (const note of digest.noteUpdates) {
        // R01-F3 note provenance gate: a note update must cite at least one
        // clean episode from the current batch; otherwise it can smuggle
        // untrusted claims into durable notes / FTS recall.
        const cleanProvenance = (note.provenanceEpisodeIds ?? []).filter((id) =>
          batchIds.has(id),
        );
        if (cleanProvenance.length === 0) {
          continue;
        }
        const existingDoc = await memoryStore.readUserNoteBySlug(note.slug).catch(() => null);
        const mergedContent = existingDoc
          ? mergeUserNoteContent(existingDoc.content, note.content)
          : note.content;
        const saved = await memoryStore.upsertUserNote({
          ...note,
          tags: existingDoc
            ? Array.from(new Set([...existingDoc.tags, ...note.tags]))
            : note.tags,
          content: mergedContent,
          provenanceEpisodeIds: cleanProvenance,
        });
        repository.syncUserNoteFts(saved);
        updatedNoteSlugs.add(saved.slug);
      }

      if (decayedMood) {
        await memoryStore.saveMoodState({ ...decayedMood, updatedAt: batchNowIso });
      }
    }

    // Persist MindMem slot updates with HaluMem R02 provenance gate,
    // R06 real evidenceSessionCount and W08 FadeMem differential half-life.
    const existingSlots = repository.listMentalStateSlots(characterId);
    const existingBySlotKey = new Map(existingSlots.map((s) => [s.slotKey, s]));
    const batchRejections: ProvenanceAuditRecord[] = [];
    for (const slotUpd of digest.slotUpdates ?? []) {
      const cleanProvenance = slotUpd.provenanceEpisodeIds.filter((id) => batchIds.has(id));
      if (cleanProvenance.length === 0) {
        const audit: ProvenanceAuditRecord = {
          slotKey: slotUpd.slotKey,
          reason: 'missing_or_invalid_provenance',
          providedProvenanceEpisodeIds: [...slotUpd.provenanceEpisodeIds],
          timestamp: batchNowIso,
          summaryPreview: slotUpd.summaryText.slice(0, 120),
        };
        batchRejections.push(audit);
        rejectedSlotUpdates.push(audit);
        continue;
      }
      // Never allow a provenance ID to point to a tainted/untrusted episode.
      const providedEpisodes = repository.getEpisodesByIds(cleanProvenance, {
        excludeTainted: true,
        excludeExternalUntrusted: true,
        characterId,
      });
      const validCleanProvenance = cleanProvenance.filter((id) => {
        if (batchEpisodeById.has(id)) return true;
        return providedEpisodes.some((ep) => ep.id === id);
      });
      const isPersonalOrRelationshipSlot =
        slotUpd.slotKey.startsWith('user.') || slotUpd.slotKey.startsWith('relationship.');
      const resolvedProvEpisodes = validCleanProvenance
        .map((id) => batchEpisodeById.get(id) ?? providedEpisodes.find((ep) => ep.id === id))
        .filter((ep): ep is EpisodeRecord => ep !== undefined);
      const hasOnlyAssistantOrInferredEvidence =
        isPersonalOrRelationshipSlot &&
        resolvedProvEpisodes.length > 0 &&
        resolvedProvEpisodes.every(
          (ep) => ep.role === 'assistant' || ep.origin === 'agent_inferred',
        );
      if (validCleanProvenance.length === 0 || hasOnlyAssistantOrInferredEvidence) {
        const audit: ProvenanceAuditRecord = {
          slotKey: slotUpd.slotKey,
          reason: 'missing_or_invalid_provenance',
          providedProvenanceEpisodeIds: [...slotUpd.provenanceEpisodeIds],
          timestamp: batchNowIso,
          summaryPreview: slotUpd.summaryText.slice(0, 120),
        };
        batchRejections.push(audit);
        rejectedSlotUpdates.push(audit);
        continue;
      }

      const existingSlot = existingBySlotKey.get(slotUpd.slotKey);
      const mergedProvenanceIds = Array.from(
        new Set([...(existingSlot?.provenanceEpisodeIds ?? []), ...validCleanProvenance]),
      );
      const allProvenanceEpisodes = repository.getEpisodesByIds(mergedProvenanceIds, {
        excludeTainted: true,
        excludeExternalUntrusted: true,
        characterId,
      });
      const provenanceEpisodeMap = new Map(
        allProvenanceEpisodes.map((ep) => [ep.id, ep]),
      );
      for (const ep of batchEpisodeById.values()) {
        if (mergedProvenanceIds.includes(ep.id)) provenanceEpisodeMap.set(ep.id, ep);
      }
      const sessionCount = computeEvidenceSessionCount(
        Array.from(provenanceEpisodeMap.values()),
      );
      const evidenceSessionCount =
        sessionCount > 0 ? sessionCount : Math.max(1, existingSlot?.evidenceSessionCount ?? 1);

      // R06: hypothesis -> observation promotion (and sensitive core-slot upgrades)
      // requires >= 2 independent evidence sessions.
      let effectiveKind = slotUpd.epistemicKind;
      let effectiveConfidence = slotUpd.confidence;
      if (
        slotUpd.epistemicKind === 'observation' &&
        evidenceSessionCount < 2 &&
        (existingSlot?.epistemicKind !== 'observation' ||
          SENSITIVE_CORE_SLOTS.has(slotUpd.slotKey))
      ) {
        effectiveKind = 'hypothesis';
        effectiveConfidence = Math.min(slotUpd.confidence, 0.55);
      }

      const earliestProvenanceIso =
        Array.from(provenanceEpisodeMap.values())
          .map((ep) => ep.createdAt)
          .sort()[0] ?? batchNowIso;

      const mappedItems: MentalSlotItem[] = slotUpd.items.map((it) => {
        const halfLife =
          it.decayHalfLifeDays ??
          classifyDecayHalfLifeDays({
            slotKey: slotUpd.slotKey,
            text: it.text,
            lexicon: options.lexicon,
          });
        const salience =
          it.salience ??
          defaultFadeMemSalience(slotUpd.slotKey, it.text, options.lexicon);
        const downgradedToHypothesis =
          effectiveKind === 'hypothesis' &&
          it.epistemicKind === 'observation' &&
          slotUpd.epistemicKind === 'observation' &&
          evidenceSessionCount < 2;
        return {
          ...it,
          episodeIds: it.episodeIds.filter((id) => batchIds.has(id)),
          epistemicKind: downgradedToHypothesis ? 'hypothesis' : it.epistemicKind,
          confidence: downgradedToHypothesis
            ? Math.min(0.55, Math.min(1, Math.max(0, it.confidence)))
            : Math.min(1, Math.max(0, it.confidence)),
          updatedAt: batchNowIso,
          validFrom: it.validFrom ?? earliestProvenanceIso,
          ...(it.situationalScope ? { situationalScope: it.situationalScope } : {}),
          ...(it.superseded !== undefined ? { superseded: it.superseded } : {}),
          ...(it.supersededBy !== undefined ? { supersededBy: it.supersededBy } : {}),
          ...(it.validUntil !== undefined ? { validUntil: it.validUntil } : {}),
          ...(it.lastMentionedAt !== undefined
            ? { lastMentionedAt: it.lastMentionedAt }
            : {}),
          ...(it.mentionCount !== undefined ? { mentionCount: it.mentionCount } : {}),
          salience,
          decayHalfLifeDays: halfLife,
        };
      });
      // Situational coexistence (B8): preserve active items from other explicit
      // situationalScopes AND protect unscoped baseline items when an incoming
      // update only supplies scoped situational items.
      const existingActiveItems = (existingSlot?.items ?? []).filter(
        (item) => item.superseded !== true,
      );
      const incomingScopes = new Set(
        mappedItems
          .map((item) => item.situationalScope)
          .filter((scope): scope is string => typeof scope === 'string'),
      );
      const incomingHasUnscopedItem = mappedItems.some(
        (item) => typeof item.situationalScope !== 'string',
      );
      const incomingOnlyScoped = incomingScopes.size > 0 && !incomingHasUnscopedItem;
      const preservedOtherScopeItems = existingActiveItems.filter((item) => {
        if (mappedItems.some((incoming) => incoming.text.trim() === item.text.trim())) {
          return false;
        }
        if (typeof item.situationalScope === 'string') {
          return !incomingScopes.has(item.situationalScope);
        }
        return incomingOnlyScoped;
      });
      const baseStoredItems: MentalSlotItem[] =
        mappedItems.length > 0
          ? mappedItems
          : [
              {
                text: slotUpd.summaryText,
                epistemicKind: effectiveKind,
                confidence: effectiveConfidence,
                episodeIds: validCleanProvenance,
                updatedAt: batchNowIso,
                validFrom: earliestProvenanceIso,
                salience: defaultFadeMemSalience(
                  slotUpd.slotKey,
                  slotUpd.summaryText,
                  options.lexicon,
                ),
                decayHalfLifeDays: classifyDecayHalfLifeDays({
                  slotKey: slotUpd.slotKey,
                  text: slotUpd.summaryText,
                  lexicon: options.lexicon,
                }),
              },
            ];
      const itemsForStorage: MentalSlotItem[] = [
        ...baseStoredItems,
        ...preservedOtherScopeItems,
      ];

      const savedSlot = repository.upsertMentalStateSlot({
        slotKey: slotUpd.slotKey,
        summaryText: slotUpd.summaryText,
        items: itemsForStorage,
        epistemicKind: effectiveKind,
        confidence: effectiveConfidence,
        evidenceSessionCount,
        modeAffinity: slotUpd.modeAffinity,
        characterId,
        triggerCues:
          slotUpd.triggerCues.length > 0
            ? slotUpd.triggerCues
            : existingSlot?.triggerCues ?? [],
        provenanceEpisodeIds: mergedProvenanceIds,
        updatedAt: batchNowIso,
      });
      updatedSlotKeys.add(savedSlot.slotKey);
    }
    if (batchRejections.length > 0) {
      appendProvenanceAudit(repository, batchRejections);
    }

    // M3 R4: LLM-extracted self-profile observations, provenance-gated and
    // merged with idempotent match / conflict supersede (history retained).
    const extractedEntries = (digest.profileEntries ?? [])
      .map((entry) => ({
        axis: entry.axis,
        summary: entry.summary,
        confidence: entry.confidence,
        provenanceEpisodeIds: entry.provenanceEpisodeIds.filter((id) => batchIds.has(id)),
      }))
      .filter((entry) => entry.provenanceEpisodeIds.length > 0);
    if (extractedEntries.length > 0) {
      mergeExtractedProfileEntries({
        repository,
        entries: extractedEntries,
        characterId,
        nowIso: batchNowIso,
      });
    }

    const maxSeqInBatch = batch.reduce(
      (maxSeq, item) => (item.episode && item.episode.seq > maxSeq ? item.episode.seq : maxSeq),
      cursorSeq,
    );
    cursorSeq = maxSeqInBatch;
    totalDigested += batch.length;
    batchesExecuted += 1;

    if (useFileDreamState && memoryStore) {
      await memoryStore.saveDreamingState({
        lastDigestedEventId: batch.at(-1)?.id ?? dreamState.lastDigestedEventId,
        lastDigestedAt: batchNowIso,
        lastDiaryDate: diaryDate,
        lastMoodDecayAt: batchNowIso,
        newDigestedIds: batch.map((b) => b.id),
        lastDigestedEpisodeSeq: cursorSeq,
      });
    } else {
      repository.setSystemState(dreamStateMetaKey, {
        lastDigestedEventId: batch.at(-1)?.id ?? dreamState.lastDigestedEventId,
        lastDigestedAt: batchNowIso,
        lastDiaryDate: diaryDate,
        lastMoodDecayAt: batchNowIso,
        digestedEventIds: Array.from(
          new Set([...digestedSet, ...batch.map((b) => b.id)]),
        ).slice(-500),
        lastDigestedEpisodeSeq: cursorSeq,
      });
    }

    if (bIdx + 1 < batches.length) {
      await yieldEventLoop();
    }
  }

  const compactedPastMessages = memoryStore ? await memoryStore.compactPastMessages() : 0;
  const updatedSlotKeysArr = Array.from(updatedSlotKeys);
  const updatedNoteSlugsArr = Array.from(updatedNoteSlugs);
  const trace: DreamingTrace = {
    diaryDate,
    stage: 'consolidate',
    digestedCount: totalDigested,
    batchesExecuted,
    updatedSlotKeys: updatedSlotKeysArr,
    updatedNoteSlugs: updatedNoteSlugsArr,
    rejectedSlotUpdates,
    latencyMs: Number((performance.now() - startMs).toFixed(4)),
  };
  try {
    options.traceSink?.onDreamingTrace?.(trace);
  } catch {
    // Observability must never break consolidation.
  }

  return {
    executed: true,
    skipped: false,
    diaryDate,
    digestedCount: totalDigested,
    batchesExecuted,
    lastDigestedEpisodeSeq: cursorSeq,
    updatedNoteSlugs: updatedNoteSlugsArr,
    updatedSlotKeys: updatedSlotKeysArr,
    compactedPastMessages,
    rejectedSlotUpdates,
    rejectedSlotUpdateCount: rejectedSlotUpdates.length,
    candidateEpisodes: cleanEpisodes.length,
    batchesPlanned: batches.length,
    trace,
  };
}

export const DEFAULT_DREAMING_LEXICON = NEEKO_DOMAIN_LEXICON;
export const runDreamingV2 = runChunkedDreamingV2;
