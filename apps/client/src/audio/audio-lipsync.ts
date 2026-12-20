import { clamp } from '../engine/math.js';
import type { VisemeWeightMap, VowelViseme } from '../engine/types.js';
import { MfccLipSyncAnalyzer } from './mfcc-lipsync.js';
import { isVoiceProfileCompatibleWithSampleRate, type NeekoVoiceProfile } from './neeko-voice-profile.js';
import { VisemeCausalLipSyncAdapter } from './viseme-causal-adapter.js';
import { CAUSAL_FFT_SIZE, CAUSAL_FEATURE_DIMS, CAUSAL_SAMPLE_RATE, extractCausalFrameFeatures } from './viseme-causal-features.js';

export interface LipSyncSampleMutable {
  amplitude: number;
  viseme: VowelViseme;
  weights?: VisemeWeightMap;
}

export interface AudioLipSyncSamplerOptions {
  readonly noiseFloor?: number;
  readonly gainScale?: number;
  readonly sampleRateHz?: number;
}

/**
 * Shared zero-allocation WebAudio `AnalyserNode` lip-sync sampler used by both
 * microphone testing (`MicLipSyncAnalyzer`) and live TTS playback (`VoiceSessionController`).
 * Delegates spectral vowel classification to `MfccLipSyncAnalyzer` (Mel-filterbank + DCT).
 */
export class AudioLipSyncSampler {
  private analyser: AnalyserNode | null = null;
  private timeData: Uint8Array<ArrayBuffer> | null = null;
  private floatTimeData: Float32Array<ArrayBuffer> | null = null;
  private byteFreqData: Uint8Array<ArrayBuffer> | null = null;
  private floatFreqData: Float32Array<ArrayBuffer> | null = null;
  private readonly noiseFloor: number;
  private readonly gainScale: number;
  private readonly defaultSampleRateHz: number;
  private readonly mfccAnalyzer: MfccLipSyncAnalyzer;
  private readonly scratchWeights: VisemeWeightMap = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  private voiceProfile: NeekoVoiceProfile | null = null;
  private voiceProfileActive = false;
  private causalAdapter: VisemeCausalLipSyncAdapter | null = null;
  private attachedSampleRateHz = 0;
  private readonly causalFrame = new Float32Array(CAUSAL_FFT_SIZE);
  private readonly causalScratch = new Float32Array(CAUSAL_FEATURE_DIMS);

  constructor(options: AudioLipSyncSamplerOptions = {}) {
    this.noiseFloor = options.noiseFloor ?? 0.015;
    this.gainScale = options.gainScale ?? 5.2;
    this.defaultSampleRateHz = options.sampleRateHz ?? 48_000;
    this.mfccAnalyzer = new MfccLipSyncAnalyzer();
  }

  public isAttached(): boolean {
    return this.analyser !== null;
  }

  public attach(analyser: AnalyserNode): void {
    this.analyser = analyser;
    const fftSize = Math.max(32, analyser.fftSize || 256);
    const bins = Math.max(16, analyser.frequencyBinCount || fftSize / 2);
    this.timeData = new Uint8Array(new ArrayBuffer(fftSize));
    this.floatTimeData = new Float32Array(new ArrayBuffer(fftSize * 4));
    this.byteFreqData = new Uint8Array(new ArrayBuffer(bins));
    this.floatFreqData = new Float32Array(new ArrayBuffer(bins * 4));

    const ctxRate = (analyser as { context?: { sampleRate?: number } }).context?.sampleRate;
    const sampleRateHz =
      typeof ctxRate === 'number' && Number.isFinite(ctxRate) && ctxRate > 0
        ? ctxRate
        : this.defaultSampleRateHz;
    this.mfccAnalyzer.configure(bins, sampleRateHz);
    this.attachedSampleRateHz = sampleRateHz;
    // WebAudio analysers run at the native AudioContext rate (48 kHz / 44.1 kHz on desktop).
    // Re-evaluate the profile after every (re)attach so a sample-rate mismatch falls back to
    // default centroids instead of applying a feature space the runtime never produces.
    this.applyVoiceProfileToAnalyzer();
  }

  public detach(): void {
    this.analyser = null;
    this.timeData = null;
    this.floatTimeData = null;
    this.byteFreqData = null;
    this.floatFreqData = null;
    this.attachedSampleRateHz = 0;
    this.mfccAnalyzer.reset();
  }

  /** Attach an optional Causal V3 adapter that overrides the MFCC vowel path. */
  public attachCausalAdapter(adapter: VisemeCausalLipSyncAdapter): void {
    this.causalAdapter = adapter;
  }

  public detachCausalAdapter(): void {
    this.causalAdapter = null;
  }

  public getCausalAdapter(): VisemeCausalLipSyncAdapter | null {
    return this.causalAdapter;
  }

  public getMfccAnalyzer(): MfccLipSyncAnalyzer {
    return this.mfccAnalyzer;
  }

