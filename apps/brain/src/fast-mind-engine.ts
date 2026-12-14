import type {
  EpisodeRecord,
  MemoryDiscretion,
  MemoryModeAffinity,
  MentalStateSlotRecord,
  MindExplicitMemory,
  MindPersonaGuidance,
  MindSelection,
} from '@neeko/protocol';
import type { BrainStore, ConversationTurn } from './brain-store.js';
import { tokenizeForFtsIndex } from './fts-tokenizer.js';
import { detectRecencyCorrection } from './memory-context.js';

export const MAX_LINKED_EVIDENCE = 16;

const WORK_MODE_REGEX =
  /(?:\bpr\b|\bci\b|\bgit\b|\bapi\b|\bsql\b|\btypescript\b|\bvitest\b|\bdebug\b|\bdeploy\b|\bissue\b|代码|报错|编译|构建|测试|合并|审批|仓库|邮件|部署|接口|文档审阅|修一下|看下.*pr|看下.*ci|pull request)/i;

const FATIGUE_OR_POSTPONE_REGEX =
  /(?:好累|累了|改天|下次|明天再|不想写|懒得|拖延|没时间|好忙|算了|疲惫|tired|later|procrastinat|exhausted)/i;

const DISTRESS_OR_SUPPORT_REGEX =
  /(?:好烦|烦死了?|开会|压力大|吵架|被否决|委屈|难受|崩溃|失眠|睡不着|别说大道理|别讲道理|只要陪|太长了|直接说重点|心情不好|郁闷|焦虑|annoying|stressed|argument|rejected|insomnia|just listen)/i;

const GIFT_OR_KEEPSAKE_REGEX =
  /(?:送你|给你的|借你|留下的|那个东西|小东西|小物件|礼物|摆件|杯子|耳机|答应过|gift|keepsake|promised)/i;

const HISTORY_OR_RELATIONSHIP_REGEX =
  /(?:还记得|那次|那天|我们之间|关系|以前聊过|remember when|that time)/i;

const WORLD_RULE_REGEX =
  /(?:规则|规矩|约定好|暗号|密码|禁忌|不能|必须|阁楼|loft|房间|猫娘|姐妹|helia|aris|xenia|kira|world rule|safe word)/i;

const ROLE_CONSISTENCY_REGEX =
  /(?:你在干嘛|平时|你喜欢|原则|底线|怎么看我|傲娇|口是心非|你的性格|你自己|what do you do|your principles)/i;

const BARE_GREETING_REGEX =
  /^(?:早安?|晚安?|你好|哈喽|嗨|在吗|hi|hello|hey|morning|good night)[！!。.~～\s]*$/i;

