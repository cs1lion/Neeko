import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createFixedClock,
  PROTOCOL_VERSION,
  type AsrStreamProvider,
  type TtsStreamProvider,
} from '@neeko/protocol';
import { removeTreeRobust } from '../../../../packages/memory/src/index.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AliyunParaformerAsrAdapter } from '../voice/asr-paraformer.js';
import { VoiceBudgetTracker } from '../voice/budget-tracker.js';
import {
  OpenAiFastVoiceLlmClient,
  createFastVoiceLlmClientFromEnv,
  resolveThinkingDisableStyle,
  type FastVoiceLlmClient,
} from '../voice/fast-voice-llm.js';
import { SentenceChunker, stripSpokenMarkdown } from '../voice/sentence-chunker.js';
import {
  DEFAULT_FISH_SPEED,
  FishAudioTtsStreamProvider,
  decodeMsgpack,
  encodeMsgpack,
  resolveFishSpeechSpeed,
} from '../voice/tts-fish.js';
import { MiniMaxTtsStreamProvider } from '../voice/tts-minimax.js';
import {
  VoiceSessionCoordinator,
  type VoiceTurnLatencyMetrics,
} from '../voice/voice-coordinator.js';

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

describe('Task 4A — SentenceChunker, VoiceBudgetTracker & ASR/TTS Adapters', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-voice-pipe-'));
  });

  afterEach(async () => {
    await removeTreeRobust(tmpDir);
  });

  it('strips markdown/stage directions and chunks first sentence aggressively on punctuation', () => {
    expect(stripSpokenMarkdown('**喂！**（轻笑）先看`PR #42`，*别急*。')).toBe('喂！先看PR #42，别急。');

    const chunker = new SentenceChunker();
    const out: string[] = [];
    out.push(...chunker.push('**哼，**先等'));
    expect(out).toEqual([]);

    out.push(...chunker.push('一下嘛！我这就帮'));
    expect(out).toEqual(['哼，先等一下嘛！']);

    out.push(...chunker.push('你查一下那个仓库的 CI 状态。然后'));
    expect(out).toEqual(['哼，先等一下嘛！', '我这就帮你查一下那个仓库的 CI 状态。']);

    out.push(...chunker.flush());
    expect(out).toEqual(['哼，先等一下嘛！', '我这就帮你查一下那个仓库的 CI 状态。', '然后']);
  });

  it('tracks Asia/Shanghai daily & monthly voice quotas, persists throttled atomic JSON, and blocks over budget', async () => {
    const clock = createFixedClock('2026-11-25T15:50:00.000Z');
    const usagePath = path.join(tmpDir, 'voice-usage.json');
    const tracker = new VoiceBudgetTracker({
      usageFilePath: usagePath,
      monthlyBudgetCny: 0.05,
      timezone: 'Asia/Shanghai',
      clock,
    });
    await tracker.init();

    tracker.recordTtsText('你'.repeat(100), 'minimax');
    tracker.recordAsrSeconds(10);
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

    clock.setNow('2026-11-25T16:05:00.000Z');
    tracker.recordTtsText('好'.repeat(25), 'minimax');
    expect(tracker.getSnapshot().dailyDate).toBe('2026-11-26');
    expect(tracker.getSnapshot().dailyTtsChars).toBe(50);
    expect(tracker.isBudgetExceeded()).toBe(true);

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

describe('Voice Latency Instrumentation, ASR Reuse, Parallel TTS & Qwen enable_thinking', () => {
  it('maps spark/glm-4 to thinking.type=disabled and qwen/aliyuncs/dashscope to top-level enable_thinking=false without cross-pollution', async () => {
    expect(
      resolveThinkingDisableStyle('https://maas-api.cn-huabei-1.xf-yun.com/v2', 'spark-x2.6-4b'),
    ).toBe('thinking_object');
    expect(
      resolveThinkingDisableStyle('https://open.bigmodel.cn/api/paas/v4', 'glm-4.6v-flash'),
    ).toBe('thinking_object');
    expect(
      resolveThinkingDisableStyle(
        'https://ws-pw52nvimxz7oeovg.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
        'qwen4-max',
      ),
    ).toBe('enable_thinking_false');
    expect(
      resolveThinkingDisableStyle(
        'https://dashscope.aliyuncs.com/compatible-mode/v1',
        'qwen-turbo',
      ),
    ).toBe('enable_thinking_false');
    expect(
      resolveThinkingDisableStyle(
        'https://ws-pw52nvimxz7oeovg.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
        'qwen4-max',
        false,
      ),
    ).toBe('none');

    const seenPayloads: Array<Record<string, unknown>> = [];
    const fetchMock = (async (_url: string | URL | Request, init?: RequestInit) => {
      seenPayloads.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response('data: {"choices":[{"delta":{"content":"好的。"}}]}\n\ndata: [DONE]\n\n', {
        status: 200,
      });
    }) as typeof fetch;

    const ac = new AbortController();

    const qwenPlusGlm = new OpenAiFastVoiceLlmClient({
      textBaseUrl: 'https://ws-pw52nvimxz7oeovg.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
      textApiKey: 'bailian-secret',
      textModel: 'qwen4-max',
      visionBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      visionApiKey: 'zhipu-secret',
      visionModel: 'glm-4.6v-flash',
      fetchFn: fetchMock,
    });
    await qwenPlusGlm.streamTurn({
      systemPrompt: 'sys',
      history: [],
      userText: 'hi',
      signal: ac.signal,
      onTextDelta: () => {},
    });
    await qwenPlusGlm.streamTurn({
      systemPrompt: 'sys',
      history: [],
      userText: 'look',
      visionJpegBase64: 'AQID',
      signal: ac.signal,
      onTextDelta: () => {},
    });

    const sparkPlusQwenVl = new OpenAiFastVoiceLlmClient({
      textBaseUrl: 'https://maas-api.cn-huabei-1.xf-yun.com/v2',
      textApiKey: 'spark-secret',
      textModel: 'spark-x2.6-4b',
      visionBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      visionApiKey: 'qwen-secret',
      visionModel: 'qwen3-vl-plus',
      fetchFn: fetchMock,
    });
    await sparkPlusQwenVl.streamTurn({
      systemPrompt: 'sys',
      history: [],
      userText: 'hi',
      signal: ac.signal,
      onTextDelta: () => {},
    });
    await sparkPlusQwenVl.streamTurn({
      systemPrompt: 'sys',
      history: [],
      userText: 'look',
      visionJpegBase64: 'AQID',
      signal: ac.signal,
      onTextDelta: () => {},
    });

    const explicitOff = new OpenAiFastVoiceLlmClient({
      textBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      textApiKey: 'k',
      textModel: 'qwen4-max',
      textDisableThinking: false,
      fetchFn: fetchMock,
    });
    await explicitOff.streamTurn({
      systemPrompt: 'sys',
      history: [],
      userText: 'think',
      signal: ac.signal,
      onTextDelta: () => {},
    });

    expect(seenPayloads[0]?.enable_thinking).toBe(false);
    expect(seenPayloads[0]?.thinking).toBeUndefined();
    expect(seenPayloads[1]?.thinking).toEqual({ type: 'disabled' });
    expect(seenPayloads[1]?.enable_thinking).toBeUndefined();
    expect(seenPayloads[2]?.thinking).toEqual({ type: 'disabled' });
    expect(seenPayloads[2]?.enable_thinking).toBeUndefined();
    expect(seenPayloads[3]?.enable_thinking).toBe(false);
    expect(seenPayloads[3]?.thinking).toBeUndefined();
    expect(seenPayloads[4]?.enable_thinking).toBeUndefined();
    expect(seenPayloads[4]?.thinking).toBeUndefined();
  });

  it('injects thinking:{type:"disabled"} for glm-4v-flash vision frames (stable default) without touching qwen mapping', async () => {
    expect(
      resolveThinkingDisableStyle('https://open.bigmodel.cn/api/paas/v4', 'glm-4v-flash'),
    ).toBe('thinking_object');
    expect(
      resolveThinkingDisableStyle('https://open.bigmodel.cn/api/paas/v4', 'glm-4.6v-flash'),
    ).toBe('thinking_object');

    const seenPayloads: Array<Record<string, unknown>> = [];
    const fetchMock = (async (_url: string | URL | Request, init?: RequestInit) => {
      seenPayloads.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response('data: {"choices":[{"delta":{"content":"红色圆形。"}}]}\n\ndata: [DONE]\n\n', {
        status: 200,
      });
    }) as typeof fetch;

    const client = new OpenAiFastVoiceLlmClient({
      textBaseUrl: 'https://maas-api.cn-huabei-1.xf-yun.com/v2',
      textApiKey: 'spark-secret',
      textModel: 'spark-x2.6-4b',
      visionBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      visionApiKey: 'zhipu-secret',
      visionModel: 'glm-4v-flash',
      fetchFn: fetchMock,
    });

    await client.streamTurn({
      systemPrompt: 'sys',
      history: [],
      userText: 'look',
      visionJpegBase64: 'AQID',
      signal: new AbortController().signal,
      onTextDelta: () => {},
    });

    expect(seenPayloads).toHaveLength(1);
    expect(seenPayloads[0]?.model).toBe('glm-4v-flash');
    expect(seenPayloads[0]?.thinking).toEqual({ type: 'disabled' });
    expect(seenPayloads[0]?.enable_thinking).toBeUndefined();
  });

  it('SentenceChunker flushes early on fullwidth tilde ～ and standard punctuation', () => {
    const chunker = new SentenceChunker();
    expect(chunker.push('早上好呀主人～我来')).toEqual(['早上好呀主人～']);
    expect(chunker.flush()).toEqual(['我来']);
  });

  it('reuses per-session ASR provider with warmUp/closeIdle, overlaps TTS connect with LLM TTFT, and emits 4-hop latency metrics', async () => {
    let clockMs = 10_000;
    const fakeClock = {
      now: () => new Date(clockMs),
      nowMs: () => clockMs,
      nowIso: () => new Date(clockMs).toISOString(),
    };

    let createdProviders = 0;
    let warmUpCalls = 0;
    let closeIdleCalls = 0;
    let ttsConnectStartedAt = 0;
    let llmStreamStartedAt = 0;

    const createAsr = (): AsrStreamProvider => {
      createdProviders += 1;
      return {
        providerId: 'fake-asr',
        async warmUp() {
          warmUpCalls += 1;
        },
        async closeIdle() {
          closeIdleCalls += 1;
        },
        async startUtterance(turnId) {
          return {
            turnId,
            async pushPcm() {},
            async finishUtterance() {
              clockMs += 35;
              return '早安呀';
            },
            async abort() {},
            onPartial: () => () => {},
            onFinal: () => () => {},
            onError: () => () => {},
          };
        },
      };
    };

    const tts: TtsStreamProvider = {
      providerId: 'fake-tts',
      async connect(turnId) {
        ttsConnectStartedAt = clockMs;
        let chunkCb: ((pcm: Uint8Array, seq: number) => void) | null = null;
        return {
          turnId,
          async pushTextDelta() {
            clockMs += 25;
            chunkCb?.(new Uint8Array(960), 0);
          },
          async finishText() {},
          async abort() {},
          onPcmChunk: (cb) => {
            chunkCb = cb;
            return () => {};
          },
          onError: () => () => {},
        };
      },
    };

    const llm: FastVoiceLlmClient = {
      async streamTurn({ onTextDelta }) {
        llmStreamStartedAt = clockMs;
        clockMs += 60;
        onTextDelta('早安，');
        clockMs += 15;
        onTextDelta('今天也加油呀！');
        return { fullText: '早安，今天也加油呀！', toolDispatchRequests: [] };
      },
      async summarizeCall() {
        return { summaryText: 'ok', todos: [] };
      },
    };

    const logs: string[] = [];
    const metricsList: VoiceTurnLatencyMetrics[] = [];

    const coordinator = new VoiceSessionCoordinator({
      brainTransport: {
        healthCheck: async () => true,
        getSnapshot: async () => {
          throw new Error('x');
        },
        enqueueEvent: async () => ({ inserted: true }),
        simulate: async () => ({ eventId: '1', inserted: true }),
        debugEmotion: async () => ({}),
        debugDreaming: async () => ({}),
      },
      asrProvider: createAsr,
      ttsProvider: tts,
      llmClient: llm,
      budgetTracker: new VoiceBudgetTracker({ clock: fakeClock }),
      clock: fakeClock,
      onTurnLatencyMetrics: (m) => metricsList.push(m),
      onLog: (line) => logs.push(line),
    });

    const handle = coordinator.onConnect({
      sessionId: 'vs_lat',
      replacedPrior: false,
      socket: {
        sendJson: () => {},
        sendBinary: () => {},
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
    expect(warmUpCalls).toBe(1);

    for (const turnId of [1, 2]) {
      await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId });
      await handle.onClientMessage?.({ type: 'voice.utterance.end', turnId });
      await coordinator.waitForIdle();
    }
    expect(createdProviders).toBe(1);
    expect(ttsConnectStartedAt).toBe(llmStreamStartedAt);

    expect(metricsList).toHaveLength(2);
    expect(metricsList[0]).toMatchObject({
      routePath: 'A',
      asrTailMs: 35,
      llmTtftMs: 60,
      firstSentenceMs: 15,
      ttsFirstChunkMs: 25,
      totalAfterAsrMs: 100,
    });
    expect(logs.some((l) => l.includes('[latency]') && l.includes('asrTailMs=35'))).toBe(true);

    await handle.onClose?.('client_close');
    expect(closeIdleCalls).toBe(1);
  });
});

describe('T6 — createFastVoiceLlmClientFromEnv gateway/direct governance', () => {
  interface CapturedRequest {
    url: string;
    headers: Record<string, string>;
    body: Record<string, unknown>;
  }

  function makeCaptureFetch(captured: CapturedRequest[]) {
    return (async (url: string | URL | Request, init?: RequestInit) => {
      const rawHeaders = init?.headers as Record<string, string> | Headers | undefined;
      const headers =
        rawHeaders instanceof Headers ? Object.fromEntries(rawHeaders) : { ...(rawHeaders ?? {}) };
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      captured.push({ url: String(url), headers, body });
      if (body.stream === false) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: '{"summaryText":"备忘","todos":[]}' } }],
          }),
          { status: 200 },
        );
      }
      return new Response(
        'data: {"choices":[{"delta":{"content":"好的。"}}]}\n\ndata: [DONE]\n\n',
        { status: 200 },
      );
    }) as typeof fetch;
  }

  function lowerHeaders(headers: Record<string, string>): Record<string, string> {
    return Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  }

  function callTextTurn(client: FastVoiceLlmClient, visionJpegBase64?: string) {
    return client.streamTurn({
      systemPrompt: 'sys',
      history: [],
      userText: visionJpegBase64 ? 'look' : 'hi',
      ...(visionJpegBase64 ? { visionJpegBase64 } : {}),
      signal: new AbortController().signal,
      onTextDelta: () => {},
    });
  }

  it('a) auto + model gateway + internal token routes text/vision/summary through :4102 with profile headers', async () => {
    const captured: CapturedRequest[] = [];
    const env = {
      NODE_ENV: 'test',
      NEEKO_MODEL_GATEWAY_URL: 'http://127.0.0.1:4102',
      NEEKO_INTERNAL_TOKEN: 'dummy-internal-token',
    };
    const result = createFastVoiceLlmClientFromEnv(env, { fetchFn: makeCaptureFetch(captured) });
    expect(result).not.toBeNull();
    expect(result!.textRoute).toBe('model-gateway');
    expect(result!.visionRoute).toBe('model-gateway');

    await callTextTurn(result!.client);
    await callTextTurn(result!.client, 'AQID');
    await result!.client.summarizeCall({
      transcriptHighlights: ['你好'],
      validTurnCount: 1,
      endReason: 'user_close',
      durationSec: 12,
    });

    expect(captured).toHaveLength(3);

    const textReq = captured[0]!;
    expect(textReq.url).toBe('http://127.0.0.1:4102/v1/chat/completions');
    const textH = lowerHeaders(textReq.headers);
    expect(textH['x-neeko-profile']).toBe('text.reason');
    expect(textH['authorization']).toBe('Bearer dummy-internal-token');
    expect(textReq.body.model).toBe('text.reason');

    const visionReq = captured[1]!;
    expect(visionReq.url).toBe('http://127.0.0.1:4102/v1/chat/completions');
    const visionH = lowerHeaders(visionReq.headers);
    expect(visionH['x-neeko-profile']).toBe('vision');
    expect(visionH['authorization']).toBe('Bearer dummy-internal-token');
    expect(visionReq.body.model).toBe('vision');

    const summaryReq = captured[2]!;
    const summaryH = lowerHeaders(summaryReq.headers);
    expect(summaryH['x-neeko-profile']).toBe('text.reason');
    expect(summaryH['authorization']).toBe('Bearer dummy-internal-token');
    expect(summaryReq.body.model).toBe('text.reason');
  });

  it('a2) gateway URL already ending /v1 is not doubled', async () => {
    const captured: CapturedRequest[] = [];
    const env = {
      NODE_ENV: 'test',
      NEEKO_MODEL_GATEWAY_URL: 'http://127.0.0.1:4102/v1',
      NEEKO_INTERNAL_TOKEN: 'dummy-internal-token',
    };
    const result = createFastVoiceLlmClientFromEnv(env, { fetchFn: makeCaptureFetch(captured) });
    expect(result).not.toBeNull();
    await callTextTurn(result!.client);
    expect(captured[0]!.url).toBe('http://127.0.0.1:4102/v1/chat/completions');
  });

  it('b) auto with dedicated voice LLM key routes text direct without a profile header', async () => {
    const captured: CapturedRequest[] = [];
    const env = {
      NODE_ENV: 'test',
      NEEKO_MODEL_GATEWAY_URL: 'http://127.0.0.1:4102',
      NEEKO_INTERNAL_TOKEN: 'dummy-internal-token',
      NEEKO_VOICE_LLM_BASE_URL: 'https://voice-direct.example.com/v1',
      NEEKO_VOICE_LLM_API_KEY: 'dummy-voice-key',
    };
    const result = createFastVoiceLlmClientFromEnv(env, { fetchFn: makeCaptureFetch(captured) });
    expect(result!.textRoute).toBe('direct');
    expect(result!.visionRoute).toBe('direct');
    await callTextTurn(result!.client);

    const req = captured[0]!;
    expect(req.url).toBe('https://voice-direct.example.com/v1/chat/completions');
    const h = lowerHeaders(req.headers);
    expect(h['x-neeko-profile']).toBeUndefined();
    expect(h['authorization']).toBe('Bearer dummy-voice-key');
    expect(req.body.model).toBe('deepseek-chat');
  });

  it('b2) auto routes text through gateway but vision directly to the dedicated vision baseUrl/key', async () => {
    const captured: CapturedRequest[] = [];
    const env = {
      NODE_ENV: 'test',
      NEEKO_MODEL_GATEWAY_URL: 'http://127.0.0.1:4102',
      NEEKO_INTERNAL_TOKEN: 'dummy-internal-token',
      // Dedicated vision lane wins over the gateway for vision turns.
      NEEKO_VOICE_VISION_BASE_URL: 'https://vision-direct.example.com/v1',
      NEEKO_VOICE_VISION_API_KEY: 'dummy-vision-key',
      // No dedicated voice text lane; NEEKO_LLM_API_KEY must not divert text off the gateway.
      NEEKO_LLM_API_KEY: 'dummy-llm-key',
    };
    const result = createFastVoiceLlmClientFromEnv(env, { fetchFn: makeCaptureFetch(captured) });
    expect(result).not.toBeNull();
    expect(result!.textRoute).toBe('model-gateway');
    expect(result!.visionRoute).toBe('direct');

    await callTextTurn(result!.client);
    await callTextTurn(result!.client, 'AQID');

    expect(captured).toHaveLength(2);

    const textReq = captured[0]!;
    expect(textReq.url).toBe('http://127.0.0.1:4102/v1/chat/completions');
    const textH = lowerHeaders(textReq.headers);
    expect(textH['x-neeko-profile']).toBe('text.reason');
    expect(textH['authorization']).toBe('Bearer dummy-internal-token');

    const visionReq = captured[1]!;
    expect(visionReq.url).toBe('https://vision-direct.example.com/v1/chat/completions');
    const visionH = lowerHeaders(visionReq.headers);
    expect(visionH['x-neeko-profile']).toBeUndefined();
    expect(visionH['authorization']).toBe('Bearer dummy-vision-key');
  });

  it('c) route=gateway forces the gateway even when a dedicated voice key exists', async () => {
    const captured: CapturedRequest[] = [];
    const env = {
      NODE_ENV: 'test',
      NEEKO_MODEL_GATEWAY_URL: 'http://127.0.0.1:4102',
      NEEKO_INTERNAL_TOKEN: 'dummy-internal-token',
      NEEKO_VOICE_LLM_BASE_URL: 'https://voice-direct.example.com/v1',
      NEEKO_VOICE_LLM_API_KEY: 'dummy-voice-key',
      NEEKO_VOICE_LLM_ROUTE: 'gateway',
    };
    const result = createFastVoiceLlmClientFromEnv(env, { fetchFn: makeCaptureFetch(captured) });
    expect(result!.textRoute).toBe('model-gateway');
    expect(result!.visionRoute).toBe('model-gateway');
    await callTextTurn(result!.client);

    const req = captured[0]!;
    expect(req.url).toBe('http://127.0.0.1:4102/v1/chat/completions');
    const h = lowerHeaders(req.headers);
    expect(h['x-neeko-profile']).toBe('text.reason');
    expect(h['authorization']).toBe('Bearer dummy-internal-token');
    expect(req.body.model).toBe('text.reason');
  });

  it('d) route=direct bypasses the gateway even when gateway URL/token are present', async () => {
    const captured: CapturedRequest[] = [];
    const env = {
      NODE_ENV: 'test',
      NEEKO_MODEL_GATEWAY_URL: 'http://127.0.0.1:4102',
      NEEKO_INTERNAL_TOKEN: 'dummy-internal-token',
      NEEKO_LLM_BASE_URL: 'https://llm-direct.example.com/v1',
      NEEKO_LLM_API_KEY: 'dummy-llm-key',
      NEEKO_VOICE_LLM_ROUTE: 'direct',
    };
    const result = createFastVoiceLlmClientFromEnv(env, { fetchFn: makeCaptureFetch(captured) });
    expect(result!.textRoute).toBe('direct');
    expect(result!.visionRoute).toBe('direct');
    await callTextTurn(result!.client);

    const req = captured[0]!;
    expect(req.url).toBe('https://llm-direct.example.com/v1/chat/completions');
    const h = lowerHeaders(req.headers);
    expect(h['x-neeko-profile']).toBeUndefined();
    expect(h['authorization']).toBe('Bearer dummy-llm-key');
    expect(req.body.model).toBe('deepseek-chat');
  });

  it('e) production gateway route without internal token fails closed; non-production falls back to local dev token', () => {
    const prodEnv = {
      NODE_ENV: 'production',
      NEEKO_MODEL_GATEWAY_URL: 'http://127.0.0.1:4102',
    };
    expect(createFastVoiceLlmClientFromEnv(prodEnv, {})).toBeNull();

    const devCaptured: CapturedRequest[] = [];
    const devEnv = {
      NODE_ENV: 'test',
      NEEKO_MODEL_GATEWAY_URL: 'http://127.0.0.1:4102',
    };
    const dev = createFastVoiceLlmClientFromEnv(devEnv, {
      fetchFn: makeCaptureFetch(devCaptured),
    });
    expect(dev).not.toBeNull();
    expect(dev!.textRoute).toBe('model-gateway');
    expect(dev!.visionRoute).toBe('model-gateway');
  });

  it('f) invalid NEEKO_VOICE_LLM_ROUTE falls back to auto', async () => {
    const captured: CapturedRequest[] = [];
    const env = {
      NODE_ENV: 'test',
      NEEKO_MODEL_GATEWAY_URL: 'http://127.0.0.1:4102',
      NEEKO_INTERNAL_TOKEN: 'dummy-internal-token',
      NEEKO_VOICE_LLM_ROUTE: 'bogus',
    };
    const result = createFastVoiceLlmClientFromEnv(env, { fetchFn: makeCaptureFetch(captured) });
    expect(result!.textRoute).toBe('model-gateway');
    expect(result!.visionRoute).toBe('model-gateway');
  });
});
