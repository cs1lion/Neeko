import {
  PROTOCOL_VERSION,
  type AsrStreamProvider,
  type TtsStreamProvider,
} from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import { VoiceBudgetTracker } from '../voice/budget-tracker.js';
import {
  OpenAiFastVoiceLlmClient,
  resolveThinkingDisableStyle,
  type FastVoiceLlmClient,
} from '../voice/fast-voice-llm.js';
import { SentenceChunker } from '../voice/sentence-chunker.js';
import {
  VoiceSessionCoordinator,
  type VoiceTurnLatencyMetrics,
} from '../voice/voice-coordinator.js';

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

    // 1. qwen4-max text + glm-4.6v-flash vision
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

    // 2. spark-x2.6-4b text + qwen3-vl-plus vision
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

    // 3. explicit disable=false on qwen4-max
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

    // qwen4-max: enable_thinking=false, NO thinking field
    expect(seenPayloads[0]?.enable_thinking).toBe(false);
    expect(seenPayloads[0]?.thinking).toBeUndefined();
    // glm-4.6v-flash: thinking={type:'disabled'}, NO enable_thinking field
    expect(seenPayloads[1]?.thinking).toEqual({ type: 'disabled' });
    expect(seenPayloads[1]?.enable_thinking).toBeUndefined();
    // spark-x2.6-4b: thinking={type:'disabled'}, NO enable_thinking field
    expect(seenPayloads[2]?.thinking).toEqual({ type: 'disabled' });
    expect(seenPayloads[2]?.enable_thinking).toBeUndefined();
    // qwen3-vl-plus: enable_thinking=false, NO thinking field
    expect(seenPayloads[3]?.enable_thinking).toBe(false);
    expect(seenPayloads[3]?.thinking).toBeUndefined();
    // explicit off: neither field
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
              clockMs += 35; // 35ms asrTailMs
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
            clockMs += 25; // 25ms ttsFirstChunkMs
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
        clockMs += 60; // 60ms llmTtftMs
        onTextDelta('早安，');
        clockMs += 15; // +15ms -> firstSentenceMs = 15ms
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

    // Run 2 turns -> ASR provider created ONLY ONCE per session!
    for (const turnId of [1, 2]) {
      await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId });
      await handle.onClientMessage?.({ type: 'voice.utterance.end', turnId });
    }
    expect(createdProviders).toBe(1);

    // TTS connect started at the exact same timestamp as LLM streamTurn (overlapped!)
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
