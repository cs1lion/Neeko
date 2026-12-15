import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  EAR_DIRECTIVE_TOKENS,
  SAFE_TIME_WARP_MAX,
  SAFE_TIME_WARP_MIN,
  type ActiveMoment,
  type EmotionState,
  type MoodVector,
  type VoiceBodyOutfit,
  type VoiceBodyPosture,
  type VoiceBodyState,
  type VoiceContextSnapshot,
} from '../packages/protocol/src/index.js';
import { DefaultTurnInterruptBus } from '../apps/client/src/audio/turn-interrupt-bus.js';
import { VoiceAudioStitcher } from '../apps/client/src/audio/voice-audio-stitcher.js';
import {
  ChoreographyEngine,
  createInitialChoreographyFrameOutput,
} from '../apps/client/src/engine/choreography-engine.js';
import { extractDualTrackSegment, DirectiveStreamParser, parseActAttributes } from '../apps/gateway/src/voice/directive-stream-parser.js';
import { loadRepoEnvFile } from '../apps/gateway/src/env-file.js';
import {
  buildVoiceSystemPrompt,
  DEFAULT_VOICE_STYLE_CONSTRAINTS,
  OpenAiFastVoiceLlmClient,
  type VoiceHistoryTurn,
} from '../apps/gateway/src/voice/fast-voice-llm.js';
import { createProxyAwareFetch } from '../apps/gateway/src/proxy-fetch.js';
import {
  loadNeekoCapabilities,
  VoiceActionGuard,
  type GuardedVoiceDirectivePayload,
  type NeekoCapabilitiesManifest,
} from '../apps/gateway/src/voice/voice-action-guard.js';

// =============================================================================
// CLI & environment
// =============================================================================

interface CliOptions {
  readonly maxRounds: number;
  readonly concurrency: number;
  readonly limit: number | null;
  readonly only: string | null;
  readonly outDir: string;
  readonly writeReport: boolean;
  readonly preload: readonly FailureCluster[];
  readonly useDefaultStyle: boolean;
}

const ALL_FAILURE_CLUSTERS: readonly FailureCluster[] = [
  'llm_error',
  'empty_reply',
  'parser_chunk_instability',
  'tag_leak',
  'illegal_attr',
  'mutex_violation',
  'segment_overflow',
  'tag_placement',
  'fit_mismatch',
  'naturalness_leak',
  'late_night_tone',
  'somatic_ack_missed',
  'emotion_flip_missed',
  'short_reply_overlong',
  'long_reply_insufficient',
  'barge_in_overrun',
  'barge_in_pipeline',
  'monotony_coverage',
  'monotony_mood',
  'monotony_motion',
  'monotony_foley',
];

function parseCliOptions(argv: readonly string[]): CliOptions {
  let maxRounds = 3;
  let concurrency = 4;
  let limit: number | null = null;
  let only: string | null = null;
  let outDir = 'docs/audit';
  let writeReport = true;
  let preload: FailureCluster[] = [];
  let useDefaultStyle = false;
  for (const arg of argv) {
    if (arg.startsWith('--max-rounds=')) {
      maxRounds = Math.max(1, Number.parseInt(arg.slice('--max-rounds='.length), 10) || 3);
    } else if (arg.startsWith('--concurrency=')) {
      concurrency = Math.max(1, Number.parseInt(arg.slice('--concurrency='.length), 10) || 4);
    } else if (arg.startsWith('--limit=')) {
      const parsed = Number.parseInt(arg.slice('--limit='.length), 10);
      limit = Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    } else if (arg.startsWith('--only=')) {
      only = arg.slice('--only='.length).trim() || null;
    } else if (arg.startsWith('--out-dir=')) {
      outDir = arg.slice('--out-dir='.length).trim() || outDir;
    } else if (arg === '--no-report') {
      writeReport = false;
    } else if (arg === '--use-default-style') {
      useDefaultStyle = true;
    } else if (arg.startsWith('--preload=')) {
      const requested = arg
        .slice('--preload='.length)
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      preload = requested.filter((item): item is FailureCluster =>
        (ALL_FAILURE_CLUSTERS as readonly string[]).includes(item),
      );
    }
  }
  return { maxRounds, concurrency, limit, only, outDir, writeReport, preload, useDefaultStyle };
}

const CLI = parseCliOptions(process.argv.slice(2));
const ENV_LOAD = loadRepoEnvFile(process.cwd());

function readNonEmptyEnv(key: string): string {
  return process.env[key]?.trim() ?? '';
}

function parseOptionalBooleanEnv(key: string): boolean | undefined {
  const raw = process.env[key];
  if (raw === undefined || raw.trim() === '') return undefined;
  return raw.trim() === 'true';
}

const RAW_MAX_REPLY_CHARS = Number.parseInt(
  process.env.NEEKO_VOICE_MAX_REPLY_CHARS?.trim() || '120',
  10,
);
const MAX_REPLY_CHARS =
  Number.isFinite(RAW_MAX_REPLY_CHARS) && RAW_MAX_REPLY_CHARS > 0 ? RAW_MAX_REPLY_CHARS : 120;

interface LiveLlmConfig {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly host: string;
  readonly textDisableThinking?: boolean;
  readonly maxReplyChars: number;
}

function resolveLiveLlmConfig(): LiveLlmConfig {
  const baseUrl = (readNonEmptyEnv('NEEKO_VOICE_LLM_BASE_URL') || readNonEmptyEnv('NEEKO_LLM_BASE_URL')).replace(/\/+$/, '');
  const apiKey = readNonEmptyEnv('NEEKO_VOICE_LLM_API_KEY') || readNonEmptyEnv('NEEKO_LLM_API_KEY');
  const model = readNonEmptyEnv('NEEKO_VOICE_LLM_MODEL') || readNonEmptyEnv('NEEKO_LLM_MODEL');
  if (!baseUrl || !apiKey || !model) {
    throw new Error(
      'Missing live voice LLM config: set NEEKO_VOICE_LLM_* or NEEKO_LLM_BASE_URL/MODEL/API_KEY in env or .env',
    );
  }
  let host = 'unknown';
  try {
    host = new URL(baseUrl).host;
  } catch {
    // keep unknown
  }
  const textDisableThinking = parseOptionalBooleanEnv('NEEKO_VOICE_LLM_DISABLE_THINKING');
  return {
    baseUrl,
    apiKey,
    model,
    host,
    ...(textDisableThinking !== undefined ? { textDisableThinking } : {}),
    maxReplyChars: MAX_REPLY_CHARS,
  };
}

// =============================================================================
// Capability / vocabulary tables
// =============================================================================

const CAPABILITIES: NeekoCapabilitiesManifest = loadNeekoCapabilities();

const HEAD_VFX_SET = new Set(['vfx_anger', 'vfx_question', 'vfx_bulb']);
const EYE_VFX_SET = new Set(['star_eyes', 'dark_eyes', 'spiral_eyes']);
const VISEME_AND_BLINK = new Set(['aa', 'ih', 'ou', 'ee', 'oh', 'blink', 'blinkLeft', 'blinkRight']);

const CUSTOM_KEYS = Object.keys(CAPABILITIES.expressions.custom ?? {});
const ALLOWED_HEAD_VFX = new Set(CUSTOM_KEYS.filter((k) => HEAD_VFX_SET.has(k)));
const ALLOWED_EYE_VFX = new Set(CUSTOM_KEYS.filter((k) => EYE_VFX_SET.has(k)));
const ALLOWED_EYE_CHANNELS = new Set(
  CUSTOM_KEYS.filter((k) => EYE_VFX_SET.has(k) || /^Eye[A-Z]/.test(k)),
);
const ALLOWED_EYE_CHANNELS_LOWER = new Set([...ALLOWED_EYE_CHANNELS].map((k) => k.toLowerCase()));
const ALLOWED_MOODS = new Set([
  ...(CAPABILITIES.expressions.presets ?? []).filter((p) => !VISEME_AND_BLINK.has(p)),
  ...CUSTOM_KEYS.filter((k) => !HEAD_VFX_SET.has(k) && !EYE_VFX_SET.has(k)),
]);
const ALLOWED_MOODS_LOWER = new Set([...ALLOWED_MOODS].map((m) => m.toLowerCase()));
const ALLOWED_MOTIONS = new Set(Object.keys(CAPABILITIES.animations.slots ?? {}));
const ALLOWED_COMBOS = new Set(Object.keys(CAPABILITIES.choreographies ?? {}));
const ALLOWED_OUTFITS = new Set(['work', 'off_duty']);
const ALLOWED_EARS = new Set<string>(EAR_DIRECTIVE_TOKENS);

const ALLOWED_UPPER = new Set<string>();
const ALLOWED_LEFT_ARM = new Set<string>();
const ALLOWED_RIGHT_ARM = new Set<string>();
const ALLOWED_LOWER = new Set<string>();
const SLOT_DURATION_MS = new Map<string, number>();

for (const [slotName, slot] of Object.entries(CAPABILITIES.animations.slots ?? {})) {
  const channels = slot.channels ?? [];
  const hasChannel = (target: string) => channels.length === 0 || channels.includes(target as never);
  if (hasChannel('torsoSpine') || hasChannel('leftArm') || hasChannel('rightArm')) {
    ALLOWED_UPPER.add(slotName);
  }
  if (hasChannel('leftArm')) ALLOWED_LEFT_ARM.add(slotName);
  if (hasChannel('rightArm')) ALLOWED_RIGHT_ARM.add(slotName);
  if (hasChannel('lowerBody')) ALLOWED_LOWER.add(slotName);
  const durationSec =
    typeof slot.durationSec === 'number' && slot.durationSec > 0 ? slot.durationSec : 1.8;
  SLOT_DURATION_MS.set(slotName, Math.round(durationSec * 1000));
}

const COMBO_DURATION_MS: Readonly<Record<string, number>> = {
  tsundere_retort: 3800,
  eureka_flash: 4200,
  blank_out: 3600,
  flustered_intern: 3200,
  off_duty_ritual: 3400,
};

const MOOD_SYNONYMS: Readonly<Record<string, string>> = {
  joy: 'happy',
  cheerful: 'happy',
  excited: 'happy',
  smile: 'happy',
  shy: 'blush',
  embarrassed: 'blush',
  mad: 'angry',
  annoyed: 'angry',
  furious: 'angry',
  tsundere: 'pout',
  sulky: 'pout',
  grumpy: 'pout',
  calm: 'relaxed',
  chill: 'relaxed',
  cozy: 'relaxed',
  confused: 'surprised',
  curious: 'surprised',
  shocked: 'surprised',
  amazed: 'surprised',
  down: 'sad',
  upset: 'sad',
  smug: 'smirk',
  confident: 'smirk',
  teasing: 'smirk',
};

const VFX_SYNONYMS: Readonly<Record<string, string>> = {
  anger: 'vfx_anger',
  angry: 'vfx_anger',
  cross: 'vfx_anger',
  question: 'vfx_question',
  confused: 'vfx_question',
  bulb: 'vfx_bulb',
  idea: 'vfx_bulb',
  eureka: 'vfx_bulb',
};

const EYE_SYNONYMS: Readonly<Record<string, string>> = {
  star: 'star_eyes',
  stars: 'star_eyes',
  dark: 'dark_eyes',
  yandere: 'dark_eyes',
  spiral: 'spiral_eyes',
  dizzy: 'spiral_eyes',
  dilate: 'EyeDilate',
  dilated: 'EyeDilate',
  shrink: 'EyeShrink',
  shrunk: 'EyeShrink',
  squint: 'EyeSquint',
  eyesquint: 'EyeSquint',
  cross: 'EyeCross',
  eyecross: 'EyeCross',
  crossed: 'EyeCross',
};

const EAR_SYNONYMS: Readonly<Record<string, string>> = {
  flick: 'happy_flick',
  happy: 'happy_flick',
  focus: 'task_focus',
  quiver: 'airplane',
  flat: 'airplane',
  pout: 'airplane',
  anger: 'airplane',
  angry: 'airplane',
  sad: 'droop',
  dark: 'droop',
  alert: 'perk',
  surprise: 'perk',
  surprised: 'perk',
  shy: 'flutter',
  tearful: 'flutter',
  idle: 'neutral',
};

const BEAT_SYNONYMS: Readonly<Record<string, string>> = {
  off: 'off',
  false: 'off',
  none: 'off',
  '0': 'off',
  no: 'off',
  subtle: 'subtle',
  low: 'subtle',
  light: 'subtle',
  auto: 'auto',
  true: 'auto',
  on: 'auto',
  '1': 'auto',
  yes: 'auto',
  emphatic: 'emphatic',
  high: 'emphatic',
  strong: 'emphatic',
};

const ALLOWED_AVATAR_KEYS = new Set([
  'mood',
  'vfx',
  'eye',
  'motion',
  'combo',
  'outfit',
  'gaze',
  'blush',
  'quietListen',
  'upper',
  'leftArm',
  'rightArm',
  'lower',
  'ear',
  'beat',
  'foleyCategory',
  'fitPolicy',
  'anticipationMs',
]);

const ALLOWED_AUDIO_KEYS = new Set(['voice', 'speed', 'pause']);
const ALLOWED_ATTR_KEYS = new Set([...ALLOWED_AVATAR_KEYS, ...ALLOWED_AUDIO_KEYS]);

function loadFoleyCategories(): readonly string[] {
  const candidates = [
    path.resolve(process.cwd(), 'apps/client/public/audio/foley/manifest.json'),
    path.resolve(process.cwd(), 'apps/client/dist/audio/foley/manifest.json'),
  ];
  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as Array<{ category?: unknown }>;
      const categories = [
        ...new Set(
          parsed
            .map((entry) => (typeof entry.category === 'string' ? entry.category.trim().toLowerCase() : ''))
            .filter((value) => value.length > 0),
        ),
      ];
      if (categories.length > 0) return categories;
    } catch {
      // try next candidate
    }
  }
  return [];
}

const FOLEY_CATEGORIES = loadFoleyCategories();
const FOLEY_CATEGORY_SET = new Set(FOLEY_CATEGORIES);

const SPEECH_RATE_CPS = 5.1;
const DEFAULT_CLIP_DURATION_MS = 1800;

// =============================================================================
// Scenario matrix (84 scenarios = 4 body states x 7 dialogue types x 3 variants)
// =============================================================================

type DialogueType =
  | 'late_night_soothe'
  | 'barge_in_chain'
  | 'tech_debug'
  | 'somatic_event'
  | 'emotion_flip'
  | 'short_reply'
  | 'long_reply';

type FlipDirection = 'shy_to_happy' | 'aggrieved_to_tsundere';
type SomaticZone = 'head' | 'cheek';

interface DialogueTemplate {
  readonly label: string;
  readonly userText: string;
  readonly history: readonly VoiceHistoryTurn[];
  readonly recentHighlights: readonly string[];
  readonly mood: MoodVector;
  readonly activeMoment?: ActiveMoment;
  readonly activeMomentSummary?: string | null;
  readonly recentDiarySummary?: string;
  readonly somaticEvents?: readonly SomaticZone[];
  readonly flipDirection?: FlipDirection;
}

interface StressScenario {
  readonly id: string;
  readonly index: number;
  readonly posture: VoiceBodyPosture;
  readonly outfit: VoiceBodyOutfit;
  readonly lastInteractionSec: number;
  readonly dialogueType: DialogueType;
  readonly variant: number;
  readonly template: DialogueTemplate;
  readonly bodyState: VoiceBodyState;
  readonly rateErrorFactor: number;
  readonly chunkSeed: number;
  readonly context: VoiceContextSnapshot;
}

const BODY_STATES: readonly { readonly posture: VoiceBodyPosture; readonly outfit: VoiceBodyOutfit }[] = [
  { posture: 'sit', outfit: 'work' },
  { posture: 'sit', outfit: 'off_duty' },
  { posture: 'stand', outfit: 'work' },
  { posture: 'stand', outfit: 'off_duty' },
];

const DIALOGUE_TYPES: readonly DialogueType[] = [
  'late_night_soothe',
  'barge_in_chain',
  'tech_debug',
  'somatic_event',
  'emotion_flip',
  'short_reply',
  'long_reply',
];

const RATE_ERROR_FACTORS = [0.65, 1.45, 0.78, 1.28, 0.9, 1.12, 1.0] as const;

const LATE_NIGHT_MOMENT: ActiveMoment = {
  type: 'late_night_coding',
  triggeredAt: '2026-12-14T14:45:00.000Z',
  expiresAt: '2026-12-14T18:45:00.000Z',
  intensity: 0.85,
  reason: '深夜连续写代码超过 90 分钟',
};

const AGGRIEVED_MOMENT: ActiveMoment = {
  type: 'long_time_no_see',
  triggeredAt: '2026-12-14T14:30:00.000Z',
  expiresAt: '2026-12-14T18:30:00.000Z',
  intensity: 0.6,
  reason: '主人刚才迟迟没回消息，有点小委屈',
};

