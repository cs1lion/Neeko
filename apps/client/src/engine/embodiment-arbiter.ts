import {
  SKELETAL_CHANNELS,
  type ChannelOwnerKind,
  type CoSpeechBeatMode,
  type EarDirectiveToken,
  type PostureConstraint,
  type SkeletalChannel,
  type VoiceBodyOutfit,
  type VoiceBodyPosture,
  type PreVerbalSomaticPriming,
} from '@neeko/protocol';
import { clampDt } from './math.js';
import type { ChoreographyMotionSlot } from './types.js';

export interface MotionSlotMetadata {
  readonly channels: readonly SkeletalChannel[];
  readonly postureConstraint: PostureConstraint;
  readonly priority: number;
  readonly interruptible: boolean;
  readonly loop: boolean;
  readonly defaultTtlSec: number;
  readonly workOutfitOnly?: boolean;
}

const ALL_FIVE_CHANNELS: readonly SkeletalChannel[] = [
  'lowerBody',
  'torsoSpine',
  'leftArm',
  'rightArm',
  'headGaze',
];

export const MOTION_SLOT_METADATA: Readonly<Record<ChoreographyMotionSlot, MotionSlotMetadata>> = {
  idle: {
    channels: ALL_FIVE_CHANNELS,
    postureConstraint: 'stand_only',
    priority: 0,
    interruptible: true,
    loop: true,
    defaultTtlSec: 0,
  },
  walk: {
    channels: ALL_FIVE_CHANNELS,
    postureConstraint: 'stand_only',
    priority: 1,
    interruptible: true,
    loop: true,
    defaultTtlSec: 12,
  },
  sit_idle: {
    channels: ALL_FIVE_CHANNELS,
    postureConstraint: 'sit_only',
    priority: 0,
    interruptible: true,
    loop: true,
    defaultTtlSec: 0,
  },
  wave: {
    channels: ['torsoSpine', 'rightArm', 'headGaze'],
    postureConstraint: 'any',
    priority: 2,
    interruptible: true,
    loop: false,
    defaultTtlSec: 7.5,
  },
  stretch: {
    channels: ['torsoSpine', 'leftArm', 'rightArm', 'headGaze'],
    postureConstraint: 'any',
    priority: 2,
    interruptible: true,
    loop: false,
    defaultTtlSec: 9.0,
  },
  hands_on_hips: {
    channels: ['torsoSpine', 'leftArm', 'rightArm'],
    postureConstraint: 'any',
    priority: 2,
    interruptible: true,
    loop: true,
    defaultTtlSec: 6.0,
  },
  trip_recover: {
    channels: ALL_FIVE_CHANNELS,
    postureConstraint: 'stand_only',
    priority: 3,
    interruptible: false,
    loop: false,
    defaultTtlSec: 1.8,
    workOutfitOnly: true,
  },
  peek: {
    channels: ['torsoSpine', 'leftArm', 'rightArm', 'headGaze'],
    postureConstraint: 'any',
    priority: 2,
    interruptible: true,
    loop: false,
    defaultTtlSec: 4.6,
  },
  thinking_chin: {
    channels: ['torsoSpine', 'rightArm', 'headGaze'],
    postureConstraint: 'any',
    priority: 2,
    interruptible: true,
    loop: true,
    defaultTtlSec: 5.5,
  },
  typing_desk: {
    channels: ['lowerBody', 'torsoSpine', 'leftArm', 'rightArm'],
    postureConstraint: 'sit_only',
    priority: 1,
    interruptible: true,
    loop: true,
    defaultTtlSec: 12.0,
  },
  adjust_glasses: {
    channels: ['rightArm', 'headGaze'],
    postureConstraint: 'any',
    priority: 2,
    interruptible: true,
    loop: false,
    defaultTtlSec: 2.4,
    workOutfitOnly: true,
  },
  shy_fidget: {
    channels: ['torsoSpine', 'leftArm', 'rightArm', 'headGaze'],
    postureConstraint: 'any',
    priority: 2,
    interruptible: true,
    loop: true,
    defaultTtlSec: 4.5,
  },
  cheer_jump: {
    channels: ALL_FIVE_CHANNELS,
    postureConstraint: 'stand_only',
    priority: 3,
    interruptible: false,
    loop: false,
    defaultTtlSec: 2.6,
  },
  sleepy_nod: {
    channels: ['torsoSpine', 'headGaze'],
    postureConstraint: 'any',
    priority: 1,
    interruptible: true,
    loop: true,
    defaultTtlSec: 6.0,
  },
  head_pat_happy: {
    channels: ['torsoSpine', 'leftArm', 'rightArm', 'headGaze'],
    postureConstraint: 'any',
    priority: 3,
    interruptible: true,
    loop: false,
    defaultTtlSec: 2.8,
  },
  cheek_poke_shy: {
    channels: ['torsoSpine', 'leftArm', 'rightArm', 'headGaze'],
    postureConstraint: 'any',
    priority: 3,
    interruptible: true,
    loop: false,
    defaultTtlSec: 2.6,
  },
  eureka_point: {
    channels: ['torsoSpine', 'leftArm', 'rightArm', 'headGaze'],
    postureConstraint: 'any',
    priority: 2,
    interruptible: true,
    loop: false,
    defaultTtlSec: 2.7,
  },
  cat_ear_pose: {
    channels: ['torsoSpine', 'leftArm', 'rightArm', 'headGaze'],
    postureConstraint: 'any',
    priority: 2,
    interruptible: true,
    loop: true,
    defaultTtlSec: 4.5,
  },
  look_away_shy: {
    channels: ['torsoSpine', 'headGaze'],
    postureConstraint: 'any',
    priority: 2,
    interruptible: true,
    loop: false,
    defaultTtlSec: 3.2,
  },
  arms_cross_pout: {
    channels: ['torsoSpine', 'leftArm', 'rightArm', 'headGaze'],
    postureConstraint: 'any',
    priority: 2,
    interruptible: true,
    loop: false,
    defaultTtlSec: 3.7,
  },
  facepalm_sigh: {
    channels: ['torsoSpine', 'rightArm', 'headGaze'],
    postureConstraint: 'any',
    priority: 2,
    interruptible: true,
    loop: false,
    defaultTtlSec: 3.7,
  },
  lean_forward_curious: {
    channels: ['torsoSpine', 'headGaze'],
    postureConstraint: 'any',
    priority: 2,
    interruptible: true,
    loop: false,
    defaultTtlSec: 3.2,
  },
  nod_fast_twice: {
    channels: ['headGaze'],
    postureConstraint: 'any',
    priority: 2,
    interruptible: true,
    loop: false,
    defaultTtlSec: 2.2,
  },
  shoulder_shrug: {
    channels: ['torsoSpine', 'leftArm', 'rightArm', 'headGaze'],
    postureConstraint: 'any',
    priority: 2,
    interruptible: true,
    loop: false,
    defaultTtlSec: 2.7,
  },
  cover_mouth_laugh: {
    channels: ['torsoSpine', 'rightArm', 'headGaze'],
    postureConstraint: 'any',
    priority: 2,
    interruptible: true,
    loop: false,
    defaultTtlSec: 3.2,
  },
  rub_eye_sleepy: {
    channels: ['torsoSpine', 'rightArm', 'headGaze'],
    postureConstraint: 'any',
    priority: 1,
    interruptible: true,
    loop: false,
    defaultTtlSec: 3.7,
  },
  head_tilt_confused: {
    channels: ['headGaze'],
    postureConstraint: 'any',
    priority: 2,
    interruptible: true,
    loop: false,
    defaultTtlSec: 2.7,
  },
  small_fist_pump: {
    channels: ['torsoSpine', 'rightArm'],
    postureConstraint: 'any',
    priority: 2,
    interruptible: true,
    loop: false,
    defaultTtlSec: 2.7,
  },
  wave_dismissive: {
    channels: ['rightArm', 'headGaze'],
    postureConstraint: 'any',
    priority: 2,
    interruptible: true,
    loop: false,
    defaultTtlSec: 2.7,
  },
  hand_on_chest: {
    channels: ['torsoSpine', 'rightArm'],
    postureConstraint: 'any',
    priority: 2,
    interruptible: true,
    loop: false,
    defaultTtlSec: 3.2,
  },
  idle_relaxed_shift: {
    channels: ['lowerBody', 'torsoSpine', 'headGaze'],
    postureConstraint: 'stand_only',
    priority: 1,
    interruptible: true,
    loop: true,
    defaultTtlSec: 3.5,
  },
  sit_chin_rest: {
    channels: ['torsoSpine', 'rightArm', 'headGaze'],
    postureConstraint: 'sit_only',
    priority: 2,
    interruptible: true,
    loop: false,
    defaultTtlSec: 3.2,
  },
  hair_tuck_shy: {
    channels: ['torsoSpine', 'rightArm', 'headGaze'],
    postureConstraint: 'any',
    priority: 2,
    interruptible: true,
    loop: false,
    defaultTtlSec: 3.0,
  },
  stretch_desk: {
    channels: ['torsoSpine', 'leftArm', 'rightArm', 'headGaze'],
    postureConstraint: 'any',
    priority: 2,
    interruptible: true,
    loop: false,
    defaultTtlSec: 3.2,
  },
  drink_sip: {
    channels: ['torsoSpine', 'rightArm', 'headGaze'],
    postureConstraint: 'any',
    priority: 2,
    interruptible: true,
    loop: false,
    defaultTtlSec: 3.0,
  },
  sigh_relax: {
    channels: ['torsoSpine', 'lowerBody', 'headGaze'],
    postureConstraint: 'any',
    priority: 1,
    interruptible: true,
    loop: false,
    defaultTtlSec: 3.2,
  },
  listen_head_tilt: {
    channels: ['torsoSpine', 'headGaze'],
    postureConstraint: 'any',
    priority: 2,
    interruptible: true,
    loop: false,
    defaultTtlSec: 3.0,
  },
  read_note_nod: {
    channels: ['torsoSpine', 'rightArm', 'headGaze'],
    postureConstraint: 'any',
    priority: 2,
    interruptible: true,
    loop: false,
    defaultTtlSec: 3.0,
  },
  tilt_head_curious: {
    channels: ['headGaze'],
    postureConstraint: 'any',
    priority: 2,
    interruptible: true,
    loop: false,
    defaultTtlSec: 2.5,
  },
  stage_perform: {
    channels: ALL_FIVE_CHANNELS,
    postureConstraint: 'stand_only',
    priority: 3,
    interruptible: true,
    loop: true,
    defaultTtlSec: 12.0,
  },
};

