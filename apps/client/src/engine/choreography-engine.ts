import {
  EAR_DIRECTIVE_TOKENS,
  SKELETAL_CHANNELS,
  type AvatarGesture,
  type CoSpeechBeatMode,
  type EarDirectiveToken,
  type GazeTarget,
  type PreVerbalSomaticPriming,
  type SkeletalChannel,
  type StructuredDirectiveChannels,
  type VoiceBodyOutfit,
  type VoiceBodyPosture,
  type VoiceBodyState,
  type VoiceDirectivePayload,
} from '@neeko/protocol';
import {
  SegmentDurationTracker,
  type SegmentAlignmentSnapshot,
  type SegmentStepOutput,
} from './duration-aligner.js';
import {
  createInitialEmbodimentFrameOutput,
  EmbodimentArbiter,
  MOTION_SLOT_METADATA,
  type EmbodimentFrameOutput,
} from './embodiment-arbiter.js';
import {
  applyExpressionMutexInPlace,
  createZeroExpressionStateMap,
  EXPRESSION_MUTEX_CHANNELS,
  fillExpressionMutexAdjacency,
  resolveExpressionChannelToken,
  resolveCustomExpressionChannel,
  type ExpressionCapabilitiesManifestLike,
} from './expression-mapper.js';
import { clamp, clampDt } from './math.js';
import {
  CUSTOM_EYE_CHANNELS,
  EXPRESSION_CHANNELS,
  type ChoreographyFrameOutput,
  type ChoreographyMotionSlot,
  type ChoreographyPresetId,
  type ExpressionChannel,
  type ExpressionStateMap,
  type EyeVfxChannel,
  type HeadVfxChannel,
  type InternBadgeState,
  type PokeZone,
} from './types.js';

export interface ChoreographyPresetMeta {
  readonly id: ChoreographyPresetId;
  readonly label: string;
  readonly hint: string;
  readonly accentHex: string;
  readonly durationSec: number;
  readonly summary: string;
}

export const CHOREOGRAPHY_PRESETS: readonly ChoreographyPresetMeta[] = [
  {
    id: 'tsundere_retort',
    label: '傲娇反驳',
    hint: '0ms斜视 · 80ms鼓腮脸红 · 150ms叉腰+青筋',
    accentHex: '#f43f5e',
    durationSec: 3.8,
    summary: '轻哼偏开视线，随即鼓腮脸红并双手叉腰弹出十字青筋。',
  },
  {
    id: 'eureka_flash',
    label: '灵光一闪',
    hint: '0ms星星眼 · 80ms灯泡+高频工牌 · 150ms招手',
    accentHex: '#f59e0b',
    durationSec: 4.2,
    summary: '眼中闪起星星，头顶弹出小灯泡且工牌高频呼吸，欢快招手。',
  },
  {
    id: 'blank_out',
    label: '呆滞卡壳',
    hint: '0ms蚊香眼 · 100ms立体问号+歪头思考',
    accentHex: '#a78bfa',
    durationSec: 3.6,
    summary: '陷入蚊香晕眩眼，歪头疑惑并弹出悬浮珊瑚问号。',
  },
  {
    id: 'flustered_intern',
    label: '慌张实习生',
    hint: '0ms脸红惊讶 · 50ms绊倒扶箍 · 自动回待机',
    accentHex: '#ec4899',
    durationSec: 3.2,
    summary: '害羞惊讶中差点平地绊倒，慌张稳住并顺手扶正女仆发箍。',
  },
  {
    id: 'off_duty_ritual',
    label: '一键下班仪式',
    hint: '0ms星光换下班装 · 180ms元气伸懒腰',
    accentHex: '#38bdf8',
    durationSec: 3.4,
    summary: '星光切换下班金丝镜+耳机+发卡，顺势伸一个大大的懒腰。',
  },
];

interface ComboStepSpec {
  readonly atMs: number;
  readonly gazeAversion?: { readonly x: number; readonly y: number };
  readonly headTilt?: { readonly x: number; readonly y: number };
  readonly expressions?: readonly (readonly [ExpressionChannel, number])[];
  readonly motion?: ChoreographyMotionSlot;
  readonly gesture?: AvatarGesture;
  readonly headVfx?: HeadVfxChannel;
  readonly eyeVfx?: EyeVfxChannel;
  readonly badgeState?: InternBadgeState;
  readonly outfitPreset?: VoiceBodyOutfit;
}

interface ComboPresetSpec {
  readonly durationSec: number;
  readonly steps: readonly ComboStepSpec[];
}

const STANDING_ONLY_MOTIONS = new Set<ChoreographyMotionSlot>(['walk', 'trip_recover', 'cheer_jump']);
const WORK_OUTFIT_ONLY_MOTIONS = new Set<ChoreographyMotionSlot>(['trip_recover', 'adjust_glasses']);
const WORK_OUTFIT_ONLY_COMBOS = new Set<string>(['flustered_intern']);
const EAR_TOKEN_SET = new Set<string>(EAR_DIRECTIVE_TOKENS);

const DEFAULT_CHANNEL_TTL_SEC = 4.2;
const QUIET_LISTEN_TTL_SEC = 5.0;

const LOWER_ONLY_CHANNELS: readonly SkeletalChannel[] = ['lowerBody'];
const LEFT_ARM_ONLY_CHANNELS: readonly SkeletalChannel[] = ['leftArm'];
const RIGHT_ARM_ONLY_CHANNELS: readonly SkeletalChannel[] = ['rightArm'];
const UPPER_CHANNELS_SCRATCH: SkeletalChannel[] = [];

const VOICE_COMBO_PRESETS: Readonly<Record<string, ComboPresetSpec>> = {
  tsundere_retort: {
    durationSec: 3.8,
    steps: [
      { atMs: 0, gazeAversion: { x: 0.62, y: 0.08 } },
      { atMs: 80, expressions: [['pout', 1.0], ['blush', 0.9]] },
      { atMs: 150, motion: 'hands_on_hips', headVfx: 'vfx_anger', gesture: 'shrug' },
    ],
  },
  eureka_flash: {
    durationSec: 4.2,
    steps: [
      { atMs: 0, eyeVfx: 'star_eyes', expressions: [['happy', 0.65]] },
      { atMs: 80, headVfx: 'vfx_bulb', badgeState: 'eureka' },
      { atMs: 150, motion: 'wave', gesture: 'cheer' },
    ],
  },
  blank_out: {
    durationSec: 3.6,
    steps: [
      { atMs: 0, eyeVfx: 'spiral_eyes', expressions: [['surprised', 0.28]] },
      { atMs: 100, headVfx: 'vfx_question', headTilt: { x: 0.16, y: -0.05 }, gesture: 'think' },
    ],
  },
  flustered_intern: {
    durationSec: 3.2,
    steps: [
      { atMs: 0, expressions: [['blush', 0.95], ['surprised', 0.62]] },
      { atMs: 50, motion: 'trip_recover', gesture: 'flustered' },
    ],
  },
  off_duty_ritual: {
    durationSec: 3.4,
    steps: [
      { atMs: 0, outfitPreset: 'off_duty', expressions: [['relaxed', 0.75], ['happy', 0.35]] },
      { atMs: 180, motion: 'stretch', gesture: 'idle' },
    ],
  },
};

const LEGACY_MOOD_TOKEN_WEIGHTS: Readonly<Record<string, number>> = {
  happy: 0.78,
  angry: 0.75,
  sad: 0.68,
  relaxed: 0.72,
  surprised: 0.72,
  pout: 0.92,
  smirk: 0.85,
  blush: 0.85,
  neutral: 0.55,
};

const CUSTOM_MOOD_TOKEN_WEIGHT = 0.85;

