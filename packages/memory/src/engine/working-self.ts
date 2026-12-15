import {
  SomaticBiasProfileSchema,
  clampSomaticBiasProfile,
  type AnticipatoryTriggerCard,
  type Clock,
  type EmotionState,
  type MemoryDiscretion,
  type MentalStateSlotRecord,
  type PreVerbalSomaticPriming,
  type SomaticBiasProfile,
} from '@neeko/protocol';
import type { DomainLexicon, MemoryRepository } from '../contracts/ports.js';
import type { WorkingSelfBundle } from '../contracts/schemas.js';
import { resolveLexicon } from '../presets/neeko-lexicon.js';
import {
  activeUnresolvedSlotItems,
  isSlotItemExpired,
  resolveSlotEvidenceEpisodeIds,
  selectableSlotItems,
} from './evidence.js';
import {
  MAX_VOICE_MEMORY_TOKENS,
  computePrefixSha256,
  estimateTokens,
  renderDeterministicPrefixContext,
} from './context-budget.js';
import {
  isMentionCooldownActive,
  mentionCooldownKey,
  readMentionCooldowns,
} from './fast-clock.js';

export const SPECULATIVE_WORKING_SELF_STATE_KEY = 'speculative_working_self' as const;

export type SpeculativeWorkingSelfBundle = WorkingSelfBundle;

export interface CompileSpeculativeWorkingSelfOptions {
  readonly repository?: MemoryRepository;
  /** Legacy alias accepted for BrainStore callers. */
  readonly brainStore?: MemoryRepository;
  readonly lexicon?: DomainLexicon;
  readonly moodState: EmotionState;
  readonly clock?: Clock;
  readonly voiceMemoryTokensUsed?: number;
  readonly characterId?: string;
  readonly allowedVisibilityScopes?: readonly string[];
  readonly turnIndex?: number;
  readonly turn?: number;
  readonly nowMs?: number;
  readonly nowIso?: string;
}

const SLOT_PRIORITY_ORDER: readonly string[] = [
  'relationship.open_loop',
  'user.goal',
  'relationship.emotional_residue',
  'relationship.turning_point',
  'user.somatic_trace',
  'relationship.gift',
  'shared.emotional_event',
  'user.psychology_pattern',
];