export interface ChannelLockRecord {
  channel: SkeletalChannel;
  clip: ChoreographyMotionSlot;
  owner: ChannelOwnerKind;
  priority: number;
  turnId: number;
  interruptible: boolean;
  elapsedSec: number;
  ttlSec: number;
  /** Shared by all channels of one direct tap, zero on other actions. */
  pokeSeq: number;
  degraded: boolean;
}

export interface EmbodimentChannelView {
  readonly channel: SkeletalChannel;
  clip: ChoreographyMotionSlot;
  owner: ChannelOwnerKind;
  priority: number;
  turnId: number;
  isExplicitLock: boolean;
  interruptible: boolean;
  elapsedSec: number;
  ttlSec: number;
  /** Shared by all channels of one direct tap, zero on other actions. */
  pokeSeq: number;
}

export interface EmbodimentFrameOutput {
  readonly channels: Record<SkeletalChannel, EmbodimentChannelView>;
  faceUpperProtected: boolean;
  faceLowerProtected: boolean;
  earDirective: EarDirectiveToken | null;
  beatMode: CoSpeechBeatMode;
  anyExplicitLockActive: boolean;
  starvationReleasesTotal: number;
}

export interface ChannelAcquireRequest {
  readonly clip: ChoreographyMotionSlot;
  readonly channels?: readonly SkeletalChannel[];
  readonly owner: ChannelOwnerKind;
  readonly priority: number;
  readonly turnId: number;
  readonly posture: VoiceBodyPosture;
  readonly outfit: VoiceBodyOutfit;
  readonly ttlSec?: number;
  readonly forcePreempt?: boolean;
}

