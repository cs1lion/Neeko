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
  {
    id: 's4_sit_blocks_idle_relaxed_shift_39slot',
    scenario: 'S4_embodiment_posture_outfit_poke',
    bodyState: { posture: 'sit', outfit: 'work', lastInteractionSec: 0 },
    rawDirective: { motion: 'idle_relaxed_shift' },
    expectedBlockedMotion: true,
    expectedGuardFlags: ['sit_posture_mutex'],
  },
  {
    id: 's4_stand_maps_sit_chin_rest_to_idle_39slot',
    scenario: 'S4_embodiment_posture_outfit_poke',
    bodyState: { posture: 'stand', outfit: 'off_duty', lastInteractionSec: 0 },
    rawDirective: { motion: 'sit_chin_rest' },
    expectedBlockedMotion: true,
    expectedMappedMotion: 'idle',
    expectedGuardFlags: ['stand_posture_mutex'],
  },
  {
    id: 's4_sit_allows_read_note_nod_and_drink_sip_39slot',
    scenario: 'S4_embodiment_posture_outfit_poke',
    bodyState: { posture: 'sit', outfit: 'off_duty', lastInteractionSec: 0 },
    rawDirective: { motion: 'read_note_nod', rightArm: 'drink_sip', mood: 'relaxed' },
    expectedBlockedMotion: false,
    expectedMappedMotion: 'read_note_nod',
    expectedGuardFlags: [],
  },
  {
    id: 's4_stand_allows_tilt_head_curious_39slot',
    scenario: 'S4_embodiment_posture_outfit_poke',
    bodyState: { posture: 'stand', outfit: 'work', lastInteractionSec: 0 },
    rawDirective: { motion: 'tilt_head_curious', gaze: 'camera', mood: 'happy' },
    expectedBlockedMotion: false,
    expectedMappedMotion: 'tilt_head_curious',
    expectedGuardFlags: [],
  },
];

export interface S6LiveBoundarySegmentExpectation {
  readonly text: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly hadDirective: boolean;
  readonly audio: Readonly<Record<string, unknown>>;
  readonly guardFlags: readonly string[];
  readonly directive: Readonly<Record<string, unknown>>;
}

