import {
  decayMood,
  systemClock,
  type Clock,
  type ReasoningModelProvider,
  type ReasoningStructuredRequest,
  type ReasoningStructuredResponse,
  type ReasoningToolRequest,
  type ReasoningToolResponse,
} from '@neeko/protocol';
import type { FileMemoryStore } from './memory-store.js';
import {
  DreamingDigestOutputSchema,
  type DreamingDigestOutput,
  type DreamingEventInput,
} from './schemas.js';

/**
 * Deterministic, zero-network ReasoningModelProvider stub for offline testing
 * and Phase 3/4 scaffolding before plugging in an external LLM vendor adapter.
 */
export class StubReasoningProvider implements ReasoningModelProvider {
  public readonly providerId = 'stub-deterministic-reasoning';

  public async generateStructured<TOutput>(
    request: ReasoningStructuredRequest<TOutput>,
  ): Promise<ReasoningStructuredResponse<TOutput>> {
    const lastUserMessage = [...request.messages].reverse().find((m) => m.role === 'user')?.content ?? '';

    const candidateLines = lastUserMessage
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('- '))
      .map((line) => line.slice(2).trim())
      .filter((line) => line.length > 0);

    const candidateEpisodeIds = Array.from(
      new Set(
        candidateLines
          .map((line) => /^\[([^\]\s]+)\]/.exec(line)?.[1])
          .filter((id): id is string => Boolean(id)),
      ),
    );

    const highlights =
      candidateLines.length > 0 ? candidateLines.slice(0, 6) : ['今天云端小房间很安静，正常巡检完成。'];

    const noteUpdates: DreamingDigestOutput['noteUpdates'] = [];
    if (candidateLines.some((line) => line.toLowerCase().includes('ci'))) {
      noteUpdates.push({
        slug: 'ci-patterns',
        title: 'CI 与构建观察记录',
        tags: ['ci', 'github', 'dreaming'],
        summary: '记录近期仓库 CI 波动与主人修补节奏。',
        content: `近期夜间 Dreaming 整理：\n${highlights.map((h) => `- ${h}`).join('\n')}`,
        ...(candidateEpisodeIds.length > 0
          ? { provenanceEpisodeIds: candidateEpisodeIds }
          : {}),
      });
    }
    const roomLines = candidateLines.filter((line) => line.includes('[room_interaction]'));
    if (roomLines.length > 0) {
      noteUpdates.push({
        slug: 'room-habits',
        title: '小房间互动与生活习惯',
        tags: ['room', 'habits', 'dreaming'],
        summary: '记录主人在 3D 小房间里的互动偏好与 Neeko 的情绪反应。',
        content: `近期小房间互动回顾：\n${roomLines.map((h) => `- ${h}`).join('\n')}`,
        ...(candidateEpisodeIds.length > 0
          ? { provenanceEpisodeIds: candidateEpisodeIds }
          : {}),
      });
    }

    const digest: DreamingDigestOutput = {
      diaryTitle: 'Neeko 的夜间观察日记',
      diaryHighlights: highlights,
      reflection:
        candidateLines.length > 0
          ? `今天一共记下了 ${candidateLines.length} 件值得留意的小事，等主人醒来再自然接话。`
          : '今天没有太多吵闹的新事，房间灯光刚刚好，继续保持基线观察。',
      noteUpdates,
    };

    const parsed = request.outputSchema.parse(digest);
    return {
      data: parsed,
      usage: { inputTokens: 0, outputTokens: 0 },
    };
  }

  public async generateWithTools(_request: ReasoningToolRequest): Promise<ReasoningToolResponse> {
    return {
      text: 'Structured stub tool response',
      toolCalls: [],
      usage: { inputTokens: 0, outputTokens: 0 },
    };
  }
}

export interface ExistingNoteSummary {
  readonly slug: string;
  readonly title: string;
  readonly tags: readonly string[];
}

