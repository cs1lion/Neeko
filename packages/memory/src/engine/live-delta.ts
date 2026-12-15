import {
  createInitialEmotionState,
  type Clock,
  type MentalSlotItem,
  type MentalStateSlotRecord,
  type SomaticBiasProfile,
} from '@neeko/protocol';
import type { DomainLexicon, MemoryRepository } from '../contracts/ports.js';
import type {
  ApplyLiveDeltaInput,
  ApplyLiveDeltaResult,
  MemoryTraceSink,
  RecordMentionInput,
  RecordMentionResult,
  WorkingSelfBundle,
} from '../contracts/schemas.js';
import { resolveLexicon } from '../presets/neeko-lexicon.js';
import { resolveOpenLoopItemsFromText } from './open-loop.js';
import { isSlotItemExpired } from './evidence.js';
import {
  DEFAULT_MENTION_COOLDOWN_MINUTES,
  DEFAULT_MENTION_COOLDOWN_TURNS,
  MENTION_COOLDOWNS_META_KEY,
  isMentionCooldownActive,
  mentionCooldownKey,
  readMentionCooldowns,
  type MentionCooldownRecord,
  type MentionCooldownsState,
} from './fast-clock.js';
import {
  compileSpeculativeWorkingSelf,
  type SpeculativeWorkingSelfBundle,
} from './working-self.js';

export const MILESTONE_HALF_LIFE_DAYS = 180;
export const TRIVIA_HALF_LIFE_DAYS = 21;

export function classifyDecayHalfLifeDays(options: {
  readonly slotKey?: string;
  readonly text?: string;
  readonly lexicon?: DomainLexicon;
}): number {
  const lex = resolveLexicon(options.lexicon);
  const slotKey = options.slotKey ?? '';
  if (lex.milestoneSlotKeys.includes(slotKey)) {
    return MILESTONE_HALF_LIFE_DAYS;
  }
  if (options.text && lex.milestoneKeywordsRegex.test(options.text)) {
    return MILESTONE_HALF_LIFE_DAYS;
  }
  return TRIVIA_HALF_LIFE_DAYS;
}

export function defaultFadeMemSalience(slotKey: string, text: string, lexicon?: DomainLexicon): number {
  return classifyDecayHalfLifeDays({ slotKey, text, lexicon }) === MILESTONE_HALF_LIFE_DAYS
    ? 0.9
    : 0.45;
}

export function inferSituationalScope(text: string, lexicon?: DomainLexicon): string | undefined {
  const lex = resolveLexicon(lexicon);
  for (const rule of lex.situationalScopeRules) {
    if (rule.pattern.test(text)) return rule.scope;
  }
  return undefined;
}

function cleanPhrase(raw: string): string {
  return raw
    .replace(/^[\s:：,，]+/, '')
    .replace(/[\s了啦吧呢呀哦哈的]+$/g, '')
    .replace(/[。！？!?.,，;；\n]+$/g, '')
    .trim();
}

function extractNegativeTerms(userText: string, lex: ReturnType<typeof resolveLexicon>): string[] {
  const terms: string[] = [];
  const pattern = new RegExp(lex.preferenceNegationRegex.source, 'gi');
  for (const m of userText.matchAll(pattern)) {
    const cleaned = cleanPhrase(m[1] ?? '');
    if (cleaned) terms.push(cleaned);
  }
  return Array.from(new Set(terms));
}

function termMatchesText(
  term: string,
  text: string,
  synonyms: readonly (readonly string[])[],
): boolean {
  const t = term.toLowerCase().trim();
  const hay = text.toLowerCase();
  if (!t) return false;
  if (hay.includes(t) || (hay.length >= 2 && t.includes(hay))) return true;
  for (const group of synonyms) {
    const normalized = group.map((g) => g.toLowerCase());
    const termInGroup = normalized.some((g) => t.includes(g) || g.includes(t));
    if (termInGroup && normalized.some((g) => hay.includes(g))) {
      return true;
    }
  }
  return false;
}

function extractNewPreferencePhrase(
  userText: string,
  lex: ReturnType<typeof resolveLexicon>,
): string | null {
  const m = lex.preferenceExtractionRegex.exec(userText);
  let captured = m?.[1] ? cleanPhrase(m[1]) : '';
  if (!captured) {
    const fallback = /(?:以后|现在|从此|改为|改成|换成|换喝|开始)(?:喝|吃|用|喜欢|偏好)?([^，。,.!！？?；;\n]{1,24})/.exec(
      userText,
    );
    captured = fallback?.[1] ? cleanPhrase(fallback[1]) : '';
  }
  if (!captured) {
    const stmt = lex.preferenceStatementRegex.exec(userText);
    captured = stmt?.[1] ? cleanPhrase(stmt[1]) : '';
  }
  if (!captured) return null;
  captured = captured.replace(/^(?:喝|吃|用)/, '').trim();
  if (!captured || /^(?:你|他|她|它|这|那)/.test(captured)) return null;
  return captured.slice(0, 32);
}