export interface S6OrchestrationGoldenCase {
  readonly id: string;
  readonly scenario: 'S6_orchestration_duration_alignment';
  readonly kind:
    | 'multi_seg_stream_parse'
    | 'dual_track_guard'
    | 'duration_alignment_drift'
    | 'time_warp_safety_hold'
    | 'barge_in_cancel'
    | 'live_boundary_full_chain';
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
  /** Cyclic chunk sizes (1-3 chars) used to adversarially re-chunk real LLM output. */
  readonly chunkPattern?: readonly number[];
  readonly expectedSpokenText?: string;
  readonly expectedSegments?: readonly S6LiveBoundarySegmentExpectation[];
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
  {
    "id": "live_boundary_01_paired_seg_closing_tags",
    "scenario": "S6_orchestration_duration_alignment",
    "kind": "live_boundary_full_chain",
    "description": "Real LLM output with paired <seg>text</seg> closing tags parsed under 1-3 char cyclic chunks with zero raw tag leakage",
    "streamScript": "<seg mood=\"relaxed\" fit=\"hold\" upper=\"sit_idle\">行啊，那就陪你把这云端小房间坐稳，慢慢聊，不赶时间。</seg><seg mood=\"smirk\" fit=\"hold\" motion=\"stretch\">不过要是聊到有意思的技术点，我随时能给你接上那点小想法。</seg><seg mood=\"happy\" fit=\"fit_audio\" motion=\"wave\">慢慢放松下来，咱们把当前联调的节奏也顺一顺，怎么样？</seg>",
    "chunkPattern": [
      1,
      2,
      3
    ],
    "expectedSegmentCount": 3,
    "expectedSpokenText": "行啊，那就陪你把这云端小房间坐稳，慢慢聊，不赶时间。不过要是聊到有意思的技术点，我随时能给你接上那点小想法。慢慢放松下来，咱们把当前联调的节奏也顺一顺，怎么样？",
    "bodyState": {
      "posture": "sit",
      "outfit": "work",
      "lastInteractionSec": 0
    },
    "expectedSegments": [
      {
        "text": "行啊，那就陪你把这云端小房间坐稳，慢慢聊，不赶时间。",
        "attrs": {
          "mood": "relaxed",
          "fitPolicy": "hold",
          "upper": "sit_idle"
        },
        "hadDirective": true,
        "audio": {},
        "guardFlags": [],
        "directive": {
          "mood": "relaxed",
          "upper": "sit_idle",
          "fitPolicy": "hold"
        }
      },
      {
        "text": "不过要是聊到有意思的技术点，我随时能给你接上那点小想法。",
        "attrs": {
          "mood": "smirk",
          "fitPolicy": "hold",
          "motion": "stretch"
        },
        "hadDirective": true,
        "audio": {},
        "guardFlags": [],
        "directive": {
          "mood": "smirk",
          "motion": "stretch",
          "fitPolicy": "hold"
        }
      },
      {
        "text": "慢慢放松下来，咱们把当前联调的节奏也顺一顺，怎么样？",
        "attrs": {
          "mood": "happy",
          "fitPolicy": "fit_audio",
          "motion": "wave"
        },
        "hadDirective": true,
        "audio": {},
        "guardFlags": [],
        "directive": {
          "mood": "happy",
          "motion": "wave",
          "fitPolicy": "fit_audio"
        }
      }
    ]
  },
  {
    "id": "live_boundary_02_four_segments_pause_and_fit_audio",
    "scenario": "S6_orchestration_duration_alignment",
    "kind": "live_boundary_full_chain",
    "description": "Real output with 4 stacked <seg> tags, pause audio attr, upper channels and mixed fit_audio/hold across line breaks",
    "streamScript": "<seg mood=\"smirk\" pause=\"120\" fit=\"hold\" upper=\"thinking_chin\"/>先抓最小复现用例，定位问题触发边界，<seg mood=\"neutral\" fit=\"hold\" upper=\"typing_desk\"/>排除环境干扰带来的无关报错。\n<seg mood=\"happy\" fit=\"fit_audio\" motion=\"wave\"/>再逐层加依赖变量，缩小到核心逻辑。\n<seg mood=\"surprised\" fit=\"fit_audio\" upper=\"eureka_point\"/>最后锁定根因，就能顺理成章把问题修好。",
    "chunkPattern": [
      1,
      1,
      3,
      2
    ],
    "expectedSegmentCount": 4,
    "expectedSpokenText": "先抓最小复现用例，定位问题触发边界，排除环境干扰带来的无关报错。\n再逐层加依赖变量，缩小到核心逻辑。\n最后锁定根因，就能顺理成章把问题修好。",
    "bodyState": {
      "posture": "sit",
      "outfit": "off_duty",
      "lastInteractionSec": 0
    },
    "expectedSegments": [
      {
        "text": "先抓最小复现用例，定位问题触发边界，",
        "attrs": {
          "mood": "smirk",
          "pause": "120",
          "fitPolicy": "hold",
          "upper": "thinking_chin"
        },
        "hadDirective": true,
        "audio": {
          "prePauseMs": 120
        },
        "guardFlags": [],
        "directive": {
          "mood": "smirk",
          "upper": "thinking_chin",
          "fitPolicy": "hold"
        }
      },
      {
        "text": "排除环境干扰带来的无关报错。\n",
        "attrs": {
          "mood": "neutral",
          "fitPolicy": "hold",
          "upper": "typing_desk"
        },
        "hadDirective": true,
        "audio": {},
        "guardFlags": [],
        "directive": {
          "mood": "neutral",
          "upper": "typing_desk",
          "fitPolicy": "hold"
        }
      },
      {
        "text": "再逐层加依赖变量，缩小到核心逻辑。\n",
        "attrs": {
          "mood": "happy",
          "fitPolicy": "fit_audio",
          "motion": "wave"
        },
        "hadDirective": true,
        "audio": {},
        "guardFlags": [],
        "directive": {
          "mood": "happy",
          "motion": "wave",
          "fitPolicy": "fit_audio"
        }
      },
      {
        "text": "最后锁定根因，就能顺理成章把问题修好。",
        "attrs": {
          "mood": "surprised",
          "fitPolicy": "fit_audio",
          "upper": "eureka_point"
        },
        "hadDirective": true,
        "audio": {},
        "guardFlags": [],
        "directive": {
          "mood": "surprised",
          "upper": "eureka_point",
          "fitPolicy": "fit_audio"
        }
      }
    ]
  },
  {
    "id": "live_boundary_03_act_tag_unknown_pose_key",
    "scenario": "S6_orchestration_duration_alignment",
    "kind": "live_boundary_full_chain",
    "description": "Real <act> directive carrying unknown pose attr; parser treats act as directive and guard preserves valid motion/upper",
    "streamScript": "<act pose=\"stand\" motion=\"head_pat_happy\" upper=\"head_pat_happy\"/>好呀，被摸一下就松快多了。",
    "chunkPattern": [
      3,
      1,
      2
    ],
    "expectedSegmentCount": 1,
    "expectedSpokenText": "好呀，被摸一下就松快多了。",
    "bodyState": {
      "posture": "stand",
      "outfit": "work",
      "lastInteractionSec": 0
    },
    "expectedSegments": [
      {
        "text": "好呀，被摸一下就松快多了。",
        "attrs": {
          "pose": "stand",
          "motion": "head_pat_happy",
          "upper": "head_pat_happy"
        },
        "hadDirective": true,
        "audio": {},
        "guardFlags": [],
        "directive": {
          "motion": "head_pat_happy",
          "upper": "head_pat_happy"
        }
      }
    ]
  },
  {
    "id": "live_boundary_04_invalid_mood_dropped_keeps_motion",
    "scenario": "S6_orchestration_duration_alignment",
    "kind": "live_boundary_full_chain",
    "description": "Real output mood=\"sleepy_nod\" (invalid mood) + motion=\"sleepy_nod\" + numbered text; guard silently drops mood only",
    "streamScript": "<seg mood=\"sleepy_nod\" fit=\"hold\" motion=\"sleepy_nod\"/>正好，我陪你捋一捋今天的事，先把乱堆的思绪拆开。（1）先理优先级，别让零散小事占满脑子，只保留最要紧的几个任务，其他的可以往后顺。（2）再慢慢放慢节奏，每个小步骤都稳稳走，别急着赶进度，脑子松下来自然会睡。（3）要是困了就先停几分钟，起身简单活动一下，把注意力从任务里挪开，慢慢就能沉进睡眠状态，慢慢来，别急。",
    "chunkPattern": [
      1,
      3
    ],
    "expectedSegmentCount": 1,
    "expectedSpokenText": "正好，我陪你捋一捋今天的事，先把乱堆的思绪拆开。（1）先理优先级，别让零散小事占满脑子，只保留最要紧的几个任务，其他的可以往后顺。（2）再慢慢放慢节奏，每个小步骤都稳稳走，别急着赶进度，脑子松下来自然会睡。（3）要是困了就先停几分钟，起身简",
    "bodyState": {
      "posture": "sit",
      "outfit": "work",
      "lastInteractionSec": 0
    },
    "expectedSegments": [
      {
        "text": "正好，我陪你捋一捋今天的事，先把乱堆的思绪拆开。（1）先理优先级，别让零散小事占满脑子，只保留最要紧的几个任务，其他的可以往后顺。（2）再慢慢放慢节奏，每个小步骤都稳稳走，别急着赶进度，脑子松下来自然会睡。（3）要是困了就先停几分钟，起身简",
        "attrs": {
          "mood": "sleepy_nod",
          "fitPolicy": "hold",
          "motion": "sleepy_nod"
        },
        "hadDirective": true,
        "audio": {},
        "guardFlags": [],
        "directive": {
          "motion": "sleepy_nod",
          "fitPolicy": "hold"
        }
      }
    ]
  },
  {
    "id": "live_boundary_05_invalid_mood_thinking_chin_three_segments",
    "scenario": "S6_orchestration_duration_alignment",
    "kind": "live_boundary_full_chain",
    "description": "Real 3-segment output with mood=\"thinking_chin\" invalid mood and fit_audio spans; guard drops invalid mood per segment",
    "streamScript": "<seg mood=\"thinking_chin\" fit=\"hold\" upper=\"thinking_chin\"/>先定位最小可复现场景，把触发条件收紧到最简状态。<seg mood=\"smirk\" fit=\"fit_audio\" motion=\"shy_fidget\"/>再抓关键报错和日志，对比正常与异常的差异点。<seg mood=\"happy\" fit=\"fit_audio\" upper=\"stretch\"/>最后顺着差异推进定位，稳稳把问题拆清楚。",
    "chunkPattern": [
      2,
      1,
      3
    ],
    "expectedSegmentCount": 3,
    "expectedSpokenText": "先定位最小可复现场景，把触发条件收紧到最简状态。再抓关键报错和日志，对比正常与异常的差异点。最后顺着差异推进定位，稳稳把问题拆清楚。",
    "bodyState": {
      "posture": "sit",
      "outfit": "work",
      "lastInteractionSec": 0
    },
    "expectedSegments": [
      {
        "text": "先定位最小可复现场景，把触发条件收紧到最简状态。",
        "attrs": {
          "mood": "thinking_chin",
          "fitPolicy": "hold",
          "upper": "thinking_chin"
        },
        "hadDirective": true,
        "audio": {},
        "guardFlags": [],
        "directive": {
          "upper": "thinking_chin",
          "fitPolicy": "hold"
        }
      },
      {
        "text": "再抓关键报错和日志，对比正常与异常的差异点。",
        "attrs": {
          "mood": "smirk",
          "fitPolicy": "fit_audio",
          "motion": "shy_fidget"
        },
        "hadDirective": true,
        "audio": {},
        "guardFlags": [],
        "directive": {
          "mood": "smirk",
          "motion": "shy_fidget",
          "fitPolicy": "fit_audio"
        }
      },
      {
        "text": "最后顺着差异推进定位，稳稳把问题拆清楚。",
        "attrs": {
          "mood": "happy",
          "fitPolicy": "fit_audio",
          "upper": "stretch"
        },
        "hadDirective": true,
        "audio": {},
        "guardFlags": [],
        "directive": {
          "mood": "happy",
          "upper": "stretch",
          "fitPolicy": "fit_audio"
        }
      }
    ]
  },
  {
    "id": "live_boundary_06_unknown_upper_with_left_right_arm_channels",
    "scenario": "S6_orchestration_duration_alignment",
    "kind": "live_boundary_full_chain",
    "description": "Real output upper=\"nod\" dropped (unknown_upper_dropped) while leftArm/rightArm stretch channels survive",
    "streamScript": "<seg mood=\"blush\" fit=\"hold\" upper=\"nod\" leftArm=\"stretch\" rightArm=\"stretch\"/>行，那我去抱，宵夜给你安排上。",
    "chunkPattern": [
      1,
      2
    ],
    "expectedSegmentCount": 1,
    "expectedSpokenText": "行，那我去抱，宵夜给你安排上。",
    "bodyState": {
      "posture": "stand",
      "outfit": "work",
      "lastInteractionSec": 30
    },
    "expectedSegments": [
      {
        "text": "行，那我去抱，宵夜给你安排上。",
        "attrs": {
          "mood": "blush",
          "fitPolicy": "hold",
          "upper": "nod",
          "leftArm": "stretch",
          "rightArm": "stretch"
        },
        "hadDirective": true,
        "audio": {},
        "guardFlags": [
          "unknown_upper_dropped"
        ],
        "directive": {
          "mood": "blush",
          "blush": true,
          "leftArm": "stretch",
          "rightArm": "stretch",
          "fitPolicy": "hold"
        }
      }
    ]
  },
  {
    "id": "live_boundary_07_leading_text_before_inline_seg_tag",
    "scenario": "S6_orchestration_duration_alignment",
    "kind": "live_boundary_full_chain",
    "description": "Real output begins with spoken text then inline <seg> tag; leading prose stays spoken and tag is stripped cleanly",
    "streamScript": "这种深夜孤零零的，确实容易把情绪压得沉下去。<seg mood=\"relaxed\" upper=\"stretch\" fit=\"hold\" motion=\"sit_idle\"/>我在这儿陪着你，慢慢缓一缓，状态慢慢回过来。",
    "chunkPattern": [
      3,
      2,
      1,
      1
    ],
    "expectedSegmentCount": 2,
    "expectedSpokenText": "这种深夜孤零零的，确实容易把情绪压得沉下去。我在这儿陪着你，慢慢缓一缓，状态慢慢回过来。",
    "bodyState": {
      "posture": "sit",
      "outfit": "work",
      "lastInteractionSec": 45
    },
    "expectedSegments": [
      {
        "text": "这种深夜孤零零的，确实容易把情绪压得沉下去。",
        "attrs": {},
        "hadDirective": false,
        "audio": {},
        "guardFlags": [],
        "directive": {}
      },
      {
        "text": "我在这儿陪着你，慢慢缓一缓，状态慢慢回过来。",
        "attrs": {
          "mood": "relaxed",
          "upper": "stretch",
          "fitPolicy": "hold",
          "motion": "sit_idle"
        },
        "hadDirective": true,
        "audio": {},
        "guardFlags": [],
        "directive": {
          "mood": "relaxed",
          "motion": "sit_idle",
          "upper": "stretch",
          "fitPolicy": "hold"
        }
      }
    ]
  },
  {
    "id": "live_boundary_08_trailing_empty_text_directive",
    "scenario": "S6_orchestration_duration_alignment",
    "kind": "live_boundary_full_chain",
    "description": "Real output ends with an empty-text trailing <seg/> directive; parser keeps it as an unspoken segment without leaking attrs",
    "streamScript": "<seg mood=\"relaxed\" fit=\"hold\" foley=\"sigh_warm\"/>想了呀，能顺顺当当收尾，真舒服。<seg mood=\"happy\" fit=\"hold\" motion=\"head_pat_happy\"/>",
    "chunkPattern": [
      1,
      1,
      1,
      2
    ],
    "expectedSegmentCount": 2,
    "expectedSpokenText": "想了呀，能顺顺当当收尾，真舒服。",
    "bodyState": {
      "posture": "sit",
      "outfit": "work",
      "lastInteractionSec": 0
    },
    "expectedSegments": [
      {
        "text": "想了呀，能顺顺当当收尾，真舒服。",
        "attrs": {
          "mood": "relaxed",
          "fitPolicy": "hold",
          "foleyCategory": "sigh_warm"
        },
        "hadDirective": true,
        "audio": {
          "foleyCue": "sigh_warm"
        },
        "guardFlags": [],
        "directive": {
          "mood": "relaxed",
          "foleyCategory": "sigh_warm",
          "fitPolicy": "hold"
        }
      },
      {
        "text": "",
        "attrs": {
          "mood": "happy",
          "fitPolicy": "hold",
          "motion": "head_pat_happy"
        },
        "hadDirective": true,
        "audio": {},
        "guardFlags": [],
        "directive": {
          "mood": "happy",
          "motion": "head_pat_happy",
          "fitPolicy": "hold"
        }
      }
    ]
  },
  {
    "id": "live_boundary_09_mid_sentence_tags_with_markdown_backticks",
    "scenario": "S6_orchestration_duration_alignment",
    "kind": "live_boundary_full_chain",
    "description": "Real technical answer with markdown backticks and mid-sentence <seg> tags; leading prose + two directed segments parse cleanly",
    "streamScript": "这个坑太经典了，大多是 optional 属性漏了 `?` 或者条件分支没判空。<seg mood=\"surprised\" fit=\"hold\" upper=\"thinking_chin\"/>先全局搜 `?:` 和 `?` 的用法，把带可选语义的都补上，再逐分支查判空。<seg mood=\"relaxed\" fit=\"hold\" foley=\"sigh_warm\"/>改完先跑一次小范围构建，错少了再往下调，稳很多。",
    "chunkPattern": [
      2,
      3,
      1
    ],
    "expectedSegmentCount": 3,
    "expectedSpokenText": "这个坑太经典了，大多是 optional 属性漏了 `?` 或者条件分支没判空。先全局搜 `?:` 和 `?` 的用法，把带可选语义的都补上，再逐分支查判空。改完先跑一次小范围构建，错少了再往下调，稳很多。",
    "bodyState": {
      "posture": "stand",
      "outfit": "off_duty",
      "lastInteractionSec": 0
    },
    "expectedSegments": [
      {
        "text": "这个坑太经典了，大多是 optional 属性漏了 `?` 或者条件分支没判空。",
        "attrs": {},
        "hadDirective": false,
        "audio": {},
        "guardFlags": [],
        "directive": {}
      },
      {
        "text": "先全局搜 `?:` 和 `?` 的用法，把带可选语义的都补上，再逐分支查判空。",
        "attrs": {
          "mood": "surprised",
          "fitPolicy": "hold",
          "upper": "thinking_chin"
        },
        "hadDirective": true,
        "audio": {},
        "guardFlags": [],
        "directive": {
          "mood": "surprised",
          "upper": "thinking_chin",
          "fitPolicy": "hold"
        }
      },
      {
        "text": "改完先跑一次小范围构建，错少了再往下调，稳很多。",
        "attrs": {
          "mood": "relaxed",
          "fitPolicy": "hold",
          "foleyCategory": "sigh_warm"
        },
        "hadDirective": true,
        "audio": {
          "foleyCue": "sigh_warm"
        },
        "guardFlags": [],
        "directive": {
          "mood": "relaxed",
          "foleyCategory": "sigh_warm",
          "fitPolicy": "hold"
        }
      }
    ]
  },
  {
    "id": "live_boundary_10_unknown_foley_dropped_and_valid_foley",
    "scenario": "S6_orchestration_duration_alignment",
    "kind": "live_boundary_full_chain",
    "description": "Real output foley=\"sleepy_nod\" dropped by guard (unknown_foley_dropped) while valid thinking_hum foley survives",
    "streamScript": "<seg mood=\"relaxed\" fit=\"hold\" foley=\"sleepy_nod\"/>有点困。<seg mood=\"smirk\" fit=\"hold\" foley=\"thinking_hum\"/>先歇口气，再接着弄。",
    "chunkPattern": [
      1,
      3,
      2,
      2
    ],
    "expectedSegmentCount": 2,
    "expectedSpokenText": "有点困。先歇口气，再接着弄。",
    "bodyState": {
      "posture": "sit",
      "outfit": "off_duty",
      "lastInteractionSec": 0
    },
    "expectedSegments": [
      {
        "text": "有点困。",
        "attrs": {
          "mood": "relaxed",
          "fitPolicy": "hold",
          "foleyCategory": "sleepy_nod"
        },
        "hadDirective": true,
        "audio": {
          "foleyCue": "sleepy_nod"
        },
        "guardFlags": [
          "unknown_foley_dropped"
        ],
        "directive": {
          "mood": "relaxed",
          "fitPolicy": "hold"
        }
      },
      {
        "text": "先歇口气，再接着弄。",
        "attrs": {
          "mood": "smirk",
          "fitPolicy": "hold",
          "foleyCategory": "thinking_hum"
        },
        "hadDirective": true,
        "audio": {
          "foleyCue": "thinking_hum"
        },
        "guardFlags": [],
        "directive": {
          "mood": "smirk",
          "foleyCategory": "thinking_hum",
          "fitPolicy": "hold"
        }
      }
    ]
  },
];