/** Composite mood aliases expand into deterministic [channel, weight, ...] pairs. */
const MOOD_COMPOSITE_WEIGHTS: Readonly<Record<string, readonly (string | number)[]>> = {
  pout_blush: ['pout', 0.88, 'blush', 0.85],
  happy_bright: ['happy', 0.85],
  gentle_curious: ['relaxed', 0.45, 'surprised', 0.22],
  neutral_warm: ['neutral', 0.35, 'happy', 0.3, 'relaxed', 0.35],
};

export type ChoreographyDirectiveInput = VoiceDirectivePayload & Partial<StructuredDirectiveChannels>;

export interface ApplyDirectiveInput {
  readonly turnId: number;
  readonly source: 'filler' | 'llm';
  readonly priority: 1 | 2;
  readonly directive: ChoreographyDirectiveInput;
  readonly bodyState: VoiceBodyState;
  readonly guardFlags?: readonly string[];
}

export interface ApplyDirectiveResult {
  readonly accepted: boolean;
  readonly reason?: 'stale_turn' | 'lower_priority';
  readonly clientGuardFlags: readonly string[];
}

export function createInitialChoreographyFrameOutput(): ChoreographyFrameOutput {
  return {
    activeTurnId: 0,
    activePriority: 0,
    activeComboId: null,
    hasExpressionOverride: false,
    expressionOverrides: createZeroExpressionStateMap(),
    hasGazeOverride: false,
    gazeOverride: { mode: 'camera', x: 0, y: 0, z: 1 },
    gestureOverride: null,
    motionSlot: null,
    headVfx: null,
    eyeVfx: null,
    headRollRad: 0,
    headPitchOffsetRad: 0,
    badgeState: 'idle',
    badgeEmissiveIntensity: 0.72,
    outfitPreset: 'work',
    waitingForTts: false,
    isActive: false,
    anticipationActive: false,
    anticipationSegmentId: -1,
    anticipationLeadMs: 0,
    anticipationProgress: 0,
    anticipationGazeX: 0,
    anticipationGazeY: 0,
    anticipationHeadRollRad: 0,
    anticipationHeadPitchRad: 0,
    anticipationEarLiftRad: 0,
    anticipationFoley: null,
  };
}

function clearExpressionMapInPlace(map: ExpressionStateMap): void {
  for (let i = 0; i < EXPRESSION_CHANNELS.length; i++) {
    map[EXPRESSION_CHANNELS[i]!] = 0;
  }
}

function isHeadVfx(v?: string): v is HeadVfxChannel {
  return v === 'vfx_anger' || v === 'vfx_question' || v === 'vfx_bulb';
}

function isEyeVfx(v?: string): v is EyeVfxChannel {
  return v === 'star_eyes' || v === 'dark_eyes' || v === 'spiral_eyes';
}

function isEarToken(v?: string): v is EarDirectiveToken {
  return typeof v === 'string' && EAR_TOKEN_SET.has(v);
}

function isBeatMode(v?: string): v is CoSpeechBeatMode {
  return v === 'off' || v === 'subtle' || v === 'auto' || v === 'emphatic';
}

function isMotionSlot(v?: string): v is ChoreographyMotionSlot {
  return (
    v === 'idle' ||
    v === 'walk' ||
    v === 'sit_idle' ||
    v === 'wave' ||
    v === 'stretch' ||
    v === 'hands_on_hips' ||
    v === 'stage_perform' ||
    v === 'trip_recover' ||
    v === 'peek' ||
    v === 'thinking_chin' ||
    v === 'typing_desk' ||
    v === 'adjust_glasses' ||
    v === 'shy_fidget' ||
    v === 'cheer_jump' ||
    v === 'sleepy_nod' ||
    v === 'head_pat_happy' ||
    v === 'cheek_poke_shy' ||
    v === 'eureka_point' ||
    v === 'cat_ear_pose' ||
    v === 'look_away_shy' ||
    v === 'arms_cross_pout' ||
    v === 'facepalm_sigh' ||
    v === 'lean_forward_curious' ||
    v === 'nod_fast_twice' ||
    v === 'shoulder_shrug' ||
    v === 'cover_mouth_laugh' ||
    v === 'rub_eye_sleepy' ||
    v === 'head_tilt_confused' ||
    v === 'small_fist_pump' ||
    v === 'wave_dismissive' ||
    v === 'hand_on_chest' ||
    v === 'idle_relaxed_shift' ||
    v === 'sit_chin_rest' ||
    v === 'hair_tuck_shy' ||
    v === 'stretch_desk' ||
    v === 'drink_sip' ||
    v === 'sigh_relax' ||
    v === 'listen_head_tilt' ||
    v === 'read_note_nod' ||
    v === 'tilt_head_curious'
  );
}

/**
 * Structural view of the client-wide `TurnInterruptBus` (lives in `src/audio/`,
 * but `engine/` must never import from it). ChoreographyEngine only needs stale
 * checks plus interrupt/reset broadcasts.
 */
export interface ChoreographyTurnBus {
  isStale(turnId: number): boolean;
  subscribe(listener: (event: { minValidTurnId: number }) => void): () => void;
  subscribeReset(listener: (event: { activeTurnId: number }) => void): () => void;
}

/**
 * Pure TypeScript unified 3D choreography engine driving voice directive priority arbitration,
 * 5-channel `EmbodimentArbiter` locking/preemption, CreatorDrawer manual combo triggers,
 * silent-thinking fallback, and barge-in blend. Zero heap allocations inside `step()`.
 */
export class ChoreographyEngine {
  private activeTurnId = 0;
  private activePriority: 0 | 1 | 2 = 0;
  private activeSource: 'filler' | 'llm' | null = null;
  private turnBus: ChoreographyTurnBus | null = null;
  private unsubTurnBus: (() => void) | null = null;
  private unsubTurnReset: (() => void) | null = null;

  private readonly arbiter = new EmbodimentArbiter();
  private readonly embodimentOut: EmbodimentFrameOutput = createInitialEmbodimentFrameOutput();
  private lastKnownPosture: VoiceBodyPosture = 'stand';
  private lastKnownOutfit: VoiceBodyOutfit = 'work';

  private hasExpressionOverride = false;
  private pokeOwnsExpression = false;
  private pokeOwnsEar = false;
  private readonly expressionOverrides: ExpressionStateMap = createZeroExpressionStateMap();
  private hasGazeOverride = false;
  private readonly gazeOverride: GazeTarget = { mode: 'camera', x: 0, y: 0, z: 1 };
  private gestureOverride: AvatarGesture | null = null;
  private motionSlot: ChoreographyMotionSlot | null = null;
  private headVfx: HeadVfxChannel | null = null;
  private eyeVfx: EyeVfxChannel | null = null;
  private headRollRad = 0;
  private headPitchOffsetRad = 0;
  private directiveBadgeState: InternBadgeState = 'idle';
  private outfitPreset: VoiceBodyOutfit = 'work';

  private activeComboName: ChoreographyPresetId | null = null;
  private activeComboStepIdx = 0;
  private comboClockSec = 0;
  private comboRemainingSec = 0;
  private expressionTtlSec = 0;
  private gazeTtlSec = 0;
  private gestureTtlSec = 0;
  private headVfxTtlSec = 0;
  private eyeVfxTtlSec = 0;
  private earTtlSec = 0;
  private badgeTtlSec = 0;
  private outfitTtlSec = 0;
  private readonly clipDurationsSec = new Map<ChoreographyMotionSlot, number>();
  private waitingForTts = false;
  /**
   * Timeline-aligned emotion cues (Actor-Pipeline #31) keyed by segmentId for the
   * single live turn: queued on `voice.assistant.directive(segmentId)`, applied when
   * `VoiceAudioStitcher` reports that segment's audio actually started playing.
   */
  private cueTurnId = -1;
  private readonly pendingSegmentCues = new Map<number, ApplyDirectiveInput>();
  private readonly startedSegments = new Set<number>();
  private readonly durationTracker = new SegmentDurationTracker();
  private readonly durationStepScratch: SegmentStepOutput = {
    timeScale: 1,
    holdActive: false,
    shouldRelease: false,
  };
  private activeSegmentTimeScale = 1;
  private activeSegmentHold = false;
  private readonly mutexAdjacency = new Int32Array(EXPRESSION_MUTEX_CHANNELS.length);
  private anticipationActive = false;
  private anticipationSegmentId = -1;
  private anticipationLeadMs = 0;
  private anticipationRemainingSec = 0;
  private anticipationGazeX = 0;
  private anticipationGazeY = 0;
  private anticipationHeadRollRad = 0;
  private anticipationHeadPitchRad = 0;
  private anticipationEarLiftRad = 0;
  private anticipationFoley: 'breath_inhale' | null = null;

