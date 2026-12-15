import crypto from 'node:crypto';
import type {
  Clock,
  EmotionState,
  MentalStateSlotRecord,
} from '@neeko/protocol';
import type { MemoryConversationTurn } from '../contracts/schemas.js';
import type { MemoryRepository } from '../contracts/ports.js';
import type { FileMemoryStore } from '../memory-store.js';
import { NEEKO_DOMAIN_LEXICON } from '../presets/neeko-lexicon.js';
import { isSlotItemExpired, selectableSlotItems } from './evidence.js';

export const USER_NOTES_FTS_VERSIONS_KEY = 'user_notes_fts_versions' as const;

/**
 * Incrementally synchronizes `user_notes_fts` against `_index.json` using
 * `updatedAt` timestamps so unchanged notes incur zero Markdown disk reads and
 * zero SQLite FTS writes. Returns the number of added/updated/deleted entries.
 */
export async function syncChangedUserNotesFts(
  repository: MemoryRepository,
  memoryStore: FileMemoryStore,
): Promise<number> {
  const index = await memoryStore.listUserNoteIndex();
  const known = repository.getSystemState<Record<string, string>>(USER_NOTES_FTS_VERSIONS_KEY) ?? {};
  const indexSlugs = new Set(index.map((item) => item.slug));

  let changedCount = 0;

  for (const existingSlug of Object.keys(known)) {
    if (!indexSlugs.has(existingSlug)) {
      repository.deleteUserNoteFts(existingSlug);
      changedCount += 1;
    }
  }

  for (const item of index) {
    if (known[item.slug] === item.updatedAt) {
      continue;
    }
    const full = await memoryStore.readUserNoteBySlug(item.slug);
    if (full) {
      repository.syncUserNoteFts(full);
      changedCount += 1;
    }
  }

  return changedCount;
}

export const MAX_VOICE_MEMORY_TOKENS = 450;
export const TARGET_IM_HOT_CONTEXT_MAX_TOKENS = 1400;

/**
 * Conservative CJK + ASCII token estimator (~1.3 tok per CJK char, ~0.35 tok per ASCII char).
 * Deterministic and zero-dependency so both IM and Voice budgets stay strictly bounded.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  let otherCount = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjkCount += 1;
    } else {
      otherCount += 1;
    }
  }
  return Math.ceil(cjkCount * 1.3 + otherCount * 0.35);
}

export function truncateToTokenBudget(text: string, maxTokens: number): string {
  if (maxTokens <= 0) return '';
  if (estimateTokens(text) <= maxTokens) return text;

  const chars = Array.from(text);
  let low = 0;
  let high = chars.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = chars.slice(0, mid).join('');
    if (estimateTokens(candidate) <= maxTokens) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return chars.slice(0, low).join('').trimEnd();
}

const RECENCY_CORRECTION_PATTERNS: readonly RegExp[] =
  NEEKO_DOMAIN_LEXICON.recencyCorrectionPatterns ?? [
    /(?:其实|别再|不用(?:再|提醒|了)|改了|换成|现在改|不再|取消|我刚刚说|我刚才说|刚改|更正|澄清|以后别|说错了)/,
    /(?<!是)不是[^？?\n]{1,20}(?:而是|，\s*是|，\s*改)|(?:^|[，,。！\s])不是(?:的|这个|那个)[，,。\s]/,
    /(?:actually|never mind|stop reminding|cancel that|i changed my mind|correction)/i,
  ];

/**
 * Scans the most recent <= 10 conversation turns for explicit owner corrections or
 * state reversals so stale `hypothesis` slots never override live dialogue (#67).
 */
export function detectRecencyCorrection(
  recentTurns: readonly Pick<MemoryConversationTurn, 'role' | 'content'>[],
  patterns: readonly RegExp[] = RECENCY_CORRECTION_PATTERNS,
): string | null {
  const window = recentTurns.slice(-10);
  for (let i = window.length - 1; i >= 0; i -= 1) {
    const turn = window[i]!;
    if (turn.role !== 'user') continue;
    if (patterns.some((re) => re.test(turn.content))) {
      return turn.content.replace(/\s+/g, ' ').trim().slice(0, 180);
    }
  }
  return null;
}

