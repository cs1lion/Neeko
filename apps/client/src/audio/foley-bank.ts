import type { VoiceBodyOutfit } from '@neeko/protocol';

export type FoleyCategory =
  | 'breath_inhale'
  | 'breath_exhale'
  | 'sigh_warm'
  | 'sigh_pout'
  | 'backchannel_uhhuh'
  | 'backchannel_curious'
  | 'backchannel_empathy'
  | 'thinking_hum'
  | 'work_mutter'
  | 'aha_found'
  | 'emotion_giggle'
  | 'emotion_gasp'
  | 'emotion_shy'
  | 'emotion_pout'
  | 'interrupted_oh'
  | 'off_duty_yawn'
  | 'off_duty_whisper';

export const FOLEY_CATEGORIES: readonly FoleyCategory[] = [
  'breath_inhale',
  'breath_exhale',
  'sigh_warm',
  'sigh_pout',
  'backchannel_uhhuh',
  'backchannel_curious',
  'backchannel_empathy',
  'thinking_hum',
  'work_mutter',
  'aha_found',
  'emotion_giggle',
  'emotion_gasp',
  'emotion_shy',
  'emotion_pout',
  'interrupted_oh',
  'off_duty_yawn',
  'off_duty_whisper',
] as const;

const FOLEY_CATEGORY_SET = new Set<string>(FOLEY_CATEGORIES);

export function isFoleyCategory(value: unknown): value is FoleyCategory {
  return typeof value === 'string' && FOLEY_CATEGORY_SET.has(value);
}

export interface FoleyManifestEntry {
  readonly id: string;
  readonly category: FoleyCategory;
  readonly text: string;
  readonly durationMs: number;
  readonly mood: string;
  readonly gainDb?: number;
  readonly outfitFilter?: VoiceBodyOutfit | null;
  readonly audioUrl: string;
  readonly byteLength: number;
}

export interface FoleySoundBankOptions {
  readonly manifestUrl?: string;
  readonly sampleRateHz?: number;
  readonly cooldownMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly nowMs?: () => number;
  /**
   * Optional shared audio sink (e.g. `playbackAnalyser`) so Foley playback
   * drives the same 5-vowel lip-sync AnalyserNode without extra FFT work (M8.3).
   */
  readonly getOutputNode?: () => AudioNode | null;
}

/**
 * Decodes 24kHz signed 16-bit little-endian PCM bytes into normalized [-1, 1] Float32 samples.
 */
export function decodePcm24LeToFloat32(pcmBytes: Uint8Array): Float32Array {
  const sampleCount = Math.floor(pcmBytes.byteLength / 2);
  const out = new Float32Array(sampleCount);
  const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, sampleCount * 2);
  for (let i = 0; i < sampleCount; i += 1) {
    out[i] = view.getInt16(i * 2, true) / 32_768;
  }
  return out;
}

const DEFAULT_FOLEY_FADE_OUT_MS = 28;
const MIN_FOLEY_FADE_OUT_MS = 25;
const MAX_FOLEY_FADE_OUT_MS = 30;

export interface FoleyPlayResult {
  readonly played: boolean;
  readonly durationMs: number;
  readonly entry: FoleyManifestEntry | null;
}

interface ActiveFoleyPlayback {
  readonly source: AudioBufferSourceNode;
  readonly gainNode: GainNode | null;
  readonly ctx: AudioContext;
  cleanupTimer: ReturnType<typeof setTimeout> | null;
}

/**
 * Lightweight on-demand sound bank for `/audio/foley/manifest.json` 24kHz micro-voice clips.
 * Rotates `_01/_02/_03` variants per category, enforces a per-category cooldown recorded only
 * after playback actually starts, and fades out smoothly (25-30ms GainNode ramp) on interrupt.
 */
export class FoleySoundBank {
  private readonly manifestUrl: string;
  private readonly sampleRateHz: number;
  private readonly cooldownMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly nowMs: () => number;
  private readonly getOutputNode?: () => AudioNode | null;

  private entries: FoleyManifestEntry[] = [];
  private manifestLoaded = false;
  private manifestPromise: Promise<readonly FoleyManifestEntry[]> | null = null;
  private readonly pcmCache = new Map<string, Uint8Array>();
  private readonly inFlight = new Map<string, Promise<Uint8Array | null>>();
  private readonly rotationCursor = new Map<FoleyCategory, number>();
  private readonly lastPlayedAtMs = new Map<FoleyCategory, number>();
  private activePlayback: ActiveFoleyPlayback | null = null;

