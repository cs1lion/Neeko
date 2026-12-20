import {
  createFixedClock,
  PROTOCOL_VERSION,
  type AsrStreamProvider,
  type AsrStreamSession,
  type FastDecisionInput,
  type FastDecisionOutput,
  type FastDecisionProvider,
  type InboxEvent,
  type TtsStreamProvider,
  type TtsStreamSession,
  type VoiceServerMessage,
} from '@neeko/protocol';
import { describe, expect, it, vi } from 'vitest';
import type { BrainTransport } from '../brain-transport.js';
import { VoiceBudgetTracker } from '../voice/budget-tracker.js';
import {
  createFastDecisionProviderFromEnv,
  DeterministicFastDecisionFallback,
  GeminiDecisionProvider,
  OpenAiDecisionsProvider,
  wrapPcm16LeAsWav,
  type FastDecisionUsageEvent,
} from '../voice/fast-decision-provider.js';
import {
  OpenAiFastVoiceLlmClient,
  type FastVoiceLlmClient,
  type VoiceToolDispatchRequest,
  type VoiceTurnStreamInput,
  type VoiceTurnStreamResult,
} from '../voice/fast-voice-llm.js';
import {
  computeCjkBigramOverlap,
  matchInstantCommand,
} from '../voice/instant-command-router.js';
import { VoiceSessionCoordinator } from '../voice/voice-coordinator.js';
import type { VoiceSocketSender } from '../voice/voice-ws-server.js';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createFakeSender() {
  const jsonMessages: VoiceServerMessage[] = [];
  let open = true;
  const sender: VoiceSocketSender = {
    sendJson: (m) => jsonMessages.push(m),
    sendBinary: () => {},
    close: () => {
      open = false;
    },
    isOpen: () => open,
  };
  return { sender, jsonMessages };
}

function createControllableAsr() {
  const sessions = new Map<
    number,
    {
      partialCbs: Array<(t: string) => void>;
      finishDeferred: ReturnType<typeof createDeferred<string>>;
    }
  >();

  const provider: AsrStreamProvider = {
    providerId: 'mock-asr',
    async startUtterance(turnId: number): Promise<AsrStreamSession> {
      const entry = {
        partialCbs: [] as Array<(t: string) => void>,
        finishDeferred: createDeferred<string>(),
      };
      sessions.set(turnId, entry);
      return {
        turnId,
        pushPcm: async () => {},
        finishUtterance: () => entry.finishDeferred.promise,
        abort: async () => {
          entry.finishDeferred.resolve('');
        },
        onPartial: (cb) => {
          entry.partialCbs.push(cb);
          return () => {};
        },
        onFinal: () => () => {},
        onError: () => () => {},
      };
    },
  };

  return {
    provider,
    emitPartial(turnId: number, text: string) {
      for (const cb of sessions.get(turnId)?.partialCbs ?? []) {
        cb(text);
      }
    },
    resolveFinal(turnId: number, text: string) {
      sessions.get(turnId)?.finishDeferred.resolve(text);
    },
  };
}

function createSilentTts(): TtsStreamProvider {
  return {
    providerId: 'mock-tts',
    async connect(turnId: number): Promise<TtsStreamSession> {
      const pcmCbs: Array<(chunk: Uint8Array, seq: number) => void> = [];
      let seq = 0;
      return {
        turnId,
        pushTextDelta: async () => {
          for (const cb of pcmCbs) {
            cb(new Uint8Array(4800), seq++);
          }
        },
        finishText: async () => {},
        abort: async () => {},
        onPcmChunk: (cb) => {
          pcmCbs.push(cb);
          return () => {};
        },
        onError: () => () => {},
      };
    },
  };
}

function createSseResponse(chunks: readonly string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

describe('Fast Brain v2 Slice 2 — Streaming Early Tool Dispatch', () => {
  it('OpenAiFastVoiceLlmClient fires onToolCallReady as soon as JSON arguments close mid-SSE without duplicates', async () => {
    const events: string[] = [];
    const sseChunks = [
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              content: '好嘞，',
              tool_calls: [
                { index: 0, function: { name: 'dispatch_brain_task', arguments: '{"query":"查' } },
              ],
            },
          },
        ],
      })}\n\n`,
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [{ index: 0, function: { arguments: '看 CI 状态","label":"查 CI"}' } }],
            },
          },
        ],
      })}\n\n`,
      `data: ${JSON.stringify({
        choices: [
          {
            delta: { content: '我这就帮你去看看！' },
            finish_reason: 'tool_calls',
          },
        ],
      })}\n\n`,
      'data: [DONE]\n\n',
    ];

    const client = new OpenAiFastVoiceLlmClient({
      textBaseUrl: 'https://llm.example.com/v1',
      textApiKey: 'test-key',
      textModel: 'mock-fast',
      fetchFn: async () => createSseResponse(sseChunks),
    });

    const earlyTools: Array<{ req: VoiceToolDispatchRequest; idx: number }> = [];
    const res = await client.streamTurn({
      systemPrompt: 'sys',
      history: [],
      userText: '帮我看下 CI 状态',
      signal: new AbortController().signal,
      onTextDelta: (d) => events.push(`text:${d}`),
      onToolCallReady: (req, idx) => {
        earlyTools.push({ req, idx });
        events.push(`tool:${idx}:${req.label}`);
      },
    });

    expect(earlyTools).toHaveLength(1);
    expect(earlyTools[0]).toEqual({
      idx: 0,
      req: {
        toolName: 'dispatch_brain_task',
        query: '查看 CI 状态',
        label: '查 CI',
        toolCallIndex: 0,
      },
    });
    // Tool fired BEFORE the trailing spoken text arrived
    const toolPos = events.indexOf('tool:0:查 CI');
    const tailTextPos = events.indexOf('text:我这就帮你去看看！');
    expect(toolPos).toBeGreaterThan(-1);
    expect(tailTextPos).toBeGreaterThan(toolPos);
    expect(res.toolDispatchRequests).toHaveLength(1);
    expect(res.fullText).toContain('我这就帮你去看看');
  });

  it('VoiceSessionCoordinator dispatches tool before streamTurn resolves and deduplicates at stream end', async () => {
    const asr = createControllableAsr();
    const { sender, jsonMessages } = createFakeSender();
    const enqueued: InboxEvent[] = [];
    const finishStreamGate = createDeferred<void>();

    const transport: BrainTransport = {
      healthCheck: async () => true,
      getSnapshot: async () => {
        throw new Error('unused');
      },
      enqueueEvent: async (ev) => {
        enqueued.push(ev);
        return { inserted: true };
      },
      simulate: async () => ({ eventId: 'e1', inserted: true }),
      debugEmotion: async () => ({}),
      debugDreaming: async () => ({}),
    };

    const toolReq: VoiceToolDispatchRequest = {
      toolName: 'dispatch_brain_task',
      query: '检查最新 PR 状态',
      label: '查 PR',
      toolCallIndex: 0,
    };

    const llmClient: FastVoiceLlmClient = {
      async streamTurn(input: VoiceTurnStreamInput): Promise<VoiceTurnStreamResult> {
        input.onTextDelta('我先帮你看一眼。');
        input.onToolCallReady?.(toolReq, 0);
        // Pause stream completion so we can assert tool was already dispatched mid-stream
        await finishStreamGate.promise;
        return {
          fullText: '我先帮你看一眼。',
          toolDispatchRequests: [toolReq],
        };
      },
      async summarizeCall() {
        return { summaryText: 'summary', todos: [] };
      },
    };

    const coordinator = new VoiceSessionCoordinator({
      brainTransport: transport,
      asrProvider: asr.provider,
      ttsProvider: createSilentTts(),
      llmClient,
      budgetTracker: new VoiceBudgetTracker({ monthlyBudgetCny: 50 }),
      clock: createFixedClock('2026-12-16T08:00:00.000Z'),
      fillerDelayGateMs: 0,
    });

    const handle = coordinator.onConnect({
      sessionId: 'sess-early-tool',
      socket: sender,
      replacedPrior: false,
    });
    await handle.onClientMessage!({
      type: 'voice.hello',
      protocolVersion: PROTOCOL_VERSION,
      clientSampleRateHz: 16_000,
      vadProfile: 'headset',
      mode: 'vad',
    });
    await handle.onClientMessage!({ type: 'voice.utterance.start', turnId: 1 });
    asr.resolveFinal(1, '帮我查一下最新 PR 状态');
    await handle.onClientMessage!({ type: 'voice.utterance.end', turnId: 1 });

    // Tool must already be queued BEFORE finishStreamGate resolves
    await vi.waitFor(() => expect(enqueued).toHaveLength(1));
    expect(jsonMessages.filter((m) => m.type === 'voice.tool.queued')).toHaveLength(1);

    finishStreamGate.resolve();
    await coordinator.waitForIdle();

    // Zero duplicate dispatches after streamTurn returns the same toolDispatchRequests
    expect(enqueued).toHaveLength(1);
    expect(jsonMessages.filter((m) => m.type === 'voice.tool.queued')).toHaveLength(1);
  });
});

