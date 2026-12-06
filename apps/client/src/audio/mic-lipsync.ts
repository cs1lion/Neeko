import { AudioLipSyncSampler, type LipSyncSampleMutable } from './audio-lipsync.js';

export type MicSampleMutable = LipSyncSampleMutable;

export type MicStartResult =
  | { ok: true }
  | { ok: false; reason: 'insecure_context' | 'unsupported' | 'permission_denied'; message: string };

/**
 * Browser WebAudio `AnalyserNode` microphone lip-sync sampler.
 * Delegates FFT vowel sampling to shared zero-allocation `AudioLipSyncSampler`.
 */
export class MicLipSyncAnalyzer {
  private audioContext: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private mediaStream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private readonly sampler = new AudioLipSyncSampler({ noiseFloor: 0.018, gainScale: 5.2 });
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
      this.sampler.attach(analyser);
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

  public sampleInto(out: MicSampleMutable): void {
    if (!this.active) {
      out.amplitude = 0;
      out.viseme = 'aa';
      if (out.weights) {
        out.weights.aa = 0;
        out.weights.ih = 0;
        out.weights.ou = 0;
        out.weights.ee = 0;
        out.weights.oh = 0;
      }
      return;
    }
    this.sampler.sampleInto(out);
  }

  public stop(): void {
    this.active = false;
    this.sampler.detach();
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
  }
}