/**
 * Deduplicates recent conversation turns in exact chronological order, removing
 * adjacent duplicate assistant lines without consulting `past_messages.json` (#67).
 */
export function formatCleanRecentTurns(
  turns: readonly Pick<MemoryConversationTurn, 'role' | 'content'>[],
  limit = 8,
): string[] {
  const seen = new Set<string>();
  const formatted: string[] = [];
  for (const t of turns) {
    const line = `${t.role === 'user' ? '主人' : 'Neeko'}: ${t.content.trim()}`;
    if (!t.content.trim() || seen.has(line)) continue;
    seen.add(line);
    formatted.push(line);
  }
  return formatted.slice(-limit);
}

function formatSlotLine(slot: MentalStateSlotRecord, nowMs?: number): string {
  const tag =
    slot.epistemicKind === 'hypothesis' ? `hypothesis:${slot.confidence.toFixed(2)}` : 'observation';
  const activeItems =
    nowMs !== undefined
      ? selectableSlotItems(slot, nowMs)
      : slot.items.filter((item) => item.superseded !== true);
  const body =
    slot.summaryText.trim() ||
    activeItems
      .slice(0, 4)
      .map((item, idx) => `[${idx}] ${item.text}`)
      .join('; ');
  return `[#${slot.id} ${slot.slotKey} | ${tag} | ${slot.modeAffinity}] ${body}`;
}

/**
 * Builds the deterministic, byte-stable IM hot context prefix (1000-1400 tok budget).
 * Ordering is strictly deterministic by `(family, slotKey, id)` and excludes
 * dynamic timestamps or transient MoodVector so LLM prompt prefix caching holds.
 */
export function buildImHotContext(options: {
  readonly slots: readonly MentalStateSlotRecord[];
  readonly maxTokens?: number;
  readonly nowMs?: number;
}): string {
  const maxTokens = options.maxTokens ?? TARGET_IM_HOT_CONTEXT_MAX_TOKENS;
  if (options.slots.length === 0) {
    return '';
  }

  const ordered = [...options.slots].sort((a, b) => {
    if (a.family !== b.family) return a.family < b.family ? -1 : 1;
    if (a.slotKey !== b.slotKey) return a.slotKey < b.slotKey ? -1 : 1;
    return a.id - b.id;
  });

  const header = [
    'Mental State Snapshot (CORE.md & user_rules.md already_injected; transient MoodVector decoupled):',
    'Rule: Live recent owner statements ALWAYS override older hypothesis slots.',
  ];
  const lines = [...header];

  for (const slot of ordered) {
    const remainingItems =
      options.nowMs !== undefined
        ? selectableSlotItems(slot, options.nowMs)
        : slot.items.filter((i) => i.superseded !== true);
    if (slot.items.length > 0 && remainingItems.length === 0 && !slot.summaryText.trim()) {
      continue;
    }
    const line = formatSlotLine(slot, options.nowMs);
    const candidate = [...lines, line].join('\n');
    if (estimateTokens(candidate) > maxTokens) {
      break;
    }
    lines.push(line);
  }

  return lines.join('\n');
}

export function formatActiveMomentSummary(emotionState: EmotionState): string | null {
  if (!emotionState.activeMoment) return null;
  const m = emotionState.activeMoment;
  return `${m.type} (intensity=${m.intensity.toFixed(2)}): ${m.reason}`;
}

/**
 * Builds the compact Voice memory bundle strictly capped at <= 450 tokens (#67).
 * Prioritizes: ActiveMoment -> Relationship open loops & emotional residue ->
 * User goals/somatic trace -> compact recent diary/turn highlights.
 */
