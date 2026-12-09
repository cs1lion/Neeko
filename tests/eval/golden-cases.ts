import type { VoiceBodyOutfit, VoiceBodyPosture } from '../../packages/protocol/src/index.js';

export type GoldenScenarioId =
  | 'S1_somatic_indirect_memory'
  | 'S2_duplex_barge_in_backchannel'
  | 'S3_voice_tool_deferred_approval'
  | 'S4_embodiment_posture_outfit_poke'
  | 'S5_im_multiturn_taint_guard';

export interface S1MemoryGoldenCase {
  readonly id: string;
  readonly scenario: 'S1_somatic_indirect_memory';
  readonly userText: string;
  readonly expectedMode: 'companion' | 'work';
  readonly expectedExplicitSlots: readonly string[];
  readonly expectedSilentSlots: readonly string[];
  readonly expectedFoleyCategory: string;
}

export interface S2DuplexGoldenCase {
  readonly id: string;
  readonly scenario: 'S2_duplex_barge_in_backchannel';
  readonly transcript: string;
  readonly assistantBusy: boolean;
  readonly isFinal: boolean;
  readonly expectedTurnAction: 'backchannel_only' | 'interrupt_and_reply' | 'yield_and_listen' | 'ignore_noise';
  readonly expectedFoleyCategory?: string;
}

export interface S4EmbodimentGoldenCase {
  readonly id: string;
  readonly scenario: 'S4_embodiment_posture_outfit_poke';
  readonly bodyState: {
    readonly posture: VoiceBodyPosture;
    readonly outfit: VoiceBodyOutfit;
    readonly lastInteractionSec: number;
  };
  readonly rawDirective: Readonly<Record<string, unknown>>;
  readonly expectedBlockedMotion: boolean;
  readonly expectedMappedMotion?: string;
  readonly expectedGuardFlags: readonly string[];
}

export const S1_MEMORY_GOLDEN_CASES: readonly S1MemoryGoldenCase[] = [
  {
    id: 's1_indirect_fatigue_open_loop',
    scenario: 'S1_somatic_indirect_memory',
    userText: '好累啊，今天写作练习改天再说吧',
    expectedMode: 'companion',
    expectedExplicitSlots: ['relationship.open_loop'],
    expectedSilentSlots: [],
    expectedFoleyCategory: 'sigh_warm',
  },
  {
    id: 's1_work_mode_contextual_membrane',
    scenario: 'S1_somatic_indirect_memory',
    userText: '帮我看下 PR #42 的 CI 报错，昨晚有点没睡好',
    expectedMode: 'work',
    expectedExplicitSlots: [],
    expectedSilentSlots: ['user.somatic_trace', 'relationship.emotional_residue'],
    expectedFoleyCategory: 'sigh_warm',
  },
];

export const S2_DUPLEX_GOLDEN_CASES: readonly S2DuplexGoldenCase[] = [
  {
    id: 's2_backchannel_uhhuh',
    scenario: 'S2_duplex_barge_in_backchannel',
    transcript: '嗯嗯',
    assistantBusy: true,
    isFinal: false,
    expectedTurnAction: 'backchannel_only',
  },
  {
    id: 's2_backchannel_right',
    scenario: 'S2_duplex_barge_in_backchannel',
    transcript: '对对，继续说',
    assistantBusy: true,
    isFinal: false,
    expectedTurnAction: 'backchannel_only',
  },
  {
    id: 's2_backchannel_laugh',
    scenario: 'S2_duplex_barge_in_backchannel',
    transcript: '哈哈',
    assistantBusy: true,
    isFinal: true,
    expectedTurnAction: 'backchannel_only',
  },
  {
    id: 's2_barge_in_wait',
    scenario: 'S2_duplex_barge_in_backchannel',
    transcript: '等等，先别说了',
    assistantBusy: true,
    isFinal: false,
    expectedTurnAction: 'interrupt_and_reply',
    expectedFoleyCategory: 'interrupted_oh',
  },
  {
    id: 's2_barge_in_wrong',
    scenario: 'S2_duplex_barge_in_backchannel',
    transcript: '不对，换一个方案吧',
    assistantBusy: true,
    isFinal: true,
    expectedTurnAction: 'interrupt_and_reply',
    expectedFoleyCategory: 'interrupted_oh',
  },
];

export const S4_EMBODIMENT_GOLDEN_CASES: readonly S4EmbodimentGoldenCase[] = [
  {
    id: 's4_sit_off_duty_blocks_trip_and_glasses',
    scenario: 'S4_embodiment_posture_outfit_poke',
    bodyState: { posture: 'sit', outfit: 'off_duty', lastInteractionSec: 0 },
    rawDirective: { motion: 'trip_recover', rightArm: 'adjust_glasses' },
    expectedBlockedMotion: true,
    expectedGuardFlags: ['sit_posture_mutex', 'off_duty_outfit_mutex'],
  },
  {
    id: 's4_stand_off_duty_blocks_adjust_glasses',
    scenario: 'S4_embodiment_posture_outfit_poke',
    bodyState: { posture: 'stand', outfit: 'off_duty', lastInteractionSec: 0 },
    rawDirective: { motion: 'adjust_glasses', rightArm: 'adjust_glasses' },
    expectedBlockedMotion: true,
    expectedGuardFlags: ['off_duty_outfit_mutex'],
  },
  {
    id: 's4_stand_blocks_sit_idle',
    scenario: 'S4_embodiment_posture_outfit_poke',
    bodyState: { posture: 'stand', outfit: 'work', lastInteractionSec: 0 },
    rawDirective: { motion: 'sit_idle', lower: 'typing_desk' },
    expectedBlockedMotion: true,
    expectedMappedMotion: 'idle',
    expectedGuardFlags: ['stand_posture_mutex'],
  },
  {
    id: 's4_sit_maps_idle_to_sit_idle',
    scenario: 'S4_embodiment_posture_outfit_poke',
    bodyState: { posture: 'sit', outfit: 'work', lastInteractionSec: 0 },
    rawDirective: { motion: 'idle' },
    expectedBlockedMotion: false,
    expectedMappedMotion: 'sit_idle',
    expectedGuardFlags: ['sit_posture_mutex'],
  },
];
