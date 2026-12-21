import { describe, expect, it } from 'vitest';
import type { TtsWordTimestamp } from '@neeko/protocol';
import {
  MiniMaxTtsStreamProvider,
  normalizeMiniMaxWordTimestamps,
} from '../voice/tts-minimax.js';
import type { ProxyWebSocketFactory } from '../voice/ws-proxy.js';

function makeFakeWsSocket() {
  const listeners = new Map<string, Array<(ev?: unknown) => void>>();
  const sent: Array<Record<string, unknown>> = [];
  const socket = {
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
      const msg = JSON.parse(String(data)) as Record<string, unknown>;
      sent.push(msg);
      if (msg.event === 'task_start') {
        queueMicrotask(() => emitMessage({ event: 'task_started' }));
      } else if (msg.event === 'task_finish') {
        queueMicrotask(() => emitMessage({ event: 'task_finished' }));
      }
    },
    close() {},
  };
  function emitMessage(payload: unknown): void {
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
    for (const cb of [...(listeners.get('message') ?? [])]) cb({ data: text });
  }
  return {
    socket,
    sent,
    emitOpen: () => {
      for (const cb of [...(listeners.get('open') ?? [])]) cb({});
    },
    emitMessage,
  };
}

describe('normalizeMiniMaxWordTimestamps', () => {
  it('keeps valid words, sorts by begin, swaps reversed bounds, drops invalid/zero/duplicate', () => {
    const raw = [
      { word: '你', time_begin: 120, time_end: 240, word_begin: 0, word_end: 1 },
      { word: '好', time_begin: 240, time_end: 360, word_begin: 1, word_end: 2 },
      { word: '吗', time_begin: 360, time_end: 420 },
      { word: '啦', time_begin: 500, time_end: 440 }, // reversed
      { word: '嗯', time_begin: 600, time_end: 600 }, // zero duration
      { time_begin: 700, time_end: 760 }, // missing word
      { word: '哦', time_begin: 'x', time_end: 800 }, // non-numeric time
      { word: '你', time_begin: 120, time_end: 240, word_begin: 0, word_end: 1 }, // duplicate
    ];
    const words = normalizeMiniMaxWordTimestamps(raw);
    expect(words.map((w) => w.word)).toEqual(['你', '好', '吗', '啦']);

    const la = words.find((w) => w.word === '啦')!;
    expect(la.beginMs).toBe(440);
    expect(la.endMs).toBe(500);

    const ma = words.find((w) => w.word === '吗')!;
    expect(ma.charBegin).toBe(-1);
    expect(ma.charEnd).toBe(-1);
  });

  it('returns an empty array for non-array payloads', () => {
    expect(normalizeMiniMaxWordTimestamps(null)).toEqual([]);
    expect(normalizeMiniMaxWordTimestamps('nope')).toEqual([]);
    expect(normalizeMiniMaxWordTimestamps({})).toEqual([]);
  });
});

describe('MiniMaxTtsStreamProvider word timeline', () => {
  it('HTTPS enables subtitles and forwards normalized timestamped_words via onWordTimeline', async () => {
    const sseBody = [
      'data: {"data":{"audio":"0102","subtitle":{"timestamped_words":[{"word":"你","time_begin":0,"time_end":120,"word_begin":0,"word_end":1}]}}}',
      'data: {"data":{"audio":"0304"}}',
    ].join('\n\n');
    let capturedBody: unknown = null;
    const provider = new MiniMaxTtsStreamProvider({
      apiKey: 'minimax-key',
      transport: 'https',
      subtitleTimestamps: true,
      fetchFn: (async (_url, init) => {
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(sseBody, { status: 200 });
      }) as typeof fetch,
    });

    const sess = await provider.connect(1, { voiceId: 'female-shaonv' });
    const received: TtsWordTimestamp[][] = [];
    sess.onWordTimeline?.((words) => received.push([...words]));
    await sess.pushTextDelta('你好');
    await sess.finishText();

    expect((capturedBody as Record<string, unknown>).subtitle_enable).toBe(true);
    expect((capturedBody as Record<string, unknown>).subtitle_type).toBe('word');
    expect(received).toHaveLength(1);
    expect(received[0]![0]!.word).toBe('你');
  });

  it('HTTPS leaves the audio-only request untouched when subtitleTimestamps is off', async () => {
    const sseBody = 'data: {"data":{"audio":"0102"}}\n\n';
    let capturedBody: unknown = null;
    const provider = new MiniMaxTtsStreamProvider({
      apiKey: 'minimax-key',
      transport: 'https',
      fetchFn: (async (_url, init) => {
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(sseBody, { status: 200 });
      }) as typeof fetch,
    });

    const sess = await provider.connect(1, { voiceId: 'female-shaonv' });
    await sess.pushTextDelta('你好');
    await sess.finishText();

    expect(capturedBody).not.toHaveProperty('subtitle_enable');
    expect(capturedBody).not.toHaveProperty('subtitle_type');
  });

  it('WSS advertises word_streaming in task_start and forwards inbound subtitle words', async () => {
    const fake = makeFakeWsSocket();
    const provider = new MiniMaxTtsStreamProvider({
      apiKey: 'minimax-key',
      transport: 'wss',
      subtitleTimestamps: true,
      createSocket: (() => {
        queueMicrotask(fake.emitOpen);
        return fake.socket;
      }) as unknown as ProxyWebSocketFactory,
    });

    const sess = await provider.connect(1, { voiceId: 'v1' });
    const received: TtsWordTimestamp[][] = [];
    sess.onWordTimeline?.((words) => received.push([...words]));
    await sess.pushTextDelta('你好');
    fake.emitMessage({
      data: {
        audio: '',
        subtitle: { timestamped_words: [{ word: '你', time_begin: 0, time_end: 120 }] },
      },
    });
    await sess.finishText();

    const startMsg = fake.sent.find((m) => m.event === 'task_start')!;
    expect(startMsg.subtitle_enable).toBe(true);
    expect(startMsg.subtitle_type).toBe('word_streaming');
    expect(received).toHaveLength(1);
    expect(received[0]![0]!.word).toBe('你');
  });
});