export interface ChannelAcquireResult {
  readonly grantedChannels: readonly SkeletalChannel[];
  readonly blockedChannels: readonly SkeletalChannel[];
  readonly guardFlags: readonly string[];
}

export interface EmbodimentArbiterOptions {
  readonly maxLockSec?: number;
  readonly somaticPrimingHook?: ArbiterSomaticPrimingHook;
}

/**
 * Clean extension interface reserved for pre-verbal somatic priming hints (#75)
 * and future arbiter hooks without baking heavy state machines into the core.
 */
export interface ArbiterSomaticPrimingHook {
  onSomaticPriming?(priming: PreVerbalSomaticPriming): void;
}

const DEFAULT_MAX_LOCK_SEC = 12.0;

function groundClipForPosture(posture: VoiceBodyPosture): ChoreographyMotionSlot {
  return posture === 'sit' ? 'sit_idle' : 'idle';
}

function makeInitialLock(channel: SkeletalChannel): ChannelLockRecord {
  return {
    channel,
    clip: 'idle',
    owner: 'ground',
    priority: 0,
    turnId: 0,
    interruptible: true,
    elapsedSec: 0,
    ttlSec: 0,
    pokeSeq: 0,
    degraded: false,
  };
}

function makeInitialView(channel: SkeletalChannel): EmbodimentChannelView {
  return {
    channel,
    clip: 'idle',
    owner: 'ground',
    priority: 0,
    turnId: 0,
    isExplicitLock: false,
    interruptible: true,
    elapsedSec: 0,
    ttlSec: 0,
    pokeSeq: 0,
  };
}

