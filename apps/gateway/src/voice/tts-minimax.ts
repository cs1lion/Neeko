import type {
  TtsStreamProvider,
  TtsStreamSession,
  TtsVoiceConfig,
  TtsWordTimestamp,
} from '@neeko/protocol';
import {
  createProxyAwareWebSocket,
  extractWebSocketErrorMessage,
  sanitizeDiagnosticError,
  type ProxyWebSocketFactory,
} from './ws-proxy.js';

export type MiniMaxTtsTransportMode = 'wss' | 'https';
export type MiniMaxSubtitleType = 'word' | 'word_streaming';

export interface MiniMaxTtsOptions {
  readonly apiKey: string;
  readonly transport?: MiniMaxTtsTransportMode;
  /**
   * When true, routes synthesis through per-segment HTTPS SSE so mid-turn
   * `<seg voice/speed/>` prosody shifts take effect on every sentence (D-M8-2).
   */
  readonly segmentProsody?: boolean;
  /**
   * Optional window (ms) in WSS mode to wait for Segment 0's `voiceEmotion` /
   * `speechSpeed` before sending `task_start` (clamped to `[0, 200]`, default `0`).
   */
  readonly firstSegmentWaitMs?: number;
  /**
   * Request MiniMax word-level subtitles (`subtitle_enable: true` +
   * `subtitle_type`) and forward `data.subtitle.timestamped_words[]` through the
   * session's `onWordTimeline` callback. Default off: the Fish path and the
   * existing MiniMax audio-only path are unchanged unless this is explicitly set.
   */
  readonly subtitleTimestamps?: boolean;
  /** Subtitle granularity; defaults to `word` on HTTPS and `word_streaming` on WSS. */
  readonly subtitleType?: MiniMaxSubtitleType;
  readonly model?: string;
  readonly wsUrl?: string;
  readonly httpUrl?: string;
  readonly fetchFn?: typeof fetch;
  readonly createSocket?: ProxyWebSocketFactory;
  readonly connectTimeoutMs?: number;
  readonly finishTimeoutMs?: number;
  readonly httpTimeoutMs?: number;
}

const DEFAULT_MINIMAX_WS_URL = 'wss://api.minimaxi.com/ws/v1/t2a_v2';
const DEFAULT_MINIMAX_HTTP_URL = 'https://api.minimaxi.com/v1/t2a_v2';

const MINIMAX_EMOTIONS = new Set([
  'happy',
  'sad',
  'angry',
  'fearful',
  'disgusted',
  'surprised',
  'neutral',
]);

const MINIMAX_EMOTION_ALIASES: Readonly<Record<string, string>> = {
  relaxed: 'happy',
  calm: 'happy',
  cozy: 'happy',
  blush: 'happy',
  shy: 'happy',
  embarrassed: 'happy',
  cheerful: 'happy',
  joy: 'happy',
  joyful: 'happy',
  excited: 'happy',
  amused: 'happy',
  warm: 'happy',
  soft: 'happy',
  gentle: 'happy',
  focused: 'neutral',
  serious: 'neutral',
  whisper: 'neutral',
  sorrow: 'sad',
  down: 'sad',
  upset: 'sad',
  sleepy: 'sad',
  mad: 'angry',
  annoyed: 'angry',
  furious: 'angry',
  pout: 'angry',
  shocked: 'surprised',
  amazed: 'surprised',
  confused: 'surprised',
  curious: 'surprised',
  afraid: 'fearful',
  scared: 'fearful',
  nervous: 'fearful',
};

export function resolveMiniMaxEmotion(raw?: string): string | undefined {
  if (!raw) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (MINIMAX_EMOTIONS.has(normalized)) return normalized;
  if (Object.hasOwn(MINIMAX_EMOTION_ALIASES, normalized)) {
    return MINIMAX_EMOTION_ALIASES[normalized];
  }
  return undefined;
}

function decodeHexToUint8Array(hex: string): Uint8Array {
  const clean = hex.trim();
  if (!clean) return new Uint8Array(0);
  const buf = Buffer.from(clean, 'hex');
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function toNonNegInt(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value);
}

function toCharOffset(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return -1;
  const int = Math.round(value);
  return int >= 0 ? int : -1;
}

