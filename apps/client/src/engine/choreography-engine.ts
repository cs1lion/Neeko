import type {
  AvatarGesture,
  GazeTarget,
  VoiceBodyOutfit,
  VoiceBodyPosture,
  VoiceBodyState,
  VoiceDirectivePayload,
} from '@neeko/protocol';
import { createZeroExpressionStateMap } from './expression-mapper.js';
import { clamp, clampDt } from './math.js';
import {
  EXPRESSION_CHANNELS,
  type BaseMotionSlot,
  type ChoreographyBadgePulseMode,
  type ChoreographyFrameOutput,
  type ChoreographyMotionSlot,
  type ChoreographyOutfitPreset,
  type ChoreographyPresetId,
  type ExpressionChannel,
  type ExpressionStateMap,
  type EyeVfxChannel,
  type HeadVfxChannel,
  type InternBadgeState,
  type VfxEyeExpression,
  type VfxHeadExpression,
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

export interface PresetChoreographyFrameOutput {
  activeId: ChoreographyPresetId | null;
  elapsedSec: number;
  active: boolean;
  readonly expressions: ExpressionStateMap;
  vfxEye: VfxEyeExpression | null;
  vfxHead: VfxHeadExpression | null;
  motionSlot: BaseMotionSlot | null;
  gazeAversionX: number;
  gazeAversionY: number;
  headRollRad: number;
  headPitchOffsetRad: number;
  badgePulseMode: ChoreographyBadgePulseMode;
  pendingOutfitPreset: ChoreographyOutfitPreset | null;
}

const PRESET_DURATIONS: Record<ChoreographyPresetId, number> = {
  tsundere_retort: 3.8,
  eureka_flash: 4.2,
  blank_out: 3.6,
  flustered_intern: 3.2,
  off_duty_ritual: 3.4,
};

interface ComboStepSpec {
  readonly atMs: number;
  readonly gazeAversion?: { readonly x: number; readonly y: number };
  readonly headTilt?: { readonly x: number; readonly y: number };
  readonly expressions?: Partial<Record<ExpressionChannel, number>>;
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

const STANDING_ONLY_MOTIONS = new Set<ChoreographyMotionSlot>(['walk', 'trip_recover']);
const WORK_OUTFIT_ONLY_MOTIONS = new Set<ChoreographyMotionSlot>(['trip_recover']);
const WORK_OUTFIT_ONLY_COMBOS = new Set<string>(['flustered_intern']);

const VOICE_COMBO_PRESETS: Readonly<Record<string, ComboPresetSpec>> = {
  tsundere_retort: {
    durationSec: 3.8,
    steps: [
      { atMs: 0, gazeAversion: { x: 0.62, y: 0.08 } },
      { atMs: 80, expressions: { pout: 1.0, blush: 0.9 } },
      { atMs: 150, motion: 'hands_on_hips', headVfx: 'vfx_anger', gesture: 'shrug' },
    ],
  },
  eureka_flash: {
    durationSec: 4.2,
    steps: [
      { atMs: 0, eyeVfx: 'star_eyes', expressions: { happy: 0.65 } },
      { atMs: 80, headVfx: 'vfx_bulb', badgeState: 'eureka' },
      { atMs: 150, motion: 'wave', gesture: 'cheer' },
    ],
  },
  blank_out: {
    durationSec: 3.6,
    steps: [
      { atMs: 0, eyeVfx: 'spiral_eyes', expressions: { surprised: 0.28 } },
      { atMs: 100, headVfx: 'vfx_question', headTilt: { x: 0.16, y: -0.05 }, gesture: 'think' },
    ],
  },
  flustered_intern: {
    durationSec: 3.2,
    steps: [
      { atMs: 0, expressions: { blush: 0.95, surprised: 0.62 } },
      { atMs: 50, motion: 'trip_recover', gesture: 'flustered' },
    ],
  },
  off_duty_ritual: {
    durationSec: 3.4,
    steps: [
      { atMs: 0, outfitPreset: 'off_duty', expressions: { relaxed: 0.75, happy: 0.35 } },
      { atMs: 180, motion: 'stretch', gesture: 'idle' },
    ],
  },
};

export interface ApplyDirectiveInput {
  readonly turnId: number;
  readonly source: 'filler' | 'llm';
  readonly priority: 1 | 2;
  readonly directive: VoiceDirectivePayload;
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
    hasExpressionOverride: false,
    expressionOverrides: createZeroExpressionStateMap(),
    hasGazeOverride: false,
    gazeOverride: { mode: 'camera', x: 0, y: 0, z: 1 },
    gestureOverride: null,
    motionSlot: null,
    headVfx: null,
    eyeVfx: null,
    badgeState: 'idle',
    badgeEmissiveIntensity: 0.72,
    outfitPreset: 'work',
    waitingForTts: false,
    isActive: false,
  };
}

function clearExpressionMapInPlace(map: ExpressionStateMap): void {
  map.happy = 0;
  map.angry = 0;
  map.sad = 0;
  map.relaxed = 0;
  map.surprised = 0;
  map.neutral = 0;
  map.blink = 0;
  map.blinkLeft = 0;
  map.blinkRight = 0;
  map.blush = 0;
  map.pout = 0;
  map.smirk = 0;
}

function isHeadVfx(v?: string): v is HeadVfxChannel {
  return v === 'vfx_anger' || v === 'vfx_question' || v === 'vfx_bulb';
}

function isEyeVfx(v?: string): v is EyeVfxChannel {
  return v === 'star_eyes' || v === 'dark_eyes' || v === 'spiral_eyes';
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
    v === 'peek'
  );
}

