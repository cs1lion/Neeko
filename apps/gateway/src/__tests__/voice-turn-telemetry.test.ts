import fs from 'node:fs/promises';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createFixedClock,
  PROTOCOL_VERSION,
  type AsrStreamProvider,
  type AsrStreamSession,
  type FastDecisionOutput,
  type FastDecisionProvider,
  type InboxEvent,
  type TtsStreamProvider,
  type TtsStreamSession,
  type VoiceContextSnapshot,
  type VoiceServerMessage,
} from '@neeko/protocol';
import {
  SPAN_NAMES,
  initTelemetry,
  type JsonlSpanRecord,
  type TelemetryHandle,
} from '@neeko/telemetry';
import { afterEach, describe, expect, it } from 'vitest';
import type { BrainTransport } from '../brain-transport.js';
import { VoiceBudgetTracker } from '../voice/budget-tracker.js';
import { HttpFastDecisionProvider } from '../voice/fast-decision-provider.js';
import {
  OpenAiFastVoiceLlmClient,
  type FastVoiceLlmClient,
} from '../voice/fast-voice-llm.js';
import { FillerRouter, type VoiceFillerEntry } from '../voice/filler-router.js';
import {
  detectNarratedFalseDone,
  VoiceSessionCoordinator,
  VOICE_TURN_END_REASON_ATTR,
  VOICE_TURN_FIRST_RESPONSE_LATENCY_MS_ATTR,
  VOICE_TURN_NARRATED_FALSE_DONE_ATTR,
  VOICE_TURN_TASK_COMPLETION_LATENCY_MS_ATTR,
  VOICE_TURN_TOOL_CALL_LATENCY_MS_ATTR,
  type VoiceTurnTelemetry,
} from '../voice/voice-coordinator.js';
import type { VoiceSocketSender } from '../voice/voice-ws-server.js';

const CLIENT_TRACEPARENT = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
const CLIENT_TRACEPARENT_2 = '00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-01';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function readRecords(traceDir: string): JsonlSpanRecord[] {
  const records: JsonlSpanRecord[] = [];
  for (const name of readdirSync(traceDir).filter((n) => n.endsWith('.jsonl'))) {
    for (const line of readFileSync(path.join(traceDir, name), 'utf8').trim().split('\n')) {
      if (line.length > 0) records.push(JSON.parse(line) as JsonlSpanRecord);
    }
  }
  return records;
}

function createFakeSender() {
  const jsonMessages: VoiceServerMessage[] = [];
  const sender: VoiceSocketSender = {
    sendJson: (m) => jsonMessages.push(m),
    sendBinary: () => {},
    close: () => {},
    isOpen: () => true,
  };
  return { sender, jsonMessages };
}

function createFakeAsr(): {
  provider: AsrStreamProvider;
  resolveUtterance: (turnId: number, text: string) => void;
} {
  const pending = new Map<number, { resolve: (text: string) => void; finalCbs: Array<(t: string) => void> }>();
  const provider: AsrStreamProvider = {
    providerId: 'fake-asr',
    async startUtterance(turnId): Promise<AsrStreamSession> {
      const finalCbs: Array<(t: string) => void> = [];
      return {
        turnId,
        async pushPcm() {},
        finishUtterance() {
          return new Promise<string>((resolve) => {
            pending.set(turnId, { resolve, finalCbs });
          });
        },
        async abort() {
          pending.delete(turnId);
        },
        onPartial: () => () => {},
        onFinal: (cb) => {
          finalCbs.push(cb);
          return () => {};
        },
        onError: () => () => {},
      };
    },
  };
  return {
    provider,
    resolveUtterance: (turnId, text) => {
      const entry = pending.get(turnId);
      if (!entry) return;
      for (const cb of entry.finalCbs) cb(text);
      entry.resolve(text);
      pending.delete(turnId);
    },
  };
}

function createFakeTts(): TtsStreamProvider {
  return {
    providerId: 'fake-tts',
    async connect(turnId): Promise<TtsStreamSession> {
      const chunkCbs: Array<(pcm: Uint8Array, seq: number) => void> = [];
      let seq = 0;
      return {
        turnId,
        async pushTextDelta(text) {
          const bytes = new Uint8Array(Math.max(4800, text.length * 4800));
          for (const cb of chunkCbs) cb(bytes, seq++);
        },
        async finishText() {},
        async abort() {},
        onPcmChunk(cb) {
          chunkCbs.push(cb);
          return () => {};
        },
        onError: () => () => {},
      };
    },
  };
}