function buildPreferenceTriggerCues(
  phrase: string,
  lex: ReturnType<typeof resolveLexicon>,
  situationalScope?: string,
): string[] {
  const cues = new Set<string>();
  const add = (cue: string) => {
    const trimmed = cue.trim().toLowerCase();
    if (trimmed.length > 0 && cues.size < 24) cues.add(trimmed);
  };
  add(phrase);
  const cjkRuns = phrase.match(/[一-鿿㐀-䶿]+/g) ?? [];
  for (const run of cjkRuns) {
    if (run.length >= 2) add(run);
    if (run.length >= 3) add(run.slice(-2));
    if (run.length >= 4) add(run.slice(-3));
  }
  for (const word of phrase.match(/[a-z0-9_+#-]{2,}/gi) ?? []) {
    add(word);
  }
  for (const generic of lex.liveDeltaPreferenceCues) {
    add(generic);
  }
  if (situationalScope) add(situationalScope);
  return Array.from(cues).slice(0, 24);
}

function cueIsStaleForTerms(
  cue: string,
  negativeTerms: readonly string[],
  oldItems: readonly MentalSlotItem[],
  synonyms: readonly (readonly string[])[],
): boolean {
  const lower = cue.toLowerCase();
  if (negativeTerms.some((term) => termMatchesText(term, lower, synonyms))) return true;
  for (const oldItem of oldItems) {
    const oldText = oldItem.text.toLowerCase();
    if (!oldText) continue;
    if (oldText.includes(lower) || lower.includes(oldText)) return true;
    // Only remove cues that are themselves specific old preference words.
    if (lower.length >= 2 && oldText.split(/[\s，,。；;:：]+/).some((part) => part === lower)) {
      return true;
    }
  }
  return false;
}

function describeSomaticEventForSlot(event: {
  readonly kind: string;
  readonly zone: string;
  readonly count: number;
  readonly maxEscalationLevel: number;
  readonly summary: string;
}): { readonly text: string; readonly cues: readonly string[] } {
  const kindLower = event.kind.trim().toLowerCase();
  const zoneLower = event.zone.trim().toLowerCase();
  const summaryLower = event.summary.trim().toLowerCase();
  let label = '互动';
  const cues: string[] = [];

  if (
    kindLower === 'head_pat' ||
    (kindLower === 'poke' &&
      (zoneLower.includes('head') || /(?:摸头|摸了摸.*头)/.test(summaryLower)))
  ) {
    label = '摸头互动';
    cues.push('摸头', '害羞', '贴');
  } else if (kindLower === 'cheek_poke' || kindLower === 'poke') {
    label =
      zoneLower.includes('cheek') ||
      zoneLower.includes('face') ||
      /(?:戳脸|脸颊|戳了戳.*脸)/.test(summaryLower)
        ? '戳脸互动'
        : '戳互动';
    cues.push('戳', '戳脸', '害羞');
  } else if (kindLower === 'camera_reflex') {
    label = '近景贴近';
    cues.push('近景', '贴', '害羞');
  } else if (kindLower === 'prop_toggle') {
    label = '房间暖灯/道具互动';
    cues.push('台灯', '暖灯', '安静');
  } else if (kindLower === 'visit_reunion') {
    label = '回房重逢';
    cues.push('贴', '房间');
  } else {
    label = `${event.kind}互动`;
  }

  const cleanSummary = event.summary.replace(/\s+/g, ' ').trim().slice(0, 96);
  const countSuffix = event.count > 1 ? `（近期累计 ${event.count} 次）` : '';
  const text = cleanSummary
    ? `${label}：${cleanSummary}${countSuffix}`.slice(0, 140)
    : `主人近期常有${label}${countSuffix}`;
  return { text, cues };
}

export interface ApplyLiveDeltaCoreOptions extends ApplyLiveDeltaInput {
  readonly repository: MemoryRepository;
  readonly lexicon?: DomainLexicon;
  readonly clock?: Clock;
  readonly traceSink?: MemoryTraceSink;
  readonly characterId?: string;
}

export function applyLiveDeltaCore(options: ApplyLiveDeltaCoreOptions): ApplyLiveDeltaResult {
  const startMs = performance.now();
  const lex = resolveLexicon(options.lexicon);
  const clock = options.clock;
  const nowIso = options.nowIso ?? clock?.nowIso() ?? new Date().toISOString();
  const parsedNowMs = Date.parse(nowIso);
  const nowMs = Number.isFinite(parsedNowMs) ? parsedNowMs : (clock?.nowMs() ?? Date.now());
  const characterId = options.characterId ?? 'neeko';
  const userText = (options.userText ?? options.text ?? '').trim();
  const provenanceIds = Array.from(
    new Set(
      [options.episodeId, ...(options.episodeIds ?? [])].filter(
        (v): v is string => typeof v === 'string' && v.trim().length > 0,
      ),
    ),
  );
  const updatedSlotKeys = new Set<string>();
  let supersededItemCount = 0;
  let resolvedOpenLoopCount = 0;
  let addedOpenLoopCount = 0;
  let preferenceUpdated = false;
  let milestoneUpdated = false;
  let somaticUpdated = false;

  if (userText.length > 0) {
    // 1) W05: resolve open-loop items independently of timer cancellation.
    if (lex.resolutionCueRegex.test(userText)) {
      const resolved = resolveOpenLoopItemsFromText(options.repository, userText, nowIso, {
        lexicon: options.lexicon,
        characterId,
      });
      resolvedOpenLoopCount += resolved.resolvedCount;
      for (const key of resolved.updatedSlotKeys) updatedSlotKeys.add(key);
    }

    // 2) W02: preference reversal / explicit preference statement.
    const isReversal = lex.preferenceReversalCueRegex.test(userText);
    const isStatement = lex.preferenceStatementRegex.test(userText);
    if (isReversal || isStatement) {
      const phrase = extractNewPreferencePhrase(userText, lex);
      const negativeTerms = isReversal ? extractNegativeTerms(userText, lex) : [];
      const situationalScope = inferSituationalScope(userText, options.lexicon);
      const slots = options.repository.listMentalStateSlots(characterId);
      const existing = slots.find((s) => s.slotKey === 'user.preference_life');

      const newItemText = phrase
        ? isReversal
          ? /(?:改喝|换成喝|现在喝|以后喝|喝)/.test(userText) ||
            phrase.includes('茶') ||
            phrase.includes('咖啡') ||
            phrase.includes('饮')
            ? `现在改喝${phrase}`
            : `现在改为${phrase}`
          : `主人偏好${phrase}`
        : null;

      const scopeConflicts = (item: MentalSlotItem): boolean => {
        // A scoped statement (e.g. "during interview prep I want company") must
        // coexist with an unscoped baseline preference (e.g. "usually prefer solitude").
        if (situationalScope) {
          return item.situationalScope === undefined
            ? false
            : item.situationalScope === situationalScope;
        }
        // An unscoped global correction may supersede matching items at any scope.
        return true;
      };

      const existingItems = existing?.items ?? [];
      const activeItems = existingItems.filter(
        (item) =>
          item.superseded !== true && item.resolved !== true && !isSlotItemExpired(item, nowMs),
      );

      const supersedeTargets = new Set<MentalSlotItem>();
      if (isReversal && (negativeTerms.length > 0 || phrase !== null)) {
        const matched = activeItems.filter((item) => {
          if (!scopeConflicts(item)) return false;
          if (negativeTerms.length === 0) return true;
          return negativeTerms.some((term) =>
            termMatchesText(term, item.text, lex.preferenceSynonyms),
          );
        });
        const targets =
          matched.length > 0
            ? matched
            : activeItems.filter((item) => scopeConflicts(item));
        for (const item of targets) supersedeTargets.add(item);
      }

      const oldSupersededTexts = Array.from(supersedeTargets).map((item) => item.text);

      const nextItems: MentalSlotItem[] = existingItems.map((item) => {
        if (!supersedeTargets.has(item)) return item;
        return {
          ...item,
          superseded: true,
          supersededBy: newItemText ?? `superseded:${nowIso}`,
          validUntil: nowIso,
          updatedAt: nowIso,
        };
      });
      supersededItemCount += supersedeTargets.size;

      let addedNew = false;
      if (phrase && newItemText) {
        const duplicate = nextItems.some(
          (item) =>
            item.superseded !== true &&
            item.text.trim().toLowerCase() === newItemText.trim().toLowerCase() &&
            (item.situationalScope ?? '') === (situationalScope ?? ''),
        );
        if (!duplicate) {
          nextItems.push({
            text: newItemText,
            epistemicKind: 'observation',
            confidence: 0.95,
            episodeIds: provenanceIds,
            updatedAt: nowIso,
            ...(situationalScope ? { situationalScope } : {}),
            superseded: false,
            validFrom: nowIso,
            salience: 0.85,
            decayHalfLifeDays: classifyDecayHalfLifeDays({
              slotKey: 'user.preference_life',
              text: newItemText,
              lexicon: options.lexicon,
            }),
            mentionCount: 0,
          });
          addedNew = true;
        }
      }

      if (supersededItemCount > 0 || addedNew) {
        const activeNext = nextItems.filter(
          (item) =>
            item.superseded !== true && item.resolved !== true && !isSlotItemExpired(item, nowMs),
        );
        const nextCues = phrase
          ? buildPreferenceTriggerCues(phrase, lex, situationalScope)
          : [];
        const oldSuppressed = nextItems.filter((item) => item.superseded === true);
        const filteredExistingCues = (existing?.triggerCues ?? []).filter(
          (cue) =>
            !cueIsStaleForTerms(cue, negativeTerms, oldSuppressed, lex.preferenceSynonyms) &&
            !oldSupersededTexts.some(
              (oldText) =>
                cue.toLowerCase().includes(oldText.toLowerCase()) ||
                oldText.toLowerCase().includes(cue.toLowerCase()),
            ),
        );
        const mergedCues = Array.from(new Set([...nextCues, ...filteredExistingCues]))
          .map((c) => c.trim())
          .filter((c) => c.length > 0)
          .slice(0, 24);
        const summaryText =
          activeNext.length > 0
            ? activeNext
                .map((item) => item.text)
                .join('；')
                .slice(0, 240)
            : existing?.summaryText ?? newItemText ?? userText.slice(0, 200);
        const mergedProvenance = Array.from(
          new Set([...(existing?.provenanceEpisodeIds ?? []), ...provenanceIds]),
        );
        options.repository.upsertMentalStateSlot({
          slotKey: 'user.preference_life',
          summaryText,
          items: nextItems,
          epistemicKind: 'observation',
          confidence: Math.max(existing?.confidence ?? 0.8, 0.92),
          modeAffinity: existing?.modeAffinity ?? 'companion',
          characterId,
          ...(options.visibilityScope ? { visibilityScope: options.visibilityScope } : {}),
          triggerCues: mergedCues,
          provenanceEpisodeIds: mergedProvenance,
          updatedAt: nowIso,
        });
        updatedSlotKeys.add('user.preference_life');
        preferenceUpdated = true;
      }
    }

    // 2.5) Milestone / shared-keepsake statement -> long half-life turning_point (W08).
    if (lex.milestoneKeywordsRegex.test(userText)) {
      const slots = options.repository.listMentalStateSlots(characterId);
      const existing = slots.find((s) => s.slotKey === 'relationship.turning_point');
      const itemText = userText.replace(/\s+/g, ' ').trim().slice(0, 140);
      const existingItems = existing?.items ?? [];
      const duplicate = existingItems.some(
        (item) =>
          item.superseded !== true &&
          item.text.trim().toLowerCase() === itemText.toLowerCase(),
      );
      if (!duplicate && itemText.length >= 2) {
        const nextItems: MentalSlotItem[] = [
          ...existingItems,
          {
            text: itemText,
            epistemicKind: 'observation',
            confidence: 0.95,
            episodeIds: provenanceIds,
            updatedAt: nowIso,
            superseded: false,
            validFrom: nowIso,
            salience: 0.9,
            decayHalfLifeDays: classifyDecayHalfLifeDays({
              slotKey: 'relationship.turning_point',
              text: itemText,
              lexicon: options.lexicon,
            }),
            mentionCount: 0,
          },
        ];
        const activeLabels = nextItems
          .filter((item) => item.superseded !== true && item.resolved !== true)
          .map((item) => item.text);
        const summaryText =
          activeLabels.length > 0
            ? `共同里程碑：${activeLabels.slice(0, 3).join('；')}`.slice(0, 240)
            : existing?.summaryText ?? itemText;
        const mergedCues = Array.from(
          new Set([
            ...buildPreferenceTriggerCues(itemText, lex),
            '里程碑',
            '那次',
            '还记得',
            '暗号',
            ...(existing?.triggerCues ?? []),
          ]),
        )
          .map((c) => c.trim())
          .filter((c) => c.length > 0)
          .slice(0, 24);
        const mergedProvenance = Array.from(
          new Set([...(existing?.provenanceEpisodeIds ?? []), ...provenanceIds]),
        );
        options.repository.upsertMentalStateSlot({
          slotKey: 'relationship.turning_point',
          summaryText,
          items: nextItems.slice(-24),
          epistemicKind: existing?.epistemicKind ?? 'observation',
          confidence: Math.max(existing?.confidence ?? 0.85, 0.94),
          evidenceSessionCount: Math.max(existing?.evidenceSessionCount ?? 1, 1),
          modeAffinity: existing?.modeAffinity ?? 'companion',
          characterId,
          ...(options.visibilityScope ? { visibilityScope: options.visibilityScope } : {}),
          triggerCues: mergedCues,
          provenanceEpisodeIds: mergedProvenance,
          updatedAt: nowIso,
        });
        updatedSlotKeys.add('relationship.turning_point');
        milestoneUpdated = true;
      }
    }

    // 3) Explicit commitment / todo -> relationship.open_loop.
    if (!lex.resolutionCueRegex.test(userText) && lex.commitmentCueRegex.test(userText)) {
      const match = lex.commitmentExtractionRegex.exec(userText);
      let itemText = match?.[1] ? cleanPhrase(match[1]) : '';
      itemText = itemText.replace(/^(?:提醒我|提醒一下|一下|记得|要|得)+/, '').trim();
      if (!itemText) itemText = userText.replace(/\s+/g, ' ').slice(0, 140);
      itemText = itemText.slice(0, 140);
      if (itemText.length >= 2) {
        const slots = options.repository.listMentalStateSlots(characterId);
        const existing = slots.find((s) => s.slotKey === 'relationship.open_loop');
        const existingItems = existing?.items ?? [];
        const normalized = (s: string) => s.replace(/[\s，,。.!！？?；;：:]+/g, '').toLowerCase();
        const duplicate = existingItems.some(
          (item) =>
            item.resolved !== true &&
            item.superseded !== true &&
            (normalized(item.text).includes(normalized(itemText)) ||
              normalized(itemText).includes(normalized(item.text))),
        );
        if (!duplicate) {
          const nextItems: MentalSlotItem[] = [
            ...existingItems,
            {
              text: itemText,
              epistemicKind: 'observation',
              confidence: 0.92,
              episodeIds: provenanceIds,
              resolved: false,
              updatedAt: nowIso,
              superseded: false,
              validFrom: nowIso,
              salience: 0.72,
              decayHalfLifeDays: classifyDecayHalfLifeDays({
                slotKey: 'relationship.open_loop',
                text: itemText,
                lexicon: options.lexicon,
              }),
              mentionCount: 0,
            },
          ];
          const activeLabels = nextItems
            .filter((item) => item.resolved !== true && item.superseded !== true)
            .map((item) => item.text);
          const summaryText =
            activeLabels.length > 0
              ? `未完待办：${activeLabels.slice(0, 4).join('；')}`
              : existing?.summaryText ?? '';
          const itemCues = buildPreferenceTriggerCues(itemText, lex);
          const mergedCues = Array.from(
            new Set([
              ...itemCues,
              ...(existing?.triggerCues ?? []),
              ...lex.liveDeltaOpenLoopCues,
            ]),
          )
            .map((c) => c.trim())
            .filter((c) => c.length > 0)
            .slice(0, 24);
          const mergedProvenance = Array.from(
            new Set([...(existing?.provenanceEpisodeIds ?? []), ...provenanceIds]),
          );
          options.repository.upsertMentalStateSlot({
            slotKey: 'relationship.open_loop',
            summaryText,
            items: nextItems.slice(-32),
            epistemicKind: existing?.epistemicKind ?? 'observation',
            confidence: Math.max(existing?.confidence ?? 0.85, 0.9),
            modeAffinity: existing?.modeAffinity ?? 'companion',
            characterId,
            ...(options.visibilityScope ? { visibilityScope: options.visibilityScope } : {}),
            triggerCues: mergedCues,
            provenanceEpisodeIds: mergedProvenance,
            updatedAt: nowIso,
          });
          updatedSlotKeys.add('relationship.open_loop');
          addedOpenLoopCount += 1;
        }
      }
    }
  }

  // 4) B4: Deduplicated somatic interaction micro-consolidation -> user.somatic_trace
  const incomingSomatic = options.somaticEvents ?? [];
  if (incomingSomatic.length > 0) {
    const coalesced = new Map<
      string,
      {
        readonly kind: string;
        readonly zone: string;
        count: number;
        maxEscalationLevel: number;
        summary: string;
      }
    >();
    for (const raw of incomingSomatic) {
      const kind = raw.kind.trim();
      const zone = raw.zone.trim() || 'room';
      if (!kind) continue;
      const key = `${kind.toLowerCase()}:${zone.toLowerCase()}`;
      const incCount = Math.max(1, Math.floor(raw.count ?? 1));
      const incEsc = Math.max(0, Math.min(5, Math.floor(raw.maxEscalationLevel ?? 0)));
      const summary = raw.summary.replace(/\s+/g, ' ').trim();
      const prev = coalesced.get(key);
      if (prev) {
        prev.count += incCount;
        prev.maxEscalationLevel = Math.max(prev.maxEscalationLevel, incEsc);
        if (summary.length > 0) prev.summary = summary;
      } else {
        coalesced.set(key, {
          kind,
          zone,
          count: incCount,
          maxEscalationLevel: incEsc,
          summary,
        });
      }
    }

    if (coalesced.size > 0) {
      const slots = options.repository.listMentalStateSlots(characterId);
      const existing = slots.find((s) => s.slotKey === 'user.somatic_trace');
      const nextItems: MentalSlotItem[] = [...(existing?.items ?? [])];
      const newCues: string[] = [];

      for (const [scopeKey, agg] of coalesced.entries()) {
        const situationalScope = `somatic:${scopeKey}`;
        const described = describeSomaticEventForSlot(agg);
        newCues.push(...described.cues);
        const existingIdx = nextItems.findIndex(
          (item) => item.superseded !== true && item.situationalScope === situationalScope,
        );
        const existingItem = existingIdx >= 0 ? nextItems[existingIdx]! : undefined;
        const mergedItemEpisodeIds = Array.from(
          new Set([...(existingItem?.episodeIds ?? []), ...provenanceIds]),
        ).slice(-8);
        const updatedItem: MentalSlotItem = {
          text: described.text,
          epistemicKind: 'observation',
          confidence: Math.min(0.96, Math.max(existingItem?.confidence ?? 0.85, 0.88)),
          episodeIds: mergedItemEpisodeIds,
          updatedAt: nowIso,
          situationalScope,
          superseded: false,
          validFrom: existingItem?.validFrom ?? nowIso,
          salience: Math.min(0.9, 0.65 + Math.min(agg.count, 5) * 0.04),
          decayHalfLifeDays: TRIVIA_HALF_LIFE_DAYS,
          mentionCount: existingItem?.mentionCount ?? 0,
          ...(existingItem?.lastMentionedAt
            ? { lastMentionedAt: existingItem.lastMentionedAt }
            : {}),
        };
        if (existingIdx >= 0) {
          nextItems[existingIdx] = updatedItem;
        } else {
          nextItems.push(updatedItem);
        }
      }

      const boundedItems = nextItems.slice(-16);
      const activeLabels = boundedItems
        .filter(
          (item) =>
            item.superseded !== true && item.resolved !== true && !isSlotItemExpired(item, nowMs),
        )
        .map((item) => item.text);
      const summaryText =
        activeLabels.length > 0
          ? activeLabels.slice(-4).join('；').slice(0, 240)
          : existing?.summaryText ?? '';
      const mergedCues = Array.from(
        new Set([...newCues, ...(existing?.triggerCues ?? [])]),
      )
        .map((c) => c.trim())
        .filter((c) => c.length > 0)
        .slice(0, 24);
      const mergedProvenance = Array.from(
        new Set([...(existing?.provenanceEpisodeIds ?? []), ...provenanceIds]),
      );

      options.repository.upsertMentalStateSlot({
        slotKey: 'user.somatic_trace',
        summaryText,
        items: boundedItems,
        epistemicKind: existing?.epistemicKind ?? 'observation',
        confidence: Math.max(existing?.confidence ?? 0.85, 0.88),
        modeAffinity: existing?.modeAffinity ?? 'companion',
        characterId,
        ...(options.visibilityScope ? { visibilityScope: options.visibilityScope } : {}),
        triggerCues: mergedCues,
        provenanceEpisodeIds: mergedProvenance,
        updatedAt: nowIso,
      });
      updatedSlotKeys.add('user.somatic_trace');
      somaticUpdated = true;
    }
  }

  const applied =
    updatedSlotKeys.size > 0 ||
    supersededItemCount > 0 ||
    resolvedOpenLoopCount > 0 ||
    addedOpenLoopCount > 0 ||
    milestoneUpdated ||
    somaticUpdated;

  const workingSelf: WorkingSelfBundle = compileSpeculativeWorkingSelf({
    repository: options.repository,
    lexicon: options.lexicon,
    moodState: options.moodState ?? createInitialEmotionState(nowIso),
    characterId,
    ...(clock ? { clock } : {}),
    ...(options.voiceMemoryTokensUsed !== undefined
      ? { voiceMemoryTokensUsed: options.voiceMemoryTokensUsed }
      : {}),
    ...(options.turnIndex !== undefined || options.turn !== undefined
      ? { turnIndex: options.turnIndex ?? options.turn }
      : {}),
    nowIso,
  }) as SpeculativeWorkingSelfBundle;

  const updatedList = Array.from(updatedSlotKeys);
  let memoryUpdatedEvent: ApplyLiveDeltaResult['memoryUpdatedEvent'];
  if (applied && options.emitMemoryUpdated !== false) {
    const event = {
      kind: 'memory.updated' as const,
      reason: 'live_delta' as const,
      timestamp: nowIso,
      updatedSlotKeys: updatedList,
    };
    memoryUpdatedEvent = event;
    try {
      options.traceSink?.onMemoryUpdated?.(event);
    } catch {
      // Observability must never break the hot path.
    }
  }

  const latencyMs = Number((performance.now() - startMs).toFixed(4));
  const trace = {
    applied,
    updatedSlotKeys: updatedList,
    supersededItemCount,
    resolvedOpenLoopCount,
    addedOpenLoopCount,
    latencyMs,
  };
  try {
    options.traceSink?.onLiveDeltaTrace?.(trace);
  } catch {
    // ignore trace errors
  }

  return {
    applied,
    updatedSlotKeys: updatedList,
    supersededItemCount,
    resolvedOpenLoopCount,
    addedOpenLoopCount,
    preferenceUpdated,
    ...(milestoneUpdated ? { milestoneUpdated: true } : {}),
    ...(somaticUpdated ? { somaticUpdated: true } : {}),
    workingSelf,
    ...(memoryUpdatedEvent ? { memoryUpdatedEvent } : {}),
    trace,
  };
}

export interface RecordMentionCoreOptions extends RecordMentionInput {
  readonly repository: MemoryRepository;
  readonly lexicon?: DomainLexicon;
  readonly clock?: Clock;
  readonly characterId?: string;
}

export function recordMentionCore(options: RecordMentionCoreOptions): RecordMentionResult {
  const nowIso = options.mentionedAt ?? options.clock?.nowIso() ?? new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const turnIndex = options.turnIndex ?? options.turn;
  const cooldownTurns = options.cooldownTurns ?? DEFAULT_MENTION_COOLDOWN_TURNS;
  const cooldownMinutes = options.cooldownMinutes ?? DEFAULT_MENTION_COOLDOWN_MINUTES;
  const characterId = options.characterId ?? 'neeko';

  let slot: MentalStateSlotRecord | null = null;
  if (options.slotId !== undefined) {
    slot = options.repository.getMentalStateSlotById(options.slotId);
  }
  if (!slot && options.slotKey) {
    slot =
      options.repository
        .listMentalStateSlots(characterId)
        .find((s) => s.slotKey === options.slotKey) ?? null;
  }
  if (!slot) {
    const probeFallback = (
      options.itemText ??
      options.matchText ??
      options.userText ??
      options.text ??
      ''
    )
      .trim()
      .toLowerCase();
    if (probeFallback) {
      for (const candidateSlot of options.repository.listMentalStateSlots(characterId)) {
        if (
          candidateSlot.items.some(
            (item) =>
              item.superseded !== true &&
              (item.text.toLowerCase() === probeFallback ||
                item.text.toLowerCase().includes(probeFallback) ||
                probeFallback.includes(item.text.toLowerCase())),
          )
        ) {
          slot = candidateSlot;
          break;
        }
      }
    }
  }
  if (!slot) {
    return {
      updated: false,
      cooledDown: false,
      mentionCount: 0,
      effectiveWeightMultiplier: 0,
      confidence: 0,
    };
  }

  const activeIndices = slot.items
    .map((item, idx) => ({ item, idx }))
    .filter(({ item }) => item.superseded !== true);
  let itemIndex = -1;
  if (
    options.itemIndex !== undefined &&
    slot.items[options.itemIndex] &&
    slot.items[options.itemIndex]!.superseded !== true
  ) {
    itemIndex = options.itemIndex;
  } else {
    const probe = (options.itemText ?? options.matchText ?? options.userText ?? options.text ?? '')
      .trim()
      .toLowerCase();
    if (probe) {
      const exact = activeIndices.find(({ item }) => item.text.toLowerCase() === probe);
      if (exact) {
        itemIndex = exact.idx;
      } else {
        const contained = activeIndices.find(
          ({ item }) =>
            item.text.toLowerCase().includes(probe) || probe.includes(item.text.toLowerCase()),
        );
        if (contained) {
          itemIndex = contained.idx;
        } else {
          const probeBigrams = new Set(
            probe.match(/[一-鿿]{2}|[a-z0-9_+#-]{2,}/g) ?? [],
          );
          let bestIdx = -1;
          let bestHits = 0;
          for (const { item, idx } of activeIndices) {
            const text = item.text.toLowerCase();
            let hits = 0;
            for (const bg of probeBigrams) {
              if (text.includes(bg)) hits += 1;
            }
            for (const token of probe.split(/\s+/)) {
              if (token.length >= 2 && text.includes(token)) hits += 1;
            }
            if (hits > bestHits) {
              bestHits = hits;
              bestIdx = idx;
            }
          }
          if (bestHits > 0) itemIndex = bestIdx;
        }
      }
    }
  }

  if (itemIndex < 0) {
    if (activeIndices.length === 1) {
      itemIndex = activeIndices[0]!.idx;
    } else {
      return {
        updated: false,
        cooledDown: false,
        slotKey: slot.slotKey,
        mentionCount: 0,
        effectiveWeightMultiplier: 0,
        confidence: 0,
      };
    }
  }

  const currentItem = slot.items[itemIndex]!;
  const cooldowns: MentionCooldownsState = { ...readMentionCooldowns(options.repository) };
  const key = mentionCooldownKey(slot.slotKey, itemIndex);
  const previousRecord: MentionCooldownRecord | undefined = cooldowns[key];
  const cooledDown = isMentionCooldownActive({
    item: currentItem,
    ...(previousRecord ? { record: previousRecord } : {}),
    nowMs,
    ...(turnIndex !== undefined ? { turnIndex } : {}),
    cooldownTurns,
    cooldownMinutes,
  });

  let nextItem: MentalSlotItem;
  let mentionCount: number;
  let lastMentionedAt: string;
  let cooldownUntilAt: string;
  let effectiveWeightMultiplier: number;

  if (cooledDown) {
    // W09 repeat-mention downweighting: don't count or re-boost; reduce salience/confidence.
    mentionCount = currentItem.mentionCount ?? 0;
    lastMentionedAt = currentItem.lastMentionedAt ?? previousRecord?.lastMentionedAt ?? nowIso;
    cooldownUntilAt =
      previousRecord?.cooldownUntilAt ??
      new Date(nowMs + cooldownMinutes * 60_000).toISOString();
    nextItem = {
      ...currentItem,
      confidence: Math.max(0.1, Math.round(currentItem.confidence * 0.9 * 1000) / 1000),
      ...(currentItem.salience !== undefined
        ? { salience: Math.max(0.05, Math.round(currentItem.salience * 0.85 * 1000) / 1000) }
        : {}),
      updatedAt: nowIso,
    };
    effectiveWeightMultiplier = 0.25;
  } else {
    mentionCount = (currentItem.mentionCount ?? 0) + 1;
    lastMentionedAt = nowIso;
    cooldownUntilAt = new Date(nowMs + cooldownMinutes * 60_000).toISOString();
    nextItem = {
      ...currentItem,
      mentionCount,
      lastMentionedAt: nowIso,
      updatedAt: nowIso,
    };
    effectiveWeightMultiplier = 1;
    cooldowns[key] = {
      slotKey: slot.slotKey,
      itemIndex,
      ...(turnIndex !== undefined ? { lastTurn: turnIndex } : {}),
      cooldownUntilAt,
      lastMentionedAt: nowIso,
    };
    options.repository.setSystemState(MENTION_COOLDOWNS_META_KEY, cooldowns);
  }

  const nextItems = slot.items.map((item, idx) => (idx === itemIndex ? nextItem : item));
  const updatedSlot = options.repository.upsertMentalStateSlot({
    slotKey: slot.slotKey,
    summaryText: slot.summaryText,
    items: nextItems,
    epistemicKind: slot.epistemicKind,
    confidence: slot.confidence,
    evidenceSessionCount: slot.evidenceSessionCount,
    modeAffinity: slot.modeAffinity,
    characterId: slot.characterId,
    visibilityScope: slot.visibilityScope,
    triggerCues: slot.triggerCues,
    provenanceEpisodeIds: slot.provenanceEpisodeIds,
    updatedAt: nowIso,
  });

  return {
    updated: true,
    cooledDown,
    slotKey: slot.slotKey,
    itemIndex,
    mentionCount,
    lastMentionedAt,
    cooldownUntilAt,
    effectiveWeightMultiplier,
    confidence: nextItem.confidence,
    slot: updatedSlot,
  };
}

export type { SomaticBiasProfile };
export const applyLiveDelta = applyLiveDeltaCore;
export const recordMention = recordMentionCore;