/**
 * Pure TypeScript 3D choreography engine supporting both:
 * 1) CreatorDrawer manual preset timelines (`trigger()` / `step(dt)` -> `frame`), and
 * 2) Stage 5A voice directive priority arbitration, silent-thinking fallback, and barge-in blend
 *    (`applyDirective()` / `step(dt, elapsedSec, posture, baseOutfit, out)`).
 * Zero heap allocations inside `step()`.
 */
export class ChoreographyEngine {
  // --- CreatorDrawer preset timeline state ---
  public readonly frame: PresetChoreographyFrameOutput = {
    activeId: null,
    elapsedSec: 0,
    active: false,
    expressions: createZeroExpressionStateMap(),
    vfxEye: null,
    vfxHead: null,
    motionSlot: null,
    gazeAversionX: 0,
    gazeAversionY: 0,
    headRollRad: 0,
    headPitchOffsetRad: 0,
    badgePulseMode: 'none',
    pendingOutfitPreset: null,
  };

  private outfitCueFired = false;
  private oneShotMotionFinished = false;

  // --- Stage 5A voice directive arbitration state ---
  private activeTurnId = 0;
  private activePriority: 0 | 1 | 2 = 0;
  private activeSource: 'filler' | 'llm' | null = null;

  private hasExpressionOverride = false;
  private readonly expressionOverrides: ExpressionStateMap = createZeroExpressionStateMap();
  private hasGazeOverride = false;
  private readonly gazeOverride: GazeTarget = { mode: 'camera', x: 0, y: 0, z: 1 };
  private gestureOverride: AvatarGesture | null = null;
  private motionSlot: ChoreographyMotionSlot | null = null;
  private headVfx: HeadVfxChannel | null = null;
  private eyeVfx: EyeVfxChannel | null = null;
  private directiveBadgeState: InternBadgeState = 'idle';
  private outfitPreset: VoiceBodyOutfit = 'work';

  private activeComboName: string | null = null;
  private activeComboStepIdx = 0;
  private comboClockSec = 0;
  private ttlRemainingSec = 0;
  private waitingForTts = false;

  // =========================================================================
  // CreatorDrawer Preset Timeline API
  // =========================================================================

