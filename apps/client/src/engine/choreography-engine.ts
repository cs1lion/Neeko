import { createZeroExpressionStateMap } from './expression-mapper.js';
import { clampDt } from './math.js';
import {
  EXPRESSION_CHANNELS,
  type BaseMotionSlot,
  type ChoreographyBadgePulseMode,
  type ChoreographyOutfitPreset,
  type ChoreographyPresetId,
  type ExpressionStateMap,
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

export interface ChoreographyFrameOutput {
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

/**
 * Pure TypeScript, zero-GC millisecond-staggered performance scheduler for Neeko.
 * Drives synchronized eyes, expressions, comic VFX, badge pulse, outfit transitions,
 * head tilt, and .vrma actions inside `useFrame` without timer drift.
 */
export class ChoreographyEngine {
  public readonly frame: ChoreographyFrameOutput = {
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

  public trigger(id: ChoreographyPresetId): void {
    this.clearExpressions();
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
    this.evaluateTimeline(0);
  }

  public stop(): void {
    this.clearExpressions();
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

  public step(rawDtSec: number): ChoreographyFrameOutput {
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

    this.evaluateTimeline(this.frame.elapsedSec * 1000);
    return this.frame;
  }

  private clearExpressions(): void {
    for (let i = 0; i < EXPRESSION_CHANNELS.length; i++) {
      this.frame.expressions[EXPRESSION_CHANNELS[i]!] = 0;
    }
  }

  private evaluateTimeline(elapsedMs: number): void {
    const id = this.frame.activeId;
    if (!id) return;

    this.clearExpressions();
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
}
