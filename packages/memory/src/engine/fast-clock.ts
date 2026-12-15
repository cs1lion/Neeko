import {
  systemClock,
  type Clock,
  type EpisodeRecord,
  type MemoryDiscretion,
  type MemoryModeAffinity,
  type MentalSlotItem,
  type MentalStateSlotRecord,
  type MindExplicitMemory,
  type MindPersonaGuidance,
  type MindSelection,
} from '@neeko/protocol';
import type {
  DomainLexicon,
  MemoryRepository,
} from '../contracts/ports.js';
import type {
  MemoryConversationTurn,
  MemoryTraceSink,
} from '../contracts/schemas.js';
import {
  NEEKO_DOMAIN_LEXICON,
  PRIVATE_COMPANION_SLOTS,
  resolveLexicon,
} from '../presets/neeko-lexicon.js';
import { tokenizeForFtsIndex } from '../storage/fts-tokenizer.js';
import { detectRecencyCorrection } from './context-budget.js';
import {
  isSlotItemExpired,
  isSlotItemFutureForAsOf,
  resolveSlotEvidenceEpisodeIds,
  selectableSlotItems,
} from './evidence.js';

export const MAX_LINKED_EVIDENCE = 16;
export const MENTION_COOLDOWNS_META_KEY = 'mention_cooldowns';
export const DEFAULT_MENTION_COOLDOWN_TURNS = 2;
export const DEFAULT_MENTION_COOLDOWN_MINUTES = 30;

export { PRIVATE_COMPANION_SLOTS };

export interface MentionCooldownRecord {
  readonly slotKey: string;
  readonly itemIndex: number;
  readonly lastTurn?: number;
  readonly cooldownUntilAt: string;
  readonly lastMentionedAt: string;
}

export type MentionCooldownsState = Record<string, MentionCooldownRecord>;

export function mentionCooldownKey(slotKey: string, itemIndex: number): string {
  return `${slotKey}#${itemIndex}`;
}

export function readMentionCooldowns(repository: MemoryRepository): MentionCooldownsState {
  const raw = repository.getSystemState<MentionCooldownsState>(MENTION_COOLDOWNS_META_KEY);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return raw;
}

export function isMentionCooldownActive(options: {
  readonly item: MentalSlotItem;
  readonly record?: MentionCooldownRecord;
  readonly nowMs: number;
  readonly turnIndex?: number;
  readonly cooldownTurns?: number;
  readonly cooldownMinutes?: number;
}): boolean {
  const cooldownMinutes = options.cooldownMinutes ?? DEFAULT_MENTION_COOLDOWN_MINUTES;
  const cooldownTurns = options.cooldownTurns ?? DEFAULT_MENTION_COOLDOWN_TURNS;
  const lastMentionedAt = options.record?.lastMentionedAt ?? options.item.lastMentionedAt;
  if (!lastMentionedAt) return false;
  const mentionedMs = Date.parse(lastMentionedAt);
  if (!Number.isFinite(mentionedMs)) return false;

  const withinTimeWindow = options.nowMs - mentionedMs < cooldownMinutes * 60_000;
  if (options.turnIndex !== undefined && options.record?.lastTurn !== undefined) {
    const delta = options.turnIndex - options.record.lastTurn;
    const withinTurnWindow = delta >= 0 && delta <= cooldownTurns;
    return withinTimeWindow && withinTurnWindow;
  }
  return withinTimeWindow;
}

export function detectInteractionMode(
  userText: string,
  recentTurns: readonly Pick<MemoryConversationTurn, 'role' | 'content'>[] = [],
  lexicon?: DomainLexicon,
): MemoryModeAffinity {
  const lex = resolveLexicon(lexicon);
  if (lex.workModeRegex.test(userText)) {
    return 'work';
  }
  const latestTurn = recentTurns.at(-1)?.content ?? '';
  if (lex.workModeRegex.test(latestTurn) && userText.length < 24) {
    return 'work';
  }
  return 'companion';
}

export function extractSimpleCjkBigrams(text: string): string[] {
  const tokens: string[] = [];
  const lower = text.toLowerCase();
  for (const m of lower.matchAll(/[a-z0-9_]+/g)) {
    if (m[0].length >= 2) tokens.push(m[0]);
  }
  for (const m of lower.matchAll(/[一-鿿㐀-䶿]+/g)) {
    const run = m[0];
    for (let i = 0; i < run.length - 1; i += 1) {
      tokens.push(run.slice(i, i + 2));
    }
  }
  return tokens;
}

export function slotExplicitlyReferencedInText(
  userText: string,
  slot: MentalStateSlotRecord,
  nowMs = Date.now(),
  enforceCausalCutoff = false,
): boolean {
  const queryBigrams = new Set(extractSimpleCjkBigrams(userText));
  if (queryBigrams.size === 0) return false;
  const activeItems = selectableSlotItems(
    slot,
    nowMs,
    enforceCausalCutoff ? { enforceCausalCutoff: true } : undefined,
  );
  const summaryPart =
    enforceCausalCutoff &&
    Number.isFinite(Date.parse(slot.updatedAt)) &&
    Date.parse(slot.updatedAt) > nowMs
      ? ''
      : slot.summaryText;
  const slotBigrams = extractSimpleCjkBigrams(
    `${summaryPart} ${activeItems.map((i) => i.text).join(' ')}`,
  );
  let hits = 0;
  for (const bg of slotBigrams) {
    if (queryBigrams.has(bg)) hits += 1;
  }
  return hits >= 2;
}