  public trigger(id: ChoreographyPresetId): void {
    this.clearPresetExpressions();
    this.frame.activeId = id;
    this.frame.elapsedSec = 0;
    this.frame.active = true;
    this.frame.vfxEye = null;
    this.frame.vfxHead = null;
    this.frame.motionSlot = null;
    this.frame.gazeAversionX = 0;
    this.frame.gazeAversionY = 0;
    this.frame.headRollRad = 0;
    this.frame.headPitchOffsetRad = 0;
    this.frame.badgePulseMode = 'none';
    this.frame.pendingOutfitPreset = null;
    this.outfitCueFired = false;
    this.oneShotMotionFinished = false;
    // Immediately evaluate t=0ms cues
    this.evaluatePresetTimeline(0);
  }

  public stop(): void {
    this.clearPresetExpressions();
    this.frame.activeId = null;
    this.frame.elapsedSec = 0;
    this.frame.active = false;
    this.frame.vfxEye = null;
    this.frame.vfxHead = null;
    this.frame.motionSlot = null;
    this.frame.gazeAversionX = 0;
    this.frame.gazeAversionY = 0;
    this.frame.headRollRad = 0;
    this.frame.headPitchOffsetRad = 0;
    this.frame.badgePulseMode = 'none';
    this.frame.pendingOutfitPreset = null;
    this.outfitCueFired = false;
    this.oneShotMotionFinished = false;
  }

  public isActive(): boolean {
    return this.frame.active;
  }

  public getActiveId(): ChoreographyPresetId | null {
    return this.frame.activeId;
  }

  public consumePendingOutfitPreset(): ChoreographyOutfitPreset | null {
    const preset = this.frame.pendingOutfitPreset;
    this.frame.pendingOutfitPreset = null;
    return preset;
  }

  public notifyOneShotMotionFinished(): void {
    this.oneShotMotionFinished = true;
    if (this.frame.active) {
      this.frame.motionSlot = null;
    }
  }

  private clearPresetExpressions(): void {
    for (let i = 0; i < EXPRESSION_CHANNELS.length; i++) {
      this.frame.expressions[EXPRESSION_CHANNELS[i]!] = 0;
    }
  }

  private stepPresetTimeline(rawDtSec: number): PresetChoreographyFrameOutput {
    if (!this.frame.active || !this.frame.activeId) {
      return this.frame;
    }

    const dt = clampDt(rawDtSec);
    this.frame.elapsedSec += dt;

    const duration = PRESET_DURATIONS[this.frame.activeId];
    if (this.frame.elapsedSec >= duration) {
      this.stop();
      return this.frame;
    }

    this.evaluatePresetTimeline(this.frame.elapsedSec * 1000);
    return this.frame;
  }