export function createInitialEmbodimentFrameOutput(): EmbodimentFrameOutput {
  return {
    channels: {
      lowerBody: makeInitialView('lowerBody'),
      torsoSpine: makeInitialView('torsoSpine'),
      leftArm: makeInitialView('leftArm'),
      rightArm: makeInitialView('rightArm'),
      headGaze: makeInitialView('headGaze'),
    },
    faceUpperProtected: true,
    faceLowerProtected: true,
    earDirective: null,
    beatMode: 'auto',
    anyExplicitLockActive: false,
    starvationReleasesTotal: 0,
  };
}

/**
 * System 1 Neuro-Symbolic Embodiment Arbiter managing 5 disjoint skeletal channels
 * (`lowerBody | torsoSpine | leftArm | rightArm | headGaze`) while keeping
 * `faceUpper` and `faceLower` strictly protected for gaze/blink/lip-sync.
 *
 * Enforces explicit channel resource locks, priority preemption, posture/outfit-safe
 * degradation, anti-starvation TTL expiration, and graceful ground-state return
 * with zero per-frame allocations.
 */
export class EmbodimentArbiter {
  private readonly maxLockSec: number;
  private readonly somaticPrimingHook?: ArbiterSomaticPrimingHook;
  private readonly locks: Record<SkeletalChannel, ChannelLockRecord>;
  private readonly baseActivityClips: Record<SkeletalChannel, ChoreographyMotionSlot>;
  private baseActivityPosture: VoiceBodyPosture = 'stand';
  private earDirective: EarDirectiveToken | null = null;
  private beatMode: CoSpeechBeatMode = 'auto';
  private starvationReleasesTotal = 0;
  private pokeSeq = 0;

