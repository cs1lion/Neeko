import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FISH_SPEED,
  FishAudioTtsStreamProvider,
  decodeMsgpack,
  resolveFishSpeechSpeed,
} from '../voice/tts-fish.js';

interface FakeSocket {
  binaryType: string;
  addEventListener: (type: string, cb: (ev?: unknown) => void) => void;
  removeEventListener: (type: string, cb: (ev?: unknown) => void) => void;
  send: (data: unknown) => void;
  close: () => void;
}

function createFakeFishSocket() {
  const listeners = new Map<string, Array<(ev?: unknown) => void>>();
  const sent: Array<Record<string, unknown>> = [];
  const socket: FakeSocket = {
    binaryType: 'arraybuffer',
    addEventListener(type, cb) {
      const list = listeners.get(type) ?? [];
      list.push(cb);
      listeners.set(type, list);
    },
    removeEventListener(type, cb) {
      const list = listeners.get(type) ?? [];
      const idx = list.indexOf(cb);
      if (idx >= 0) list.splice(idx, 1);
    },
    send(data) {
      if (typeof data === 'string') return;
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(data as ArrayBuffer);
      sent.push(decodeMsgpack(bytes) as Record<string, unknown>);
    },
    close() {},
  };
  return {
    socket,
    sent,
    emitOpen: () => {
      for (const cb of [...(listeners.get('open') ?? [])]) cb({});
    },
  };
}

describe('Fish TTS — NEEKO_FISH_SPEED resolution & `start` payload', () => {
  it('defaults to 1.15 and clamps into 0.5–2.0', () => {
    expect(resolveFishSpeechSpeed(undefined)).toBe(DEFAULT_FISH_SPEED);
    expect(resolveFishSpeechSpeed('')).toBe(DEFAULT_FISH_SPEED);
    expect(resolveFishSpeechSpeed('not-a-number')).toBe(DEFAULT_FISH_SPEED);
    expect(resolveFishSpeechSpeed('1.4')).toBe(1.4);
    expect(resolveFishSpeechSpeed('0.3')).toBe(0.5);
    expect(resolveFishSpeechSpeed('3')).toBe(2.0);
  });

  it('sends sample_rate=24000, latency=balanced and prosody.speed/volume in the start frame', async () => {
    const fake = createFakeFishSocket();
    const provider = new FishAudioTtsStreamProvider({
      apiKey: 'fish-test-key',
      model: 's2.1-pro-free',
      speed: '1.15',
      createSocket: () => {
        queueMicrotask(fake.emitOpen);
        return fake.socket as unknown as ReturnType<
          typeof import('../voice/ws-proxy.js').createProxyAwareWebSocket
        >;
      },
    });

    const session = await provider.connect(7, { voiceId: 'voice-id', sampleRateHz: 24_000 });
    const start = fake.sent[0] as {
      event: string;
      request: {
        sample_rate: number;
        latency: string;
        prosody: { speed: number; volume: number };
        reference_id: string;
      };
    };
    expect(start.event).toBe('start');
    expect(start.request.sample_rate).toBe(24_000);
    expect(start.request.latency).toBe('balanced');
    expect(start.request.prosody).toEqual({ speed: 1.15, volume: 0 });
    expect(start.request.reference_id).toBe('voice-id');
    await session.abort();
  });

  it('honours a custom speed within range', async () => {
    const fake = createFakeFishSocket();
    const provider = new FishAudioTtsStreamProvider({
      apiKey: 'fish-test-key',
      model: 's2.1-pro-free',
      speed: 0.9,
      createSocket: () => {
        queueMicrotask(fake.emitOpen);
        return fake.socket as unknown as ReturnType<
          typeof import('../voice/ws-proxy.js').createProxyAwareWebSocket
        >;
      },
    });
    const session = await provider.connect(8, { voiceId: 'voice-id' });
    const start = fake.sent[0] as { request: { prosody: { speed: number } } };
    expect(start.request.prosody.speed).toBe(0.9);
    await session.abort();
  });
});
