import type { VowelWeights } from "../engine/types.js";

export interface LipSyncSample {
  speaking: boolean;
  mouthOpenY: number;
  mouthForm: number;
  vowels: VowelWeights;
}

export type LipSyncMode = "off" | "mic" | "demo" | "file" | "manual" | "external";

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Signal Layer: Real-time Web Audio AEIOU Formant Lip-Sync Analyzer.
 * Supports:
 *   1. Live Microphone input (MediaDevices + Web Audio AnalyserNode FFT formant estimation)
 *   2. Built-in expressive multi-syllable AEIOU Demo Speech cadence
 *   3. Local audio file upload & playback lip-sync (.mp3/.wav/.ogg/.m4a)
 *   4. Manual single-vowel test mode (click A/E/I/O/U in Studio to inspect shapes live)
 *   5. External MediaElement / AudioNode / sample injection
 */
export class AudioLipSyncDriver {
  private mode: LipSyncMode = "off";
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private stream: MediaStream | null = null;
  private sourceNode: AudioNode | null = null;
  private audioEl: HTMLAudioElement | null = null;
  private audioObjectUrl: string | null = null;
  private audioFileName = "";
  private timeData: Float32Array<ArrayBuffer> | null = null;
  private freqData: Float32Array<ArrayBuffer> | null = null;
  private demoStartMs = 0;
  private manualVowel: keyof VowelWeights | null = null;
  private externalSample: LipSyncSample | null = null;

  getMode(): LipSyncMode {
    return this.mode;
  }

  getManualVowel(): keyof VowelWeights | null {
    return this.manualVowel;
  }

  getLoadedFileName(): string {
    return this.audioFileName;
  }

  async startMicrophone(): Promise<void> {
    this.stop();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    const ctx = new AudioContext();
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.5;
    src.connect(analyser);

    this.stream = stream;
    this.audioCtx = ctx;
    this.sourceNode = src;
    this.analyser = analyser;
    this.timeData = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
    this.freqData = new Float32Array(new ArrayBuffer(analyser.frequencyBinCount * 4));
    this.mode = "mic";
  }

  async loadAudioFile(file: File): Promise<void> {
    this.stop();
    const url = URL.createObjectURL(file);
    const el = new Audio(url);
    el.crossOrigin = "anonymous";
    el.loop = false;

    const ctx = new AudioContext();
    const src = ctx.createMediaElementSource(el);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.45;
    src.connect(analyser);
    analyser.connect(ctx.destination);

    this.audioObjectUrl = url;
    this.audioEl = el;
    this.audioFileName = file.name;
    this.audioCtx = ctx;
    this.sourceNode = src;
    this.analyser = analyser;
    this.timeData = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
    this.freqData = new Float32Array(new ArrayBuffer(analyser.frequencyBinCount * 4));
    this.mode = "file";

    el.addEventListener("ended", () => {
      if (this.mode === "file") {
        // Keep file ready for replay; pause automatically silences mouth
      }
    });

    await ctx.resume();
    await el.play();
  }

  async replayAudioFile(): Promise<void> {
    if (!this.audioEl || !this.audioCtx) return;
    await this.audioCtx.resume();
    this.audioEl.currentTime = 0;
    await this.audioEl.play();
  }

  attachAudioElement(audioEl: HTMLAudioElement): void {
    this.stop();
    const ctx = new AudioContext();
    const src = ctx.createMediaElementSource(audioEl);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.45;
    src.connect(analyser);
    analyser.connect(ctx.destination);

    this.audioCtx = ctx;
    this.sourceNode = src;
    this.analyser = analyser;
    this.timeData = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
    this.freqData = new Float32Array(new ArrayBuffer(analyser.frequencyBinCount * 4));
    this.mode = "mic";
  }

  startDemoSpeech(): void {
    this.stop();
    this.demoStartMs = performance.now();
    this.mode = "demo";
  }

  setManualVowel(vowel: keyof VowelWeights | null): void {
    if (vowel === null) {
      if (this.mode === "manual") {
        this.manualVowel = null;
        this.mode = "off";
      }
      return;
    }
    if (this.mode !== "manual") {
      this.stop();
    }
    this.manualVowel = vowel;
    this.mode = "manual";
  }

