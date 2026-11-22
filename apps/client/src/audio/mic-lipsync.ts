import { clamp } from '../engine/math.js';
import type { VowelViseme } from '../engine/types.js';

export interface MicSampleMutable {
  amplitude: number;
  viseme: VowelViseme;
}

export type MicStartResult =
  | { ok: true }
  | { ok: false; reason: 'insecure_context' | 'unsupported' | 'permission_denied'; message: string };

/**
 * Browser WebAudio `AnalyserNode` microphone lip-sync sampler.
 * Pre-allocates typed arrays once on start so per-frame `sampleInto()` performs
 * ZERO heap allocations in the 60fps `useFrame` hot path.
 */
export class MicLipSyncAnalyzer {
  private audioContext: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private mediaStream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private timeData: Uint8Array<ArrayBuffer> | null = null;
  private freqData: Uint8Array<ArrayBuffer> | null = null;
  private active = false;

  public isActive(): boolean {
    return this.active;
  }

  public static checkSecureContextSupport(): { supported: boolean; reason?: 'insecure_context' | 'unsupported' } {
    if (typeof window === 'undefined') {
      return { supported: false, reason: 'unsupported' };
    }
    if (!window.isSecureContext) {
      return { supported: false, reason: 'insecure_context' };
    }
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      return { supported: false, reason: 'unsupported' };
    }
    return { supported: true };
  }

  public async start(): Promise<MicStartResult> {
    const check = MicLipSyncAnalyzer.checkSecureContextSupport();
    if (!check.supported) {
      if (check.reason === 'insecure_context') {
        return {
          ok: false,
          reason: 'insecure_context',
          message:
            'iOS Safari 要求在 HTTPS 或 localhost 下才开放麦克风。请改用模拟说话测试，或运行 pnpm --filter @neeko/client dev:https 局域网体验。',
        };
      }
      return {
        ok: false,
        reason: 'unsupported',
        message: '当前浏览器不支持麦克风音频采集接口，可使用内置「模拟说话」验证唇形。',
      };
    }

    this.stop();

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });

      const AudioCtxCtor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

      if (!AudioCtxCtor) {
        stream.getTracks().forEach((track) => track.stop());
        return {
          ok: false,
          reason: 'unsupported',
          message: '当前浏览器不支持 Web Audio API。',
        };
      }

      const ctx = new AudioCtxCtor();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.65;

      const source = ctx.createMediaStreamSource(stream);
      source.connect(analyser);

      this.audioContext = ctx;
      this.analyser = analyser;
      this.mediaStream = stream;
      this.sourceNode = source;
      this.timeData = new Uint8Array(new ArrayBuffer(analyser.fftSize));
      this.freqData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
      this.active = true;

      return { ok: true };
    } catch {
      this.stop();
      return {
        ok: false,
        reason: 'permission_denied',
        message: '麦克风权限未授予或被系统中断，可在浏览器地址栏权限设置中重新允许。',
      };
    }
  }

  /**
   * Samples live RMS amplitude & rough formant-band vowel guess into `out` (zero allocation).
   */
  public sampleInto(out: MicSampleMutable): void {
    if (!this.active || !this.analyser || !this.timeData || !this.freqData) {
      out.amplitude = 0;
      out.viseme = 'aa';
      return;
    }

    this.analyser.getByteTimeDomainData(this.timeData);
    let sumSq = 0;
    const len = this.timeData.length;
    for (let i = 0; i < len; i++) {
      const centered = (this.timeData[i]! - 128) / 128;
      sumSq += centered * centered;
    }
    const rms = Math.sqrt(sumSq / len);
    // Noise gate + soft gain curve suitable for conversational phone mic distance
    const gated = rms < 0.018 ? 0 : clamp((rms - 0.018) * 5.2, 0, 1);
    out.amplitude = gated;

    if (gated <= 0.01) {
      return;
    }

    // Coarse 3-band spectral energy heuristic to vary vowel shapes organically
    this.analyser.getByteFrequencyData(this.freqData);
    let low = 0;
    let mid = 0;
    let high = 0;
    const bins = this.freqData.length;
    const lowEnd = Math.min(8, bins);
    const midEnd = Math.min(24, bins);
    const highEnd = Math.min(56, bins);

    for (let i = 2; i < lowEnd; i++) low += this.freqData[i]!;
    for (let i = lowEnd; i < midEnd; i++) mid += this.freqData[i]!;
    for (let i = midEnd; i < highEnd; i++) high += this.freqData[i]!;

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

  public stop(): void {
    this.active = false;
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // Ignore disconnect error on closed context
      }
      this.sourceNode = null;
    }
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((track) => track.stop());
      this.mediaStream = null;
    }
    if (this.audioContext) {
      void this.audioContext.close().catch(() => {});
      this.audioContext = null;
    }
    this.analyser = null;
    this.timeData = null;
    this.freqData = null;
  }
}