  constructor() {
    fillExpressionMutexAdjacency(this.mutexAdjacency);
  }

  /** Loads capabilities custom channel mutex adjacency into the fixed table once. */
  public configureExpressionCapabilities(capabilities: ExpressionCapabilitiesManifestLike): void {
    fillExpressionMutexAdjacency(this.mutexAdjacency, capabilities);
  }

  public getExpressionMutexAdjacency(): Int32Array {
    return this.mutexAdjacency;
  }

  private clearAnticipationState(): void {
    this.anticipationActive = false;
    this.anticipationSegmentId = -1;
    this.anticipationLeadMs = 0;
    this.anticipationRemainingSec = 0;
    this.anticipationGazeX = 0;
    this.anticipationGazeY = 0;
    this.anticipationHeadRollRad = 0;
    this.anticipationHeadPitchRad = 0;
    this.anticipationEarLiftRad = 0;
    this.anticipationFoley = null;
  }

  /** Clears all pending/started segment cues (interrupt, session reset, teardown). */
  private clearSegmentQueue(): void {
    this.cueTurnId = -1;
    this.pendingSegmentCues.clear();
    this.startedSegments.clear();
    this.durationTracker.reset();
    this.activeSegmentTimeScale = 1;
    this.activeSegmentHold = false;
    this.clearAnticipationState();
  }

  public getActiveSegmentTimeScale(): number {
    return this.activeSegmentTimeScale;
  }

  public isSegmentHoldActive(): boolean {
    return this.activeSegmentHold;
  }

  public getLastAlignmentSnapshot(): SegmentAlignmentSnapshot | null {
    return this.durationTracker.getLastCompletedSnapshot();
  }

  public getArbiter(): EmbodimentArbiter {
    return this.arbiter;
  }

  public getEmbodimentFrame(): Readonly<EmbodimentFrameOutput> {
    return this.embodimentOut;
  }

  public getEarDirective(): EarDirectiveToken | null {
    return this.arbiter.getEarDirective();
  }

  public getActiveAnticipationFoley(): 'breath_inhale' | null {
    return this.anticipationFoley;
  }

  public getBeatMode(): CoSpeechBeatMode {
    return this.arbiter.getBeatMode();
  }

  public setBaseActivity(clip: ChoreographyMotionSlot, posture: VoiceBodyPosture): void {
    this.lastKnownPosture = posture;
    this.arbiter.setBaseActivity(clip, posture);
    this.arbiter.step(0, posture, this.lastKnownOutfit, this.embodimentOut);
  }

  /**
   * Registers an observed `.vrma` clip duration so non-looping motion slots
   * respect the real clip length instead of being cut short prematurely.
   */
  public setClipDuration(clip: ChoreographyMotionSlot, durationSec: number): void {
    if (Number.isFinite(durationSec) && durationSec > 0) {
      this.clipDurationsSec.set(clip, durationSec);
    }
  }

  private resolveClipTtlSec(slot: ChoreographyMotionSlot, fallbackSec: number): number {
    const meta = MOTION_SLOT_METADATA[slot];
    const clipSec = this.clipDurationsSec.get(slot);
    if (!meta.loop && clipSec !== undefined && clipSec > 0) {
      return Math.max(meta.defaultTtlSec, clipSec);
    }
    return meta.defaultTtlSec > 0 ? meta.defaultTtlSec : fallbackSec;
  }

  public getActiveComboId(): ChoreographyPresetId | null {
    return this.activeComboName;
  }

  public stop(): void {
    this.clearDirectiveState();
    this.clearSegmentQueue();
    this.waitingForTts = false;
  }

  public notifyOneShotMotionFinished(): void {
    if (this.motionSlot) {
      this.arbiter.releaseClip(this.motionSlot, this.lastKnownPosture);
    }
    this.motionSlot = null;
  }

  public notifyChannelClipFinished(clip: ChoreographyMotionSlot, posture?: VoiceBodyPosture): void {
    const effPosture = posture ?? this.lastKnownPosture;
    this.arbiter.releaseClip(clip, effPosture);
    if (this.motionSlot === clip) {
      this.motionSlot = null;
    }
  }

  public getActiveTurnId(): number {
    return this.activeTurnId;
  }

  /**
   * Fires ~100ms before segment speech so 3D can pre-wake with a micro gaze/head-ear
   * anticipation and a micro inhale Foley cue. Strictly additive: never acquires,
   * releases, or preempts any skeletal channel lock from a prior unreleased segment.
   */
  public applySegmentAnticipation(
    turnId: number,
    segmentId: number,
    leadMsOrOptions:
      | number
      | {
          readonly leadMs?: number;
          readonly bodyState?: VoiceBodyState;
          readonly posture?: VoiceBodyPosture;
          readonly outfit?: VoiceBodyOutfit;
        } = 100,
  ): {
    readonly accepted: boolean;
    readonly segmentId: number;
    readonly leadMs: number;
    readonly foleyCue: 'breath_inhale';
    readonly gazeOffsetX: number;
    readonly gazeOffsetY: number;
    readonly headRollRad: number;
    readonly headPitchRad: number;
    readonly earLiftRad: number;
  } | null {
    const isStale = this.turnBus
      ? this.turnBus.isStale(turnId)
      : turnId < this.activeTurnId;
    if (isStale) return null;

    let leadMs = 100;
    if (typeof leadMsOrOptions === 'number') {
      leadMs = leadMsOrOptions;
    } else if (leadMsOrOptions && typeof leadMsOrOptions === 'object') {
      leadMs = leadMsOrOptions.leadMs ?? 100;
    }
    if (!Number.isFinite(leadMs) || leadMs < 0) leadMs = 100;
    leadMs = clamp(leadMs, 0, 300);

    const dir = segmentId % 2 === 0 ? 1 : -1;
    const cue = this.pendingSegmentCues.get(segmentId);
    const avoid = cue?.directive.gaze === 'avoid' || cue?.directive.mood === 'pout';
    this.anticipationActive = true;
    this.anticipationSegmentId = segmentId;
    this.anticipationLeadMs = Math.max(1, Math.round(leadMs));
    this.anticipationRemainingSec = Math.max(0.001, leadMs / 1000);
    this.anticipationGazeX = (avoid ? -0.055 : 0.055) * (avoid ? 1 : dir);
    this.anticipationGazeY = 0.018;
    this.anticipationHeadRollRad = 0.032 * dir;
    this.anticipationHeadPitchRad = -0.02;
    this.anticipationEarLiftRad = 0.075;
    this.anticipationFoley = 'breath_inhale';

    return {
      accepted: true,
      segmentId,
      leadMs: this.anticipationLeadMs,
      foleyCue: 'breath_inhale',
      gazeOffsetX: this.anticipationGazeX,
      gazeOffsetY: this.anticipationGazeY,
      headRollRad: this.anticipationHeadRollRad,
      headPitchRad: this.anticipationHeadPitchRad,
      earLiftRad: this.anticipationEarLiftRad,
    };
  }

  /**
   * Subscribes to the shared turn fence so barge-ins / session resets propagate
   * without per-subsystem glue callbacks. Returns a detach function.
   */
  public attachTurnBus(bus: ChoreographyTurnBus): () => void {
    this.detachTurnBus();
    this.turnBus = bus;
    this.unsubTurnBus = bus.subscribe((ev) => {
      this.activeTurnId = Math.max(this.activeTurnId, ev.minValidTurnId);
      this.clearDirectiveState();
      this.clearSegmentQueue();
      this.waitingForTts = false;
    });
    this.unsubTurnReset = bus.subscribeReset((ev) => {
      this.resetSessionTurn(ev.activeTurnId);
    });
    return () => this.detachTurnBus();
  }

