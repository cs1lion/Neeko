import type { AvatarGesture, CameraDirectorMode, GazeTarget } from '@neeko/protocol';
import { clamp, clampDt } from './math.js';
import type { ExpressionChannel } from './types.js';

export type CameraAwarenessKind =
  | 'closeup_intrude'
  | 'behind_peek'
  | 'topdown_stare'
  | 'rapid_switch'
  | 'long_stare';

export const CAMERA_GLOBAL_COOLDOWN_SEC = 6.0;
export const CAMERA_HOME_CLOSEUP_GUARD_RADIUS_M = 0.78;
export const CAMERA_CLOSEUP_GUARD_RADIUS_MIN_M = 0.62;
export const CAMERA_CLOSEUP_GUARD_RADIUS_MAX_M = 0.94;

/**
 * M4.4 physical envelope: maps `somaticBias.closenessBias` in [-1, 1] into the
 * 0.78m closeness guard radius. Higher closeness bias (warmer relationship)
 * contracts the defensive radius toward 0.62m; lower bias expands it to 0.94m.
 */
export function resolveCloseupGuardRadiusM(closenessBias?: number): number {
  const bias =
    typeof closenessBias === 'number' && Number.isFinite(closenessBias)
      ? clamp(closenessBias, -1, 1)
      : 0;
  return clamp(
    CAMERA_HOME_CLOSEUP_GUARD_RADIUS_M - 0.14 * bias,
    CAMERA_CLOSEUP_GUARD_RADIUS_MIN_M,
    CAMERA_CLOSEUP_GUARD_RADIUS_MAX_M,
  );
}

export const CAMERA_AWARENESS_COOLDOWNS_SEC: Readonly<Record<CameraAwarenessKind, number>> = {
  closeup_intrude: 25,
  behind_peek: 30,
  topdown_stare: 35,
  rapid_switch: 45,
  long_stare: 40,
};

const CAMERA_AWARENESS_KINDS: readonly CameraAwarenessKind[] = [
  'closeup_intrude',
  'behind_peek',
  'topdown_stare',
  'rapid_switch',
  'long_stare',
];

export interface CameraAwarenessStepInput {
  cameraPos: { readonly x: number; readonly y: number; readonly z: number };
  avatarHeadPos: { readonly x: number; readonly y: number; readonly z: number };
  avatarYaw: number;
  cameraMode: CameraDirectorMode;
  touchDragActive: boolean;
  speakingActive: boolean;
  stageActive: boolean;
  callInviteActive: boolean;
  /** M4.4 habit drift: gentle closeness guard radius bias in [-1, 1]. */
  closenessBias?: number;
}

export interface CameraAwarenessReaction {
  readonly kind: CameraAwarenessKind;
  readonly quipText: string;
  readonly gesture: AvatarGesture;
  readonly expressionChannel: ExpressionChannel;
  readonly expressionWeight: number;
  readonly gazeOverride: GazeTarget;
  readonly durationSec: number;
  readonly downgraded: boolean;
}

const SWITCH_HISTORY_CAPACITY = 8;
const RAPID_SWITCH_WINDOW_SEC = 5.0;
const RAPID_SWITCH_THRESHOLD = 4;

/**
 * Pure TypeScript fourth-wall camera awareness instinct engine (`0 Token`).
 * Evaluates 5 deterministic spatial/temporal rules, enforces per-kind + 6s global cooldowns,
 * and downgrades gracefully to eye-glance-only during exclusive stage/call activities.
 */
export class CameraAwarenessEngine {
  private elapsedSec = 0;
  private globalCooldownRemainingSec = 0;

  private readonly kindCooldownRemaining: Record<CameraAwarenessKind, number> = {
    closeup_intrude: 0,
    behind_peek: 0,
    topdown_stare: 0,
    rapid_switch: 0,
    long_stare: 0,
  };

  private closeupAccumSec = 0;
  private behindAccumSec = 0;
  private topdownAccumSec = 0;
  private longStareAccumSec = 0;

  // Pre-allocated ring buffer for camera-switch timestamps (zero GC)
  private readonly switchTimes = new Float64Array(SWITCH_HISTORY_CAPACITY);
  private switchHead = 0;
  private switchCount = 0;

  constructor() {
    this.switchTimes.fill(-100);
  }

  public recordCameraSwitch(): void {
    this.longStareAccumSec = 0;
    this.switchTimes[this.switchHead] = this.elapsedSec;
    this.switchHead = (this.switchHead + 1) % SWITCH_HISTORY_CAPACITY;
    if (this.switchCount < SWITCH_HISTORY_CAPACITY) {
      this.switchCount += 1;
    }
  }

  public recordUserActivity(): void {
    this.longStareAccumSec = 0;
  }

  private countRecentSwitches(): number {
    let recent = 0;
    const cutoff = this.elapsedSec - RAPID_SWITCH_WINDOW_SEC;
    for (let i = 0; i < this.switchCount; i++) {
      if (this.switchTimes[i]! >= cutoff) {
        recent += 1;
      }
    }
    return recent;
  }

  private clearSwitchHistory(): void {
    this.switchTimes.fill(-100);
    this.switchCount = 0;
  }