  constructor(options: FoleySoundBankOptions = {}) {
    this.manifestUrl = options.manifestUrl ?? '/audio/foley/manifest.json';
    this.sampleRateHz = options.sampleRateHz ?? 24_000;
    this.cooldownMs = options.cooldownMs ?? 2_200;
    this.fetchFn = options.fetchFn ?? ((...args) => globalThis.fetch(...args));
    this.nowMs = options.nowMs ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
    this.getOutputNode = options.getOutputNode;
  }

  public async prefetchManifest(): Promise<readonly FoleyManifestEntry[]> {
    if (this.manifestLoaded) return this.entries;
    if (this.manifestPromise) return this.manifestPromise;

    this.manifestPromise = (async () => {
      try {
        const res = await this.fetchFn(this.manifestUrl);
        if (!res.ok) {
          return [];
        }
        const raw = (await res.json()) as FoleyManifestEntry[];
        this.entries = Array.isArray(raw)
          ? raw.filter(
              (item) =>
                typeof item?.id === 'string' &&
                item.id.length > 0 &&
                typeof item?.category === 'string' &&
                typeof item?.audioUrl === 'string' &&
                item.audioUrl.length > 0,
            )
          : [];
        this.manifestLoaded = true;
        return this.entries;
      } catch {
        return [];
      } finally {
        this.manifestPromise = null;
      }
    })();

    return this.manifestPromise;
  }

  public pickNextEntry(
    category: FoleyCategory,
    outfit?: VoiceBodyOutfit,
    cooldownOverrideMs?: number,
    recordCooldown = true,
  ): FoleyManifestEntry | null {
    const candidates = this.entries.filter(
      (entry) =>
        entry.category === category &&
        (entry.outfitFilter == null || outfit === undefined || entry.outfitFilter === outfit),
    );
    if (candidates.length === 0) return null;

    const cooldown = cooldownOverrideMs ?? this.cooldownMs;
    const now = this.nowMs();
    const prevPlayed = this.lastPlayedAtMs.get(category);
    if (prevPlayed !== undefined && now - prevPlayed < cooldown) {
      return null;
    }

    const idx = (this.rotationCursor.get(category) ?? 0) % candidates.length;
    if (recordCooldown) {
      this.rotationCursor.set(category, idx + 1);
      this.lastPlayedAtMs.set(category, now);
    }
    return candidates[idx] ?? null;
  }

  public isPlaying(): boolean {
    return this.activePlayback !== null;
  }

  public getLastPlayedAtMs(category: FoleyCategory): number | undefined {
    return this.lastPlayedAtMs.get(category);
  }

  private cleanupPlaybackHandle(handle: ActiveFoleyPlayback): void {
    if (handle.cleanupTimer !== null) {
      clearTimeout(handle.cleanupTimer);
      handle.cleanupTimer = null;
    }
    try {
      handle.source.disconnect?.();
      handle.gainNode?.disconnect?.();
    } catch {
      // Ignore disconnect errors on closed/mock AudioContext nodes
    }
    if (this.activePlayback === handle) {
      this.activePlayback = null;
    }
  }

  /**
   * Interrupts any active foley clip with a smooth 25-30ms GainNode fade-out
   * so mid-clip preemption never produces an audible click/pop.
   */
  public stop(fadeOutMs = DEFAULT_FOLEY_FADE_OUT_MS): void {
    const active = this.activePlayback;
    if (!active) return;
    this.activePlayback = null;

    if (active.cleanupTimer !== null) {
      clearTimeout(active.cleanupTimer);
      active.cleanupTimer = null;
    }

    if (active.gainNode && active.ctx.state === 'running' && fadeOutMs > 0) {
      const clampedFadeMs = Math.min(MAX_FOLEY_FADE_OUT_MS, Math.max(MIN_FOLEY_FADE_OUT_MS, fadeOutMs));
      const fadeSec = clampedFadeMs / 1000;
      const now = typeof active.ctx.currentTime === 'number' ? active.ctx.currentTime : 0;
      const gainParam = active.gainNode.gain;
      try {
        if (typeof gainParam.cancelScheduledValues === 'function') {
          gainParam.cancelScheduledValues(now);
        }
        if (typeof gainParam.setValueAtTime === 'function') {
          gainParam.setValueAtTime(gainParam.value, now);
        }
        if (typeof gainParam.linearRampToValueAtTime === 'function') {
          gainParam.linearRampToValueAtTime(0, now + fadeSec);
        } else {
          gainParam.value = 0;
        }
        if (typeof active.source.stop === 'function') {
          active.source.stop(now + fadeSec + 0.002);
        }
      } catch {
        // Fallback cleanup below
      }
      active.cleanupTimer = setTimeout(() => {
        this.cleanupPlaybackHandle(active);
      }, clampedFadeMs + 5);
      return;
    }

    try {
      active.source.stop?.();
    } catch {
      // Ignore stop errors if source already ended
    }
    this.cleanupPlaybackHandle(active);
  }

