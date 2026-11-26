import { clamp } from '../engine/math.js';

/**
 * Downsample Float32 [-1, 1] audio at `sourceSampleRateHz` (e.g. 48000) to
 * Int16 PCM at `targetSampleRateHz` (e.g. 16000) using linear interpolation.
 */
export function downsampleLinearInt16(
  input: Float32Array,
  sourceSampleRateHz: number,
  targetSampleRateHz: number,
): Int16Array {
  if (input.length === 0 || sourceSampleRateHz <= 0 || targetSampleRateHz <= 0) {
    return new Int16Array(0);
  }
  const ratio = sourceSampleRateHz / targetSampleRateHz;
  const outLength = Math.max(1, Math.floor(input.length / ratio));
  const out = new Int16Array(outLength);

  for (let i = 0; i < outLength; i += 1) {
    const srcPos = i * ratio;
    const idx0 = Math.floor(srcPos);
    const idx1 = Math.min(idx0 + 1, input.length - 1);
    const frac = srcPos - idx0;
    const sample = clamp(input[idx0]! + (input[idx1]! - input[idx0]!) * frac, -1, 1);
    out[i] = sample < 0 ? Math.round(sample * 32_768) : Math.round(sample * 32_767);
  }
  return out;
}

/**
 * Upsample Int16 PCM at `sourceSampleRateHz` (e.g. 24000) to Float32 [-1, 1]
 * at `targetSampleRateHz` (e.g. 48000) using linear interpolation.
 */
export function upsampleLinearFloat32(
  input: Int16Array,
  sourceSampleRateHz: number,
  targetSampleRateHz: number,
): Float32Array {
  if (input.length === 0 || sourceSampleRateHz <= 0 || targetSampleRateHz <= 0) {
    return new Float32Array(0);
  }
  const ratio = sourceSampleRateHz / targetSampleRateHz;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLength);

  for (let i = 0; i < outLength; i += 1) {
    const srcPos = i * ratio;
    const idx0 = Math.min(Math.floor(srcPos), input.length - 1);
    const idx1 = Math.min(idx0 + 1, input.length - 1);
    const frac = srcPos - idx0;
    const s0 = input[idx0]! / 32_768;
    const s1 = input[idx1]! / 32_768;
    out[i] = clamp(s0 + (s1 - s0) * frac, -1, 1);
  }
  return out;
}

/**
 * Fixed-capacity Float32 ring buffer with zero runtime allocations.
 */
export class PcmRingBuffer {
  private readonly buf: Float32Array;
  private readPos = 0;
  private writePos = 0;
  private count = 0;

  constructor(capacitySamples: number) {
    this.buf = new Float32Array(Math.max(1, capacitySamples));
  }

  public get available(): number {
    return this.count;
  }

  public get capacity(): number {
    return this.buf.length;
  }

  public clear(): void {
    this.readPos = 0;
    this.writePos = 0;
    this.count = 0;
  }

  public push(samples: Float32Array): void {
    const cap = this.buf.length;
    for (let i = 0; i < samples.length; i += 1) {
      if (this.count === cap) {
        this.readPos = (this.readPos + 1) % cap;
        this.count -= 1;
      }
      this.buf[this.writePos] = samples[i]!;
      this.writePos = (this.writePos + 1) % cap;
      this.count += 1;
    }
  }

  public popInto(dest: Float32Array): number {
    const toRead = Math.min(dest.length, this.count);
    const cap = this.buf.length;
    for (let i = 0; i < toRead; i += 1) {
      dest[i] = this.buf[this.readPos]!;
      this.readPos = (this.readPos + 1) % cap;
    }
    this.count -= toRead;
    if (toRead < dest.length) {
      dest.fill(0, toRead);
    }
    return toRead;
  }
}

export interface PlaybackQueuePlayerOptions {
  readonly sourceSampleRateHz?: number;
  readonly outputSampleRateHz: number;
  readonly fadeInMs?: number;
  readonly capacitySeconds?: number;
}

/**
 * Pure-TS mirror of `voice-playback-processor.js` logic: resamples 24kHz PCM16
 * into native `outputSampleRateHz`, applies 150ms fade-in to aid iOS AEC convergence,
 * and measures `playedMs` strictly from actually consumed output samples.
 */
export class PlaybackQueuePlayer {
  private readonly sourceSampleRateHz: number;
  private readonly outputSampleRateHz: number;
  private readonly fadeInSamples: number;
  private readonly ring: PcmRingBuffer;

  private activeTurnId = 0;
  private consumedSamples = 0;

  constructor(options: PlaybackQueuePlayerOptions) {
    this.sourceSampleRateHz = options.sourceSampleRateHz ?? 24_000;
    this.outputSampleRateHz = options.outputSampleRateHz;
    const fadeInMs = options.fadeInMs ?? 150;
    this.fadeInSamples = Math.max(0, Math.round((this.outputSampleRateHz * fadeInMs) / 1000));
    const capacitySec = options.capacitySeconds ?? 45;
    this.ring = new PcmRingBuffer(Math.max(1024, Math.round(this.outputSampleRateHz * capacitySec)));
  }

  public getTurnId(): number {
    return this.activeTurnId;
  }

  public getPlayedMs(): number {
    return Math.round((this.consumedSamples / this.outputSampleRateHz) * 1000);
  }

  public clear(newTurnId = 0): void {
    this.activeTurnId = newTurnId;
    this.consumedSamples = 0;
    this.ring.clear();
  }

  public enqueuePcm16(turnId: number, pcm16: Int16Array): void {
    if (turnId !== this.activeTurnId) {
      this.clear(turnId);
    }
    const upsampled = upsampleLinearFloat32(
      pcm16,
      this.sourceSampleRateHz,
      this.outputSampleRateHz,
    );
    this.ring.push(upsampled);
  }

  public readOutputBlock(dest: Float32Array): number {
    const read = this.ring.popInto(dest);
    if (read <= 0) return 0;

    if (this.fadeInSamples > 0 && this.consumedSamples < this.fadeInSamples) {
      for (let i = 0; i < read; i += 1) {
        const sampleIndex = this.consumedSamples + i;
        if (sampleIndex >= this.fadeInSamples) break;
        const gain = sampleIndex / this.fadeInSamples;
        dest[i] = dest[i]! * gain;
      }
    }
    this.consumedSamples += read;
    return read;
  }
}