  private evaluatePresetTimeline(elapsedMs: number): void {
    const id = this.frame.activeId;
    if (!id) return;

    this.clearPresetExpressions();
    this.frame.vfxEye = null;
    this.frame.vfxHead = null;
    this.frame.motionSlot = null;
    this.frame.gazeAversionX = 0;
    this.frame.gazeAversionY = 0;
    this.frame.headRollRad = 0;
    this.frame.headPitchOffsetRad = 0;
    this.frame.badgePulseMode = 'none';

    switch (id) {
      case 'tsundere_retort': {
        // 0ms slight eye aversion
        this.frame.gazeAversionX = 0.62;
        this.frame.gazeAversionY = 0.08;
        // 80ms pout & blush
        if (elapsedMs >= 80) {
          this.frame.expressions.pout = 1;
          this.frame.expressions.blush = 0.9;
        }
        // 150ms hands_on_hips + vfx_anger
        if (elapsedMs >= 150) {
          this.frame.motionSlot = 'hands_on_hips';
          this.frame.vfxHead = 'vfx_anger';
        }
        break;
      }

      case 'eureka_flash': {
        // 0ms star_eyes
        this.frame.vfxEye = 'star_eyes';
        this.frame.expressions.happy = 0.65;
        // 80ms vfx_bulb + high-frequency badge glow
        if (elapsedMs >= 80) {
          this.frame.vfxHead = 'vfx_bulb';
          this.frame.badgePulseMode = 'eureka';
        }
        // 150ms wave (auto-returns 0.4s before end)
        if (elapsedMs >= 150 && !this.oneShotMotionFinished) {
          this.frame.motionSlot = 'wave';
        }
        break;
      }

      case 'blank_out': {
        // 0ms spiral_eyes
        this.frame.vfxEye = 'spiral_eyes';
        this.frame.expressions.surprised = 0.28;
        // 100ms vfx_question + subtle head tilt
        if (elapsedMs >= 100) {
          this.frame.vfxHead = 'vfx_question';
          this.frame.headRollRad = 0.16;
          this.frame.headPitchOffsetRad = -0.05;
        }
        break;
      }

      case 'flustered_intern': {
        // 0ms blush + mild surprised
        this.frame.expressions.blush = 0.95;
        this.frame.expressions.surprised = 0.62;
        // 50ms trip_recover (one-shot auto-returns smoothly to idle)
        if (elapsedMs >= 50 && !this.oneShotMotionFinished) {
          this.frame.motionSlot = 'trip_recover';
        }
        break;
      }

      case 'off_duty_ritual': {
        // 0ms off_duty outfit switch + relaxed smile
        if (!this.outfitCueFired) {
          this.outfitCueFired = true;
          this.frame.pendingOutfitPreset = 'off_duty';
        }
        this.frame.expressions.relaxed = 0.75;
        this.frame.expressions.happy = 0.35;
        // 180ms stretch (one-shot auto-returns smoothly to idle)
        if (elapsedMs >= 180 && !this.oneShotMotionFinished) {
          this.frame.motionSlot = 'stretch';
        }
        break;
      }
    }
  }

  // =========================================================================
  // Stage 5A Voice Directive Priority Arbiter API
  // =========================================================================

  public getActiveTurnId(): number {
    return this.activeTurnId;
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
  }

  public setWaitingForTts(waiting: boolean): void {
    this.waitingForTts = waiting;
  }

  public resetSessionTurn(turnId: number): void {
    this.activeTurnId = Math.max(0, turnId);
    this.clearDirectiveState();
    this.waitingForTts = false;
  }

  private clearDirectiveState(): void {
    this.activePriority = 0;
    this.activeSource = null;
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
    this.directiveBadgeState = 'idle';
    this.activeComboName = null;
    this.activeComboStepIdx = 0;
    this.comboClockSec = 0;
    this.ttlRemainingSec = 0;
  }

