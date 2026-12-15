import crypto from 'node:crypto';
import {
  decodeVoiceBinaryFrame,
  VOICE_CLOSE_CODE_REPLACED,
  VoiceClientMessageSchema,
  type DecodedVoiceBinaryFrame,
  type VoiceClientMessage,
  type VoiceServerMessage,
} from '@neeko/protocol';
import type { RawData, WebSocket } from 'ws';
import { sanitizeDiagnosticError } from './ws-proxy.js';

export type VoiceSocketCloseReason = 'client_close' | 'replaced' | 'heartbeat_timeout' | 'server_stop' | 'error';

export interface VoiceSocketSender {
  sendJson(message: VoiceServerMessage): void;
  sendBinary(frame: Uint8Array): void;
  close(code?: number, reason?: string): void;
  isOpen(): boolean;
}

export interface VoiceWsConnectionHandle {
  onClientMessage?(message: VoiceClientMessage): Promise<void> | void;
  onBinaryFrame?(frame: DecodedVoiceBinaryFrame): Promise<void> | void;
  onClose?(reason: VoiceSocketCloseReason): Promise<void> | void;
}

export interface VoiceWsConnectContext {
  readonly sessionId: string;
  readonly replacedPrior: boolean;
  readonly socket: VoiceSocketSender;
}

export interface VoiceWsSessionFactory {
  onConnect(ctx: VoiceWsConnectContext): VoiceWsConnectionHandle;
}

export interface VoiceWsServerOptions {
  readonly sessionFactory?: VoiceWsSessionFactory;
  readonly heartbeatIntervalMs?: number;
  readonly onDiagnosticError?: (message: string) => void;
}

interface ActiveVoiceEntry {
  readonly sessionId: string;
  readonly ws: WebSocket;
  readonly sender: VoiceSocketSender;
  readonly handle: VoiceWsConnectionHandle;
  missedPongs: number;
  closed: boolean;
  messageQueue: Promise<void>;
}