  constructor(options: EmbodimentArbiterOptions = {}) {
    this.maxLockSec = Math.max(1.0, options.maxLockSec ?? DEFAULT_MAX_LOCK_SEC);
    this.somaticPrimingHook = options.somaticPrimingHook;
    this.locks = {
      lowerBody: makeInitialLock('lowerBody'),
      torsoSpine: makeInitialLock('torsoSpine'),
      leftArm: makeInitialLock('leftArm'),
      rightArm: makeInitialLock('rightArm'),
      headGaze: makeInitialLock('headGaze'),
    };
    this.baseActivityClips = {
      lowerBody: 'idle',
      torsoSpine: 'idle',
      leftArm: 'idle',
      rightArm: 'idle',
      headGaze: 'idle',
    };
  }

  public setEarDirective(ear: EarDirectiveToken | null): void {
    this.earDirective = ear;
  }

  public getEarDirective(): EarDirectiveToken | null {
    return this.earDirective;
  }

  public setBeatMode(beat: CoSpeechBeatMode): void {
    this.beatMode = beat;
  }

  public getBeatMode(): CoSpeechBeatMode {
    return this.beatMode;
  }

  /**
   * Sets the ambient/activity baseline (e.g., `typing_desk` at desk, `sit_idle` on sofa,
   * `walk` during navigation, or `idle` on stage) that channels gracefully return to
   * when higher-priority one-shot or LLM overrides expire.
   */
  public setBaseActivity(
    clip: ChoreographyMotionSlot,
    posture: VoiceBodyPosture,
  ): void {
    this.baseActivityPosture = posture;
    const ground = groundClipForPosture(posture);
    const meta = MOTION_SLOT_METADATA[clip];

    let safeClip = clip;
    if (posture === 'sit' && meta.postureConstraint === 'stand_only') {
      safeClip = ground;
    } else if (posture === 'stand' && meta.postureConstraint === 'sit_only') {
      safeClip = ground;
    }
    const safeMeta = MOTION_SLOT_METADATA[safeClip];

    for (let i = 0; i < SKELETAL_CHANNELS.length; i++) {
      const ch = SKELETAL_CHANNELS[i]!;
      this.baseActivityClips[ch] = safeMeta.channels.includes(ch) ? safeClip : ground;
      const lock = this.locks[ch];
      if (lock.owner === 'ground' || lock.owner === 'activity') {
        lock.clip = this.baseActivityClips[ch];
        lock.owner = this.baseActivityClips[ch] === ground ? 'ground' : 'activity';
        lock.priority = safeMeta.channels.includes(ch) ? Math.min(1, safeMeta.priority) : 0;
        lock.interruptible = true;
      }
    }
  }

  public getChannelLock(channel: SkeletalChannel): Readonly<ChannelLockRecord> {
    return this.locks[channel];
  }

