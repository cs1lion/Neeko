import {
  decodeVoiceBinaryFrame,
  encodeVoiceAudioUpFrame,
  encodeVoiceVisionUpFrame,
  VOICE_CLOSE_CODE_REPLACED,
  VoiceServerMessageSchema,
  type FastReaction,
  type VoiceClientMessage,
  type VoiceServerMessage,
} from '@neeko/protocol';

export type VoiceServerEnvelope = VoiceServerMessage & {
  readonly fastReaction?: FastReaction;
  readonly foleyCategory?: string;
};

export interface BinarySocketLike {
  readonly readyState: number;
  binaryType?: BinaryType;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: string | ArrayBuffer | Blob }) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  onerror: (() => void) | null;
  send(data: string | ArrayBuffer | Uint8Array): void;
  close(code?: number, reason?: string): void;
}

export interface VoiceWsClientOptions {
  readonly wsUrl: string;
  readonly createSocket?: (url: string) => BinarySocketLike;
  readonly getHelloPayload?: () => Extract<VoiceClientMessage, { type: 'voice.hello' }>;
  readonly onServerMessage?: (msg: VoiceServerEnvelope) => void;
  readonly onAudioDown?: (turnId: number, seq: number, pcm24Le: Uint8Array) => void;
  readonly onOpen?: () => void;
  readonly onClose?: (code: number, reason: string) => void;
  readonly onReconnectExhausted?: () => void;
  readonly maxReconnectAttempts?: number;
}

export function createBrowserBinarySocket(url: string): BinarySocketLike {
  const ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer';
  const adapter: BinarySocketLike = {
    get readyState() {
      return ws.readyState;
    },
    binaryType: 'arraybuffer',
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    send(data) {
      ws.send(data);
    },
    close(code, reason) {
      ws.close(code, reason);
    },
  };
  ws.addEventListener('open', () => adapter.onopen?.());
  ws.addEventListener('message', (ev) => {
    adapter.onmessage?.({ data: ev.data as string | ArrayBuffer | Blob });
  });
  ws.addEventListener('close', (ev) => adapter.onclose?.({ code: ev.code, reason: ev.reason }));
  ws.addEventListener('error', () => adapter.onerror?.());
  return adapter;
}

/**
 * `/ws/voice` WebSocket client supporting text JSON envelopes + Binary PCM/JPEG frames.
 * Explicitly halts auto-reconnect when closed with `4009` (`VOICE_CLOSE_CODE_REPLACED`)
 * to prevent reconnect ping-pong across multiple tabs/devices.
 */
export class VoiceWsClient {
  private readonly wsUrl: string;
  private readonly createSocket: (url: string) => BinarySocketLike;
  private readonly getHelloPayload?: () => Extract<VoiceClientMessage, { type: 'voice.hello' }>;
  private readonly onServerMessage?: (msg: VoiceServerEnvelope) => void;
  private readonly onAudioDown?: (turnId: number, seq: number, pcm24Le: Uint8Array) => void;
  private readonly onOpen?: () => void;
  private readonly onClose?: (code: number, reason: string) => void;
  private readonly onReconnectExhausted?: () => void;
  private readonly maxReconnectAttempts: number;