function rawDataToUint8Array(raw: RawData): Uint8Array {
  if (Buffer.isBuffer(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  if (Array.isArray(raw)) {
    const joined = Buffer.concat(raw);
    return new Uint8Array(joined.buffer, joined.byteOffset, joined.byteLength);
  }
  return new Uint8Array(raw);
}

/**
 * Manages `/ws/voice` WebSocket connections with:
 * - Single-owner session mutex (new connection immediately takes the lock and closes
 *   the prior socket with close code 4009 while settling prior cleanup asynchronously).
 * - 15s default heartbeat ping/pong.
 * - Strict Zod text control + Big-Endian binary frame decoding.
 */
export class VoiceWsServer {
  private readonly sessionFactory?: VoiceWsSessionFactory;
  private readonly heartbeatIntervalMs: number;
  private readonly onDiagnosticError?: (message: string) => void;
  private activeEntry: ActiveVoiceEntry | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: VoiceWsServerOptions = {}) {
    this.sessionFactory = options.sessionFactory;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 15_000;
    this.onDiagnosticError = options.onDiagnosticError;
  }

  public getActiveSessionId(): string | null {
    return this.activeEntry && !this.activeEntry.closed ? this.activeEntry.sessionId : null;
  }

  /** Push a server control message to the single active `/ws/voice` socket (best-effort). */
  public sendToActive(message: VoiceServerMessage): boolean {
    const entry = this.activeEntry;
    if (!entry || entry.closed || !entry.sender.isOpen()) return false;
    entry.sender.sendJson(message);
    return true;
  }

  public handleConnection(ws: WebSocket): void {
    const sessionId = `vs_${crypto.randomUUID()}`;
    const sender: VoiceSocketSender = {
      sendJson: (message) => {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify(message));
        }
      },
      sendBinary: (frame) => {
        if (ws.readyState === ws.OPEN) {
          ws.send(frame, { binary: true });
        }
      },
      close: (code, reason) => {
        if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) {
          ws.close(code, reason);
        }
      },
      isOpen: () => ws.readyState === ws.OPEN,
    };

    const prior = this.activeEntry;
    const replacedPrior = Boolean(prior && !prior.closed);

    const handle = this.sessionFactory?.onConnect({
      sessionId,
      replacedPrior,
      socket: sender,
    }) ?? {};

    const entry: ActiveVoiceEntry = {
      sessionId,
      ws,
      sender,
      handle,
      missedPongs: 0,
      closed: false,
      messageQueue: Promise.resolve(),
    };

    // Grant the mutex synchronously to the new connection before kicking/settling prior.
    this.activeEntry = entry;
    this.ensureHeartbeatTimer();

    if (prior && !prior.closed) {
      this.finalizeEntry(prior, 'replaced', VOICE_CLOSE_CODE_REPLACED, 'Replaced by newer voice session');
    }

    ws.on('pong', () => {
      entry.missedPongs = 0;
    });

    ws.on('close', () => {
      if (!entry.closed) {
        this.finalizeEntry(entry, 'client_close');
      }
    });

    ws.on('error', (err) => {
      this.onDiagnosticError?.(sanitizeDiagnosticError(err));
      if (!entry.closed) {
        this.finalizeEntry(entry, 'error');
      }
    });

    ws.on('message', (raw, isBinary) => {
      if (entry.closed) return;
      if (!isBinary && this.tryHandleImmediatePing(entry, raw)) {
        return;
      }
      entry.messageQueue = entry.messageQueue
        .then(() => this.dispatchMessage(entry, raw, isBinary))
        .catch((err) => {
          this.onDiagnosticError?.(sanitizeDiagnosticError(err));
        });
    });
  }

  private tryHandleImmediatePing(entry: ActiveVoiceEntry, raw: RawData): boolean {
    try {
      const text =
        typeof raw === 'string'
          ? raw
          : Buffer.from(rawDataToUint8Array(raw)).toString('utf8');
      if (!text.includes('voice.ping')) return false;
      const parsed = VoiceClientMessageSchema.parse(JSON.parse(text));
      if (parsed.type !== 'voice.ping') return false;
      entry.sender.sendJson({
        type: 'voice.pong',
        clientTimeMs: parsed.clientTimeMs,
      });
      return true;
    } catch {
      return false;
    }
  }

  private async dispatchMessage(
    entry: ActiveVoiceEntry,
    raw: RawData,
    isBinary: boolean,
  ): Promise<void> {
    if (entry.closed) return;

    if (isBinary) {
      try {
        const frame = decodeVoiceBinaryFrame(rawDataToUint8Array(raw));
        await entry.handle.onBinaryFrame?.(frame);
      } catch (err) {
        entry.sender.sendJson({
          type: 'voice.error',
          code: 'INVALID_BINARY_FRAME',
          message: sanitizeDiagnosticError(err),
          recoverable: true,
        });
      }
      return;
    }

    try {
      const text = typeof raw === 'string' ? raw : Buffer.from(rawDataToUint8Array(raw)).toString('utf8');
      const parsed = VoiceClientMessageSchema.parse(JSON.parse(text));
      if (parsed.type === 'voice.ping') {
        entry.sender.sendJson({
          type: 'voice.pong',
          clientTimeMs: parsed.clientTimeMs,
        });
        return;
      }
      await entry.handle.onClientMessage?.(parsed);
    } catch (err) {
      entry.sender.sendJson({
        type: 'voice.error',
        code: 'INVALID_CONTROL_MESSAGE',
        message: sanitizeDiagnosticError(err),
        recoverable: true,
      });
    }
  }

  private finalizeEntry(
    entry: ActiveVoiceEntry,
    reason: VoiceSocketCloseReason,
    closeCode?: number,
    closeReason?: string,
  ): void {
    if (entry.closed) return;
    entry.closed = true;
    if (this.activeEntry === entry) {
      this.activeEntry = null;
      this.stopHeartbeatTimer();
    }

    if (closeCode !== undefined && (entry.ws.readyState === entry.ws.OPEN || entry.ws.readyState === entry.ws.CONNECTING)) {
      try {
        entry.ws.close(closeCode, closeReason);
      } catch {
        // ignore close failure
      }
    }

    if (entry.handle.onClose) {
      void Promise.resolve(entry.handle.onClose(reason)).catch((err) => {
        this.onDiagnosticError?.(sanitizeDiagnosticError(err));
      });
    }
  }

  private ensureHeartbeatTimer(): void {
    if (this.heartbeatTimer !== null || !this.activeEntry) return;
    this.heartbeatTimer = setInterval(() => {
      const entry = this.activeEntry;
      if (!entry || entry.closed) {
        this.stopHeartbeatTimer();
        return;
      }
      if (entry.missedPongs >= 2) {
        entry.ws.terminate();
        this.finalizeEntry(entry, 'heartbeat_timeout');
        return;
      }
      entry.missedPongs += 1;
      if (entry.ws.readyState === entry.ws.OPEN) {
        entry.ws.ping();
      }
    }, this.heartbeatIntervalMs);
    this.heartbeatTimer.unref?.();
  }

  private stopHeartbeatTimer(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  public stop(): void {
    this.stopHeartbeatTimer();
    if (this.activeEntry && !this.activeEntry.closed) {
      const entry = this.activeEntry;
      this.finalizeEntry(entry, 'server_stop', 1001, 'Gateway shutting down');
      try {
        entry.ws.terminate();
      } catch {
        // ignore
      }
    }
    this.activeEntry = null;
  }
}
