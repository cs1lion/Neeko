import { SpanKind, SpanStatusCode, type Tracer } from '@opentelemetry/api';
import {
  DreamingDigestOutputSchema,
  mergeUserNoteContent,
  type DreamingEventInput,
  type FileMemoryStore,
} from '@neeko/memory';
import {
  decayMood,
  EpistemicKindSchema,
  MemoryModeAffinitySchema,
  systemClock,
  type Clock,
  type EpisodeRecord,
  type ReasoningModelProvider,
} from '@neeko/protocol';
import { ATTR, hashContent, serializeAndTruncate, shouldCaptureContent, SPAN_NAMES } from '@neeko/telemetry';
import { z } from 'zod';
import type { BrainStore } from './brain-store.js';

export const DREAMING_V2_BATCH_SIZE = 40;
export const DREAMING_V2_BATCH_TIMEOUT_MS = 25_000;
export const DREAMING_V2_MAX_BATCHES_PER_NIGHT = 3;
export const DREAMING_V2_BUDGET_RATIO = 0.10;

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
      }),
    )
    .default([]),
  epistemicKind: EpistemicKindSchema.default('observation'),
  confidence: z.number().min(0).max(1).default(0.8),
  modeAffinity: MemoryModeAffinitySchema.optional(),
  triggerCues: z.array(z.string().min(1)).max(12).default([]),
  provenanceEpisodeIds: z.array(z.string().min(1)).default([]),
});

export const DreamingV2BatchOutputSchema = DreamingDigestOutputSchema.extend({
  slotUpdates: z.array(DreamingV2SlotUpdateSchema).default([]),
});
export type DreamingV2BatchOutput = z.infer<typeof DreamingV2BatchOutputSchema>;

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
  /** Backwards-compatible fallback events for legacy inbox-only callers. */
  readonly legacyCompletedEvents?: readonly DreamingEventInput[];
}

export interface ChunkedDreamingV2Result {
  readonly executed: boolean;
  readonly skipped: boolean;
  readonly diaryDate: string;
  readonly digestedCount: number;
  readonly batchesExecuted: number;
  readonly lastDigestedEpisodeSeq: number;
  readonly updatedNoteSlugs: readonly string[];
  readonly updatedSlotKeys: readonly string[];
  readonly compactedPastMessages: number;
}

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

/**
 * Chunked, cursor-anchored Dreaming v2 (#68):
 * - Processes clean episodes (`tainted = 0 AND origin != 'external_untrusted'`) in batches of <= 40.
 * - Enforces hard 18s per-batch AbortSignal, <= 3 batches/night, and <= 10% daily token budget.
 * - Yields `setImmediate` between batches so live `user_im` is never starved.
 * - Distills BOTH Wiki-hygiene notes (read-before-write incremental merge) AND 21-slot MindMem state
 *   (commitments, turning points, somatic traces, role stance), advancing cursor ONLY after commit.
 */
