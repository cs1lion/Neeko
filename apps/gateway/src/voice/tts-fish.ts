import type { TtsStreamProvider, TtsStreamSession, TtsVoiceConfig } from '@neeko/protocol';
import {
  createProxyAwareWebSocket,
  extractWebSocketErrorMessage,
  sanitizeDiagnosticError,
  type ProxyWebSocketFactory,
} from './ws-proxy.js';
import { resolveFishEmotionTag, sanitizeTtsText } from './tts-text-sanitizer.js';

export type FishAudioModel = 's2-pro' | 's2.1-pro' | 's2.1-pro-free' | (string & {});

function classifyFishWsError(rawMessage: string, model: string): Error {
  const sanitized = sanitizeDiagnosticError(rawMessage);
  if (/\b429\b|too many requests|rate.?limit/i.test(sanitized)) {
    return new Error(
      `Fish Audio HTTP 429 rate-limited (concurrency cap reached for model=${model}): ${sanitized}`,
    );
  }
  if (/\b402\b|payment required|insufficient|balance/i.test(sanitized)) {
    return new Error(
      `Fish Audio HTTP 402 insufficient balance or free window ended (check NEEKO_FISH_MODEL=${model} or balance): ${sanitized}`,
    );
  }
  return new Error(sanitized);
}

export interface FishAudioTtsOptions {
  readonly apiKey: string;
  readonly model?: FishAudioModel;
  readonly wsUrl?: string;
  readonly createSocket?: ProxyWebSocketFactory;
  /** Prosody speed multiplier (0.5–2.0). Defaults to 1.15. */
  readonly speed?: number | string;
  readonly connectTimeoutMs?: number;
  readonly finishTimeoutMs?: number;
}

const DEFAULT_FISH_WS_URL = 'wss://api.fish.audio/v1/tts/live';
export const DEFAULT_FISH_SPEED = 1.15;
export const MIN_FISH_SPEED = 0.5;
export const MAX_FISH_SPEED = 2.0;

/** Clamp `NEEKO_FISH_SPEED` into the supported 0.5–2.0 window; invalid input falls back to 1.15. */
export function resolveFishSpeechSpeed(raw?: number | string): number {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_FISH_SPEED;
  const value = typeof raw === 'number' ? raw : Number.parseFloat(String(raw).trim());
  if (!Number.isFinite(value)) return DEFAULT_FISH_SPEED;
  return Math.min(MAX_FISH_SPEED, Math.max(MIN_FISH_SPEED, value));
}

/**
 * Minimal self-contained MessagePack encoder (null, bool, int, float64, str, bin, array, map)
 * for Fish Audio live WebSocket frames without adding lockfile dependencies.
 */
