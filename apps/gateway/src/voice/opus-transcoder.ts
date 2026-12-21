import { spawn } from 'node:child_process';
import type { TtsStreamProvider, TtsVoiceConfig } from '@neeko/protocol';

export interface OpusTranscodeOptions {
  readonly sampleRateHz?: 16_000 | 24_000;
  readonly ffmpegPath?: string;
  readonly timeoutMs?: number;
}

export interface OpusAudioResult {
  readonly opus: Buffer;
  readonly durationMs: number;
}

const DEFAULT_SAMPLE_RATE_HZ = 24_000;
const DEFAULT_FFMPEG_TIMEOUT_MS = 20_000;
const MAX_STDERR_BYTES = 4_096;

/**
 * Transcodes raw mono 16-bit little-endian PCM into an Ogg/Opus voice message
 * payload compatible with Feishu `im.v1.file.create` (`file_type: 'opus'`).
 */
export async function transcodePcmToOpus(
  pcm: Buffer,
  options: OpusTranscodeOptions = {},
): Promise<OpusAudioResult> {
  if (pcm.byteLength === 0) {
    throw new Error('Cannot transcode empty PCM buffer to Opus');
  }
  const sampleRateHz = options.sampleRateHz ?? DEFAULT_SAMPLE_RATE_HZ;
  if (!Number.isFinite(sampleRateHz) || sampleRateHz <= 0) {
    throw new Error(`Invalid PCM sampleRateHz: ${String(sampleRateHz)}`);
  }
  const durationMs = Math.max(1_000, Math.round((pcm.byteLength / 2 / sampleRateHz) * 1000));
  const ffmpegPath = options.ffmpegPath?.trim() || 'ffmpeg';
  const timeoutMs = Math.max(1_000, options.timeoutMs ?? DEFAULT_FFMPEG_TIMEOUT_MS);

  const opus = await new Promise<Buffer>((resolve, reject) => {
    const child = spawn(
      ffmpegPath,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        's16le',
        '-ar',
        String(Math.round(sampleRateHz)),
        '-ac',
        '1',
        '-i',
        'pipe:0',
        '-c:a',
        'libopus',
        '-application',
        'voip',
        '-b:a',
        '32k',
        '-vbr',
        'on',
        '-f',
        'ogg',
        'pipe:1',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );

    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let errBytes = 0;
    let settled = false;

    const finishError = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    };

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finishError(new Error(`ffmpeg opus transcode timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();

    child.stdout.on('data', (chunk: Buffer) => {
      outChunks.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (errBytes < MAX_STDERR_BYTES) {
        const slice = chunk.subarray(0, MAX_STDERR_BYTES - errBytes);
        errChunks.push(slice);
        errBytes += slice.byteLength;
      }
    });
    child.on('error', (err) => {
      finishError(new Error(`ffmpeg spawn failed: ${err.message}`));
    });
    child.stdin.on('error', (err) => {
      // EPIPE can happen if ffmpeg exits early; close handler reports stderr.
      if ((err as NodeJS.ErrnoException).code !== 'EPIPE') {
        finishError(new Error(`ffmpeg stdin error: ${err.message}`));
      }
    });
    child.on('close', (code) => {
      if (settled) return;
      if (code !== 0) {
        const stderrText = Buffer.concat(errChunks).toString('utf8').trim();
        finishError(
          new Error(
            `ffmpeg opus transcode exited with code ${String(code)}${stderrText ? `: ${stderrText.slice(0, 300)}` : ''}`,
          ),
        );
        return;
      }
      const output = Buffer.concat(outChunks);
      if (output.byteLength === 0) {
        finishError(new Error('ffmpeg opus transcode produced empty output'));
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(output);
    });

    child.stdin.end(pcm);
  });

  return { opus, durationMs };
}

/**
 * Synthesizes spoken text through the configured streaming TTS provider and
 * transcodes the resulting PCM into an Ogg/Opus voice message payload.
 */
export async function synthesizeTextToOpus(
  provider: TtsStreamProvider,
  text: string,
  config: TtsVoiceConfig,
  options: OpusTranscodeOptions = {},
): Promise<OpusAudioResult> {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error('Cannot synthesize empty voice text');
  }
  const sampleRateHz: 16_000 | 24_000 =
    config.sampleRateHz ?? options.sampleRateHz ?? DEFAULT_SAMPLE_RATE_HZ;
  const turnId = Math.abs(Date.now()) % 1_000_000;
  const session = await provider.connect(turnId, { ...config, sampleRateHz });

  const chunks: Buffer[] = [];
  let streamError: Error | null = null;
  const offChunk = session.onPcmChunk((pcm) => {
    chunks.push(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
  });
  const offError = session.onError((err) => {
    if (!streamError) {
      streamError = err;
    }
  });

  try {
    await session.pushTextDelta(trimmed);
    await session.finishText();
  } catch (err) {
    await session.abort().catch(() => undefined);
    throw err;
  } finally {
    offChunk();
    offError();
  }

  if (streamError) {
    throw streamError;
  }
  const pcm = Buffer.concat(chunks);
  if (pcm.byteLength === 0) {
    throw new Error('TTS synthesis produced zero PCM bytes');
  }
  return transcodePcmToOpus(pcm, { ...options, sampleRateHz });
}
