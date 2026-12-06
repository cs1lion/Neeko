import type { AnticipatoryTriggerCard } from '@neeko/protocol';

/**
 * Fast-clock 0ms pure-memory anticipatory card matcher (#75).
 * Zero SQLite, zero Brain HTTP RPC, zero JS BM25 engine.
 * Mutates `firedCardIds` so any matched card fires at most once per voice call.
 */
export function matchAnticipatoryCards(options: {
  readonly cards: readonly AnticipatoryTriggerCard[] | undefined;
  readonly firedCardIds: Set<string>;
  readonly userText: string;
  readonly localHour?: number;
  readonly maxMatches?: number;
}): AnticipatoryTriggerCard[] {
  const { cards, firedCardIds, userText, localHour } = options;
  if (!cards || cards.length === 0) return [];

  const maxMatches = Math.max(1, options.maxMatches ?? 2);
  const normalized = userText.trim().toLowerCase();
  if (!normalized) return [];

  const matched: AnticipatoryTriggerCard[] = [];
  for (const card of cards) {
    if (matched.length >= maxMatches) break;
    if (firedCardIds.has(card.cardId)) continue;

    if (card.timeWindowHours && localHour !== undefined) {
      const { start, end } = card.timeWindowHours;
      const inWindow =
        start <= end
          ? localHour >= start && localHour <= end
          : localHour >= start || localHour <= end;
      if (!inWindow) continue;
    }

    const hit = card.situationCues.some((cue) => {
      const cleanCue = cue.trim().toLowerCase();
      return cleanCue.length > 0 && normalized.includes(cleanCue);
    });
    if (!hit) continue;

    firedCardIds.add(card.cardId);
    matched.push(card);
  }

  return matched;
}