  public async fetchPcm(entry: FoleyManifestEntry): Promise<Uint8Array | null> {
    const cached = this.pcmCache.get(entry.id);
    if (cached) return cached;
    const inflight = this.inFlight.get(entry.id);
    if (inflight) return inflight;

    const p = (async () => {
      try {
        const res = await this.fetchFn(entry.audioUrl);
        if (!res.ok) return null;
        const buf = new Uint8Array(await res.arrayBuffer());
        if (buf.byteLength < 2) return null;
        this.pcmCache.set(entry.id, buf);
        return buf;
      } catch {
        return null;
      } finally {
        this.inFlight.delete(entry.id);
      }
    })();
    this.inFlight.set(entry.id, p);
    return p;
  }

  public async playCategory(
    category: FoleyCategory,
    audioContext: AudioContext | null,
    outfit?: VoiceBodyOutfit,
    cooldownOverrideMs?: number,
  ): Promise<boolean> {
    const res = await this.playCategoryWithMeta(category, audioContext, outfit, cooldownOverrideMs);
    return res.played;
  }

  public async playCategoryWithMeta(
    category: FoleyCategory,
    audioContext: AudioContext | null,
    outfit?: VoiceBodyOutfit,
    cooldownOverrideMs?: number,
    outputNodeOverride?: AudioNode | null,
  ): Promise<FoleyPlayResult> {
    if (!audioContext || audioContext.state !== 'running') {
      return { played: false, durationMs: 0, entry: null };
    }
    if (!this.manifestLoaded) {
      await this.prefetchManifest();
    }
    const entry = this.pickNextEntry(category, outfit, cooldownOverrideMs, false);
    if (!entry) return { played: false, durationMs: 0, entry: null };
    const pcm = await this.fetchPcm(entry);
    if (!pcm || audioContext.state !== 'running') {
      return { played: false, durationMs: 0, entry: null };
    }

    const samples = decodePcm24LeToFloat32(pcm);
    if (samples.length === 0) {
      return { played: false, durationMs: 0, entry: null };
    }

    // Fade out any previous foley clip before starting the new one
    this.stop(DEFAULT_FOLEY_FADE_OUT_MS);
    if (audioContext.state !== 'running') {
      return { played: false, durationMs: 0, entry: null };
    }

    const buffer = audioContext.createBuffer(1, samples.length, this.sampleRateHz);
    buffer.getChannelData(0).set(samples);
    const source = audioContext.createBufferSource();
    source.buffer = buffer;

    const targetSink: AudioNode =
      outputNodeOverride ?? this.getOutputNode?.() ?? audioContext.destination;
    let gainNode: GainNode | null = null;
    if (typeof audioContext.createGain === 'function') {
      gainNode = audioContext.createGain();
      const linearGain =
        typeof entry.gainDb === 'number' && Number.isFinite(entry.gainDb)
          ? Math.min(1.5, Math.max(0.05, Math.pow(10, entry.gainDb / 20)))
          : 1;
      const nowAudio = typeof audioContext.currentTime === 'number' ? audioContext.currentTime : 0;
      if (typeof gainNode.gain.setValueAtTime === 'function') {
        gainNode.gain.setValueAtTime(linearGain, nowAudio);
      } else {
        gainNode.gain.value = linearGain;
      }
      source.connect(gainNode);
      gainNode.connect(targetSink);
    } else {
      source.connect(targetSink);
    }

    const handle: ActiveFoleyPlayback = {
      source,
      gainNode,
      ctx: audioContext,
      cleanupTimer: null,
    };
    try {
      source.onended = () => {
        if (this.activePlayback === handle) {
          this.cleanupPlaybackHandle(handle);
        }
      };
    } catch {
      // Ignore read-only onended in minimal mock AudioBufferSourceNode
    }

    try {
      source.start();
    } catch {
      this.cleanupPlaybackHandle(handle);
      return { played: false, durationMs: 0, entry: null };
    }

    // Record cooldown & advance variant cursor ONLY AFTER playback actually starts
    this.rotationCursor.set(category, (this.rotationCursor.get(category) ?? 0) + 1);
    this.lastPlayedAtMs.set(category, this.nowMs());
    this.activePlayback = handle;

    const computedDurationMs = Math.round((samples.length / this.sampleRateHz) * 1000);
    const durationMs = entry.durationMs > 0 ? entry.durationMs : computedDurationMs;
    return { played: true, durationMs, entry };
  }

  public clear(): void {
    this.stop(0);
    this.pcmCache.clear();
    this.lastPlayedAtMs.clear();
    this.rotationCursor.clear();
  }
}