  public detachTurnBus(): void {
    this.unsubTurnBus?.();
    this.unsubTurnBus = null;
    this.unsubTurnReset?.();
    this.unsubTurnReset = null;
    this.turnBus = null;
  }

  public getActivePriority(): 0 | 1 | 2 {
    return this.activePriority;
  }

  public getActiveSource(): 'filler' | 'llm' | null {
    return this.activeSource;
  }

  public getOutfitPreset(): VoiceBodyOutfit {
    return this.outfitPreset;
  }

  public setOutfitPreset(outfit: VoiceBodyOutfit): void {
    this.outfitPreset = outfit;
    this.lastKnownOutfit = outfit;
  }

  public setWaitingForTts(waiting: boolean): void {
    this.waitingForTts = waiting;
  }

  public resetSessionTurn(turnId: number): void {
    this.activeTurnId = Math.max(0, turnId);
    this.clearDirectiveState();
    this.clearSegmentQueue();
    this.waitingForTts = false;
  }

  private clearDirectiveState(): void {
    this.activePriority = 0;
    this.activeSource = null;
    this.pokeOwnsExpression = false;
    this.pokeOwnsEar = false;
    this.hasExpressionOverride = false;
    clearExpressionMapInPlace(this.expressionOverrides);
    this.hasGazeOverride = false;
    this.gazeOverride.mode = 'camera';
    this.gazeOverride.x = 0;
    this.gazeOverride.y = 0;
    this.gazeOverride.z = 1;
    this.gestureOverride = null;
    this.motionSlot = null;
    this.headVfx = null;
    this.eyeVfx = null;
    this.headRollRad = 0;
    this.headPitchOffsetRad = 0;
    this.directiveBadgeState = 'idle';
    this.activeComboName = null;
    this.activeComboStepIdx = 0;
    this.comboClockSec = 0;
    this.comboRemainingSec = 0;
    this.expressionTtlSec = 0;
    this.gazeTtlSec = 0;
    this.gestureTtlSec = 0;
    this.headVfxTtlSec = 0;
    this.eyeVfxTtlSec = 0;
    this.earTtlSec = 0;
    this.badgeTtlSec = 0;
    this.outfitTtlSec = 0;
    this.clearAnticipationState();
    this.arbiter.releaseAllOverrides(this.lastKnownPosture);
    this.arbiter.setBeatMode('auto');
    this.arbiter.step(0, this.lastKnownPosture, this.lastKnownOutfit, this.embodimentOut);
  }

  private acquireUpperSlot(
    slot: ChoreographyMotionSlot,
    turnId: number,
    owner: 'filler' | 'llm' | 'combo',
    priority: number,
    posture: VoiceBodyPosture,
    outfit: VoiceBodyOutfit,
    ttlSec: number,
    clientGuardFlags: string[],
  ): void {
    UPPER_CHANNELS_SCRATCH.length = 0;
    const meta = MOTION_SLOT_METADATA[slot];
    for (let i = 0; i < meta.channels.length; i++) {
      const ch = meta.channels[i]!;
      if (ch !== 'lowerBody') {
        UPPER_CHANNELS_SCRATCH.push(ch);
      }
    }
    if (UPPER_CHANNELS_SCRATCH.length === 0) {
      UPPER_CHANNELS_SCRATCH.push('torsoSpine', 'leftArm', 'rightArm');
    }
    const res = this.arbiter.acquire({
      clip: slot,
      channels: UPPER_CHANNELS_SCRATCH,
      owner,
      priority,
      turnId,
      posture,
      outfit,
      ttlSec,
    });
    for (const f of res.guardFlags) {
      if (!clientGuardFlags.includes(f)) clientGuardFlags.push(f);
    }
  }