export function encodeMsgpack(value: unknown): Uint8Array {
  const bytes: number[] = [];

  const writeUint16 = (n: number) => {
    bytes.push((n >> 8) & 0xff, n & 0xff);
  };
  const writeUint32 = (n: number) => {
    bytes.push((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
  };

  const write = (val: unknown): void => {
    if (val === null || val === undefined) {
      bytes.push(0xc0);
      return;
    }
    if (typeof val === 'boolean') {
      bytes.push(val ? 0xc3 : 0xc2);
      return;
    }
    if (typeof val === 'number') {
      if (Number.isInteger(val) && val >= 0 && val <= 0x7f) {
        bytes.push(val);
      } else if (Number.isInteger(val) && val >= -32 && val < 0) {
        bytes.push(val & 0xff);
      } else if (Number.isInteger(val) && val >= 0 && val <= 0xffff_ffff) {
        bytes.push(0xce);
        writeUint32(val);
      } else {
        bytes.push(0xcb);
        const buf = new ArrayBuffer(8);
        new DataView(buf).setFloat64(0, val, false);
        for (const b of new Uint8Array(buf)) bytes.push(b);
      }
      return;
    }
    if (typeof val === 'string') {
      const encoded = Buffer.from(val, 'utf8');
      if (encoded.length <= 31) {
        bytes.push(0xa0 | encoded.length);
      } else if (encoded.length <= 0xff) {
        bytes.push(0xd9, encoded.length);
      } else if (encoded.length <= 0xffff) {
        bytes.push(0xda);
        writeUint16(encoded.length);
      } else {
        bytes.push(0xdb);
        writeUint32(encoded.length);
      }
      for (const b of encoded) bytes.push(b);
      return;
    }
    if (val instanceof Uint8Array) {
      if (val.byteLength <= 0xff) {
        bytes.push(0xc4, val.byteLength);
      } else if (val.byteLength <= 0xffff) {
        bytes.push(0xc5);
        writeUint16(val.byteLength);
      } else {
        bytes.push(0xc6);
        writeUint32(val.byteLength);
      }
      for (const b of val) bytes.push(b);
      return;
    }
    if (Array.isArray(val)) {
      if (val.length <= 15) {
        bytes.push(0x90 | val.length);
      } else if (val.length <= 0xffff) {
        bytes.push(0xdc);
        writeUint16(val.length);
      } else {
        bytes.push(0xdd);
        writeUint32(val.length);
      }
      for (const item of val) write(item);
      return;
    }
    if (typeof val === 'object') {
      const entries = Object.entries(val as Record<string, unknown>).filter(([, v]) => v !== undefined);
      if (entries.length <= 15) {
        bytes.push(0x80 | entries.length);
      } else if (entries.length <= 0xffff) {
        bytes.push(0xde);
        writeUint16(entries.length);
      } else {
        bytes.push(0xdf);
        writeUint32(entries.length);
      }
      for (const [k, v] of entries) {
        write(k);
        write(v);
      }
      return;
    }
    bytes.push(0xc0);
  };

  write(value);
  return new Uint8Array(bytes);
}

export function decodeMsgpack(input: Uint8Array): unknown {
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  let offset = 0;

  const readStr = (len: number) => {
    const slice = input.subarray(offset, offset + len);
    offset += len;
    return Buffer.from(slice).toString('utf8');
  };
  const readBin = (len: number) => {
    const slice = input.slice(offset, offset + len);
    offset += len;
    return slice;
  };
  const readArr = (len: number) => {
    const arr: unknown[] = [];
    for (let i = 0; i < len; i += 1) arr.push(read());
    return arr;
  };
  const readMap = (len: number) => {
    const obj: Record<string, unknown> = {};
    for (let i = 0; i < len; i += 1) {
      const k = String(read());
      obj[k] = read();
    }
    return obj;
  };

  const read = (): unknown => {
    const b = input[offset++]!;
    if (b <= 0x7f) return b;
    if (b >= 0xe0) return b - 256;
    if ((b & 0xf0) === 0x80) return readMap(b & 0x0f);
    if ((b & 0xf0) === 0x90) return readArr(b & 0x0f);
    if ((b & 0xe0) === 0xa0) return readStr(b & 0x1f);

    switch (b) {
      case 0xc0:
        return null;
      case 0xc2:
        return false;
      case 0xc3:
        return true;
      case 0xc4:
        return readBin(input[offset++]!);
      case 0xc5: {
        const l = view.getUint16(offset, false);
        offset += 2;
        return readBin(l);
      }
      case 0xc6: {
        const l = view.getUint32(offset, false);
        offset += 4;
        return readBin(l);
      }
      case 0xca: {
        const v = view.getFloat32(offset, false);
        offset += 4;
        return v;
      }
      case 0xcb: {
        const v = view.getFloat64(offset, false);
        offset += 8;
        return v;
      }
      case 0xcc:
        return input[offset++]!;
      case 0xcd: {
        const v = view.getUint16(offset, false);
        offset += 2;
        return v;
      }
      case 0xce: {
        const v = view.getUint32(offset, false);
        offset += 4;
        return v;
      }
      case 0xcf: {
        const v = view.getBigUint64(offset, false);
        offset += 8;
        return Number(v);
      }
      case 0xd0: {
        const v = view.getInt8(offset);
        offset += 1;
        return v;
      }
      case 0xd1: {
        const v = view.getInt16(offset, false);
        offset += 2;
        return v;
      }
      case 0xd2: {
        const v = view.getInt32(offset, false);
        offset += 4;
        return v;
      }
      case 0xd3: {
        const v = view.getBigInt64(offset, false);
        offset += 8;
        return Number(v);
      }
      case 0xd9:
        return readStr(input[offset++]!);
      case 0xda: {
        const l = view.getUint16(offset, false);
        offset += 2;
        return readStr(l);
      }
      case 0xdb: {
        const l = view.getUint32(offset, false);
        offset += 4;
        return readStr(l);
      }
      case 0xdc: {
        const l = view.getUint16(offset, false);
        offset += 2;
        return readArr(l);
      }
      case 0xdd: {
        const l = view.getUint32(offset, false);
        offset += 4;
        return readArr(l);
      }
      case 0xde: {
        const l = view.getUint16(offset, false);
        offset += 2;
        return readMap(l);
      }
      case 0xdf: {
        const l = view.getUint32(offset, false);
        offset += 4;
        return readMap(l);
      }
      default:
        throw new Error(`Unsupported MsgPack byte 0x${b.toString(16)}`);
    }
  };

  return read();
}

/**
 * Fish Audio live WebSocket TTS adapter targeting `s2-pro` / `s2.1-pro`
 * (explicitly rejecting retiring `s1` model).
 */
export class FishAudioTtsStreamProvider implements TtsStreamProvider {
  public readonly providerId = 'fish-audio-tts';
  private readonly apiKey: string;
  private readonly model: string;
  private readonly wsUrl: string;
  private readonly createSocket: ProxyWebSocketFactory;
  private readonly speed: number;
  private readonly connectTimeoutMs: number;
  private readonly finishTimeoutMs: number;

  constructor(options: FishAudioTtsOptions) {
    const model = options.model?.trim() || 's2-pro';
    if (model === 's1') {
      throw new Error('Fish Audio model "s1" is retiring and not supported; use "s2-pro" or "s2.1-pro".');
    }
    this.apiKey = options.apiKey;
    this.model = model;
    this.wsUrl = options.wsUrl || DEFAULT_FISH_WS_URL;
    this.speed = resolveFishSpeechSpeed(options.speed);
    this.connectTimeoutMs = Math.max(50, options.connectTimeoutMs ?? 5_000);
    this.finishTimeoutMs = Math.max(50, options.finishTimeoutMs ?? 8_000);
    this.createSocket =
      options.createSocket ?? ((url, init) => createProxyAwareWebSocket(url, init));
  }

  public async connect(turnId: number, config: TtsVoiceConfig): Promise<TtsStreamSession> {
    const model = config.model || this.model;
    if (model === 's1') {
      throw new Error('Fish Audio model "s1" is retiring and not supported; use "s2-pro" or "s2.1-pro".');
    }

    const chunkHandlers = new Set<(pcm: Uint8Array, seq: number) => void>();
    const errorHandlers = new Set<(err: Error) => void>();

    const openFishSocket = async (attempt: number): Promise<ReturnType<ProxyWebSocketFactory>> => {
      const candidate = this.createSocket(this.wsUrl, {
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          model,
        },
      });
      candidate.binaryType = 'arraybuffer';
      try {
        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            cleanup();
            try {
              candidate.close(1000, 'connect_timeout');
            } catch {
              // ignore
            }
            reject(new Error(`Fish Audio WS handshake timed out after ${this.connectTimeoutMs}ms`));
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
              classifyFishWsError(
                extractWebSocketErrorMessage(ev, 'Fish Audio WS handshake failed'),
                model,
              ),
            );
          };
          const onClose = () => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(new Error('Fish Audio WS closed during handshake'));
          };
          const cleanup = () => {
            clearTimeout(timer);
            candidate.removeEventListener('open', onOpen);
            candidate.removeEventListener('error', onError);
            candidate.removeEventListener('close', onClose);
          };
          candidate.addEventListener('open', onOpen);
          candidate.addEventListener('error', onError);
          candidate.addEventListener('close', onClose);
        });
        return candidate;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (attempt === 0 && /\b429\b/i.test(msg)) {
          const jitterMs = 150 + Math.floor(Math.random() * 120);
          await new Promise((r) => setTimeout(r, jitterMs));
          return openFishSocket(1);
        }
        throw err;
      }
    };

    const sock = await openFishSocket(0);

    let aborted = false;
    let finished = false;
    let seq = 0;
    let streamError: Error | null = null;

    let resolveDone!: () => void;
    let rejectDone!: (err: Error) => void;
    const donePromise = new Promise<void>((resolve, reject) => {
      resolveDone = resolve;
      rejectDone = reject;
    });
    donePromise.catch(() => {});

    const failStream = (err: Error) => {
      if (aborted || finished) return;
      finished = true;
      streamError = err;
      cleanupListeners();
      for (const cb of errorHandlers) cb(err);
      rejectDone(err);
    };

    const onMessage = (ev: unknown) => {
      if (aborted || finished) return;
      const data = (ev as { data?: unknown })?.data;
      if (!(data instanceof ArrayBuffer) && !(data instanceof Uint8Array)) return;
      try {
        const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
        const decoded = decodeMsgpack(bytes) as {
          event?: string;
          audio?: Uint8Array;
          message?: string;
        };
        if (decoded.event === 'audio' && decoded.audio instanceof Uint8Array) {
          const chunkSeq = seq++;
          for (const cb of chunkHandlers) cb(decoded.audio, chunkSeq);
        } else if (decoded.event === 'finish') {
          finished = true;
          cleanupListeners();
          sock.close(1000, 'done');
          resolveDone();
        } else if (decoded.event === 'error') {
          failStream(classifyFishWsError(decoded.message ?? 'Fish Audio stream error', model));
        }
      } catch {
        // ignore decode error
      }
    };

    const onError = (ev: unknown) => {
      failStream(
        new Error(sanitizeDiagnosticError(extractWebSocketErrorMessage(ev, 'Fish Audio WS error'))),
      );
    };

    const onClose = () => {
      if (!finished && !aborted) {
        failStream(new Error('Fish Audio WS closed unexpectedly'));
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

    sock.send(
      encodeMsgpack({
        event: 'start',
        request: {
          text: '',
          reference_id: config.voiceId,
          format: 'pcm',
          sample_rate: config.sampleRateHz ?? 24_000,
          chunk_length: 200,
          latency: 'balanced',
          prosody: {
            speed: config.speed !== undefined ? resolveFishSpeechSpeed(config.speed) : this.speed,
            volume: 0,
          },
        },
      }),
    );

    return {
      turnId,
      pushTextDelta: async (delta, segmentProsody) => {
        if (aborted || finished || !delta) return;
        const safeText = sanitizeTtsText(delta, { preserveFishEmotionTags: true });
        if (!safeText) return;
        const rawEmotion =
          segmentProsody?.emotion !== undefined ? segmentProsody.emotion : config.emotion;
        const tag = resolveFishEmotionTag(rawEmotion);
        const alreadyHasInlineTag = /^\[[a-z_ -]+\]/i.test(safeText);
        const withEmotion =
          tag && !alreadyHasInlineTag
            ? `[${tag}] ${safeText}`
            : safeText;
        sock.send(encodeMsgpack({ event: 'text', text: withEmotion }));
      },
      finishText: async () => {
        if (aborted) return;
        if (streamError) throw streamError;
        if (finished) return;
        sock.send(encodeMsgpack({ event: 'stop' }));
        if (finishTimer === null) {
          finishTimer = setTimeout(() => {
            if (!finished && !aborted) {
              failStream(new Error(`Fish Audio finish timed out after ${this.finishTimeoutMs}ms`));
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
        cleanupListeners();
        try {
          sock.close(1000, 'barge-in');
        } catch {
          // ignore
        }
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
    };
  }
}