export const PRIVATE_COMPANION_SLOTS: ReadonlySet<string> = new Set([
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

export function extractSimpleCjkBigrams(text: string): string[] {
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

export function slotExplicitlyReferencedInText(
  userText: string,
  slot: MentalStateSlotRecord,
): boolean {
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

export function enforceContextualMembrane(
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

export function formatEpisodeSnippet(ep: EpisodeRecord): string {
  const snippet = ep.content.replace(/\s+/g, ' ').trim().slice(0, 220);
  return snippet ? `[${ep.createdAt.slice(0, 10)}] ${snippet}` : '';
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
  readonly slots: readonly MentalStateSlotRecord[];
  readonly slotById: ReadonlyMap<number, MentalStateSlotRecord>;
  readonly slotsByKey: ReadonlyMap<string, readonly MentalStateSlotRecord[]>;
  readonly tokenToPostings: ReadonlyMap<string, readonly TokenPosting[]>;
  readonly tokenIdf: ReadonlyMap<string, number>;
  readonly compiledCues: readonly CompiledCueEntry[];
  readonly episodeIdToSlotIds: ReadonlyMap<string, readonly number[]>;
}

const compiledIndexCache = new WeakMap<BrainStore, Map<string, CompiledMindIndex>>();

function tokenizeQuerySet(text: string): string[] {
  const raw = tokenizeForFtsIndex(text);
  if (!raw) return [];
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const tok of raw.split(' ')) {
    if (tok.length >= 2 && !seen.has(tok)) {
      seen.add(tok);
      tokens.push(tok);
    }
  }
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

function compileMindIndex(
  slots: readonly MentalStateSlotRecord[],
  revision: number,
): CompiledMindIndex {
  const slotById = new Map<number, MentalStateSlotRecord>();
  const slotsByKey = new Map<string, MentalStateSlotRecord[]>();
  const perSlotTokens = new Map<
    string,
    Map<number, { weight: number; itemIndices: Set<number> }>
  >();
  const compiledCues: CompiledCueEntry[] = [];
  const episodeIdToSlotIds = new Map<string, Set<number>>();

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

    for (const cue of slot.triggerCues ?? []) {
      const cueLower = cue.trim().toLowerCase();
      if (cueLower.length > 0) {
        compiledCues.push({ slotId: slot.id, cueLower, weight: 4.0 });
        for (const tok of tokenizeQuerySet(cueLower)) {
          addTokenWeight(perSlotTokens, tok, slot.id, 3.0);
        }
      }
    }

    for (const tok of tokenizeQuerySet(slot.summaryText)) {
      addTokenWeight(perSlotTokens, tok, slot.id, 1.2);
    }

    slot.items.forEach((item, idx) => {
      const itemWeight = item.resolved === true ? 0.7 : 1.8;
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
    slots,
    slotById,
    slotsByKey,
    tokenToPostings,
    tokenIdf,
    compiledCues,
    episodeIdToSlotIds: episodeLinksFrozen,
  };
}

function getOrCompileMindIndex(brainStore: BrainStore, characterId: string): CompiledMindIndex {
  const revision = brainStore.getMentalSlotsRevision?.() ?? -1;
  if (revision >= 0) {
    let charMap = compiledIndexCache.get(brainStore);
    const cached = charMap?.get(characterId);
    if (cached && cached.revision === revision) {
      return cached;
    }
    const slots = brainStore.listMentalStateSlots(characterId);
    const compiled = compileMindIndex(slots, revision);
    if (!charMap) {
      charMap = new Map();
      compiledIndexCache.set(brainStore, charMap);
    }
    charMap.set(characterId, compiled);
    return compiled;
  }

  const slots = brainStore.listMentalStateSlots(characterId);
  return compileMindIndex(slots, -1);
}

type SituationalAxis = 'fatigue_open_loop' | 'distress_support' | 'gift' | 'world_rule' | 'role';

interface SlotScoreState {
  score: number;
  compiledCueHits: number;
  bridgeAxes: Set<SituationalAxis>;
  ftsGraphHits: number;
  lexicalTokenHits: number;
  matchedItemIndices: Set<number>;
}

function hasSlotContent(slot: MentalStateSlotRecord): boolean {
  return slot.summaryText.trim().length > 0 || slot.items.length > 0;
}

function selectDirectorNote(options: {
  readonly interactionMode: MemoryModeAffinity;
  readonly axes: ReadonlySet<SituationalAxis>;
  readonly hasExplicitMemories: boolean;
  readonly hasDqaExcerpts: boolean;
}): string {
  const { interactionMode, axes, hasExplicitMemories, hasDqaExcerpts } = options;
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

export interface FastMindQueryOptions {
  readonly brainStore: BrainStore;
  readonly userText: string;
  readonly recentTurns?: readonly Pick<ConversationTurn, 'role' | 'content'>[];
  readonly characterId?: string;
  readonly allowedVisibilityScopes?: readonly string[];
  readonly excludeEpisodeIds?: readonly string[];
  readonly alwaysRunFts?: boolean;
  readonly maxFtsHits?: number;
  readonly maxSelectedSlots?: number;
}

export interface FastMindQueryResult {
  readonly guidance: MindPersonaGuidance | null;
  readonly interactionMode: MemoryModeAffinity;
  readonly confidence: number;
  readonly latencyMs: number;
  readonly visibleSlotCount: number;
  readonly ftsHitCount: number;
}

export function queryFastMindEngine(options: FastMindQueryOptions): FastMindQueryResult {
  const startMs = performance.now();
  const characterId = options.characterId ?? 'neeko';
  const recentTurns = options.recentTurns ?? [];
  const interactionMode = detectInteractionMode(options.userText, recentTurns);
  const index = getOrCompileMindIndex(options.brainStore, characterId);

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

  // 1. Offline-compiled triggerCues substring matching (highest precision, ~0.05ms in-memory)
  let preFtsCompiledCueHits = 0;
  for (const cueEntry of index.compiledCues) {
    if (!visibleSlotIds.has(cueEntry.slotId)) continue;
    if (normalizedUserText.includes(cueEntry.cueLower)) {
      const st = ensureScoreState(cueEntry.slotId);
      st.score += cueEntry.weight;
      st.compiledCueHits += 1;
      preFtsCompiledCueHits += 1;
    }
  }

  // 2. Built-in SMR 5-axis situational bridges (zero-keyword-overlap Conway bridges)
  let preFtsBridgeHits = 0;
  const applyBridge = (
    axis: SituationalAxis,
    slotKeys: readonly string[],
    boost: number,
    preferUnresolvedItems: boolean,
  ) => {
    for (const key of slotKeys) {
      const candidates = index.slotsByKey.get(key) ?? [];
      for (const slot of candidates) {
        if (!visibleSlotIds.has(slot.id) || !hasSlotContent(slot)) continue;
        const st = ensureScoreState(slot.id);
        st.score += boost;
        st.bridgeAxes.add(axis);
        preFtsBridgeHits += 1;
        if (preferUnresolvedItems) {
          slot.items.forEach((item, idx) => {
            if (item.resolved !== true && st.matchedItemIndices.size < 4) {
              st.matchedItemIndices.add(idx);
            }
          });
        }
      }
    }
  };

  if (FATIGUE_OR_POSTPONE_REGEX.test(options.userText) && interactionMode !== 'work') {
    applyBridge(
      'fatigue_open_loop',
      ['relationship.open_loop', 'user.goal', 'relationship.gift'],
      3.4,
      true,
    );
  }
  if (DISTRESS_OR_SUPPORT_REGEX.test(options.userText)) {
    applyBridge(
      'distress_support',
      [
        'user.support_pattern',
        'user.psychology_pattern',
        'user.preference_interaction',
        'relationship.emotional_residue',
        'shared.emotional_event',
      ],
      3.2,
      false,
    );
  }
  if (GIFT_OR_KEEPSAKE_REGEX.test(options.userText)) {
    applyBridge(
      'gift',
      ['relationship.gift', 'relationship.turning_point', 'relationship.open_loop'],
      3.4,
      true,
    );
  }
  if (HISTORY_OR_RELATIONSHIP_REGEX.test(options.userText)) {
    applyBridge(
      'gift',
      ['relationship.turning_point', 'relationship.stage', 'shared.emotional_event'],
      3.0,
      false,
    );
  }
  if (WORLD_RULE_REGEX.test(options.userText)) {
    applyBridge(
      'world_rule',
      ['relationship.framework', 'shared.storyworld_state', 'shared.storyworld_open_loop'],
      3.2,
      false,
    );
  }
  if (ROLE_CONSISTENCY_REGEX.test(options.userText)) {
    applyBridge(
      'role',
      [
        'role.values_principles',
        'role.affection_style',
        'role.life_pattern',
        'role.inner_landscape',
        'role.goal',
      ],
      3.0,
      false,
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
      const st = ensureScoreState(p.slotId);
      st.score += Math.min(2.4, p.weight * 0.65) * idf;
      st.lexicalTokenHits += 1;
      for (const idx of p.itemIndices) {
        st.matchedItemIndices.add(idx);
      }
    }
  }

  // 4. Think-Before-Search: only run SQLite FTS5 BM25 when slots are empty,
  //    no compiled cue or situational bridge fired, or caller forces FTS.
  const shouldRunFts =
    visibleSlots.length === 0 ||
    (preFtsCompiledCueHits === 0 && preFtsBridgeHits === 0) ||
    options.alwaysRunFts === true;

  let ftsEpisodes: EpisodeRecord[] = [];
  if (shouldRunFts) {
    const excludedEpSet = options.excludeEpisodeIds ? new Set(options.excludeEpisodeIds) : null;
    const ftsLimit = Math.max(1, options.maxFtsHits ?? 6);
    const rawFtsEpisodes = options.brainStore.searchEpisodesFts(
      options.userText,
      excludedEpSet ? ftsLimit + excludedEpSet.size : ftsLimit,
      {
        excludeTainted: true,
        excludeExternalUntrusted: true,
        characterId,
        ...(options.allowedVisibilityScopes
          ? { allowedVisibilityScopes: options.allowedVisibilityScopes }
          : {}),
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
    };
  }

  // 5. 1-hop reverse provenance graph: boost slots linked to clean FTS5 episode hits
  for (const ep of ftsEpisodes) {
    const linkedSlotIds = index.episodeIdToSlotIds.get(ep.id);
    if (!linkedSlotIds) continue;
    for (const slotId of linkedSlotIds) {
      if (!visibleSlotIds.has(slotId)) continue;
      const st = ensureScoreState(slotId);
      st.score += 2.8;
      st.ftsGraphHits += 1;
    }
  }

  // Rank candidate slots above minimum activation threshold
  const ranked = Array.from(scoreMap.entries())
    .filter(([, st]) => st.score >= 1.75)
    .sort((a, b) => b[1].score - a[1].score || a[0] - b[0])
    .slice(0, options.maxSelectedSlots ?? 6);

  const selections: MindSelection[] = [];
  const activatedAxes = new Set<SituationalAxis>();
  let totalCompiledCueHits = 0;
  let totalFtsGraphHits = 0;
  let maxScore = 0;

  for (const [slotId, st] of ranked) {
    const slot = index.slotById.get(slotId);
    if (!slot || !hasSlotContent(slot)) continue;
    const c = Array.from(st.matchedItemIndices).slice(0, 4);
    const defaultDiscretion: MemoryDiscretion =
      interactionMode === 'work' && PRIVATE_COMPANION_SLOTS.has(slot.slotKey)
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

  // 5. Recency Override check across recent turns + current userText
  const combinedTurns: Array<Pick<ConversationTurn, 'role' | 'content'>> = [
    ...recentTurns,
    { role: 'user', content: options.userText },
  ];
  const recencyCorrection = detectRecencyCorrection(combinedTurns);
  if (recencyCorrection) {
    const correctionTokens = new Set(tokenizeQuerySet(recencyCorrection));
    const selectedIds = new Set(selections.map((s) => s.id));
    for (const slot of visibleSlots) {
      if (slot.epistemicKind !== 'hypothesis') continue;
      const isSelected = selectedIds.has(slot.id);
      const slotTokens = tokenizeQuerySet(
        `${slot.summaryText} ${slot.items.map((i) => i.text).join(' ')}`,
      );
      const overlapsCorrection = slotTokens.some((tok) => correctionTokens.has(tok));
      if (isSelected || overlapsCorrection) {
        options.brainStore.decayHypothesisConfidenceBySlot(slot.id, 0.25);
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
    );
    if (finalDiscretion === 'retain') continue;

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

    const candidateIds: string[] = [];
    if (sel.c && sel.c.length > 0) {
      for (const idx of sel.c) {
        const item = slot.items[idx];
        if (item && item.episodeIds.length > 0) {
          candidateIds.push(...item.episodeIds);
        }
      }
    }
    if (candidateIds.length === 0) {
      candidateIds.push(...slot.provenanceEpisodeIds);
    }
    const dedupedCandidateIds = Array.from(new Set(candidateIds));
    for (const id of dedupedCandidateIds) {
      allCandidateEpisodeIds.add(id);
    }
    explicitSelectionSpecs.push({ slot, candidateEpisodeIds: dedupedCandidateIds });
  }

  if (interactionMode === 'work') {
    for (const slot of visibleSlots) {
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

  const resolvedEpisodes =
    allCandidateEpisodeIds.size > 0
      ? options.brainStore.getEpisodesByIds(Array.from(allCandidateEpisodeIds), {
          excludeTainted: true,
          excludeExternalUntrusted: true,
          ...(options.allowedVisibilityScopes
            ? { allowedVisibilityScopes: options.allowedVisibilityScopes }
            : {}),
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
    const summary =
      spec.slot.summaryText.trim() ||
      spec.slot.items
        .slice(0, 3)
        .map((i) => i.text)
        .join('; ');

    explicitMemories.push({
      slotKey: spec.slot.slotKey,
      summary,
      linkedExcerpts,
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
  const isBareGreeting = BARE_GREETING_REGEX.test(options.userText.trim());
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
  };
}
