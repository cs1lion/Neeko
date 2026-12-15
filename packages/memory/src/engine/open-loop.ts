import type { Clock, Timer } from '@neeko/protocol';
import type { DomainLexicon, MemoryRepository } from '../contracts/ports.js';
import { NEEKO_DOMAIN_LEXICON, resolveLexicon } from '../presets/neeko-lexicon.js';

export interface OpenLoopTimerStore {
  listTimers(): Timer[];
  upsertTimer(timer: Timer): void;
}

export interface ScheduleOpenLoopInput {
  readonly openLoopId: string;
  readonly label: string;
  readonly fireAtIso: string;
  readonly slotKey?: string;
  readonly note?: string;
  readonly createdAtIso: string;
}

/**
 * Registers an Open-Loop follow-up timer that fires through `fireDueTimers()`
 * (including single-box patrol) and respects 00:00-07:00 quiet hours (#75).
 */
export function scheduleOpenLoopFollowUp(
  brainStore: Pick<OpenLoopTimerStore, 'upsertTimer'>,
  input: ScheduleOpenLoopInput,
): Timer {
  const timer: Timer = {
    id: `timer_openloop_${input.openLoopId}`,
    kind: 'follow_up',
    label: input.label,
    status: 'pending',
    createdAt: input.createdAtIso,
    fireAt: input.fireAtIso,
    payload: {
      kind: 'open_loop_followup',
      openLoopId: input.openLoopId,
      slotKey: input.slotKey ?? 'relationship.open_loop',
      note: input.note ?? input.label,
    },
  };
  brainStore.upsertTimer(timer);
  return timer;
}

const LOCAL_PARTS_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function getLocalFormatter(timezone: string): Intl.DateTimeFormat {
  let formatter = LOCAL_PARTS_FORMATTERS.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    LOCAL_PARTS_FORMATTERS.set(timezone, formatter);
  }
  return formatter;
}

function getLocalHourMinute(date: Date, timezone: string): { hour: number; minute: number } {
  const parts = getLocalFormatter(timezone).formatToParts(date);
  let hour = 0;
  let minute = 0;
  for (const part of parts) {
    if (part.type === 'hour') hour = Number(part.value) % 24;
    if (part.type === 'minute') minute = Number(part.value);
  }
  return { hour, minute };
}

/**
 * Computes the next 07:05 local-timezone ISO timestamp strictly after `clock.now()`
 * for deferring quiet-hours follow-ups (00:00-07:00 quiet window).
 */
export function computeNextMorningResumeIso(clock: Clock, timezone: string): string {
  const startMs = Math.floor(clock.nowMs() / 60_000) * 60_000 + 60_000;
  const maxMs = clock.nowMs() + 2 * 24 * 60 * 60_000;
  for (let cursor = startMs; cursor <= maxMs; cursor += 60_000) {
    const local = getLocalHourMinute(new Date(cursor), timezone);
    if (local.hour === 7 && local.minute === 5) {
      return new Date(cursor).toISOString();
    }
  }
  return new Date(clock.nowMs() + 7 * 3_600_000).toISOString();
}