/**
 * Minimal, dependency-free span surface (#77). `@neeko/memory` must stay
 * offline-testable and must not depend on `@neeko/telemetry` / OTel, so the
 * caller injects an OTel-compatible tracer and this module only touches the
 * tiny subset it needs.
 */
export interface DreamingSpanLike {
  setAttribute(key: string, value: string | number | boolean): void;
  recordException(error: Error): void;
  setStatus(status: { code: number }): void;
  end(): void;
}

export interface DreamingTracerLike {
  startActiveSpan<T>(
    name: string,
    options: {
      kind?: number;
      attributes?: Record<string, string | number | boolean>;
    },
    fn: (span: DreamingSpanLike) => Promise<T>,
  ): Promise<T>;
}

/** `SpanStatusCode.ERROR` without importing OTel into `@neeko/memory`. */
const SPAN_STATUS_ERROR = 2;
/** `SpanKind.CLIENT` without importing OTel into `@neeko/memory`. */
const SPAN_KIND_CLIENT = 3;

/**
 * Incrementally merges newly distilled note content into an existing note without
 * blind-overwriting prior knowledge or duplicating identical lines.
 */
export function mergeUserNoteContent(existingContent: string, incomingContent: string): string {
  const existingTrimmed = existingContent.trim();
  const incomingTrimmed = incomingContent.trim();
  if (!existingTrimmed) return incomingTrimmed;
  if (!incomingTrimmed) return existingTrimmed;
  if (incomingTrimmed.includes(existingTrimmed)) return incomingTrimmed;
  if (existingTrimmed.includes(incomingTrimmed)) return existingTrimmed;

  const existingLines = new Set(
    existingTrimmed
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0),
  );
  const novelLines = incomingTrimmed
    .split('\n')
    .filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return false;
      return !existingLines.has(trimmed);
    });

  if (novelLines.length === 0) {
    return existingTrimmed;
  }
  return `${existingTrimmed}\n\n${novelLines.join('\n')}`;
}

export interface RunNightlyDreamingOptions {
  readonly memoryStore: FileMemoryStore;
  readonly reasoningProvider: ReasoningModelProvider;
  readonly events: readonly DreamingEventInput[];
  readonly clock?: Clock;
  readonly diaryDate?: string;
  readonly soulExcerpt?: string;
  readonly existingNoteSummaries?: readonly ExistingNoteSummary[];
  /**
   * Optional OTel-compatible tracer. When provided, the single Dreaming LLM
   * call is wrapped in a `gen_ai.chat` span with model + token usage (#77).
   */
  readonly tracer?: DreamingTracerLike;
  /** Hard AbortSignal to cancel the underlying LLM call and prevent zombie writes on timeout (#66). */
  readonly signal?: AbortSignal;
}

export interface NightlyDreamingResult {
  readonly executed: boolean;
  readonly skipped: boolean;
  readonly diaryDate: string;
  readonly digestedCount: number;
  readonly updatedNoteSlugs: readonly string[];
  readonly compactedPastMessages: number;
}

/**
 * Wraps the single Dreaming LLM call in a lightweight `gen_ai.chat` span
 * (model + duration + input/output/cached tokens + error). Attribute keys
 * mirror `@neeko/telemetry` ATTR values without importing that package.
 * Never throws on telemetry failure: the Dreaming pipeline keeps running.
 */