  public applyDirective(input: ApplyDirectiveInput): ApplyDirectiveResult {
    const clientGuardFlags: string[] = [...(input.guardFlags ?? [])];

    if (input.turnId < this.activeTurnId) {
      clientGuardFlags.push('stale_turn_dropped');
      return { accepted: false, reason: 'stale_turn', clientGuardFlags };
    }

    if (input.turnId > this.activeTurnId) {
      this.activeTurnId = input.turnId;
      this.clearDirectiveState();
    } else if (input.priority < this.activePriority) {
      clientGuardFlags.push('lower_priority_dropped');
      return { accepted: false, reason: 'lower_priority', clientGuardFlags };
    }

    // Priority >= current for this turn: smooth takeover (e.g. llm priority 2 overrides filler priority 1)
    this.activePriority = input.priority;
    this.activeSource = input.source;

    // Reset transient layer targets before applying the winning priority directive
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
    this.directiveBadgeState = 'idle';
    this.activeComboName = null;
    this.activeComboStepIdx = 0;
    this.comboClockSec = 0;

    const d = input.directive;
    if (d.outfit) {
      this.outfitPreset = d.outfit;
    }

    const effectiveOutfit = d.outfit ?? input.bodyState.outfit;

    // Apply mood + blush expression override
    if (d.mood) {
      this.applyMoodToken(d.mood);
    }
    if (d.blush) {
      this.hasExpressionOverride = true;
      this.expressionOverrides.blush = Math.max(this.expressionOverrides.blush, 0.85);
    }

    if (isHeadVfx(d.vfx)) {
      this.headVfx = d.vfx;
    }
    if (isEyeVfx(d.eye)) {
      this.eyeVfx = d.eye;
    }

    // Gaze directives
    if (d.quietListen) {
      this.hasExpressionOverride = true;
      this.expressionOverrides.neutral = Math.max(this.expressionOverrides.neutral, 0.45);
      this.expressionOverrides.relaxed = Math.max(this.expressionOverrides.relaxed, 0.35);
      this.hasGazeOverride = true;
      this.gazeOverride.mode = 'camera';
      this.gazeOverride.x = 0;
      this.gazeOverride.y = 0.04;
      this.gazeOverride.z = 1;
      this.gestureOverride = 'nod';
    } else if (d.gaze) {
      this.applyGazeToken(d.gaze);
    }

    // Client-side posture & outfit safety mutexes (defense-in-depth)
    const rawMotion = isMotionSlot(d.motion) ? d.motion : undefined;
    const rawCombo = d.combo && VOICE_COMBO_PRESETS[d.combo] ? d.combo : undefined;
    let requestedMotion = rawMotion;
    let requestedCombo = rawCombo;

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
      this.motionSlot = requestedMotion;
    }

    if (requestedCombo) {
      const preset = VOICE_COMBO_PRESETS[requestedCombo]!;
      this.activeComboName = requestedCombo;
      this.activeComboStepIdx = 0;
      this.comboClockSec = 0;
      this.ttlRemainingSec = preset.durationSec;
      this.flushComboStepsUpTo(0, input.bodyState.posture);
    } else {
      this.ttlRemainingSec = d.quietListen ? 5.0 : 4.2;
    }