export async function runChunkedDreamingV2(
  options: RunChunkedDreamingV2Options,
): Promise<ChunkedDreamingV2Result> {
  const clock = options.clock ?? systemClock;
  const nowIso = clock.nowIso();
  const diaryDate = options.diaryDate ?? nowIso.slice(0, 10);
  const batchSize = Math.max(1, Math.min(DREAMING_V2_BATCH_SIZE, options.batchSize ?? DREAMING_V2_BATCH_SIZE));
  const maxBatches = Math.max(1, options.maxBatchesPerNight ?? DREAMING_V2_MAX_BATCHES_PER_NIGHT);
  const batchTimeoutMs = Math.max(50, Math.min(60_000, options.batchTimeoutMs ?? DREAMING_V2_BATCH_TIMEOUT_MS));

  const [dreamState, moodFile, existingNotes] = await Promise.all([
    options.memoryStore.loadDreamingState(),
    options.memoryStore.loadLiveMoodState(clock),
    options.memoryStore.listUserNoteIndex(),
  ]);

  let cursorSeq = dreamState.lastDigestedEpisodeSeq ?? 0;
  const digestedSet = new Set(dreamState.digestedEventIds);

  const cleanEpisodes = options.brainStore.listEpisodesAfterSeq(cursorSeq, {
    limit: batchSize * maxBatches,
    excludeTainted: true,
    excludeExternalUntrusted: true,
  });

  // Track clean episodes already representing an inbox event across ALL seqs:
  // an episode written with a canonical id (e.g. ep_collab_approval_*) for an
  // event is consumed once; without this, the legacy event resurfaces after the
  // episode cursor advances past it and breaks same-day Dreaming idempotency.
  const epSourceIds = new Set<string>();
  for (const ep of cleanEpisodes) {
    if (ep.sourceEventId) epSourceIds.add(ep.sourceEventId);
  }
  let scanAfterSeq = 0;
  let scannedEpisodes = 0;
  while (scannedEpisodes < 20_000) {
    const page = options.brainStore.listEpisodesAfterSeq(scanAfterSeq, {
      limit: 500,
      excludeTainted: true,
      excludeExternalUntrusted: true,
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
  const legacyEvents = (options.legacyCompletedEvents ?? []).filter(
    (evt) =>
      !digestedSet.has(evt.id) &&
      !epSourceIds.has(evt.id) &&
      evt.tainted !== true &&
      evt.origin !== 'external_untrusted',
  );

  // Strict same-day idempotency when no new clean episodes or legacy events exist
  if (dreamState.lastDiaryDate === diaryDate && cleanEpisodes.length === 0 && legacyEvents.length === 0) {
    return {
      executed: false,
      skipped: true,
      diaryDate,
      digestedCount: 0,
      batchesExecuted: 0,
      lastDigestedEpisodeSeq: cursorSeq,
      updatedNoteSlugs: [],
      updatedSlotKeys: [],
      compactedPastMessages: 0,
    };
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

  // If queue is empty (e.g., first-ever dreaming run on an empty day), run 1 quiet reflection batch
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
  let totalDigested = 0;
  let batchesExecuted = 0;

  const existingSlotPreview = options.brainStore
    .listMentalStateSlots('neeko')
    .slice(0, 12)
    .map((s) => `* ${s.slotKey}: ${s.summaryText.slice(0, 100)}`)
    .join('\n');

  const existingNoteSummaries = await Promise.all(
    existingNotes.slice(0, 12).map(async (n) => {
      const doc = await options.memoryStore.readUserNoteBySlug(n.slug).catch(() => null);
      const excerpt = doc?.content ? ` — ${doc.content.replace(/\s+/g, ' ').slice(0, 120)}` : '';
      return `* [${n.slug}] ${n.title} (tags: ${n.tags.join(', ')})${excerpt}`;
    }),
  );

  const runConsolidation = async (): Promise<ChunkedDreamingV2Result> => {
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
      batchAbort.abort(new Error(`Dreaming v2 batch ${bIdx + 1} timed out after ${batchTimeoutMs}ms`));
    }, batchTimeoutMs);
    batchTimer.unref?.();

    const combinedSignal = options.signal
      ? AbortSignal.any([options.signal, batchAbort.signal])
      : batchAbort.signal;

    const systemParts = [
      'Distill clean owner-trusted episodes into Neeko diary highlights, Wiki-hygiene user notes (reuse existing slugs and merge incrementally), and MindMem mental-state slot updates (commitments/open_loops, goals, turning points, somatic traces, relationship residue, role stance).',
      'For each updated slot, include 3-8 short situational/semantic `triggerCues` (including indirect mood or context paraphrases that should recall this slot at 0ms online latency).',
      'Always attach valid `provenanceEpisodeIds` from the episode IDs provided in this batch.',
    ];
    if (options.soulExcerpt?.trim()) {
      systemParts.push(`Persona voice & style guidance:\n${options.soulExcerpt.trim()}`);
    }

    const eventLines = batch.map(
      (item) => `- [${item.id}] [${item.source}] ${item.summary} (${item.timestamp})`,
    );
    const userParts = [`Date: ${diaryDate} (Batch ${bIdx + 1}/${batches.length})`];
    if (existingNoteSummaries.length > 0) {
      userParts.push(`Existing user_notes (Wiki hygiene, prefer merging):\n${existingNoteSummaries.join('\n')}`);
    }
    if (existingSlotPreview) {
      userParts.push(`Existing mental_state_slots:\n${existingSlotPreview}`);
    }
    userParts.push(
      eventLines.length > 0 ? `Clean episodes:\n${eventLines.join('\n')}` : 'No new events today.',
    );

    const systemPrompt = systemParts.join('\n\n');
    const userPrompt = userParts.join('\n\n');
    const invokeBatchLlm = async () => {
      const runCall = () =>
        options.reasoningProvider.generateStructured({
          systemPrompt,
          messages: [{ role: 'user', content: userPrompt }],
          outputSchema: DreamingV2BatchOutputSchema,
          temperature: 0.2,
          signal: combinedSignal,
        });

      if (!options.tracer) {
        return runCall();
      }
      let started = false;
      try {
        return await options.tracer.startActiveSpan(
          SPAN_NAMES.GEN_AI_CHAT,
          {
            kind: SpanKind.CLIENT,
            attributes: {
              [ATTR.GEN_AI_SYSTEM]: options.reasoningProvider.providerId,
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
                // ignore
              }
              throw err;
            } finally {
              try {
                span.end();
              } catch {
                // ignore
              }
            }
          },
        );
      } catch (err) {
        if (started) throw err;
        return runCall();
      }
    };

    let response;
    try {
      response = await invokeBatchLlm();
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
    const digest = response.data;
    const batchNowIso = clock.nowIso();
    const moodAnchorIso = dreamState.lastMoodDecayAt ?? moodFile.state.updatedAt;
    const elapsedMinutes = Math.max(0, (clock.nowMs() - Date.parse(moodAnchorIso)) / 60_000);
    const decayedMood = decayMood(moodFile.state, elapsedMinutes);
    const moodSummary = `valence=${decayedMood.current.valence.toFixed(2)}, arousal=${decayedMood.current.arousal.toFixed(2)}, affection=${decayedMood.current.affection.toFixed(2)}`;

    // Persist diary batch
    const sectionLines = [
      `## ${batchNowIso}`,
      ...digest.diaryHighlights.map((h) => `- ${h}`),
      '',
      digest.reflection,
    ];
    await options.memoryStore.writeOrAppendDiary({
      dateStr: diaryDate,
      title: digest.diaryTitle,
      watermarkAt: batchNowIso,
      digestedCount: batch.length,
      moodSummary,
      sectionBody: sectionLines.join('\n'),
    });

    // Incrementally merge user notes + sync FTS5.
    // R01-F3 provenance gate: a note update must cite at least one clean
    // episode from the current batch; otherwise it can smuggle untrusted claims
    // into durable notes / FTS recall.
    for (const note of digest.noteUpdates) {
      const cleanProvenance = (note.provenanceEpisodeIds ?? []).filter((id) => batchIds.has(id));
      if (cleanProvenance.length === 0) {
        continue;
      }
      const existingDoc = await options.memoryStore.readUserNoteBySlug(note.slug).catch(() => null);
      const mergedContent = existingDoc
        ? mergeUserNoteContent(existingDoc.content, note.content)
        : note.content;
      const saved = await options.memoryStore.upsertUserNote({
        ...note,
        tags: existingDoc ? Array.from(new Set([...existingDoc.tags, ...note.tags])) : note.tags,
        content: mergedContent,
        provenanceEpisodeIds: cleanProvenance,
      });
      options.brainStore.syncUserNoteFts(saved);
      updatedNoteSlugs.add(saved.slug);
    }

    // Persist MindMem slot updates anchored strictly to clean batch episodes.
    // R02 / HaluMem provenance gate: never fabricate provenance from unrelated
    // batch episodes; drop any update with zero valid clean provenance.
    for (const slotUpd of digest.slotUpdates ?? []) {
      const cleanProvenance = slotUpd.provenanceEpisodeIds.filter((id) => batchIds.has(id));
      if (cleanProvenance.length === 0) {
        continue;
      }
      const savedSlot = options.brainStore.upsertMentalStateSlot({
        slotKey: slotUpd.slotKey,
        summaryText: slotUpd.summaryText,
        items: slotUpd.items.map((it) => ({
          ...it,
          episodeIds: it.episodeIds.filter((id) => batchIds.has(id)),
          updatedAt: batchNowIso,
        })),
        epistemicKind: slotUpd.epistemicKind,
        confidence: slotUpd.confidence,
        modeAffinity: slotUpd.modeAffinity,
        triggerCues: slotUpd.triggerCues,
        provenanceEpisodeIds: cleanProvenance,
        updatedAt: batchNowIso,
      });
      updatedSlotKeys.add(savedSlot.slotKey);
    }

    const maxSeqInBatch = batch.reduce(
      (maxSeq, item) => (item.episode && item.episode.seq > maxSeq ? item.episode.seq : maxSeq),
      cursorSeq,
    );
    cursorSeq = maxSeqInBatch;
    totalDigested += batch.length;
    batchesExecuted += 1;

    await options.memoryStore.saveMoodState({ ...decayedMood, updatedAt: batchNowIso });
    await options.memoryStore.saveDreamingState({
      lastDigestedEventId: batch.at(-1)?.id ?? dreamState.lastDigestedEventId,
      lastDigestedAt: batchNowIso,
      lastDiaryDate: diaryDate,
      lastMoodDecayAt: batchNowIso,
      newDigestedIds: batch.map((b) => b.id),
      lastDigestedEpisodeSeq: cursorSeq,
    });

    if (bIdx + 1 < batches.length) {
      await yieldEventLoop();
    }
  }

  const compactedPastMessages = await options.memoryStore.compactPastMessages();

  return {
    executed: true,
    skipped: false,
    diaryDate,
    digestedCount: totalDigested,
    batchesExecuted,
    lastDigestedEpisodeSeq: cursorSeq,
    updatedNoteSlugs: Array.from(updatedNoteSlugs),
    updatedSlotKeys: Array.from(updatedSlotKeys),
    compactedPastMessages,
  };
  };

  if (!options.tracer) {
    return runConsolidation();
  }

  return options.tracer.startActiveSpan(
    SPAN_NAMES.MEMORY_CONSOLIDATE,
    {
      kind: SpanKind.INTERNAL,
      attributes: {
        'neeko.dreaming.diary_date': diaryDate,
        'neeko.dreaming.candidate_episodes': cleanEpisodes.length,
        'neeko.dreaming.batches_planned': batches.length,
      },
    },
    async (span) => {
      try {
        const result = await runConsolidation();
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
          // ignore
        }
        span.end();
        throw err;
      }
    },
  );
}
