import { clamp } from '../engine/math.js';
import type { VowelViseme } from '../engine/types.js';

export interface LipSyncSampleMutable {
  amplitude: number;
  viseme: VowelViseme;
}

/**
 * Shared zero-allocation WebAudio `AnalyserNode` lip-sync sampler used by both
 * microphone testing (`MicLipSyncAnalyzer`) and live TTS playback (`VoiceSessionController`).
 */
export class AudioLipSyncSampler {
  private analyser: AnalyserNode | null = null;
  private timeData: Uint8Array<ArrayBuffer> | null = null;
  private freqData: Uint8Array<ArrayBuffer> | null = null;
  private readonly noiseFloor: number;
  private readonly gainScale: number;

  constructor(options: { noiseFloor?: number; gainScale?: number } = {}) {
    this.noiseFloor = options.noiseFloor ?? 0.015;
    this.gainScale = options.gainScale ?? 5.2;
  }

  public isAttached(): boolean {
    return this.analyser !== null;
  }

  public attach(analyser: AnalyserNode): void {
    this.analyser = analyser;
    this.timeData = new Uint8Array(new ArrayBuffer(analyser.fftSize));
    this.freqData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
  }

  public detach(): void {
    this.analyser = null;
    this.timeData = null;
    this.freqData = null;
  }

  public sampleInto(out: LipSyncSampleMutable): void {
    if (!this.analyser || !this.timeData || !this.freqData) {
      out.amplitude = 0;
      out.viseme = 'aa';
      return;
    }

    this.analyser.getByteTimeDomainData(this.timeData);
    let sumSq = 0;
    const len = this.timeData.length;
    for (let i = 0; i < len; i += 1) {
      const centered = (this.timeData[i]! - 128) / 128;
      sumSq += centered * centered;
    }
    const rms = Math.sqrt(sumSq / len);
    const gated = rms < this.noiseFloor ? 0 : clamp((rms - this.noiseFloor) * this.gainScale, 0, 1);
    out.amplitude = gated;

    if (gated <= 0.01) {
      return;
    }

    this.analyser.getByteFrequencyData(this.freqData);
    let low = 0;
    let mid = 0;
    let high = 0;
    const bins = this.freqData.length;
    const lowEnd = Math.min(8, bins);
    const midEnd = Math.min(24, bins);
    const highEnd = Math.min(56, bins);

    for (let i = 2; i < lowEnd; i += 1) low += this.freqData[i]!;
    for (let i = lowEnd; i < midEnd; i += 1) mid += this.freqData[i]!;
    for (let i = midEnd; i < highEnd; i += 1) high += this.freqData[i]!;

    low /= Math.max(1, lowEnd - 2);
    mid /= Math.max(1, midEnd - lowEnd);
    high /= Math.max(1, highEnd - midEnd);

    if (high > mid * 0.95 && high > low * 0.75) {
      out.viseme = gated > 0.5 ? 'ee' : 'ih';
    } else if (low > mid * 1.15) {
      out.viseme = gated > 0.45 ? 'oh' : 'ou';
    } else {
      out.viseme = 'aa';
    }
  }
}
