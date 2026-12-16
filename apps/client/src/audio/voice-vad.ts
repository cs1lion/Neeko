import type { VoiceVadProfile } from '@neeko/protocol';

export type VadTransitionEvent = 'speech_start' | 'speech_end' | null;

export interface AdaptiveVadOptions {
  readonly profile?: VoiceVadProfile;
  readonly hangoverMs?: number;
  /** Enables EMA ambient noise-floor tracking to prevent false triggers in noisy rooms. */
  readonly adaptiveNoiseFloor?: boolean;
}

/**
 * Adaptive Voice Activity Detection state machine:
 * - `headset` profile: ~180ms confirmation window, sensitive RMS threshold (0.022) + EMA noise floor.
 * - `speaker` profile while assistant is playing: conservative ~320ms window &
 *   higher RMS threshold (0.068) to reject speaker-to-mic acoustic bleed.
 */
export const MIN_ADAPTIVE_VAD_HANGOVER_MS = 180;

export class AdaptiveVadEngine {
  private profile: VoiceVadProfile;
  private readonly hangoverMs: number;
  private readonly adaptiveNoiseFloor: boolean;

  private speaking = false;
  private activeSpeechMs = 0;
  private silenceMs = 0;
  private noiseFloorRms = 0;
  private turnHangoverMsOverride: number | null = null;

  constructor(options: AdaptiveVadOptions = {}) {
    this.profile = options.profile ?? 'headset';
    this.hangoverMs = options.hangoverMs ?? 550;
    this.adaptiveNoiseFloor = options.adaptiveNoiseFloor ?? true;
  }

  public setProfile(profile: VoiceVadProfile): void {
    this.profile = profile;
  }

  public getProfile(): VoiceVadProfile {
    return this.profile;
  }

  public isSpeaking(): boolean {
    return this.speaking;
  }

  public getNoiseFloorRms(): number {
    return this.noiseFloorRms;
  }

  /**
   * Temporarily narrows the silence hangover for the current utterance only
   * (clamped to `[180, hangoverMs]`), automatically cleared on utterance end/start/reset.
   */
  public setTurnHangoverOverride(hangoverMs: number | null): void {
    if (hangoverMs === null || !Number.isFinite(hangoverMs)) {
      this.turnHangoverMsOverride = null;
      return;
    }
    const minMs = Math.min(MIN_ADAPTIVE_VAD_HANGOVER_MS, this.hangoverMs);
    this.turnHangoverMsOverride = Math.max(minMs, Math.min(this.hangoverMs, Math.round(hangoverMs)));
  }

  public getEffectiveHangoverMs(): number {
    return this.turnHangoverMsOverride ?? this.hangoverMs;
  }

  public reset(): void {
    this.speaking = false;
    this.activeSpeechMs = 0;
    this.silenceMs = 0;
    this.noiseFloorRms = 0;
    this.turnHangoverMsOverride = null;
  }

  public step(
    rms: number,
    frameDurationMs: number,
    ctx: { assistantPlaying: boolean },
  ): VadTransitionEvent {
    const conservative = this.profile === 'speaker' && ctx.assistantPlaying;
    const baseThreshold = conservative ? 0.068 : 0.022;
    const adaptiveBoost =
      this.adaptiveNoiseFloor && !conservative ? Math.min(0.025, this.noiseFloorRms * 1.4) : 0;
    const rmsThreshold = Math.max(baseThreshold, baseThreshold + adaptiveBoost);
    const triggerWindowMs = conservative ? 320 : 180;

    if (!this.speaking) {
      if (rms >= rmsThreshold) {
        this.activeSpeechMs += frameDurationMs;
        if (this.activeSpeechMs >= triggerWindowMs) {
          this.speaking = true;
          this.activeSpeechMs = 0;
          this.silenceMs = 0;
          this.turnHangoverMsOverride = null;
          return 'speech_start';
        }
      } else {
        this.activeSpeechMs = Math.max(0, this.activeSpeechMs - frameDurationMs);
        if (this.adaptiveNoiseFloor && !ctx.assistantPlaying && rms >= 0 && rms < baseThreshold) {
          this.noiseFloorRms =
            this.noiseFloorRms === 0 ? rms : this.noiseFloorRms * 0.92 + rms * 0.08;
        }
      }
      return null;
    }

    // Currently speaking: keep active until `hangoverMs` of sustained silence
    const sustainThreshold = Math.max(
      this.profile === 'speaker' ? 0.02 : 0.014,
      this.adaptiveNoiseFloor ? this.noiseFloorRms * 1.25 : 0,
    );
    if (rms >= sustainThreshold) {
      this.silenceMs = 0;
      return null;
    }

    this.silenceMs += frameDurationMs;
    if (this.silenceMs >= this.getEffectiveHangoverMs()) {
      this.speaking = false;
      this.silenceMs = 0;
      this.activeSpeechMs = 0;
      this.turnHangoverMsOverride = null;
      return 'speech_end';
    }
    return null;
  }
}