function extractSituationalCues(
  slot: MentalStateSlotRecord,
  lexicon?: DomainLexicon,
  nowMs = Date.now(),
): string[] {
  const cues = new Set<string>();
  for (const compiledCue of slot.triggerCues ?? []) {
    const trimmed = compiledCue.trim();
    if (trimmed) {
      cues.add(trimmed);
    }
    if (cues.size >= 8) break;
  }
  const activeItems = selectableSlotItems(slot, nowMs);
  const combined = `${slot.summaryText} ${activeItems.map((i) => i.text).join(' ')}`;

  // Extract 2-3 char CJK chunks & alphanumeric terms from slot summary
  for (const m of combined.toLowerCase().matchAll(/[a-z0-9_+#-]{2,}/g)) {
    if (cues.size < 4) cues.add(m[0]);
  }
  for (const m of combined.matchAll(/[一-鿿㐀-䶿]{2,}/g)) {
    const run = m[0];
    if (run.length <= 4) {
      cues.add(run);
    } else {
      cues.add(run.slice(0, 2));
      cues.add(run.slice(-2));
    }
    if (cues.size >= 6) break;
  }

  // Situational Conway bridge cues (so indirect life speech hits 0ms in voice)
  const resolved = resolveLexicon(lexicon);
  for (const [keyPattern, bridgeCues] of Object.entries(resolved.workingSelfCues)) {
    const keys = keyPattern.split('|');
    if (!keys.includes(slot.slotKey)) continue;
    for (const bridgeCue of bridgeCues) {
      if (cues.size < 12) cues.add(bridgeCue);
    }
  }

  return Array.from(cues).slice(0, 12);
}

function buildDirectorNoteForSlot(slot: MentalStateSlotRecord): {
  readonly directorNote: string;
  readonly discretion: MemoryDiscretion;
  readonly somaticHint?: string;
} {
  if (slot.slotKey === 'relationship.open_loop' || slot.slotKey === 'user.goal') {
    return {
      directorNote:
        '主人若喊累或想拖延，先温柔共情再轻轻提醒之前约定的小目标，建议试着做几分钟就好，绝不说教。',
      discretion: 'explicit_mention',
      somaticHint: 'warm_lean_encourage',
    };
  }
  if (slot.slotKey === 'user.somatic_trace' || slot.slotKey === 'user.psychology_pattern') {
    return {
      directorNote: '暗中顾及主人近期体感与节奏，保持简短轻柔陪伴，不要突兀揭穿隐私细节。',
      discretion: 'silent_inform',
      somaticHint: 'gentle_nod',
    };
  }
  if (slot.slotKey === 'relationship.emotional_residue') {
    return {
      directorNote: '顺着近期的情绪余韵自然接话，把默契放在语气和微停顿里。',
      discretion: 'silent_inform',
      somaticHint: 'soft_gaze',
    };
  }
  return {
    directorNote: '遇到相关话题时用嘴硬心软的朋友口吻自然带出这段共同经历。',
    discretion: 'explicit_mention',
  };
}

function estimateCardsTokens(cards: readonly AnticipatoryTriggerCard[]): number {
  if (cards.length === 0) return 0;
  return estimateTokens(
    cards
      .map((c) => `${c.title} ${c.evidenceSummary} ${c.directorNote} ${c.situationCues.join(',')}`)
      .join('\n'),
  );
}

function activeSlotText(slot: MentalStateSlotRecord, nowMs = Date.now()): string {
  return `${slot.summaryText} ${selectableSlotItems(slot, nowMs)
    .map((item) => item.text)
    .join(' ')}`.toLowerCase();
}

/**
 * Compiles the 6-dim pure-semantic SomaticBiasProfile from memory slots and the
 * live mood state. Every dimension is hard-clamped into [-1, 1].
 */
export function computeSomaticBiasProfile(options: {
  readonly slots: readonly MentalStateSlotRecord[];
  readonly moodState?: EmotionState;
  readonly nowMs?: number;
}): SomaticBiasProfile {
  const nowMs = options.nowMs ?? Date.now();
  const raw: Record<string, number> = {
    gazeDwellBias: 0,
    closenessBias: 0,
    blushSensitivity: 0,
    smileBaseline: 0,
    gestureTempoBias: 0,
    voiceSoftnessBias: 0,
  };
  const add = (key: string, delta: number) => {
    raw[key] = (raw[key] ?? 0) + delta;
  };

  for (const slot of options.slots) {
    const confidenceWeight = 0.5 + Math.max(0, Math.min(1, slot.confidence)) * 0.5;
    const text = activeSlotText(slot, nowMs);
    if (!text.trim()) continue;

    if (slot.slotKey === 'relationship.stage') {
      if (/(?:信任|默契|亲近|依赖|熟悉|喜欢|亲密)/.test(text)) {
        add('closenessBias', 0.16 * confidenceWeight);
        add('voiceSoftnessBias', 0.1 * confidenceWeight);
        add('smileBaseline', 0.06 * confidenceWeight);
      }
      if (/(?:疏远|陌生|冷战|生气)/.test(text)) {
        add('closenessBias', -0.12 * confidenceWeight);
        add('gazeDwellBias', -0.08 * confidenceWeight);
      }
    }
    if (slot.slotKey === 'role.affection_style' || slot.slotKey === 'relationship.framework') {
      if (/(?:傲娇|嘴硬|毒舌|吐槽|口是心非)/.test(text)) {
        add('blushSensitivity', 0.14 * confidenceWeight);
        add('smileBaseline', 0.05 * confidenceWeight);
      }
      if (/(?:温柔|软|体贴|护短|照顾)/.test(text)) {
        add('voiceSoftnessBias', 0.1 * confidenceWeight);
        add('closenessBias', 0.08 * confidenceWeight);
      }
    }
    if (
      slot.slotKey === 'relationship.gift' ||
      slot.slotKey === 'relationship.turning_point' ||
      slot.slotKey === 'shared.emotional_event'
    ) {
      add('closenessBias', 0.12 * confidenceWeight);
      add('smileBaseline', 0.09 * confidenceWeight);
      add('blushSensitivity', 0.05 * confidenceWeight);
    }
    if (slot.slotKey === 'user.somatic_trace') {
      if (/(?:摸头|戳|近景|害羞|黏|贴)/.test(text)) {
        add('blushSensitivity', 0.14 * confidenceWeight);
        add('closenessBias', 0.07 * confidenceWeight);
      }
      if (/(?:夜|台灯|暖灯|安静)/.test(text)) {
        add('gestureTempoBias', -0.05 * confidenceWeight);
      }
    }
    if (slot.slotKey === 'relationship.emotional_residue') {
      if (/(?:温暖|开心|轻松|安心|甜|愉快)/.test(text)) {
        add('smileBaseline', 0.12 * confidenceWeight);
        add('voiceSoftnessBias', 0.08 * confidenceWeight);
        add('gestureTempoBias', 0.03 * confidenceWeight);
      }
      if (/(?:低落|紧张|争执|吵架|累|疲惫|难过|压力|余韵)/.test(text)) {
        add('voiceSoftnessBias', 0.12 * confidenceWeight);
        add('gestureTempoBias', -0.08 * confidenceWeight);
        add('gazeDwellBias', 0.04 * confidenceWeight);
      }
    }
    if (slot.slotKey === 'user.psychology_pattern' || slot.slotKey === 'user.support_pattern') {
      if (/(?:失眠|熬夜|焦虑|压力|疲惫|累|紧绷|难受)/.test(text)) {
        add('voiceSoftnessBias', 0.11 * confidenceWeight);
        add('gestureTempoBias', -0.09 * confidenceWeight);
        add('gazeDwellBias', 0.04 * confidenceWeight);
      }
      if (/(?:幽默|活力|开心|斗志|干劲)/.test(text)) {
        add('gestureTempoBias', 0.06 * confidenceWeight);
      }
    }
    if (slot.slotKey === 'user.preference_interaction') {
      if (/(?:干练|直接|简短|别太长|说重点|高效)/.test(text)) {
        add('gestureTempoBias', 0.07 * confidenceWeight);
        add('voiceSoftnessBias', -0.04 * confidenceWeight);
      }
      if (/(?:温柔|慢一点|陪伴|撒娇|耐心)/.test(text)) {
        add('voiceSoftnessBias', 0.09 * confidenceWeight);
        add('gestureTempoBias', -0.04 * confidenceWeight);
      }
    }
    if (slot.slotKey === 'relationship.open_loop') {
      const hasUnresolved = activeUnresolvedSlotItems(slot, nowMs).length > 0;
      if (hasUnresolved) {
        add('closenessBias', 0.05 * confidenceWeight);
        add('gazeDwellBias', 0.03 * confidenceWeight);
      }
    }
  }

  const mood = options.moodState;
  if (mood) {
    const moment = mood.activeMoment;
    if (moment?.type === 'long_time_no_see' || moment?.type === 'caught_bluffing') {
      add('gazeDwellBias', -0.18);
      add('blushSensitivity', 0.16);
      add('smileBaseline', -0.1);
    } else if (moment?.type === 'milestone_celebration' || mood.current.valence > 0.55) {
      add('smileBaseline', 0.18);
      add('gestureTempoBias', 0.1);
      add('voiceSoftnessBias', 0.05);
    } else if (moment?.type === 'late_night_coding') {
      add('gestureTempoBias', -0.15);
      add('voiceSoftnessBias', 0.12);
    } else if (moment?.type === 'distress' || mood.current.valence < -0.2) {
      add('voiceSoftnessBias', 0.14);
      add('gestureTempoBias', -0.1);
      add('closenessBias', 0.06);
    }
    add('voiceSoftnessBias', (mood.current.affection - 0.5) * 0.12);
    add('smileBaseline', (mood.current.valence - 0.25) * 0.12);
    add('gestureTempoBias', (mood.current.arousal - 0.45) * 0.1);
  }

  const clamped = clampSomaticBiasProfile({
    gazeDwellBias: raw.gazeDwellBias,
    closenessBias: raw.closenessBias,
    blushSensitivity: raw.blushSensitivity,
    smileBaseline: raw.smileBaseline,
    gestureTempoBias: raw.gestureTempoBias,
    voiceSoftnessBias: raw.voiceSoftnessBias,
  });
  return SomaticBiasProfileSchema.parse(clamped);
}

function stripCooledText(text: string, cooledTexts: readonly string[]): string {
  if (!text || cooledTexts.length === 0) return text;
  let output = text;
  for (const cooled of cooledTexts) {
    const trimmed = cooled.trim();
    if (!trimmed) continue;
    const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    output = output.replace(new RegExp(escaped, 'gi'), ' ');
  }
  return output.replace(/\s+/g, ' ').trim();
}

export function renderWorkingSelfPrefix(slots: readonly MentalStateSlotRecord[]): {
  readonly prefixContext: string;
  readonly prefixSha256: string;
} {
  const prefixContext = renderDeterministicPrefixContext(slots);
  return {
    prefixContext,
    prefixSha256: computePrefixSha256(prefixContext),
  };
}

/**
 * Slow-clock compiler (#75 + M3.3): transforms MindMem slots + clean LinkedEvidence into
 * 3-5 0ms AnticipatoryTriggerCards + PreVerbalSomaticPriming + SomaticBiasProfile +
 * byte-stable Prefix Cache within the strict <= 450 token combined voice memory ceiling.
 */
export function compileSpeculativeWorkingSelf(
  options: CompileSpeculativeWorkingSelfOptions,
): SpeculativeWorkingSelfBundle {
  const repository = options.repository ?? options.brainStore;
  if (!repository) {
    throw new Error('compileSpeculativeWorkingSelf requires repository or brainStore');
  }
  const nowIso = options.nowIso ?? options.clock?.nowIso() ?? new Date().toISOString();
  const nowMs = options.nowMs ?? options.clock?.nowMs() ?? Date.parse(nowIso);
  const characterId = options.characterId ?? 'neeko';
  const slots = repository.listMentalStateSlots(
    characterId,
    options.allowedVisibilityScopes
      ? { allowedVisibilityScopes: options.allowedVisibilityScopes }
      : undefined,
  );
  const cooldowns = readMentionCooldowns(repository);

  const prioritized = [...slots].sort((a, b) => {
    const ia = SLOT_PRIORITY_ORDER.indexOf(a.slotKey);
    const ib = SLOT_PRIORITY_ORDER.indexOf(b.slotKey);
    const ra = ia === -1 ? 999 : ia;
    const rb = ib === -1 ? 999 : ib;
    if (ra !== rb) return ra - rb;
    return b.confidence - a.confidence || a.id - b.id;
  });

  const remainingBudget = Math.max(
    60,
    MAX_VOICE_MEMORY_TOKENS - Math.max(0, options.voiceMemoryTokensUsed ?? 0),
  );

  const cards: AnticipatoryTriggerCard[] = [];
  for (const slot of prioritized) {
    if (cards.length >= 5) break;
    const activeItemsWithIdx = slot.items
      .map((item, idx) => ({ item, idx }))
      .filter(
        ({ item }) => item.superseded !== true && !isSlotItemExpired(item, nowMs),
      );
    if (
      slot.items.length > 0 &&
      (activeItemsWithIdx.length === 0 ||
        activeItemsWithIdx.every(({ item }) => item.resolved === true))
    ) {
      continue;
    }

    const uncooledItems = activeItemsWithIdx.filter(({ item, idx }) => {
      const turnIndex = options.turnIndex ?? options.turn;
      return !isMentionCooldownActive({
        item,
        record: cooldowns[mentionCooldownKey(slot.slotKey, idx)],
        nowMs,
        ...(turnIndex !== undefined ? { turnIndex } : {}),
      });
    });
    if (activeItemsWithIdx.length > 0 && uncooledItems.length === 0) {
      // W09: everything in this slot is in mention cooldown -> suppress the card.
      continue;
    }

    if (slot.items.length === 0 && slot.summaryText.trim().length === 0) {
      continue;
    }
    const unresolvedItems = uncooledItems
      .map(({ item }) => item)
      .filter((i) => i.resolved !== true);
    if (slot.items.length > 0 && unresolvedItems.length === 0) continue;
    const epIds = resolveSlotEvidenceEpisodeIds(slot, {
      selectedItems: unresolvedItems,
      nowMs,
    }).slice(0, 3);

    const linkedEpisodes = repository.getEpisodesByIds(epIds, {
      excludeTainted: true,
      excludeExternalUntrusted: true,
      characterId,
      ...(options.allowedVisibilityScopes
        ? { allowedVisibilityScopes: options.allowedVisibilityScopes }
        : {}),
    });
    const cooledTexts = activeItemsWithIdx
      .filter(({ item, idx }) => {
        const turnIndex = options.turnIndex ?? options.turn;
        return isMentionCooldownActive({
          item,
          record: cooldowns[mentionCooldownKey(slot.slotKey, idx)],
          nowMs,
          ...(turnIndex !== undefined ? { turnIndex } : {}),
        });
      })
      .map(({ item }) => item.text);

    const rawEvidence =
      linkedEpisodes[0]?.summary ?? unresolvedItems[0]?.text ?? slot.summaryText;
    const cleanedRaw = rawEvidence;
    const cleanedEvidence =
      cooledTexts.length > 0
        ? stripCooledText(cleanedRaw, cooledTexts) ||
          unresolvedItems[0]?.text ||
          stripCooledText(slot.summaryText, cooledTexts)
        : cleanedRaw;
    const evidenceSummary =
      cleanedEvidence.replace(/\s+/g, ' ').trim().slice(0, 68) || slot.slotKey;
    const { directorNote, discretion, somaticHint } = buildDirectorNoteForSlot(slot);

    const candidate: AnticipatoryTriggerCard = {
      cardId: `card_${slot.id}_${slot.slotKey.replace(/[^a-z0-9]/gi, '_')}`,
      slotKey: slot.slotKey,
      title: slot.slotKey,
      situationCues: extractSituationalCues(slot, options.lexicon, nowMs),
      evidenceSummary,
      directorNote: directorNote.slice(0, 64),
      discretion,
      ...(somaticHint ? { somaticHint } : {}),
      provenanceEpisodeIds: linkedEpisodes.map((e) => e.id),
    };

    const nextCards = [...cards, candidate];
    if (estimateCardsTokens(nextCards) > remainingBudget && cards.length >= 1) {
      break;
    }
    cards.push(candidate);
  }

  const residueSlot = slots.find((s) => s.slotKey === 'relationship.emotional_residue');
  const openLoopSlot = slots.find((s) => s.slotKey === 'relationship.open_loop');
  const activeMoment = options.moodState.activeMoment;

  let openingPostureHint: PreVerbalSomaticPriming['openingPostureHint'] = 'relaxed';
  let openingExpressionHint = 'neutral_warm';
  let foleyCueHint: string | undefined;

  if (activeMoment?.type === 'long_time_no_see' || activeMoment?.type === 'caught_bluffing') {
    openingPostureHint = 'pout_avoid';
    openingExpressionHint = 'pout_blush';
    foleyCueHint = 'sigh_pout';
  } else if (activeMoment?.type === 'milestone_celebration' || options.moodState.current.valence > 0.55) {
    openingPostureHint = 'warm_lean';
    openingExpressionHint = 'happy_bright';
    foleyCueHint = 'emotion_giggle';
  } else if (openLoopSlot || activeMoment?.type === 'late_night_coding') {
    openingPostureHint = 'attentive';
    openingExpressionHint = 'gentle_curious';
    foleyCueHint = 'sigh_warm';
  }

  const openLoopHasItems = (openLoopSlot?.items.length ?? 0) > 0;
  const topOpenLoopItem = openLoopSlot
    ? (activeUnresolvedSlotItems(openLoopSlot, nowMs)[0]?.text ?? null)
    : null;
  const topOpenLoop =
    topOpenLoopItem ?? (!openLoopHasItems ? (openLoopSlot?.summaryText.trim() || null) : null);

  const somaticPriming: PreVerbalSomaticPriming = {
    emotionalResidue:
      residueSlot?.summaryText.slice(0, 120) ||
      (activeMoment
        ? activeMoment.reason
        : `valence=${options.moodState.current.valence.toFixed(2)}`),
    topOpenLoop: topOpenLoop ? topOpenLoop.slice(0, 120) : null,
    openingPostureHint,
    openingExpressionHint,
    ...(foleyCueHint ? { foleyCueHint } : {}),
    generatedAt: nowIso,
  };

  const somaticBias = computeSomaticBiasProfile({
    slots,
    moodState: options.moodState,
    nowMs,
  });
  const { prefixContext, prefixSha256 } = renderWorkingSelfPrefix(slots);

  const bundle: SpeculativeWorkingSelfBundle = {
    anticipatoryCards: cards,
    somaticPriming,
    cardsTokensEst: estimateCardsTokens(cards),
    somaticBias,
    prefixContext,
    prefixSha256,
  };

  repository.setSystemState(SPECULATIVE_WORKING_SELF_STATE_KEY, bundle);
  return bundle;
}

export const compileWorkingSelf = compileSpeculativeWorkingSelf;
