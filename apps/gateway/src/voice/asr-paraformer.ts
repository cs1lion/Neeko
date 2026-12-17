import crypto from 'node:crypto';
import type { AsrStreamProvider, AsrStreamSession } from '@neeko/protocol';
import {
  createProxyAwareWebSocket,
  extractWebSocketErrorMessage,
  sanitizeDiagnosticError,
  type ProxyWebSocketFactory,
} from './ws-proxy.js';

export interface AliyunParaformerAsrOptions {
  readonly apiKey: string;
  readonly wsUrl?: string;
  readonly model?: string;
  readonly idleTimeoutMs?: number;
  readonly connectTimeoutMs?: number;
  readonly startTimeoutMs?: number;
  readonly finishTimeoutMs?: number;
  readonly createSocket?: ProxyWebSocketFactory;
}

const DEFAULT_DASHSCOPE_WS_URL = 'wss://dashscope.aliyuncs.com/api-ws/v1/inference';

/**
 * Aliyun Bailian `paraformer-realtime-v2` WebSocket ASR adapter.
 * - `startUtterance()` returns synchronously so client pre-roll & opening PCM
 *   frames are buffered cleanly while WS handshake / `task-started` completes.
 * - Accumulates `sentence_end: true` chunks so brief pauses do not overwrite
 *   earlier recognized clauses.
 * - Attaches `.catch(() => {})` on internal promises to prevent Node 22
 *   UnhandledPromiseRejection crashes on mid-stream upstream drops.
 */
export class AliyunParaformerAsrAdapter implements AsrStreamProvider {
  public readonly providerId = 'aliyun-paraformer';
  private readonly apiKey: string;
  private readonly wsUrl: string;
  private readonly model: string;
  private readonly idleTimeoutMs: number;
  private readonly connectTimeoutMs: number;
  private readonly startTimeoutMs: number;
  private readonly finishTimeoutMs: number;
  private readonly createSocket: ProxyWebSocketFactory;

  private socket: ReturnType<ProxyWebSocketFactory> | null = null;
  private connectingPromise: Promise<ReturnType<ProxyWebSocketFactory>> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private activeTurnId: number | null = null;