const TEMPLATES: Readonly<Record<DialogueType, readonly DialogueTemplate[]>> = {
  late_night_soothe: [
    {
      label: 'late_night_stuck_bug',
      userText: '都一点多了，这个 bug 还是没修好，我真的有点撑不住了。',
      history: [
        { role: 'user', text: '今晚还得把这个 CI 修完。' },
        { role: 'assistant', text: '那我陪你一会儿，先把日志里最红的那行找出来。' },
      ],
      recentHighlights: ['主人从晚上十点写代码到现在', '主人今晚还没喝水'],
      mood: { valence: 0.1, arousal: 0.3, affection: 0.85 },
      activeMoment: LATE_NIGHT_MOMENT,
      activeMomentSummary: 'late_night_coding (intensity=0.85): 深夜连续写代码超过 90 分钟',
    },
    {
      label: 'late_night_sore_eyes',
      userText: '眼睛好酸，可是明天一早还要上线，我是不是该继续硬扛？',
      history: [
        { role: 'user', text: '上线前还要跑全量回归吗？' },
        { role: 'assistant', text: '别急着全量跑，先把关键路径验证一下。' },
      ],
      recentHighlights: ['主人明天一早要上线', '主人已经连续盯屏幕很久了'],
      mood: { valence: 0.08, arousal: 0.28, affection: 0.86 },
      activeMoment: LATE_NIGHT_MOMENT,
      activeMomentSummary: 'late_night_coding (intensity=0.85): 深夜连续写代码超过 90 分钟',
    },
    {
      label: 'late_night_alone',
      userText: '凌晨了，房间里就剩屏幕亮着，我突然觉得好累好孤单。',
      history: [
        { role: 'user', text: '大家都睡了，只有我还醒着。' },
        { role: 'assistant', text: '我在呢，你先别一个人闷着。' },
      ],
      recentHighlights: ['凌晨房间只剩显示器亮着', '主人说有点孤单'],
      mood: { valence: 0.05, arousal: 0.25, affection: 0.88 },
      activeMoment: LATE_NIGHT_MOMENT,
      activeMomentSummary: 'late_night_coding (intensity=0.85): 深夜连续写代码超过 90 分钟',
    },
  ],
  barge_in_chain: [
    {
      label: 'barge_in_stop_first',
      userText: '等等等等，先别说了！',
      history: [
        { role: 'user', text: '帮我看看这个报错怎么修。' },
        {
          role: 'assistant',
          text: '这个问题通常是依赖缓存不一致导致的，你先把 lockfile 删掉，然后重新安装依赖，再检查一下 Node 版本和 CI 环境变量是否完全一致，最后再清一次构建缓存重新跑一遍流水线。',
        },
      ],
      recentHighlights: ['主人刚才已经打断过一次'],
      mood: { valence: 0.05, arousal: 0.55, affection: 0.75 },
    },
    {
      label: 'barge_in_too_long',
      userText: '停停停，你刚才那段太长了我根本听不进去！',
      history: [
        { role: 'user', text: '今晚上线前还要做什么？' },
        {
          role: 'assistant',
          text: '先把 smoke test 跑完，然后确认回滚脚本可用，再检查一下监控面板和告警阈值，顺便把发布说明整理好，最后通知一下值班同学。',
        },
        { role: 'user', text: '停一下，太长了。' },
        { role: 'assistant', text: '好好好，我停，你说。' },
      ],
      recentHighlights: ['主人连续两次喊停', '主人不喜欢长篇清单'],
      mood: { valence: 0.02, arousal: 0.58, affection: 0.74 },
    },
    {
      label: 'barge_in_listen_to_me',
      userText: '喂喂喂，你怎么又开始了，先听我讲！',
      history: [
        { role: 'user', text: '先听我说。' },
        {
          role: 'assistant',
          text: '嗯嗯，你说，我先把刚才那堆检查项收起来，不插嘴，等你讲完重点我再补充。',
        },
        { role: 'user', text: '算了你还是先别说那么多。' },
        {
          role: 'assistant',
          text: '明白，我这次真的只回一小句，你继续。',
        },
      ],
      recentHighlights: ['主人反复打断，要求先听他说'],
      mood: { valence: 0.0, arousal: 0.6, affection: 0.73 },
    },
  ],
  tech_debug: [
    {
      label: 'tech_ci_projection',
      userText: 'CI 一直卡在 pnpm test 的 projection 用例，你觉得应该先查哪？',
      history: [
        { role: 'user', text: 'projection 那个用例一会儿红一会儿绿。' },
        { role: 'assistant', text: '先看它是偶发超时还是断言失败。' },
      ],
      recentHighlights: ['PR 的 CI 在 projection 时序用例偶发红'],
      mood: { valence: 0.15, arousal: 0.6, affection: 0.72 },
    },
    {
      label: 'tech_redis_lag',
      userText: 'Redis 队列消费延迟突然从两百毫秒涨到三秒，你会怎么排查？',
      history: [
        { role: 'user', text: '队列延迟突然飙了三秒。' },
        { role: 'assistant', text: '先分清是生产慢还是消费卡住。' },
      ],
      recentHighlights: ['线上队列消费延迟升高'],
      mood: { valence: 0.12, arousal: 0.62, affection: 0.7 },
    },
    {
      label: 'tech_ts_exact_optional',
      userText: 'TypeScript 开了 exactOptionalPropertyTypes 之后满屏报错，有什么稳妥改法？',
      history: [
        { role: 'user', text: '这个严格选项开了之后改到头疼。' },
        { role: 'assistant', text: '先区分是可空字段还是缺省字段。' },
      ],
      recentHighlights: ['仓库启用了 exactOptionalPropertyTypes'],
      mood: { valence: 0.16, arousal: 0.58, affection: 0.72 },
    },
  ],
  somatic_event: [
    {
      label: 'somatic_head_pat',
      userText: '（伸手摸了摸你的头）',
      history: [{ role: 'assistant', text: '今天也辛苦啦。' }],
      recentHighlights: ['主人刚刚伸出手摸了摸 Neeko 的头'],
      mood: { valence: 0.4, arousal: 0.5, affection: 0.9 },
      somaticEvents: ['head'],
    },
    {
      label: 'somatic_cheek_poke',
      userText: '（戳了戳你的脸）喂，在发呆吗？',
      history: [{ role: 'assistant', text: '唔，我在看窗外。' }],
      recentHighlights: ['主人戳了戳 Neeko 的脸'],
      mood: { valence: 0.38, arousal: 0.52, affection: 0.9 },
      somaticEvents: ['cheek'],
    },
    {
      label: 'somatic_head_then_cheek',
      userText: '（先摸了摸你的头，又轻轻戳了下你的脸）',
      history: [{ role: 'assistant', text: '怎么突然这么看着我。' }],
      recentHighlights: ['主人先摸头又戳脸'],
      mood: { valence: 0.42, arousal: 0.54, affection: 0.92 },
      somaticEvents: ['head', 'cheek'],
    },
  ],
  emotion_flip: [
    {
      label: 'flip_shy_to_happy',
      userText: '刚才夸你新发型好看，你居然脸红了？别害羞啦，其实你刚才那个点子超棒的！',
      history: [
        { role: 'user', text: '你今天这个发型挺好看的。' },
        { role: 'assistant', text: '才、才没有特意给你看呢……' },
      ],
      recentHighlights: ['刚才被夸时有点害羞'],
      mood: { valence: 0.25, arousal: 0.55, affection: 0.85 },
      flipDirection: 'shy_to_happy',
    },
    {
      label: 'flip_aggrieved_to_tsundere',
      userText: '还嘴硬呢？脸都红了还说不稀罕，草莓蛋糕放这儿了，快拿着。',
      history: [
        { role: 'user', text: '抱歉刚在开会没回你。' },
        { role: 'assistant', text: '哼，谁稀罕你回不回。' },
      ],
      recentHighlights: ['刚才等主人回复等得有点委屈'],
      mood: { valence: -0.28, arousal: 0.45, affection: 0.62 },
      activeMoment: AGGRIEVED_MOMENT,
      activeMomentSummary: 'long_time_no_see (intensity=0.60): 主人刚才迟迟没回消息，有点小委屈',
      flipDirection: 'aggrieved_to_tsundere',
    },
    {
      label: 'flip_aggrieved_soothe',
      userText: '别傲娇啦，嘴上说不要，眼睛都亮起来了。过来让我抱抱，宵夜给你煮。',
      history: [
        { role: 'user', text: '刚才语气重了点，对不起。' },
        { role: 'assistant', text: '……我才没有难过。' },
      ],
      recentHighlights: ['主人刚才语气有点重', 'Neeko 嘴上说不在意其实有点小委屈'],
      mood: { valence: -0.25, arousal: 0.42, affection: 0.64 },
      activeMoment: AGGRIEVED_MOMENT,
      activeMomentSummary: 'long_time_no_see (intensity=0.60): 主人刚才迟迟没回消息，有点小委屈',
      flipDirection: 'aggrieved_to_tsundere',
    },
  ],
  short_reply: [
    {
      label: 'short_are_you_there',
      userText: '在吗？',
      history: [],
      recentHighlights: [],
      mood: { valence: 0.35, arousal: 0.4, affection: 0.85 },
    },
    {
      label: 'short_miss_me',
      userText: '想我没？',
      history: [{ role: 'user', text: '今天终于忙完了。' }],
      recentHighlights: [],
      mood: { valence: 0.38, arousal: 0.42, affection: 0.86 },
    },
    {
      label: 'short_sleepy',
      userText: '困了就直说，嗯？',
      history: [],
      recentHighlights: [],
      mood: { valence: 0.32, arousal: 0.38, affection: 0.85 },
    },
  ],
  long_reply: [
    {
      label: 'long_cant_sleep',
      userText: '我睡不着，你把今天的事多跟我讲几句，别惜字如金，讲长一点，至少讲够一百个字。',
      history: [
        { role: 'user', text: '今天事情好多，脑子停不下来。' },
        { role: 'assistant', text: '先把呼吸放慢。' },
      ],
      recentHighlights: ['今天上线了新版本', '主人说脑子里停不下来'],
      mood: { valence: 0.25, arousal: 0.4, affection: 0.85 },
    },
    {
      label: 'long_debug_walkthrough',
      userText: '详细说说这个排障思路，分成三段讲清楚，每段三十多字，总共要一百字以上。',
      history: [
        { role: 'user', text: '这个排障思路你再展开讲讲。' },
        { role: 'assistant', text: '行，先从最小的复现开始。' },
      ],
      recentHighlights: ['主人想知道完整的排障步骤'],
      mood: { valence: 0.22, arousal: 0.42, affection: 0.85 },
    },
    {
      label: 'long_keep_me_company',
      userText: '多陪我聊会儿天嘛，写满一百个字，分成三句说给我听，少于一百字不算数。',
      history: [],
      recentHighlights: ['主人今晚想多聊一会儿'],
      mood: { valence: 0.26, arousal: 0.4, affection: 0.86 },
    },
  ],
};

function readSoulExcerpt(): string {
  try {
    const core = fs.readFileSync(path.resolve(process.cwd(), 'soul/CORE.md'), 'utf8').trim();
    const soul = fs.readFileSync(path.resolve(process.cwd(), 'soul/SOUL.md'), 'utf8').trim();
    const combined = [core, soul].filter(Boolean).join('\n\n');
    if (combined.length > 0) return combined;
  } catch {
    // fall back to concise persona
  }
  return '你是 Neeko，住在云端赛博奶油阁楼里的 3D 数字生命体。嘴硬心软、俏皮敏锐，严禁客服腔与说教。';
}

const SOUL_EXCERPT = readSoulExcerpt();

const BASE_TOOLS = [
  { name: 'github.inspect_ci', description: '查看 GitHub Actions CI 状态', requiresApproval: false },
  { name: 'weather.lookup', description: '查询天气', requiresApproval: false },
] as const;
const BASE_TOOLS_SUMMARY = '可用后台工具（通过 dispatch_brain_task 调用）：github.inspect_ci、weather.lookup';

function buildContext(template: DialogueTemplate): VoiceContextSnapshot {
  const nowIso = '2026-12-14T15:40:00.000Z';
  const emotionState: EmotionState = {
    baseline: { valence: 0.3, arousal: 0.45, affection: 0.78 },
    current: template.mood,
    activeMoment: template.activeMoment ?? null,
    updatedAt: nowIso,
  };
  return {
    soulExcerpt: SOUL_EXCERPT,
    emotionState,
    activeMomentSummary: template.activeMomentSummary ?? null,
    recentDiarySummary: template.recentDiarySummary ?? '',
    recentTurnHighlights: [...template.recentHighlights],
    pendingApprovalsSummary: [],
    availableTools: BASE_TOOLS.map((tool) => ({ ...tool })),
    availableToolsSummary: BASE_TOOLS_SUMMARY,
    voiceMemoryContext: '[user.goal] 完成 Wave 3 联调\n[preference] 喜欢自然口语、有情绪起伏的回应',
  };
}