  public applyDirective(input: ApplyDirectiveInput): ApplyDirectiveResult {
    const clientGuardFlags: string[] = [...(input.guardFlags ?? [])];

    if (this.turnBus ? this.turnBus.isStale(input.turnId) : input.turnId < this.activeTurnId) {
      clientGuardFlags.push('stale_turn_dropped');
      return { accepted: false, reason: 'stale_turn', clientGuardFlags };
    }

    const isNewTurn = input.turnId > this.activeTurnId;
    if (isNewTurn) {
      this.activeTurnId = input.turnId;
      this.activePriority = 0;
      this.activeSource = null;
    } else if (input.priority < this.activePriority) {
      clientGuardFlags.push('lower_priority_dropped');
      return { accepted: false, reason: 'lower_priority', clientGuardFlags };
    }

    // Priority >= current for this turn: channel-selective takeover so expression/cat-ear
    // updates never abort active full-body gestures/postures on unrelated channels.
    this.activePriority = input.priority;
    this.activeSource = input.source;
    this.clearAnticipationState();

    const d = input.directive;
    const rawMotion = isMotionSlot(d.motion) ? d.motion : undefined;
    const rawCombo =
      d.combo && d.combo in VOICE_COMBO_PRESETS ? (d.combo as ChoreographyPresetId) : undefined;
    let requestedMotion = rawMotion;
    let requestedCombo = rawCombo;

    const baseChannelTtl = d.quietListen ? QUIET_LISTEN_TTL_SEC : DEFAULT_CHANNEL_TTL_SEC;

    if (d.outfit) {
      this.outfitPreset = d.outfit;
      this.outfitTtlSec = baseChannelTtl;
    }

    const effectiveOutfit = d.outfit ?? input.bodyState.outfit;
    this.lastKnownPosture = input.bodyState.posture;
    this.lastKnownOutfit = effectiveOutfit;

    // Starting a new combo resets previous combo-scoped transient layers cleanly
    // without touching unrelated skeletal locks unless the combo's own steps preempt them.
    if (requestedCombo) {
      this.arbiter.releaseByOwner('combo', input.bodyState.posture);
      if (this.activeComboName !== null) {
        this.motionSlot = null;
      }
      this.hasExpressionOverride = false;
      clearExpressionMapInPlace(this.expressionOverrides);
      this.expressionTtlSec = 0;
      this.hasGazeOverride = false;
      this.gazeOverride.mode = 'camera';
      this.gazeOverride.x = 0;
      this.gazeOverride.y = 0;
      this.gazeOverride.z = 1;
      this.headRollRad = 0;
      this.headPitchOffsetRad = 0;
      this.gazeTtlSec = 0;
      this.gestureOverride = null;
      this.gestureTtlSec = 0;
      this.headVfx = null;
      this.headVfxTtlSec = 0;
      this.eyeVfx = null;
      this.eyeVfxTtlSec = 0;
      this.directiveBadgeState = 'idle';
      this.badgeTtlSec = 0;
    }

    // Apply mood + blush expression override selectively (faceUpper/faceLower stay protected)
    if (d.mood !== undefined || d.blush !== undefined || d.quietListen === true) {
      this.pokeOwnsExpression = false;
      if (d.mood !== undefined || d.quietListen === true) {
        this.hasExpressionOverride = false;
        clearExpressionMapInPlace(this.expressionOverrides);
      }
      if (d.mood) {
        this.applyMoodToken(d.mood);
      }
      if (d.blush) {
        this.hasExpressionOverride = true;
        this.expressionOverrides.blush = Math.max(this.expressionOverrides.blush, 0.85);
      }
      this.expressionTtlSec = baseChannelTtl;
    }

    if (isHeadVfx(d.vfx)) {
      this.headVfx = d.vfx;
      this.headVfxTtlSec = baseChannelTtl;
    }
    if (isEyeVfx(d.eye)) {
      for (let i = 0; i < CUSTOM_EYE_CHANNELS.length; i++) {
        this.expressionOverrides[CUSTOM_EYE_CHANNELS[i]!] = 0;
      }
      this.eyeVfx = d.eye;
      this.eyeVfxTtlSec = baseChannelTtl;
    } else if (typeof d.eye === 'string') {
      const customEye = this.resolveCustomEyeChannel(d.eye);
      if (customEye) {
        for (let i = 0; i < CUSTOM_EYE_CHANNELS.length; i++) {
          this.expressionOverrides[CUSTOM_EYE_CHANNELS[i]!] = 0;
        }
        this.hasExpressionOverride = true;
        this.eyeVfx = null;
        this.eyeVfxTtlSec = 0;
        this.pokeOwnsExpression = false;
        this.expressionOverrides[customEye] = 0.85;
        this.expressionTtlSec = baseChannelTtl;
      }
    }
    if (isEarToken(d.ear)) {
      this.pokeOwnsEar = false;
      this.arbiter.setEarDirective(d.ear);
      this.earTtlSec = baseChannelTtl;
    }
    if (isBeatMode(d.beat)) {
      this.arbiter.setBeatMode(d.beat);
    }

    // Gaze directives
    if (d.quietListen) {
      this.hasExpressionOverride = true;
      this.expressionOverrides.neutral = Math.max(this.expressionOverrides.neutral, 0.45);
      this.expressionOverrides.relaxed = Math.max(this.expressionOverrides.relaxed, 0.35);
      this.expressionTtlSec = baseChannelTtl;
      this.hasGazeOverride = true;
      this.gazeOverride.mode = 'camera';
      this.gazeOverride.x = 0;
      this.gazeOverride.y = 0.04;
      this.gazeOverride.z = 1;
      this.headRollRad = 0;
      this.headPitchOffsetRad = 0;
      this.gazeTtlSec = baseChannelTtl;
      this.gestureOverride = 'nod';
      this.gestureTtlSec = baseChannelTtl;
    } else if (d.gaze) {
      this.applyGazeToken(d.gaze);
      this.headRollRad = 0;
      this.headPitchOffsetRad = 0;
      this.gazeTtlSec = baseChannelTtl;
    }

    // Client-side posture & outfit safety mutexes (defense-in-depth)
    if (input.bodyState.posture === 'sit') {
      if (rawMotion && STANDING_ONLY_MOTIONS.has(rawMotion)) {
        requestedMotion = undefined;
        clientGuardFlags.push('client_sit_posture_mutex');
      }
      if (rawCombo && WORK_OUTFIT_ONLY_COMBOS.has(rawCombo)) {
        requestedCombo = undefined;
        if (!clientGuardFlags.includes('client_sit_posture_mutex')) {
          clientGuardFlags.push('client_sit_posture_mutex');
        }
      }
    }

    if (effectiveOutfit === 'off_duty') {
      if (rawMotion && WORK_OUTFIT_ONLY_MOTIONS.has(rawMotion)) {
        requestedMotion = undefined;
        clientGuardFlags.push('client_off_duty_mutex');
      }
      if (rawCombo && WORK_OUTFIT_ONLY_COMBOS.has(rawCombo)) {
        requestedCombo = undefined;
        if (!clientGuardFlags.includes('client_off_duty_mutex')) {
          clientGuardFlags.push('client_off_duty_mutex');
        }
      }
    }

    if (requestedMotion) {
      if (this.motionSlot && this.motionSlot !== requestedMotion) {
        this.arbiter.releaseClip(this.motionSlot, input.bodyState.posture);
      }
      this.motionSlot = requestedMotion;
      const res = this.arbiter.acquire({
        clip: requestedMotion,
        owner: input.source,
        priority: input.priority,
        turnId: input.turnId,
        posture: input.bodyState.posture,
        outfit: effectiveOutfit,
        ttlSec: this.resolveClipTtlSec(requestedMotion, baseChannelTtl),
      });
      for (const f of res.guardFlags) {
        if (!clientGuardFlags.includes(f)) clientGuardFlags.push(f);
      }
    }

    // Structured multi-channel directives (`lower`, `upper`, `leftArm`, `rightArm`)
    if (isMotionSlot(d.lower)) {
      const res = this.arbiter.acquire({
        clip: d.lower,
        channels: LOWER_ONLY_CHANNELS,
        owner: input.source,
        priority: input.priority,
        turnId: input.turnId,
        posture: input.bodyState.posture,
        outfit: effectiveOutfit,
        ttlSec: this.resolveClipTtlSec(d.lower, baseChannelTtl),
      });
      for (const f of res.guardFlags) {
        if (!clientGuardFlags.includes(f)) clientGuardFlags.push(f);
      }
    }

    if (isMotionSlot(d.upper)) {
      if (
        !(input.bodyState.posture === 'sit' && STANDING_ONLY_MOTIONS.has(d.upper)) &&
        !(effectiveOutfit === 'off_duty' && WORK_OUTFIT_ONLY_MOTIONS.has(d.upper))
      ) {
        this.acquireUpperSlot(
          d.upper,
          input.turnId,
          input.source,
          input.priority,
          input.bodyState.posture,
          effectiveOutfit,
          this.resolveClipTtlSec(d.upper, baseChannelTtl),
          clientGuardFlags,
        );
      } else {
        clientGuardFlags.push(
          effectiveOutfit === 'off_duty' && WORK_OUTFIT_ONLY_MOTIONS.has(d.upper)
            ? 'client_off_duty_mutex'
            : 'client_sit_posture_mutex',
        );
      }
    }

    if (isMotionSlot(d.leftArm)) {
      const res = this.arbiter.acquire({
        clip: d.leftArm,
        channels: LEFT_ARM_ONLY_CHANNELS,
        owner: input.source,
        priority: input.priority,
        turnId: input.turnId,
        posture: input.bodyState.posture,
        outfit: effectiveOutfit,
        ttlSec: this.resolveClipTtlSec(d.leftArm, baseChannelTtl),
      });
      for (const f of res.guardFlags) {
        if (!clientGuardFlags.includes(f)) clientGuardFlags.push(f);
      }
    }

    if (isMotionSlot(d.rightArm)) {
      const res = this.arbiter.acquire({
        clip: d.rightArm,
        channels: RIGHT_ARM_ONLY_CHANNELS,
        owner: input.source,
        priority: input.priority,
        turnId: input.turnId,
        posture: input.bodyState.posture,
        outfit: effectiveOutfit,
        ttlSec: this.resolveClipTtlSec(d.rightArm, baseChannelTtl),
      });
      for (const f of res.guardFlags) {
        if (!clientGuardFlags.includes(f)) clientGuardFlags.push(f);
      }
    }

    if (requestedCombo) {
      const preset = VOICE_COMBO_PRESETS[requestedCombo]!;
      this.activeComboName = requestedCombo;
      this.activeComboStepIdx = 0;
      this.comboClockSec = 0;
      this.comboRemainingSec = preset.durationSec;
      this.flushComboStepsUpTo(0, input.bodyState.posture, effectiveOutfit);
    }

    applyExpressionMutexInPlace(
      this.expressionOverrides,
      this.eyeVfx,
      this.headVfx,
      this.mutexAdjacency,
    );
    this.arbiter.step(0, input.bodyState.posture, effectiveOutfit, this.embodimentOut);
    return { accepted: true, clientGuardFlags };
  }

  private resolveCustomEyeChannel(raw: string): ExpressionChannel | null {
    const custom = resolveCustomExpressionChannel(raw);
    if (custom && (CUSTOM_EYE_CHANNELS as readonly string[]).includes(custom)) {
      return custom;
    }
    for (let i = 0; i < CUSTOM_EYE_CHANNELS.length; i++) {
      const eyeCh = CUSTOM_EYE_CHANNELS[i]!;
      if (eyeCh.toLowerCase() === raw.trim().toLowerCase()) return eyeCh;
    }
    return null;
  }