    return { accepted: true, clientGuardFlags };
  }

  private applyMoodToken(mood: string): void {
    this.hasExpressionOverride = true;
    switch (mood) {
      case 'happy':
        this.expressionOverrides.happy = 0.78;
        break;
      case 'angry':
        this.expressionOverrides.angry = 0.75;
        break;
      case 'sad':
        this.expressionOverrides.sad = 0.68;
        break;
      case 'relaxed':
        this.expressionOverrides.relaxed = 0.72;
        break;
      case 'surprised':
        this.expressionOverrides.surprised = 0.72;
        break;
      case 'pout':
        this.expressionOverrides.pout = 0.92;
        break;
      case 'smirk':
        this.expressionOverrides.smirk = 0.85;
        break;
      case 'blush':
        this.expressionOverrides.blush = 0.85;
        break;
      case 'neutral':
      default:
        this.expressionOverrides.neutral = 0.55;
        break;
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

  private flushComboStepsUpTo(elapsedMs: number, posture: VoiceBodyPosture): void {
    if (!this.activeComboName) return;
    const preset = VOICE_COMBO_PRESETS[this.activeComboName];
    if (!preset) return;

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
      }
      if (step.headTilt) {
        this.hasGazeOverride = true;
        this.gazeOverride.mode = 'point';
        this.gazeOverride.x = step.headTilt.x;
        this.gazeOverride.y = step.headTilt.y;
        this.gazeOverride.z = 1;
      }
      if (step.expressions) {
        this.hasExpressionOverride = true;
        for (const [k, v] of Object.entries(step.expressions)) {
          if (typeof v === 'number') {
            this.expressionOverrides[k as ExpressionChannel] = clamp(v, 0, 1);
          }
        }
      }
      if (step.motion) {
        if (!(posture === 'sit' && STANDING_ONLY_MOTIONS.has(step.motion))) {
          this.motionSlot = step.motion;
        }
      }
      if (step.gesture) {
        this.gestureOverride = step.gesture;
      }
      if (step.headVfx) {
        this.headVfx = step.headVfx;
      }
      if (step.eyeVfx) {
        this.eyeVfx = step.eyeVfx;
      }
      if (step.badgeState) {
        this.directiveBadgeState = step.badgeState;
      }
      if (step.outfitPreset) {
        this.outfitPreset = step.outfitPreset;
      }
    }
  }

  /**
   * Immediately increments `turnId`, clears active directives/VFX/combos/waiting state,
   * and lets `MotionTrackEngine` / `VrmAvatar` CrossFade smoothly back to `idle` / `sit_idle`.
   */
  public onBargeIn(nextTurnId?: number): number {
    this.activeTurnId = Math.max(this.activeTurnId + 1, nextTurnId ?? this.activeTurnId + 1);
    this.clearDirectiveState();
    this.waitingForTts = false;
    return this.activeTurnId;
  }

  public step(rawDtSec: number): PresetChoreographyFrameOutput;
  public step(
    dt: number,
    elapsedSec: number,
    posture: VoiceBodyPosture,
    baseOutfit: VoiceBodyOutfit,
    out: ChoreographyFrameOutput,
  ): void;
  public step(
    dtOrRawDt: number,
    elapsedSec?: number,
    posture?: VoiceBodyPosture,
    baseOutfit?: VoiceBodyOutfit,
    out?: ChoreographyFrameOutput,
  ): PresetChoreographyFrameOutput | void {
    if (
      out !== undefined &&
      elapsedSec !== undefined &&
      posture !== undefined &&
      baseOutfit !== undefined
    ) {
      this.stepVoiceDirective(dtOrRawDt, elapsedSec, posture, baseOutfit, out);
      return;
    }
    return this.stepPresetTimeline(dtOrRawDt);
  }

  private stepVoiceDirective(
    dt: number,
    elapsedSec: number,
    posture: VoiceBodyPosture,
    baseOutfit: VoiceBodyOutfit,
    out: ChoreographyFrameOutput,
  ): void {
    if (dt > 0 && this.ttlRemainingSec > 0) {
      if (this.activeComboName) {
        this.comboClockSec += dt;
        this.flushComboStepsUpTo(this.comboClockSec * 1000, posture);
      }
      this.ttlRemainingSec = Math.max(0, this.ttlRemainingSec - dt);
      if (this.ttlRemainingSec === 0) {
        this.clearDirectiveState();
      }
    }

    // Enforce posture safety even if avatar transitions into `sit` mid-turn
    if (posture === 'sit' && this.motionSlot && STANDING_ONLY_MOTIONS.has(this.motionSlot)) {
      this.motionSlot = null;
    }

    out.activeTurnId = this.activeTurnId;
    out.activePriority = this.activePriority;
    out.hasExpressionOverride = this.hasExpressionOverride;
    const dst = out.expressionOverrides;
    const src = this.expressionOverrides;
    dst.happy = src.happy;
    dst.angry = src.angry;
    dst.sad = src.sad;
    dst.relaxed = src.relaxed;
    dst.surprised = src.surprised;
    dst.neutral = src.neutral;
    dst.blink = src.blink;
    dst.blinkLeft = src.blinkLeft;
    dst.blinkRight = src.blinkRight;
    dst.blush = src.blush;
    dst.pout = src.pout;
    dst.smirk = src.smirk;

    out.gestureOverride = this.gestureOverride;
    out.motionSlot = this.motionSlot;
    out.headVfx = this.headVfx;
    out.eyeVfx = this.eyeVfx;
    out.outfitPreset = this.ttlRemainingSec > 0 ? this.outfitPreset : baseOutfit;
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
      this.ttlRemainingSec > 0 ||
      this.headVfx !== null ||
      this.eyeVfx !== null ||
      this.motionSlot !== null;
  }
}