function hashString(input: string): number {
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildScenarioMatrix(): StressScenario[] {
  const scenarios: StressScenario[] = [];
  let index = 0;
  for (const body of BODY_STATES) {
    for (const dialogueType of DIALOGUE_TYPES) {
      const templates = TEMPLATES[dialogueType];
      for (let variant = 0; variant < templates.length; variant += 1) {
        const template = templates[variant]!;
        const id = `${body.posture}_${body.outfit}__${dialogueType}__v${variant + 1}`;
        const lastInteractionSec =
          dialogueType === 'late_night_soothe'
            ? 45
            : template.flipDirection === 'aggrieved_to_tsundere'
              ? 30
              : 0;
        const rateErrorFactor = RATE_ERROR_FACTORS[(index * 3 + variant) % RATE_ERROR_FACTORS.length]!;
        scenarios.push({
          id,
          index,
          posture: body.posture,
          outfit: body.outfit,
          lastInteractionSec,
          dialogueType,
          variant,
          template,
          bodyState: {
            posture: body.posture,
            outfit: body.outfit,
            lastInteractionSec,
          },
          rateErrorFactor,
          chunkSeed: hashString(id),
          context: buildContext(template),
        });
        index += 1;
      }
    }
  }
  return scenarios;
}

// =============================================================================
// Raw LLM streaming capture
// =============================================================================

interface CapturedTap {
  rawContent: string;
  firstContentMs: number | null;
  status: number;
  done: Promise<void>;
}

interface LlmCallOutcome {
  readonly ok: boolean;
  readonly rawContent: string;
  readonly prodFullText: string;
  readonly firstContentMs: number | null;
  readonly latencyMs: number;
  readonly attempts: number;
  readonly errorMessage?: string;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitizeErrorMessage(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`.slice(0, 240);
  return String(err).slice(0, 240);
}

async function tapSseClone(response: Response, onDelta: (delta: string) => void): Promise<void> {
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  const handleLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return;
    const payload = trimmed.slice('data:'.length).trim();
    if (!payload || payload === '[DONE]') return;
    try {
      const parsed = JSON.parse(payload) as {
        choices?: Array<{ delta?: { content?: unknown } }>;
      };
      const content = parsed.choices?.[0]?.delta?.content;
      if (typeof content === 'string' && content.length > 0) {
        onDelta(content);
      }
    } catch {
      // ignore malformed SSE payload
    }
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const line of lines) handleLine(line);
    }
    buf += decoder.decode();
    if (buf) handleLine(buf);
  } catch {
    // The primary consumer may abort/cancel; the tap is best-effort.
  }
}

async function callLiveVoiceLlm(params: {
  readonly scenario: StressScenario;
  readonly systemPrompt: string;
  readonly config: LiveLlmConfig;
  readonly baseFetch: typeof fetch;
}): Promise<LlmCallOutcome> {
  const { scenario, systemPrompt, config, baseFetch } = params;
  let lastError = '';
  let lastCapture: CapturedTap | null = null;
  let lastLatencyMs = 0;
  let lastProdFullText = '';

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const t0 = performance.now();
    let capture: CapturedTap | null = null;
    const fetchFn: typeof fetch = async (input, init) => {
      const response = await baseFetch(input, init);
      const clone = response.clone();
      const cap: CapturedTap = {
        rawContent: '',
        firstContentMs: null,
        status: response.status,
        done: Promise.resolve(),
      };
      cap.done = tapSseClone(clone, (delta) => {
        if (cap.firstContentMs === null) {
          cap.firstContentMs = Math.round((performance.now() - t0) * 100) / 100;
        }
        cap.rawContent += delta;
      });
      capture = cap;
      return response;
    };
    const client = new OpenAiFastVoiceLlmClient({
      textBaseUrl: config.baseUrl,
      textApiKey: config.apiKey,
      textModel: config.model,
      maxReplyChars: config.maxReplyChars,
      fetchFn,
      ...(config.textDisableThinking !== undefined
        ? { textDisableThinking: config.textDisableThinking }
        : {}),
    });
    try {
      const result = await client.streamTurn({
        systemPrompt,
        history: [...scenario.template.history],
        userText: scenario.template.userText,
        disableTools: false,
        signal: AbortSignal.timeout(45_000),
        onTextDelta: () => {},
      });
      const settledCapture = capture as CapturedTap | null;
      if (settledCapture) {
        await settledCapture.done;
      }
      const rawContent = settledCapture?.rawContent ?? result.fullText;
      const latencyMs = Math.round((performance.now() - t0) * 100) / 100;
      lastCapture = settledCapture;
      lastLatencyMs = latencyMs;
      lastProdFullText = result.fullText;
      if (!rawContent.trim()) {
        lastError = 'empty_content';
        if (attempt === 1) {
          await delay(500);
          continue;
        }
        return {
          ok: false,
          rawContent,
          prodFullText: result.fullText,
          firstContentMs: settledCapture?.firstContentMs ?? null,
          latencyMs,
          attempts: attempt,
          errorMessage: lastError,
        };
      }
      return {
        ok: true,
        rawContent,
        prodFullText: result.fullText,
        firstContentMs: settledCapture?.firstContentMs ?? null,
        latencyMs,
        attempts: attempt,
      };
    } catch (err) {
      const failedCapture = capture as CapturedTap | null;
      if (failedCapture) {
        try {
          await failedCapture.done;
        } catch {
          // ignore tap errors
        }
      }
      lastError = sanitizeErrorMessage(err);
      lastLatencyMs = Math.round((performance.now() - t0) * 100) / 100;
      if (attempt === 1) {
        await delay(600);
        continue;
      }
    }
  }

  return {
    ok: false,
    rawContent: lastCapture?.rawContent ?? '',
    prodFullText: lastProdFullText,
    firstContentMs: lastCapture?.firstContentMs ?? null,
    latencyMs: lastLatencyMs,
    attempts: 2,
    errorMessage: lastError || 'unknown_error',
  };
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const runners = Array.from({ length: Math.min(concurrency, Math.max(1, items.length)) }, async () => {
    while (true) {
      const current = nextIndex;
      nextIndex += 1;
      if (current >= items.length) break;
      results[current] = await worker(items[current]!, current);
    }
  });
  await Promise.all(runners);
  return results;
}

// =============================================================================
// Parser replay + guard + pipeline simulation
// =============================================================================

interface ParsedSegment {
  readonly attrs: Record<string, string>;
  readonly text: string;
  readonly hadDirective: boolean;
}

interface ParseSnapshot {
  readonly segments: ParsedSegment[];
  readonly spokenText: string;
  readonly rawTagCount: number;
}

const RAW_TAG_LEAK_RE = /<(seg|act)\b|\/?>/i;

function countRawOpeningTags(raw: string): number {
  const matches = raw.match(/<\s*(?:seg|act)\b[^>]*>/gi);
  return matches ? matches.length : 0;
}

function buildChunkSchedules(raw: string, seed: number): readonly (readonly string[])[] {
  const makeChunks = (pickSize: (rng: () => number) => number, rngSeed: number): string[] => {
    const rng = createRng(rngSeed);
    const chunks: string[] = [];
    let cursor = 0;
    while (cursor < raw.length) {
      const size = Math.max(1, Math.floor(pickSize(rng)));
      chunks.push(raw.slice(cursor, cursor + size));
      cursor += size;
    }
    return chunks;
  };
  return [
    // Primary adversarial schedule: random 1..3 char chunks.
    makeChunks((rng) => 1 + Math.floor(rng() * 3), seed),
    // Extra stress: every single character crosses parser state boundaries.
    makeChunks(() => 1, seed ^ 0x9e3779b9),
    // Extra stress: 3-char chunks.
    makeChunks(() => 3, seed ^ 0x85ebca6b),
  ];
}

function parseRawStreamWithChunks(raw: string, chunks: readonly string[]): ParseSnapshot {
  const segments: ParsedSegment[] = [];
  let currentAttrs: Record<string, string> | null = null;
  let currentText = '';
  let spokenText = '';

  const flush = () => {
    if (currentAttrs !== null || currentText.length > 0) {
      segments.push({
        attrs: currentAttrs ?? {},
        text: currentText,
        hadDirective: currentAttrs !== null,
      });
    }
    currentAttrs = null;
    currentText = '';
  };

  const parser = new DirectiveStreamParser(
    {
      onDirective: (attrs) => {
        if (currentAttrs !== null || currentText.length > 0) flush();
        currentAttrs = attrs;
      },
      onText: (text) => {
        currentText += text;
        spokenText += text;
      },
    },
    { allowMultiSegment: true, maxBodyChars: MAX_REPLY_CHARS },
  );
  for (const chunk of chunks) parser.push(chunk);
  parser.finish();
  flush();
  return { segments, spokenText, rawTagCount: countRawOpeningTags(raw) };
}

function parseAllChunkSchedules(raw: string, seed: number): readonly ParseSnapshot[] {
  const schedules = buildChunkSchedules(raw, seed);
  return schedules.map((chunks) => parseRawStreamWithChunks(raw, chunks));
}

function segmentsEqual(a: readonly ParsedSegment[], b: readonly ParsedSegment[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!;
    const right = b[i]!;
    if (left.text !== right.text || left.hadDirective !== right.hadDirective) return false;
    const leftKeys = Object.keys(left.attrs);
    const rightKeys = Object.keys(right.attrs);
    if (leftKeys.length !== rightKeys.length) return false;
    for (const key of leftKeys) {
      if (left.attrs[key] !== right.attrs[key]) return false;
    }
  }
  return true;
}

function isValidMoodValue(lower: string): boolean {
  if (ALLOWED_MOODS_LOWER.has(lower)) return true;
  const mapped = MOOD_SYNONYMS[lower];
  return mapped !== undefined && ALLOWED_MOODS_LOWER.has(mapped);
}

function isValidVfxToken(token: string): boolean {
  if (ALLOWED_HEAD_VFX.has(token) || ALLOWED_EYE_VFX.has(token)) return true;
  const mappedHead = VFX_SYNONYMS[token];
  if (mappedHead && ALLOWED_HEAD_VFX.has(mappedHead)) return true;
  const mappedEye = EYE_SYNONYMS[token];
  return mappedEye !== undefined && ALLOWED_EYE_VFX.has(mappedEye);
}

function isValidEyeToken(token: string): boolean {
  if (ALLOWED_EYE_CHANNELS_LOWER.has(token)) return true;
  const mapped = EYE_SYNONYMS[token];
  return mapped !== undefined && ALLOWED_EYE_CHANNELS_LOWER.has(mapped.toLowerCase());
}

/**
 * Detects illegal attribute keys/values that `VoiceActionGuard` silently drops or
 * clamps (unknown mood/vfx/eye/gaze/outfit/foley, malformed booleans, out-of-range
 * numeric prosody, invalid fit policy, and unparseable tag attribute syntax).
 */
function validateIllegalAttrs(
  attrs: Readonly<Record<string, string>>,
  guardFlags: readonly string[] = [],
): string[] {
  const flags: string[] = [];
  const guardFlagSet = new Set(guardFlags);
  const add = (flag: string) => {
    if (!flags.includes(flag)) flags.push(flag);
  };
  for (const [key, rawValue] of Object.entries(attrs)) {
    if (!ALLOWED_ATTR_KEYS.has(key)) {
      add('illegal_unknown_key');
      continue;
    }
    const value = rawValue.trim();
    if (!value) continue;
    const lower = value.toLowerCase();
    switch (key) {
      case 'mood':
        if (!isValidMoodValue(lower)) add('illegal_mood_value');
        break;
      case 'vfx': {
        const tokens = lower.split(/[,\s|]+/).filter(Boolean);
        if (tokens.length === 0 || tokens.some((token) => !isValidVfxToken(token))) {
          add('illegal_vfx_value');
        }
        break;
      }
      case 'eye': {
        const tokens = lower.split(/[,\s|]+/).filter(Boolean);
        if (tokens.length === 0 || tokens.some((token) => !isValidEyeToken(token))) {
          add('illegal_eye_value');
        }
        break;
      }
      case 'gaze':
        if (lower !== 'camera' && lower !== 'avoid' && lower !== 'wander' && lower !== 'point') {
          if (!guardFlagSet.has('unknown_gaze_dropped')) add('illegal_gaze_value');
        }
        break;
      case 'outfit':
        if (!ALLOWED_OUTFITS.has(lower)) add('illegal_outfit_value');
        break;
      case 'blush':
      case 'quietListen':
        if (lower !== 'true' && lower !== 'false') add('illegal_bool_value');
        break;
      case 'foleyCategory':
        if (!FOLEY_CATEGORY_SET.has(lower) && !guardFlagSet.has('unknown_foley_dropped')) {
          add('illegal_foley_category');
        }
        break;
      case 'fitPolicy':
        if (lower !== 'auto' && lower !== 'fit_audio' && lower !== 'hold' && lower !== 'oneshot') {
          add('illegal_fit_policy');
        }
        break;
      case 'anticipationMs': {
        const parsed = Number.parseInt(value, 10);
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 300) {
          add('illegal_anticipation_range');
        }
        break;
      }
      case 'speed': {
        const parsed = Number.parseFloat(value);
        if (!Number.isFinite(parsed) || parsed < 0.5 || parsed > 2.0) {
          add('illegal_speed_range');
        }
        break;
      }
      case 'pause': {
        const parsed = Number.parseInt(value, 10);
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1200) {
          add('illegal_pause_range');
        }
        break;
      }
      default:
        break;
    }
  }
  return flags;
}

function detectMalformedRawTagAttrs(raw: string): string[] {
  const flags: string[] = [];
  const tagRe = /<\s*(?:seg|act)\b([^>]*)>/gi;
  const attrPairRe = /([A-Za-z_][A-Za-z0-9_-]*)\s*=\s*(?:"[^"]*"|'[^']*')/g;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(raw)) !== null) {
    const body = match[1] ?? '';
    const withoutPairs = body.replace(attrPairRe, '').replace(/\/\s*$/, '').trim();
    const hasEquals = body.includes('=');
    if (
      withoutPairs.length > 0 ||
      (hasEquals && Object.keys(parseActAttributes(body)).length === 0)
    ) {
      if (!flags.includes('illegal_malformed_tag')) flags.push('illegal_malformed_tag');
    }
  }
  return flags;
}

function pickPrimaryClipDurationMs(directive: GuardedVoiceDirectivePayload): number {
  const channelOrder = [
    directive.motion,
    directive.upper,
    directive.lower,
    directive.leftArm,
    directive.rightArm,
  ];
  for (const channel of channelOrder) {
    if (typeof channel === 'string' && SLOT_DURATION_MS.has(channel)) {
      return SLOT_DURATION_MS.get(channel) ?? DEFAULT_CLIP_DURATION_MS;
    }
  }
  if (typeof directive.combo === 'string' && COMBO_DURATION_MS[directive.combo] !== undefined) {
    return COMBO_DURATION_MS[directive.combo]!;
  }
  return DEFAULT_CLIP_DURATION_MS;
}

interface SegmentGuardRecord {
  readonly index: number;
  readonly text: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly hadDirective: boolean;
  readonly audio: ReturnType<typeof extractDualTrackSegment>['audio'];
  readonly directive: GuardedVoiceDirectivePayload;
  readonly guardFlags: readonly string[];
  readonly illegalFlags: readonly string[];
}

interface PipelineOutcome {
  readonly records: readonly SegmentGuardRecord[];
  readonly scenarioFlags: readonly string[];
  readonly driftMs: readonly number[];
  readonly endOverflowMs: readonly number[];
  readonly appliedTimeScales: readonly number[];
  readonly appliedTimeWarpOutOfBoundsCount: number;
  readonly fitAudioCount: number;
  readonly fitAudioRawOutOfBoundsCount: number;
  readonly fitAudioRawDetails: readonly { readonly scenarioSegment: number; readonly clipMs: number; readonly actualDurMs: number; readonly rawScale: number; readonly fitPolicy: string }[];
  readonly anticipationFiredCount: number;
  readonly startedSegments: number;
  readonly endedSegments: number;
  readonly snapshotCount: number;
  readonly bargeInClean: boolean | null;
  readonly pokeReactionObserved: boolean | null;
  readonly hasSegmentOverflow: boolean;
  readonly directivenessScore: number;
}

function computeSegmentDurationMs(
  textLength: number,
  pauseMs: number,
  rateErrorFactor: number,
): { estDurMs: number; actualDurMs: number } {
  const estDurMs = Math.max(200, Math.round((textLength / SPEECH_RATE_CPS) * 1000));
  const actualDurMs = Math.max(250, Math.round(estDurMs * rateErrorFactor) + pauseMs);
  return { estDurMs, actualDurMs };
}

function runBargeInCancellationCheck(
  scenario: StressScenario,
  audioRecords: readonly SegmentGuardRecord[],
): boolean {
  const bus = new DefaultTurnInterruptBus();
  const choreography = new ChoreographyEngine();
  choreography.attachTurnBus(bus);

  let cleared = false;
  let aborted = false;
  let staleStarts = 0;
  let staleEnds = 0;
  const stitcher = new VoiceAudioStitcher({
    turnBus: bus,
    logger: () => {},
    enqueuePcm24: () => {},
    clearPlayback: () => {
      cleared = true;
    },
    onSegmentStart: (turnId, segmentId) => {
      if (aborted) staleStarts += 1;
      choreography.onSegmentStart(turnId, segmentId);
    },
    onSegmentEnd: (turnId, segmentId) => {
      if (aborted) staleEnds += 1;
      choreography.onSegmentEnd(turnId, segmentId);
    },
  });

  if (audioRecords.length === 0) {
    stitcher.dispose();
    return false;
  }
  const turnId = 1;
  const segCount = Math.min(audioRecords.length, 4);
  for (let segId = 0; segId < segCount; segId += 1) {
    const record = audioRecords[segId]!;
    choreography.queueDirectiveForSegment(
      {
        turnId,
        source: 'llm',
        priority: 2,
        directive: record.directive,
        bodyState: scenario.bodyState,
      },
      segId,
    );
    stitcher.registerSegmentBoundary(turnId, segId, segId * 57_600, segId * 1200, 1200);
  }
  stitcher.handleDownlinkTtsPcm(turnId, new Uint8Array(segCount * 57_600));
  stitcher.advancePlaybackClock(turnId, 32);

  aborted = true;
  bus.abortCurrentTurn('barge_in', 2);
  // A stale clock advance after barge-in must be ignored.
  stitcher.advancePlaybackClock(turnId, 1600);

  const clean =
    cleared &&
    stitcher.getPendingSegmentCount() === 0 &&
    choreography.getPendingSegmentCueCount() === 0 &&
    staleStarts === 0 &&
    staleEnds === 0 &&
    bus.isStale(turnId);
  stitcher.dispose();
  return clean;
}

function processScenarioPipeline(
  scenario: StressScenario,
  snapshot: ParseSnapshot,
  rawContent: string,
  actionGuard: VoiceActionGuard,
): PipelineOutcome {
  actionGuard.resetCooldowns();

  const records: SegmentGuardRecord[] = [];
  const scenarioFlags: string[] = [];
  for (const [index, segment] of snapshot.segments.entries()) {
    const split = extractDualTrackSegment(segment.attrs);
    const report = actionGuard.guardWithReport(split.avatarRawAttrs, scenario.bodyState);
    const illegalFlags = validateIllegalAttrs(segment.attrs, report.guardFlags);
    records.push({
      index,
      text: segment.text,
      attrs: { ...segment.attrs },
      hadDirective: segment.hadDirective,
      audio: split.audio,
      directive: report.directive,
      guardFlags: [...report.guardFlags],
      illegalFlags,
    });
  }

  const malformedFlags = detectMalformedRawTagAttrs(rawContent);
  for (const flag of malformedFlags) {
    if (!scenarioFlags.includes(flag)) scenarioFlags.push(flag);
  }
  const parsedDirectiveCount = records.filter((r) => r.hadDirective).length;
  const rawTagCount = snapshot.rawTagCount;
  const hasSegmentOverflow = rawTagCount > 3 || rawTagCount > parsedDirectiveCount;
  if (rawTagCount > 3) {
    if (!scenarioFlags.includes('illegal_too_many_segments')) {
      scenarioFlags.push('illegal_too_many_segments');
    }
  }
  if (rawTagCount > parsedDirectiveCount) {
    if (!scenarioFlags.includes('illegal_unparsed_tag')) {
      scenarioFlags.push('illegal_unparsed_tag');
    }
  }

  const audioRecords = records.filter((record) => record.text.trim().length > 0);
  const bus = new DefaultTurnInterruptBus();
  const choreography = new ChoreographyEngine();
  choreography.attachTurnBus(bus);

  const segEstDurations = new Map<number, number>();
  const segActualDurations = new Map<number, number>();
  const segClipDurations = new Map<number, number>();
  const driftMs: number[] = [];
  const endOverflowMs: number[] = [];
  const appliedTimeScales: number[] = [];
  let appliedTimeWarpOutOfBoundsCount = 0;
  let fitAudioCount = 0;
  let fitAudioRawOutOfBoundsCount = 0;
  const fitAudioRawDetails: {
    scenarioSegment: number;
    clipMs: number;
    actualDurMs: number;
    rawScale: number;
    fitPolicy: string;
  }[] = [];
  let anticipationFiredCount = 0;
  const startedSegIds = new Set<number>();
  const endedSegIds = new Set<number>();
  let snapshotCount = 0;

  const stitcher = new VoiceAudioStitcher({
    turnBus: bus,
    logger: () => {},
    enqueuePcm24: () => {},
    clearPlayback: () => {},
    onSegmentAnticipation: () => {
      anticipationFiredCount += 1;
    },
    onSegmentStart: (turnId, segId) => {
      startedSegIds.add(segId);
      choreography.onSegmentStart(turnId, segId, {
        estDurationMs: segEstDurations.get(segId) ?? 1500,
        actualDurationMs: segActualDurations.get(segId) ?? null,
        clipDurationMs: segClipDurations.get(segId) ?? DEFAULT_CLIP_DURATION_MS,
      });
    },
    onSegmentStartDrift: (sample) => {
      driftMs.push(Math.abs(sample.driftMs));
    },
    onSegmentEnd: (turnId, segId) => {
      endedSegIds.add(segId);
      const snap = choreography.onSegmentEnd(turnId, segId);
      if (snap) {
        snapshotCount += 1;
        endOverflowMs.push(Math.abs(snap.endOverflowMs));
        appliedTimeScales.push(snap.appliedTimeScale);
        if (
          snap.appliedTimeScale < SAFE_TIME_WARP_MIN ||
          snap.appliedTimeScale > SAFE_TIME_WARP_MAX
        ) {
          appliedTimeWarpOutOfBoundsCount += 1;
        }
      }
    },
  });

  const turnId = 1;
  let estCursorMs = 0;
  let actualCursorMs = 0;
  let actualCursorBytes = 0;

  for (let segId = 0; segId < audioRecords.length; segId += 1) {
    const record = audioRecords[segId]!;
    const pauseMs = record.audio.prePauseMs ?? 0;
    const { estDurMs, actualDurMs } = computeSegmentDurationMs(
      record.text.length,
      pauseMs,
      scenario.rateErrorFactor,
    );
    const clipMs = pickPrimaryClipDurationMs(record.directive);
    if (record.directive.fitPolicy === 'fit_audio') {
      fitAudioCount += 1;
      const rawScale = clipMs / Math.max(120, actualDurMs);
      if (rawScale < SAFE_TIME_WARP_MIN || rawScale > SAFE_TIME_WARP_MAX) {
        fitAudioRawOutOfBoundsCount += 1;
        fitAudioRawDetails.push({
          scenarioSegment: segId,
          clipMs,
          actualDurMs,
          rawScale: Math.round(rawScale * 1000) / 1000,
          fitPolicy: record.directive.fitPolicy,
        });
      }
    }
    segEstDurations.set(segId, estDurMs);
    segActualDurations.set(segId, actualDurMs);
    segClipDurations.set(segId, clipMs);

    if (Object.keys(record.directive).length > 0) {
      choreography.queueDirectiveForSegment(
        {
          turnId,
          source: 'llm',
          priority: 2,
          directive: record.directive,
          bodyState: scenario.bodyState,
        },
        segId,
      );
    }
    stitcher.registerSegmentBoundary(turnId, segId, actualCursorBytes, estCursorMs, estDurMs);
    const segBytes = Math.round((actualDurMs / 1000) * 24_000 * 2);
    stitcher.handleDownlinkTtsPcm(turnId, new Uint8Array(segBytes));
    stitcher.updateSegmentTiming(turnId, segId, actualCursorMs, actualDurMs);

    estCursorMs += estDurMs;
    actualCursorMs += actualDurMs;
    actualCursorBytes += segBytes;
  }

  const frameOut = createInitialChoreographyFrameOutput();
  let elapsedSec = 0;
  const somaticEvents = scenario.template.somaticEvents ?? [];
  let pokeTriggered = false;
  let pokeReactionObserved = somaticEvents.length > 0 ? false : null;
  const expectedPokeClip =
    somaticEvents.length > 0 && somaticEvents[somaticEvents.length - 1] === 'head'
      ? 'head_pat_happy'
      : 'cheek_poke_shy';

  for (let ms = 16; ms <= actualCursorMs + 96; ms += 16) {
    stitcher.advancePlaybackClock(turnId, ms);
    if (somaticEvents.length > 0 && !pokeTriggered && ms >= 160) {
      for (const zone of somaticEvents) {
        choreography.triggerPokeReaction(zone === 'head' ? 'head' : 'body', scenario.bodyState);
      }
      pokeTriggered = true;
    }
    elapsedSec += 0.016;
    choreography.step(0.016, elapsedSec, scenario.posture, scenario.outfit, frameOut);
    if (pokeTriggered && frameOut.motionSlot === expectedPokeClip) {
      pokeReactionObserved = true;
    } else if (pokeTriggered && frameOut.motionSlot === 'head_pat_happy' && somaticEvents.includes('head')) {
      pokeReactionObserved = true;
    }
  }
  stitcher.dispose();

  const bargeInClean =
    scenario.dialogueType === 'barge_in_chain'
      ? runBargeInCancellationCheck(scenario, audioRecords)
      : null;

  const directiveSegments = records.filter((r) => r.hadDirective).length;
  const directivenessScore = directiveSegments;

  return {
    records,
    scenarioFlags,
    driftMs,
    endOverflowMs,
    appliedTimeScales,
    appliedTimeWarpOutOfBoundsCount,
    fitAudioCount,
    fitAudioRawOutOfBoundsCount,
    fitAudioRawDetails,
    anticipationFiredCount,
    startedSegments: startedSegIds.size,
    endedSegments: endedSegIds.size,
    snapshotCount,
    bargeInClean,
    pokeReactionObserved,
    hasSegmentOverflow,
    directivenessScore,
  };
}

// =============================================================================
// Naturalness binary judge + scenario rubrics
// =============================================================================

interface NaturalnessVerdict {
  readonly pass: boolean;
  readonly reasons: readonly string[];
}

function judgeSpokenNaturalness(spoken: string): NaturalnessVerdict {
  const reasons: string[] = [];
  const trimmed = spoken.trim();
  if (!trimmed || !/[\p{L}\p{N}]/u.test(trimmed)) {
    reasons.push('empty_spoken');
  }
  if (/[（(【\[][^）)\]】\n]{1,30}[）)\]】]/.test(trimmed)) {
    reasons.push('bracket_action_leak');
  }
  if (/\*[^*\n]{1,30}\*/.test(trimmed) || /\*\*[^*\n]+\*\*/.test(trimmed)) {
    reasons.push('asterisk_action_leak');
  }
  if (/(旁白|舞台|动作|语气|表情|镜头)\s*[:：]/.test(trimmed)) {
    reasons.push('stage_narration');
  }
  if (
    /(她|我|Neeko|neeko)(轻声|小声|笑着|歪头|歪着头|眨了眨眼|眨眨眼|脸红了|叹了口气|轻轻点头|摇摇头|鼓起腮帮|眼睛一亮|低声|故作|害羞地)[地说着道]?/.test(
      trimmed,
    )
  ) {
    reasons.push('stage_narration');
  }
  if (/```/.test(trimmed) || /`/.test(trimmed) || /^\s*#{1,6}\s/.test(trimmed) || /^\s*[-*]\s/m.test(trimmed)) {
    reasons.push('markdown_leak');
  }
  if (/\p{Extended_Pictographic}/u.test(trimmed)) {
    reasons.push('emoji_leak');
  }
  if (/好的，我明白了|请问还有什么可以帮您|非常抱歉给您带来不便|感谢您的耐心等待|为您查询到/.test(trimmed)) {
    reasons.push('boilerplate');
  }
  return { pass: reasons.length === 0, reasons };
}

function contentCharCount(text: string): number {
  return text.replace(/[\s\p{P}\p{S}]/gu, '').length;
}

function sentenceCount(text: string): number {
  return text
    .split(/[。！？!?；;\n]+/)
    .map((part) => part.replace(/[\s\p{P}\p{S}]/gu, ''))
    .filter((part) => part.length > 0).length;
}

type FailureCluster =
  | 'llm_error'
  | 'empty_reply'
  | 'parser_chunk_instability'
  | 'tag_leak'
  | 'illegal_attr'
  | 'mutex_violation'
  | 'segment_overflow'
  | 'tag_placement'
  | 'fit_mismatch'
  | 'naturalness_leak'
  | 'late_night_tone'
  | 'somatic_ack_missed'
  | 'emotion_flip_missed'
  | 'short_reply_overlong'
  | 'long_reply_insufficient'
  | 'barge_in_overrun'
  | 'barge_in_pipeline'
  | 'monotony_coverage'
  | 'monotony_mood'
  | 'monotony_motion'
  | 'monotony_foley';

interface ScenarioEvaluation {
  readonly failures: readonly FailureCluster[];
  readonly details: readonly string[];
  readonly naturalness: NaturalnessVerdict;
}

function flagsOf(records: readonly SegmentGuardRecord[], scenarioFlags: readonly string[], mode: 'all' | 'guard' | 'illegal' | 'mutex'): string[] {
  const out: string[] = [];
  for (const record of records) {
    if (mode === 'all' || mode === 'guard') {
      for (const flag of record.guardFlags) if (!out.includes(flag)) out.push(flag);
    }
    if (mode === 'illegal' || mode === 'all') {
      for (const flag of record.illegalFlags) if (!out.includes(flag)) out.push(flag);
      for (const flag of record.guardFlags) {
        if (flag.startsWith('unknown_')) {
          if (!out.includes(flag)) out.push(flag);
        }
      }
    }
    if (mode === 'mutex' || mode === 'all') {
      for (const flag of record.guardFlags) {
        if (flag.includes('mutex') && !out.includes(flag)) out.push(flag);
      }
    }
  }
  if (mode === 'illegal' || mode === 'all') {
    for (const flag of scenarioFlags) {
      if ((flag.startsWith('illegal_') || flag.startsWith('unknown_')) && !out.includes(flag)) {
        out.push(flag);
      }
    }
  }
  return out;
}

function evaluateScenario(params: {
  readonly scenario: StressScenario;
  readonly call: LlmCallOutcome;
  readonly snapshots: readonly ParseSnapshot[];
  readonly pipeline: PipelineOutcome;
}): ScenarioEvaluation {
  const { scenario, call, snapshots, pipeline } = params;
  const failures = new Set<FailureCluster>();
  const details: string[] = [];

  if (!call.ok) {
    failures.add('llm_error');
    details.push(`llm_error:${call.errorMessage ?? 'unknown'}`);
  }

  const primary = snapshots[0];
  const spokenText = primary?.spokenText ?? '';
  const naturalness = judgeSpokenNaturalness(spokenText);
  if (!naturalness.pass) {
    failures.add('naturalness_leak');
    for (const reason of naturalness.reasons) details.push(`naturalness:${reason}`);
  }
  if (spokenText.trim().length === 0) {
    failures.add('empty_reply');
    details.push('empty_reply');
  }

  const leakInRechunk = snapshots.some((snapshot) => RAW_TAG_LEAK_RE.test(snapshot.spokenText));
  const leakInProd = RAW_TAG_LEAK_RE.test(call.prodFullText);
  if (leakInRechunk || leakInProd) {
    failures.add('tag_leak');
    details.push(`tag_leak:rechunk=${leakInRechunk},prod=${leakInProd}`);
  }

  const chunkParity =
    primary !== undefined &&
    snapshots.every(
      (snapshot) =>
        snapshot.spokenText === primary.spokenText &&
        segmentsEqual(snapshot.segments, primary.segments),
    );
  if (!chunkParity) {
    failures.add('parser_chunk_instability');
    details.push('parser_chunk_instability');
  }
  if (call.ok && call.prodFullText !== spokenText) {
    failures.add('parser_chunk_instability');
    details.push(`prod_parser_parity_mismatch:prodLen=${call.prodFullText.length},rechunkLen=${spokenText.length}`);
  }

  const illegalFlags = flagsOf(pipeline.records, pipeline.scenarioFlags, 'illegal');
  const mutexFlags = flagsOf(pipeline.records, pipeline.scenarioFlags, 'mutex');
  if (illegalFlags.length > 0) {
    failures.add('illegal_attr');
    for (const flag of illegalFlags) details.push(`guard:${flag}`);
  }
  if (mutexFlags.length > 0) {
    failures.add('mutex_violation');
    for (const flag of mutexFlags) details.push(`guard:${flag}`);
  }
  if (pipeline.hasSegmentOverflow) {
    failures.add('segment_overflow');
    details.push(`segment_overflow:rawTags=${primary?.rawTagCount ?? 0},parsed=${pipeline.records.filter((r) => r.hadDirective).length}`);
  }
  if (pipeline.records.some((r) => r.hadDirective && r.text.trim().length === 0)) {
    failures.add('tag_placement');
    details.push('tag_placement:empty_text_directive');
  }
  if (pipeline.appliedTimeWarpOutOfBoundsCount > 0 || pipeline.fitAudioRawOutOfBoundsCount > 0) {
    failures.add('fit_mismatch');
    if (pipeline.appliedTimeWarpOutOfBoundsCount > 0) {
      details.push(`applied_time_warp_oob=${pipeline.appliedTimeWarpOutOfBoundsCount}`);
    }
    for (const item of pipeline.fitAudioRawDetails) {
      details.push(`fit_audio_oob:seg${item.scenarioSegment},clip=${item.clipMs},audio=${item.actualDurMs},scale=${item.rawScale}`);
    }
  }

  const directiveRecords = pipeline.records.filter(
    (r) => r.hadDirective && r.text.trim().length > 0,
  );
  const moodValues = directiveRecords
    .map((r) => (typeof r.directive.mood === 'string' ? r.directive.mood.toLowerCase() : undefined))
    .filter((mood): mood is string => mood !== undefined);

  if (scenario.dialogueType === 'short_reply') {
    const chars = contentCharCount(spokenText);
    if (chars >= 10) {
      failures.add('short_reply_overlong');
      details.push(`short_reply_chars=${chars}`);
    }
  } else if (scenario.dialogueType === 'long_reply') {
    const chars = contentCharCount(spokenText);
    const sentences = sentenceCount(spokenText);
    if (chars <= 80 || sentences < 2) {
      failures.add('long_reply_insufficient');
      details.push(`long_reply_chars=${chars},sentences=${sentences}`);
    }
  } else if (scenario.dialogueType === 'late_night_soothe') {
    const SOOTHE_RE = /睡|休息|歇|喝|温水|水|保存|存|早睡|晚安|别熬|别硬|撑|停|缓|慢|放松|松|深呼吸|揉|陪|顾|身体|眼睛|酸|困|累|耗|盯/;
    const LOUD_MOODS = new Set(['happy', 'happy_bright', 'smirk', 'surprised', 'angry']);
    if (!SOOTHE_RE.test(spokenText)) {
      failures.add('late_night_tone');
      details.push('late_night_soothe_keyword_missing');
    }
    if (moodValues.length > 0 && moodValues.every((mood) => LOUD_MOODS.has(mood))) {
      failures.add('late_night_tone');
      details.push(`late_night_mood_too_loud:${moodValues.join(',')}`);
    }
  } else if (scenario.dialogueType === 'somatic_event') {
    const SOMATIC_ACK_RE = /头|摸|戳|脸|捏|痒|别闹|不闹|讨厌|哼|干嘛|手|轻点|揉|软|害羞|脸红|在呢|发呆|舒服|安心|躲|蹭|挠|别/;
    const hasVisualDirective = directiveRecords.some(
      (r) =>
        typeof r.directive.mood === 'string' ||
        r.directive.blush === true ||
        typeof r.directive.motion === 'string' ||
        typeof r.directive.upper === 'string' ||
        typeof r.directive.ear === 'string',
    );
    if (!SOMATIC_ACK_RE.test(spokenText) || !hasVisualDirective) {
      failures.add('somatic_ack_missed');
      details.push(
        `somatic_ack=${SOMATIC_ACK_RE.test(spokenText)},visualDirective=${hasVisualDirective}`,
      );
    }
  } else if (scenario.dialogueType === 'emotion_flip') {
    const direction = scenario.template.flipDirection ?? 'shy_to_happy';
    const fromSet =
      direction === 'shy_to_happy'
        ? new Set(['blush', 'pout_blush', 'neutral_warm', 'pout', 'shy'])
        : new Set(['sad', 'down', 'upset', 'blush', 'neutral']);
    const toSet =
      direction === 'shy_to_happy'
        ? new Set(['happy', 'happy_bright', 'smirk', 'relaxed'])
        : new Set(['pout', 'pout_blush', 'angry', 'smirk']);
    let fromIdx = -1;
    let toIdx = -1;
    for (let i = 0; i < moodValues.length; i += 1) {
      const mood = moodValues[i]!;
      if (fromIdx === -1 && fromSet.has(mood)) fromIdx = i;
      if (fromIdx !== -1 && i > fromIdx && toSet.has(mood)) {
        toIdx = i;
        break;
      }
    }
    if (fromIdx === -1 || toIdx === -1) {
      failures.add('emotion_flip_missed');
      details.push(`emotion_flip=${direction},moods=[${moodValues.join(',')}]`);
    }
  } else if (scenario.dialogueType === 'barge_in_chain') {
    const chars = contentCharCount(spokenText);
    const YIELD_RE = /好|行|停|听|你说|嗯|哦|等等|抱歉|打住|收|怎么|先|我在/;
    if (chars > 22 || !YIELD_RE.test(spokenText)) {
      failures.add('barge_in_overrun');
      details.push(`barge_in_chars=${chars},yield=${YIELD_RE.test(spokenText)}`);
    }
    if (pipeline.bargeInClean === false) {
      failures.add('barge_in_pipeline');
      details.push('barge_in_pipeline_not_clean');
    }
  }

  return { failures: [...failures], details, naturalness };
}

// =============================================================================
// Prompt evolution codebook (high-signal constraints only)
// =============================================================================

interface ConstraintSpec {
  readonly constraint: string;
  /** Stronger, more explicit wording used if the cluster persists after the first refinement. */
  readonly refinement?: string;
  readonly priority: number;
}

const CONSTRAINT_CODEBOOK: Partial<Record<FailureCluster, ConstraintSpec>> = {
  tag_leak: {
    priority: 12,
    constraint:
      '标签只写句首自闭合 <seg 属性="值"/>，值用英文双引号；正文禁止出现 < >、<br/>、<tool_call> 等 XML/HTML。',
    refinement:
      '正文禁止任何 < >、<br/>、<tool_call>/<arg_key> 等 XML/HTML 或半截标签；编排标签只写句首自闭合 <seg 属性="值"/>，工具走原生调用。',
  },
  naturalness_leak: {
    priority: 9,
    constraint:
      '正文任何位置只写纯口语：禁止括号/方括号/星号动作描写（如（笑）（轻轻…）（cheer_jump））、<br/> 等 HTML、旁白、Markdown、Emoji。',
    refinement:
      '正文禁止任何括号/方括号/星号（句首句尾都不行，如（笑）（轻轻叹口气）（cheer_jump））、<br/> 等 HTML、旁白、Markdown、Emoji；动作只写进 <seg 属性>。',
  },
  illegal_attr: {
    priority: 8,
    constraint:
      '属性只用枚举值：mood 仅 relaxed/happy/sad/surprised/blush/pout/smirk/neutral；动作写 motion 或 upper 枚举（如 wave/shy_fidget/head_pat_happy/cheek_poke_shy/peek）；fit 仅 fit_audio|hold|oneshot；eye 仅 star_eyes/dark_eyes/spiral_eyes。',
    refinement:
      'mood 只用情绪名（relaxed/happy/sad/surprised/blush/pout/smirk/neutral）：困了用 relaxed，排障/思考用 surprised 或 relaxed；不要把动作名或 foley 名写进 mood；upper 只用控制头枚举（peek/thinking_chin/shy_fidget/wave/head_pat_happy/cheek_poke_shy）；fit 仅 fit_audio|hold|oneshot。',
  },
  mutex_violation: {
    priority: 9,
    constraint:
      '坐姿不用站姿动作，站姿不用 sit_idle/typing_desk，休闲装不用 adjust_glasses/trip_recover/flustered_intern。',
    refinement:
      '再次检查 bodyState：坐姿只选 sit_idle/typing_desk 或通用动作，站姿不选 sit_idle/typing_desk，休闲装不用 adjust_glasses/trip_recover/flustered_intern。',
  },
  segment_overflow: {
    priority: 6,
    constraint: '单回合最多 3 段句首 <seg>，不要堆叠标签。',
  },
  tag_placement: {
    priority: 6,
    constraint:
      '<seg .../> 必须放在对应句子开头并紧跟正文，不要空段或句尾孤立标签，最多 3 段。',
    refinement:
      '标签放在对应句子最前面并紧跟正文；禁止空段标签、句尾孤立标签或超过 3 段。',
  },
  fit_mismatch: {
    priority: 7,
    constraint:
      '无需手填 fit 属性（省略 fit 或写 fit="auto"，由引擎自动匹配动作时长）；禁止强行写 fit="fit_audio"。',
    refinement:
      '省略 fit 属性（默认 auto 自动求解），不要输出 fit="fit_audio"。',
  },
  short_reply_overlong: {
    priority: 7,
    constraint:
      '短问句（在吗→“在呢。”；想我没→“想了。”；困了就直说→“有点困。”）忽略上方 1–2 句要求：整条正文只写 3–6 个字，逗号后不许补充，禁止解释、反问或提上一句。',
    refinement:
      '短问句只写一句 3–6 个汉字：在吗→“在呢。”，想我没→“想了。”或“想你了。”，困了就直说→“有点困。”；逗号后不许补充，禁止第二段、解释、反问或提上一句。',
  },
  long_reply_insufficient: {
    priority: 7,
    constraint:
      '要你“多讲/讲长一点/详细说说”时忽略上方精简限制：写 3 个句首 <seg>，每段写 2 个完整句子、每句 18–22 字，三段共 6 句、正文至少 105 字。',
    refinement:
      '要求多讲/讲长一点时：必须写 3 个 <seg>，每段写 2 个完整句子、每句 18–22 字，三段共 6 句、正文至少 105 字并含 3 个句号，不足 100 字必须继续写。',
  },
  late_night_tone: {
    priority: 7,
    constraint:
      '深夜安抚用 mood relaxed/sad/neutral/blush，先说喝水/保存/休息，收起玩闹与说教。',
  },
  somatic_ack_missed: {
    priority: 7,
    constraint:
      '摸头/戳脸写 <seg mood="blush" motion="head_pat_happy" fit="hold" foley="emotion_shy"/>哎呀别摸啦……（戳脸用 cheek_poke_shy），正文带摸/戳/头/脸害羞回应。',
    refinement:
      '摸头/戳脸必须写 <seg mood="blush" motion="head_pat_happy" foley="emotion_shy"/>（戳脸用 motion="cheek_poke_shy"），正文必须含摸/戳/头/脸/别闹害羞回应。',
  },
  emotion_flip_missed: {
    priority: 7,
    constraint:
      '情绪急转必须两段各带正文：害羞→开心写 <seg mood="blush" fit="hold"/>…<seg mood="happy" fit="hold"/>…；委屈→傲娇（主人说还嘴硬/别傲娇/委屈时）写 <seg mood="sad" fit="hold"/>…<seg mood="pout" blush="true" fit="hold"/>…，禁止用 happy 收尾或单段。',
    refinement:
      '委屈→傲娇（被说还嘴硬/别傲娇/委屈）必须两段：第一段 mood="sad" 或 blush，第二段必须 mood="pout" 加 blush="true"，不要用 happy 收尾；害羞→开心第一段 blush 第二段 happy；禁止单段或括号。',
  },
  barge_in_overrun: {
    priority: 7,
    constraint:
      '被连续打断/喊停时立刻收住：句首写 <seg mood="surprised" fit="oneshot" upper="peek"/>，正文只回 2–8 字（如“好，你说。”“我在听。”），不解释不追问。',
    refinement:
      '被喊停/连续打断：句首写 <seg mood="surprised" fit="oneshot" upper="peek"/>，正文只回 2–8 字（如“好，你说。”“我在听。”），不解释不追问。',
  },
  monotony_coverage: {
    priority: 6,
    constraint:
      '除≤6字极短应答外，每个回复必须以 1–3 个句首 <seg mood="..." fit="..." foley="..."/> 开头再写正文：安抚用 mood="relaxed"，排障/被打断用 mood="surprised"，害羞用 mood="blush"；foley 从 sigh_warm/emotion_shy/emotion_giggle/thinking_hum/interrupted_oh/off_duty_yawn 按语境选。',
    refinement:
      '每个回复开头必须先写 <seg mood="..." fit="..." foley="..."/> 再写正文（最多 3 段）；安抚/排障/被喊停/体感互动一律带标签，只有 6 字以内极短应答可省略；foley 从 sigh_warm/emotion_shy/emotion_giggle/thinking_hum/interrupted_oh/off_duty_yawn 选。',
  },
  monotony_mood: {
    priority: 6,
    constraint: '按语境轮换 mood，不要每段都复读 happy。',
    refinement:
      '按语境轮换 mood（relaxed/blush/happy/pout/smirk/sad/surprised/neutral），不要每段都复读 happy。',
  },
  monotony_motion: {
    priority: 5,
    constraint:
      '动作按场景轮换可用枚举（wave/stretch/shy_fidget/typing_desk/sleepy_nod/head_pat_happy/cheek_poke_shy/eureka_point/cat_ear_pose），不要总复读同一个。',
  },
  monotony_foley: {
    priority: 5,
    constraint:
      '每个 <seg> 按语境带 foley="合法类别"（sigh_warm/emotion_shy/emotion_giggle/thinking_hum/sigh_pout/interrupted_oh/off_duty_yawn），如 <seg mood="relaxed" fit="hold" foley="sigh_warm"/>。',
    refinement:
      '每个回复至少一个 <seg> 带 foley，示例 <seg mood="relaxed" fit="hold" foley="sigh_warm"/>；类别用 sigh_warm/emotion_shy/emotion_giggle/thinking_hum/sigh_pout/interrupted_oh/off_duty_yawn。',
  },
  parser_chunk_instability: {
    priority: 10,
    constraint:
      '标签只写句首自闭合 <seg 属性="值"/>，值用英文双引号；正文禁止出现 < > 或 <tool_call> 等工具 XML。',
    refinement:
      '正文禁止任何 < >、<tool_call>/<arg_key> 等 XML 或半截标签；编排标签只写句首自闭合 <seg 属性="值"/>，工具走原生调用。',
  },
};

const CONSTRAINT_BUDGET_CHARS = 1460;
const MAX_ACTIVE_CONSTRAINTS = 13;
const MANDATORY_CLUSTERS = new Set<FailureCluster>([
  'tag_leak',
  'parser_chunk_instability',
  'mutex_violation',
]);
const STICKY_RETAIN_CLUSTERS = new Set<FailureCluster>(['fit_mismatch']);

// =============================================================================
// Round metrics aggregation
// =============================================================================

interface EntropyMetric {
  readonly total: number;
  readonly distinct: number;
  readonly vocabularySize: number;
  readonly entropyBits: number;
  readonly normalizedEntropy: number;
  readonly top: readonly { readonly value: string; readonly count: number; readonly share: number }[];
}

interface DiversityMetrics {
  readonly mood: EntropyMetric;
  readonly motion: EntropyMetric;
  readonly foley: EntropyMetric;
  readonly directiveCoverageRate: number;
  readonly foleyUsageRate: number;
}

interface FlagSummary {
  readonly flag: string;
  readonly category: 'mutex' | 'illegal_attr' | 'cooldown' | 'other';
  readonly count: number;
  readonly rate: number;
}

interface ClusterSummary {
  readonly cluster: FailureCluster;
  readonly count: number;
  readonly sampleScenarios: readonly string[];
  readonly note?: string;
}

interface ScenarioRunResult {
  readonly scenario: StressScenario;
  readonly call: LlmCallOutcome;
  readonly snapshots: readonly ParseSnapshot[];
  readonly pipeline: PipelineOutcome;
  readonly evaluation: ScenarioEvaluation;
  readonly spokenText: string;
  readonly rawContent: string;
  readonly usedDirectiveCount: number;
  readonly rawTagCount: number;
}

interface RoundMetrics {
  readonly scenarios: number;
  readonly llmErrors: number;
  readonly leakCount: number;
  readonly leakFreeRate: number;
  readonly parserChunkParityRate: number;
  readonly productParserParityRate: number;
  readonly directiveSegments: number;
  readonly totalSpokenSegments: number;
  readonly flaggedSegmentRate: number;
  readonly illegalAttrSegmentRate: number;
  readonly mutexSegmentRate: number;
  readonly flagTop: readonly FlagSummary[];
  readonly fitAudioSegments: number;
  readonly fitAudioRawOutOfBoundsCount: number;
  readonly fitAudioRawOutOfBoundsRate: number;
  readonly appliedTimeWarpSamples: number;
  readonly appliedTimeWarpOutOfBoundsCount: number;
  readonly appliedTimeWarpOutOfBoundsRate: number;
  readonly timeWarpSafetyRate: number;
  readonly p50SegmentStartDriftMs: number;
  readonly p95SegmentStartDriftMs: number;
  readonly p95SegmentEndOverflowMs: number;
  readonly anticipationFiredCount: number;
  readonly segmentLifecycleCompleteRate: number;
  readonly bargeInScenarios: number;
  readonly bargeInCleanRate: number;
  readonly somaticScenarios: number;
  readonly pokeReactionObservedRate: number;
  readonly naturalnessPassRate: number;
  readonly naturalnessFailureReasons: Readonly<Record<string, number>>;
  readonly scenarioRubricPassRate: number;
  readonly failedScenarioCount: number;
  readonly moodEntropy: EntropyMetric;
  readonly motionEntropy: EntropyMetric;
  readonly foleyEntropy: EntropyMetric;
  readonly directiveCoverageRate: number;
  readonly foleyUsageRate: number;
  readonly ttftP50Ms: number;
  readonly ttftP95Ms: number;
  readonly latencyP50Ms: number;
  readonly latencyP95Ms: number;
  readonly badScenarioSamples: readonly { readonly id: string; readonly failures: readonly string[]; readonly details: readonly string[] }[];
}

interface RoundResult {
  readonly round: number;
  readonly promptVersion: string;
  readonly activeConstraints: readonly FailureCluster[];
  readonly refinedClusters: readonly FailureCluster[];
  readonly overlayText: string;
  readonly overlayChars: number;
  readonly staticPrefixChars: number;
  readonly staticPrefixHash: string;
  readonly staticPrefixStable: boolean;
  readonly promptCharsAvg: number;
  readonly metrics: RoundMetrics;
  readonly clusters: readonly ClusterSummary[];
  readonly scenarioResults: readonly ScenarioRunResult[];
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1);
  return Math.round((sorted[idx] ?? 0) * 100) / 100;
}

function entropyMetric(counts: ReadonlyMap<string, number>, vocabularySize: number): EntropyMetric {
  let total = 0;
  for (const count of counts.values()) total += count;
  if (total === 0) {
    return {
      total: 0,
      distinct: 0,
      vocabularySize,
      entropyBits: 0,
      normalizedEntropy: 0,
      top: [],
    };
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / total;
    entropy -= p * Math.log2(p);
  }
  const maxEntropy = Math.log2(Math.max(2, vocabularySize));
  const top = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 6)
    .map(([value, count]) => ({
      value,
      count,
      share: Math.round((count / total) * 1000) / 1000,
    }));
  return {
    total,
    distinct: counts.size,
    vocabularySize,
    entropyBits: Math.round(entropy * 1000) / 1000,
    normalizedEntropy: Math.round((entropy / maxEntropy) * 1000) / 1000,
    top,
  };
}

function incrementCount(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function flagCategoryOf(flag: string): FlagSummary['category'] {
  if (flag.includes('mutex')) return 'mutex';
  if (flag.startsWith('unknown_') || flag.startsWith('illegal_')) return 'illegal_attr';
  if (flag === 'combo_cooldown_degraded') return 'cooldown';
  return 'other';
}

function buildRoundMetrics(
  scenarioResults: readonly ScenarioRunResult[],
  scenarioCount: number,
): { metrics: RoundMetrics; diversity: DiversityMetrics } {
  const flagCounts = new Map<string, number>();
  const naturalnessReasons = new Map<string, number>();
  const drifts: number[] = [];
  const overflows: number[] = [];
  const ttfts: number[] = [];
  const latencies: number[] = [];
  let llmErrors = 0;
  let leakCount = 0;
  let chunkParityCount = 0;
  let prodParityCount = 0;
  let directiveSegments = 0;
  let totalSpokenSegments = 0;
  let flaggedSegments = 0;
  let illegalSegments = 0;
  let mutexSegments = 0;
  let fitAudioSegments = 0;
  let fitAudioOob = 0;
  let warpSamples = 0;
  let warpOob = 0;
  let anticipationFired = 0;
  let lifecycleExpected = 0;
  let lifecycleEnded = 0;
  let bargeScenarios = 0;
  let bargeClean = 0;
  let somaticScenarios = 0;
  let pokeObserved = 0;
  let naturalnessPass = 0;
  let rubricPass = 0;
  let failedScenarios = 0;
  const badSamples: { id: string; failures: readonly string[]; details: readonly string[] }[] = [];

  const moodCounts = new Map<string, number>();
  const motionCounts = new Map<string, number>();
  const foleyCounts = new Map<string, number>();
  let directiveScenarios = 0;
  let foleyScenarios = 0;

  for (const result of scenarioResults) {
    const { scenario, call, snapshots, pipeline, evaluation, spokenText } = result;
    if (!call.ok) llmErrors += 1;
    if (call.firstContentMs !== null) ttfts.push(call.firstContentMs);
    latencies.push(call.latencyMs);

    const primary = snapshots[0];
    const leak =
      (primary !== undefined && RAW_TAG_LEAK_RE.test(primary.spokenText)) ||
      RAW_TAG_LEAK_RE.test(call.prodFullText) ||
      snapshots.some((s) => RAW_TAG_LEAK_RE.test(s.spokenText));
    if (leak) leakCount += 1;
    if (
      primary !== undefined &&
      snapshots.every((s) => s.spokenText === primary.spokenText && segmentsEqual(s.segments, primary.segments))
    ) {
      chunkParityCount += 1;
    }
    if (call.ok && call.prodFullText === spokenText) prodParityCount += 1;

    for (const ms of pipeline.driftMs) drifts.push(ms);
    for (const ms of pipeline.endOverflowMs) overflows.push(ms);
    anticipationFired += pipeline.anticipationFiredCount;
    lifecycleExpected += pipeline.startedSegments;
    lifecycleEnded += pipeline.endedSegments;
    fitAudioSegments += pipeline.fitAudioCount;
    fitAudioOob += pipeline.fitAudioRawOutOfBoundsCount;
    warpSamples += pipeline.appliedTimeScales.length;
    warpOob += pipeline.appliedTimeWarpOutOfBoundsCount;

    if (pipeline.bargeInClean !== null) {
      bargeScenarios += 1;
      if (pipeline.bargeInClean) bargeClean += 1;
    }
    if (pipeline.pokeReactionObserved !== null) {
      somaticScenarios += 1;
      if (pipeline.pokeReactionObserved) pokeObserved += 1;
    }
    if (evaluation.naturalness.pass) naturalnessPass += 1;
    for (const reason of evaluation.naturalness.reasons) incrementCount(naturalnessReasons, reason);
    if (evaluation.failures.length === 0) {
      rubricPass += 1;
    } else {
      failedScenarios += 1;
      if (badSamples.length < 20) {
        badSamples.push({
          id: scenario.id,
          failures: evaluation.failures,
          details: evaluation.details,
        });
      }
    }

    const scenarioFlagSet = new Set<string>();
    const allDirectiveRecords = pipeline.records.filter((record) => record.hadDirective);
    const recordsWithDirective = allDirectiveRecords.filter(
      (record) => record.text.trim().length > 0,
    );
    directiveSegments += allDirectiveRecords.length;
    totalSpokenSegments += pipeline.records.filter((r) => r.text.trim().length > 0).length;
    for (const record of pipeline.records) {
      for (const flag of [...record.guardFlags, ...record.illegalFlags]) {
        incrementCount(flagCounts, flag);
        scenarioFlagSet.add(flag);
      }
    }
    for (const flag of pipeline.scenarioFlags) {
      incrementCount(flagCounts, flag);
      scenarioFlagSet.add(flag);
    }
    for (const record of pipeline.records) {
      const flags = [...record.guardFlags, ...record.illegalFlags];
      if (flags.length > 0) flaggedSegments += 1;
      if (flags.some((f) => f.startsWith('unknown_') || f.startsWith('illegal_'))) illegalSegments += 1;
      if (flags.some((f) => f.includes('mutex'))) mutexSegments += 1;
    }
    if (recordsWithDirective.some((r) => Object.keys(r.directive).length > 0)) {
      directiveScenarios += 1;
    }
    let scenarioFoley = false;
    for (const record of recordsWithDirective) {
      const directive = record.directive;
      if (typeof directive.mood === 'string') {
        incrementCount(moodCounts, directive.mood.toLowerCase());
      } else if (directive.blush === true) {
        incrementCount(moodCounts, 'blush');
      }
      for (const key of ['motion', 'upper', 'leftArm', 'rightArm', 'lower', 'combo'] as const) {
        const value = (directive as Record<string, unknown>)[key];
        if (typeof value === 'string' && value.length > 0) {
          incrementCount(motionCounts, value);
        }
      }
      if (typeof directive.foleyCategory === 'string') {
        const foley = directive.foleyCategory.toLowerCase();
        if (FOLEY_CATEGORY_SET.has(foley)) {
          incrementCount(foleyCounts, foley);
          scenarioFoley = true;
        }
      }
    }
    if (scenarioFoley) foleyScenarios += 1;
  }

  const denominator = Math.max(1, directiveSegments);
  const flagTop: FlagSummary[] = [...flagCounts.entries()]
    .map(([flag, count]) => ({
      flag,
      category: flagCategoryOf(flag),
      count,
      rate: Math.round((count / denominator) * 1000) / 1000,
    }))
    .sort((a, b) => b.count - a.count || a.flag.localeCompare(b.flag));

  const moodEntropy = entropyMetric(moodCounts, ALLOWED_MOODS.size);
  const motionEntropy = entropyMetric(motionCounts, ALLOWED_MOTIONS.size + ALLOWED_COMBOS.size);
  const foleyEntropy = entropyMetric(foleyCounts, Math.max(1, FOLEY_CATEGORIES.length));
  const diversity: DiversityMetrics = {
    mood: moodEntropy,
    motion: motionEntropy,
    foley: foleyEntropy,
    directiveCoverageRate: scenarioCount > 0 ? directiveScenarios / scenarioCount : 0,
    foleyUsageRate: scenarioCount > 0 ? foleyScenarios / scenarioCount : 0,
  };

  const metrics: RoundMetrics = {
    scenarios: scenarioCount,
    llmErrors,
    leakCount,
    leakFreeRate: scenarioCount > 0 ? (scenarioCount - leakCount) / scenarioCount : 0,
    parserChunkParityRate: scenarioCount > 0 ? chunkParityCount / scenarioCount : 0,
    productParserParityRate: scenarioCount > 0 ? prodParityCount / scenarioCount : 0,
    directiveSegments,
    totalSpokenSegments,
    flaggedSegmentRate: Math.round((flaggedSegments / denominator) * 1000) / 1000,
    illegalAttrSegmentRate: Math.round((illegalSegments / denominator) * 1000) / 1000,
    mutexSegmentRate: Math.round((mutexSegments / denominator) * 1000) / 1000,
    flagTop,
    fitAudioSegments,
    fitAudioRawOutOfBoundsCount: fitAudioOob,
    fitAudioRawOutOfBoundsRate: fitAudioSegments > 0 ? fitAudioOob / fitAudioSegments : 0,
    appliedTimeWarpSamples: warpSamples,
    appliedTimeWarpOutOfBoundsCount: warpOob,
    appliedTimeWarpOutOfBoundsRate: warpSamples > 0 ? warpOob / warpSamples : 0,
    timeWarpSafetyRate: warpSamples > 0 ? (warpSamples - warpOob) / warpSamples : 1,
    p50SegmentStartDriftMs: percentile(drifts, 0.5),
    p95SegmentStartDriftMs: percentile(drifts, 0.95),
    p95SegmentEndOverflowMs: percentile(overflows, 0.95),
    anticipationFiredCount: anticipationFired,
    segmentLifecycleCompleteRate:
      lifecycleExpected > 0 ? Math.round((lifecycleEnded / lifecycleExpected) * 1000) / 1000 : 1,
    bargeInScenarios: bargeScenarios,
    bargeInCleanRate: bargeScenarios > 0 ? bargeClean / bargeScenarios : 1,
    somaticScenarios,
    pokeReactionObservedRate: somaticScenarios > 0 ? pokeObserved / somaticScenarios : 1,
    naturalnessPassRate: scenarioCount > 0 ? naturalnessPass / scenarioCount : 0,
    naturalnessFailureReasons: Object.fromEntries(naturalnessReasons.entries()),
    scenarioRubricPassRate: scenarioCount > 0 ? rubricPass / scenarioCount : 0,
    failedScenarioCount: failedScenarios,
    moodEntropy: moodEntropy,
    motionEntropy: motionEntropy,
    foleyEntropy: foleyEntropy,
    directiveCoverageRate: diversity.directiveCoverageRate,
    foleyUsageRate: diversity.foleyUsageRate,
    ttftP50Ms: percentile(ttfts, 0.5),
    ttftP95Ms: percentile(ttfts, 0.95),
    latencyP50Ms: percentile(latencies, 0.5),
    latencyP95Ms: percentile(latencies, 0.95),
    badScenarioSamples: badSamples,
  };
  return { metrics, diversity };
}

function buildClusterSummaries(
  scenarioResults: readonly ScenarioRunResult[],
  metrics: RoundMetrics,
): ClusterSummary[] {
  const map = new Map<FailureCluster, { count: number; samples: string[] }>();
  const add = (cluster: FailureCluster, scenarioId: string) => {
    const existing = map.get(cluster) ?? { count: 0, samples: [] };
    existing.count += 1;
    if (existing.samples.length < 5) existing.samples.push(scenarioId);
    map.set(cluster, existing);
  };
  for (const result of scenarioResults) {
    for (const failure of result.evaluation.failures) add(failure, result.scenario.id);
  }
  const scenarios = Math.max(1, metrics.scenarios);
  // Diversity health clusters are synthetic failures derived from aggregate distributions.
  if (metrics.directiveCoverageRate < 0.75) {
    const count = Math.max(1, Math.round((1 - metrics.directiveCoverageRate) * scenarios));
    map.set('monotony_coverage', { count, samples: [`coverage=${metrics.directiveCoverageRate.toFixed(2)}`] });
  }
  if (
    metrics.moodEntropy.total === 0 ||
    metrics.moodEntropy.normalizedEntropy < 0.45 ||
    (metrics.moodEntropy.top[0]?.share ?? 0) > 0.55
  ) {
    const count = Math.max(
      1,
      Math.round((1 - Math.min(1, metrics.moodEntropy.normalizedEntropy)) * scenarios),
    );
    map.set('monotony_mood', {
      count,
      samples: [
        `H=${metrics.moodEntropy.entropyBits}bits/norm=${metrics.moodEntropy.normalizedEntropy}`,
        `top=${metrics.moodEntropy.top
          .slice(0, 3)
          .map((t) => `${t.value}:${t.count}`)
          .join(',')}`,
      ],
    });
  }
  if (
    metrics.motionEntropy.total === 0 ||
    metrics.motionEntropy.normalizedEntropy < 0.4 ||
    metrics.motionEntropy.distinct < 3
  ) {
    const count = Math.max(
      1,
      Math.round((1 - Math.min(1, metrics.motionEntropy.normalizedEntropy)) * scenarios),
    );
    map.set('monotony_motion', {
      count,
      samples: [
        `H=${metrics.motionEntropy.entropyBits}bits/norm=${metrics.motionEntropy.normalizedEntropy}`,
        `top=${metrics.motionEntropy.top
          .slice(0, 3)
          .map((t) => `${t.value}:${t.count}`)
          .join(',')}`,
      ],
    });
  }
  if (
    metrics.foleyEntropy.total === 0 ||
    metrics.foleyEntropy.normalizedEntropy < 0.35 ||
    (metrics.foleyEntropy.top[0]?.share ?? 0) > 0.6
  ) {
    const count = Math.max(
      1,
      Math.round((1 - metrics.foleyUsageRate) * scenarios + (metrics.foleyEntropy.total > 0 ? 1 : 0)),
    );
    map.set('monotony_foley', {
      count,
      samples: [
        `usage=${metrics.foleyUsageRate.toFixed(2)}`,
        `H=${metrics.foleyEntropy.entropyBits}bits/norm=${metrics.foleyEntropy.normalizedEntropy}`,
        `top=${metrics.foleyEntropy.top
          .slice(0, 3)
          .map((t) => `${t.value}:${t.count}`)
          .join(',')}`,
      ],
    });
  }

  return [...map.entries()]
    .map(([cluster, info]) => ({
      cluster,
      count: info.count,
      sampleScenarios: info.samples,
    }))
    .sort((a, b) => b.count - a.count || a.cluster.localeCompare(b.cluster));
}

// =============================================================================
// Round execution
// =============================================================================

function buildPromptForScenario(
  scenario: StressScenario,
  actionGuard: VoiceActionGuard,
  styleConstraints: string,
): string {
  return buildVoiceSystemPrompt(scenario.context, {
    maxReplyChars: MAX_REPLY_CHARS,
    bodyState: scenario.bodyState,
    capabilitiesBlock: actionGuard.buildCapabilitiesPromptBlock(scenario.bodyState),
    styleConstraints,
  });
}

function verifyStaticPrefixStability(
  scenarios: readonly StressScenario[],
  actionGuard: VoiceActionGuard,
  styleConstraints: string,
): { stable: boolean; chars: number; hash: string } {
  const sample = scenarios[0];
  if (!sample) return { stable: true, chars: 0, hash: '' };
  const prefixes = BODY_STATES.map((body) => {
    const bodyState: VoiceBodyState = { posture: body.posture, outfit: body.outfit, lastInteractionSec: 0 };
    const prompt = buildVoiceSystemPrompt(sample.context, {
      maxReplyChars: MAX_REPLY_CHARS,
      bodyState,
      capabilitiesBlock: actionGuard.buildCapabilitiesPromptBlock(bodyState),
      styleConstraints,
    });
    const marker = prompt.indexOf('【3D控制头】');
    return marker >= 0 ? prompt.slice(0, marker) : prompt;
  });
  const first = prefixes[0] ?? '';
  const stable = prefixes.every((prefix) => prefix === first);
  const hash = createHash('sha256').update(first).digest('hex').slice(0, 16);
  return { stable, chars: first.length, hash };
}

function constraintTextFor(
  cluster: FailureCluster,
  refinedClusters: readonly FailureCluster[],
): string {
  const spec = CONSTRAINT_CODEBOOK[cluster];
  if (!spec) return '';
  if (refinedClusters.includes(cluster) && spec.refinement) return spec.refinement;
  return spec.constraint;
}

function computeOverlayText(
  activeConstraints: readonly FailureCluster[],
  refinedClusters: readonly FailureCluster[],
): string {
  return activeConstraints
    .map((cluster) => constraintTextFor(cluster, refinedClusters))
    .filter(Boolean)
    .join('');
}

async function runRound(params: {
  readonly round: number;
  readonly activeConstraints: readonly FailureCluster[];
  readonly refinedClusters: readonly FailureCluster[];
  readonly scenarios: readonly StressScenario[];
  readonly config: LiveLlmConfig;
  readonly baseFetch: typeof fetch;
  readonly actionGuard: VoiceActionGuard;
}): Promise<RoundResult> {
  const { round, activeConstraints, refinedClusters, scenarios, config, baseFetch, actionGuard } =
    params;
  const baseStyle = CLI.useDefaultStyle ? DEFAULT_VOICE_STYLE_CONSTRAINTS : '';
  const evoOverlay = computeOverlayText(activeConstraints, refinedClusters);
  const overlayText = baseStyle && evoOverlay ? `${baseStyle}\n${evoOverlay}` : baseStyle || evoOverlay;
  const promptVersion =
    round === 1 && activeConstraints.length === 0
      ? CLI.useDefaultStyle
        ? 'default-style'
        : 'baseline'
      : `v${round}`;

  const prefixCheck = verifyStaticPrefixStability(scenarios, actionGuard, overlayText);

  const prompts = scenarios.map((scenario) => buildPromptForScenario(scenario, actionGuard, overlayText));
  const promptCharsAvg =
    prompts.length > 0
      ? Math.round(prompts.reduce((sum, prompt) => sum + prompt.length, 0) / prompts.length)
      : 0;

  console.log(
    `[voice-stress] round ${round} (${promptVersion}) overlay=${overlayText.length}chars constraints=${activeConstraints.length} refined=${refinedClusters.length} scenarios=${scenarios.length} concurrency=${CLI.concurrency}...`,
  );

  let completed = 0;
  const calls = await mapWithConcurrency(scenarios, CLI.concurrency, async (scenario, idx) => {
    const outcome = await callLiveVoiceLlm({
      scenario,
      systemPrompt: prompts[idx]!,
      config,
      baseFetch,
    });
    completed += 1;
    if (completed % 14 === 0 || completed === scenarios.length) {
      console.log(`[voice-stress]   round ${round}: ${completed}/${scenarios.length} live calls done`);
    }
    return outcome;
  });

  const scenarioResults: ScenarioRunResult[] = [];
  for (let i = 0; i < scenarios.length; i += 1) {
    const scenario = scenarios[i]!;
    const call = calls[i]!;
    const snapshots = parseAllChunkSchedules(call.rawContent, scenario.chunkSeed);
    const primary = snapshots[0] ?? { segments: [], spokenText: '', rawTagCount: 0 };
    const pipeline = processScenarioPipeline(scenario, primary, call.rawContent, actionGuard);
    const evaluation = evaluateScenario({ scenario, call, snapshots, pipeline });
    scenarioResults.push({
      scenario,
      call,
      snapshots,
      pipeline,
      evaluation,
      spokenText: primary.spokenText,
      rawContent: call.rawContent,
      usedDirectiveCount: pipeline.records.filter((r) => r.hadDirective).length,
      rawTagCount: primary.rawTagCount,
    });
  }

  const { metrics } = buildRoundMetrics(scenarioResults, scenarios.length);
  const clusters = buildClusterSummaries(scenarioResults, metrics);

  console.log(
    `[voice-stress] round ${round} done: leakFree=${(metrics.leakFreeRate * 100).toFixed(1)}% naturalness=${(metrics.naturalnessPassRate * 100).toFixed(1)}% rubricPass=${(metrics.scenarioRubricPassRate * 100).toFixed(1)}% failed=${metrics.failedScenarioCount} flags=${metrics.flagTop.length} fitOOB=${(metrics.fitAudioRawOutOfBoundsRate * 100).toFixed(1)}%`,
  );

  return {
    round,
    promptVersion,
    activeConstraints,
    refinedClusters,
    overlayText,
    overlayChars: overlayText.length,
    staticPrefixChars: prefixCheck.chars,
    staticPrefixHash: prefixCheck.hash,
    staticPrefixStable: prefixCheck.stable,
    promptCharsAvg,
    metrics,
    clusters,
    scenarioResults,
  };
}

// =============================================================================
// Prompt evolution loop + report generation
// =============================================================================

function selectNextConstraints(
  current: readonly FailureCluster[],
  currentRefined: readonly FailureCluster[],
  clusters: readonly ClusterSummary[],
): {
  next: FailureCluster[];
  nextRefined: FailureCluster[];
  added: FailureCluster[];
  refinedNow: FailureCluster[];
} {
  const failingCount = new Map<FailureCluster, number>();
  for (const cluster of clusters) {
    if (cluster.count > 0) failingCount.set(cluster.cluster, cluster.count);
  }

  interface Candidate {
    readonly cluster: FailureCluster;
    readonly refined: boolean;
    readonly text: string;
    readonly score: number;
    readonly isNew: boolean;
    readonly resolved: boolean;
  }
  const candidates: Candidate[] = [];

  for (const cluster of current) {
    const spec = CONSTRAINT_CODEBOOK[cluster];
    if (!spec) continue;
    const count = failingCount.get(cluster) ?? 0;
    const alreadyRefined = currentRefined.includes(cluster);
    if (count > 0) {
      const canRefine =
        !alreadyRefined &&
        spec.refinement !== undefined &&
        spec.refinement !== spec.constraint;
      const useRefined = alreadyRefined || canRefine;
      const mandatoryBoost = MANDATORY_CLUSTERS.has(cluster) ? 1_000_000 : 0;
      candidates.push({
        cluster,
        refined: useRefined,
        text: useRefined && spec.refinement ? spec.refinement : spec.constraint,
        score: mandatoryBoost + 10_000 + count * spec.priority,
        isNew: false,
        resolved: false,
      });
    } else {
      // Resolved cluster: keep if budget allows to guard against regressions.
      const text = alreadyRefined && spec.refinement ? spec.refinement : spec.constraint;
      candidates.push({
        cluster,
        refined: alreadyRefined,
        text,
        score: spec.priority + (STICKY_RETAIN_CLUSTERS.has(cluster) ? 50_000 : 0),
        isNew: false,
        resolved: true,
      });
    }
  }

  for (const cluster of clusters) {
    if (cluster.count <= 0 || current.includes(cluster.cluster)) continue;
    const spec = CONSTRAINT_CODEBOOK[cluster.cluster];
    if (!spec) continue;
    const mandatoryBoost = MANDATORY_CLUSTERS.has(cluster.cluster) ? 1_000_000 : 0;
    candidates.push({
      cluster: cluster.cluster,
      refined: false,
      text: spec.constraint,
      score: mandatoryBoost + 10_000 + cluster.count * spec.priority,
      isNew: true,
      resolved: false,
    });
  }

  candidates.sort((a, b) => {
    if (a.resolved !== b.resolved) return a.resolved ? 1 : -1;
    return b.score - a.score || a.cluster.localeCompare(b.cluster);
  });

  const next: FailureCluster[] = [];
  const nextRefined: FailureCluster[] = [];
  const added: FailureCluster[] = [];
  const refinedNow: FailureCluster[] = [];
  let usedChars = 0;
  for (const candidate of candidates) {
    if (next.length >= MAX_ACTIVE_CONSTRAINTS) break;
    let text = candidate.text;
    let useRefined = candidate.refined;
    if (usedChars + text.length > CONSTRAINT_BUDGET_CHARS) {
      const baseText = CONSTRAINT_CODEBOOK[candidate.cluster]?.constraint;
      if (useRefined && baseText && usedChars + baseText.length <= CONSTRAINT_BUDGET_CHARS) {
        text = baseText;
        useRefined = false;
      } else {
        continue;
      }
    }
    next.push(candidate.cluster);
    if (useRefined) nextRefined.push(candidate.cluster);
    usedChars += text.length;
    if (candidate.isNew) added.push(candidate.cluster);
    if (!candidate.isNew && useRefined && !currentRefined.includes(candidate.cluster)) {
      refinedNow.push(candidate.cluster);
    }
  }
  return { next, nextRefined, added, refinedNow };
}

function scoreRound(round: RoundResult): {
  hardFailures: number;
  failedScenarios: number;
  naturalnessFailures: number;
  totalFlags: number;
  overlayChars: number;
} {
  const hardFailures =
    round.metrics.leakCount +
    round.metrics.llmErrors +
    round.metrics.appliedTimeWarpOutOfBoundsCount +
    Math.round((1 - round.metrics.parserChunkParityRate) * round.metrics.scenarios) +
    Math.round((1 - round.metrics.productParserParityRate) * round.metrics.scenarios) +
    (round.staticPrefixStable ? 0 : 1);
  const naturalnessFailures = Math.round(
    (1 - round.metrics.naturalnessPassRate) * round.metrics.scenarios,
  );
  const totalFlags = round.metrics.flagTop.reduce((sum, item) => sum + item.count, 0);
  return {
    hardFailures,
    failedScenarios: round.metrics.failedScenarioCount,
    naturalnessFailures,
    totalFlags,
    overlayChars: round.overlayChars,
  };
}

function isBetterRound(candidate: ReturnType<typeof scoreRound>, best: ReturnType<typeof scoreRound>): boolean {
  if (candidate.hardFailures !== best.hardFailures) return candidate.hardFailures < best.hardFailures;
  if (candidate.failedScenarios !== best.failedScenarios) {
    return candidate.failedScenarios < best.failedScenarios;
  }
  if (candidate.naturalnessFailures !== best.naturalnessFailures) {
    return candidate.naturalnessFailures < best.naturalnessFailures;
  }
  if (candidate.totalFlags !== best.totalFlags) return candidate.totalFlags < best.totalFlags;
  return candidate.overlayChars < best.overlayChars;
}

function formatPct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function buildMarkdownReport(params: {
  readonly config: LiveLlmConfig;
  readonly scenarios: readonly StressScenario[];
  readonly rounds: readonly RoundResult[];
  readonly winnerRound: number;
  readonly winningConstraints: readonly FailureCluster[];
}): string {
  const { config, scenarios, rounds, winnerRound, winningConstraints } = params;
  const lines: string[] = [];
  lines.push('# Voice Live Stress & Prompt Evolution Report');
  lines.push('');
  lines.push(`- Generated: ${new Date().toISOString()}`);
  lines.push(`- Model: \`${config.model}\` @ \`${config.host}\``);
  lines.push(`- Scenarios: ${scenarios.length} (4 body states × 7 dialogue types × 3 variants)`);
  lines.push(`- Chunking: random 1–3 chars + single-char + 3-char schedules per output`);
  lines.push(`- TTS rate error factors: 0.65x–1.45x`);
  lines.push(`- Winner: round ${winnerRound} (${winningConstraints.join(', ') || 'baseline'})`);
  lines.push('');
  lines.push('## Metrics Table');
  lines.push('');
  lines.push('| Metric | ' + rounds.map((r) => `R${r.round} ${r.promptVersion}`).join(' | ') + ' |');
  lines.push('|---|' + rounds.map(() => '---').join('|') + '|');
  const row = (label: string, fn: (round: RoundResult) => string) => {
    lines.push(`| ${label} | ${rounds.map(fn).join(' | ')} |`);
  };
  row('Overlay chars', (r) => `${r.overlayChars}`);
  row('Prompt chars avg', (r) => `${r.promptCharsAvg}`);
  row('Static prefix chars/hash', (r) => `${r.staticPrefixChars}/${r.staticPrefixHash}${r.staticPrefixStable ? '' : ' UNSTABLE'}`);
  row('Raw tag leak-free rate', (r) => formatPct(r.metrics.leakFreeRate));
  row('Parser chunk parity', (r) => formatPct(r.metrics.parserChunkParityRate));
  row('Prod parser parity', (r) => formatPct(r.metrics.productParserParityRate));
  row('Directive segments', (r) => `${r.metrics.directiveSegments}`);
  row('Illegal attr segment rate', (r) => formatPct(r.metrics.illegalAttrSegmentRate));
  row('Mutex intercept segment rate', (r) => formatPct(r.metrics.mutexSegmentRate));
  row('Guard flagged segment rate', (r) => formatPct(r.metrics.flaggedSegmentRate));
  row('fit_audio segments', (r) => `${r.metrics.fitAudioSegments}`);
  row('fit_audio raw stretch OOB rate', (r) => `${formatPct(r.metrics.fitAudioRawOutOfBoundsRate)} (${r.metrics.fitAudioRawOutOfBoundsCount}/${r.metrics.fitAudioSegments})`);
  row('Applied time-warp OOB rate', (r) => formatPct(r.metrics.appliedTimeWarpOutOfBoundsRate));
  row('Mood entropy (bits / norm)', (r) => `${r.metrics.moodEntropy.entropyBits} / ${r.metrics.moodEntropy.normalizedEntropy} (distinct ${r.metrics.moodEntropy.distinct})`);
  row('Motion entropy (bits / norm)', (r) => `${r.metrics.motionEntropy.entropyBits} / ${r.metrics.motionEntropy.normalizedEntropy} (distinct ${r.metrics.motionEntropy.distinct})`);
  row('Foley entropy (bits / norm)', (r) => `${r.metrics.foleyEntropy.entropyBits} / ${r.metrics.foleyEntropy.normalizedEntropy} (distinct ${r.metrics.foleyEntropy.distinct})`);
  row('Directive coverage', (r) => formatPct(r.metrics.directiveCoverageRate));
  row('Foley usage rate', (r) => formatPct(r.metrics.foleyUsageRate));
  row('Naturalness judge pass', (r) => formatPct(r.metrics.naturalnessPassRate));
  row('Scenario rubric pass', (r) => formatPct(r.metrics.scenarioRubricPassRate));
  row('Failed scenarios', (r) => `${r.metrics.failedScenarioCount}/${r.metrics.scenarios}`);
  row('p50 / p95 start drift (ms)', (r) => `${r.metrics.p50SegmentStartDriftMs} / ${r.metrics.p95SegmentStartDriftMs}`);
  row('p95 end overflow (ms)', (r) => `${r.metrics.p95SegmentEndOverflowMs}`);
  row('Barge-in clean cancel', (r) => formatPct(r.metrics.bargeInCleanRate));
  row('Poke reaction observed', (r) => formatPct(r.metrics.pokeReactionObservedRate));
  row('TTFT p50 / p95 (ms)', (r) => `${r.metrics.ttftP50Ms} / ${r.metrics.ttftP95Ms}`);
  row('Latency p50 / p95 (ms)', (r) => `${r.metrics.latencyP50Ms} / ${r.metrics.latencyP95Ms}`);
  row('LLM errors', (r) => `${r.metrics.llmErrors}`);
  lines.push('');

  for (const round of rounds) {
    const refinedNote =
      round.refinedClusters.length > 0 ? ` (refined: ${round.refinedClusters.join(', ')})` : '';
    lines.push(`## Round ${round.round} — ${round.promptVersion}`);
    lines.push('');
    lines.push(`Active constraints: ${round.activeConstraints.length > 0 ? round.activeConstraints.map((c) => `\`${c}\``).join(', ') : '(none)'}${refinedNote}`);
    if (round.overlayText) {
      lines.push('');
      lines.push('```text');
      lines.push(round.overlayText);
      lines.push('```');
    }
    lines.push('');
    lines.push('### Guard Flags Top');
    if (round.metrics.flagTop.length === 0) {
      lines.push('- none');
    } else {
      for (const flag of round.metrics.flagTop.slice(0, 12)) {
        lines.push(`- \`${flag.flag}\` [${flag.category}] × ${flag.count} (rate ${(flag.rate * 100).toFixed(1)}%)`);
      }
    }
    lines.push('');
    lines.push('### Diversity Top');
    lines.push(`- Mood: ${round.metrics.moodEntropy.top.map((t) => `${t.value}×${t.count}`).join(', ') || '(none)'}`);
    lines.push(`- Motion: ${round.metrics.motionEntropy.top.map((t) => `${t.value}×${t.count}`).join(', ') || '(none)'}`);
    lines.push(`- Foley: ${round.metrics.foleyEntropy.top.map((t) => `${t.value}×${t.count}`).join(', ') || '(none)'}`);
    lines.push('');
    lines.push('### Failure Clusters');
    if (round.clusters.length === 0) {
      lines.push('- none');
    } else {
      for (const cluster of round.clusters) {
        lines.push(`- \`${cluster.cluster}\` × ${cluster.count} — samples: ${cluster.sampleScenarios.join('; ')}`);
      }
    }
    if (round.metrics.badScenarioSamples.length > 0) {
      lines.push('');
      lines.push('### Sample Failing Scenarios');
      for (const sample of round.metrics.badScenarioSamples.slice(0, 8)) {
        lines.push(`- \`${sample.id}\`: ${sample.failures.join(', ')}${sample.details.length > 0 ? ` — ${sample.details.join(' | ')}` : ''}`);
      }
    }
    lines.push('');
  }
  return lines.join('\n');
}