function extractTopicTokens(text: string): string[] {
  const lower = text.toLowerCase();
  const tokens: string[] = [];
  for (const m of lower.matchAll(/[a-z0-9_+#-]{2,}/g)) {
    tokens.push(m[0]);
  }
  for (const m of lower.matchAll(/[一-鿿㐀-䶿]+/g)) {
    const run = m[0];
    for (let i = 0; i < run.length - 1; i += 1) {
      tokens.push(run.slice(i, i + 2));
    }
  }
  return tokens;
}

const STOP_TOKENS = new Set([
  '提醒',
  '主人',
  '一下',
  '那个',
  '这个',
  '今天',
  '明天',
  '已经',
  '完成',
  '搞定',
  '解决',
  '好了',
  '终于',
  '把车',
  '需要',
  '记得',
]);

const STOP_CHARS = new Set(
  Array.from(
    '的了呢啊我你他她它在是有要就都也还又把被给去来上下个天今明周主提醒不没么吗吧呀哦嗯一终将己已',
  ),
);

function meaningfulCjkChars(text: string): Set<string> {
  const set = new Set<string>();
  for (const m of text.matchAll(/[一-鿿㐀-䶿]/g)) {
    if (!STOP_CHARS.has(m[0])) set.add(m[0]);
  }
  return set;
}

export function matchesOpenLoopTopic(conversationText: string, timerLabel: string): boolean {
  const convTokens = new Set(extractTopicTokens(conversationText).filter((t) => !STOP_TOKENS.has(t)));
  const labelTokens = extractTopicTokens(timerLabel).filter((t) => !STOP_TOKENS.has(t));
  if (labelTokens.some((tok) => convTokens.has(tok))) return true;

  // W05 semantic bridge for short Chinese restatements such as
  // 「今天终于把车推去修好了」 vs 「周末要把自行车刹车修一下」.
  const convChars = meaningfulCjkChars(conversationText);
  const labelChars = meaningfulCjkChars(timerLabel);
  let sharedChars = 0;
  for (const ch of labelChars) {
    if (convChars.has(ch)) sharedChars += 1;
  }
  return sharedChars >= 2;
}

export interface ResolveOpenLoopsResult {
  readonly resolvedCount: number;
  readonly updatedSlotKeys: readonly string[];
}

/**
 * Independently resolves matching `relationship.open_loop` / `user.goal` slot
 * items from conversation text, decoupled from timer cancellation (W05).
 */
export function resolveOpenLoopItemsFromText(
  repository: MemoryRepository,
  text: string,
  nowIso: string,
  options: { readonly lexicon?: DomainLexicon; readonly characterId?: string } = {},
): ResolveOpenLoopsResult {
  const lex = resolveLexicon(options.lexicon);
  if (!lex.resolutionCueRegex.test(text)) {
    return { resolvedCount: 0, updatedSlotKeys: [] };
  }

  const updatedSlotKeys: string[] = [];
  let resolvedCount = 0;
  const slots = repository.listMentalStateSlots(options.characterId ?? 'neeko');
  for (const slot of slots) {
    if (slot.slotKey !== 'relationship.open_loop' && slot.slotKey !== 'user.goal') continue;
    let changed = false;
    const nextItems = slot.items.map((item) => {
      if (item.resolved !== true && item.superseded !== true && matchesOpenLoopTopic(text, item.text)) {
        changed = true;
        resolvedCount += 1;
        return { ...item, resolved: true, updatedAt: nowIso };
      }
      return item;
    });
    if (changed) {
      const remainingLabels = nextItems
        .filter((item) => item.resolved !== true && item.superseded !== true)
        .map((item) => item.text.trim())
        .filter((itemText) => itemText.length > 0);
      const nextSummaryText =
        remainingLabels.length > 0
          ? slot.slotKey === 'relationship.open_loop'
            ? `未完待办：${remainingLabels.slice(0, 4).join('；')}`.slice(0, 240)
            : remainingLabels.slice(0, 4).join('；').slice(0, 240)
          : '';
      repository.upsertMentalStateSlot({
        slotKey: slot.slotKey,
        summaryText: nextSummaryText,
        items: nextItems,
        epistemicKind: slot.epistemicKind,
        confidence: slot.confidence,
        modeAffinity: slot.modeAffinity,
        characterId: slot.characterId,
        visibilityScope: slot.visibilityScope,
        triggerCues: slot.triggerCues,
        provenanceEpisodeIds: slot.provenanceEpisodeIds,
        updatedAt: nowIso,
      });
      updatedSlotKeys.push(slot.slotKey);
    }
  }
  return { resolvedCount, updatedSlotKeys };
}

/**
 * Auto-cancels pending `open_loop_followup` timers (when the repository also
 * exposes timer operations) AND independently marks matching slot items resolved
 * even if no timer exists (fixes W05 decoupled from cancelledIds.length).
 */
export function cancelResolvedOpenLoopsFromText(
  brainStore: MemoryRepository & Partial<OpenLoopTimerStore>,
  text: string,
  nowIso: string,
  lexicon?: DomainLexicon,
  options?: { readonly characterId?: string },
): string[] {
  const lex = resolveLexicon(lexicon);
  if (!lex.resolutionCueRegex.test(text)) {
    return [];
  }

  const cancelledIds: string[] = [];
  if (
    typeof brainStore.listTimers === 'function' &&
    typeof brainStore.upsertTimer === 'function'
  ) {
    const pendingTimers = brainStore
      .listTimers()
      .filter((t) => t.kind === 'follow_up' && t.status === 'pending');

    for (const timer of pendingTimers) {
      const payloadKind = timer.payload?.kind;
      if (payloadKind !== 'open_loop_followup' && payloadKind !== 'follow_up_check') {
        continue;
      }
      const note = typeof timer.payload?.note === 'string' ? timer.payload.note : timer.label;
      if (!matchesOpenLoopTopic(text, `${timer.label} ${note}`)) {
        continue;
      }
      brainStore.upsertTimer({
        ...timer,
        status: 'cancelled',
      });
      cancelledIds.push(timer.id);
    }
  }

  // Always resolve matching slot items — independent of cancelledIds length.
  resolveOpenLoopItemsFromText(brainStore, text, nowIso, {
    lexicon,
    ...(options?.characterId ? { characterId: options.characterId } : {}),
  });

  return cancelledIds;
}

export const OPEN_LOOP_DEFAULT_RESOLUTION_REGEX =
  NEEKO_DOMAIN_LEXICON.resolutionCueRegex ?? /(?:搞定了|完成了|已经解决|resolved)/i;
