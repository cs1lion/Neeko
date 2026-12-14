import type { VoiceBodyOutfit, VoiceBodyPosture } from '../../packages/protocol/src/index.js';

export type GoldenScenarioId =
  | 'S1_somatic_indirect_memory'
  | 'S2_duplex_barge_in_backchannel'
  | 'S3_voice_tool_deferred_approval'
  | 'S4_embodiment_posture_outfit_poke'
  | 'S5_im_multiturn_taint_guard'
  | 'S6_orchestration_duration_alignment';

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

export interface S6OrchestrationGoldenCase {
  readonly id: string;
  readonly scenario: 'S6_orchestration_duration_alignment';
  readonly kind:
    | 'multi_seg_stream_parse'
    | 'dual_track_guard'
    | 'duration_alignment_drift'
    | 'time_warp_safety_hold'
    | 'barge_in_cancel';
  readonly description: string;
  readonly streamScript?: string;
  readonly chunkSize?: number;
  readonly expectedSegmentCount?: number;
  readonly expectedSpokenSubstring?: string;
  readonly bodyState?: {
    readonly posture: VoiceBodyPosture;
    readonly outfit: VoiceBodyOutfit;
    readonly lastInteractionSec: number;
  };
  readonly rawSegmentAttrs?: Readonly<Record<string, string>>;
  readonly clipDurationMs?: number;
  readonly estDurationMs?: number;
  readonly actualDurationMs?: number;
  readonly fitPolicy?: 'fit_audio' | 'hold' | 'oneshot';
}

export const S6_ORCHESTRATION_GOLDEN_CASES: readonly S6OrchestrationGoldenCase[] = [
  {
    id: 's6_multi_seg_stream_zero_leak',
    scenario: 'S6_orchestration_duration_alignment',
    kind: 'multi_seg_stream_parse',
    description: '2-char adversarial streaming chunks parse 3 inline <seg/> tags with zero raw tag leakage',
    streamScript:
      '<seg mood="shy" voice="whisper" pause="200" fit="hold" upper="nod"/>先等一下哦，' +
      '<seg mood="happy" voice="cheerful" speed="1.15" fit="fit_audio" motion="wave" foley="giggle"/>我刚刚把资料都整理好啦！' +
      '<seg mood="relaxed" fit="oneshot" gaze="camera"/>你看这样安排行不行？',
    chunkSize: 2,
    expectedSegmentCount: 3,
    expectedSpokenSubstring: '先等一下哦，我刚刚把资料都整理好啦！你看这样安排行不行？',
  },
  {
    id: 's6_dual_track_split_and_guard',
    scenario: 'S6_orchestration_duration_alignment',
    kind: 'dual_track_guard',
    description: 'Dual-track split isolates audio attrs while VoiceActionGuard enforces sit+off_duty mutexes',
    bodyState: { posture: 'sit', outfit: 'off_duty', lastInteractionSec: 0 },
    rawSegmentAttrs: {
      voice: 'warm',
      speed: '0.92',
      pause: '240',
      foley: 'sigh_warm',
      mood: 'relaxed',
      motion: 'trip_recover',
      rightArm: 'adjust_glasses',
      fit: 'fit_audio',
      anticipation: '120',
    },
  },
  {
    id: 's6_pcm_duration_alignment_drift',
    scenario: 'S6_orchestration_duration_alignment',
    kind: 'duration_alignment_drift',
    description: 'Real PCM segment_timing corrects ±40% estimate error with <50ms start drift and bounded overflow',
    clipDurationMs: 1800,
    estDurationMs: 1500,
    actualDurationMs: 2100,
    fitPolicy: 'fit_audio',
  },
  {
    id: 's6_extreme_time_warp_safety_and_hold',
    scenario: 'S6_orchestration_duration_alignment',
    kind: 'time_warp_safety_hold',
    description: 'Extreme 6x audio/clip mismatch clamps timeScale to [0.85, 1.35] and activates hold beat',
    clipDurationMs: 1200,
    estDurationMs: 4800,
    actualDurationMs: 5200,
    fitPolicy: 'fit_audio',
  },
  {
    id: 's6_mid_turn_barge_in_clean_cancel',
    scenario: 'S6_orchestration_duration_alignment',
    kind: 'barge_in_cancel',
    description: 'Barge-in mid-segment via TurnInterruptBus cancels pending stitcher segments and choreography cues',
  },
];
