import path from 'node:path';
import {
  createFixedClock,
  PROTOCOL_VERSION,
  type AsrStreamProvider,
  type TtsStreamProvider,
  type VoiceBodyState,
  type VoiceServerMessage,
} from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import { VoiceBudgetTracker } from '../voice/budget-tracker.js';
import { decodeMsgpack } from '../voice/tts-fish.js';
import { FishAudioTtsStreamProvider } from '../voice/tts-fish.js';
import { MiniMaxTtsStreamProvider } from '../voice/tts-minimax.js';
import { VoiceActionGuard } from '../voice/voice-action-guard.js';
import { VoiceSessionCoordinator } from '../voice/voice-coordinator.js';
import type { ProxyWebSocketFactory } from '../voice/ws-proxy.js';

const CAPABILITIES_PATH = path.resolve(
  __dirname,
  '../../../client/public/models/neeko_capabilities.json',
);

function makeFakeFishSocket() {
  const listeners = new Map<string, Array<(ev?: unknown) => void>>();
  const sent: Array<Record<string, unknown>> = [];
  const socket = {
    readyState: 1,
    binaryType: 'arraybuffer',
    addEventListener(type: string, cb: (ev?: unknown) => void) {
      const list = listeners.get(type) ?? [];
      list.push(cb);
      listeners.set(type, list);
    },
    removeEventListener(type: string, cb: (ev?: unknown) => void) {
      const list = listeners.get(type) ?? [];
      const idx = list.indexOf(cb);
      if (idx >= 0) list.splice(idx, 1);
    },
    send(data: unknown) {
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

describe('M4.1 TTS per-segment prosody overrides', () => {
  it('MiniMax HTTPS overrides voice_setting.emotion/speed per sentence', async () => {
    const bodies: Array<{
      text: string;
      voice_setting: { voice_id: string; speed: number; emotion?: string };
    }> = [];
    const provider = new MiniMaxTtsStreamProvider({
      apiKey: 'mm-key',
      transport: 'https',
      fetchFn: (async (_url, init) => {
        bodies.push(JSON.parse(String(init?.body)) as (typeof bodies)[number]);
        return new Response('data: {"data":{"status":2}}\n', { status: 200 });
      }) as typeof fetch,
    });

    const session = await provider.connect(1, {
      voiceId: 'mm-voice',
      speed: 1.12,
      emotion: 'pout',
    });
    await session.pushTextDelta('第一句。', { emotion: 'sad', speed: 0.9 });
    await session.pushTextDelta('第二句。');
    await session.finishText();

    expect(bodies).toHaveLength(2);
    expect(bodies[0]!.voice_setting.speed).toBe(0.9);
    expect(bodies[0]!.voice_setting.emotion).toBe('sad');
    // Falls back to session config when segment has no override.
    expect(bodies[1]!.voice_setting.speed).toBe(1.12);
    expect(bodies[1]!.voice_setting.emotion).toBe('angry');
  });

  it('Fish WS prefixes only whitelisted [tag] from voiceEmotion and never forwards injected text', async () => {
    const fake = makeFakeFishSocket();
    const provider = new FishAudioTtsStreamProvider({
      apiKey: 'fish-key',
      model: 's2.1-pro',
      createSocket: (() => {
        queueMicrotask(fake.emitOpen);
        return fake.socket;
      }) as unknown as ProxyWebSocketFactory,
    });
    const session = await provider.connect(1, { voiceId: 'ref' });
    await session.pushTextDelta('你好呀。', { emotion: 'whisper' });
    await session.pushTextDelta('第二句。', { emotion: 'cheerful' });
    await session.pushTextDelta('第三句。', { emotion: 'evil] [tag' });
    await session.pushTextDelta('第四句。', { emotion: '[sigh]' });
    await session.pushTextDelta('[sad] 已有标签。', { emotion: 'sad' });
    await session.abort();

    const texts = fake.sent
      .filter((f) => f.event === 'text')
      .map((f) => String(f.text));
    expect(texts[0]).toBe('[whisper] 你好呀。');
    expect(texts[1]).toBe('[happy] 第二句。');
    expect(texts[2]).toBe('第三句。');
    expect(texts[3]).toBe('第四句。');
    expect(texts[4]).toBe('[sad] 已有标签。');
    for (const t of texts) {
      expect(t).not.toContain('evil');
      expect(t).not.toContain('[tag');
    }
  });
});

function createStubTransport() {
  return {
    healthCheck: async () => true,
    getSnapshot: async () => {
      throw new Error('unused');
    },
    enqueueEvent: async () => ({ inserted: true }),
    simulate: async () => ({ eventId: 'e', inserted: true }),
    debugEmotion: async () => ({}),
    debugDreaming: async () => ({}),
  };
}

describe('M4.1 WSS replay authoritative segment_timing', () => {
  it('emits segment_timing once for 100% of segments on WSS async PCM with per-segment prosody', async () => {
    const jsonMessages: VoiceServerMessage[] = [];
    const binaryFrames: Uint8Array[] = [];
    const pushes: Array<{ text: string; prosody?: { emotion?: string; speed?: number } }> = [];
    const clock = createFixedClock('2026-12-14T10:00:00.000Z');

    const asr: AsrStreamProvider = {
      providerId: 'fake-asr',
      async startUtterance(turnId) {
        return {
          turnId,
          async pushPcm() {},
          async finishUtterance() {
            return '测试语音';
          },
          async abort() {},
          onPartial: () => () => {},
          onFinal: () => () => {},
          onError: () => () => {},
        };
      },
    };

    const tts: TtsStreamProvider = {
      providerId: 'fake-wss-tts',
      async connect(turnId) {
        const chunkCbs: Array<(pcm: Uint8Array, seq: number) => void> = [];
        const errorCbs: Array<(err: Error) => void> = [];
        let seq = 0;
        return {
          turnId,
          async pushTextDelta(text, prosody) {
            pushes.push({ text, ...(prosody ? { prosody } : {}) });
            // Fire-and-forget WSS semantics: no PCM arrives synchronously.
          },
          async finishText() {
            // Simulate vendor streaming PCM bytes asynchronously at finish; total
            // 60_000 bytes = 1250ms @ 24kHz PCM16 partition by cleaned chars.
            for (const cb of chunkCbs) {
              cb(new Uint8Array(30_000), seq++);
              cb(new Uint8Array(30_000), seq++);
            }
          },
          async abort() {},
          onPcmChunk(cb) {
            chunkCbs.push(cb);
            return () => {};
          },
          onError(cb) {
            errorCbs.push(cb);
            return () => {};
          },
        };
      },
    };

    const coordinator = new VoiceSessionCoordinator({
      brainTransport: createStubTransport(),
      asrProvider: asr,
      ttsProvider: tts,
      ttsVendor: 'minimax',
      llmClient: {
        async streamTurn({ onDirective, onTextDelta }) {
          onDirective?.({ mood: 'CatSmile', voice: 'soft', speed: '0.9' });
          onTextDelta?.('第一句话。');
          onDirective?.({ mood: 'EyeDilate', voice: 'cheerful' });
          onTextDelta?.('第二句话。');
          return { fullText: '第一句话。第二句话。', toolDispatchRequests: [] };
        },
        async summarizeCall() {
          return { summaryText: 'ok', todos: [] };
        },
      },
      budgetTracker: new VoiceBudgetTracker({ clock }),
      actionGuard: new VoiceActionGuard({ capabilitiesPath: CAPABILITIES_PATH }),
      fillerDelayGateMs: 0,
      clock,
    } as ConstructorParameters<typeof VoiceSessionCoordinator>[0]);

    const handle = coordinator.onConnect({
      sessionId: 'vs_m4_wss',
      replacedPrior: false,
      socket: {
        sendJson: (m) => jsonMessages.push(m),
        sendBinary: (frame) => binaryFrames.push(frame),
        close: () => {},
        isOpen: () => true,
      },
    });

    await handle.onClientMessage?.({
      type: 'voice.hello',
      protocolVersion: PROTOCOL_VERSION,
      clientSampleRateHz: 48_000,
      vadProfile: 'headset',
      mode: 'vad',
    });
    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 1 });
    await handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
    await coordinator.waitForIdle();

    const boundaries = jsonMessages.filter(
      (m): m is Extract<VoiceServerMessage, { type: 'voice.assistant.segment_boundary' }> =>
        m.type === 'voice.assistant.segment_boundary',
    );
    const timings = jsonMessages.filter(
      (m): m is Extract<VoiceServerMessage, { type: 'voice.assistant.segment_timing' }> =>
        m.type === 'voice.assistant.segment_timing',
    );
    expect(boundaries.length).toBeGreaterThanOrEqual(2);
    expect(timings).toHaveLength(boundaries.length);
    expect(new Set(timings.map((t) => t.segmentId)).size).toBe(boundaries.length);
    for (const t of timings) {
      expect(t.byteLength).toBeGreaterThan(0);
      expect(t.actualDurationMs).toBeGreaterThanOrEqual(1);
      expect(t.startByte).toBeGreaterThanOrEqual(0);
    }
    const sorted = [...timings].sort((a, b) => a.segmentId - b.segmentId);
    for (let i = 1; i < sorted.length; i++) {
      expect(sorted[i]!.actualDurationMs).toBeGreaterThan(0);
    }
    expect(sorted.reduce((sum, t) => sum + t.byteLength, 0)).toBe(60_000);
    expect(binaryFrames.length).toBeGreaterThanOrEqual(2);

    // Per-segment prosody parsed from <seg/> audio attrs reaches TTS pushTextDelta.
    expect(pushes[0]?.prosody).toEqual({ emotion: 'soft', speed: 0.9 });
    expect(pushes[1]?.prosody).toEqual({ emotion: 'cheerful' });
  });
});

describe('M4.2 VoiceActionGuard case normalization, Eye channels and mutex', () => {
  const stand: VoiceBodyState = { posture: 'stand', outfit: 'work', lastInteractionSec: 0 };

  it('preserves canonical case for custom moods and accepts Eye* via mood or eye', () => {
    const guard = new VoiceActionGuard({ capabilitiesPath: CAPABILITIES_PATH });

    const sm = guard.guardWithReport({ mood: 'catsmile' }, stand);
    expect(sm.directive.mood).toBe('CatSmile');

    const tongue = guard.guardWithReport({ mood: 'winktongue' }, stand);
    expect(tongue.directive.mood).toBe('WinkTongue');

    for (const eye of ['EyeDilate', 'EyeShrink', 'EyeSquint', 'EyeCross']) {
      const viaEye = guard.guardWithReport({ eye: eye.toLowerCase() }, stand);
      expect(viaEye.directive.eye).toBe(eye);
      const viaMood = guard.guardWithReport({ mood: eye.toLowerCase() }, stand);
      expect(viaMood.directive.eye).toBe(eye);
      expect(viaMood.directive.mood === undefined || viaMood.directive.mood === eye).toBe(true);
    }

    const prompt = guard.buildCapabilitiesPromptBlock(stand);
    expect(prompt).toContain('CatSmile');
    expect(prompt).toContain('EyeDilate');
    expect(prompt).toContain('EyeSquint');
  });

  it('zeros mutually exclusive eye tokens using capabilities v2.4.0 adjacency', () => {
    const guard = new VoiceActionGuard({ capabilitiesPath: CAPABILITIES_PATH });

    // EyeDilate <-> EyeShrink: first token wins, conflicting second is cleared.
    const r1 = guard.guardWithReport({ eye: 'EyeDilate,EyeShrink' }, stand);
    expect(r1.directive.eye).toBe('EyeDilate');
    expect(r1.guardFlags).toContain('eye_vfx_mutex');

    const r2 = guard.guardWithReport({ mood: 'EyeShrink', eye: 'EyeDilate' }, stand);
    expect(r2.directive.eye).toBe('EyeDilate');
    expect(r2.directive.mood).not.toBe('EyeShrink');

    // EyeCross conflicts with star_eyes and dark_eyes in v2.4.0.
    const r3 = guard.guardWithReport({ eye: 'star_eyes,EyeCross' }, stand);
    expect(r3.directive.eye).toBe('star_eyes');
    const r4 = guard.guardWithReport({ eye: 'EyeCross,dark_eyes' }, stand);
    expect(r4.directive.eye).toBe('EyeCross');

    // EyeSquint has no mutex group; it can combine with smirk/pout.
    const r5 = guard.guardWithReport({ mood: 'smirk', eye: 'EyeSquint' }, stand);
    expect(r5.directive.eye).toBe('EyeSquint');
    expect(r5.directive.mood).toBe('smirk');
  });
});