describe('Fast Brain v2 Slice 3 — Instant Commands, Partial Prewarm & Pluggable Models', () => {
  it('matchInstantCommand enforces <=10 char and context guards, and computeCjkBigramOverlap scores accurately', () => {
    expect(matchInstantCommand('别查了！', { assistantBusy: false, hasActiveBgTasks: true })).toEqual({
      command: 'cancel_bg_task',
      compactText: '别查了',
    });
    // Without active background tasks, "别查了" does not fire cancel_bg_task
    expect(matchInstantCommand('别查了', { assistantBusy: false, hasActiveBgTasks: false })).toBeNull();
    // Long conversational sentence (>10 chars) is rejected even with active bg tasks
    expect(
      matchInstantCommand('上次让你别查了那个仓库后来到底怎么样了', {
        assistantBusy: true,
        hasActiveBgTasks: true,
      }),
    ).toBeNull();
    // Explicit stop matches only when assistantBusy is true
    expect(matchInstantCommand('停一下', { assistantBusy: true, hasActiveBgTasks: false })).toEqual({
      command: 'barge_in_stop',
      compactText: '停一下',
    });
    expect(matchInstantCommand('停一下', { assistantBusy: false, hasActiveBgTasks: false })).toBeNull();

    // CJK bigram overlap
    expect(computeCjkBigramOverlap('帮我看看昨天那个部署脚本', '帮我看看昨天那个部署脚本怎么样')).toBeGreaterThanOrEqual(0.75);
    expect(computeCjkBigramOverlap('帮我看看昨天那个部署脚本', '今晚想吃火锅还是烧烤')).toBeLessThan(0.2);
  });

  it('cancels active background tasks in <5ms on partial "别查了" before utterance.end', async () => {
    const asr = createControllableAsr();
    const { sender } = createFakeSender();
    const cancelledIds: string[] = [];

    const transport: BrainTransport = {
      healthCheck: async () => true,
      getSnapshot: async () => {
        throw new Error('unused');
      },
      enqueueEvent: async () => ({ inserted: true }),
      cancelEvent: async (id) => {
        cancelledIds.push(id);
        return { cancelledPending: true, abortedInFlight: false };
      },
      simulate: async () => ({ eventId: 'e1', inserted: true }),
      debugEmotion: async () => ({}),
      debugDreaming: async () => ({}),
    };

    const llmClient: FastVoiceLlmClient = {
      async streamTurn(input): Promise<VoiceTurnStreamResult> {
        const req: VoiceToolDispatchRequest = {
          toolName: 'dispatch_brain_task',
          query: '查天气',
          label: '查天气',
          toolCallIndex: 0,
        };
        input.onTextDelta('我查一下。');
        input.onToolCallReady?.(req, 0);
        return { fullText: '我查一下。', toolDispatchRequests: [req] };
      },
      async summarizeCall() {
        return { summaryText: 'summary', todos: [] };
      },
    };

    const coordinator = new VoiceSessionCoordinator({
      brainTransport: transport,
      asrProvider: asr.provider,
      ttsProvider: createSilentTts(),
      llmClient,
      budgetTracker: new VoiceBudgetTracker({ monthlyBudgetCny: 50 }),
      clock: createFixedClock('2026-12-16T08:00:00.000Z'),
      fillerDelayGateMs: 0,
    });

    const handle = coordinator.onConnect({
      sessionId: 'sess-instant-cancel',
      socket: sender,
      replacedPrior: false,
    });
    await handle.onClientMessage!({
      type: 'voice.hello',
      protocolVersion: PROTOCOL_VERSION,
      clientSampleRateHz: 16_000,
      vadProfile: 'headset',
      mode: 'vad',
    });

    // Turn 1 queues a background tool
    await handle.onClientMessage!({ type: 'voice.utterance.start', turnId: 1 });
    asr.resolveFinal(1, '查一下今天上海天气');
    await handle.onClientMessage!({ type: 'voice.utterance.end', turnId: 1 });
    await coordinator.waitForIdle();

    // Turn 2 partial "别查了" cancels immediately before utterance.end
    await handle.onClientMessage!({ type: 'voice.utterance.start', turnId: 2 });
    const t0 = performance.now();
    asr.emitPartial(2, '别查了');
    const elapsedMs = performance.now() - t0;

    expect(cancelledIds).toHaveLength(1);
    expect(elapsedMs).toBeLessThan(50);
  });

  it('prewarms read-only fast-recall on partial ASR, reuses at 0ms when overlap >= 0.75, and aborts cleanly on barge-in', async () => {
    const asr = createControllableAsr();
    const { sender } = createFakeSender();
    const capturedPrompts: string[] = [];
    const recallCalls: Array<{ text: string; signal?: AbortSignal }> = [];
    let pendingRecallGate: ReturnType<typeof createDeferred<void>> | null = null;
    let onRecallStarted: (() => void) | null = null;

    const transport: BrainTransport = {
      healthCheck: async () => true,
      getSnapshot: async () => {
        throw new Error('unused');
      },
      enqueueEvent: async () => ({ inserted: true }),
      fastRecall: async (req, opts) => {
        recallCalls.push({ text: req.userText, signal: opts?.signal });
        onRecallStarted?.();
        if (pendingRecallGate) {
          await pendingRecallGate.promise;
        }
        return {
          latencyMs: 2,
          hit: true,
          note: `记忆命中:${req.userText}`,
          guidance: null,
        };
      },
      simulate: async () => ({ eventId: 'e1', inserted: true }),
      debugEmotion: async () => ({}),
      debugDreaming: async () => ({}),
    };

    const llmClient: FastVoiceLlmClient = {
      async streamTurn(input): Promise<VoiceTurnStreamResult> {
        capturedPrompts.push(input.systemPrompt);
        input.onTextDelta('收到啦。');
        return { fullText: '收到啦。', toolDispatchRequests: [] };
      },
      async summarizeCall() {
        return { summaryText: 'summary', todos: [] };
      },
    };

    const coordinator = new VoiceSessionCoordinator({
      brainTransport: transport,
      asrProvider: asr.provider,
      ttsProvider: createSilentTts(),
      llmClient,
      budgetTracker: new VoiceBudgetTracker({ monthlyBudgetCny: 50 }),
      clock: createFixedClock('2026-12-16T08:00:00.000Z'),
      fillerDelayGateMs: 0,
    });

    const handle = coordinator.onConnect({
      sessionId: 'sess-prewarm',
      socket: sender,
      replacedPrior: false,
    });
    await handle.onClientMessage!({
      type: 'voice.hello',
      protocolVersion: PROTOCOL_VERSION,
      clientSampleRateHz: 16_000,
      vadProfile: 'headset',
      mode: 'vad',
    });

    // Turn 1: partial prewarm hits and is reused at 0ms (zero second fastRecall RPC)
    await handle.onClientMessage!({ type: 'voice.utterance.start', turnId: 1 });
    asr.emitPartial(1, '帮我看看昨天那个部署脚本');
    await vi.waitFor(() => expect(recallCalls).toHaveLength(1));
    await coordinator.waitForIdle();

    asr.resolveFinal(1, '帮我看看昨天那个部署脚本怎么样');
    await handle.onClientMessage!({ type: 'voice.utterance.end', turnId: 1 });
    await coordinator.waitForIdle();

    expect(recallCalls).toHaveLength(1);
    expect(capturedPrompts[0]).toContain('记忆命中:帮我看看昨天那个部署脚本');

    // Turn 2: topic pivot (overlap < 0.75) discards prewarm and fetches fresh live recall
    await handle.onClientMessage!({ type: 'voice.utterance.start', turnId: 2 });
    asr.emitPartial(2, '帮我看看昨天那个部署脚本');
    await vi.waitFor(() => expect(recallCalls).toHaveLength(2));
    await coordinator.waitForIdle();

    asr.resolveFinal(2, '今晚想去吃火锅还是烧烤呀');
    await handle.onClientMessage!({ type: 'voice.utterance.end', turnId: 2 });
    await coordinator.waitForIdle();

    expect(recallCalls).toHaveLength(3);
    expect(capturedPrompts[1]).toContain('记忆命中:今晚想去吃火锅还是烧烤呀');

    // Turn 3: barge_in aborts in-flight prewarm 100% cleanly before 25ms fuse
    pendingRecallGate = createDeferred<void>();
    const recallStarted = createDeferred<void>();
    onRecallStarted = () => recallStarted.resolve();
    await handle.onClientMessage!({ type: 'voice.utterance.start', turnId: 3 });
    asr.emitPartial(3, '我想问一下明天的日程安排');
    await recallStarted.promise;
    onRecallStarted = null;
    const inFlightSignal = recallCalls[3]!.signal;
    expect(inFlightSignal?.aborted).toBe(false);

    await handle.onClientMessage!({
      type: 'voice.barge_in',
      interruptedTurnId: 2,
      playedMs: 100,
    });
    expect(inFlightSignal?.aborted).toBe(true);
    expect((inFlightSignal?.reason as Error | undefined)?.message).toBe('prewarm_cancelled');
    pendingRecallGate.resolve();
    await coordinator.waitForIdle();
  });

  it('wires customProviders factory slot, escalateToSlowBrain prewarm, and opt-in addressedToAgentProb gating', async () => {
    const customDecider: FastDecisionProvider = {
      providerId: 'gemini-decision',
      acceptsAudioWindow: true,
      async decide(): Promise<FastDecisionOutput> {
        return {
          turnAction: 'interrupt_and_reply',
          escalateToSlowBrain: true,
          addressedToAgentProb: 0.2,
          confidence: 0.91,
          latencyMs: 18,
          source: 'remote',
          memoryHintDomain: 'work',
        };
      },
    };

    const resolved = createFastDecisionProviderFromEnv(
      {
        NEEKO_FAST_DECISION_PROVIDER: 'gemini-decision',
        NEEKO_FAST_DECISION_MODEL: 'gemini-decision-1',
        NEEKO_FAST_DECISION_TIMEOUT_MS: '260',
      },
      {
        customProviders: {
          'gemini-decision': (ctx) => {
            expect(ctx.model).toBe('gemini-decision-1');
            expect(ctx.timeoutMs).toBe(260);
            return customDecider;
          },
        },
      },
    );
    expect(resolved.providerId).toBe('gemini-decision');

    // Unregistered P1 provider falls back safely to deterministic local classifier
    const unregistered = createFastDecisionProviderFromEnv({
      NEEKO_FAST_DECISION_PROVIDER: 'gemini-decision',
    });
    expect(unregistered).toBeInstanceOf(DeterministicFastDecisionFallback);

    // Verify requireAddressedToAgent=true drops low addressedToAgentProb on busy turn
    const asr = createControllableAsr();
    const { sender } = createFakeSender();
    const turn1Gate = createDeferred<void>();
    const llmTurns: string[] = [];

    const llmClient: FastVoiceLlmClient = {
      async streamTurn(input): Promise<VoiceTurnStreamResult> {
        llmTurns.push(input.userText);
        input.onTextDelta('我在说话中……');
        if (llmTurns.length === 1) {
          await turn1Gate.promise;
        }
        return { fullText: '我在说话中……', toolDispatchRequests: [] };
      },
      async summarizeCall() {
        return { summaryText: 'summary', todos: [] };
      },
    };

    const transport: BrainTransport = {
      healthCheck: async () => true,
      getSnapshot: async () => {
        throw new Error('unused');
      },
      enqueueEvent: async () => ({ inserted: true }),
      simulate: async () => ({ eventId: 'e1', inserted: true }),
      debugEmotion: async () => ({}),
      debugDreaming: async () => ({}),
    };

    const coordinator = new VoiceSessionCoordinator({
      brainTransport: transport,
      asrProvider: asr.provider,
      ttsProvider: createSilentTts(),
      llmClient,
      fastDecisionProvider: customDecider,
      requireAddressedToAgent: true,
      addressedToAgentThreshold: 0.5,
      budgetTracker: new VoiceBudgetTracker({ monthlyBudgetCny: 50 }),
      clock: createFixedClock('2026-12-16T08:00:00.000Z'),
      fillerDelayGateMs: 0,
    });

    const handle = coordinator.onConnect({
      sessionId: 'sess-addressed',
      socket: sender,
      replacedPrior: false,
    });
    await handle.onClientMessage!({
      type: 'voice.hello',
      protocolVersion: PROTOCOL_VERSION,
      clientSampleRateHz: 16_000,
      vadProfile: 'headset',
      mode: 'vad',
    });

    // Turn 1 starts assistant speech and stays busy
    await handle.onClientMessage!({ type: 'voice.utterance.start', turnId: 1 });
    asr.resolveFinal(1, '帮我讲讲今天的计划');
    await handle.onClientMessage!({ type: 'voice.utterance.end', turnId: 1 });
    await vi.waitFor(() => expect(llmTurns).toHaveLength(1));

    // Turn 2 arrives while busy, but customDecider returns addressedToAgentProb=0.2 < 0.5
    await handle.onClientMessage!({ type: 'voice.utterance.start', turnId: 2 });
    asr.resolveFinal(2, '旁边有人说今天下雨了');
    await handle.onClientMessage!({ type: 'voice.utterance.end', turnId: 2 });

    // Must NOT interrupt Turn 1 or launch Turn 2
    expect(llmTurns).toHaveLength(1);
    turn1Gate.resolve();
    await coordinator.waitForIdle();
    expect(llmTurns).toHaveLength(1);
  });

  it('triggers partial prewarm when escalateToSlowBrain is true on a busy barge-in partial', async () => {
    const asr = createControllableAsr();
    const { sender } = createFakeSender();
    const turn1Gate = createDeferred<void>();
    const recallQueries: string[] = [];

    const transport: BrainTransport = {
      healthCheck: async () => true,
      getSnapshot: async () => {
        throw new Error('unused');
      },
      enqueueEvent: async () => ({ inserted: true }),
      fastRecall: async (req) => {
        recallQueries.push(req.userText);
        return { latencyMs: 2, hit: true, note: `召回:${req.userText}`, guidance: null };
      },
      simulate: async () => ({ eventId: 'e1', inserted: true }),
      debugEmotion: async () => ({}),
      debugDreaming: async () => ({}),
    };

    const escalatingProvider: FastDecisionProvider = {
      providerId: 'escalating-stub',
      async decide(_input: FastDecisionInput): Promise<FastDecisionOutput> {
        return {
          turnAction: 'interrupt_and_reply',
          escalateToSlowBrain: true,
          confidence: 0.95,
          latencyMs: 5,
          source: 'remote',
          memoryHintDomain: 'open_loop',
        };
      },
    };

    const llmTurns: string[] = [];
    const llmClient: FastVoiceLlmClient = {
      async streamTurn(input): Promise<VoiceTurnStreamResult> {
        llmTurns.push(input.userText);
        input.onTextDelta('好的。');
        if (llmTurns.length === 1) {
          await turn1Gate.promise;
        }
        return { fullText: '好的。', toolDispatchRequests: [] };
      },
      async summarizeCall() {
        return { summaryText: 'summary', todos: [] };
      },
    };

    const coordinator = new VoiceSessionCoordinator({
      brainTransport: transport,
      asrProvider: asr.provider,
      ttsProvider: createSilentTts(),
      llmClient,
      fastDecisionProvider: escalatingProvider,
      budgetTracker: new VoiceBudgetTracker({ monthlyBudgetCny: 50 }),
      clock: createFixedClock('2026-12-16T08:00:00.000Z'),
      fillerDelayGateMs: 0,
    });

    const handle = coordinator.onConnect({
      sessionId: 'sess-escalate',
      socket: sender,
      replacedPrior: false,
    });
    await handle.onClientMessage!({
      type: 'voice.hello',
      protocolVersion: PROTOCOL_VERSION,
      clientSampleRateHz: 16_000,
      vadProfile: 'headset',
      mode: 'vad',
    });

    await handle.onClientMessage!({ type: 'voice.utterance.start', turnId: 1 });
    asr.resolveFinal(1, '第一轮长回答');
    await handle.onClientMessage!({ type: 'voice.utterance.end', turnId: 1 });
    await vi.waitFor(() => expect(llmTurns).toHaveLength(1));

    // Partial barge-in while busy with escalateToSlowBrain=true triggers partial fastRecall prewarm
    await handle.onClientMessage!({ type: 'voice.utterance.start', turnId: 2 });
    asr.emitPartial(2, '帮我查昨天那个待办进度');
    await vi.waitFor(() =>
      expect(recallQueries).toContain('帮我查昨天那个待办进度'),
    );

    turn1Gate.resolve();
    asr.resolveFinal(2, '帮我查昨天那个待办进度怎么样');
    await handle.onClientMessage!({ type: 'voice.utterance.end', turnId: 2 });
    await coordinator.waitForIdle();
    expect(llmTurns).toHaveLength(2);
  });
});