  public step(rawDtSeconds: number, input: CameraAwarenessStepInput): CameraAwarenessReaction | null {
    const dt = clampDt(rawDtSeconds);
    if (dt > 0) {
      this.elapsedSec += dt;
      if (this.globalCooldownRemainingSec > 0) {
        this.globalCooldownRemainingSec = Math.max(0, this.globalCooldownRemainingSec - dt);
      }
      for (let i = 0; i < CAMERA_AWARENESS_KINDS.length; i++) {
        const k = CAMERA_AWARENESS_KINDS[i]!;
        if (this.kindCooldownRemaining[k] > 0) {
          this.kindCooldownRemaining[k] = Math.max(0, this.kindCooldownRemaining[k] - dt);
        }
      }
    }

    const dx = input.cameraPos.x - input.avatarHeadPos.x;
    const dy = input.cameraPos.y - input.avatarHeadPos.y;
    const dz = input.cameraPos.z - input.avatarHeadPos.z;
    const horizDist = Math.hypot(dx, dz);
    const dist3d = Math.hypot(horizDist, dy);

    const fx = Math.sin(input.avatarYaw);
    const fz = Math.cos(input.avatarYaw);
    const safeHoriz = Math.max(0.05, horizDist);
    const forwardDot = (dx * fx + dz * fz) / safeHoriz;
    const angleFromBehindDeg = Math.acos(clamp(-forwardDot, -1, 1)) * (180 / Math.PI);
    const elevationDeg = Math.atan2(dy, safeHoriz) * (180 / Math.PI);

    // Accumulate continuous dwell timers cleanly
    const closeupGuardRadiusM = resolveCloseupGuardRadiusM(input.closenessBias);
    if (dist3d < closeupGuardRadiusM) {
      this.closeupAccumSec += dt;
    } else {
      this.closeupAccumSec = 0;
    }

    if (input.cameraMode === 'free_orbit' && horizDist >= 0.45 && angleFromBehindDeg <= 50) {
      this.behindAccumSec += dt;
    } else {
      this.behindAccumSec = 0;
    }

    if (elevationDeg > 52) {
      this.topdownAccumSec += dt;
    } else {
      this.topdownAccumSec = 0;
    }

    if (input.touchDragActive || input.speakingActive) {
      this.longStareAccumSec = 0;
    } else if (forwardDot > 0.25 && dist3d >= closeupGuardRadiusM && elevationDeg <= 52) {
      this.longStareAccumSec += dt;
    } else {
      this.longStareAccumSec = 0;
    }

    // Evaluate triggers only when global anti-jitter cooldown has elapsed
    if (this.globalCooldownRemainingSec > 0) {
      return null;
    }

    const downgraded = input.stageActive || input.callInviteActive;

    if (this.kindCooldownRemaining.rapid_switch <= 0 && this.countRecentSwitches() >= RAPID_SWITCH_THRESHOLD) {
      this.clearSwitchHistory();
      return this.commitTrigger('rapid_switch', downgraded);
    }

    if (this.kindCooldownRemaining.closeup_intrude <= 0 && this.closeupAccumSec >= 1.5) {
      this.closeupAccumSec = 0;
      return this.commitTrigger('closeup_intrude', downgraded);
    }

    if (this.kindCooldownRemaining.behind_peek <= 0 && this.behindAccumSec >= 1.8) {
      this.behindAccumSec = 0;
      return this.commitTrigger('behind_peek', downgraded);
    }

    if (this.kindCooldownRemaining.topdown_stare <= 0 && this.topdownAccumSec >= 2.0) {
      this.topdownAccumSec = 0;
      return this.commitTrigger('topdown_stare', downgraded);
    }

    if (this.kindCooldownRemaining.long_stare <= 0 && this.longStareAccumSec >= 8.0) {
      this.longStareAccumSec = 0;
      return this.commitTrigger('long_stare', downgraded);
    }

    return null;
  }

  private commitTrigger(
    kind: CameraAwarenessKind,
    downgraded: boolean,
  ): CameraAwarenessReaction {
    this.globalCooldownRemainingSec = CAMERA_GLOBAL_COOLDOWN_SEC;
    this.kindCooldownRemaining[kind] = CAMERA_AWARENESS_COOLDOWNS_SEC[kind];

    switch (kind) {
      case 'closeup_intrude':
        return {
          kind,
          quipText: '唔——镜头凑这么近干嘛啦！脸、才没有红呢！',
          gesture: 'shrug',
          expressionChannel: 'blush',
          expressionWeight: 0.78,
          gazeOverride: { mode: 'avoid', x: 0.65, y: -0.1, z: 0 },
          durationSec: 2.8,
          downgraded,
        };

      case 'behind_peek':
        return {
          kind,
          quipText: '……喂，绕到后面鬼鬼祟祟看什么呢？我可听得见动静。',
          gesture: 'peek',
          expressionChannel: 'pout',
          expressionWeight: 0.72,
          gazeOverride: { mode: 'point', x: 0.85, y: 0.08, z: 0 },
          durationSec: 2.6,
          downgraded,
        };

      case 'topdown_stare':
        return {
          kind,
          quipText: '嗯？你该不会是在天花板装了监控摄像头吧……',
          gesture: 'peek',
          expressionChannel: 'surprised',
          expressionWeight: 0.65,
          gazeOverride: { mode: 'point', x: 0.05, y: 0.9, z: 0 },
          durationSec: 2.6,
          downgraded,
        };

      case 'rapid_switch':
        return {
          kind,
          quipText: '停停停——！别一直乱切机位，镜头晃得我头都要晕了！',
          gesture: 'flustered',
          expressionChannel: 'surprised',
          expressionWeight: 0.7,
          gazeOverride: { mode: 'avoid', x: -0.5, y: -0.15, z: 0 },
          durationSec: 2.8,
          downgraded,
        };

      case 'long_stare':
        return {
          kind,
          quipText: '盯这么久却一句话也不说……喂，发什么呆呢？',
          gesture: 'think',
          expressionChannel: 'smirk',
          expressionWeight: 0.62,
          gazeOverride: { mode: 'camera', x: 0, y: 0.06, z: 0 },
          durationSec: 2.6,
          downgraded,
        };
    }
  }
}
