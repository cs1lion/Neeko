import {
  createInitialEmotionState,
  evaluateEmotionMoment,
  guardPerformanceCue,
  type SomaticBiasProfile,
} from '@neeko/protocol';
import { describe, expect, it, vi } from 'vitest';
import { FishAudioTtsStreamProvider, decodeMsgpack } from '../voice/tts-fish.js';
import { MiniMaxTtsStreamProvider } from '../voice/tts-minimax.js';
import {
  computeProsodyDurationWeight,
  resolveDynamicTtsProsody,
  TurnSegmentTimingTracker,
} from '../voice/voice-coordinator.js';
import type { ProxyWebSocketFactory } from '../voice/ws-proxy.js';

function makeFakeWsSocket(binary = false) {
  const listeners = new Map<string, Array<(ev?: unknown) => void>>();
  const sent: Array<Record<string, unknown>> = [];
  const socket = {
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
      if (binary) {
        const bytes = data instanceof Uint8Array ? data : new Uint8Array(data as ArrayBuffer);
        sent.push(decodeMsgpack(bytes) as Record<string, unknown>);
      } else if (typeof data === 'string') {
        const msg = JSON.parse(data) as Record<string, unknown>;
        sent.push(msg);
        if (msg.event === 'task_start') {
          queueMicrotask(() => {
            for (const cb of [...(listeners.get('message') ?? [])]) {
              cb({ data: JSON.stringify({ event: 'task_started' }) });
            }
          });
        } else if (msg.event === 'task_finish') {
          queueMicrotask(() => {
            for (const cb of [...(listeners.get('message') ?? [])]) {
              cb({ data: JSON.stringify({ event: 'task_finished' }) });
            }
          });
        }
      }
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

describe('M8.3 dual-TTS prosody, weighted WSS tracker & Stage B cue expansion', () => {
  it('resolveDynamicTtsProsody applies somaticBias.voiceSoftnessBias, late_night_coding, and work mode', () => {
    const base = createInitialEmotionState('2026-12-15T23:30:00.000Z');
    const body = { posture: 'sit' as const, outfit: 'work' as const, lastInteractionSec: 0 };

    const bias: SomaticBiasProfile = {
      gazeDwellBias: 0,
      closenessBias: 0,
      blushSensitivity: 0,
      smileBaseline: 0,
      gestureTempoBias: 0,
      voiceSoftnessBias: 0.3,
    };
    const defaultProsody = resolveDynamicTtsProsody(base, body);
    const softened = resolveDynamicTtsProsody(base, body, { somaticBias: bias });
    expect(softened.speed!).toBeLessThan(defaultProsody.speed!);

    const lateNight = evaluateEmotionMoment(base, {
      kind: 'late_night_coding',
      localHour: 23,
      codingDurationMinutes: 90,
      nowIso: '2026-12-15T23:30:00.000Z',
    });
    const lateProsody = resolveDynamicTtsProsody(lateNight, body);
    expect(lateProsody.speed!).toBeLessThanOrEqual(0.94);
    expect(lateProsody.emotion).toBe('relaxed');

    const workProsody = resolveDynamicTtsProsody(lateNight, body, { interactionMode: 'work' });
    expect(workProsody.speed!).toBeGreaterThanOrEqual(1.08);
    expect(workProsody.emotion).toBe('neutral');
  });

  it('Fish WS avoids double inline [tag] when spoken text already begins with another acting tag', async () => {
    const fake = makeFakeWsSocket(true);
    const provider = new FishAudioTtsStreamProvider({
      apiKey: 'fish-key',
      model: 's2.1-pro',
      createSocket: (() => {
        queueMicrotask(fake.emitOpen);
        return fake.socket;
      }) as unknown as ProxyWebSocketFactory,
    });

    const session = await provider.connect(1, { voiceId: 'ref', emotion: 'happy' });
    await session.pushTextDelta('[giggle] 才不是呢。', { emotion: 'happy' });
    await session.pushTextDelta('没有内置标签。', { emotion: 'sad' });
    await session.abort();

    const texts = fake.sent.filter((f) => f.event === 'text').map((f) => String(f.text));
    expect(texts[0]).toBe('[giggle] 才不是呢。');
    expect(texts[1]).toBe('[sad] 没有内置标签。');
  });

  it('MiniMax WSS injects Segment 0 voiceEmotion into task_start when firstSegmentWaitMs > 0 and routes to HTTPS when segmentProsody=true', async () => {
    const fake = makeFakeWsSocket(false);
    const wssProvider = new MiniMaxTtsStreamProvider({
      apiKey: 'mm-key',
      transport: 'wss',
      firstSegmentWaitMs: 80,
      createSocket: (() => {
        queueMicrotask(fake.emitOpen);
        return fake.socket;
      }) as unknown as ProxyWebSocketFactory,
    });
    const wssSession = await wssProvider.connect(1, { voiceId: 'v1', emotion: 'neutral', speed: 1.0 });
    await wssSession.pushTextDelta('第一句。', { emotion: 'sad', speed: 0.92 });
    await wssSession.finishText();

    const startMsg = fake.sent.find((m) => m.event === 'task_start') as
      | { voice_setting: { emotion?: string; speed?: number } }
      | undefined;
    expect(startMsg?.voice_setting.emotion).toBe('sad');
    expect(startMsg?.voice_setting.speed).toBe(0.92);

    const fetchSpy = vi.fn(async () => new Response('data: {"data":{"status":2}}\n', { status: 200 }));
    const segProvider = new MiniMaxTtsStreamProvider({
      apiKey: 'mm-key',
      transport: 'wss',
      segmentProsody: true,
      fetchFn: fetchSpy as unknown as typeof fetch,
    });
    const segSession = await segProvider.connect(2, { voiceId: 'v1' });
    await segSession.pushTextDelta('一。', { emotion: 'happy', speed: 1.1 });
    await segSession.pushTextDelta('二。', { emotion: 'sad', speed: 0.9 });
    await segSession.finishText();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('TurnSegmentTimingTracker partitions WSS PCM bytes by prosody duration weight (ellipses/English/pauses)', () => {
    const wShort = computeProsodyDurationWeight('好呀');
    const wEllipsis = computeProsodyDurationWeight('好……等等，TypeScript！');
    expect(wEllipsis).toBeGreaterThan(wShort * 3);

    const emitted: Array<{ segmentId: number; byteLength: number }> = [];
    const tracker = new TurnSegmentTimingTracker(1, {
      canEmit: () => true,
      sendTiming: (t) => emitted.push({ segmentId: t.segmentId, byteLength: t.byteLength }),
      onWindow: () => {},
      onDrift: () => {},
    });

    // Two segments with identical raw char count (6 chars), very different prosody weight
    tracker.registerSegment({
      segmentId: 0,
      cleanedChars: 6,
      estDurationMs: 1000,
      estStartMs: 0,
      spokenText: '唔……好……',
      leadingSilenceBytes: 0,
    });
    tracker.registerSegment({
      segmentId: 1,
      cleanedChars: 6,
      estDurationMs: 1000,
      estStartMs: 1000,
      spokenText: '我们继续吧啦',
      leadingSilenceBytes: 0,
    });
    tracker.noteAudioBytes(96_000);
    tracker.noteWordTimestamp(0, 1200);
    tracker.finalize();

    expect(emitted).toHaveLength(2);
    expect(emitted[0]!.byteLength).toBeGreaterThan(emitted[1]!.byteLength);
  });

  it('Stage B guardPerformanceCue accepts extended eye/vfx/motion and v2.4.0 eye channels', () => {
    const res = guardPerformanceCue(
      {
        mood: 'CatSmile',
        eye: 'EyeDilate',
        vfx: 'vfx_bulb',
        motion: 'eureka_point',
        fitPolicy: 'auto',
      },
      { source: 'im_stage_b' },
    );
    expect(res.guardFlags).toEqual([]);
    expect(res.cue).toMatchObject({
      source: 'im_stage_b',
      mood: 'CatSmile',
      eye: 'EyeDilate',
      vfx: 'vfx_bulb',
      motion: 'eureka_point',
      fitPolicy: 'auto',
    });
  });
});