async function withDreamingChatSpan(
  tracer: DreamingTracerLike,
  providerId: string,
  run: () => Promise<ReasoningStructuredResponse<DreamingDigestOutput>>,
): Promise<ReasoningStructuredResponse<DreamingDigestOutput>> {
  let started = false;
  try {
    return await tracer.startActiveSpan(
      'gen_ai.chat',
      {
        kind: SPAN_KIND_CLIENT,
        attributes: {
          'gen_ai.system': providerId,
          'neeko.brain.stage': 'dreaming',
        },
      },
      async (span) => {
        started = true;
        try {
          const response = await run();
          const usage = response.usage;
          if (usage) {
            // cachedInputTokens stays separate; never folded into inputTokens.
            span.setAttribute('gen_ai.usage.input_tokens', usage.inputTokens);
            span.setAttribute('gen_ai.usage.output_tokens', usage.outputTokens);
            if (typeof usage.cachedInputTokens === 'number') {
              span.setAttribute(
                'gen_ai.usage.cache_read_input_tokens',
                usage.cachedInputTokens,
              );
            }
          }
          return response;
        } catch (err) {
          try {
            span.recordException(err instanceof Error ? err : new Error(String(err)));
            span.setStatus({ code: SPAN_STATUS_ERROR });
          } catch {
            // non-fatal
          }
          throw err;
        } finally {
          try {
            span.end();
          } catch {
            // non-fatal
          }
        }
      },
    );
  } catch (err) {
    // Tracer blew up before running the call: degrade to an untraced call.
    // If `run()` itself threw, `started` is true and the error must propagate.
    if (started) throw err;
    return run();
  }
}

/**
 * Runs the 4-step idempotent nightly Dreaming pipeline:
 * 1) Distill incremental events past the watermark into `diary/YYYY-MM-DD.md`
 * 2) Upsert distilled topic notes under `user_notes/`
 * 3) Compact `past_messages.json`
 * 4) Decay `mood_state.json` once and advance `dreaming_state.json`
 */