function createTransport(enqueued: InboxEvent[]): BrainTransport {
  const clock = createFixedClock('2026-12-03T12:00:00.000Z');
  return {
    healthCheck: async () => true,
    getSnapshot: async () => {
      throw new Error('unused');
    },
    getVoiceContext: async (): Promise<VoiceContextSnapshot> => ({
      soulExcerpt: 'Neeko',
      emotionState: {
        baseline: { valence: 0.2, arousal: 0.4, affection: 0.6 },
        current: { valence: 0.2, arousal: 0.4, affection: 0.6 },
        activeMoment: null,
        updatedAt: clock.nowIso(),
      },
      recentDiarySummary: '',
      recentTurnHighlights: [],
      pendingApprovalsSummary: [],
      availableTools: [],
    }),
    enqueueEvent: async (ev) => {
      enqueued.push(ev);
      return { inserted: true };
    },
    simulate: async () => ({ eventId: 'e1', inserted: true }),
    debugEmotion: async () => ({}),
    debugDreaming: async () => ({}),
  };
}

function stubDecision(turnAction: FastDecisionOutput['turnAction']): FastDecisionProvider {
  return {
    providerId: 'stub-decision',
    async decide(): Promise<FastDecisionOutput> {
      return {
        turnAction,
        escalateToSlowBrain: false,
        confidence: 0.9,
        latencyMs: 1,
        source: 'remote',
      };
    },
  };
}