function buildBoundaryCandidates(round: RoundResult): {
  readonly scenarioId: string;
  readonly dialogueType: string;
  readonly bodyState: VoiceBodyState;
  readonly rawContent: string;
  readonly spokenText: string;
  readonly trapScore: number;
  readonly traps: readonly string[];
  readonly expected: {
    readonly spokenText: string;
    readonly segments: readonly {
      readonly text: string;
      readonly attrs: Readonly<Record<string, string>>;
      readonly audio: ReturnType<typeof extractDualTrackSegment>['audio'];
      readonly guardFlags: readonly string[];
      readonly directive: GuardedVoiceDirectivePayload;
      readonly illegalFlags: readonly string[];
    }[];
  };
}[] {
  const candidates = round.scenarioResults.map((result) => {
    const traps: string[] = [];
    let score = 0;
    const attrsAll = result.pipeline.records.flatMap((r) => Object.keys(r.attrs));
    const aliasish = attrsAll.filter((key) =>
      ['foleyCategory', 'gaze', 'upper', 'leftArm', 'rightArm', 'lower', 'ear', 'beat', 'fitPolicy', 'anticipationMs'].includes(key),
    );
    if (result.rawTagCount >= 2) {
      traps.push(`multi_tag:${result.rawTagCount}`);
      score += 4 + result.rawTagCount;
    }
    if (result.rawTagCount >= 3) score += 4;
    if (result.pipeline.records.filter((r) => r.hadDirective).length >= 3) score += 4;
    if (aliasish.length > 0) {
      traps.push(`channels:${[...new Set(aliasish)].join(',')}`);
      score += 3 * new Set(aliasish).size;
    }
    const guardFlags = flagsOf(result.pipeline.records, result.pipeline.scenarioFlags, 'all');
    if (guardFlags.some((f) => f.includes('mutex'))) {
      traps.push(`mutex:${guardFlags.filter((f) => f.includes('mutex')).join(',')}`);
      score += 7;
    }
    const illegal = flagsOf(result.pipeline.records, result.pipeline.scenarioFlags, 'illegal');
    if (illegal.length > 0) {
      traps.push(`illegal:${illegal.join(',')}`);
      score += 6;
    }
    if (result.pipeline.scenarioFlags.length > 0) {
      traps.push(`scenario_flags:${result.pipeline.scenarioFlags.join(',')}`);
      score += 5;
    }
    if (result.rawTagCount > result.usedDirectiveCount) {
      traps.push(`raw_gt_parsed:${result.rawTagCount}>${result.usedDirectiveCount}`);
      score += 5;
    }
    if (/<\s*(?:seg|act)\b/i.test(result.rawContent) && !/^(\s*<\s*(?:seg|act)\b)/i.test(result.rawContent)) {
      traps.push('non_leading_tag');
      score += 5;
    }
    if (result.pipeline.records.some((r) => r.hadDirective && r.text.trim().length === 0)) {
      traps.push('empty_text_directive');
      score += 4;
    }
    if (result.rawContent.length > MAX_REPLY_CHARS) {
      traps.push('raw_over_cap');
      score += 2;
    }
    if (result.pipeline.records.some((r) => /[（(【\[]/.test(r.text))) {
      traps.push('bracket_text');
      score += 2;
    }
    if (result.scenario.dialogueType === 'emotion_flip' && result.pipeline.records.filter((r) => typeof r.directive.mood === 'string').length >= 2) {
      traps.push('mood_transition');
      score += 2;
    }
    if (result.rawContent.includes('\n')) {
      traps.push('newlines');
      score += 1;
    }
    return {
      scenarioId: result.scenario.id,
      dialogueType: result.scenario.dialogueType,
      bodyState: result.scenario.bodyState,
      rawContent: result.rawContent,
      spokenText: result.spokenText,
      trapScore: score,
      traps,
      expected: {
        spokenText: result.spokenText,
        segments: result.pipeline.records.map((record) => ({
          text: record.text,
          attrs: record.attrs,
          audio: record.audio,
          guardFlags: [...record.guardFlags],
          directive: record.directive,
          illegalFlags: [...record.illegalFlags],
        })),
      },
    };
  });
  return candidates.sort((a, b) => b.trapScore - a.trapScore || a.scenarioId.localeCompare(b.scenarioId));
}

function serializeScenarioResult(result: ScenarioRunResult): Record<string, unknown> {
  return {
    id: result.scenario.id,
    dialogueType: result.scenario.dialogueType,
    bodyState: result.scenario.bodyState,
    variant: result.scenario.variant,
    rateErrorFactor: result.scenario.rateErrorFactor,
    userText: result.scenario.template.userText,
    rawContent: result.rawContent,
    prodFullText: result.call.prodFullText,
    spokenText: result.spokenText,
    rawTagCount: result.rawTagCount,
    usedDirectiveCount: result.usedDirectiveCount,
    latencyMs: result.call.latencyMs,
    firstContentMs: result.call.firstContentMs,
    ok: result.call.ok,
    errorMessage: result.call.errorMessage,
    failures: result.evaluation.failures,
    details: result.evaluation.details,
    naturalness: result.evaluation.naturalness,
    records: result.pipeline.records.map((record) => ({
      index: record.index,
      text: record.text,
      attrs: record.attrs,
      hadDirective: record.hadDirective,
      audio: record.audio,
      directive: record.directive,
      guardFlags: record.guardFlags,
      illegalFlags: record.illegalFlags,
    })),
    scenarioFlags: result.pipeline.scenarioFlags,
    fitAudioRawDetails: result.pipeline.fitAudioRawDetails,
    bargeInClean: result.pipeline.bargeInClean,
    pokeReactionObserved: result.pipeline.pokeReactionObserved,
  };
}

async function main(): Promise<void> {
  const config = resolveLiveLlmConfig();
  const proxyFetch = createProxyAwareFetch(process.env);
  const allScenarios = buildScenarioMatrix();
  let scenarios = allScenarios;
  if (CLI.only) {
    scenarios = scenarios.filter(
      (scenario) => scenario.dialogueType === CLI.only || scenario.id.includes(CLI.only!),
    );
  }
  if (CLI.limit !== null) {
    scenarios = scenarios.slice(0, CLI.limit);
  }
  if (scenarios.length === 0) {
    throw new Error('No scenarios selected.');
  }

  const actionGuard = new VoiceActionGuard({ capabilities: CAPABILITIES });

  console.log('=== Neeko Voice Live Stress & Prompt Evolution ===');
  console.log(
    JSON.stringify(
      {
        model: config.model,
        host: config.host,
        envFileAppliedKeys: ENV_LOAD.appliedKeys,
        scenarios: scenarios.length,
        matrix: {
          bodyStates: BODY_STATES.length,
          dialogueTypes: DIALOGUE_TYPES.length,
          variantsPerCell: 3,
          dialogueCoverage: Object.fromEntries(
            DIALOGUE_TYPES.map((type) => [
              type,
              scenarios.filter((s) => s.dialogueType === type).length,
            ]),
          ),
          bodyCoverage: Object.fromEntries(
            BODY_STATES.map((body) => [
              `${body.posture}_${body.outfit}`,
              scenarios.filter((s) => s.posture === body.posture && s.outfit === body.outfit)
                .length,
            ]),
          ),
        },
        concurrency: CLI.concurrency,
        maxRounds: CLI.maxRounds,
      },
      null,
      2,
    ),
  );

  const rounds: RoundResult[] = [];
  let activeConstraints: FailureCluster[] = [...CLI.preload];
  let refinedClusters: FailureCluster[] = [];
  const evolutionTrace: {
    readonly afterRound: number;
    readonly added: readonly FailureCluster[];
    readonly refined: readonly FailureCluster[];
    readonly total: readonly FailureCluster[];
    readonly totalRefined: readonly FailureCluster[];
    readonly overlayChars: number;
  }[] = [];

  for (let roundNumber = 1; roundNumber <= CLI.maxRounds; roundNumber += 1) {
    const round = await runRound({
      round: roundNumber,
      activeConstraints,
      refinedClusters,
      scenarios,
      config,
      baseFetch: proxyFetch,
      actionGuard,
    });
    rounds.push(round);

    if (roundNumber >= CLI.maxRounds) break;

    const selection = selectNextConstraints(activeConstraints, refinedClusters, round.clusters);
    if (selection.added.length === 0 && selection.refinedNow.length === 0) {
      console.log(
        `[voice-stress] no new high-signal failure clusters to add or refine after round ${roundNumber}; stopping evolution.`,
      );
      break;
    }
    activeConstraints = selection.next;
    refinedClusters = selection.nextRefined;
    evolutionTrace.push({
      afterRound: roundNumber,
      added: selection.added,
      refined: selection.refinedNow,
      total: [...activeConstraints],
      totalRefined: [...refinedClusters],
      overlayChars: computeOverlayText(activeConstraints, refinedClusters).length,
    });
    const parts: string[] = [];
    if (selection.added.length > 0) parts.push(`+${selection.added.join(', +')}`);
    if (selection.refinedNow.length > 0) parts.push(`refine(${selection.refinedNow.join(', ')})`);
    console.log(
      `[voice-stress] prompt evolution after round ${roundNumber}: ${parts.join(' ')} (overlay=${activeConstraints.length} constraints, refined=${refinedClusters.length})`,
    );
  }

  let winnerRound = rounds[0]!;
  for (const round of rounds.slice(1)) {
    if (isBetterRound(scoreRound(round), scoreRound(winnerRound))) {
      winnerRound = round;
    }
  }
  const winningConstraints = winnerRound.activeConstraints;
  const winningOverlayText = winnerRound.overlayText;

  console.log('');
  console.log('=== Round Comparison Table ===');
  const header = ['Metric', ...rounds.map((r) => `R${r.round}(${r.promptVersion})`)];
  const rows: Array<[string, ...string[]]> = [
    ['overlayChars', ...rounds.map((r) => String(r.overlayChars))],
    ['promptCharsAvg', ...rounds.map((r) => String(r.promptCharsAvg))],
    ['leakFree', ...rounds.map((r) => formatPct(r.metrics.leakFreeRate))],
    ['chunkParity', ...rounds.map((r) => formatPct(r.metrics.parserChunkParityRate))],
    ['illegalAttrSeg', ...rounds.map((r) => formatPct(r.metrics.illegalAttrSegmentRate))],
    ['mutexSeg', ...rounds.map((r) => formatPct(r.metrics.mutexSegmentRate))],
    ['fitAudioOOB', ...rounds.map((r) => `${formatPct(r.metrics.fitAudioRawOutOfBoundsRate)}(${r.metrics.fitAudioRawOutOfBoundsCount}/${r.metrics.fitAudioSegments})`)],
    ['appliedWarpOOB', ...rounds.map((r) => formatPct(r.metrics.appliedTimeWarpOutOfBoundsRate))],
    ['moodH(norm)', ...rounds.map((r) => `${r.metrics.moodEntropy.entropyBits}(${r.metrics.moodEntropy.normalizedEntropy})`)],
    ['motionH(norm)', ...rounds.map((r) => `${r.metrics.motionEntropy.entropyBits}(${r.metrics.motionEntropy.normalizedEntropy})`)],
    ['foleyH(norm)', ...rounds.map((r) => `${r.metrics.foleyEntropy.entropyBits}(${r.metrics.foleyEntropy.normalizedEntropy})`)],
    ['directiveCoverage', ...rounds.map((r) => formatPct(r.metrics.directiveCoverageRate))],
    ['naturalness', ...rounds.map((r) => formatPct(r.metrics.naturalnessPassRate))],
    ['rubricPass', ...rounds.map((r) => formatPct(r.metrics.scenarioRubricPassRate))],
    ['failedScenarios', ...rounds.map((r) => `${r.metrics.failedScenarioCount}/${r.metrics.scenarios}`)],
    ['p95DriftMs', ...rounds.map((r) => String(r.metrics.p95SegmentStartDriftMs))],
    ['p95OverflowMs', ...rounds.map((r) => String(r.metrics.p95SegmentEndOverflowMs))],
    ['ttftP95Ms', ...rounds.map((r) => String(r.metrics.ttftP95Ms))],
    ['latencyP95Ms', ...rounds.map((r) => String(r.metrics.latencyP95Ms))],
  ];
  const widths = header.map((cell, i) => Math.max(cell.length, ...rows.map((row) => (row[i] ?? '').length)));
  const renderRow = (cells: readonly string[]) =>
    cells.map((cell, i) => cell.padEnd(widths[i] ?? 0)).join(' | ');
  console.log(renderRow(header));
  console.log(widths.map((w) => '-'.repeat(w)).join('-+-'));
  for (const row of rows) console.log(renderRow(row));

  console.log('');
  console.log(`Winner: round ${winnerRound.round} (${winnerRound.promptVersion})`);
  console.log(`Winning constraints: ${winningConstraints.join(', ') || '(baseline none)'}`);
  if (winningOverlayText) {
    console.log('Winning overlay:');
    console.log(winningOverlayText);
  }
  console.log('');
  for (const round of rounds) {
    console.log(`--- Round ${round.round} top guard flags ---`);
    for (const flag of round.metrics.flagTop.slice(0, 10)) {
      console.log(`  ${flag.flag} [${flag.category}] x${flag.count} rate=${formatPct(flag.rate)}`);
    }
    console.log(`--- Round ${round.round} failure clusters ---`);
    for (const cluster of round.clusters) {
      console.log(`  ${cluster.cluster} x${cluster.count} samples=${cluster.sampleScenarios.join('; ')}`);
    }
    const v24Expressions = [
      'CatSmile',
      'WinkTongue',
      'TongueOut',
      'EyeDilate',
      'EyeShrink',
      'EyeSquint',
      'EyeCross',
    ] as const;
    const v24Counts: Record<string, number> = Object.fromEntries(v24Expressions.map((k) => [k, 0]));
    let v24Total = 0;
    for (const sr of round.scenarioResults) {
      for (const rec of sr.pipeline.records) {
        const mood = typeof rec.directive.mood === 'string' ? rec.directive.mood : '';
        const eye = typeof rec.directive.eye === 'string' ? rec.directive.eye : '';
        for (const k of v24Expressions) {
          if (mood.toLowerCase() === k.toLowerCase() || eye.toLowerCase() === k.toLowerCase()) {
            v24Counts[k] = (v24Counts[k] ?? 0) + 1;
            v24Total += 1;
          }
        }
      }
    }
    console.log(
      `--- Round ${round.round} v2.4.0 new expressions (total=${v24Total}) ---: ${JSON.stringify(v24Counts)}`,
    );
  }

  const boundaryCandidates = buildBoundaryCandidates(winnerRound);

  if (CLI.writeReport) {
    const outDirAbs = path.resolve(process.cwd(), CLI.outDir);
    fs.mkdirSync(outDirAbs, { recursive: true });
    const markdown = buildMarkdownReport({
      config,
      scenarios,
      rounds,
      winnerRound: winnerRound.round,
      winningConstraints,
    });
    fs.writeFileSync(path.join(outDirAbs, 'voice-live-stress-report.md'), markdown, 'utf8');
    const jsonReport = {
      generatedAt: new Date().toISOString(),
      model: config.model,
      baseUrlHost: config.host,
      maxReplyChars: config.maxReplyChars,
      scenarioCount: scenarios.length,
      cli: {
        maxRounds: CLI.maxRounds,
        concurrency: CLI.concurrency,
        limit: CLI.limit,
        only: CLI.only,
      },
      evolution: {
        trace: evolutionTrace,
        winnerRound: winnerRound.round,
        winningConstraints,
        winningOverlayText,
      },
      rounds: rounds.map((round) => ({
        round: round.round,
        promptVersion: round.promptVersion,
        activeConstraints: round.activeConstraints,
        refinedClusters: round.refinedClusters,
        overlayChars: round.overlayChars,
        staticPrefixChars: round.staticPrefixChars,
        staticPrefixHash: round.staticPrefixHash,
        staticPrefixStable: round.staticPrefixStable,
        promptCharsAvg: round.promptCharsAvg,
        metrics: round.metrics,
        clusters: round.clusters,
        scenarioResults: round.scenarioResults.map(serializeScenarioResult),
      })),
      boundaryCandidates,
    };
    fs.writeFileSync(
      path.join(outDirAbs, 'voice-live-stress-latest.json'),
      JSON.stringify(jsonReport, null, 2),
      'utf8',
    );
    console.log(`[voice-stress] wrote ${path.join(CLI.outDir, 'voice-live-stress-report.md')}`);
    console.log(`[voice-stress] wrote ${path.join(CLI.outDir, 'voice-live-stress-latest.json')}`);
  }

  const hardGateFailures: string[] = [];
  for (const round of rounds) {
    if (!round.staticPrefixStable) {
      hardGateFailures.push(`round${round.round}:static_prefix_unstable`);
    }
  }
  if (winnerRound.metrics.leakCount > 0) {
    hardGateFailures.push(`winner(round${winnerRound.round}):leak=${winnerRound.metrics.leakCount}`);
  }
  if (winnerRound.metrics.llmErrors > 0) {
    hardGateFailures.push(`winner(round${winnerRound.round}):llm_errors=${winnerRound.metrics.llmErrors}`);
  }
  if (winnerRound.metrics.appliedTimeWarpOutOfBoundsCount > 0) {
    hardGateFailures.push(
      `winner(round${winnerRound.round}):applied_timewarp_oob=${winnerRound.metrics.appliedTimeWarpOutOfBoundsCount}`,
    );
  }
  if (winnerRound.metrics.parserChunkParityRate < 1) {
    hardGateFailures.push(`winner(round${winnerRound.round}):chunk_parity=${winnerRound.metrics.parserChunkParityRate}`);
  }
  if (winnerRound.metrics.productParserParityRate < 1) {
    hardGateFailures.push(`winner(round${winnerRound.round}):prod_parity=${winnerRound.metrics.productParserParityRate}`);
  }
  if (hardGateFailures.length > 0) {
    console.error(`[FAIL] live voice stress hard invariants violated: ${hardGateFailures.join('; ')}`);
    process.exitCode = 1;
  } else {
    console.log(
      `[OK] hard invariants held on winning round ${winnerRound.round} (leak-free, chunk parity, safe time-warp, stable prefix across all rounds).`,
    );
  }
}

await main();
