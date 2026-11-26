import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createFixedClock } from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoiceBudgetTracker } from '../voice/budget-tracker.js';
import { SentenceChunker, stripSpokenMarkdown } from '../voice/sentence-chunker.js';
import { AliyunParaformerAsrAdapter } from '../voice/asr-paraformer.js';
import { MiniMaxTtsStreamProvider } from '../voice/tts-minimax.js';
import { FishAudioTtsStreamProvider, decodeMsgpack, encodeMsgpack } from '../voice/tts-fish.js';

describe('Task 4A — SentenceChunker, VoiceBudgetTracker & ASR/TTS Adapters', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-voice-pipe-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('strips markdown/stage directions and chunks first sentence aggressively on punctuation', () => {
    expect(stripSpokenMarkdown('**喂！**（轻笑）先看`PR #42`，*别急*。')).toBe('喂！先看PR #42，别急。');

    const chunker = new SentenceChunker();
    const out: string[] = [];
    out.push(...chunker.push('**哼，**先等'));
    expect(out).toEqual([]); // < 6 chars

    out.push(...chunker.push('一下嘛！我这就帮'));
    expect(out).toEqual(['哼，先等一下嘛！']);

    out.push(...chunker.push('你查一下那个仓库的 CI 状态。然后'));
    expect(out).toEqual(['哼，先等一下嘛！', '我这就帮你查一下那个仓库的 CI 状态。']);

    out.push(...chunker.flush());
    expect(out).toEqual(['哼，先等一下嘛！', '我这就帮你查一下那个仓库的 CI 状态。', '然后']);
  });

  it('tracks Asia/Shanghai daily & monthly voice quotas, persists throttled atomic JSON, and blocks over budget', async () => {
    const clock = createFixedClock('2026-11-25T15:50:00.000Z'); // 23:50 Asia/Shanghai
    const usagePath = path.join(tmpDir, 'voice-usage.json');
    const tracker = new VoiceBudgetTracker({
      usageFilePath: usagePath,
      monthlyBudgetCny: 0.05, // tight cap for test
      timezone: 'Asia/Shanghai',
      clock,
    });
    await tracker.init();

    // 100 Chinese chars on MiniMax = 200 effective chars * 0.0002 = 0.04 CNY
    tracker.recordTtsText('你'.repeat(100), 'minimax');
    tracker.recordAsrSeconds(10); // 10 * 0.00024 = 0.0024 CNY -> total 0.0424 CNY
    expect(tracker.isBudgetExceeded()).toBe(false);
    expect(tracker.getRemainingCny()).toBeCloseTo(0.0076, 3);

    await tracker.flushToDisk();
    const raw = JSON.parse(await fs.readFile(usagePath, 'utf8')) as {
      dailyDate: string;
      monthKey: string;
      dailyTtsChars: number;
    };
    expect(raw.dailyDate).toBe('2026-11-25');
    expect(raw.monthKey).toBe('2026-11');
    expect(raw.dailyTtsChars).toBe(200);

    // Cross midnight in Asia/Shanghai (16:05 UTC = 00:05 next day) -> daily resets, monthly keeps!
    clock.setNow('2026-11-25T16:05:00.000Z');
    tracker.recordTtsText('好'.repeat(25), 'minimax'); // +50 chars = +0.01 CNY -> monthly 0.0524 > 0.05
    expect(tracker.getSnapshot().dailyDate).toBe('2026-11-26');
    expect(tracker.getSnapshot().dailyTtsChars).toBe(50);
    expect(tracker.isBudgetExceeded()).toBe(true);

    // Cross month boundary (2026-11-30T16:05Z = 2026-12-01 00:05 Asia/Shanghai) -> monthly resets!
    clock.setNow('2026-11-30T16:05:00.000Z');
    expect(tracker.isBudgetExceeded()).toBe(false);
  });

  it('manages Paraformer per-utterance run-task / finish-task lifecycle and 18s idle close', async () => {
    vi.useFakeTimers();
    try {
      const sentPayloads: Array<Record<string, unknown> | Uint8Array> = [];
      let closedCount = 0;
      const listeners = new Map<string, Array<(ev: unknown) => void>>();

      const fakeSocket = {
        readyState: 1,
        addEventListener(type: string, cb: (ev: unknown) => void) {
          const arr = listeners.get(type) ?? [];
          arr.push(cb);
          listeners.set(type, arr);
        },
        removeEventListener(type: string, cb: (ev: unknown) => void) {
          const arr = listeners.get(type) ?? [];
          listeners.set(
            type,
            arr.filter((fn) => fn !== cb),
          );
        },
        send(data: string | Uint8Array) {
          if (typeof data === 'string') {
            const parsed = JSON.parse(data) as Record<string, unknown>;
            sentPayloads.push(parsed);
            const action = (parsed.header as { action?: string })?.action;
            const taskId = (parsed.header as { task_id?: string })?.task_id;
            if (action === 'run-task') {
              queueMicrotask(() => {
                for (const cb of listeners.get('message') ?? []) {
                  cb({
                    data: JSON.stringify({
                      header: { event: 'task-started', task_id: taskId },
                    }),
                  });
                }
              });
            } else if (action === 'finish-task') {
              queueMicrotask(() => {
                for (const cb of listeners.get('message') ?? []) {
                  cb({
                    data: JSON.stringify({
                      header: { event: 'result-generated', task_id: taskId },
                      payload: { output: { sentence: { text: '帮我看一下 PR' } } },
                    }),
                  });
                  cb({
                    data: JSON.stringify({
                      header: { event: 'task-finished', task_id: taskId },
                    }),
                  });
                }
              });
            }
          } else {
            sentPayloads.push(data);
          }
        },
        close() {
          closedCount += 1;
        },
      };

      const adapter = new AliyunParaformerAsrAdapter({
        apiKey: 'dashscope-test-key',
        wsUrl: 'wss://dashscope.aliyuncs.com/api-ws/v1/inference',
        idleTimeoutMs: 18_000,
        createSocket: () => {
          queueMicrotask(() => {
            for (const cb of listeners.get('open') ?? []) cb({});
          });
          return fakeSocket as unknown as ReturnType<
            typeof import('../voice/ws-proxy.js').createProxyAwareWebSocket
          >;
        },
      });

      const session = await adapter.startUtterance(1);
      await session.pushPcm(new Uint8Array([1, 2, 3, 4]));
      const finalText = await session.finishUtterance();
      expect(finalText).toBe('帮我看一下 PR');
      expect(sentPayloads.some((p) => !(p instanceof Uint8Array) && (p.header as { action?: string })?.action === 'run-task')).toBe(true);
      expect(sentPayloads.some((p) => !(p instanceof Uint8Array) && (p.header as { action?: string })?.action === 'finish-task')).toBe(true);

      // Advance 18s idle -> adapter closes idle WS proactively
      await vi.advanceTimersByTimeAsync(18_100);
      expect(closedCount).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('streams MiniMax speech-2.6-turbo via HTTPS SSE and encodes/decodes Fish s2-pro MsgPack', async () => {
    const sseBody =
      'data: {"data":{"audio":"01020304","status":1}}\n\n' +
      'data: {"data":{"audio":"0506","status":2}}\n\n';
    const provider = new MiniMaxTtsStreamProvider({
      apiKey: 'minimax-key',
      transport: 'https',
      model: 'speech-2.6-turbo',
      fetchFn: (async (_url, init) => {
        const parsed = JSON.parse(String(init?.body)) as { model?: string; stream?: boolean };
        expect(parsed.model).toBe('speech-2.6-turbo');
        expect(parsed.stream).toBe(true);
        return new Response(sseBody, { status: 200 });
      }) as typeof fetch,
    });

    const received: Uint8Array[] = [];
    const sess = await provider.connect(1, { voiceId: 'female-shaonv' });
    sess.onPcmChunk((chunk) => received.push(chunk));
    await sess.pushTextDelta('喂喂，听得到吗？');
    await sess.finishText();

    expect(received.length).toBeGreaterThanOrEqual(2);
    expect(Array.from(received[0]!)).toEqual([1, 2, 3, 4]);
    expect(Array.from(received[1]!)).toEqual([5, 6]);

    // Fish Audio rejects retiring s1 model and supports MsgPack round-trip
    expect(() =>
      new FishAudioTtsStreamProvider({ apiKey: 'fish-key', model: 's1' }),
    ).toThrow(/s1/i);

    const packed = encodeMsgpack({
      event: 'start',
      model: 's2-pro',
      audio: new Uint8Array([9, 8, 7]),
    });
    const unpacked = decodeMsgpack(packed) as { event: string; model: string; audio: Uint8Array };
    expect(unpacked.event).toBe('start');
    expect(unpacked.model).toBe('s2-pro');
    expect(Array.from(unpacked.audio)).toEqual([9, 8, 7]);
  });
});