describe('neeko.voice.turn — full-path span coverage (#77)', () => {
  const tempDirs: string[] = [];
  const shutdowns: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (shutdowns.length > 0) {
      const fn = shutdowns.pop();
      if (fn) await fn();
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  async function createHarness(options: {
    llm: FastVoiceLlmClient;
    fastDecisionProvider: FastDecisionProvider;
    tracer: TelemetryHandle['tracer'];
    tmpDir: string;
  }) {
    const clock = createFixedClock('2026-12-03T12:00:00.000Z');
    const budget = new VoiceBudgetTracker({
      usageFilePath: path.join(options.tmpDir, 'usage.json'),
      monthlyBudgetCny: 50,
      clock,
    });
    await budget.init();
    const enqueued: InboxEvent[] = [];
    const asr = createFakeAsr();
    const coordinator = new VoiceSessionCoordinator({
      brainTransport: createTransport(enqueued),
      asrProvider: asr.provider,
      ttsProvider: createFakeTts(),
      llmClient: options.llm,
      budgetTracker: budget,
      fastDecisionProvider: options.fastDecisionProvider,
      clock,
      tracer: options.tracer,
    });

    const { sender, jsonMessages } = createFakeSender();
    const handle = coordinator.onConnect({
      sessionId: 'vs_tel',
      replacedPrior: false,
      socket: sender,
    });
    shutdowns.push(async () => {
      await coordinator.waitForIdle();
      await handle.onClose?.('client_close');
    });
    await handle.onClientMessage?.({
      type: 'voice.hello',
      protocolVersion: PROTOCOL_VERSION,
      clientSampleRateHz: 48_000,
      vadProfile: 'headset',
      mode: 'vad',
    });
    return { handle, asr, enqueued, jsonMessages };
  }

  function createTelemetry() {
    const traceDir = mkdtempSync(path.join(os.tmpdir(), 'neeko-voice-turn-'));
    tempDirs.push(traceDir);
    const telemetry = initTelemetry({
      serviceName: 'neeko-gateway-test',
      traceDir,
      env: {},
      registerGlobal: false,
    });
    shutdowns.push(() => telemetry.shutdown());
    return { telemetry, traceDir };
  }

  async function waitForTurnSpans(
    traceDir: string,
    telemetry: TelemetryHandle,
    count: number,
    timeoutMs = 3000,
  ): Promise<JsonlSpanRecord[]> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      await telemetry.forceFlush();
      const turns = readRecords(traceDir).filter((r) => r.name === SPAN_NAMES.VOICE_TURN);
      if (turns.length >= count || Date.now() > deadline) return turns;
      await sleep(25);
    }
  }

  it('closes a completed turn and parents FastDecision + Fast LLM gen_ai.chat under it', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-voice-turn-tmp-'));
    tempDirs.push(tmpDir);
    const { telemetry, traceDir } = createTelemetry();

    const llm = new OpenAiFastVoiceLlmClient({
      textBaseUrl: 'https://llm.test/v1',
      textApiKey: 'k',
      textModel: 'voice-model',
      tracer: telemetry.tracer,
      fetchFn: (async () =>
        new Response(
          [
            'data: {"choices":[{"delta":{"content":"你好呀，我在。"}}]}\n\n',
            'data: {"choices":[{"delta":{}}],"usage":{"prompt_tokens":12,"completion_tokens":5}}\n\n',
            'data: [DONE]\n\n',
          ].join(''),
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        )) as unknown as typeof fetch,
    });
    const decision = new HttpFastDecisionProvider({
      endpointUrl: 'https://decision.test/v1/chat/completions',
      apiKey: 'k',
      model: 'jev-test',
      mode: 'openai_compat',
      tracer: telemetry.tracer,
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content:
                    '{"turnAction":"yield_and_listen","escalateToSlowBrain":true,"confidence":0.9}',
                },
              },
            ],
            usage: { prompt_tokens: 8, completion_tokens: 2 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as unknown as typeof fetch,
    });

    const { handle, asr } = await createHarness({
      llm,
      fastDecisionProvider: decision,
      tracer: telemetry.tracer,
      tmpDir,
    });

    await handle.onClientMessage?.({
      type: 'voice.utterance.start',
      turnId: 1,
      traceparent: CLIENT_TRACEPARENT,
    });
    const endP = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
    await sleep(10);
    asr.resolveUtterance(1, '你好');
    await endP;

    const turns = await waitForTurnSpans(traceDir, telemetry, 1);
    expect(turns).toHaveLength(1);
    const turn = turns[0];
    expect(turn?.attributes[VOICE_TURN_END_REASON_ATTR]).toBe('completed');
    // client traceparent (zero-SDK browser) is the parent → cross-process chain intact
    expect(turn?.trace_id).toBe('4bf92f3577b34da6a3ce929d0e0e4736');

    await telemetry.forceFlush();
    const children = readRecords(traceDir).filter((r) => r.name === SPAN_NAMES.GEN_AI_CHAT);
    expect(children).toHaveLength(2); // FastDecision + Fast LLM, no orphan roots
    for (const child of children) {
      expect(child.parent_span_id).toBe(turn?.span_id);
      expect(child.trace_id).toBe(turn?.trace_id);
    }
  });

  it('keeps the turn traceparent immutable for the Brain hop', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-voice-turn-tmp-'));
    tempDirs.push(tmpDir);
    const { telemetry, traceDir } = createTelemetry();

    const llm: FastVoiceLlmClient = {
      async streamTurn({ onTextDelta }) {
        onTextDelta('好的。');
        return {
          fullText: '好的。',
          toolDispatchRequests: [{ toolName: 'web.search', query: '天气', label: '查天气' }],
        };
      },
      async summarizeCall() {
        return { summaryText: 'x', todos: [] };
      },
    };

    const { handle, asr, enqueued } = await createHarness({
      llm,
      fastDecisionProvider: stubDecision('yield_and_listen'),
      tracer: telemetry.tracer,
      tmpDir,
    });

    await handle.onClientMessage?.({
      type: 'voice.utterance.start',
      turnId: 1,
      traceparent: CLIENT_TRACEPARENT,
    });
    const endP = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
    await sleep(10);
    asr.resolveUtterance(1, '帮我查天气');
    await endP;

    const turns = await waitForTurnSpans(traceDir, telemetry, 1);
    const turn = turns[0];
    expect(enqueued).toHaveLength(1);
    // Turn-scoped constant derived from the turn span — never the raw client value.
    expect(enqueued[0]?.traceparent).toBe(`00-${turn?.trace_id}-${turn?.span_id}-01`);
    expect(enqueued[0]?.traceparent).not.toBe(CLIENT_TRACEPARENT);
  });

  it('closes a barge-in turn as barge_in and keeps turn 2 on its own span', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-voice-turn-tmp-'));
    tempDirs.push(tmpDir);
    const { telemetry, traceDir } = createTelemetry();

    let streamCalls = 0;
    const llm: FastVoiceLlmClient = {
      async streamTurn({ onTextDelta, signal }) {
        streamCalls += 1;
        onTextDelta('第一句先播出来。');
        if (streamCalls === 1) {
          await new Promise<void>((resolve) => {
            if (signal.aborted) {
              resolve();
              return;
            }
            signal.addEventListener('abort', () => resolve(), { once: true });
          });
        }
        return { fullText: '第一句先播出来。', toolDispatchRequests: [] };
      },
      async summarizeCall() {
        return { summaryText: 'x', todos: [] };
      },
    };

    const { handle, asr } = await createHarness({
      llm,
      fastDecisionProvider: stubDecision('yield_and_listen'),
      tracer: telemetry.tracer,
      tmpDir,
    });

    await handle.onClientMessage?.({
      type: 'voice.utterance.start',
      turnId: 1,
      traceparent: CLIENT_TRACEPARENT,
    });
    const end1P = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
    await sleep(10);
    asr.resolveUtterance(1, '你好呀');
    await sleep(20);

    await handle.onClientMessage?.({
      type: 'voice.barge_in',
      interruptedTurnId: 1,
      playedMs: 80,
    });
    await end1P;

    const turns = await waitForTurnSpans(traceDir, telemetry, 1);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.attributes[VOICE_TURN_END_REASON_ATTR]).toBe('barge_in');

    // A second turn gets its own span + its own client traceparent.
    await handle.onClientMessage?.({
      type: 'voice.utterance.start',
      turnId: 2,
      traceparent: CLIENT_TRACEPARENT_2,
    });
    const end2P = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 2 });
    await sleep(10);
    asr.resolveUtterance(2, '再说一遍');
    await end2P;

    const both = await waitForTurnSpans(traceDir, telemetry, 2);
    expect(both).toHaveLength(2);
    expect(both[1]?.trace_id).toBe('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    expect(both[1]?.span_id).not.toBe(both[0]?.span_id);
  });

  it('closes the turn as error when the Fast LLM throws', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-voice-turn-tmp-'));
    tempDirs.push(tmpDir);
    const { telemetry, traceDir } = createTelemetry();

    const llm: FastVoiceLlmClient = {
      async streamTurn() {
        throw new Error('llm down');
      },
      async summarizeCall() {
        return { summaryText: 'x', todos: [] };
      },
    };

    const { handle, asr, jsonMessages } = await createHarness({
      llm,
      fastDecisionProvider: stubDecision('yield_and_listen'),
      tracer: telemetry.tracer,
      tmpDir,
    });

    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 1 });
    const endP = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
    await sleep(10);
    asr.resolveUtterance(1, '你好');
    await endP;

    const turns = await waitForTurnSpans(traceDir, telemetry, 1);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.attributes[VOICE_TURN_END_REASON_ATTR]).toBe('error');
    expect(turns[0]?.status.code).toBe('ERROR');
    expect(jsonMessages.some((m) => m.type === 'voice.error')).toBe(true);
  });

  it('closes the turn as empty_asr when ASR returns no text', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-voice-turn-tmp-'));
    tempDirs.push(tmpDir);
    const { telemetry, traceDir } = createTelemetry();

    const llm: FastVoiceLlmClient = {
      async streamTurn() {
        throw new Error('should not be called');
      },
      async summarizeCall() {
        return { summaryText: 'x', todos: [] };
      },
    };

    const { handle, asr } = await createHarness({
      llm,
      fastDecisionProvider: stubDecision('yield_and_listen'),
      tracer: telemetry.tracer,
      tmpDir,
    });

    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 1 });
    const endP = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
    await sleep(10);
    asr.resolveUtterance(1, '   ');
    await endP;

    const turns = await waitForTurnSpans(traceDir, telemetry, 1);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.attributes[VOICE_TURN_END_REASON_ATTR]).toBe('empty_asr');
  });

  it('closes the turn as ignore_noise when FastDecision says ignore_noise', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-voice-turn-tmp-'));
    tempDirs.push(tmpDir);
    const { telemetry, traceDir } = createTelemetry();

    const llm: FastVoiceLlmClient = {
      async streamTurn() {
        throw new Error('should not be called');
      },
      async summarizeCall() {
        return { summaryText: 'x', todos: [] };
      },
    };

    const { handle, asr } = await createHarness({
      llm,
      fastDecisionProvider: stubDecision('ignore_noise'),
      tracer: telemetry.tracer,
      tmpDir,
    });

    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 1 });
    const endP = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
    await sleep(10);
    asr.resolveUtterance(1, '。');
    await endP;

    const turns = await waitForTurnSpans(traceDir, telemetry, 1);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.attributes[VOICE_TURN_END_REASON_ATTR]).toBe('ignore_noise');
  });
});

