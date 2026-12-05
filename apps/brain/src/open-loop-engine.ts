import type { Clock, Timer } from '@neeko/protocol';
import type { BrainStore } from './brain-store.js';
import { computeNextCronFireAt } from './cron.js';

const RESOLUTION_CUE_REGEX =
  /(?:搞定了|完成了|写完了|做完了|已经写好|已经解决|解决了|不用提醒|取消提醒|别提醒了|算了不写了|不用了|done|finished|completed|resolved)/i;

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
  brainStore: BrainStore,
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

/**
 * Computes the next 07:05 local-timezone ISO timestamp for deferring quiet-hours follow-ups.
 */
export function computeNextMorningResumeIso(clock: Clock, timezone: string): string {
  const nextMorning = computeNextCronFireAt('5 7 * * *', timezone, clock.now());
  if (nextMorning) {
    return nextMorning.toISOString();
  }
  return new Date(clock.nowMs() + 7 * 3_600_000).toISOString();
}

function extractTopicTokens(text: string): string[] {
  const lower = text.toLowerCase();
  const tokens: string[] = [];
  for (const m of lower.matchAll(/[a-z0-9_+#-]{2,}/g)) {
    tokens.push(m[0]);
  }
  for (const m of lower.matchAll(/[\u4e00-\u9fff\u3400-\u4dbf]+/g)) {
    const run = m[0];
    for (let i = 0; i < run.length - 1; i += 1) {
      tokens.push(run.slice(i, i + 2));
    }
  }
  return tokens;
}

const STOP_TOKENS = new Set(['提醒', '主人', '一下', '那个', '这个', '今天', '明天', '已经', '完成', '搞定', '解决']);

function matchesOpenLoopTopic(conversationText: string, timerLabel: string): boolean {
  const convTokens = new Set(extractTopicTokens(conversationText).filter((t) => !STOP_TOKENS.has(t)));
  const labelTokens = extractTopicTokens(timerLabel).filter((t) => !STOP_TOKENS.has(t));
  return labelTokens.some((tok) => convTokens.has(tok));
}

/**
 * Auto-cancels pending `open_loop_followup` timers (and marks matching
 * `relationship.open_loop` slot items resolved) when IM or Voice conversation
 * reports completion/cancellation (#75).
 */
export function cancelResolvedOpenLoopsFromText(
  brainStore: BrainStore,
  text: string,
  nowIso: string,
): string[] {
  if (!RESOLUTION_CUE_REGEX.test(text)) {
    return [];
  }

  const cancelledIds: string[] = [];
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

  // Also mark matching open-loop slot items resolved so speculative cards stay fresh
  if (cancelledIds.length > 0) {
    const slots = brainStore.listMentalStateSlots('neeko');
    for (const slot of slots) {
      if (slot.slotKey !== 'relationship.open_loop' && slot.slotKey !== 'user.goal') continue;
      let changed = false;
      const nextItems = slot.items.map((item) => {
        if (item.resolved !== true && matchesOpenLoopTopic(text, item.text)) {
          changed = true;
          return { ...item, resolved: true, updatedAt: nowIso };
        }
        return item;
      });
      if (changed) {
        brainStore.upsertMentalStateSlot({
          slotKey: slot.slotKey,
          summaryText: slot.summaryText,
          items: nextItems,
          epistemicKind: slot.epistemicKind,
          confidence: slot.confidence,
          modeAffinity: slot.modeAffinity,
          provenanceEpisodeIds: slot.provenanceEpisodeIds,
          updatedAt: nowIso,
        });
      }
    }
  }

  return cancelledIds;
}