  public acquire(req: ChannelAcquireRequest): ChannelAcquireResult {
    const meta = MOTION_SLOT_METADATA[req.clip];
    const guardFlags: string[] = [];
    const grantedChannels: SkeletalChannel[] = [];
    const blockedChannels: SkeletalChannel[] = [];

    if (req.outfit === 'off_duty' && meta.workOutfitOnly) {
      guardFlags.push('arbiter_off_duty_mutex');
      return { grantedChannels, blockedChannels: req.channels ?? meta.channels, guardFlags };
    }

    const requestedChannels = req.channels ?? meta.channels;
    const targetChannels = requestedChannels.filter((channel) => meta.channels.includes(channel));
    if (targetChannels.length !== requestedChannels.length) {
      guardFlags.push('arbiter_motion_channel_mismatch');
    }
    if (targetChannels.length === 0) {
      return { grantedChannels, blockedChannels: requestedChannels, guardFlags };
    }
    const ground = groundClipForPosture(req.posture);

    // Posture safety: if seated & clip is stand_only, block lowerBody and degrade safely
    if (req.posture === 'sit' && meta.postureConstraint === 'stand_only') {
      guardFlags.push('arbiter_sit_posture_mutex');
      return { grantedChannels, blockedChannels: targetChannels, guardFlags };
    }
    if (req.posture === 'stand' && meta.postureConstraint === 'sit_only') {
      guardFlags.push('arbiter_stand_posture_mutex');
      return { grantedChannels, blockedChannels: targetChannels, guardFlags };
    }

    const effectivePriority = Math.max(req.priority, 0);
    const isPoke =
      req.owner === 'user_override' && (req.clip === 'head_pat_happy' || req.clip === 'cheek_poke_shy');
    const pokeSeq = isPoke ? ++this.pokeSeq : 0;
    const rawTtl = req.ttlSec ?? meta.defaultTtlSec;
    const clampedTtl = Math.min(
      this.maxLockSec,
      rawTtl > 0 ? rawTtl : meta.loop ? 5.0 : 3.0,
    );

    for (let i = 0; i < targetChannels.length; i++) {
      const ch = targetChannels[i]!;
      const current = this.locks[ch];
      const isGroundOrActivity = current.owner === 'ground' || current.owner === 'activity';

      // LowerBody cannot be hijacked into standing clips when seated (double guard)
      if (ch === 'lowerBody' && req.posture === 'sit' && req.clip !== 'sit_idle' && req.clip !== 'typing_desk') {
        blockedChannels.push(ch);
        if (!guardFlags.includes('arbiter_sit_lower_protected')) {
          guardFlags.push('arbiter_sit_lower_protected');
        }
        continue;
      }

      const canPreempt =
        req.forcePreempt === true ||
        isGroundOrActivity ||
        req.turnId > current.turnId ||
        (current.interruptible && effectivePriority >= current.priority) ||
        effectivePriority > current.priority;

      // Taps may replace earlier taps and filler, but a new turn alone must
      // never let them cancel a spoken action, combo or uninterruptible clip.
      const protectedFromPoke =
        isPoke && current.pokeSeq === 0 && (!current.interruptible || current.priority >= 2);
      if (!canPreempt || protectedFromPoke) {
        blockedChannels.push(ch);
        if (!guardFlags.includes('arbiter_channel_busy')) {
          guardFlags.push('arbiter_channel_busy');
        }
        continue;
      }

      current.clip = req.clip === 'idle' || req.clip === 'sit_idle' ? ground : req.clip;
      current.owner = req.owner;
      current.priority = effectivePriority;
      current.turnId = req.turnId;
      current.interruptible = meta.interruptible;
      current.elapsedSec = 0;
      current.ttlSec = clampedTtl;
      current.pokeSeq = pokeSeq;
      current.degraded = false;
      grantedChannels.push(ch);
    }

    return { grantedChannels, blockedChannels, guardFlags };
  }

  public releaseChannel(channel: SkeletalChannel, posture: VoiceBodyPosture): void {
    const lock = this.locks[channel];
    const baseClip = this.resolveBaselineClip(channel, posture);
    const ground = groundClipForPosture(posture);
    lock.clip = baseClip;
    lock.owner = baseClip === ground ? 'ground' : 'activity';
    lock.priority = baseClip === ground ? 0 : 1;
    lock.interruptible = true;
    lock.elapsedSec = 0;
    lock.ttlSec = 0;
    lock.pokeSeq = 0;
    lock.degraded = false;
  }

  public releaseClip(clip: ChoreographyMotionSlot, posture: VoiceBodyPosture): void {
    for (let i = 0; i < SKELETAL_CHANNELS.length; i++) {
      const ch = SKELETAL_CHANNELS[i]!;
      const lock = this.locks[ch];
      if (lock.clip === clip && lock.owner !== 'ground' && lock.owner !== 'activity') {
        this.releaseChannel(ch, posture);
      }
    }
  }

  public releaseByOwner(owner: ChannelOwnerKind, posture: VoiceBodyPosture): void {
    for (let i = 0; i < SKELETAL_CHANNELS.length; i++) {
      const ch = SKELETAL_CHANNELS[i]!;
      const lock = this.locks[ch];
      if (lock.owner === owner) {
        this.releaseChannel(ch, posture);
      }
    }
  }

