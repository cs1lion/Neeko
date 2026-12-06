import type {
  FastReaction,
  PreVerbalSomaticPriming,
  VoiceBodyOutfit,
  VoiceVadProfile,
} from '@neeko/protocol';
import { FoleySoundBank, isFoleyCategory, type FoleyCategory } from './foley-bank.js';

export const GLOBAL_FOLEY_COOLDOWN_MS = 1_800;
export const DEFAULT_VAD_GUARD_MARGIN_MS = 250;
export const DEFAULT_FOLEY_CLIP_DURATION_MS = 900;

/**
 * Clean extension interface reserved for future playback-clock / somatic-priming hooks
 * without baking a multi-stem audio bus or heavy state machine.
 */
export interface FoleyPlaybackClockExtension {
  onFoleyStarted?(category: FoleyCategory, durationMs: number, guardUntilMs: number): void;
  onFoleyStopped?(): void;
  onSomaticPrimingConsumed?(priming: PreVerbalSomaticPriming): void;
}

export interface FoleyDirectorOptions {
  readonly bank: FoleySoundBank;
  readonly nowMs?: () => number;
  readonly globalCooldownMs?: number;
  readonly vadGuardMarginMs?: number;
  readonly defaultClipDurationMs?: number;
  readonly isTtsSpeaking?: () => boolean;
  readonly getAudioContext?: () => AudioContext | null;
  readonly getOutfit?: () => VoiceBodyOutfit;
  readonly playbackClockExtension?: FoleyPlaybackClockExtension;
}

export interface FoleyTriggerOptions {
  readonly outfit?: VoiceBodyOutfit;
  readonly categoryCooldownMs?: number;
  readonly bypassGlobalCooldown?: boolean;
  readonly audioContext?: AudioContext | null;
  readonly allowDuringTts?: boolean;
}

const SOMATIC_FOLEY_ALIAS_MAP: Readonly<Record<string, FoleyCategory>> = {
  soft_tsk: 'sigh_pout',
  light_chuckle: 'emotion_giggle',
  gentle_sigh: 'sigh_warm',
};

export function resolveSomaticFoleyCategory(hint: string | null | undefined): FoleyCategory | null {
  if (!hint) return null;
  const trimmed = hint.trim();
  if (isFoleyCategory(trimmed)) {
    return trimmed;
  }
  return SOMATIC_FOLEY_ALIAS_MAP[trimmed] ?? null;
}

/**
 * Lightweight Foley orchestration director enforcing:
 * - Global 1.8s cooldown (recorded only after playback actually starts)
 * - `foleyGuardUntilMs` window so speaker playback never self-triggers VAD
 * - Mutual exclusion against active TTS speech (interrupts active foley with 28ms fade-out)
 * - `FastReaction.foleyCategory` & `voice.turn_aborted` handling
 * - Optional lightweight consumption of `voice.ready` `somaticPriming.foleyCueHint`
 */
export class FoleyDirector {
  private readonly bank: FoleySoundBank;
  private readonly nowMs: () => number;
  private readonly globalCooldownMs: number;
  private readonly vadGuardMarginMs: number;
  private readonly defaultClipDurationMs: number;
  private readonly isTtsSpeaking: () => boolean;
  private readonly getAudioContext: () => AudioContext | null;
  private readonly getOutfit: () => VoiceBodyOutfit;
  private readonly clockExtension?: FoleyPlaybackClockExtension;

  private lastPlayedAtMs: number | null = null;
  private foleyGuardUntilMs = 0;
  private activeAllowsDuringTts = false;

  constructor(options: FoleyDirectorOptions) {
    this.bank = options.bank;
    this.nowMs =
      options.nowMs ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
    this.globalCooldownMs = options.globalCooldownMs ?? GLOBAL_FOLEY_COOLDOWN_MS;
    this.vadGuardMarginMs = options.vadGuardMarginMs ?? DEFAULT_VAD_GUARD_MARGIN_MS;
    this.defaultClipDurationMs = options.defaultClipDurationMs ?? DEFAULT_FOLEY_CLIP_DURATION_MS;
    this.isTtsSpeaking = options.isTtsSpeaking ?? (() => false);
    this.getAudioContext = options.getAudioContext ?? (() => null);
    this.getOutfit = options.getOutfit ?? (() => 'work');
    this.clockExtension = options.playbackClockExtension;
  }