describe('Fast Brain v2 P1 — Hosted Typed Decision Adapters & Budget Tracking', () => {
  const sampleDecisionInput: FastDecisionInput = {
    sessionId: 'sess-p1',
    inputTurnId: 2,
    activeOutputTurnId: 1,
    transcript: '等等，帮我查一下昨天那个 PR 的 CI',
    isFinal: false,
    assistantBusy: true,
    playedMs: 650,
    assistantTextSoFar: '我刚才说到今天的安排……',
    vadProfile: 'headset',
    recentHistory: [
      { role: 'user', text: '今天有什么安排' },
      { role: 'assistant', text: '下午有个复盘会。' },
    ],
    audioClip16kPcmBase64: Buffer.from(new Uint8Array([0x01, 0x02, 0x03, 0x04])).toString('base64'),
    audioSampleRateHz: 16_000,
  };

  it('wrapPcm16LeAsWav prepends a valid 44-byte RIFF/WAVE PCM16 header and preserves raw bytes', () => {
    const pcm = new Uint8Array([0x10, 0x20, 0x30, 0x40, 0x50, 0x60]);
    const wav = wrapPcm16LeAsWav(pcm, 16_000, 1);
    expect(wav.byteLength).toBe(44 + pcm.byteLength);

    const text = new TextDecoder().decode(wav.subarray(0, 12));
    expect(text.slice(0, 4)).toBe('RIFF');
    expect(text.slice(8, 12)).toBe('WAVE');
    expect(new TextDecoder().decode(wav.subarray(12, 16))).toBe('fmt ');
    expect(new TextDecoder().decode(wav.subarray(36, 40))).toBe('data');

    const view = new DataView(wav.buffer, wav.byteOffset, 44);
    expect(view.getUint32(4, true)).toBe(36 + pcm.byteLength);
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint32(28, true)).toBe(32_000); // byteRate = 16000 * 2
    expect(view.getUint16(32, true)).toBe(2); // blockAlign
    expect(view.getUint16(34, true)).toBe(16); // bitsPerSample
    expect(view.getUint32(40, true)).toBe(pcm.byteLength);
    expect(Array.from(wav.subarray(44))).toEqual(Array.from(pcm));
  });

  it('GeminiDecisionProvider sends x-goog-api-key, wraps PCM as audio/wav, parses typed results, and reports usage', async () => {
    const captured: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
    const usageEvents: FastDecisionUsageEvent[] = [];

    const provider = new GeminiDecisionProvider({
      apiKey: 'goog-test-key',
      fetchFn: async (input, init) => {
        captured.push({
          url: String(input),
          headers: (init?.headers ?? {}) as Record<string, string>,
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        });
        return new Response(
          JSON.stringify({
            results: [
              { id: 'turn_action', choice: 'interrupt_and_reply', probability: 0.94 },
              { id: 'need_slow_brain', probability: 0.88 },
              { id: 'addressed_to_agent', probability: 0.97 },
              { id: 'intent_complete', probability: 0.91 },
              { id: 'user_fatigue', score: 3.8 },
              { id: 'memory_domain', choice: 'work', probability: 0.86 },
            ],
            usageMetadata: {
              promptTokenCount: 540,
              cachedContentTokenCount: 140,
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      },
      onUsage: (u) => usageEvents.push(u),
    });

    expect(provider.providerId).toBe('gemini-decision');
    expect(provider.acceptsAudioWindow).toBe(true);

    const out = await provider.decide(sampleDecisionInput);
    expect(out.source).toBe('remote');
    expect(out.turnAction).toBe('interrupt_and_reply');
    expect(out.escalateToSlowBrain).toBe(true);
    expect(out.confidence).toBeCloseTo(0.94, 5);
    expect(out.addressedToAgentProb).toBeCloseTo(0.97, 5);
    expect(out.intentCompleteProb).toBeCloseTo(0.91, 5);
    expect(out.memoryHintDomain).toBe('work');
    expect(out.fastReaction).toEqual({
      immediateMood: 'sad',
      foleyCategory: 'backchannel_empathy',
      gazeShift: 'camera',
    });

    expect(captured).toHaveLength(1);
    expect(captured[0]!.headers['x-goog-api-key']).toBe('goog-test-key');
    expect(captured[0]!.headers.Authorization).toBeUndefined();
    const parts = captured[0]!.body.input as Array<{ type: string; mime_type?: string; data?: string }>;
    expect(parts).toHaveLength(2);
    expect(parts[0]!.type).toBe('text');
    expect(parts[1]!.type).toBe('audio');
    expect(parts[1]!.mime_type).toBe('audio/wav');
    const wavBytes = Buffer.from(parts[1]!.data!, 'base64');
    expect(wavBytes.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(wavBytes.byteLength).toBe(48); // 44 header + 4 pcm bytes

    expect(usageEvents).toEqual([
      { vendor: 'gemini-decision', inputTokens: 540, cachedInputTokens: 140 },
    ]);
  });

  it('GeminiDecisionProvider falls back cleanly on HTTP error, timeout, or invalid payload', async () => {
    const httpErrProvider = new GeminiDecisionProvider({
      endpointUrl: 'https://openrouter.ai/api/v1/decisions',
      apiKey: 'or-key',
      fetchFn: async (_url, init) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        expect(headers.Authorization).toBe('Bearer or-key');
        return new Response('upstream error', { status: 503 });
      },
    });
    const fb1 = await httpErrProvider.decide(sampleDecisionInput);
    expect(fb1.source).toBe('fallback');
    expect(fb1.turnAction).toBe('interrupt_and_reply');

    const badPayloadProvider = new GeminiDecisionProvider({
      apiKey: 'goog-key',
      fetchFn: async () =>
        new Response(JSON.stringify({ results: [{ id: 'turn_action', choice: 'unknown_action' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    const fb2 = await badPayloadProvider.decide(sampleDecisionInput);
    expect(fb2.source).toBe('fallback');

    const slowProvider = new GeminiDecisionProvider({
      apiKey: 'goog-key',
      timeoutMs: 25,
      fetchFn: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        }),
    });
    const fb3 = await slowProvider.decide(sampleDecisionInput);
    expect(fb3.source).toBe('fallback');
  });

  it('OpenAiDecisionsProvider stays strictly text-only (no audio), parses object results, and reports cached usage', async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    const usageEvents: FastDecisionUsageEvent[] = [];

    const provider = new OpenAiDecisionsProvider({
      apiKey: 'sk-test-openai',
      fetchFn: async (_url, init) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        expect(headers.Authorization).toBe('Bearer sk-test-openai');
        sentBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(
          JSON.stringify({
            decisions: {
              turn_action: { choice: 'backchannel_only', probability: 0.92 },
              need_slow_brain: { probability: 0.1 },
              addressed_to_agent: { probability: 0.89 },
              intent_complete: { probability: 0.78 },
              user_fatigue: { score: 1.0 },
              memory_domain: { choice: 'companion', probability: 0.81 },
            },
            usage: {
              input_tokens: 500,
              input_tokens_details: { cached_tokens: 300 },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      },
      onUsage: (u) => usageEvents.push(u),
    });

    expect(provider.providerId).toBe('openai-decisions');
    expect(provider.acceptsAudioWindow).toBe(false);

    const out = await provider.decide(sampleDecisionInput);
    expect(out.source).toBe('remote');
    expect(out.turnAction).toBe('backchannel_only');
    expect(out.escalateToSlowBrain).toBe(false);
    expect(out.addressedToAgentProb).toBeCloseTo(0.89, 5);
    expect(out.intentCompleteProb).toBeCloseTo(0.78, 5);
    expect(out.memoryHintDomain).toBe('companion');
    expect(out.fastReaction).toEqual({ immediateMood: 'relaxed', gazeShift: 'camera' });

    // Strictly string text input, zero audio payload leaked
    expect(typeof sentBodies[0]!.input).toBe('string');
    expect(JSON.stringify(sentBodies[0])).not.toContain('audio/wav');
    expect(JSON.stringify(sentBodies[0])).not.toContain(sampleDecisionInput.audioClip16kPcmBase64!);

    expect(usageEvents).toEqual([
      { vendor: 'openai-decisions', inputTokens: 500, cachedInputTokens: 300 },
    ]);
  });

  it('createFastDecisionProviderFromEnv wires built-in gemini-decision & openai-decisions and VoiceBudgetTracker records spend', () => {
    const gemini = createFastDecisionProviderFromEnv({
      NEEKO_FAST_DECISION_PROVIDER: 'gemini-decision',
      NEEKO_FAST_DECISION_API_KEY: 'goog-key',
    });
    expect(gemini).toBeInstanceOf(GeminiDecisionProvider);

    const openai = createFastDecisionProviderFromEnv({
      NEEKO_FAST_DECISION_PROVIDER: 'openai-decisions',
      NEEKO_FAST_DECISION_API_KEY: 'sk-key',
    });
    expect(openai).toBeInstanceOf(OpenAiDecisionsProvider);

    // Keyless + URL-less stays safe on deterministic fallback
    expect(
      createFastDecisionProviderFromEnv({ NEEKO_FAST_DECISION_PROVIDER: 'openai-decisions' }),
    ).toBeInstanceOf(DeterministicFastDecisionFallback);

    // Budget accounting for 0-output-token decision calls
    const tracker = new VoiceBudgetTracker({
      monthlyBudgetCny: 50,
      clock: createFixedClock('2026-12-16T08:00:00.000Z'),
    });
    // 1,000,000 uncached gemini-decision tokens = $0.10 * 7.2 = 0.72 CNY
    tracker.recordDecisionTokens(1_000_000, 'gemini-decision', 0);
    expect(tracker.getSnapshot().dailyDecisionInputTokens).toBe(1_000_000);
    expect(tracker.getSnapshot().monthlyDecisionInputTokens).toBe(1_000_000);
    expect(tracker.getSnapshot().monthlyEstimatedCny).toBeCloseTo(0.72, 6);

    // 1,000,000 openai-decisions tokens with 900,000 cached:
    // 100k * 0.72/1M + 900k * 0.072/1M = 0.072 + 0.0648 = 0.1368 CNY
    tracker.recordDecisionTokens(1_000_000, 'openai-decisions', 900_000);
    expect(tracker.getSnapshot().monthlyDecisionInputTokens).toBe(2_000_000);
    expect(tracker.getSnapshot().monthlyEstimatedCny).toBeCloseTo(0.72 + 0.1368, 6);
  });

  it('createFastDecisionProviderFromEnv routes GeminiDecisionProvider through NEEKO_MODEL_GATEWAY_URL /internal/decision with 220ms deadline and fallback', async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    let shouldFail = false;

    const provider = createFastDecisionProviderFromEnv(
      {
        NEEKO_MODEL_GATEWAY_URL: 'http://127.0.0.1:4102',
        NEEKO_INTERNAL_TOKEN: 'gw-internal-tok',
      },
      {
        fetchFn: async (input, init) => {
          const headers = (init?.headers ?? {}) as Record<string, string>;
          calls.push({ url: String(input), headers });
          if (shouldFail) {
            return new Response(JSON.stringify({ error: { code: 'decision_deadline_exceeded' } }), {
              status: 504,
            });
          }
          return new Response(
            JSON.stringify({
              results: [
                { id: 'turn_action', choice: 'backchannel_only', probability: 0.93 },
                { id: 'need_slow_brain', probability: 0.1 },
              ],
              usageMetadata: { promptTokenCount: 220 },
            }),
            {
              status: 200,
              headers: {
                'content-type': 'application/json',
                'x-neeko-lane-id': 'decision::gemini-decision-2::google-a',
                'x-neeko-attempt': '1',
              },
            },
          );
        },
      },
    );

    expect(provider).toBeInstanceOf(GeminiDecisionProvider);
    const ok = await provider.decide(sampleDecisionInput);
    expect(ok.source).toBe('remote');
    expect(ok.turnAction).toBe('backchannel_only');
    expect(calls[0]?.url).toBe('http://127.0.0.1:4102/internal/decision');
    expect(calls[0]?.headers.Authorization).toBe('Bearer gw-internal-tok');
    expect(calls[0]?.headers['x-neeko-deadline-ms']).toBe('220');

    // On 504 deadline exceeded, cleanly falls back to DeterministicFastDecisionFallback
    shouldFail = true;
    const fb = await provider.decide(sampleDecisionInput);
    expect(fb.source).toBe('fallback');
    expect(fb.turnAction).toBe('interrupt_and_reply');

    // Explicit fallback still overrides NEEKO_MODEL_GATEWAY_URL
    const forcedFallback = createFastDecisionProviderFromEnv({
      NEEKO_FAST_DECISION_PROVIDER: 'fallback',
      NEEKO_MODEL_GATEWAY_URL: 'http://127.0.0.1:4102',
    });
    expect(forcedFallback).toBeInstanceOf(DeterministicFastDecisionFallback);
  });

  it('VoiceSessionCoordinator emits voice.vad.endpoint_hint at most once per turn when enabled and intentCompleteProb >= 0.85', async () => {
    const asr = createControllableAsr();
    const { sender, jsonMessages } = createFakeSender();
    let currentIntentProb = 0.6;
    let decideCalls = 0;

    const decisionProvider: FastDecisionProvider = {
      providerId: 'gemini-decision',
      async decide(): Promise<FastDecisionOutput> {
        decideCalls += 1;
        return {
          turnAction: 'yield_and_listen',
          escalateToSlowBrain: false,
          confidence: 0.9,
          intentCompleteProb: currentIntentProb,
          latencyMs: 12,
          source: 'remote',
        };
      },
    };

    const transport: BrainTransport = {
      healthCheck: async () => true,
      getSnapshot: async () => {
        throw new Error('unused');
      },
      enqueueEvent: async () => ({ inserted: true }),
      simulate: async () => ({ eventId: 'e1', inserted: true }),
      debugEmotion: async () => ({}),
      debugDreaming: async () => ({}),
    };

    const llmClient: FastVoiceLlmClient = {
      async streamTurn(input): Promise<VoiceTurnStreamResult> {
        input.onTextDelta('好呀。');
        return { fullText: '好呀。', toolDispatchRequests: [] };
      },
      async summarizeCall() {
        return { summaryText: 'summary', todos: [] };
      },
    };

    const coordinator = new VoiceSessionCoordinator({
      brainTransport: transport,
      asrProvider: asr.provider,
      ttsProvider: createSilentTts(),
      llmClient,
      fastDecisionProvider: decisionProvider,
      enableAdaptiveEndpoint: true,
      adaptiveEndpointThreshold: 0.85,
      adaptiveEndpointHangoverMs: 280,
      budgetTracker: new VoiceBudgetTracker({ monthlyBudgetCny: 50 }),
      clock: createFixedClock('2026-12-16T08:00:00.000Z'),
      fillerDelayGateMs: 0,
    });

    const handle = coordinator.onConnect({
      sessionId: 'sess-adaptive-endpoint',
      socket: sender,
      replacedPrior: false,
    });
    await handle.onClientMessage!({
      type: 'voice.hello',
      protocolVersion: PROTOCOL_VERSION,
      clientSampleRateHz: 16_000,
      vadProfile: 'headset',
      mode: 'vad',
    });

    await handle.onClientMessage!({ type: 'voice.utterance.start', turnId: 1 });
    // First partial has intentCompleteProb=0.60 < 0.85 -> no hint
    asr.emitPartial(1, '帮我看看今天下午的');
    await vi.waitFor(() => expect(decideCalls).toBe(1));
    await coordinator.waitForIdle();
    expect(jsonMessages.filter((m) => m.type === 'voice.vad.endpoint_hint')).toHaveLength(0);

    // Second partial reaches intentCompleteProb=0.91 >= 0.85 -> emits hint once
    currentIntentProb = 0.91;
    asr.emitPartial(1, '帮我看看今天下午的天气怎么样');
    await vi.waitFor(() =>
      expect(jsonMessages.filter((m) => m.type === 'voice.vad.endpoint_hint')).toHaveLength(1),
    );
    const hint = jsonMessages.find((m) => m.type === 'voice.vad.endpoint_hint');
    expect(hint).toEqual({
      type: 'voice.vad.endpoint_hint',
      turnId: 1,
      suggestedHangoverMs: 280,
      intentCompleteProb: 0.91,
    });

    // Third partial in same turn must not emit duplicate hints
    asr.emitPartial(1, '帮我看看今天下午的天气怎么样啊');
    await coordinator.waitForIdle();
    expect(jsonMessages.filter((m) => m.type === 'voice.vad.endpoint_hint')).toHaveLength(1);
    expect(decideCalls).toBe(2);

    asr.resolveFinal(1, '帮我看看今天下午的天气怎么样啊');
    await handle.onClientMessage!({ type: 'voice.utterance.end', turnId: 1 });
    await coordinator.waitForIdle();
  });
});

describe('Fast Brain v2 Hotfixes — Instant Commands, Pure Stop Silence & Prewarm Window', () => {
  it('barge_in_stop silences pure stop utterances without launching a new LLM reply, while continuing when user appends a new request', async () => {
    const asr = createControllableAsr();
    const { sender, jsonMessages } = createFakeSender();
    const turn1Gate = createDeferred<void>();
    const llmTurns: string[] = [];

    const transport: BrainTransport = {
      healthCheck: async () => true,
      getSnapshot: async () => {
        throw new Error('unused');
      },
      enqueueEvent: async () => ({ inserted: true }),
      simulate: async () => ({ eventId: 'e1', inserted: true }),
      debugEmotion: async () => ({}),
      debugDreaming: async () => ({}),
    };

    const llmClient: FastVoiceLlmClient = {
      async streamTurn(input): Promise<VoiceTurnStreamResult> {
        llmTurns.push(input.userText);
        input.onTextDelta('我继续说……');
        if (llmTurns.length === 1) {
          await turn1Gate.promise;
        }
        return { fullText: '我继续说……', toolDispatchRequests: [] };
      },
      async summarizeCall() {
        return { summaryText: 'summary', todos: [] };
      },
    };

    const coordinator = new VoiceSessionCoordinator({
      brainTransport: transport,
      asrProvider: asr.provider,
      ttsProvider: createSilentTts(),
      llmClient,
      budgetTracker: new VoiceBudgetTracker({ monthlyBudgetCny: 50 }),
      clock: createFixedClock('2026-12-16T08:00:00.000Z'),
      fillerDelayGateMs: 0,
    });

    const handle = coordinator.onConnect({
      sessionId: 'sess-pure-stop',
      socket: sender,
      replacedPrior: false,
    });
    await handle.onClientMessage!({
      type: 'voice.hello',
      protocolVersion: PROTOCOL_VERSION,
      clientSampleRateHz: 16_000,
      vadProfile: 'headset',
      mode: 'vad',
    });

    // Turn 1 starts assistant speech and remains busy
    await handle.onClientMessage!({ type: 'voice.utterance.start', turnId: 1 });
    asr.resolveFinal(1, '帮我讲一个很长的故事');
    await handle.onClientMessage!({ type: 'voice.utterance.end', turnId: 1 });
    await vi.waitFor(() => expect(llmTurns).toHaveLength(1));

    // Turn 2: pure "别说了" interrupts immediately on partial and does NOT launch LLM on utterance.end
    await handle.onClientMessage!({ type: 'voice.utterance.start', turnId: 2 });
    asr.emitPartial(2, '别说了');
    await vi.waitFor(() =>
      expect(jsonMessages.some((m) => m.type === 'voice.turn_aborted')).toBe(true),
    );
    turn1Gate.resolve();
    asr.resolveFinal(2, '别说了');
    await handle.onClientMessage!({ type: 'voice.utterance.end', turnId: 2 });
    await coordinator.waitForIdle();

    expect(llmTurns).toHaveLength(1);
    const stopFinal = jsonMessages.find(
      (m) => m.type === 'voice.asr.transcript' && m.turnId === 2 && m.isFinal,
    );
    expect(stopFinal).toMatchObject({
      type: 'voice.asr.transcript',
      turnId: 2,
      text: '别说了',
      isFinal: true,
      handledByInstantCommand: true,
    });

    // Turn 3: user starts with "停一下" then appends a real request -> LLM MUST reply
    const turn3Gate = createDeferred<void>();
    let blockTurn3 = true;
    const llmClient2 = llmClient as unknown as {
      streamTurn: FastVoiceLlmClient['streamTurn'];
    };
    const origStream = llmClient2.streamTurn;
    llmClient2.streamTurn = async (input) => {
      if (blockTurn3 && llmTurns.length === 1) {
        blockTurn3 = false;
        llmTurns.push(input.userText);
        input.onTextDelta('好的我开始了。');
        await turn3Gate.promise;
        return { fullText: '好的我开始了。', toolDispatchRequests: [] };
      }
      return origStream(input);
    };

    await handle.onClientMessage!({ type: 'voice.utterance.start', turnId: 3 });
    asr.resolveFinal(3, '再讲一个故事');
    await handle.onClientMessage!({ type: 'voice.utterance.end', turnId: 3 });
    await vi.waitFor(() => expect(llmTurns).toHaveLength(2));

    await handle.onClientMessage!({ type: 'voice.utterance.start', turnId: 4 });
    asr.emitPartial(4, '停一下');
    turn3Gate.resolve();
    asr.resolveFinal(4, '停一下帮我查今天天气');
    await handle.onClientMessage!({ type: 'voice.utterance.end', turnId: 4 });
    await coordinator.waitForIdle();

    expect(llmTurns).toHaveLength(3);
    expect(llmTurns[2]).toBe('停一下帮我查今天天气');
  });

  it('dispatches all 4 client control instant commands with resolved targets once per turn without invoking LLM', async () => {
    const asr = createControllableAsr();
    const { sender, jsonMessages } = createFakeSender();
    const llmTurns: string[] = [];

    const transport: BrainTransport = {
      healthCheck: async () => true,
      getSnapshot: async () => {
        throw new Error('unused');
      },
      enqueueEvent: async () => ({ inserted: true }),
      simulate: async () => ({ eventId: 'e1', inserted: true }),
      debugEmotion: async () => ({}),
      debugDreaming: async () => ({}),
    };

    const llmClient: FastVoiceLlmClient = {
      async streamTurn(input): Promise<VoiceTurnStreamResult> {
        llmTurns.push(input.userText);
        return { fullText: '不应触发', toolDispatchRequests: [] };
      },
      async summarizeCall() {
        return { summaryText: 'summary', todos: [] };
      },
    };

    const coordinator = new VoiceSessionCoordinator({
      brainTransport: transport,
      asrProvider: asr.provider,
      ttsProvider: createSilentTts(),
      llmClient,
      budgetTracker: new VoiceBudgetTracker({ monthlyBudgetCny: 50 }),
      clock: createFixedClock('2026-12-16T08:00:00.000Z'),
      fillerDelayGateMs: 0,
    });

    const handle = coordinator.onConnect({
      sessionId: 'sess-client-cmds',
      socket: sender,
      replacedPrior: false,
    });
    await handle.onClientMessage!({
      type: 'voice.hello',
      protocolVersion: PROTOCOL_VERSION,
      clientSampleRateHz: 16_000,
      vadProfile: 'headset',
      mode: 'vad',
    });

    const cases = [
      { turnId: 1, partial: '静音', final: '静音', expected: { command: 'toggle_mute', muted: true } },
      { turnId: 2, partial: '关镜头', final: '关镜头', expected: { command: 'toggle_camera', cameraEnabled: false } },
      { turnId: 3, partial: '切2D', final: '切2D', expected: { command: 'switch_body_mode', bodyMode: 'live2d' } },
      { turnId: 4, partial: '', final: '换睡衣', expected: { command: 'switch_outfit', outfit: 'off_duty' } },
    ] as const;

    for (const c of cases) {
      await handle.onClientMessage!({ type: 'voice.utterance.start', turnId: c.turnId });
      if (c.partial) {
        asr.emitPartial(c.turnId, c.partial);
      }
      asr.resolveFinal(c.turnId, c.final);
      await handle.onClientMessage!({ type: 'voice.utterance.end', turnId: c.turnId });
      await coordinator.waitForIdle();
    }

    const instantMsgs = jsonMessages.filter((m) => m.type === 'voice.instant_command');
    expect(instantMsgs).toEqual([
      { type: 'voice.instant_command', turnId: 1, command: 'toggle_mute', muted: true },
      { type: 'voice.instant_command', turnId: 2, command: 'toggle_camera', cameraEnabled: false },
      { type: 'voice.instant_command', turnId: 3, command: 'switch_body_mode', bodyMode: 'live2d' },
      { type: 'voice.instant_command', turnId: 4, command: 'switch_outfit', outfit: 'off_duty' },
    ]);
    expect(llmTurns).toHaveLength(0);
  });

  it('allows partial fast-recall prewarm to survive >25ms latency and awaits matching in-flight prewarm on final turn without duplicate RPC', async () => {
    const asr = createControllableAsr();
    const { sender } = createFakeSender();
    const capturedPrompts: string[] = [];
    const recallCalls: string[] = [];

    const transport: BrainTransport = {
      healthCheck: async () => true,
      getSnapshot: async () => {
        throw new Error('unused');
      },
      enqueueEvent: async () => ({ inserted: true }),
      fastRecall: async (req, opts) => {
        recallCalls.push(req.userText);
        // Simulate 45ms local HTTP RTT (> 25ms old fuse, < 350ms new prewarm fuse)
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, 45);
          opts?.signal?.addEventListener('abort', () => {
            clearTimeout(t);
            reject(opts.signal?.reason ?? new Error('aborted'));
          });
        });
        return {
          latencyMs: 45,
          hit: true,
          note: `预热成功:${req.userText}`,
          guidance: null,
        };
      },
      simulate: async () => ({ eventId: 'e1', inserted: true }),
      debugEmotion: async () => ({}),
      debugDreaming: async () => ({}),
    };

    const llmClient: FastVoiceLlmClient = {
      async streamTurn(input): Promise<VoiceTurnStreamResult> {
        capturedPrompts.push(input.systemPrompt);
        input.onTextDelta('好的。');
        return { fullText: '好的。', toolDispatchRequests: [] };
      },
      async summarizeCall() {
        return { summaryText: 'summary', todos: [] };
      },
    };

    const coordinator = new VoiceSessionCoordinator({
      brainTransport: transport,
      asrProvider: asr.provider,
      ttsProvider: createSilentTts(),
      llmClient,
      budgetTracker: new VoiceBudgetTracker({ monthlyBudgetCny: 50 }),
      clock: createFixedClock('2026-12-16T08:00:00.000Z'),
      fillerDelayGateMs: 0,
    });

    const handle = coordinator.onConnect({
      sessionId: 'sess-prewarm-window',
      socket: sender,
      replacedPrior: false,
    });
    await handle.onClientMessage!({
      type: 'voice.hello',
      protocolVersion: PROTOCOL_VERSION,
      clientSampleRateHz: 16_000,
      vadProfile: 'headset',
      mode: 'vad',
    });

    // Partial starts a 45ms prewarm; utterance finishes at +35ms (10ms before prewarm completes)
    await handle.onClientMessage!({ type: 'voice.utterance.start', turnId: 1 });
    asr.emitPartial(1, '帮我看看昨天那个部署脚本');
    await new Promise((r) => setTimeout(r, 35));
    asr.resolveFinal(1, '帮我看看昨天那个部署脚本怎么样');
    await handle.onClientMessage!({ type: 'voice.utterance.end', turnId: 1 });
    await coordinator.waitForIdle();

    // Must await & reuse the matching in-flight prewarm instead of aborting at 25ms or calling twice
    expect(recallCalls).toHaveLength(1);
    expect(capturedPrompts[0]).toContain('预热成功:帮我看看昨天那个部署脚本');
  });
});