  private socket: BinarySocketLike | null = null;
  private helloPayload: Extract<VoiceClientMessage, { type: 'voice.hello' }> | null = null;
  private manuallyClosed = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: VoiceWsClientOptions) {
    this.wsUrl = options.wsUrl;
    this.createSocket = options.createSocket ?? createBrowserBinarySocket;
    this.getHelloPayload = options.getHelloPayload;
    this.onServerMessage = options.onServerMessage;
    this.onAudioDown = options.onAudioDown;
    this.onOpen = options.onOpen;
    this.onClose = options.onClose;
    this.onReconnectExhausted = options.onReconnectExhausted;
    this.maxReconnectAttempts = options.maxReconnectAttempts ?? 4;
  }

  public isConnected(): boolean {
    return this.socket !== null && this.socket.readyState === 1;
  }

  public connect(hello?: Extract<VoiceClientMessage, { type: 'voice.hello' }>): void {
    this.manuallyClosed = false;
    this.helloPayload = hello ?? null;
    this.clearReconnectTimer();
    this.openSocket();
  }

  private detachAndCloseSocket(sock: BinarySocketLike | null): void {
    if (!sock) return;
    sock.onopen = null;
    sock.onmessage = null;
    sock.onclose = null;
    sock.onerror = null;
    try {
      if (sock.readyState === 0 || sock.readyState === 1) {
        sock.close(1000, 'replaced_locally');
      }
    } catch {
      // ignore close failure on superseded socket
    }
  }

  private openSocket(): void {
    const prev = this.socket;
    this.socket = null;
    this.detachAndCloseSocket(prev);

    const sock = this.createSocket(this.wsUrl);
    sock.binaryType = 'arraybuffer';
    this.socket = sock;

    sock.onopen = () => {
      if (this.socket !== sock) return;
      this.reconnectAttempts = 0;
      const hello = this.getHelloPayload?.() ?? this.helloPayload;
      if (hello) {
        this.sendControl(hello);
      }
      this.onOpen?.();
    };

    sock.onmessage = (ev) => {
      if (this.socket !== sock) return;
      if (typeof ev.data === 'string') {
        try {
          const raw = JSON.parse(ev.data) as Record<string, unknown>;
          const parsed = VoiceServerMessageSchema.parse(raw) as VoiceServerEnvelope;
          const rawFastReaction =
            typeof raw?.fastReaction === 'object' && raw.fastReaction !== null
              ? (raw.fastReaction as FastReaction)
              : undefined;
          const rawFoleyCategory =
            typeof raw?.foleyCategory === 'string' && raw.foleyCategory.length > 0
              ? raw.foleyCategory
              : typeof (raw?.directive as Record<string, unknown> | undefined)?.foleyCategory === 'string'
                ? ((raw.directive as Record<string, unknown>).foleyCategory as string)
                : undefined;
          if (rawFastReaction || rawFoleyCategory) {
            this.onServerMessage?.({
              ...parsed,
              ...(rawFastReaction ? { fastReaction: rawFastReaction } : {}),
              ...(rawFoleyCategory ? { foleyCategory: rawFoleyCategory } : {}),
            });
          } else {
            this.onServerMessage?.(parsed);
          }
        } catch {
          // ignore malformed message
        }
        return;
      }
      if (ev.data instanceof ArrayBuffer) {
        try {
          const frame = decodeVoiceBinaryFrame(new Uint8Array(ev.data));
          if (frame.frameType === 0x11) {
            this.onAudioDown?.(frame.turnId, frame.seq, frame.pcmBytes);
          }
        } catch {
          // ignore malformed binary frame
        }
      }
    };

    sock.onclose = (ev) => {
      if (this.socket !== sock) {
        return;
      }
      this.socket = null;
      this.onClose?.(ev.code, ev.reason);

      if (this.manuallyClosed || ev.code === 1000 || ev.code === VOICE_CLOSE_CODE_REPLACED) {
        return;
      }

      if (this.reconnectAttempts >= this.maxReconnectAttempts) {
        this.onReconnectExhausted?.();
        return;
      }

      const delayMs = Math.min(8_000, 1_000 * Math.pow(2, this.reconnectAttempts));
      this.reconnectAttempts += 1;
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        if (!this.manuallyClosed && this.socket === null) {
          this.openSocket();
        }
      }, delayMs);
    };

    sock.onerror = () => {
      // handled by close
    };
  }

  public sendControl(msg: VoiceClientMessage): void {
    if (!this.socket || this.socket.readyState !== 1) return;
    this.socket.send(JSON.stringify(msg));
  }

  public sendAudioUp(turnId: number, pcm16Le: Uint8Array): void {
    if (!this.socket || this.socket.readyState !== 1) return;
    this.socket.send(encodeVoiceAudioUpFrame(turnId, pcm16Le));
  }

  public sendVisionUp(turnId: number, timestampMs: number, jpegBytes: Uint8Array): void {
    if (!this.socket || this.socket.readyState !== 1) return;
    this.socket.send(encodeVoiceVisionUpFrame(turnId, timestampMs, jpegBytes));
  }

  public disconnect(skipBye = false): void {
    this.manuallyClosed = true;
    this.clearReconnectTimer();
    const sock = this.socket;
    this.socket = null;
    if (sock) {
      sock.onopen = null;
      sock.onmessage = null;
      sock.onclose = null;
      sock.onerror = null;
      try {
        if (!skipBye && sock.readyState === 1) {
          sock.send(JSON.stringify({ type: 'voice.bye', reason: 'user_hangup' }));
        }
        sock.close(1000, 'user_hangup');
      } catch {
        // ignore
      }
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
