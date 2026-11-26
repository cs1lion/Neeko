import {
  createFixedClock,
  PROTOCOL_VERSION,
  VOICE_BINARY_FRAME_TYPES,
  type AsrStreamProvider,
  type AsrStreamSession,
  type BrainDeltaEvent,
  type TtsStreamProvider,
  type TtsStreamSession,
  type VoiceContextSnapshot,
  type VoiceServerMessage,
} from '@neeko/protocol';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrainTransport } from '../brain-transport.js';
import { VoiceBudgetTracker } from '../voice/budget-tracker.js';
import type { FastVoiceLlmClient, VoiceTurnStreamResult } from '../voice/fast-voice-llm.js';
import { VoiceSessionCoordinator } from '../voice/voice-coordinator.js';
import type { VoiceSocketSender } from '../voice/voice-ws-server.js';

function createFakeSender() {
  const jsonMessages: VoiceServerMessage[] = [];
  const binaryFrames: Uint8Array[] = [];
  let open = true;
  const sender: VoiceSocketSender = {
    sendJson: (m) => jsonMessages.push(m),
    sendBinary: (f) => binaryFrames.push(f),
    close: () => {
      open = false;
    },
    isOpen: () => open,
  };
  return { sender, jsonMessages, binaryFrames };
}

function createFakeAsr(): {
  provider: AsrStreamProvider;
  resolveUtterance: (turnId: number, text: string) => void;
} {
  const pending = new Map<number, { resolve: (text: string) => void; finalCbs: Array<(t: string) => void> }>();
  const provider: AsrStreamProvider = {
    providerId: 'fake-asr',
    async startUtterance(turnId) {
      const finalCbs: Array<(t: string) => void> = [];
      const sess: AsrStreamSession = {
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
      return sess;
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

function createFakeTts(): {
  provider: TtsStreamProvider;
  abortedTurns: number[];
} {
  const abortedTurns: number[] = [];
  const provider: TtsStreamProvider = {
    providerId: 'fake-tts',
    async connect(turnId) {
      const chunkCbs: Array<(pcm: Uint8Array, seq: number) => void> = [];
      let seq = 0;
      const sess: TtsStreamSession = {
        turnId,
        async pushTextDelta(text) {
          // Emit 24kHz PCM proportional to text length (100ms per char = 4800 bytes)
          const bytes = new Uint8Array(Math.max(4800, text.length * 4800));
          for (const cb of chunkCbs) cb(bytes, seq++);
        },
        async finishText() {},
        async abort() {
          abortedTurns.push(turnId);
        },
        onPcmChunk(cb) {
          chunkCbs.push(cb);
          return () => {};
        },
        onError: () => () => {},
      };
      return sess;
    },
  };
  return { provider, abortedTurns };
}

describe('Task 4B — VoiceSessionCoordinator (barge-in, 2.5s hot-inject, task queue, summary)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-voice-coord-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('drops unvoiced turn when playedMs < 150 and truncates played text when playedMs >= 150', async () => {
    const clock = createFixedClock('2026-11-25T12:00:00.000Z');
    const budget = new VoiceBudgetTracker({
      usageFilePath: path.join(tmpDir, 'usage.json'),
      monthlyBudgetCny: 50,
      clock,
    });
    await budget.init();

    const enqueued: unknown[] = [];
    const transport: BrainTransport = {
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

    const asr = createFakeAsr();
    const tts = createFakeTts();
    let summarizeArgs: { transcriptHighlights: string[]; validTurnCount: number } | null = null;
    const llm: FastVoiceLlmClient = {
      async streamTurn({ onTextDelta, signal }): Promise<VoiceTurnStreamResult> {
        onTextDelta('第一句先播出来。第二句还没来得及播完。');
        // Hold stream open until aborted (barge-in) so abort & truncation are exercised mid-turn
        await new Promise<void>((resolve) => {
          if (signal.aborted) {
            resolve();
            return;
          }
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
        return { fullText: '第一句先播出来。第二句还没来得及播完。', toolDispatchRequests: [] };
      },
      async summarizeCall(input) {
        summarizeArgs = {
          transcriptHighlights: [...input.transcriptHighlights],
          validTurnCount: input.validTurnCount,
        };
        return { summaryText: '聊了两句被打断。', todos: [] };
      },
    };

    const coordinator = new VoiceSessionCoordinator({
      brainTransport: transport,
      asrProvider: asr.provider,
      ttsProvider: tts.provider,
      llmClient: llm,
      budgetTracker: budget,
      clock,
    });

    const { sender, jsonMessages, binaryFrames } = createFakeSender();
    const handle = coordinator.onConnect({
      sessionId: 'vs_barge',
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

    // Turn 1: interrupted mid-stream with playedMs = 80 (< 150ms) -> discarded completely!
    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 1 });
    const end1P = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
    await new Promise((r) => setTimeout(r, 10));
    asr.resolveUtterance(1, '你好呀');
    await new Promise((r) => setTimeout(r, 20));
    expect(binaryFrames.some((f) => f[0] === VOICE_BINARY_FRAME_TYPES.audioDown)).toBe(true);

    await handle.onClientMessage?.({
      type: 'voice.barge_in',
      interruptedTurnId: 1,
      playedMs: 80,
    });
    await end1P;
    expect(tts.abortedTurns).toContain(1);
    expect(jsonMessages.some((m) => m.type === 'voice.turn_aborted' && m.turnId === 1)).toBe(true);

    // Turn 2: interrupted mid-stream with playedMs = 900 (>= 150ms) -> truncated prefix kept
    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 2 });
    const end2P = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 2 });
    await new Promise((r) => setTimeout(r, 10));
    asr.resolveUtterance(2, '再说一遍');
    await new Promise((r) => setTimeout(r, 20));

    await handle.onClientMessage?.({
      type: 'voice.barge_in',
      interruptedTurnId: 2,
      playedMs: 900,
    });
    await end2P;

    await handle.onClose?.('client_close');
    await new Promise((r) => setTimeout(r, 20));

    expect(summarizeArgs).not.toBeNull();
    // Turn 1 assistant output was <150ms so no empty [被打断] line from turn 1; Turn 2 assistant line IS truncated & included
    const assistantLines = summarizeArgs!.transcriptHighlights.filter((l) => l.startsWith('Neeko:'));
    expect(assistantLines).toHaveLength(1);
    expect(assistantLines[0]).toContain('[被打断]');
    expect(enqueued.length).toBe(1);
  });

  it('connects immediately after 2.5s Brain timeout, binds late hot-injection to callSessionId, queues mid-call tasks, and falls back to IM on hangup', async () => {
    vi.useFakeTimers();
    try {
      const clock = createFixedClock('2026-11-25T12:00:00.000Z');
      const budget = new VoiceBudgetTracker({
        usageFilePath: path.join(tmpDir, 'usage2.json'),
        monthlyBudgetCny: 50,
        clock,
      });
      await budget.init();

      let resolveSlowCtx!: (ctx: VoiceContextSnapshot) => void;
      let ctxCalls = 0;
      const transport: BrainTransport = {
        healthCheck: async () => true,
        getSnapshot: async () => {
          throw new Error('unused');
        },
        getVoiceContext: () => {
          ctxCalls += 1;
          return new Promise<VoiceContextSnapshot>((resolve) => {
            resolveSlowCtx = resolve;
          });
        },
        enqueueEvent: async () => ({ inserted: true }),
        simulate: async () => ({ eventId: 'e1', inserted: true }),
        debugEmotion: async () => ({}),
        debugDreaming: async () => ({}),
      };

      const spokenPrompts: string[] = [];
      const fallbackImMessages: string[] = [];
      const asr = createFakeAsr();
      const tts = createFakeTts();
      const llm: FastVoiceLlmClient = {
        async streamTurn({ systemPrompt, onTextDelta }) {
          spokenPrompts.push(systemPrompt);
          onTextDelta('好呀，背景已收到。');
          return { fullText: '好呀，背景已收到。', toolDispatchRequests: [] };
        },
        async summarizeCall() {
          throw new Error('LLM JSON broken'); // exercise plain-text fallback too
        },
      };

      const coordinator = new VoiceSessionCoordinator({
        brainTransport: transport,
        asrProvider: asr.provider,
        ttsProvider: tts.provider,
        llmClient: llm,
        budgetTracker: budget,
        clock,
        contextTimeoutMs: 2500,
        onFallbackToIm: async (_sessionId, text) => {
          fallbackImMessages.push(text);
        },
      });

      const s1 = createFakeSender();
      const h1 = coordinator.onConnect({ sessionId: 'vs_first', replacedPrior: false, socket: s1.sender });
      const helloP = h1.onClientMessage?.({
        type: 'voice.hello',
        protocolVersion: PROTOCOL_VERSION,
        clientSampleRateHz: 48_000,
        vadProfile: 'headset',
        mode: 'vad',
      });

      await vi.advanceTimersByTimeAsync(2550);
      await helloP;

      // Connected in degraded mode without blocking!
      expect(s1.jsonMessages.some((m) => m.type === 'voice.ready' && m.contextStatus === 'degraded')).toBe(true);
      expect(ctxCalls).toBe(1);

      // Capture vs_first's slow resolver BEFORE replacing session with vs_second
      const firstResolver = resolveSlowCtx;
      await h1.onClose?.('replaced');
      const s2 = createFakeSender();
      const h2 = coordinator.onConnect({ sessionId: 'vs_second', replacedPrior: true, socket: s2.sender });
      const hello2 = h2.onClientMessage?.({
        type: 'voice.hello',
        protocolVersion: PROTOCOL_VERSION,
        clientSampleRateHz: 48_000,
        vadProfile: 'headset',
        mode: 'vad',
      });
      await vi.advanceTimersByTimeAsync(2550);
      await hello2;

      firstResolver({
        soulExcerpt: 'STALE_FIRST_SESSION_MARKER',
        emotionState: {
          baseline: { valence: 0, arousal: 0.4, affection: 0.5 },
          current: { valence: 0, arousal: 0.4, affection: 0.5 },
          activeMoment: null,
          updatedAt: clock.nowIso(),
        },
        recentDiarySummary: '',
        recentTurnHighlights: [],
        pendingApprovalsSummary: [],
        availableTools: [],
      });
      await vi.advanceTimersByTimeAsync(10);

      // Run a turn on vs_second -> prompt MUST NOT contain STALE_FIRST_SESSION_MARKER
      await h2.onClientMessage?.({ type: 'voice.utterance.start', turnId: 1 });
      const endP = h2.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
      await vi.advanceTimersByTimeAsync(10);
      asr.resolveUtterance(1, '听得到吗');
      await endP;
      expect(spokenPrompts.at(-1)).not.toContain('STALE_FIRST_SESSION_MARKER');

      // Simulate user currently speaking (turn 2 active) when voice.task_completed arrives -> queued!
      await h2.onClientMessage?.({ type: 'voice.utterance.start', turnId: 2 });
      const taskDelta: BrainDeltaEvent = {
        kind: 'voice.task_completed',
        voiceSessionId: 'vs_second',
        taskId: 't_queued_1',
        fact: {
          factId: 'f1',
          source: 'github',
          category: 'ci_alert',
          summary: 'CI 已恢复绿色',
          severity: 'info',
          details: {},
          untrusted: true,
          injectionSuspected: false,
          timestamp: clock.nowIso(),
        },
        suggestedUtterance: '刚帮你看了，CI 已经恢复绿色啦。',
        timestamp: clock.nowIso(),
      };
      await coordinator.handleBrainDeltaEvents([taskDelta]);
      // While user is speaking turn 2, queued task didn't overwrite audio yet; hang up now -> falls back to IM!
      await h2.onClose?.('client_close');
      await vi.advanceTimersByTimeAsync(20);
      expect(fallbackImMessages.some((m) => m.includes('CI 已经恢复绿色'))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('aborts connected TTS session on mid-turn LLM failure, prevents unhandled rejections from ttsSendChain, clears activeTts, and emits sanitized logs', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (err: unknown) => unhandled.push(err);
    process.on('unhandledRejection', onUnhandled);

    try {
      const clock = createFixedClock('2026-11-26T08:00:00.000Z');
      const budget = new VoiceBudgetTracker({
        usageFilePath: path.join(tmpDir, 'usage-err.json'),
        monthlyBudgetCny: 50,
        clock,
      });
      await budget.init();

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

      const asr = createFakeAsr();
      const abortedTurns: number[] = [];
      let failPush = true;
      const ttsProvider: TtsStreamProvider = {
        providerId: 'err-tts',
        async connect(turnId) {
          return {
            turnId,
            async pushTextDelta() {
              if (failPush) {
                throw new Error('Fish push failed Authorization: Bearer sk-secret-tts-token');
              }
            },
            async finishText() {},
            async abort() {
              abortedTurns.push(turnId);
            },
            onPcmChunk: () => () => {},
            onError: () => () => {},
          };
        },
      };

      let shouldFailLlm = true;
      const llm: FastVoiceLlmClient = {
        async streamTurn({ onTextDelta }) {
          if (shouldFailLlm) {
            onTextDelta('第一句先发给TTS。');
            // Allow queued pushTextDelta to start/reject concurrently while LLM throws
            await new Promise((r) => setTimeout(r, 10));
            throw new Error('LLM upstream 500 Bearer sk-secret-llm-token');
          }
          onTextDelta('恢复正常啦。');
          return { fullText: '恢复正常啦。', toolDispatchRequests: [] };
        },
        async summarizeCall() {
          return { summaryText: 'ok', todos: [] };
        },
      };

      const logs: string[] = [];
      const coordinator = new VoiceSessionCoordinator({
        brainTransport: transport,
        asrProvider: asr.provider,
        ttsProvider,
        llmClient: llm,
        budgetTracker: budget,
        clock,
        onLog: (line) => logs.push(line),
      });

      const { sender, jsonMessages } = createFakeSender();
      const handle = coordinator.onConnect({
        sessionId: 'vs_mid_err',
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

      // Turn 1: ttsProvider.connect() resolves, queued pushTextDelta rejects, and llmClient.streamTurn() throws
      await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 1 });
      const end1 = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
      await new Promise((r) => setTimeout(r, 10));
      asr.resolveUtterance(1, '测试异常');
      await end1;

      expect(abortedTurns).toEqual([1]);
      expect(unhandled).toHaveLength(0);
      const errMsg = jsonMessages.find((m) => m.type === 'voice.error');
      expect(errMsg).toMatchObject({ type: 'voice.error', code: 'VOICE_TURN_ERROR', recoverable: true });
      expect(JSON.stringify(errMsg)).not.toContain('sk-secret-llm-token');
      expect(JSON.stringify(errMsg)).not.toContain('sk-secret-tts-token');
      expect(logs.some((l) => l.includes('VOICE_TURN_ERROR') && l.includes('Bearer [REDACTED]'))).toBe(true);
      expect(logs.join('\n')).not.toContain('sk-secret-llm-token');
      expect(logs.join('\n')).not.toContain('sk-secret-tts-token');

      // Turn 2: session recovers cleanly because assistantBusy & activeTts were cleared
      shouldFailLlm = false;
      failPush = false;
      await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 2 });
      const end2 = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 2 });
      await new Promise((r) => setTimeout(r, 10));
      asr.resolveUtterance(2, '现在好了吗');
      await end2;
      expect(jsonMessages.some((m) => m.type === 'voice.assistant.turn_end' && m.turnId === 2)).toBe(true);

      // Abnormal WS close logs sanitized close reason
      await handle.onClose?.('heartbeat_timeout');
      expect(
        logs.some((l) => l.includes('abnormal ws close') && l.includes('reason=heartbeat_timeout')),
      ).toBe(true);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('aborts late-resolving TTS session if llmClient.streamTurn() already threw before connect() finished', async () => {
    const clock = createFixedClock('2026-11-26T08:00:00.000Z');
    const budget = new VoiceBudgetTracker({
      usageFilePath: path.join(tmpDir, 'usage-late-tts.json'),
      monthlyBudgetCny: 50,
      clock,
    });
    await budget.init();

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

    const asr = createFakeAsr();
    const abortedTurns: number[] = [];
    const ttsProvider: TtsStreamProvider = {
      providerId: 'slow-connect-tts',
      async connect(turnId) {
        await new Promise((r) => setTimeout(r, 25));
        return {
          turnId,
          async pushTextDelta() {},
          async finishText() {},
          async abort() {
            abortedTurns.push(turnId);
          },
          onPcmChunk: () => () => {},
          onError: () => () => {},
        };
      },
    };
    const llm: FastVoiceLlmClient = {
      async streamTurn() {
        throw new Error('Fast LLM failure');
      },
      async summarizeCall() {
        return { summaryText: 'ok', todos: [] };
      },
    };

    const coordinator = new VoiceSessionCoordinator({
      brainTransport: transport,
      asrProvider: asr.provider,
      ttsProvider,
      llmClient: llm,
      budgetTracker: budget,
      clock,
    });

    const { sender } = createFakeSender();
    const handle = coordinator.onConnect({
      sessionId: 'vs_late_tts',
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
    await new Promise((r) => setTimeout(r, 10));
    asr.resolveUtterance(1, '慢连接测试');
    await endP;

    expect(abortedTurns).toEqual([1]);
  });
});
