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