describe('#64 Wave 1.2 — non-blocking tool dispatch, filler speech guard, FDB-v3 telemetry & narratedFalseDone', () => {
  const tempDirs: string[] = [];
  const shutdowns: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (shutdowns.length > 0) {
      const fn = shutdowns.pop();
      if (fn) await fn();
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function createTelemetry() {
    const traceDir = mkdtempSync(path.join(os.tmpdir(), 'neeko-voice-64-'));
    tempDirs.push(traceDir);
    const telemetry = initTelemetry({
      serviceName: 'neeko-gateway-64-test',
      traceDir,
      env: {},
      registerGlobal: false,
    });
    shutdowns.push(() => telemetry.shutdown());
    return { telemetry, traceDir };
  }

  async function waitForTurnSpans(
    traceDir: string,
    telemetry: TelemetryHandle,
    count: number,
    timeoutMs = 3000,
  ): Promise<JsonlSpanRecord[]> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      await telemetry.forceFlush();
      const turns = readRecords(traceDir).filter((r) => r.name === SPAN_NAMES.VOICE_TURN);
      if (turns.length >= count || Date.now() > deadline) return turns;
      await sleep(25);
    }
  }

  it('dispatches toolDispatchRequests before slow TTS finishText completes and stays non-fatal on enqueue error', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-64-tool-'));
    tempDirs.push(tmpDir);
    const { telemetry, traceDir } = createTelemetry();

    const eventsOrder: string[] = [];
    let enqueueAtMs = 0;
    let finishTextResolvedAtMs = 0;

    const ttsProvider: TtsStreamProvider = {
      providerId: 'slow-tts',
      async connect(turnId): Promise<TtsStreamSession> {
        const chunkCbs: Array<(pcm: Uint8Array, seq: number) => void> = [];
        return {
          turnId,
          async pushTextDelta() {
            const bytes = new Uint8Array(4800);
            for (const cb of chunkCbs) cb(bytes, 0);
          },
          async finishText() {
            await sleep(240);
            finishTextResolvedAtMs = Date.now();
            eventsOrder.push('tts_finish_text_done');
          },
          async abort() {},
          onPcmChunk(cb) {
            chunkCbs.push(cb);
            return () => {};
          },
          onError: () => () => {},
        };
      },
    };

    const enqueued: InboxEvent[] = [];
    const baseTransport = createTransport(enqueued);
    const transport: BrainTransport = {
      ...baseTransport,
      enqueueEvent: async (ev) => {
        enqueueAtMs = Date.now();
        eventsOrder.push('enqueue_event');
        enqueued.push(ev);
        if (enqueued.length === 2) {
          throw new Error('brain queue down');
        }
        return { inserted: true };
      },
    };

    const llm: FastVoiceLlmClient = {
      async streamTurn({ onTextDelta }) {
        onTextDelta('我帮你看看。');
        return {
          fullText: '我帮你看看。',
          toolDispatchRequests: [
            { toolName: 'web.search', query: '上海天气', label: '查天气' },
            { toolName: 'github.status', query: 'CI状态', label: '查CI' },
          ],
        };
      },
      async summarizeCall() {
        return { summaryText: 'ok', todos: [] };
      },
    };

    const budget = new VoiceBudgetTracker({
      usageFilePath: path.join(tmpDir, 'usage.json'),
      monthlyBudgetCny: 50,
    });
    await budget.init();
    const asr = createFakeAsr();
    const telemetrySamples: VoiceTurnTelemetry[] = [];
    const coordinator = new VoiceSessionCoordinator({
      brainTransport: transport,
      asrProvider: asr.provider,
      ttsProvider,
      llmClient: llm,
      budgetTracker: budget,
      fastDecisionProvider: stubDecision('yield_and_listen'),
      tracer: telemetry.tracer,
      onTurnTelemetry: (t) => telemetrySamples.push(t),
    });

    const { sender, jsonMessages } = createFakeSender();
    const handle = coordinator.onConnect({
      sessionId: 'vs_64_tool',
      replacedPrior: false,
      socket: sender,
    });
    await handle.onClientMessage?.({
      type: 'voice.hello',
      protocolVersion: PROTOCOL_VERSION,
      clientSampleRateHz: 48_000,
      vadProfile: 'headset',
      mode: 'vad',
    });

    await handle.onClientMessage?.({
      type: 'voice.utterance.start',
      turnId: 1,
      traceparent: CLIENT_TRACEPARENT,
    });
    const endP = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
    await sleep(10);
    asr.resolveUtterance(1, '帮我查天气和CI');
    await endP;

    // Immediately after endP (before 240ms TTS finishText settles), enqueueEvent has already fired
    expect(enqueued).toHaveLength(2);
    expect(finishTextResolvedAtMs).toBe(0);

    await coordinator.waitForIdle();

    expect(eventsOrder[0]).toBe('enqueue_event');
    expect(finishTextResolvedAtMs).toBeGreaterThan(0);
    expect(enqueueAtMs).toBeLessThan(finishTextResolvedAtMs);
    // Even though second enqueueEvent rejected, turn completed and emitted turn_end cleanly
    expect(jsonMessages.some((m) => m.type === 'voice.assistant.turn_end')).toBe(true);
    expect(jsonMessages.some((m) => m.type === 'voice.error')).toBe(false);

    const turns = await waitForTurnSpans(traceDir, telemetry, 1);
    const toolLatency = turns[0]?.attributes[VOICE_TURN_TOOL_CALL_LATENCY_MS_ATTR] as number;
    expect(typeof toolLatency).toBe('number');
    expect(toolLatency).toBeLessThan(150);
    expect(telemetrySamples).toHaveLength(1);
    expect(telemetrySamples[0]?.toolCallLatencyMs).toBeLessThan(150);
  });

  it('cancels delayed filler 100% when state.userSpeaking becomes true inside fillerDelayGateMs window', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-64-filler-'));
    tempDirs.push(tmpDir);

    const fillerEntries: VoiceFillerEntry[] = [
      {
        id: 'confirm_01',
        category: 'confirm',
        text: '好嘞，我马上看看……',
        durationMs: 900,
        mood: 'happy',
        vfx: null,
        outfitFilter: null,
        audioUrl: '/audio/fillers/confirm_01.pcm',
        byteLength: 43_200,
      },
    ];

    const ttsProvider: TtsStreamProvider = {
      providerId: 'slow-first-pcm-tts',
      async connect(turnId): Promise<TtsStreamSession> {
        const chunkCbs: Array<(pcm: Uint8Array, seq: number) => void> = [];
        return {
          turnId,
          async pushTextDelta() {
            // Delay first PCM past fillerDelayGateMs (120ms) so only userSpeaking guards the filler
            await sleep(220);
            for (const cb of chunkCbs) cb(new Uint8Array(4800), 0);
          },
          async finishText() {},
          async abort() {},
          onPcmChunk(cb) {
            chunkCbs.push(cb);
            return () => {};
          },
          onError: () => () => {},
        };
      },
    };

    const llm: FastVoiceLlmClient = {
      async streamTurn({ onTextDelta }) {
        onTextDelta('好的，马上就好。');
        return { fullText: '好的，马上就好。', toolDispatchRequests: [] };
      },
      async summarizeCall() {
        return { summaryText: 'ok', todos: [] };
      },
    };

    const budget = new VoiceBudgetTracker({
      usageFilePath: path.join(tmpDir, 'usage.json'),
      monthlyBudgetCny: 50,
    });
    await budget.init();
    const asr = createFakeAsr();
    const coordinator = new VoiceSessionCoordinator({
      brainTransport: createTransport([]),
      asrProvider: asr.provider,
      ttsProvider,
      llmClient: llm,
      budgetTracker: budget,
      fillerRouter: new FillerRouter({ entries: fillerEntries }),
      fillerDelayGateMs: 120,
      fastDecisionProvider: stubDecision('yield_and_listen'),
    });

    const { sender, jsonMessages } = createFakeSender();
    const handle = coordinator.onConnect({
      sessionId: 'vs_64_filler',
      replacedPrior: false,
      socket: sender,
    });
    await handle.onClientMessage?.({
      type: 'voice.hello',
      protocolVersion: PROTOCOL_VERSION,
      clientSampleRateHz: 48_000,
      vadProfile: 'headset',
      mode: 'vad',
    });

    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 1 });
    const endP = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
    await sleep(10);
    asr.resolveUtterance(1, '帮我看看这个问题怎么回事');

    // Inside the 120ms fillerDelayGateMs window, user resumes speaking
    await sleep(40);
    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 2 });

    await sleep(140);
    expect(jsonMessages.some((m) => m.type === 'voice.assistant.filler')).toBe(false);

    // Finish turn 2 cleanly
    const end2P = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 2 });
    await sleep(10);
    asr.resolveUtterance(2, '补充一句');
    await Promise.all([endP, end2P]);
    await coordinator.waitForIdle();
    expect(jsonMessages.some((m) => m.type === 'voice.assistant.filler')).toBe(false);
  });

  it('detectNarratedFalseDone catches premature completion claims without false positives', () => {
    expect(detectNarratedFalseDone('已经搞定了', true)).toBe(true);
    expect(detectNarratedFalseDone('已经查好了，今天晴天', true)).toBe(true);
    expect(detectNarratedFalseDone('已经帮你弄好了', true)).toBe(true);
    expect(detectNarratedFalseDone('已经办好了！', true)).toBe(true);
    expect(detectNarratedFalseDone('查好了', true)).toBe(true);

    expect(detectNarratedFalseDone('正在帮你查，请稍等', true)).toBe(false);
    expect(detectNarratedFalseDone('马上帮你查一下', true)).toBe(false);
    expect(detectNarratedFalseDone('还没查好呢，正在查', true)).toBe(false);
    expect(detectNarratedFalseDone('还没有搞定，再等等', true)).toBe(false);
    expect(detectNarratedFalseDone('等查好了告诉你', true)).toBe(false);
    expect(detectNarratedFalseDone('已经搞定了', false)).toBe(false);
  });

  it('records 3-stage latencies, narratedFalseDone, and closes traceparent callback loop', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-64-fdb3-'));
    tempDirs.push(tmpDir);
    const { telemetry, traceDir } = createTelemetry();

    const scriptedReplies = [
      {
        text: '已经搞定了，放心吧！',
        tools: [{ toolName: 'web.search', query: '查部署', label: '查部署' }],
      },
      {
        text: '正在帮你查，稍等一下。',
        tools: [{ toolName: 'web.search', query: '查日志', label: '查日志' }],
      },
      {
        text: '搞定了，部署全部成功！',
        tools: [],
      },
      {
        text: '   ',
        tools: [],
      },
    ];
    let replyIdx = 0;

    const llm: FastVoiceLlmClient = {
      async streamTurn({ onTextDelta }) {
        const current = scriptedReplies[replyIdx++]!;
        if (current.text.trim()) {
          onTextDelta(current.text);
        }
        return {
          fullText: current.text,
          toolDispatchRequests: current.tools,
        };
      },
      async summarizeCall() {
        return { summaryText: 'ok', todos: [] };
      },
    };

    const budget = new VoiceBudgetTracker({
      usageFilePath: path.join(tmpDir, 'usage.json'),
      monthlyBudgetCny: 50,
    });
    await budget.init();
    const enqueued: InboxEvent[] = [];
    const asr = createFakeAsr();
    const telemetrySamples: VoiceTurnTelemetry[] = [];
    const coordinator = new VoiceSessionCoordinator({
      brainTransport: createTransport(enqueued),
      asrProvider: asr.provider,
      ttsProvider: createFakeTts(),
      llmClient: llm,
      budgetTracker: budget,
      fastDecisionProvider: stubDecision('yield_and_listen'),
      tracer: telemetry.tracer,
      onTurnTelemetry: (t) => telemetrySamples.push(t),
    });

    const { sender, jsonMessages } = createFakeSender();
    const handle = coordinator.onConnect({
      sessionId: 'vs_64_fdb3',
      replacedPrior: false,
      socket: sender,
    });
    await handle.onClientMessage?.({
      type: 'voice.hello',
      protocolVersion: PROTOCOL_VERSION,
      clientSampleRateHz: 48_000,
      vadProfile: 'headset',
      mode: 'vad',
    });

    // Turn 1: dispatches tool AND prematurely says "已经搞定了" → narratedFalseDone = true
    await handle.onClientMessage?.({
      type: 'voice.utterance.start',
      turnId: 1,
      traceparent: CLIENT_TRACEPARENT,
    });
    const end1 = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
    await sleep(10);
    asr.resolveUtterance(1, '帮我查部署');
    await end1;
    await coordinator.waitForIdle();

    // Turn 2: dispatches tool AND says "正在帮你查" → narratedFalseDone = false
    await handle.onClientMessage?.({
      type: 'voice.utterance.start',
      turnId: 2,
      traceparent: CLIENT_TRACEPARENT_2,
    });
    const end2 = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 2 });
    await sleep(10);
    asr.resolveUtterance(2, '帮我查日志');
    await end2;
    await coordinator.waitForIdle();

    expect(enqueued).toHaveLength(2);

    // Deliver completion for task 1 (with Brain-supplied traceparent) and task 2 (without delta.traceparent → fallback to local)
    await coordinator.handleBrainDeltaEvents([
      {
        kind: 'voice.task_completed',
        voiceSessionId: 'vs_64_fdb3',
        taskId: enqueued[0]!.id,
        fact: {
          factId: 'f1',
          source: 'website',
          category: 'deploy',
          summary: '部署成功',
          severity: 'info',
          details: {},
          untrusted: false,
          injectionSuspected: false,
          timestamp: '2026-12-03T12:00:05.000Z',
        },
        suggestedUtterance: '搞定了，部署成功！',
        timestamp: '2026-12-03T12:00:05.000Z',
        traceparent: enqueued[0]!.traceparent,
      },
      {
        kind: 'voice.task_completed',
        voiceSessionId: 'vs_64_fdb3',
        taskId: enqueued[1]!.id,
        fact: {
          factId: 'f2',
          source: 'website',
          category: 'logs',
          summary: '无报错',
          severity: 'info',
          details: {},
          untrusted: false,
          injectionSuspected: false,
          timestamp: '2026-12-03T12:00:06.000Z',
        },
        timestamp: '2026-12-03T12:00:06.000Z',
      },
    ]);
    await coordinator.waitForIdle();

    // Playback was not blocked even when narratedFalseDone = true
    expect(
      jsonMessages.filter((m) => m.type === 'voice.assistant.turn_end').length,
    ).toBeGreaterThanOrEqual(4);

    const spans = await waitForTurnSpans(traceDir, telemetry, 4);
    expect(spans).toHaveLength(4);

    const turn1Span = spans[0]!;
    const turn2Span = spans[1]!;
    const callback1Span = spans[2]!;
    const callback2Span = spans[3]!;

    expect(turn1Span.attributes[VOICE_TURN_FIRST_RESPONSE_LATENCY_MS_ATTR]).toBeTypeOf('number');
    expect(turn1Span.attributes[VOICE_TURN_TOOL_CALL_LATENCY_MS_ATTR]).toBeTypeOf('number');
    expect(turn1Span.attributes[VOICE_TURN_NARRATED_FALSE_DONE_ATTR]).toBe(true);

    expect(turn2Span.attributes[VOICE_TURN_NARRATED_FALSE_DONE_ATTR]).toBeUndefined();

    // Callback 1 (substantive result "搞定了，部署全部成功！") has taskCompletionLatencyMs and no false-done
    expect(callback1Span.trace_id).toBe(turn1Span.trace_id);
    expect(callback1Span.parent_span_id).toBe(turn1Span.span_id);
    expect(callback1Span.attributes[VOICE_TURN_TASK_COMPLETION_LATENCY_MS_ATTR]).toBeTypeOf('number');
    expect(callback1Span.attributes[VOICE_TURN_NARRATED_FALSE_DONE_ATTR]).toBeUndefined();

    // Callback 2 (empty output '   ') links back via local traceparent fallback and skips taskCompletionLatencyMs
    expect(callback2Span.trace_id).toBe(turn2Span.trace_id);
    expect(callback2Span.parent_span_id).toBe(turn2Span.span_id);
    expect(callback2Span.attributes[VOICE_TURN_TASK_COMPLETION_LATENCY_MS_ATTR]).toBeUndefined();

    expect(telemetrySamples[0]?.narratedFalseDone).toBe(true);
    expect(telemetrySamples[1]?.narratedFalseDone).toBe(false);
    expect(telemetrySamples[2]?.narratedFalseDone).toBe(false);
    expect(telemetrySamples[2]?.taskCompletionLatencyMs).toBeTypeOf('number');
    expect(telemetrySamples[3]?.taskCompletionLatencyMs).toBeNull();
  });
});
