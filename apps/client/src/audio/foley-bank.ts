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

/**
 * Lightweight on-demand sound bank for `/audio/foley/manifest.json` 24kHz micro-voice clips.
 * Rotates `_01/_02/_03` variants per category and enforces a per-category cooldown.
 */
export class FoleySoundBank {
  private readonly manifestUrl: string;
  private readonly sampleRateHz: number;
  private readonly cooldownMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly nowMs: () => number;

  private entries: FoleyManifestEntry[] = [];
  private manifestLoaded = false;
  private manifestPromise: Promise<readonly FoleyManifestEntry[]> | null = null;
  private readonly pcmCache = new Map<string, Uint8Array>();
  private readonly inFlight = new Map<string, Promise<Uint8Array | null>>();
  private readonly rotationCursor = new Map<FoleyCategory, number>();
  private readonly lastPlayedAtMs = new Map<FoleyCategory, number>();

  constructor(options: FoleySoundBankOptions = {}) {
    this.manifestUrl = options.manifestUrl ?? '/audio/foley/manifest.json';
    this.sampleRateHz = options.sampleRateHz ?? 24_000;
    this.cooldownMs = options.cooldownMs ?? 2_200;
    this.fetchFn = options.fetchFn ?? ((...args) => globalThis.fetch(...args));
    this.nowMs = options.nowMs ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  }

  public async prefetchManifest(): Promise<readonly FoleyManifestEntry[]> {
    if (this.manifestLoaded) return this.entries;
    if (this.manifestPromise) return this.manifestPromise;

    this.manifestPromise = (async () => {
      try {
        const res = await this.fetchFn(this.manifestUrl);
        if (!res.ok) {
          this.manifestLoaded = true;
          this.entries = [];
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
        this.manifestLoaded = true;
        this.entries = [];
        return [];
      }
    })();

    return this.manifestPromise;
  }

  public pickNextEntry(
    category: FoleyCategory,
    outfit?: VoiceBodyOutfit,
    cooldownOverrideMs?: number,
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
    this.rotationCursor.set(category, idx + 1);
    this.lastPlayedAtMs.set(category, now);
    return candidates[idx] ?? null;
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
    if (!audioContext || audioContext.state !== 'running') {
      return false;
    }
    if (!this.manifestLoaded) {
      await this.prefetchManifest();
    }
    const entry = this.pickNextEntry(category, outfit, cooldownOverrideMs);
    if (!entry) return false;
    const pcm = await this.fetchPcm(entry);
    if (!pcm || audioContext.state !== 'running') return false;

    const samples = decodePcm24LeToFloat32(pcm);
    if (samples.length === 0) return false;
    const buffer = audioContext.createBuffer(1, samples.length, this.sampleRateHz);
    buffer.getChannelData(0).set(samples);
    const source = audioContext.createBufferSource();
    source.buffer = buffer;
    source.connect(audioContext.destination);
    source.start();
    return true;
  }

  public clear(): void {
    this.pcmCache.clear();
    this.lastPlayedAtMs.clear();
    this.rotationCursor.clear();
  }
}