export function enforceContextualMembrane(
  slot: MentalStateSlotRecord,
  requestedDiscretion: MemoryDiscretion,
  interactionMode: MemoryModeAffinity,
  userText: string,
  lexicon?: DomainLexicon,
  nowMs?: number,
  enforceCausalCutoff = false,
): MemoryDiscretion {
  if (requestedDiscretion === 'retain') return 'retain';
  const privateSlots = lexicon?.privateCompanionSlots ?? NEEKO_DOMAIN_LEXICON.privateCompanionSlots!;
  if (interactionMode === 'work') {
    const isPrivateOrCompanion =
      privateSlots.has(slot.slotKey) || slot.modeAffinity === 'companion';
    if (
      isPrivateOrCompanion &&
      !slotExplicitlyReferencedInText(userText, slot, nowMs, enforceCausalCutoff)
    ) {
      return 'silent_inform';
    }
  }
  return requestedDiscretion;
}

export function formatEpisodeSnippet(ep: EpisodeRecord): string {
  const snippet = ep.content.replace(/\s+/g, ' ').trim().slice(0, 220);
  return snippet ? `[${ep.createdAt.slice(0, 10)}] ${snippet}` : '';
}

const DATE_ENTITY_REGEX =
  /\b\d{4}[-/]\d{1,2}[-/]\d{1,2}\b|\b\d{1,2}月\d{1,2}[日号]|\b(?:20\d{2})\s*年|\b\d{1,2}[:：]\d{2}\b/;