  public isPlaying(): boolean {
    return this.bank.isPlaying();
  }

  public getLastPlayedAtMs(): number | null {
    return this.lastPlayedAtMs;
  }

  public getFoleyGuardUntilMs(): number {
    return this.foleyGuardUntilMs;
  }

  public isVadGuardActive(now = this.nowMs()): boolean {
    return now < this.foleyGuardUntilMs;
  }

  /**
   * Returns true when incoming mic RMS should be suppressed from triggering a new VAD
   * `speech_start` so speaker foley playback never self-triggers VAD.
   */
  public shouldSuppressVad(
    _vadProfile: VoiceVadProfile,
    isVadCurrentlySpeaking: boolean,
    now = this.nowMs(),
  ): boolean {
    if (isVadCurrentlySpeaking) return false;
    return this.isVadGuardActive(now);
  }

  public async trigger(
    category: FoleyCategory,
    options: FoleyTriggerOptions = {},
  ): Promise<boolean> {
    const allowDuringTts = options.allowDuringTts === true;
    if (!allowDuringTts && this.isTtsSpeaking()) {
      this.stop();
      return false;
    }

    const now = this.nowMs();
    if (
      !options.bypassGlobalCooldown &&
      this.lastPlayedAtMs !== null &&
      now - this.lastPlayedAtMs < this.globalCooldownMs
    ) {
      return false;
    }

    const audioContext =
      options.audioContext !== undefined ? options.audioContext : this.getAudioContext();
    const outfit = options.outfit ?? this.getOutfit();

    const res = await this.bank.playCategoryWithMeta(
      category,
      audioContext,
      outfit,
      options.categoryCooldownMs,
    );

    if (!res.played) {
      return false;
    }

    // Re-check TTS exclusion after async fetch/decode: if TTS started while fetching, fade out immediately
    if (!allowDuringTts && this.isTtsSpeaking()) {
      this.stop();
      return false;
    }

    this.activeAllowsDuringTts = allowDuringTts;
    const startedAt = this.nowMs();
    this.lastPlayedAtMs = startedAt;
    const clipMs = res.durationMs > 0 ? res.durationMs : this.defaultClipDurationMs;
    this.foleyGuardUntilMs = Math.max(
      this.foleyGuardUntilMs,
      startedAt + clipMs + this.vadGuardMarginMs,
    );
    this.clockExtension?.onFoleyStarted?.(category, clipMs, this.foleyGuardUntilMs);
    return true;
  }

  public async handleFastReaction(
    reaction: FastReaction | { readonly foleyCategory?: string } | null | undefined,
    outfit?: VoiceBodyOutfit,
  ): Promise<boolean> {
    if (!reaction || !isFoleyCategory(reaction.foleyCategory)) {
      return false;
    }
    return this.trigger(reaction.foleyCategory, { outfit });
  }

  /**
   * Stops active foley with a smooth fade-out when a turn aborts; returns true when
   * the abort reason corresponds to a user barge-in (`interrupted_oh` eligible).
   */
  public handleTurnAborted(reason: string): boolean {
    this.stop();
    return reason === 'barge_in';
  }

  public onTtsSpeechStart(): void {
    if (this.bank.isPlaying() && !this.activeAllowsDuringTts) {
      this.stop();
    }
  }

  public async applySomaticPriming(
    priming: PreVerbalSomaticPriming | null | undefined,
    outfit?: VoiceBodyOutfit,
  ): Promise<boolean> {
    if (!priming) return false;
    this.clockExtension?.onSomaticPrimingConsumed?.(priming);
    const category = resolveSomaticFoleyCategory(priming.foleyCueHint);
    if (!category) {
      return false;
    }
    return this.trigger(category, {
      outfit,
      categoryCooldownMs: 6_000,
    });
  }

  public stop(): void {
    this.activeAllowsDuringTts = false;
    if (this.bank.isPlaying()) {
      this.bank.stop();
      const now = this.nowMs();
      this.foleyGuardUntilMs = Math.min(this.foleyGuardUntilMs, now + 30 + this.vadGuardMarginMs);
      this.clockExtension?.onFoleyStopped?.();
    }
  }

  public reset(): void {
    this.activeAllowsDuringTts = false;
    this.bank.stop(0);
    this.lastPlayedAtMs = null;
    this.foleyGuardUntilMs = 0;
  }
}