  private applyMoodToken(mood: string): void {
    const token = mood.trim().toLowerCase();
    if (!token) return;
    let applied = false;

    // Composite/alias mood tokens expand into deterministic channel weights.
    const composite = MOOD_COMPOSITE_WEIGHTS[token];
    if (composite) {
      for (let i = 0; i < composite.length; i += 2) {
        const ch = composite[i] as ExpressionChannel;
        this.expressionOverrides[ch] = composite[i + 1] as number;
      }
      applied = true;
    } else {
      const channel = resolveExpressionChannelToken(token);
      if (channel) {
        const weight =
          Object.hasOwn(LEGACY_MOOD_TOKEN_WEIGHTS, token)
            ? LEGACY_MOOD_TOKEN_WEIGHTS[token]!
            : CUSTOM_MOOD_TOKEN_WEIGHT;
        this.expressionOverrides[channel] = weight;
        applied = true;
      }
    }

    if (applied) {
      this.hasExpressionOverride = true;
    }
  }

  private applyGazeToken(gaze: string): void {
    const token = gaze.trim().toLowerCase();
    this.hasGazeOverride = true;
    if (token === 'avoid') {
      this.gazeOverride.mode = 'avoid';
      this.gazeOverride.x = 0.58;
      this.gazeOverride.y = 0.06;
      this.gazeOverride.z = 1;
    } else if (token === 'wander') {
      this.gazeOverride.mode = 'wander';
      this.gazeOverride.x = 0.25;
      this.gazeOverride.y = 0.1;
      this.gazeOverride.z = 1;
    } else {
      this.gazeOverride.mode = 'camera';
      this.gazeOverride.x = 0;
      this.gazeOverride.y = 0;
      this.gazeOverride.z = 1;
    }
  }

  private flushComboStepsUpTo(
    elapsedMs: number,
    posture: VoiceBodyPosture,
    outfit: VoiceBodyOutfit,
  ): void {
    if (!this.activeComboName) return;
    const preset = VOICE_COMBO_PRESETS[this.activeComboName];
    if (!preset) return;
    const remainingSec = Math.max(0.2, this.comboRemainingSec > 0 ? this.comboRemainingSec : preset.durationSec);

    while (this.activeComboStepIdx < preset.steps.length) {
      const step = preset.steps[this.activeComboStepIdx]!;
      if (step.atMs > elapsedMs) break;
      this.activeComboStepIdx += 1;

      if (step.gazeAversion) {
        this.hasGazeOverride = true;
        this.gazeOverride.mode = 'avoid';
        this.gazeOverride.x = step.gazeAversion.x;
        this.gazeOverride.y = step.gazeAversion.y;
        this.gazeOverride.z = 1;
        this.gazeTtlSec = remainingSec;
      }
      if (step.headTilt) {
        this.hasGazeOverride = true;
        this.gazeOverride.mode = 'point';
        this.gazeOverride.x = step.headTilt.x;
        this.gazeOverride.y = step.headTilt.y;
        this.gazeOverride.z = 1;
        this.headRollRad = step.headTilt.x;
        this.headPitchOffsetRad = step.headTilt.y;
        this.gazeTtlSec = remainingSec;
      }
      if (step.expressions) {
        this.pokeOwnsExpression = false;
        this.hasExpressionOverride = true;
        for (let i = 0; i < step.expressions.length; i++) {
          const pair = step.expressions[i]!;
          this.expressionOverrides[pair[0]] = clamp(pair[1], 0, 1);
        }
        this.expressionTtlSec = remainingSec;
      }
      if (step.motion) {
        if (!(posture === 'sit' && STANDING_ONLY_MOTIONS.has(step.motion))) {
          this.motionSlot = step.motion;
          this.arbiter.acquire({
            clip: step.motion,
            owner: 'combo',
            priority: Math.max(this.activePriority, MOTION_SLOT_METADATA[step.motion].priority),
            turnId: this.activeTurnId,
            posture,
            outfit: step.outfitPreset ?? outfit,
            ttlSec: remainingSec,
          });
        }
      }
      if (step.gesture) {
        this.gestureOverride = step.gesture;
        this.gestureTtlSec = remainingSec;
      }
      if (step.headVfx) {
        this.headVfx = step.headVfx;
        this.headVfxTtlSec = remainingSec;
      }
      if (step.eyeVfx) {
        this.eyeVfx = step.eyeVfx;
        this.eyeVfxTtlSec = remainingSec;
      }
      if (step.badgeState) {
        this.directiveBadgeState = step.badgeState;
        this.badgeTtlSec = remainingSec;
      }
      if (step.outfitPreset) {
        this.outfitPreset = step.outfitPreset;
        this.outfitTtlSec = remainingSec;
      }
    }
  }

  /**
   * Lightweight consumption of Wave 2 #75 `voice.ready` `somaticPriming` entry hint.
   * Sets non-blocking initial expression/gaze/ear priming without preempting active motions.
   */
  public applySomaticPriming(
    priming: PreVerbalSomaticPriming | null | undefined,
    bodyState: VoiceBodyState,
    turnId = this.activeTurnId,
  ): ApplyDirectiveResult | null {
    if (!priming) return null;
    this.arbiter.notifySomaticPriming(priming);

    const directive: ChoreographyDirectiveInput = {};
    switch (priming.openingPostureHint) {
      case 'pout_avoid':
        directive.mood = 'pout';
        directive.gaze = 'avoid';
        directive.ear = 'airplane';
        break;
      case 'warm_lean':
        directive.mood = 'happy';
        directive.gaze = 'camera';
        directive.ear = 'happy_flick';
        break;
      case 'attentive':
        directive.mood = 'neutral';
        directive.gaze = 'camera';
        directive.ear = 'perk';
        break;
      case 'relaxed':
      default:
        directive.mood = 'relaxed';
        directive.gaze = 'camera';
        directive.ear = 'neutral';
        break;
    }
    const exprHint = priming.openingExpressionHint.trim().toLowerCase();
    const isCompositeMood =
      Object.hasOwn(MOOD_COMPOSITE_WEIGHTS, exprHint) ||
      (Object.hasOwn(LEGACY_MOOD_TOKEN_WEIGHTS, exprHint) && exprHint !== 'neutral');
    if (
      isCompositeMood ||
      exprHint === 'neutral' ||
      resolveExpressionChannelToken(exprHint) !== undefined
    ) {
      directive.mood = exprHint;
      if (exprHint === 'pout_blush' || exprHint === 'blush') {
        directive.blush = true;
      }
    }

    const result = this.applyDirective({
      turnId,
      source: 'filler',
      priority: 1,
      directive,
      bodyState,
    });
    if (result.accepted && exprHint === 'gentle_curious') {
      this.hasGazeOverride = true;
      this.headRollRad = 0.11;
      this.headPitchOffsetRad = -0.04;
    }
    return result;
  }

  public triggerPokeReaction(zone: PokeZone, bodyState: VoiceBodyState): void {
    this.lastKnownPosture = bodyState.posture;
    this.lastKnownOutfit = bodyState.outfit;
    const clip: ChoreographyMotionSlot = zone === 'head' ? 'head_pat_happy' : 'cheek_poke_shy';
    const meta = MOTION_SLOT_METADATA[clip];
    const ttlSec = this.resolveClipTtlSec(clip, meta.defaultTtlSec);
    // Replace only the channels granted to the tap. Releasing the previous clip
    // wholesale would also drop its lower-body or non-interruptible locks.
    const acquired = this.arbiter.acquire({
      clip,
      owner: 'user_override',
      priority: meta.priority,
      turnId: this.activeTurnId,
      posture: bodyState.posture,
      outfit: bodyState.outfit,
      ttlSec,
    });
    if (acquired.blockedChannels.length > 0) {
      // Animate the free channels while the protected action keeps its primary
      // motion, expression and ears.
      this.arbiter.step(0, bodyState.posture, bodyState.outfit, this.embodimentOut);
      return;
    }
    this.motionSlot = clip;
    if (!this.hasExpressionOverride || this.activePriority <= 1 || this.pokeOwnsExpression) {
      this.pokeOwnsExpression = true;
      this.hasExpressionOverride = true;
      clearExpressionMapInPlace(this.expressionOverrides);
      if (zone === 'head') {
        this.expressionOverrides.happy = 0.62;
        this.expressionOverrides.relaxed = 0.35;
        this.expressionOverrides.blush = 0.45;
      } else {
        this.expressionOverrides.surprised = 0.35;
        this.expressionOverrides.blush = 0.72;
      }
      this.expressionTtlSec = Math.min(ttlSec, 2.4);
    }
    if (!this.arbiter.getEarDirective() || this.activePriority <= 1 || this.pokeOwnsEar) {
      this.pokeOwnsEar = true;
      this.arbiter.setEarDirective(zone === 'head' ? 'happy_flick' : 'airplane');
      this.earTtlSec = Math.min(ttlSec, 2.2);
    }
    this.arbiter.step(0, bodyState.posture, bodyState.outfit, this.embodimentOut);
  }