  public getVoiceProfile(): NeekoVoiceProfile | null {
    return this.voiceProfile;
  }

  /** True only when the stored profile's calibration rate matches the attached analyser. */
  public isVoiceProfileActive(): boolean {
    return this.voiceProfileActive;
  }

  public setVoiceProfile(profile: NeekoVoiceProfile | null): void {
    this.voiceProfile = profile;
    this.applyVoiceProfileToAnalyzer();
  }

  private applyVoiceProfileToAnalyzer(): void {
    if (!this.mfccAnalyzer.isConfigured()) {
      this.voiceProfileActive = false;
      return;
    }
    const profile = this.voiceProfile;
    if (!profile) {
      this.voiceProfileActive = false;
      this.mfccAnalyzer.applyCustomCentroids(undefined);
      return;
    }
    const runtimeRate = this.mfccAnalyzer.getSampleRateHz();
    if (isVoiceProfileCompatibleWithSampleRate(profile, runtimeRate)) {
      this.voiceProfileActive = true;
      this.mfccAnalyzer.applyCustomCentroids(profile.centroids);
    } else {
      this.voiceProfileActive = false;
      this.mfccAnalyzer.applyCustomCentroids(undefined);
    }
  }

  public sampleInto(out: LipSyncSampleMutable): void {
    if (!this.analyser || !this.timeData || !this.floatTimeData || !this.byteFreqData || !this.floatFreqData) {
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

    const rms = this.computeTimeDomainRms();
    const gated = rms < this.noiseFloor ? 0 : clamp((rms - this.noiseFloor) * this.gainScale, 0, 1);
    out.amplitude = gated;

    // Opt-in Causal V3 path: compatible sample rate, enough frame, and a confident
    // frame are required. Anything else (load failed, timeout, low confidence,
    // incompatible rate) falls through to the released MFCC spectral classifier.
    const adapter = this.causalAdapter;
    if (
      adapter &&
      this.floatTimeData.length >= CAUSAL_FFT_SIZE &&
      Math.abs(this.attachedSampleRateHz - CAUSAL_SAMPLE_RATE) <= 100
    ) {
      const src = this.floatTimeData;
      for (let i = 0; i < CAUSAL_FFT_SIZE; i += 1) this.causalFrame[i] = src[i] ?? 0;
      extractCausalFrameFeatures(this.causalFrame, this.causalScratch);
      adapter.feedFrame(this.causalScratch);
      if (adapter.isLastConfident()) {
        adapter.sampleInto(out);
        return;
      }
    }

    if (gated <= 0.01) {
      if (out.weights) {
        out.weights.aa = 0;
        out.weights.ih = 0;
        out.weights.ou = 0;
        out.weights.ee = 0;
        out.weights.oh = 0;
      }
      return;
    }

    this.readFrequencyDbInto(this.floatFreqData);
    const targetWeights = out.weights ?? this.scratchWeights;
    out.viseme = this.mfccAnalyzer.processFloatFrequencyData(
      this.floatFreqData,
      targetWeights,
      gated,
    );
  }

  private computeTimeDomainRms(): number {
    const analyser = this.analyser!;
    if (typeof analyser.getFloatTimeDomainData === 'function' && this.floatTimeData) {
      analyser.getFloatTimeDomainData(this.floatTimeData);
      let sumSq = 0;
      const len = this.floatTimeData.length;
      for (let i = 0; i < len; i += 1) {
        const s = this.floatTimeData[i]!;
        sumSq += s * s;
      }
      return Math.sqrt(sumSq / Math.max(1, len));
    }

    if (typeof analyser.getByteTimeDomainData === 'function' && this.timeData) {
      analyser.getByteTimeDomainData(this.timeData);
      let sumSq = 0;
      const len = this.timeData.length;
      for (let i = 0; i < len; i += 1) {
        const centered = (this.timeData[i]! - 128) / 128;
        sumSq += centered * centered;
      }
      return Math.sqrt(sumSq / Math.max(1, len));
    }

    return 0;
  }

  private readFrequencyDbInto(outDb: Float32Array<ArrayBuffer>): void {
    const analyser = this.analyser!;
    if (typeof analyser.getFloatFrequencyData === 'function') {
      analyser.getFloatFrequencyData(outDb);
      return;
    }
    if (typeof analyser.getByteFrequencyData === 'function' && this.byteFreqData) {
      analyser.getByteFrequencyData(this.byteFreqData);
      const minDb = typeof analyser.minDecibels === 'number' ? analyser.minDecibels : -100;
      const maxDb = typeof analyser.maxDecibels === 'number' ? analyser.maxDecibels : -30;
      const span = Math.max(1, maxDb - minDb);
      for (let i = 0; i < outDb.length; i += 1) {
        outDb[i] = minDb + (this.byteFreqData[i]! / 255) * span;
      }
      return;
    }
    outDb.fill(-100);
  }
}