const TECHNICAL_OR_PROPER_NOUN_REGEX =
  /[A-Za-z][A-Za-z0-9+#._-]{1,}|[A-Z]{2,}\b|\b[A-Z][a-z]+[A-Z][A-Za-z0-9]*\b/;
const QUESTION_WORD_REGEX =
  /(?:什么|哪个|哪些|哪里|哪儿|哪天|怎么|怎样|为什么|为何|谁|几[点号个天次]?|多少|多久|还记得|记不记得|来着|是不是|有没有|吗|[？?])/;

/**
 * Mixed entity queries (dates, proper nouns/technical terms, or explicit
 * question words) must run FTS5 in parallel with slot scoring even when a
 * compiled cue or situational bridge already fired (fixes "好累 + Keychron 键盘").
 */
const mixedEntityCache = new Map<string, boolean>();

export function shouldForceFtsForMixedEntityQuery(userText: string): boolean {
  const parent = mixedEntityCache.get(userText);
  if (parent !== undefined) return parent;
  const trimmed = userText.trim();
  const result =
    trimmed.length > 0 &&
    (DATE_ENTITY_REGEX.test(trimmed) ||
      TECHNICAL_OR_PROPER_NOUN_REGEX.test(trimmed) ||
      QUESTION_WORD_REGEX.test(trimmed));
  if (mixedEntityCache.size >= 256) mixedEntityCache.clear();
  mixedEntityCache.set(userText, result);
  return result;
}

const FTS_QUESTION_STOP_PHRASES =
  /(?:是什么|什么|哪个|哪些|哪里|哪儿|怎么|怎样|为什么|为何|多少|多久|还记得|记不记得|来着|是不是|有没有|请问|帮我看下|一下|吗)/g;

function prepareMixedEntityFtsQuery(userText: string): string {
  const stripped = userText
    .replace(FTS_QUESTION_STOP_PHRASES, ' ')
    .replace(/[？?！!。]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return stripped.length > 0 ? stripped : userText;
}

export interface FastMindQueryOptions {
  readonly repository?: MemoryRepository;
  /** Legacy alias accepted for BrainStore callers. */
  readonly brainStore?: MemoryRepository;
  readonly lexicon?: DomainLexicon;
  readonly userText: string;
  readonly recentTurns?: readonly Pick<MemoryConversationTurn, 'role' | 'content'>[];
  readonly characterId?: string;
  readonly allowedVisibilityScopes?: readonly string[];
  readonly excludeEpisodeIds?: readonly string[];
  /** Optional ISO-8601 causal cutoff: excludes future episodes and future slot items. */
  readonly asOfIso?: string;
  readonly alwaysRunFts?: boolean;
  readonly maxFtsHits?: number;
  readonly maxSelectedSlots?: number;
  readonly clock?: Clock;
  readonly nowMs?: number;
  readonly turnIndex?: number;
  readonly traceSink?: MemoryTraceSink;
}

export interface FastMindQueryResult {
  readonly guidance: MindPersonaGuidance | null;
  readonly interactionMode: MemoryModeAffinity;
  readonly confidence: number;
  readonly latencyMs: number;
  readonly visibleSlotCount: number;
  readonly ftsHitCount: number;
  readonly forcedFts: boolean;
  readonly selectedSlotIds: readonly number[];
  readonly ftsCandidateIds: readonly string[];
}

interface TokenPosting {
  readonly slotId: number;
  weight: number;
  readonly itemIndices: number[];
}

interface CompiledCueEntry {
  readonly slotId: number;
  readonly cueLower: string;
  readonly weight: number;
}

interface CompiledMindIndex {
  readonly revision: number;
  readonly minuteBucket: number;
  readonly cooldownSignature: string;
  readonly turnIndex?: number;
  readonly asOfIso?: string;
  readonly slots: readonly MentalStateSlotRecord[];
  readonly slotById: ReadonlyMap<number, MentalStateSlotRecord>;
  readonly slotsByKey: ReadonlyMap<string, readonly MentalStateSlotRecord[]>;
  readonly tokenToPostings: ReadonlyMap<string, readonly TokenPosting[]>;
  readonly tokenIdf: ReadonlyMap<string, number>;
  readonly compiledCues: readonly CompiledCueEntry[];
  readonly episodeIdToSlotIds: ReadonlyMap<string, readonly number[]>;
  readonly slotAllCooled: ReadonlyMap<number, boolean>;
  readonly cooledTextsBySlot: ReadonlyMap<number, readonly string[]>;
}

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripTextsCaseInsensitive(text: string, substrings: readonly string[]): string {
  if (!text || substrings.length === 0) return text;
  let output = text;
  for (const sub of substrings) {
    if (!sub.trim()) continue;
    output = output.replace(new RegExp(escapeRegExpLiteral(sub), 'gi'), ' ');
  }
  return output.replace(/\s+/g, ' ').trim();
}

const compiledIndexCache = new WeakMap<MemoryRepository, Map<string, CompiledMindIndex>>();
const cooldownCache = new WeakMap<
  MemoryRepository,
  { readonly revision: number; readonly cooldowns: MentionCooldownsState }
>();

function getCachedMentionCooldowns(repository: MemoryRepository): MentionCooldownsState {
  const revision = repository.getMentalSlotsRevision?.() ?? -1;
  if (revision >= 0) {
    const cached = cooldownCache.get(repository);
    if (cached && cached.revision === revision) return cached.cooldowns;
    const cooldowns = readMentionCooldowns(repository);
    cooldownCache.set(repository, { revision, cooldowns });
    return cooldowns;
  }
  return readMentionCooldowns(repository);
}

const queryTokenCache = new Map<string, readonly string[]>();

function tokenizeQuerySet(text: string): readonly string[] {
  const cached = queryTokenCache.get(text);
  if (cached) return cached;
  const raw = tokenizeForFtsIndex(text);
  if (!raw) {
    if (queryTokenCache.size >= 256) queryTokenCache.clear();
    queryTokenCache.set(text, []);
    return [];
  }
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const tok of raw.split(' ')) {
    if (tok.length >= 2 && !seen.has(tok)) {
      seen.add(tok);
      tokens.push(tok);
    }
  }
  if (queryTokenCache.size >= 256) queryTokenCache.clear();
  queryTokenCache.set(text, tokens);
  return tokens;
}

function addTokenWeight(
  perSlotTokens: Map<string, Map<number, { weight: number; itemIndices: Set<number> }>>,
  token: string,
  slotId: number,
  weight: number,
  itemIndex?: number,
): void {
  if (token.length < 2) return;
  let slotMap = perSlotTokens.get(token);
  if (!slotMap) {
    slotMap = new Map();
    perSlotTokens.set(token, slotMap);
  }
  let entry = slotMap.get(slotId);
  if (!entry) {
    entry = { weight: 0, itemIndices: new Set() };
    slotMap.set(slotId, entry);
  }
  entry.weight += weight;
  if (itemIndex !== undefined) {
    entry.itemIndices.add(itemIndex);
  }
}

function computeItemDecayFactor(item: MentalSlotItem, nowMs: number): number {
  if (item.decayHalfLifeDays === undefined) return 1;
  const anchorIso = item.validFrom ?? item.updatedAt;
  const anchorMs = Date.parse(anchorIso);
  if (!Number.isFinite(anchorMs)) return 1;
  const ageDays = Math.max(0, (nowMs - anchorMs) / 86_400_000);
  const decay = Math.pow(2, -ageDays / Math.max(0.5, item.decayHalfLifeDays));
  return Math.max(0.05, decay);
}

function compileMindIndex(
  slots: readonly MentalStateSlotRecord[],
  revision: number,
  nowMs: number,
  minuteBucket: number,
  cooldowns: MentionCooldownsState,
  turnIndex: number | undefined,
  cooldownSignature: string,
  asOfIso: string | undefined,
): CompiledMindIndex {
  const enforceCausalCutoff = Boolean(asOfIso);
  const cutoffOpts = enforceCausalCutoff ? { enforceCausalCutoff: true } : undefined;
  const slotById = new Map<number, MentalStateSlotRecord>();
  const slotsByKey = new Map<string, MentalStateSlotRecord[]>();
  const perSlotTokens = new Map<
    string,
    Map<number, { weight: number; itemIndices: Set<number> }>
  >();
  const compiledCues: CompiledCueEntry[] = [];
  const episodeIdToSlotIds = new Map<string, Set<number>>();
  const slotAllCooled = new Map<number, boolean>();
  const cooledTextsBySlot = new Map<number, readonly string[]>();

  const registerEpisodeLink = (episodeId: string, slotId: number) => {
    let set = episodeIdToSlotIds.get(episodeId);
    if (!set) {
      set = new Set();
      episodeIdToSlotIds.set(episodeId, set);
    }
    set.add(slotId);
  };

  for (const slot of slots) {
    slotById.set(slot.id, slot);
    const byKey = slotsByKey.get(slot.slotKey) ?? [];
    byKey.push(slot);
    slotsByKey.set(slot.slotKey, byKey);

    const slotUpdatedMs = Date.parse(slot.updatedAt);
    const slotCreatedInFuture =
      enforceCausalCutoff && Number.isFinite(slotUpdatedMs) && slotUpdatedMs > nowMs;
    if (slotCreatedInFuture && slot.items.length === 0) {
      slotAllCooled.set(slot.id, true);
      continue;
    }

    const allItemsSuperseded =
      slot.items.length > 0 && selectableSlotItems(slot, nowMs, cutoffOpts).length === 0;
    if (allItemsSuperseded) {
      slotAllCooled.set(slot.id, true);
      continue;
    }

    // FadeMem differential half-life: slot-level summary/cue weight follows the
    // best-preserved active item (milestone 180d vs trivia 21d, W08).
    const activeItems = selectableSlotItems(slot, nowMs, cutoffOpts);
    const cooledFlags = activeItems.map((item) => {
      const originalIndex = slot.items.indexOf(item);
      return isMentionCooldownActive({
        item,
        record: cooldowns[mentionCooldownKey(slot.slotKey, originalIndex)],
        nowMs,
        ...(turnIndex !== undefined ? { turnIndex } : {}),
      });
    });
    const activeCount = activeItems.length;
    const cooledCount = cooledFlags.filter(Boolean).length;
    slotAllCooled.set(slot.id, activeCount > 0 && cooledCount === activeCount);
    const cooledTexts = activeItems
      .filter((_, idx) => cooledFlags[idx] === true)
      .map((item) => item.text.trim())
      .filter((text) => text.length > 0);
    if (cooledTexts.length > 0) cooledTextsBySlot.set(slot.id, cooledTexts);

    let slotFactor = 1;
    if (activeItems.some((item) => item.decayHalfLifeDays !== undefined)) {
      slotFactor = Math.max(
        ...activeItems.map((item) => {
          const decay = computeItemDecayFactor(item, nowMs);
          const salienceMul = item.salience !== undefined ? 0.5 + item.salience * 0.5 : 1;
          return decay * salienceMul;
        }),
      );
    }

    const baseSummaryText =
      slotCreatedInFuture && activeItems.length > 0
        ? activeItems.map((item) => item.text).join('；')
        : slot.summaryText;
    const summaryForIndex =
      cooledTexts.length > 0
        ? stripTextsCaseInsensitive(baseSummaryText, cooledTexts)
        : baseSummaryText;
    for (const cue of slot.triggerCues ?? []) {
      const cueLower = cue.trim().toLowerCase();
      if (cueLower.length === 0) continue;
      const cueTouchesCooled =
        cooledTexts.length > 0 &&
        cooledTexts.some((ct) => {
          const lower = ct.toLowerCase();
          return lower.includes(cueLower) || cueLower.includes(lower);
        });
      if (cueTouchesCooled) continue;
      if (slotCreatedInFuture && activeItems.length > 0) {
        const activeBlob = activeItems.map((item) => item.text.toLowerCase()).join(' ');
        if (!activeBlob.includes(cueLower)) continue;
      }
      compiledCues.push({ slotId: slot.id, cueLower, weight: 4.0 * slotFactor });
      for (const tok of tokenizeQuerySet(cueLower)) {
        addTokenWeight(perSlotTokens, tok, slot.id, 3.0 * slotFactor);
      }
    }

    for (const tok of tokenizeQuerySet(summaryForIndex)) {
      addTokenWeight(perSlotTokens, tok, slot.id, 1.2 * slotFactor);
    }

    let activeCursor = 0;
    slot.items.forEach((item, idx) => {
      const isActive =
        item.superseded !== true &&
        !isSlotItemExpired(item, nowMs) &&
        (!enforceCausalCutoff || !isSlotItemFutureForAsOf(item, nowMs));
      if (!isActive) return;
      const cooled = cooledFlags[activeCursor] ?? false;
      activeCursor += 1;
      if (cooled) return;

      let itemWeight = item.resolved === true ? 0.7 : 1.8;
      const decay = computeItemDecayFactor(item, nowMs);
      const salienceMul = item.salience !== undefined ? 0.5 + item.salience * 0.5 : 1;
      itemWeight = itemWeight * decay * salienceMul;
      if (itemWeight <= 0) return;
      for (const tok of tokenizeQuerySet(item.text)) {
        addTokenWeight(perSlotTokens, tok, slot.id, itemWeight, idx);
      }
      for (const epId of item.episodeIds) {
        registerEpisodeLink(epId, slot.id);
      }
    });

    for (const epId of slot.provenanceEpisodeIds) {
      registerEpisodeLink(epId, slot.id);
    }
  }

  const slotCount = Math.max(1, slots.length);
  const tokenToPostings = new Map<string, TokenPosting[]>();
  const tokenIdf = new Map<string, number>();

  for (const [token, slotMap] of perSlotTokens.entries()) {
    const df = slotMap.size;
    tokenIdf.set(token, Math.max(0.5, Math.log(1 + slotCount / df)));
    const postings: TokenPosting[] = [];
    for (const [slotId, data] of slotMap.entries()) {
      postings.push({
        slotId,
        weight: data.weight,
        itemIndices: Array.from(data.itemIndices),
      });
    }
    tokenToPostings.set(token, postings);
  }

  const episodeLinksFrozen = new Map<string, readonly number[]>();
  for (const [epId, slotSet] of episodeIdToSlotIds.entries()) {
    episodeLinksFrozen.set(epId, Array.from(slotSet));
  }

  return {
    revision,
    minuteBucket,
    cooldownSignature,
    ...(turnIndex !== undefined ? { turnIndex } : {}),
    ...(asOfIso ? { asOfIso } : {}),
    slots,
    slotById,
    slotsByKey,
    tokenToPostings,
    tokenIdf,
    compiledCues,
    episodeIdToSlotIds: episodeLinksFrozen,
    slotAllCooled,
    cooledTextsBySlot,
  };
}

function getOrCompileMindIndex(
  repository: MemoryRepository,
  characterId: string,
  nowMs: number,
  cooldowns: MentionCooldownsState,
  turnIndex: number | undefined,
  asOfIso: string | undefined,
): CompiledMindIndex {
  const revision = repository.getMentalSlotsRevision?.() ?? -1;
  const minuteBucket = Math.floor(nowMs / 60_000);
  const cooldownSignature = JSON.stringify(cooldowns);
  if (revision >= 0 && !asOfIso) {
    let charMap = compiledIndexCache.get(repository);
    const cached = charMap?.get(characterId);
    if (
      cached &&
      cached.revision === revision &&
      cached.minuteBucket === minuteBucket &&
      cached.cooldownSignature === cooldownSignature &&
      cached.turnIndex === turnIndex &&
      cached.asOfIso === undefined
    ) {
      return cached;
    }
    const slots = repository.listMentalStateSlots(characterId);
    const compiled = compileMindIndex(
      slots,
      revision,
      nowMs,
      minuteBucket,
      cooldowns,
      turnIndex,
      cooldownSignature,
      undefined,
    );
    if (!charMap) {
      charMap = new Map();
      compiledIndexCache.set(repository, charMap);
    }
    charMap.set(characterId, compiled);
    return compiled;
  }

  const slots = repository.listMentalStateSlots(characterId);
  return compileMindIndex(
    slots,
    revision,
    nowMs,
    minuteBucket,
    cooldowns,
    turnIndex,
    cooldownSignature,
    asOfIso,
  );
}

interface SlotScoreState {
  score: number;
  compiledCueHits: number;
  bridgeAxes: Set<string>;
  ftsGraphHits: number;
  lexicalTokenHits: number;
  matchedItemIndices: Set<number>;
}

function hasSlotContent(
  slot: MentalStateSlotRecord,
  nowMs = Date.now(),
  enforceCausalCutoff = false,
): boolean {
  const cutoffOpts = enforceCausalCutoff ? { enforceCausalCutoff: true } : undefined;
  const hasActiveItems = selectableSlotItems(slot, nowMs, cutoffOpts).length > 0;
  if (slot.items.length > 0 && !hasActiveItems) return false;
  if (
    enforceCausalCutoff &&
    slot.items.length === 0 &&
    Number.isFinite(Date.parse(slot.updatedAt)) &&
    Date.parse(slot.updatedAt) > nowMs
  ) {
    return false;
  }
  return slot.summaryText.trim().length > 0 || hasActiveItems;
}

const FAST_PREMISE_CHECK_RE =
  /(?:(?:上次|之前|那次|上个月|去年|以前)(?:我们|咱们|咱俩)一起|(?:我们|咱们|咱俩)(?:上次|之前|那次|上个月|去年|以前)(?:一起|去过|看过|吃过|拍过)|记得(?:我们|咱们|咱俩)一起|didn'?t\s+we|remember\s+when\s+we)/i;

const PRACTICAL_RECAP_RE =
  /(?:拎一下|理一下|盘一下|盘盘|总结一下|梳理一下|记着|值得留着).*(?:正事|要紧|重点|该记)|(?:有啥|有哪些|什么)(?:正事|要紧事)/i;

const EMOTIONAL_TOPIC_RE =
  /(?:情绪|难过|哭|吵架|低落|难受|崩溃|委屈|压力|烦躁|焦虑|外婆|妈妈)/i;

const EMOTIONAL_SLOTS = new Set<string>([
  'relationship.emotional_residue',
  'user.psychology_pattern',
]);

function selectDirectorNote(options: {
  readonly interactionMode: MemoryModeAffinity;
  readonly axes: ReadonlySet<string>;
  readonly hasExplicitMemories: boolean;
  readonly hasDqaExcerpts: boolean;
  readonly userText: string;
}): string {
  const { interactionMode, axes, hasExplicitMemories, hasDqaExcerpts, userText } = options;
  if (hasDqaExcerpts && FAST_PREMISE_CHECK_RE.test(userText)) {
    return '先严格核对“直接相关过往记录”中的原始事实（是谁做的、是否一起去、结果如何）；若主人前提与记录不符，先温和明确地澄清事实，严禁顺着附和或编造共同经历，也不要扯入无关记忆。';
  }
  if (PRACTICAL_RECAP_RE.test(userText) && hasExplicitMemories) {
    return '主人正在拎出值得记住的“正事”，请逐条清晰点出所有相关的具体计划、习惯或决定，过滤日常流水账与无关情绪杂讯，简洁直接。';
  }
  if (axes.has('fatigue_open_loop') && hasExplicitMemories && interactionMode !== 'work') {
    return '先共情主人的疲惫，不要机械顺着劝躺平，也不要生硬说教；用嘴硬心软的朋友口吻轻轻点出之前的约定，提议先试着做一小步。';
  }
  if (axes.has('distress_support') && hasExplicitMemories) {
    return '先读懂主人当下的烦躁或压力，严格按支持偏好陪在身边接住情绪，避免说教或机械分析大道理，自然带出共同经历里的默契。';
  }
  if (axes.has('gift') && hasExplicitMemories) {
    return '主人提到了彼此之间送出或留存的物件/约定，用温柔珍视又带点嘴硬的口吻自然接上这份共同记忆。';
  }
  if (axes.has('world_rule') && hasExplicitMemories) {
    return '对话触及共同约定的世界规则或 Loft 设定，自然遵守并呼应这些共享边界与背景，不要生硬背诵规则条目。';
  }
  if (axes.has('role') && hasExplicitMemories) {
    return '紧扣 Neeko 自身一贯的性格底色、原则与生活习惯作答，保持活体角色的连贯感。';
  }
  if (interactionMode === 'work') {
    return '当前处于工作模式：优先干练准确地协助解决代码/PR/事务，私人情绪或作息状态保持 silent_inform，只体现在体贴与节奏控制上，绝不突兀点破。';
  }
  if (hasDqaExcerpts && !hasExplicitMemories) {
    return '结合检索到的过往记录准确回应主人的事实回忆或询问，用熟人的自然口吻回答，不要像翻数据库一样报流水账。';
  }
  return '结合当下的关系脉络与共同经历自然接话，把命中的记忆融进语气和态度里，严禁机械复述档案。';
}

export function queryFastClock(options: FastMindQueryOptions): FastMindQueryResult {
  const startMs = performance.now();
  const repository = options.repository ?? options.brainStore;
  if (!repository) {
    throw new Error('queryFastClock requires repository or brainStore');
  }
  const lex = resolveLexicon(options.lexicon);
  const characterId = options.characterId ?? 'neeko';
  const recentTurns = options.recentTurns ?? [];
  const interactionMode = detectInteractionMode(options.userText, recentTurns, options.lexicon);
  const parsedAsOfMs = options.asOfIso ? Date.parse(options.asOfIso) : NaN;
  const enforceCausalCutoff = Boolean(options.asOfIso && Number.isFinite(parsedAsOfMs));
  const effectiveAsOfIso = enforceCausalCutoff ? options.asOfIso : undefined;
  const cutoffOpts = enforceCausalCutoff ? { enforceCausalCutoff: true } : undefined;
  const nowMs = enforceCausalCutoff
    ? parsedAsOfMs
    : (options.nowMs ?? options.clock?.nowMs() ?? systemClock.nowMs());
  const cooldowns = getCachedMentionCooldowns(repository);
  const index = getOrCompileMindIndex(
    repository,
    characterId,
    nowMs,
    cooldowns,
    options.turnIndex,
    effectiveAsOfIso,
  );

  const scopeSet = options.allowedVisibilityScopes
    ? new Set(options.allowedVisibilityScopes)
    : null;
  const visibleSlots = scopeSet
    ? index.slots.filter((s) => scopeSet.has(s.visibilityScope))
    : index.slots;
  const visibleSlotIds = new Set(visibleSlots.map((s) => s.id));

  const scoreMap = new Map<number, SlotScoreState>();
  const ensureScoreState = (slotId: number): SlotScoreState => {
    let state = scoreMap.get(slotId);
    if (!state) {
      state = {
        score: 0,
        compiledCueHits: 0,
        bridgeAxes: new Set(),
        ftsGraphHits: 0,
        lexicalTokenHits: 0,
        matchedItemIndices: new Set(),
      };
      scoreMap.set(slotId, state);
    }
    return state;
  };

  const normalizedUserText = options.userText.trim().toLowerCase();

  // 1. Offline-compiled triggerCues substring matching
  let preFtsCompiledCueHits = 0;
  for (const cueEntry of index.compiledCues) {
    if (!visibleSlotIds.has(cueEntry.slotId)) continue;
    if (index.slotAllCooled.get(cueEntry.slotId) === true) continue;
    if (normalizedUserText.includes(cueEntry.cueLower)) {
      const st = ensureScoreState(cueEntry.slotId);
      st.score += cueEntry.weight;
      st.compiledCueHits += 1;
      preFtsCompiledCueHits += 1;
    }
  }

  // 2. Lexicon-driven situational bridges (zero-keyword-overlap Conway bridges)
  let preFtsBridgeHits = 0;
  const applyBridge = (
    axis: string,
    slotKeys: readonly string[],
    boost: number,
    preferUnresolvedItems: boolean,
  ) => {
    for (const key of slotKeys) {
      const candidates = index.slotsByKey.get(key) ?? [];
      for (const slot of candidates) {
        if (
          !visibleSlotIds.has(slot.id) ||
          !hasSlotContent(slot, nowMs, enforceCausalCutoff) ||
          index.slotAllCooled.get(slot.id) === true
        ) {
          continue;
        }
        const st = ensureScoreState(slot.id);
        st.score += boost;
        st.bridgeAxes.add(axis);
        preFtsBridgeHits += 1;
        if (preferUnresolvedItems) {
          slot.items.forEach((item, idx) => {
            if (
              item.superseded !== true &&
              item.resolved !== true &&
              !isSlotItemExpired(item, nowMs) &&
              (!enforceCausalCutoff || !isSlotItemFutureForAsOf(item, nowMs)) &&
              st.matchedItemIndices.size < 4
            ) {
              st.matchedItemIndices.add(idx);
            }
          });
        }
      }
    }
  };

  for (const bridge of lex.situationalBridges) {
    if (bridge.excludeInWorkMode && interactionMode === 'work') continue;
    if (!bridge.pattern.test(options.userText)) continue;
    applyBridge(
      bridge.axis,
      bridge.slotKeys,
      bridge.boost,
      bridge.preferUnresolvedItems === true,
    );
  }

  // 3. Inverted token IDF scoring across slots & structured items
  const queryTokens = tokenizeQuerySet(options.userText);
  for (const tok of queryTokens) {
    const postings = index.tokenToPostings.get(tok);
    if (!postings) continue;
    const idf = index.tokenIdf.get(tok) ?? 1.0;
    for (const p of postings) {
      if (!visibleSlotIds.has(p.slotId)) continue;
      if (index.slotAllCooled.get(p.slotId) === true) continue;
      const st = ensureScoreState(p.slotId);
      st.score += Math.min(2.4, p.weight * 0.65) * idf;
      st.lexicalTokenHits += 1;
      for (const idx of p.itemIndices) {
        st.matchedItemIndices.add(idx);
      }
    }
  }

  // 4. Think-Before-Search with mixed entity forced FTS5 (M3.2)
  const mixedEntityQuery = shouldForceFtsForMixedEntityQuery(options.userText);
  const shouldRunFts =
    visibleSlots.length === 0 ||
    (preFtsCompiledCueHits === 0 && preFtsBridgeHits === 0) ||
    options.alwaysRunFts === true ||
    mixedEntityQuery;

  let ftsEpisodes: EpisodeRecord[] = [];
  if (shouldRunFts) {
    const excludedEpSet = options.excludeEpisodeIds ? new Set(options.excludeEpisodeIds) : null;
    const ftsLimit = Math.max(1, options.maxFtsHits ?? 6);
    const ftsQueryText = mixedEntityQuery
      ? prepareMixedEntityFtsQuery(options.userText)
      : options.userText;
    const rawFtsEpisodes = repository.searchEpisodesFts(
      ftsQueryText,
      excludedEpSet ? ftsLimit + excludedEpSet.size : ftsLimit,
      {
        excludeTainted: true,
        excludeExternalUntrusted: true,
        characterId,
        ...(options.allowedVisibilityScopes
          ? { allowedVisibilityScopes: options.allowedVisibilityScopes }
          : {}),
        ...(effectiveAsOfIso ? { asOfIso: effectiveAsOfIso } : {}),
      },
    );
    ftsEpisodes = excludedEpSet
      ? rawFtsEpisodes.filter((ep) => !excludedEpSet.has(ep.id)).slice(0, ftsLimit)
      : rawFtsEpisodes;
  }

  if (visibleSlots.length === 0 && ftsEpisodes.length === 0) {
    return {
      guidance: null,
      interactionMode,
      confidence: 0,
      latencyMs: performance.now() - startMs,
      visibleSlotCount: 0,
      ftsHitCount: 0,
      forcedFts: mixedEntityQuery,
      selectedSlotIds: [],
      ftsCandidateIds: [],
    };
  }

  // 5. 1-hop reverse provenance graph: boost slots linked to clean FTS5 episode hits
  for (const ep of ftsEpisodes) {
    const linkedSlotIds = index.episodeIdToSlotIds.get(ep.id);
    if (!linkedSlotIds) continue;
    for (const slotId of linkedSlotIds) {
      if (!visibleSlotIds.has(slotId)) continue;
      if (index.slotAllCooled.get(slotId) === true) continue;
      const st = ensureScoreState(slotId);
      st.score += 2.8;
      st.ftsGraphHits += 1;
    }
  }

  // Downweight slots whose active items are entirely in mention cooldown (W09)
  for (const [slotId, st] of scoreMap.entries()) {
    if (index.slotAllCooled.get(slotId) === true) {
      st.score *= 0.2;
      st.matchedItemIndices.clear();
    }
  }

  // Rank candidate slots above minimum activation threshold
  const ranked = Array.from(scoreMap.entries())
    .filter(
      ([slotId, st]) =>
        st.score >= 1.75 && index.slotAllCooled.get(slotId) !== true,
    )
    .sort((a, b) => b[1].score - a[1].score || a[0] - b[0])
    .slice(0, options.maxSelectedSlots ?? 6);

  const selections: MindSelection[] = [];
  const activatedAxes = new Set<string>();
  let totalCompiledCueHits = 0;
  let totalFtsGraphHits = 0;
  let maxScore = 0;

  const isPracticalRecap =
    PRACTICAL_RECAP_RE.test(options.userText) && !EMOTIONAL_TOPIC_RE.test(options.userText);
  const hasConcretePracticalSlot = ranked.some(([slotId]) => {
    const k = index.slotById.get(slotId)?.slotKey;
    return k === 'user.goal' || k === 'user.preference_life' || k === 'relationship.open_loop';
  });

  for (const [slotId, st] of ranked) {
    const slot = index.slotById.get(slotId);
    if (!slot || !hasSlotContent(slot, nowMs, enforceCausalCutoff)) continue;
    const c = Array.from(st.matchedItemIndices)
      .filter((idx) => {
        const item = slot.items[idx];
        return (
          item !== undefined &&
          item.superseded !== true &&
          !isSlotItemExpired(item, nowMs) &&
          (!enforceCausalCutoff || !isSlotItemFutureForAsOf(item, nowMs))
        );
      })
      .slice(0, 4);
    const defaultDiscretion: MemoryDiscretion =
      (interactionMode === 'work' && lex.privateCompanionSlots.has(slot.slotKey)) ||
      (isPracticalRecap && hasConcretePracticalSlot && EMOTIONAL_SLOTS.has(slot.slotKey))
        ? 'silent_inform'
        : 'explicit_mention';

    selections.push({
      id: slotId,
      ...(c.length > 0 ? { c } : {}),
      discretion: defaultDiscretion,
    });

    for (const axis of st.bridgeAxes) activatedAxes.add(axis);
    totalCompiledCueHits += st.compiledCueHits;
    totalFtsGraphHits += st.ftsGraphHits;
    if (st.score > maxScore) maxScore = st.score;
  }

  // Recency Override check across recent turns + current userText
  const combinedTurns: Array<Pick<MemoryConversationTurn, 'role' | 'content'>> = [
    ...recentTurns,
    { role: 'user', content: options.userText },
  ];
  const recencyCorrection = detectRecencyCorrection(
    combinedTurns,
    lex.recencyCorrectionPatterns,
  );
  if (recencyCorrection) {
    const correctionTokens = new Set(tokenizeQuerySet(recencyCorrection));
    const selectedIds = new Set(selections.map((s) => s.id));
    const visibleSlotsList = index.slots.filter((s) => visibleSlotIds.has(s.id));
    for (const slot of visibleSlotsList) {
      if (slot.epistemicKind !== 'hypothesis') continue;
      const isSelected = selectedIds.has(slot.id);
      const slotTokens = tokenizeQuerySet(
        `${slot.summaryText} ${selectableSlotItems(slot, nowMs)
          .map((i) => i.text)
          .join(' ')}`,
      );
      const overlapsCorrection = slotTokens.some((tok) => correctionTokens.has(tok));
      if (isSelected || overlapsCorrection) {
        repository.decayHypothesisConfidenceBySlot(slot.id, 0.25);
      }
    }
  }

  // 6. Contextual Membrane & single batched episode resolution (zero N+1)
  const silentInformCues: string[] = [];
  const explicitSelectionSpecs: Array<{
    readonly slot: MentalStateSlotRecord;
    readonly candidateEpisodeIds: readonly string[];
  }> = [];
  const allCandidateEpisodeIds = new Set<string>();

  for (const sel of selections) {
    const slot = index.slotById.get(sel.id);
    if (!slot) continue;
    const finalDiscretion = enforceContextualMembrane(
      slot,
      sel.discretion,
      interactionMode,
      options.userText,
      options.lexicon,
      nowMs,
      enforceCausalCutoff,
    );
    if (finalDiscretion === 'retain') continue;

    if (finalDiscretion === 'silent_inform') {
      const activeItems = selectableSlotItems(slot, nowMs, cutoffOpts);
      const cooledTexts = index.cooledTextsBySlot.get(slot.id) ?? [];
      const slotUpdatedInFuture =
        enforceCausalCutoff &&
        Number.isFinite(Date.parse(slot.updatedAt)) &&
        Date.parse(slot.updatedAt) > nowMs;
      const rawCueSummary =
        (!slotUpdatedInFuture ? slot.summaryText.trim() : '') ||
        activeItems
          .slice(0, 2)
          .map((i) => i.text)
          .join('; ');
      const cueSummary = stripTextsCaseInsensitive(rawCueSummary, cooledTexts);
      if (cueSummary) {
        silentInformCues.push(`[${slot.slotKey}] ${cueSummary.slice(0, 140)}`);
      }
      continue;
    }

    const selectedItems: MentalSlotItem[] = [];
    if (sel.c && sel.c.length > 0) {
      for (const idx of sel.c) {
        const item = slot.items[idx];
        if (
          item &&
          item.superseded !== true &&
          !isSlotItemExpired(item, nowMs) &&
          (!enforceCausalCutoff || !isSlotItemFutureForAsOf(item, nowMs))
        ) {
          selectedItems.push(item);
        }
      }
    }
    const dedupedCandidateIds = resolveSlotEvidenceEpisodeIds(slot, {
      selectedItems,
      nowMs,
      ...(enforceCausalCutoff ? { enforceCausalCutoff: true } : {}),
    });
    for (const id of dedupedCandidateIds) {
      allCandidateEpisodeIds.add(id);
    }
    explicitSelectionSpecs.push({ slot, candidateEpisodeIds: dedupedCandidateIds });
  }

  if (interactionMode === 'work') {
    const visibleSlotsList = index.slots.filter((s) => visibleSlotIds.has(s.id));
    for (const slot of visibleSlotsList) {
      if (
        lex.privateCompanionSlots.has(slot.slotKey) &&
        hasSlotContent(slot, nowMs, enforceCausalCutoff) &&
        slot.summaryText.trim().length > 0 &&
        !slotExplicitlyReferencedInText(options.userText, slot, nowMs, enforceCausalCutoff) &&
        !silentInformCues.some((c) => c.startsWith(`[${slot.slotKey}]`))
      ) {
        silentInformCues.push(`[${slot.slotKey}] ${slot.summaryText.slice(0, 140)}`);
      }
    }
  }

  const resolvedEpisodes =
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
  const episodeById = new Map(resolvedEpisodes.map((ep) => [ep.id, ep]));

  const explicitMemories: MindExplicitMemory[] = [];
  const coveredEpisodeIds = new Set<string>();
  let totalEvidenceCount = 0;

  for (const spec of explicitSelectionSpecs) {
    const remainingBudget = Math.max(0, MAX_LINKED_EVIDENCE - totalEvidenceCount);
    const linkedExcerpts: string[] = [];
    const seenForSlot = new Set<string>();

    if (remainingBudget > 0) {
      for (const epId of spec.candidateEpisodeIds) {
        if (linkedExcerpts.length >= remainingBudget) break;
        if (seenForSlot.has(epId)) continue;
        const ep = episodeById.get(epId);
        if (!ep) continue;
        seenForSlot.add(epId);
        coveredEpisodeIds.add(epId);
        const snippet = formatEpisodeSnippet(ep);
        if (snippet) {
          linkedExcerpts.push(snippet);
        }
      }
    }

    totalEvidenceCount += linkedExcerpts.length;
    const activeItems = selectableSlotItems(spec.slot, nowMs, cutoffOpts).filter(
      (item) => item.resolved !== true,
    );
    const cooledTexts = index.cooledTextsBySlot.get(spec.slot.id) ?? [];
    const slotUpdatedInFuture =
      enforceCausalCutoff &&
      Number.isFinite(Date.parse(spec.slot.updatedAt)) &&
      Date.parse(spec.slot.updatedAt) > nowMs;
    const rawSummary =
      (!slotUpdatedInFuture ? spec.slot.summaryText.trim() : '') ||
      activeItems
        .slice(0, 3)
        .map((i) => i.text)
        .join('; ');
    let summary = stripTextsCaseInsensitive(rawSummary, cooledTexts);
    if (!summary) {
      summary = activeItems
        .filter((i) => !cooledTexts.includes(i.text.trim()))
        .slice(0, 3)
        .map((i) => i.text)
        .join('; ');
    }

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

  // Direct DQA excerpts from FTS5 not already covered by explicitMemories
  const dqaExcerpts: string[] = [];
  for (const ep of ftsEpisodes) {
    if (dqaExcerpts.length >= 4) break;
    if (coveredEpisodeIds.has(ep.id)) continue;
    const snippet = formatEpisodeSnippet(ep);
    if (snippet) {
      dqaExcerpts.push(snippet);
    }
  }

  // Calibrated confidence score
  let confidence = 0.25;
  const isBareGreeting = lex.bareGreetingRegex.test(options.userText.trim());
  if (isBareGreeting && totalCompiledCueHits === 0 && ftsEpisodes.length === 0) {
    confidence = 0.2;
  } else if (totalCompiledCueHits > 0) {
    confidence = 0.92;
  } else if (activatedAxes.size > 0 && explicitMemories.length > 0) {
    confidence = 0.88;
  } else if (totalFtsGraphHits > 0 && explicitMemories.length > 0) {
    confidence = 0.85;
  } else if (explicitMemories.length > 0 && maxScore >= 2.2) {
    confidence = 0.8;
  } else if (dqaExcerpts.length > 0) {
    confidence = 0.82;
  } else if (explicitMemories.length > 0) {
    confidence = 0.58;
  } else if (silentInformCues.length > 0) {
    confidence = 0.35;
  }

  const latencyMs = Number((performance.now() - startMs).toFixed(4));
  const directorNote = selectDirectorNote({
    interactionMode,
    axes: activatedAxes,
    hasExplicitMemories: explicitMemories.length > 0,
    hasDqaExcerpts: dqaExcerpts.length > 0,
    userText: options.userText,
  });

  const guidance: MindPersonaGuidance = {
    interactionMode,
    directorNote,
    explicitMemories,
    silentInformCues: silentInformCues.slice(0, 4),
    ...(recencyCorrection ? { recencyOverrideNote: recencyCorrection } : {}),
    ...(dqaExcerpts.length > 0 ? { dqaExcerpts } : {}),
    engine: 'fast_clock',
    latencyMs,
    confidence,
  };

  return {
    guidance,
    interactionMode,
    confidence,
    latencyMs,
    visibleSlotCount: visibleSlots.length,
    ftsHitCount: ftsEpisodes.length,
    forcedFts: mixedEntityQuery,
    selectedSlotIds: selections.map((s) => s.id),
    ftsCandidateIds: ftsEpisodes.map((ep) => ep.id),
  };
}

export const queryFastMindEngine = queryFastClock;
export const runFastClock = queryFastClock;