export function buildVoiceCompactMemoryContext(options: {
  readonly slots: readonly MentalStateSlotRecord[];
  readonly emotionState: EmotionState;
  readonly recentDiarySummary: string;
  readonly recentTurns: readonly string[];
  readonly maxTokens?: number;
  readonly nowMs?: number;
}): { readonly text: string; readonly tokensEst: number } {
  const nowMs = options.nowMs ?? Date.now();
  const cap = Math.min(MAX_VOICE_MEMORY_TOKENS, options.maxTokens ?? MAX_VOICE_MEMORY_TOKENS);
  const sections: string[] = [];

  const moment = formatActiveMomentSummary(options.emotionState);
  if (moment) {
    sections.push(`ActiveMoment: ${moment}`);
  }

  const priorityOrder = [
    'relationship.open_loop',
    'relationship.emotional_residue',
    'user.goal',
    'user.somatic_trace',
    'relationship.stage',
    'role.affection_style',
  ];
  const prioritizedSlots = [...options.slots].sort((a, b) => {
    const ia = priorityOrder.indexOf(a.slotKey);
    const ib = priorityOrder.indexOf(b.slotKey);
    const ra = ia === -1 ? 999 : ia;
    const rb = ib === -1 ? 999 : ib;
    if (ra !== rb) return ra - rb;
    return a.id - b.id;
  });

  for (const slot of prioritizedSlots.slice(0, 6)) {
    const activeItems = selectableSlotItems(slot, nowMs);
    const summary =
      slot.summaryText.trim() ||
      activeItems
        .slice(0, 2)
        .map((i) => i.text)
        .join('; ');
    if (!summary) continue;
    const line = `[${slot.slotKey}] ${summary.slice(0, 100)}`;
    const next = [...sections, line].join('\n');
    if (estimateTokens(next) > cap - 110) break;
    sections.push(line);
  }

  if (options.recentDiarySummary.trim()) {
    const diarySnippet = `Diary: ${options.recentDiarySummary.replace(/\s+/g, ' ').trim().slice(0, 140)}`;
    const next = [...sections, diarySnippet].join('\n');
    if (estimateTokens(next) <= cap - 50) {
      sections.push(diarySnippet);
    }
  }

  for (const turn of options.recentTurns.slice(-3)) {
    const turnLine = turn.replace(/\s+/g, ' ').trim().slice(0, 100);
    const next = [...sections, turnLine].join('\n');
    if (estimateTokens(next) > cap) break;
    sections.push(turnLine);
  }

  const bounded = truncateToTokenBudget(sections.join('\n'), cap);
  return {
    text: bounded,
    tokensEst: estimateTokens(bounded),
  };
}

/**
 * Deterministic byte-stable prefix renderer (R10). Contains only semantic slot
 * content in canonical order — no timestamps, transient mood, or generatedAt.
 */
export function renderDeterministicPrefixContext(
  slots: readonly MentalStateSlotRecord[],
  options?: { readonly nowMs?: number },
): string {
  const ordered = [...slots].sort((a, b) => {
    if (a.family !== b.family) return a.family < b.family ? -1 : 1;
    if (a.slotKey !== b.slotKey) return a.slotKey < b.slotKey ? -1 : 1;
    return a.id - b.id;
  });

  const lines: string[] = [
    'NeekoMemoryPrefix/v1',
    'already_injected=CORE.md,user_rules.md',
    'transient_mood=decoupled',
  ];

  for (const slot of ordered) {
    const activeItems = slot.items
      .filter(
        (item) =>
          item.superseded !== true &&
          item.resolved !== true &&
          (options?.nowMs === undefined || !isSlotItemExpired(item, options.nowMs)),
      )
      .map((item) => item.text.replace(/\s+/g, ' ').trim())
      .filter((text) => text.length > 0)
      .sort();
    const summary = slot.summaryText.replace(/\s+/g, ' ').trim();
    const epistemic =
      slot.epistemicKind === 'hypothesis' ? `hypothesis:${slot.confidence.toFixed(2)}` : 'observation';
    lines.push(
      JSON.stringify({
        slotKey: slot.slotKey,
        epistemic,
        mode: slot.modeAffinity,
        summary,
        items: activeItems,
        cues: [...(slot.triggerCues ?? [])].sort(),
      }),
    );
  }

  return lines.join('\n');
}

export function computePrefixSha256(context: string): string {
  return crypto.createHash('sha256').update(context, 'utf8').digest('hex');
}

export function sha256Hex(value: string): string {
  return computePrefixSha256(value);
}

export function getClockNowIso(clock?: Clock): string {
  return (clock ?? { nowIso: () => new Date().toISOString() }).nowIso();
}