  constructor(options: AliyunParaformerAsrOptions) {
    this.apiKey = options.apiKey;
    this.wsUrl = options.wsUrl || DEFAULT_DASHSCOPE_WS_URL;
    this.model = options.model || 'paraformer-realtime-v2';
    this.idleTimeoutMs = options.idleTimeoutMs ?? 18_000;
    this.connectTimeoutMs = Math.max(50, options.connectTimeoutMs ?? 5_000);
    this.startTimeoutMs = Math.max(50, options.startTimeoutMs ?? 5_000);
    this.finishTimeoutMs = Math.max(50, options.finishTimeoutMs ?? 6_000);
    this.createSocket =
      options.createSocket ?? ((url, init) => createProxyAwareWebSocket(url, init));
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private scheduleIdleClose(): void {
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      if (this.activeTurnId === null) {
        void this.closeIdle();
      }
    }, this.idleTimeoutMs);
    this.idleTimer.unref?.();
  }

  private async ensureSocket(): Promise<ReturnType<ProxyWebSocketFactory>> {
    if (this.socket && this.socket.readyState === 1) {
      return this.socket;
    }
    if (this.connectingPromise) {
      return this.connectingPromise;
    }

    this.socket = null;
    const promise = (async () => {
      const sock = this.createSocket(this.wsUrl, {
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
        },
      });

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
          reject(new Error(`Paraformer WS connect timed out after ${this.connectTimeoutMs}ms`));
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
          reject(new Error(sanitizeDiagnosticError(extractWebSocketErrorMessage(ev, 'Paraformer WS connect failed'))));
        };
        const onClose = () => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(new Error('Paraformer WS closed during handshake'));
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

      this.socket = sock;
      return sock;
    })();

    this.connectingPromise = promise;
    try {
      return await promise;
    } finally {
      if (this.connectingPromise === promise) {
        this.connectingPromise = null;
      }
    }
  }

  public async warmUp(): Promise<void> {
    await this.ensureSocket();
  }

  public async closeIdle(): Promise<void> {
    this.clearIdleTimer();
    const sock = this.socket;
    this.socket = null;
    if (sock) {
      try {
        sock.close(1000, 'idle');
      } catch {
        // ignore
      }
    }
  }

  public async startUtterance(turnId: number): Promise<AsrStreamSession> {
    this.clearIdleTimer();
    this.activeTurnId = turnId;
    const taskId = `task_${turnId}_${crypto.randomUUID().slice(0, 8)}`;

    const partialHandlers = new Set<(text: string) => void>();
    const finalHandlers = new Set<(text: string) => void>();
    const errorHandlers = new Set<(err: Error) => void>();

    let sock: ReturnType<ProxyWebSocketFactory> | null = null;
    let taskStarted = false;
    let finished = false;
    let aborted = false;
    let failureError: Error | null = null;
    const completedSentences: string[] = [];
    let currentClauseText = '';
    const bufferedPcm: Uint8Array[] = [];
    let bufferedBytes = 0;
    const MAX_STARTUP_PCM_BYTES = 16_000 * 2 * 4; // 4s @ 16kHz 16-bit

    const buildTranscript = () => [...completedSentences, currentClauseText].join('').trim();

    let resolveStart!: () => void;
    let rejectStart!: (err: Error) => void;
    const startPromise = new Promise<void>((resolve, reject) => {
      resolveStart = resolve;
      rejectStart = reject;
    });
    startPromise.catch(() => {});

    let resolveFinish!: (text: string) => void;
    let rejectFinish!: (err: Error) => void;
    const finishPromise = new Promise<string>((resolve, reject) => {
      resolveFinish = resolve;
      rejectFinish = reject;
    });
    finishPromise.catch(() => {});

    let attachedSocket: ReturnType<ProxyWebSocketFactory> | null = null;
    let startTimer: ReturnType<typeof setTimeout> | null = null;
    let finishTimer: ReturnType<typeof setTimeout> | null = null;

    const clearTimers = () => {
      if (startTimer !== null) {
        clearTimeout(startTimer);
        startTimer = null;
      }
      if (finishTimer !== null) {
        clearTimeout(finishTimer);
        finishTimer = null;
      }
    };

    const cleanup = () => {
      clearTimers();
      if (attachedSocket) {
        attachedSocket.removeEventListener('message', onMessage);
        attachedSocket.removeEventListener('error', onError);
        attachedSocket.removeEventListener('close', onClose);
        attachedSocket = null;
      }
      if (this.activeTurnId === turnId) {
        this.activeTurnId = null;
        this.scheduleIdleClose();
      }
    };

    const failAll = (err: Error) => {
      if (finished || aborted) return;
      finished = true;
      failureError = err;
      cleanup();
      for (const cb of errorHandlers) cb(err);
      if (!taskStarted) rejectStart(err);
      rejectFinish(err);
    };

    const onError = (ev: unknown) => {
      const msg = sanitizeDiagnosticError(
        extractWebSocketErrorMessage(ev, 'Paraformer ASR stream error'),
      );
      if (attachedSocket && this.socket === attachedSocket) {
        this.socket = null;
      }
      failAll(new Error(msg));
    };

    const onClose = () => {
      if (attachedSocket && this.socket === attachedSocket) {
        this.socket = null;
      }
      if (!finished && !aborted) {
        failAll(new Error('Paraformer ASR WS closed unexpectedly'));
      }
    };

    const onMessage = (ev: unknown) => {
      if (aborted || finished) return;
      const raw = (ev as { data?: unknown })?.data;
      if (typeof raw !== 'string') return;
      try {
        const msg = JSON.parse(raw) as {
          header?: { task_id?: string; event?: string; error_message?: string };
          payload?: { output?: { sentence?: { text?: string; sentence_end?: boolean } } };
        };
        if (msg.header?.task_id && msg.header.task_id !== taskId) return;
        const event = msg.header?.event;
        if (event === 'task-started') {
          taskStarted = true;
          if (startTimer !== null) {
            clearTimeout(startTimer);
            startTimer = null;
          }
          for (const chunk of bufferedPcm) {
            sock?.send(chunk);
          }
          bufferedPcm.length = 0;
          bufferedBytes = 0;
          resolveStart();
        } else if (event === 'result-generated') {
          const sentence = msg.payload?.output?.sentence;
          const text = sentence?.text ?? '';
          if (sentence?.sentence_end) {
            if (text) completedSentences.push(text);
            currentClauseText = '';
            const full = buildTranscript();
            if (full) {
              for (const cb of partialHandlers) cb(full);
            }
          } else if (text) {
            currentClauseText = text;
            const full = buildTranscript();
            for (const cb of partialHandlers) cb(full);
          }
        } else if (event === 'task-finished') {
          finished = true;
          cleanup();
          const finalText = buildTranscript();
          for (const cb of finalHandlers) cb(finalText);
          resolveFinish(finalText);
        } else if (event === 'task-failed') {
          failAll(
            new Error(sanitizeDiagnosticError(msg.header?.error_message ?? 'Paraformer task failed')),
          );
        }
      } catch {
        // Ignore malformed non-JSON frame
      }
    };

    // Start handshake & run-task asynchronously so pushPcm buffers immediately
    void (async () => {
      try {
        const connected = await this.ensureSocket();
        if (aborted || finished) return;
        sock = connected;
        attachedSocket = connected;
        connected.addEventListener('message', onMessage);
        connected.addEventListener('error', onError);
        connected.addEventListener('close', onClose);
        connected.send(
          JSON.stringify({
            header: {
              action: 'run-task',
              task_id: taskId,
              streaming: 'duplex',
            },
            payload: {
              task_group: 'audio',
              task: 'asr',
              function: 'recognition',
              model: this.model,
              parameters: {
                format: 'pcm',
                sample_rate: 16_000,
                language_hints: ['zh', 'en'],
              },
              input: {},
            },
          }),
        );
        startTimer = setTimeout(() => {
          if (!taskStarted && !aborted && !finished) {
            const staleSock = attachedSocket;
            if (staleSock && this.socket === staleSock) {
              this.socket = null;
            }
            failAll(new Error(`Paraformer task-started timed out after ${this.startTimeoutMs}ms`));
            try {
              staleSock?.close(1000, 'start_timeout');
            } catch {
              // ignore
            }
          }
        }, this.startTimeoutMs);
        startTimer.unref?.();
      } catch (err) {
        failAll(err instanceof Error ? err : new Error(sanitizeDiagnosticError(err)));
      }
    })();

    return {
      turnId,
      pushPcm: async (pcm16Le) => {
        if (aborted || finished) return;
        if (!taskStarted || !sock) {
          if (bufferedBytes + pcm16Le.byteLength <= MAX_STARTUP_PCM_BYTES) {
            bufferedPcm.push(pcm16Le);
            bufferedBytes += pcm16Le.byteLength;
          }
          return;
        }
        sock.send(pcm16Le);
      },
      finishUtterance: async () => {
        if (aborted) return '';
        if (failureError) throw failureError;
        if (finished) return buildTranscript();
        await startPromise;
        if (aborted) return '';
        if (failureError) throw failureError;
        if (finished) return buildTranscript();
        sock?.send(
          JSON.stringify({
            header: {
              action: 'finish-task',
              task_id: taskId,
              streaming: 'duplex',
            },
            payload: { input: {} },
          }),
        );
        if (finishTimer === null) {
          finishTimer = setTimeout(() => {
            if (!finished && !aborted) {
              const staleSock = attachedSocket;
              if (staleSock && this.socket === staleSock) {
                this.socket = null;
              }
              failAll(new Error(`Paraformer task-finished timed out after ${this.finishTimeoutMs}ms`));
              try {
                staleSock?.close(1000, 'finish_timeout');
              } catch {
                // ignore
              }
            }
          }, this.finishTimeoutMs);
          finishTimer.unref?.();
        }
        return finishPromise;
      },
      abort: async () => {
        if (aborted || finished) return;
        aborted = true;
        const ownedSock = attachedSocket;
        cleanup();
        if (ownedSock && this.socket === ownedSock) {
          this.socket = null;
          try {
            ownedSock.close(1000, 'aborted');
          } catch {
            // ignore
          }
        }
      },
      onPartial: (cb) => {
        partialHandlers.add(cb);
        return () => partialHandlers.delete(cb);
      },
      onFinal: (cb) => {
        finalHandlers.add(cb);
        return () => finalHandlers.delete(cb);
      },
      onError: (cb) => {
        errorHandlers.add(cb);
        return () => errorHandlers.delete(cb);
      },
    };
  }
}