  pushExternalSample(sample: LipSyncSample): void {
    this.externalSample = sample;
    this.mode = "external";
  }

  stop(): void {
    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl.src = "";
      this.audioEl = null;
    }
    if (this.audioObjectUrl) {
      URL.revokeObjectURL(this.audioObjectUrl);
      this.audioObjectUrl = null;
    }
    this.audioFileName = "";
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // ignore
      }
      this.sourceNode = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    if (this.audioCtx) {
      void this.audioCtx.close();
      this.audioCtx = null;
    }
    this.analyser = null;
    this.timeData = null;
    this.freqData = null;
    this.externalSample = null;
    this.manualVowel = null;
    this.mode = "off";
  }

  sample(nowMs: number): LipSyncSample {
    if (this.mode === "off") {
      return {
        speaking: false,
        mouthOpenY: 0,
        mouthForm: 0.15,
        vowels: { a: 0, e: 0, i: 0, u: 0, o: 0 },
      };
    }

    if (this.mode === "manual" && this.manualVowel) {
      const vowels: VowelWeights = { a: 0, e: 0, i: 0, u: 0, o: 0 };
      vowels[this.manualVowel] = 1.0;
      const openMap: Record<keyof VowelWeights, number> = {
        a: 0.85,
        e: 0.66,
        i: 0.56,
        u: 0.62,
        o: 0.84,
      };
      const formMap: Record<keyof VowelWeights, number> = {
        a: 0.2,
        e: 0.55,
        i: 0.65,
        u: -0.35,
        o: -0.25,
      };
      return {
        speaking: true,
        mouthOpenY: openMap[this.manualVowel],
        mouthForm: formMap[this.manualVowel],
        vowels,
      };
    }

    if (this.mode === "external" && this.externalSample) {
      return this.externalSample;
    }

    if (this.mode === "demo") {
      return this.sampleDemoSpeech((nowMs - this.demoStartMs) * 0.001);
    }

    if (this.mode === "file" && this.audioEl && (this.audioEl.paused || this.audioEl.ended)) {
      return {
        speaking: false,
        mouthOpenY: 0,
        mouthForm: 0.15,
        vowels: { a: 0, e: 0, i: 0, u: 0, o: 0 },
      };
    }

    // Live FFT formant band estimation (mic or local audio file)
    if (!this.analyser || !this.timeData || !this.freqData || !this.audioCtx) {
      return { speaking: false, mouthOpenY: 0, mouthForm: 0.15, vowels: { a: 0, e: 0, i: 0, u: 0, o: 0 } };
    }

    this.analyser.getFloatTimeDomainData(this.timeData);
    this.analyser.getFloatFrequencyData(this.freqData);

    let sumSq = 0;
    for (let i = 0; i < this.timeData.length; i++) {
      const s = this.timeData[i] ?? 0;
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / this.timeData.length);
    const noiseFloor = this.mode === "file" ? 0.006 : 0.012;
    const gainMul = this.mode === "file" ? 6.5 : 8.2;
    const energy = clamp((rms - noiseFloor) * gainMul, 0, 1);
    const speaking = energy > 0.035;

    if (!speaking) {
      return {
        speaking: false,
        mouthOpenY: 0,
        mouthForm: 0.15,
        vowels: { a: 0, e: 0, i: 0, u: 0, o: 0 },
      };
    }

    const binHz = this.audioCtx.sampleRate / this.analyser.fftSize;
    const bandPower = (loHz: number, hiHz: number): number => {
      const i0 = Math.max(1, Math.floor(loHz / binHz));
      const i1 = Math.min(this.freqData!.length - 1, Math.ceil(hiHz / binHz));
      let acc = 0;
      for (let i = i0; i <= i1; i++) {
        acc += Math.pow(10, clamp(this.freqData![i] ?? -100, -100, 0) / 20);
      }
      return acc / Math.max(1, i1 - i0 + 1);
    };

    const bLow = bandPower(220, 450);
    const bF1 = bandPower(450, 850);
    const bF2L = bandPower(850, 1450);
    const bF2H = bandPower(1450, 2600);
    const bF3 = bandPower(2600, 4200);
    const total = bLow + bF1 + bF2L + bF2H + bF3 + 1e-6;

    const rLow = bLow / total;
    const rF1 = bF1 / total;
    const rF2L = bF2L / total;
    const rF2H = bF2H / total;
    const rF3 = bF3 / total;

    const rawA = Math.max(0, rF1 * 1.45 + rF2L * 1.0 - rLow * 0.35);
    const rawE = Math.max(0, rF1 * 0.65 + rF2H * 1.55 + rF3 * 0.45);
    const rawI = Math.max(0, rLow * 0.7 + rF2H * 1.15 + rF3 * 1.65 - rF1 * 0.4);
    const rawU = Math.max(0, rLow * 1.75 + rF2L * 0.5 - rF2H * 0.55);
    const rawO = Math.max(0, rF1 * 1.25 + rLow * 0.85 + rF2L * 0.65 - rF2H * 0.6);

    const vSum = rawA + rawE + rawI + rawU + rawO + 1e-5;
    const vowels: VowelWeights = {
      a: rawA / vSum,
      e: rawE / vSum,
      i: rawI / vSum,
      u: rawU / vSum,
      o: rawO / vSum,
    };

    const mouthForm = clamp((vowels.i + vowels.e) * 0.82 - (vowels.u + vowels.o) * 0.6 + 0.14, -1, 1);
    return {
      speaking: true,
      mouthOpenY: Math.pow(energy, 0.82),
      mouthForm,
      vowels,
    };
  }

  /**
   * Natural conversational anime speech cadence with fast-attack / soft-release envelopes,
   * stressed vs. unstressed syllables, consonant dips, and phrase breaths.
   */
  private sampleDemoSpeech(t: number): LipSyncSample {
    const seq: Array<{ v: keyof VowelWeights; dur: number; amp: number; nextDip?: boolean }> = [
      { v: "e", dur: 0.18, amp: 0.58 },
      { v: "a", dur: 0.24, amp: 0.86 },
      { v: "i", dur: 0.19, amp: 0.52 },
      { v: "o", dur: 0.28, amp: 0.82 },
      { v: "u", dur: 0.20, amp: 0.58 },
      { v: "a", dur: 0.14, amp: 0.0 }, // short consonant/breath pause
      { v: "a", dur: 0.22, amp: 0.78 },
      { v: "e", dur: 0.21, amp: 0.66 },
      { v: "i", dur: 0.17, amp: 0.48 },
      { v: "a", dur: 0.26, amp: 0.90 },
      { v: "o", dur: 0.24, amp: 0.74 },
      { v: "u", dur: 0.22, amp: 0.55 },
      { v: "a", dur: 0.36, amp: 0.0 }, // natural phrase pause
    ];
    const totalDur = seq.reduce((acc, s) => acc + s.dur, 0);
    let local = t % totalDur;
    let cur = seq[0]!;
    let u = 0;
    for (const item of seq) {
      if (local <= item.dur) {
        cur = item;
        u = local / item.dur;
        break;
      }
      local -= item.dur;
    }

    // Asymmetric syllable envelope: crisp attack (first 26%), gentle release (last 74%)
    let env = 0;
    if (cur.amp > 0) {
      if (u < 0.26) {
        const k = u / 0.26;
        env = Math.sin(k * Math.PI * 0.5);
      } else {
        const k = (u - 0.26) / 0.74;
        env = Math.cos(k * Math.PI * 0.5);
        env = Math.pow(Math.max(0, env), 1.15);
      }
    }

    const open = cur.amp * env;
    const vowels: VowelWeights = { a: 0, e: 0, i: 0, u: 0, o: 0 };
    if (open > 0.025) {
      vowels[cur.v] = 1.0;
    }
    const mouthForm =
      cur.v === "i" || cur.v === "e" ? 0.52 : cur.v === "u" || cur.v === "o" ? -0.32 : 0.2;
    return {
      speaking: open > 0.025,
      mouthOpenY: open,
      mouthForm,
      vowels,
    };
  }
}
