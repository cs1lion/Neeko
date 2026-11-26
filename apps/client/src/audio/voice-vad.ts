import type { VoiceVadProfile } from '@neeko/protocol';

export type VadTransitionEvent = 'speech_start' | 'speech_end' | null;

export interface AdaptiveVadOptions {
  readonly profile?: VoiceVadProfile;
  readonly hangoverMs?: number;
}

/**
 * Adaptive Voice Activity Detection state machine:
 * - `headset` profile: ~180ms confirmation window, sensitive RMS threshold (0.022).
 * - `speaker` profile while assistant is playing: conservative ~320ms window &
 *   higher RMS threshold (0.068) to reject speaker-to-mic acoustic bleed.
 */
export class AdaptiveVadEngine {
  private profile: VoiceVadProfile;
  private readonly hangoverMs: number;

  private speaking = false;
  private activeSpeechMs = 0;
  private silenceMs = 0;

  constructor(options: AdaptiveVadOptions = {}) {
    this.profile = options.profile ?? 'headset';
    this.hangoverMs = options.hangoverMs ?? 550;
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

  public reset(): void {
    this.speaking = false;
    this.activeSpeechMs = 0;
    this.silenceMs = 0;
  }

  public step(
    rms: number,
    frameDurationMs: number,
    ctx: { assistantPlaying: boolean },
  ): VadTransitionEvent {
    const conservative = this.profile === 'speaker' && ctx.assistantPlaying;
    const rmsThreshold = conservative ? 0.068 : 0.022;
    const triggerWindowMs = conservative ? 320 : 180;

    if (!this.speaking) {
      if (rms >= rmsThreshold) {
        this.activeSpeechMs += frameDurationMs;
        if (this.activeSpeechMs >= triggerWindowMs) {
          this.speaking = true;
          this.activeSpeechMs = 0;
          this.silenceMs = 0;
          return 'speech_start';
        }
      } else {
        this.activeSpeechMs = Math.max(0, this.activeSpeechMs - frameDurationMs);
      }
      return null;
    }

    // Currently speaking: keep active until `hangoverMs` of sustained silence
    const sustainThreshold = this.profile === 'speaker' ? 0.02 : 0.014;
    if (rms >= sustainThreshold) {
      this.silenceMs = 0;
      return null;
    }

    this.silenceMs += frameDurationMs;
    if (this.silenceMs >= this.hangoverMs) {
      this.speaking = false;
      this.silenceMs = 0;
      this.activeSpeechMs = 0;
      return 'speech_end';
    }
    return null;
  }
}