  /**
   * Immediately increments `turnId`, clears active directives/VFX/combos/waiting state,
   * and lets `EmbodimentArbiter` / `Inertializer` / `VrmAvatar` smoothly return to `idle` / `sit_idle`.
   */
  public onBargeIn(nextTurnId?: number): number {
    this.activeTurnId = Math.max(this.activeTurnId + 1, nextTurnId ?? this.activeTurnId + 1);
    this.clearDirectiveState();
    this.clearSegmentQueue();
    this.waitingForTts = false;
    return this.activeTurnId;
  }

  /**
   * Queues a timeline-aligned directive for `(input.turnId, segmentId)` (#31).
   * If that segment's audio has already started playing, applies immediately so a
   * cue arriving after its boundary is never dropped.
   */
  public queueDirectiveForSegment(
    input: ApplyDirectiveInput,
    segmentId: number,
  ): ApplyDirectiveResult {
    const clientGuardFlags: string[] = [...(input.guardFlags ?? [])];
    const isStale = this.turnBus
      ? this.turnBus.isStale(input.turnId)
      : input.turnId < this.activeTurnId;
    if (isStale) {
      clientGuardFlags.push('stale_turn_dropped');
      return { accepted: false, reason: 'stale_turn', clientGuardFlags };
    }

    if (input.turnId !== this.cueTurnId) {
      this.clearSegmentQueue();
      this.cueTurnId = input.turnId;
    }

    if (this.startedSegments.has(segmentId)) {
      return this.applyDirective(input);
    }

    const existing = this.pendingSegmentCues.get(segmentId);
    if (!existing || input.priority >= existing.priority) {
      this.pendingSegmentCues.set(segmentId, input);
    }
    clientGuardFlags.push('segment_cue_queued');
    return { accepted: true, clientGuardFlags };
  }

  /**
   * Invoked by the playback clock (VoiceAudioStitcher) when audio for
   * `(turnId, segmentId)` actually reaches the speaker. Applies a queued cue for
   * that segment if one exists; marks the segment started either way so a cue that
   * arrives late still applies immediately.
   */
  public onSegmentStart(
    turnId: number,
    segmentId: number,
    timing?: {
      readonly estDurationMs?: number;
      readonly actualDurationMs?: number | null;
      readonly clipDurationMs?: number;
    },
  ): ApplyDirectiveResult | null {
    const isStale = this.turnBus
      ? this.turnBus.isStale(turnId)
      : turnId < this.activeTurnId;
    if (isStale) return null;

    this.clearAnticipationState();
    if (turnId !== this.cueTurnId) {
      this.clearSegmentQueue();
      this.cueTurnId = turnId;
    }
    this.startedSegments.add(segmentId);

    const cue = this.pendingSegmentCues.get(segmentId);
    if (!cue) return null;
    this.pendingSegmentCues.delete(segmentId);
    const result = this.applyDirective(cue);
    if (result.accepted) {
      const clipInfo = this.resolveSegmentClipInfo(cue, timing?.clipDurationMs);
      const estDurationMs =
        timing?.estDurationMs ??
        timing?.actualDurationMs ??
        clipInfo.clipDurationMs ??
        0;
      const plan = this.durationTracker.startSegment({
        turnId,
        segmentId,
        estDurationMs,
        actualDurationMs: timing?.actualDurationMs ?? null,
        clipDurationMs: clipInfo.clipDurationMs,
        isLoop: clipInfo.isLoop,
        fitPolicy: cue.directive.fitPolicy ?? 'auto',
      });
      this.activeSegmentTimeScale = plan.timeScale;
      this.activeSegmentHold = plan.holdActive;
    }
    return result;
  }

  /**
   * Resolves the real loaded VRMA clip duration and loop metadata for a segment's
   * motion channel without hardcoded fallback constants.
   */
  private resolveSegmentClipInfo(
    cue: ApplyDirectiveInput,
    explicitClipDurationMs?: number,
  ): { readonly clipDurationMs?: number; readonly isLoop: boolean } {
    const explicitMs =
      typeof explicitClipDurationMs === 'number' &&
      Number.isFinite(explicitClipDurationMs) &&
      explicitClipDurationMs > 0
        ? Math.round(explicitClipDurationMs)
        : undefined;

    let primarySlot: ChoreographyMotionSlot | null = null;
    const direct = cue.directive.motion;
    if (direct && isMotionSlot(direct)) {
      primarySlot = direct;
    } else {
      const channelCandidates: readonly string[] = [
        ...(cue.directive.lower ? [cue.directive.lower] : []),
        ...(cue.directive.upper ? [cue.directive.upper] : []),
        ...(cue.directive.leftArm ? [cue.directive.leftArm] : []),
        ...(cue.directive.rightArm ? [cue.directive.rightArm] : []),
      ];
      for (let i = 0; i < channelCandidates.length; i++) {
        const candidate = channelCandidates[i]!;
        if (isMotionSlot(candidate)) {
          primarySlot = candidate;
          break;
        }
      }
      if (!primarySlot && this.motionSlot) {
        primarySlot = this.motionSlot;
      }
    }

    const isLoop = primarySlot ? MOTION_SLOT_METADATA[primarySlot].loop : false;
    if (explicitMs !== undefined) {
      return { clipDurationMs: explicitMs, isLoop };
    }
    if (primarySlot) {
      const sec = this.clipDurationsSec.get(primarySlot);
      if (sec !== undefined && sec > 0) {
        return { clipDurationMs: Math.round(sec * 1000), isLoop };
      }
    }
    return { isLoop };
  }

  public onSegmentTimingUpdate(
    turnId: number,
    segmentId: number,
    actualDurationMs: number,
  ): void {
    const plan = this.durationTracker.updateActualDuration(turnId, segmentId, actualDurationMs);
    if (plan) {
      this.activeSegmentTimeScale = plan.timeScale;
      this.activeSegmentHold = plan.holdActive;
    }
  }

  public onSegmentEnd(turnId: number, segmentId: number): SegmentAlignmentSnapshot | null {
    const snap = this.durationTracker.finishSegment(turnId, segmentId);
    if (snap) {
      this.activeSegmentTimeScale = 1;
      this.activeSegmentHold = false;
      if (this.gestureTtlSec > 0.18) {
        this.gestureTtlSec = 0.18;
      }
    }
    return snap;
  }

  public getPendingSegmentCueCount(): number {
    return this.pendingSegmentCues.size;
  }