  public notifySomaticPriming(priming: PreVerbalSomaticPriming): void {
    this.somaticPrimingHook?.onSomaticPriming?.(priming);
  }

  public releaseAllOverrides(posture: VoiceBodyPosture): void {
    for (let i = 0; i < SKELETAL_CHANNELS.length; i++) {
      const ch = SKELETAL_CHANNELS[i]!;
      const lock = this.locks[ch];
      if (lock.owner !== 'ground' && lock.owner !== 'activity') {
        this.releaseChannel(ch, posture);
      }
    }
    this.earDirective = null;
  }

  private resolveBaselineClip(
    channel: SkeletalChannel,
    posture: VoiceBodyPosture,
  ): ChoreographyMotionSlot {
    const candidate = this.baseActivityClips[channel];
    const meta = MOTION_SLOT_METADATA[candidate];
    const ground = groundClipForPosture(posture);
    if (posture === 'sit' && meta.postureConstraint === 'stand_only') {
      return ground;
    }
    if (posture === 'stand' && meta.postureConstraint === 'sit_only') {
      return ground;
    }
    return candidate;
  }

  /**
   * Advances lock TTL timers, enforces posture-safe degradation & anti-starvation
   * timeouts, and populates `out` in place with zero heap allocations.
   */
  public step(
    rawDtSec: number,
    posture: VoiceBodyPosture,
    outfit: VoiceBodyOutfit,
    out: EmbodimentFrameOutput,
  ): void {
    const dt = clampDt(rawDtSec);
    this.baseActivityPosture = posture;
    const ground = groundClipForPosture(posture);
    let anyExplicit = false;

    for (let i = 0; i < SKELETAL_CHANNELS.length; i++) {
      const ch = SKELETAL_CHANNELS[i]!;
      const lock = this.locks[ch];

      // Enforce posture & outfit invariants continuously
      const meta = MOTION_SLOT_METADATA[lock.clip];
      if (
        (posture === 'sit' && meta.postureConstraint === 'stand_only') ||
        (posture === 'stand' && meta.postureConstraint === 'sit_only') ||
        (outfit === 'off_duty' && meta.workOutfitOnly)
      ) {
        this.releaseChannel(ch, posture);
      } else if (lock.owner !== 'ground' && lock.owner !== 'activity') {
        if (dt > 0) {
          lock.elapsedSec += dt;
        }
        const hardCap = lock.ttlSec > 0 ? Math.min(lock.ttlSec, this.maxLockSec) : this.maxLockSec;
        if (lock.elapsedSec >= hardCap) {
          this.releaseChannel(ch, posture);
          this.starvationReleasesTotal += 1;
        }
      } else {
        // Keep ground/activity synced with current posture
        const baseline = this.resolveBaselineClip(ch, posture);
        lock.clip = baseline;
        lock.owner = baseline === ground ? 'ground' : 'activity';
        lock.priority = baseline === ground ? 0 : 1;
      }

      const view = out.channels[ch];
      view.clip = lock.clip;
      view.owner = lock.owner;
      view.priority = lock.priority;
      view.turnId = lock.turnId;
      view.isExplicitLock = lock.owner !== 'ground' && lock.owner !== 'activity';
      view.interruptible = lock.interruptible;
      view.elapsedSec = lock.elapsedSec;
      view.ttlSec = lock.ttlSec;
      view.pokeSeq = lock.pokeSeq;

      if (view.isExplicitLock) {
        anyExplicit = true;
      }
    }

    out.faceUpperProtected = true;
    out.faceLowerProtected = true;
    out.earDirective = this.earDirective;
    out.beatMode = this.beatMode;
    out.anyExplicitLockActive = anyExplicit;
    out.starvationReleasesTotal = this.starvationReleasesTotal;
  }

  public getBaseActivityPosture(): VoiceBodyPosture {
    return this.baseActivityPosture;
  }
}