/**
 * Normalize a MiniMax `data.subtitle.timestamped_words[]` payload into
 * protocol `TtsWordTimestamp` entries. Defensive against: missing/non-string
 * words, non-numeric or negative times, reversed begin/end, zero-duration words,
 * unsorted order, and duplicated entries. Invalid character offsets are
 * reported as `-1` rather than dropped (the word itself may still be usable).
 */
export function normalizeMiniMaxWordTimestamps(raw: unknown): TtsWordTimestamp[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: TtsWordTimestamp[] = [];
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const word = typeof record.word === 'string' ? record.word.trim() : '';
    if (!word) continue;
    const beginMs = toNonNegInt(record.time_begin);
    const endMs = toNonNegInt(record.time_end);
    if (beginMs === null || endMs === null) continue;
    const orderedBegin = Math.min(beginMs, endMs);
    const orderedEnd = Math.max(beginMs, endMs);
    if (orderedEnd <= orderedBegin) continue; // zero/negative duration: unusable alignment
    const charBegin = toCharOffset(record.word_begin);
    const charEnd = toCharOffset(record.word_end);
    const dedupeKey = `${word}@${orderedBegin}:${orderedEnd}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push({ word, beginMs: orderedBegin, endMs: orderedEnd, charBegin, charEnd });
  }
  out.sort((a, b) => a.beginMs - b.beginMs || a.endMs - b.endMs);
  return out;
}

/**
 * MiniMax streaming TTS adapter supporting both `wss` (`t2a_v2` WebSocket) and
 * `https` (`t2a_v2` `stream: true` SSE over `proxy-fetch.ts`).
 * - Serializes HTTPS `pushTextDelta` segments sequentially so sentence audio never interleaves.
 * - Attaches `close` listeners & `.catch(() => {})` on `donePromise` to avoid Node 22 crashes/hangs.
 */
export class MiniMaxTtsStreamProvider implements TtsStreamProvider {
  public readonly providerId = 'minimax-tts';
  private readonly apiKey: string;
  private readonly transport: MiniMaxTtsTransportMode;
  private readonly segmentProsody: boolean;
  private readonly firstSegmentWaitMs: number;
  private readonly model: string;
  private readonly wsUrl: string;
  private readonly httpUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly createSocket: ProxyWebSocketFactory;
  private readonly connectTimeoutMs: number;
  private readonly finishTimeoutMs: number;
  private readonly httpTimeoutMs: number;
  private readonly subtitleTimestamps: boolean;
  private readonly subtitleType: MiniMaxSubtitleType;

  constructor(options: MiniMaxTtsOptions) {
    this.apiKey = options.apiKey;
    this.transport = options.transport ?? 'wss';
    this.segmentProsody = options.segmentProsody === true;
    this.firstSegmentWaitMs =
      typeof options.firstSegmentWaitMs === 'number' && Number.isFinite(options.firstSegmentWaitMs)
        ? Math.min(200, Math.max(0, Math.floor(options.firstSegmentWaitMs)))
        : 0;
    this.subtitleTimestamps = options.subtitleTimestamps === true;
    this.subtitleType =
      options.subtitleType ?? (this.transport === 'https' ? 'word' : 'word_streaming');
    this.model = options.model || 'speech-2.6-turbo';
    this.wsUrl = options.wsUrl || DEFAULT_MINIMAX_WS_URL;
    this.httpUrl = options.httpUrl || DEFAULT_MINIMAX_HTTP_URL;
    this.fetchFn = options.fetchFn ?? fetch;
    this.createSocket =
      options.createSocket ?? ((url, init) => createProxyAwareWebSocket(url, init));
    this.connectTimeoutMs = Math.max(50, options.connectTimeoutMs ?? 5_000);
    this.finishTimeoutMs = Math.max(50, options.finishTimeoutMs ?? 8_000);
    this.httpTimeoutMs = Math.max(50, options.httpTimeoutMs ?? 12_000);
  }

  private subtitleRequestFields(): Record<string, unknown> {
    if (!this.subtitleTimestamps) return {};
    return {
      subtitle_enable: true,
      subtitle_type: this.subtitleType,
    };
  }

  public async connect(turnId: number, config: TtsVoiceConfig): Promise<TtsStreamSession> {
    if (this.transport === 'https' || this.segmentProsody) {
      return this.connectHttpsStream(turnId, config);
    }
    return this.connectWsStream(turnId, config);
  }

  private async connectHttpsStream(turnId: number, config: TtsVoiceConfig): Promise<TtsStreamSession> {
    const chunkHandlers = new Set<(pcm: Uint8Array, seq: number) => void>();
    const errorHandlers = new Set<(err: Error) => void>();
    const wordHandlers = new Set<
      (words: readonly TtsWordTimestamp[], segmentId: number | null) => void
    >();
    const abortCtrl = new AbortController();
    let aborted = false;
    let seq = 0;
    let sendChain: Promise<void> = Promise.resolve();
    const model = config.model || this.model;
    const sampleRate = config.sampleRateHz ?? 24_000;

    const sendSegment = async (
      segmentText: string,
      segmentProsody?: { readonly emotion?: string; readonly speed?: number },
    ) => {
      if (aborted || !segmentText.trim()) return;
      try {
        const segmentEmotion = resolveMiniMaxEmotion(segmentProsody?.emotion);
        const resolvedEmotion = segmentEmotion ?? resolveMiniMaxEmotion(config.emotion);
        const rawSpeed =
          segmentProsody?.speed !== undefined &&
          Number.isFinite(segmentProsody.speed)
            ? segmentProsody.speed
            : config.speed ?? 1;
        const speed = Math.min(2, Math.max(0.5, rawSpeed));
        const requestSignal =
          typeof AbortSignal.any === 'function'
            ? AbortSignal.any([abortCtrl.signal, AbortSignal.timeout(this.httpTimeoutMs)])
            : abortCtrl.signal;
        const res = await this.fetchFn(this.httpUrl, {
          method: 'POST',
          signal: requestSignal,
          headers: {
            'content-type': 'application/json',
            Authorization: `Bearer ${this.apiKey}`,
          },
          body: JSON.stringify({
            model,
            text: segmentText,
            stream: true,
            ...this.subtitleRequestFields(),
            voice_setting: {
              voice_id: config.voiceId,
              speed,
              ...(resolvedEmotion ? { emotion: resolvedEmotion } : {}),
            },
            audio_setting: {
              sample_rate: sampleRate,
              format: 'pcm',
              channel: 1,
            },
          }),
        });

        if (!res.ok) {
          throw new Error(`MiniMax TTS HTTPS ${res.status}`);
        }
        if (!res.body) return;

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let sseBuf = '';
        while (!aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          sseBuf += decoder.decode(value, { stream: true });
          const lines = sseBuf.split(/\r?\n/);
          sseBuf = lines.pop() ?? '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) continue;
            const jsonText = trimmed.slice('data:'.length).trim();
            if (!jsonText || jsonText === '[DONE]') continue;
            try {
              const payload = JSON.parse(jsonText) as {
                data?: { audio?: string; subtitle?: { timestamped_words?: unknown } };
                base_resp?: { status_code?: number; status_msg?: string };
              };
              if (payload.base_resp?.status_code && payload.base_resp.status_code !== 0) {
                throw new Error(payload.base_resp.status_msg ?? 'MiniMax error');
              }
              const hex = payload.data?.audio;
              if (hex) {
                const pcm = decodeHexToUint8Array(hex);
                if (pcm.byteLength > 0 && !aborted) {
                  const chunkSeq = seq++;
                  for (const cb of chunkHandlers) cb(pcm, chunkSeq);
                }
              }
              const words = normalizeMiniMaxWordTimestamps(
                payload.data?.subtitle?.timestamped_words,
              );
              if (words.length > 0 && !aborted) {
                for (const cb of wordHandlers) cb(words, null);
              }
            } catch (err) {
              if (err instanceof SyntaxError) continue;
              throw err;
            }
          }
        }
      } catch (err) {
        if (aborted) return;
        const wrapped = new Error(sanitizeDiagnosticError(err));
        for (const cb of errorHandlers) cb(wrapped);
      }
    };

    return {
      turnId,
      pushTextDelta: async (delta, segmentProsody) => {
        if (aborted || !delta.trim()) return;
        sendChain = sendChain.then(() => sendSegment(delta, segmentProsody));
        await sendChain;
      },
      finishText: async () => {
        if (aborted) return;
        await sendChain;
      },
      abort: async () => {
        aborted = true;
        abortCtrl.abort();
      },
      onPcmChunk: (cb) => {
        chunkHandlers.add(cb);
        return () => chunkHandlers.delete(cb);
      },
      onError: (cb) => {
        errorHandlers.add(cb);
        return () => errorHandlers.delete(cb);
      },
      onWordTimeline: (cb) => {
        wordHandlers.add(cb);
        return () => wordHandlers.delete(cb);
      },
    };
  }

  private async connectWsStream(turnId: number, config: TtsVoiceConfig): Promise<TtsStreamSession> {
    const chunkHandlers = new Set<(pcm: Uint8Array, seq: number) => void>();
    const errorHandlers = new Set<(err: Error) => void>();
    const wordHandlers = new Set<
      (words: readonly TtsWordTimestamp[], segmentId: number | null) => void
    >();
    const model = config.model || this.model;
    const sampleRate = config.sampleRateHz ?? 24_000;

    const sock = this.createSocket(this.wsUrl, {
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
      },
    });

    let aborted = false;
    let finished = false;
    let started = false;
    let seq = 0;
    let streamError: Error | null = null;

    let resolveDone!: () => void;
    let rejectDone!: (err: Error) => void;
    const donePromise = new Promise<void>((resolve, reject) => {
      resolveDone = resolve;
      rejectDone = reject;
    });
    donePromise.catch(() => {});

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          sock.close(1000, 'connect_timeout');
        } catch {
          // ignore
        }
        reject(new Error(`MiniMax WS handshake timed out after ${this.connectTimeoutMs}ms`));
      }, this.connectTimeoutMs);
      timer.unref?.();
      const onOpen = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const onError = (ev: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(
          new Error(
            sanitizeDiagnosticError(extractWebSocketErrorMessage(ev, 'MiniMax WS handshake failed')),
          ),
        );
      };
      const onClose = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('MiniMax WS closed during handshake'));
      };
      const cleanup = () => {
        clearTimeout(timer);
        sock.removeEventListener('open', onOpen);
        sock.removeEventListener('error', onError);
        sock.removeEventListener('close', onClose);
      };
      sock.addEventListener('open', onOpen);
      sock.addEventListener('error', onError);
      sock.addEventListener('close', onClose);
    });

    let resolveStarted!: () => void;
    let rejectStarted!: (err: Error) => void;
    const startedPromise = new Promise<void>((resolve, reject) => {
      resolveStarted = resolve;
      rejectStarted = reject;
    });
    startedPromise.catch(() => {});

    const failStream = (err: Error) => {
      if (aborted || finished) return;
      finished = true;
      streamError = err;
      cleanupListeners();
      for (const cb of errorHandlers) cb(err);
      if (!started) rejectStarted(err);
      rejectDone(err);
    };

    const onMessage = (ev: unknown) => {
      if (aborted || finished) return;
      const raw = (ev as { data?: unknown })?.data;
      if (typeof raw !== 'string') return;
      try {
        const msg = JSON.parse(raw) as {
          event?: string;
          data?: { audio?: string; subtitle?: { timestamped_words?: unknown } };
          base_resp?: { status_code?: number; status_msg?: string };
        };
        if (msg.base_resp?.status_code && msg.base_resp.status_code !== 0) {
          failStream(new Error(sanitizeDiagnosticError(msg.base_resp.status_msg ?? 'MiniMax WS error')));
          return;
        }
        if (msg.event === 'task_started') {
          started = true;
          resolveStarted();
        }
        if (msg.data?.audio) {
          const pcm = decodeHexToUint8Array(msg.data.audio);
          if (pcm.byteLength > 0) {
            const chunkSeq = seq++;
            for (const cb of chunkHandlers) cb(pcm, chunkSeq);
          }
        }
        const words = normalizeMiniMaxWordTimestamps(msg.data?.subtitle?.timestamped_words);
        if (words.length > 0) {
          for (const cb of wordHandlers) cb(words, null);
        }
        if (msg.event === 'task_finished') {
          finished = true;
          cleanupListeners();
          sock.close(1000, 'done');
          resolveDone();
        }
      } catch {
        // ignore non-JSON
      }
    };

    const onError = (ev: unknown) => {
      failStream(
        new Error(sanitizeDiagnosticError(extractWebSocketErrorMessage(ev, 'MiniMax WS error'))),
      );
    };

    const onClose = () => {
      if (!finished && !aborted) {
        failStream(new Error('MiniMax WS closed unexpectedly'));
      }
    };

    let finishTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanupListeners = () => {
      if (finishTimer !== null) {
        clearTimeout(finishTimer);
        finishTimer = null;
      }
      sock.removeEventListener('message', onMessage);
      sock.removeEventListener('error', onError);
      sock.removeEventListener('close', onClose);
    };

    sock.addEventListener('message', onMessage);
    sock.addEventListener('error', onError);
    sock.addEventListener('close', onClose);

    let taskStartSent = false;
    let startTimeout: ReturnType<typeof setTimeout> | null = null;
    let firstSegWaitTimer: ReturnType<typeof setTimeout> | null = null;

    const sendTaskStartOnce = (segmentProsody?: { readonly emotion?: string; readonly speed?: number }) => {
      if (taskStartSent || aborted || finished) return;
      taskStartSent = true;
      if (firstSegWaitTimer !== null) {
        clearTimeout(firstSegWaitTimer);
        firstSegWaitTimer = null;
      }
      const resolvedEmotion =
        resolveMiniMaxEmotion(segmentProsody?.emotion) ?? resolveMiniMaxEmotion(config.emotion);
      const rawSpeed =
        segmentProsody?.speed !== undefined && Number.isFinite(segmentProsody.speed)
          ? segmentProsody.speed
          : config.speed ?? 1;
      const speed = Math.min(2, Math.max(0.5, rawSpeed));
      sock.send(
        JSON.stringify({
          event: 'task_start',
          model,
          ...this.subtitleRequestFields(),
          voice_setting: {
            voice_id: config.voiceId,
            speed,
            ...(resolvedEmotion ? { emotion: resolvedEmotion } : {}),
          },
          audio_setting: {
            sample_rate: sampleRate,
            format: 'pcm',
            channel: 1,
          },
        }),
      );
      startTimeout = setTimeout(() => {
        if (!started && !aborted && !finished) {
          failStream(new Error('MiniMax WS task_start acknowledgement timed out'));
        }
      }, 3_000);
      startTimeout.unref?.();
    };

    const ensureTaskStarted = async (segmentProsody?: { readonly emotion?: string; readonly speed?: number }) => {
      sendTaskStartOnce(segmentProsody);
      try {
        await startedPromise;
      } finally {
        if (startTimeout !== null) {
          clearTimeout(startTimeout);
          startTimeout = null;
        }
      }
    };

    if (this.firstSegmentWaitMs > 0) {
      firstSegWaitTimer = setTimeout(() => {
        firstSegWaitTimer = null;
        sendTaskStartOnce();
      }, this.firstSegmentWaitMs);
      firstSegWaitTimer.unref?.();
    } else {
      await ensureTaskStarted();
    }

    return {
      turnId,
      pushTextDelta: async (delta, segmentProsody) => {
        if (aborted || finished || !delta) return;
        await ensureTaskStarted(segmentProsody);
        if (aborted || finished) return;
        sock.send(JSON.stringify({ event: 'task_continue', text: delta }));
      },
      finishText: async () => {
        if (aborted) return;
        if (streamError) throw streamError;
        if (finished) return;
        if (!taskStartSent) {
          await ensureTaskStarted();
        }
        if (aborted || finished) return;
        sock.send(JSON.stringify({ event: 'task_finish' }));
        if (finishTimer === null) {
          finishTimer = setTimeout(() => {
            if (!finished && !aborted) {
              failStream(new Error(`MiniMax WS task_finished timed out after ${this.finishTimeoutMs}ms`));
              try {
                sock.close(1000, 'finish_timeout');
              } catch {
                // ignore
              }
            }
          }, this.finishTimeoutMs);
          finishTimer.unref?.();
        }
        await donePromise;
      },
      abort: async () => {
        if (aborted) return;
        aborted = true;
        if (firstSegWaitTimer !== null) {
          clearTimeout(firstSegWaitTimer);
          firstSegWaitTimer = null;
        }
        if (startTimeout !== null) {
          clearTimeout(startTimeout);
          startTimeout = null;
        }
        cleanupListeners();
        try {
          sock.close(1000, 'barge-in');
        } catch {
          // ignore
        }
        if (!started) resolveStarted();
        resolveDone();
      },
      onPcmChunk: (cb) => {
        chunkHandlers.add(cb);
        return () => chunkHandlers.delete(cb);
      },
      onError: (cb) => {
        errorHandlers.add(cb);
        return () => errorHandlers.delete(cb);
      },
      onWordTimeline: (cb) => {
        wordHandlers.add(cb);
        return () => wordHandlers.delete(cb);
      },
    };
  }
}