  public step(
    rawDtSec: number,
    elapsedSec: number,
    posture: VoiceBodyPosture,
    baseOutfit: VoiceBodyOutfit,
    out: ChoreographyFrameOutput,
  ): void {
    const dt = clampDt(rawDtSec);
    this.lastKnownPosture = posture;
    if (dt > 0 && this.outfitTtlSec > 0) {
      this.outfitTtlSec = Math.max(0, this.outfitTtlSec - dt);
    }
    if (dt > 0 && this.anticipationActive) {
      this.anticipationRemainingSec = Math.max(0, this.anticipationRemainingSec - dt);
      if (this.anticipationRemainingSec <= 0) {
        this.clearAnticipationState();
      }
    }
    const effectiveOutfit = this.outfitTtlSec > 0 ? this.outfitPreset : baseOutfit;
    this.lastKnownOutfit = effectiveOutfit;

    if (dt > 0) {
      const alignStep = this.durationTracker.stepInto(dt, this.durationStepScratch);
      this.activeSegmentTimeScale = alignStep.timeScale;
      this.activeSegmentHold = alignStep.holdActive;
      if (alignStep.shouldRelease && this.gestureTtlSec > 0.28) {
        this.gestureTtlSec = 0.28;
      }
      if (this.activeComboName && this.comboRemainingSec > 0) {
        this.comboClockSec += dt;
        this.flushComboStepsUpTo(this.comboClockSec * 1000, posture, effectiveOutfit);
        this.comboRemainingSec = Math.max(0, this.comboRemainingSec - dt);
        if (this.comboRemainingSec === 0) {
          this.activeComboName = null;
          this.activeComboStepIdx = 0;
          this.comboClockSec = 0;
        }
      }
      if (this.expressionTtlSec > 0) {
        this.expressionTtlSec = Math.max(0, this.expressionTtlSec - dt);
        if (this.expressionTtlSec === 0) {
          this.hasExpressionOverride = false;
          clearExpressionMapInPlace(this.expressionOverrides);
        }
      }
      if (this.gazeTtlSec > 0) {
        this.gazeTtlSec = Math.max(0, this.gazeTtlSec - dt);
        if (this.gazeTtlSec === 0) {
          this.hasGazeOverride = false;
          this.gazeOverride.mode = 'camera';
          this.gazeOverride.x = 0;
          this.gazeOverride.y = 0;
          this.gazeOverride.z = 1;
          this.headRollRad = 0;
          this.headPitchOffsetRad = 0;
        }
      }
      if (this.gestureTtlSec > 0) {
        this.gestureTtlSec = Math.max(0, this.gestureTtlSec - dt);
        if (this.gestureTtlSec === 0) {
          this.gestureOverride = null;
        }
      }
      if (this.headVfxTtlSec > 0) {
        this.headVfxTtlSec = Math.max(0, this.headVfxTtlSec - dt);
        if (this.headVfxTtlSec === 0) {
          this.headVfx = null;
        }
      }
      if (this.eyeVfxTtlSec > 0) {
        this.eyeVfxTtlSec = Math.max(0, this.eyeVfxTtlSec - dt);
        if (this.eyeVfxTtlSec === 0) {
          this.eyeVfx = null;
        }
      }
      if (this.earTtlSec > 0) {
        this.earTtlSec = Math.max(0, this.earTtlSec - dt);
        if (this.earTtlSec === 0) {
          this.arbiter.setEarDirective(null);
        }
      }
      if (this.badgeTtlSec > 0) {
        this.badgeTtlSec = Math.max(0, this.badgeTtlSec - dt);
        if (this.badgeTtlSec === 0) {
          this.directiveBadgeState = 'idle';
        }
      }
    }

    // Enforce posture safety even if avatar transitions into `sit` mid-turn
    if (posture === 'sit' && this.motionSlot && STANDING_ONLY_MOTIONS.has(this.motionSlot)) {
      this.motionSlot = null;
    }

    this.arbiter.step(dt, posture, effectiveOutfit, this.embodimentOut);

    // Clear motionSlot only once all of its arbiter channel locks have expired or been preempted
    if (this.motionSlot !== null) {
      let motionStillLocked = false;
      for (let i = 0; i < SKELETAL_CHANNELS.length; i++) {
        const view = this.embodimentOut.channels[SKELETAL_CHANNELS[i]!];
        if (view.isExplicitLock && view.clip === this.motionSlot) {
          motionStillLocked = true;
          break;
        }
      }
      if (!motionStillLocked) {
        this.motionSlot = null;
      }
    }

    out.activeTurnId = this.activeTurnId;
    out.activePriority = this.activePriority;
    out.activeComboId = this.activeComboName;
    out.hasExpressionOverride = this.hasExpressionOverride;
    const dst = out.expressionOverrides;
    const src = this.expressionOverrides;
    for (let i = 0; i < EXPRESSION_CHANNELS.length; i++) {
      const ch = EXPRESSION_CHANNELS[i]!;
      dst[ch] = src[ch];
    }

    out.anticipationActive = this.anticipationActive;
    out.anticipationSegmentId = this.anticipationSegmentId;
    out.anticipationLeadMs = this.anticipationLeadMs;
    out.anticipationProgress = this.anticipationActive && this.anticipationLeadMs > 0
      ? clamp((this.anticipationRemainingSec * 1000) / this.anticipationLeadMs, 0, 1)
      : 0;
    out.anticipationGazeX = this.anticipationActive ? this.anticipationGazeX : 0;
    out.anticipationGazeY = this.anticipationActive ? this.anticipationGazeY : 0;
    out.anticipationHeadRollRad = this.anticipationActive ? this.anticipationHeadRollRad : 0;
    out.anticipationHeadPitchRad = this.anticipationActive ? this.anticipationHeadPitchRad : 0;
    out.anticipationEarLiftRad = this.anticipationActive ? this.anticipationEarLiftRad : 0;
    out.anticipationFoley = this.anticipationActive ? this.anticipationFoley : null;

    out.gestureOverride = this.gestureOverride;
    out.motionSlot = this.motionSlot;
    out.headVfx = this.headVfx;
    out.eyeVfx = this.eyeVfx;
    out.headRollRad = this.headRollRad;
    out.headPitchOffsetRad = this.headPitchOffsetRad;
    out.outfitPreset = effectiveOutfit;
    out.waitingForTts = this.waitingForTts;

    if (this.waitingForTts) {
      out.badgeState = 'thinking';
      out.badgeEmissiveIntensity = 0.92 + 0.48 * Math.sin(elapsedSec * 4.2);
      if (!this.hasGazeOverride) {
        out.hasGazeOverride = true;
        out.gazeOverride.mode = 'wander';
        out.gazeOverride.x = clamp(Math.sin(elapsedSec * 0.9) * 0.24, -1, 1);
        out.gazeOverride.y = clamp(Math.cos(elapsedSec * 0.7) * 0.08, -1, 1);
        out.gazeOverride.z = 1;
      } else {
        out.hasGazeOverride = true;
        out.gazeOverride.mode = this.gazeOverride.mode;
        out.gazeOverride.x = this.gazeOverride.x;
        out.gazeOverride.y = this.gazeOverride.y;
        out.gazeOverride.z = this.gazeOverride.z;
      }
    } else {
      out.badgeState = this.directiveBadgeState;
      out.badgeEmissiveIntensity =
        this.directiveBadgeState === 'alert' || this.directiveBadgeState === 'eureka'
          ? 1.45
          : this.directiveBadgeState === 'thinking'
            ? 0.92 + 0.48 * Math.sin(elapsedSec * 4.2)
            : 0.72;
      out.hasGazeOverride = this.hasGazeOverride;
      out.gazeOverride.mode = this.gazeOverride.mode;
      out.gazeOverride.x = this.gazeOverride.x;
      out.gazeOverride.y = this.gazeOverride.y;
      out.gazeOverride.z = this.gazeOverride.z;
    }

    out.isActive =
      this.waitingForTts ||
      this.anticipationActive ||
      this.activeComboName !== null ||
      this.hasExpressionOverride ||
      this.hasGazeOverride ||
      this.gestureOverride !== null ||
      this.headVfx !== null ||
      this.eyeVfx !== null ||
      this.motionSlot !== null ||
      this.arbiter.getEarDirective() !== null ||
      this.embodimentOut.anyExplicitLockActive;
  }
}
