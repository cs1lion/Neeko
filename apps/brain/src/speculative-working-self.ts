import type {
  AnticipatoryTriggerCard,
  Clock,
  EmotionState,
  MemoryDiscretion,
  MentalStateSlotRecord,
  PreVerbalSomaticPriming,
} from '@neeko/protocol';
import type { BrainStore } from './brain-store.js';
import { estimateTokens, MAX_VOICE_MEMORY_TOKENS } from './memory-context.js';

export const SPECULATIVE_WORKING_SELF_STATE_KEY = 'speculative_working_self' as const;

export interface SpeculativeWorkingSelfBundle {
  readonly anticipatoryCards: readonly AnticipatoryTriggerCard[];
  readonly somaticPriming: PreVerbalSomaticPriming;
  readonly cardsTokensEst: number;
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

function extractSituationalCues(slot: MentalStateSlotRecord): string[] {
  const cues = new Set<string>();
  for (const compiledCue of slot.triggerCues ?? []) {
    const trimmed = compiledCue.trim();
    if (trimmed) {
      cues.add(trimmed);
    }
    if (cues.size >= 8) break;
  }
  const combined = `${slot.summaryText} ${slot.items.map((i) => i.text).join(' ')}`;

  // Extract 2-3 char CJK chunks & alphanumeric terms from slot summary
  for (const m of combined.toLowerCase().matchAll(/[a-z0-9_+#-]{2,}/g)) {
    if (cues.size < 4) cues.add(m[0]);
  }
  for (const m of combined.matchAll(/[\u4e00-\u9fff\u3400-\u4dbf]{2,}/g)) {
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
  if (slot.slotKey === 'relationship.open_loop' || slot.slotKey === 'user.goal') {
    for (const bridgeCue of ['好累', '累了', '改天', '拖延', '没时间', '好忙']) {
      if (cues.size < 12) cues.add(bridgeCue);
    }
  } else if (
    slot.slotKey === 'relationship.emotional_residue' ||
    slot.slotKey === 'user.somatic_trace' ||
    slot.slotKey === 'shared.emotional_event'
  ) {
    for (const bridgeCue of ['在吗', '怎么了', '想你', '刚才', '睡觉']) {
      if (cues.size < 12) cues.add(bridgeCue);
    }
  }

  if (cues.size === 0) {
    cues.add('最近');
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

/**
 * Slow-clock compiler (#75): transforms MindMem slots + clean LinkedEvidence into
 * 3-5 0ms AnticipatoryTriggerCards + PreVerbalSomaticPriming within the strict
 * <= 450 token combined voice memory ceiling.
 */
export function compileSpeculativeWorkingSelf(options: {
  readonly brainStore: BrainStore;
  readonly moodState: EmotionState;
  readonly clock: Clock;
  readonly voiceMemoryTokensUsed?: number;
  readonly characterId?: string;
}): SpeculativeWorkingSelfBundle {
  const { brainStore, moodState, clock } = options;
  const nowIso = clock.nowIso();
  const slots = brainStore.listMentalStateSlots(options.characterId ?? 'neeko');

  const prioritized = [...slots].sort((a, b) => {
    const ia = SLOT_PRIORITY_ORDER.indexOf(a.slotKey);
    const ib = SLOT_PRIORITY_ORDER.indexOf(b.slotKey);
    const ra = ia === -1 ? 999 : ia;
    const rb = ib === -1 ? 999 : ib;
    if (ra !== rb) return ra - rb;
    return b.confidence - a.confidence;
  });

  const remainingBudget = Math.max(
    60,
    MAX_VOICE_MEMORY_TOKENS - Math.max(0, options.voiceMemoryTokensUsed ?? 0),
  );

  const cards: AnticipatoryTriggerCard[] = [];
  for (const slot of prioritized) {
    if (cards.length >= 5) break;

    const unresolvedItems = slot.items.filter((i) => i.resolved !== true);
    const epIds = Array.from(
      new Set([
        ...unresolvedItems.flatMap((i) => i.episodeIds),
        ...slot.provenanceEpisodeIds,
      ]),
    ).slice(0, 3);

    const linkedEpisodes = brainStore.getEpisodesByIds(epIds, {
      excludeTainted: true,
      excludeExternalUntrusted: true,
    });

    const rawEvidence =
      linkedEpisodes[0]?.summary ??
      unresolvedItems[0]?.text ??
      slot.summaryText;
    const evidenceSummary = rawEvidence.replace(/\s+/g, ' ').trim().slice(0, 68) || slot.slotKey;
    const { directorNote, discretion, somaticHint } = buildDirectorNoteForSlot(slot);

    const candidate: AnticipatoryTriggerCard = {
      cardId: `card_${slot.id}_${slot.slotKey.replace(/[^a-z0-9]/gi, '_')}`,
      slotKey: slot.slotKey,
      title: slot.slotKey,
      situationCues: extractSituationalCues(slot),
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
  const activeMoment = moodState.activeMoment;

  let openingPostureHint: PreVerbalSomaticPriming['openingPostureHint'] = 'relaxed';
  let openingExpressionHint = 'neutral_warm';
  let foleyCueHint: string | undefined;

  if (activeMoment?.type === 'long_time_no_see' || activeMoment?.type === 'caught_bluffing') {
    openingPostureHint = 'pout_avoid';
    openingExpressionHint = 'pout_blush';
    foleyCueHint = 'sigh_pout';
  } else if (activeMoment?.type === 'milestone_celebration' || moodState.current.valence > 0.55) {
    openingPostureHint = 'warm_lean';
    openingExpressionHint = 'happy_bright';
    foleyCueHint = 'emotion_giggle';
  } else if (openLoopSlot || activeMoment?.type === 'late_night_coding') {
    openingPostureHint = 'attentive';
    openingExpressionHint = 'gentle_curious';
    foleyCueHint = 'sigh_warm';
  }

  const topOpenLoopItem = openLoopSlot?.items.find((i) => i.resolved !== true)?.text ?? null;
  const topOpenLoop = topOpenLoopItem ?? (openLoopSlot?.summaryText.trim() || null);

  const somaticPriming: PreVerbalSomaticPriming = {
    emotionalResidue:
      residueSlot?.summaryText.slice(0, 120) ||
      (activeMoment ? activeMoment.reason : `valence=${moodState.current.valence.toFixed(2)}`),
    topOpenLoop: topOpenLoop ? topOpenLoop.slice(0, 120) : null,
    openingPostureHint,
    openingExpressionHint,
    ...(foleyCueHint ? { foleyCueHint } : {}),
    generatedAt: nowIso,
  };

  const bundle: SpeculativeWorkingSelfBundle = {
    anticipatoryCards: cards,
    somaticPriming,
    cardsTokensEst: estimateCardsTokens(cards),
  };

  brainStore.setSystemState(SPECULATIVE_WORKING_SELF_STATE_KEY, bundle);
  return bundle;
}
