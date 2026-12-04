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
import {
  VoiceSessionCoordinator,
  VOICE_TURN_END_REASON_ATTR,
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
    asr.resolveUtterance(1, '嗯');
    await endP;

    const turns = await waitForTurnSpans(traceDir, telemetry, 1);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.attributes[VOICE_TURN_END_REASON_ATTR]).toBe('ignore_noise');
  });
});