export async function runNightlyDreaming(
  options: RunNightlyDreamingOptions,
): Promise<NightlyDreamingResult> {
  const clock = options.clock ?? systemClock;
  const nowIso = clock.nowIso();
  const diaryDate = options.diaryDate ?? nowIso.slice(0, 10);

  const [dreamState, moodFile] = await Promise.all([
    options.memoryStore.loadDreamingState(),
    options.memoryStore.loadMoodState(),
  ]);

  const digestedSet = new Set(dreamState.digestedEventIds);
  const incrementalEvents = options.events.filter(
    (evt) =>
      !digestedSet.has(evt.id) &&
      evt.tainted !== true &&
      evt.origin !== 'external_untrusted',
  );

  // Strict same-day idempotency: if already digested today and no new events exist, no-op
  if (dreamState.lastDiaryDate === diaryDate && incrementalEvents.length === 0) {
    return {
      executed: false,
      skipped: true,
      diaryDate,
      digestedCount: 0,
      updatedNoteSlugs: [],
      compactedPastMessages: 0,
    };
  }

  if (options.signal?.aborted) {
    throw options.signal.reason instanceof Error
      ? options.signal.reason
      : new Error('Nightly dreaming aborted before execution');
  }

  const eventLines = incrementalEvents.map(
    (evt) => `- [${evt.source}] ${evt.summary} (${evt.timestamp})`,
  );

  const systemParts = [
    'Distill today events into Neeko diary highlights, brief reflection, and optional user notes. Preserve any [room_interaction] highlights in the diary and distill recurring room habits into a "room-habits" note. When updating an existing user note, preserve valid historical entries and merge incrementally rather than overwriting.',
  ];
  if (options.soulExcerpt && options.soulExcerpt.trim().length > 0) {
    systemParts.push(`Persona voice & style guidance:\n${options.soulExcerpt.trim()}`);
  }

  const userParts: string[] = [`Date: ${diaryDate}`];
  if (options.existingNoteSummaries && options.existingNoteSummaries.length > 0) {
    const loadedNotes = await Promise.all(
      options.existingNoteSummaries.slice(0, 12).map(async (n) => {
        const doc = await options.memoryStore.readUserNoteBySlug(n.slug).catch(() => null);
        const excerpt = doc?.content ? ` — ${doc.content.replace(/\s+/g, ' ').slice(0, 140)}` : '';
        return `* [${n.slug}] ${n.title} (tags: ${n.tags.join(', ')})${excerpt}`;
      }),
    );
    userParts.push(
      `Existing user_notes index (read-before-write; reuse existing slugs and merge incrementally):\n${loadedNotes.join('\n')}`,
    );
  }
  userParts.push(
    eventLines.length > 0
      ? `Incremental events:\n${eventLines.join('\n')}`
      : 'No new events today.',
  );

  const runDigest = async (): Promise<ReasoningStructuredResponse<DreamingDigestOutput>> =>
    options.reasoningProvider.generateStructured({
      systemPrompt: systemParts.join('\n\n'),
      messages: [
        {
          role: 'user',
          content: userParts.join('\n\n'),
        },
      ],
      outputSchema: DreamingDigestOutputSchema,
      temperature: 0.2,
      ...(options.signal ? { signal: options.signal } : {}),
    });

  const response = options.tracer
    ? await withDreamingChatSpan(options.tracer, options.reasoningProvider.providerId, runDigest)
    : await runDigest();

  // Guard against zombie disk writes if timeout/abort fired while response was in flight (#66)
  if (options.signal?.aborted) {
    throw options.signal.reason instanceof Error
      ? options.signal.reason
      : new Error('Nightly dreaming aborted before persisting memory');
  }

  const digest = response.data;
  const moodAnchorIso = dreamState.lastMoodDecayAt ?? moodFile.state.updatedAt;
  const elapsedMinutes = Math.max(0, (clock.nowMs() - Date.parse(moodAnchorIso)) / 60_000);
  const decayedMood = decayMood(moodFile.state, elapsedMinutes);
  const moodSummary = `valence=${decayedMood.current.valence.toFixed(2)}, arousal=${decayedMood.current.arousal.toFixed(2)}, affection=${decayedMood.current.affection.toFixed(2)}`;

  const sectionLines = [
    `## ${nowIso}`,
    ...digest.diaryHighlights.map((item) => `- ${item}`),
    '',
    digest.reflection,
  ];

  // Step 1: Write or append diary/YYYY-MM-DD.md
  await options.memoryStore.writeOrAppendDiary({
    dateStr: diaryDate,
    title: digest.diaryTitle,
    watermarkAt: nowIso,
    digestedCount: incrementalEvents.length,
    moodSummary,
    sectionBody: sectionLines.join('\n'),
  });

  // Step 2: Incrementally merge & update user_notes/ + _index.json (never blind-overwrite)
  const updatedNoteSlugs: string[] = [];
  for (const note of digest.noteUpdates) {
    const existingDoc = await options.memoryStore.readUserNoteBySlug(note.slug).catch(() => null);
    const mergedContent = existingDoc
      ? mergeUserNoteContent(existingDoc.content, note.content)
      : note.content;
    const saved = await options.memoryStore.upsertUserNote({
      ...note,
      tags: existingDoc
        ? Array.from(new Set([...existingDoc.tags, ...note.tags]))
        : note.tags,
      content: mergedContent,
    });
    updatedNoteSlugs.push(saved.slug);
  }

  // Step 3: Compact past_messages.json
  const compactedPastMessages = await options.memoryStore.compactPastMessages();

  // Step 4: Decay mood_state once, export human-readable JSON checkpoint, and advance dreaming_state.json watermark
  await options.memoryStore.saveMoodState({
    ...decayedMood,
    updatedAt: nowIso,
  });
  await options.memoryStore.exportHotStateSnapshots();

  const lastEvent = incrementalEvents[incrementalEvents.length - 1];
  await options.memoryStore.saveDreamingState({
    lastDigestedEventId: lastEvent?.id ?? dreamState.lastDigestedEventId,
    lastDigestedAt: nowIso,
    lastDiaryDate: diaryDate,
    lastMoodDecayAt: nowIso,
    newDigestedIds: incrementalEvents.map((e) => e.id),
  });

  return {
    executed: true,
    skipped: false,
    diaryDate,
    digestedCount: incrementalEvents.length,
    updatedNoteSlugs,
    compactedPastMessages,
  };
}
