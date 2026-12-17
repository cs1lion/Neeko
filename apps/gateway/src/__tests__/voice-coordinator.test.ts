import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createFixedClock,
  encodeVoiceAudioUpFrame,
  PROTOCOL_VERSION,
  VOICE_BINARY_FRAME_TYPES,
  VOICE_CLOSE_CODE_REPLACED,
  type AsrStreamProvider,
  type AsrStreamSession,
  type BrainDeltaEvent,
  type TtsStreamProvider,
  type TtsStreamSession,
  type VoiceContextSnapshot,
  type VoiceServerMessage,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { FileMemoryStore, removeTreeRobust } from '../../../../packages/memory/src/index.js';
import { GovernedBrain, SqliteBrainStore } from '../../../brain/src/index.js';
import type { BrainTransport } from '../brain-transport.js';
import { GatewayServer } from '../gateway-server.js';
import { OwnerAuthManager } from '../owner-auth.js';
import { AliyunParaformerAsrAdapter } from '../voice/asr-paraformer.js';
import { VoiceBudgetTracker } from '../voice/budget-tracker.js';
import {
  OpenAiFastVoiceLlmClient,
  type FastVoiceLlmClient,
  type VoiceTurnStreamResult,
} from '../voice/fast-voice-llm.js';
import { decodeMsgpack, encodeMsgpack, FishAudioTtsStreamProvider } from '../voice/tts-fish.js';
import { MiniMaxTtsStreamProvider } from '../voice/tts-minimax.js';
import { VoiceSessionCoordinator } from '../voice/voice-coordinator.js';
import type { VoiceSocketSender, VoiceWsSessionFactory } from '../voice/voice-ws-server.js';
import {
  createProxyAwareWebSocket,
  redactAuthHeaders,
  sanitizeDiagnosticError,
} from '../voice/ws-proxy.js';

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
    await removeTreeRobust(tmpDir);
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
          throw new Error('LLM JSON broken');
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

      expect(s1.jsonMessages.some((m) => m.type === 'voice.ready' && m.contextStatus === 'degraded')).toBe(true);
      expect(ctxCalls).toBe(1);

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

      await h2.onClientMessage?.({ type: 'voice.utterance.start', turnId: 1 });
      const endP = h2.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
      await vi.advanceTimersByTimeAsync(10);
      asr.resolveUtterance(1, '听得到吗');
      await endP;
      await coordinator.waitForIdle();
      expect(spokenPrompts.at(-1)).not.toContain('STALE_FIRST_SESSION_MARKER');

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

      await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 1 });
      const end1 = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
      await new Promise((r) => setTimeout(r, 10));
      asr.resolveUtterance(1, '测试异常');
      await end1;
      await coordinator.waitForIdle();

      expect(abortedTurns).toEqual([1]);
      expect(unhandled).toHaveLength(0);
      const errMsg = jsonMessages.find((m) => m.type === 'voice.error');
      expect(errMsg).toMatchObject({ type: 'voice.error', code: 'VOICE_TURN_ERROR', recoverable: true });
      expect(JSON.stringify(errMsg)).not.toContain('sk-secret-llm-token');
      expect(JSON.stringify(errMsg)).not.toContain('sk-secret-tts-token');
      expect(logs.some((l) => l.includes('VOICE_TURN_ERROR') && l.includes('Bearer [REDACTED]'))).toBe(true);
      expect(logs.join('\n')).not.toContain('sk-secret-llm-token');
      expect(logs.join('\n')).not.toContain('sk-secret-tts-token');

      shouldFailLlm = false;
      failPush = false;
      await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 2 });
      const end2 = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 2 });
      await new Promise((r) => setTimeout(r, 10));
      asr.resolveUtterance(2, '现在好了吗');
      await end2;
      await coordinator.waitForIdle();
      expect(jsonMessages.some((m) => m.type === 'voice.assistant.turn_end' && m.turnId === 2)).toBe(true);

      await handle.onClose?.('heartbeat_timeout');
      expect(
        logs.some((l) => l.includes('abnormal ws close') && l.includes('reason=heartbeat_timeout')),
      ).toBe(true);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('N-05: degrades cleanly to text-only when TTS connect fails without aborting LLM streamTurn', async () => {
    const clock = createFixedClock('2026-11-26T08:00:00.000Z');
    const budget = new VoiceBudgetTracker({
      usageFilePath: path.join(tmpDir, 'usage-n05.json'),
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
    const ttsProvider: TtsStreamProvider = {
      providerId: 'failing-connect-tts',
      async connect() {
        throw new Error('TTS connect 503');
      },
    };
    let llmAborted = false;
    const llm: FastVoiceLlmClient = {
      async streamTurn({ onTextDelta, signal }) {
        await new Promise((r) => setTimeout(r, 15));
        llmAborted = signal.aborted;
        onTextDelta('即使语音合成挂了，文字回复也要完整送达。');
        return { fullText: '即使语音合成挂了，文字回复也要完整送达。', toolDispatchRequests: [] };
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

    const { sender, jsonMessages } = createFakeSender();
    const handle = coordinator.onConnect({
      sessionId: 'vs_n05',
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
    const end1 = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
    await new Promise((r) => setTimeout(r, 10));
    asr.resolveUtterance(1, '你在吗');
    await end1;
    await coordinator.waitForIdle();

    expect(llmAborted).toBe(false);
    expect(jsonMessages.some((m) => m.type === 'voice.error' && m.code === 'TTS_STREAM_ERROR')).toBe(true);
    const turnEnd = jsonMessages.find((m) => m.type === 'voice.assistant.turn_end' && m.turnId === 1);
    expect(turnEnd).toMatchObject({
      type: 'voice.assistant.turn_end',
      turnId: 1,
      fullPlayedText: '即使语音合成挂了，文字回复也要完整送达。',
    });
  });

  it('N-06: toggle_mute instant command in onPartial resets userSpeaking and aborts activeAsr', async () => {
    const clock = createFixedClock('2026-11-26T08:00:00.000Z');
    const budget = new VoiceBudgetTracker({
      usageFilePath: path.join(tmpDir, 'usage-n06.json'),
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

    const partialHolder: { cb: ((text: string) => void) | null } = { cb: null };
    let asrAbortCount = 0;
    const asrProvider: AsrStreamProvider = {
      providerId: 'partial-mute-asr',
      async startUtterance(turnId) {
        return {
          turnId,
          async pushPcm() {},
          async finishUtterance() {
            return '';
          },
          async abort() {
            asrAbortCount += 1;
          },
          onPartial: (cb) => {
            partialHolder.cb = cb;
            return () => {};
          },
          onFinal: () => () => {},
          onError: () => () => {},
        };
      },
    };
    const ttsProvider: TtsStreamProvider = {
      providerId: 'noop-tts',
      async connect(turnId) {
        return {
          turnId,
          async pushTextDelta() {},
          async finishText() {},
          async abort() {},
          onPcmChunk: () => () => {},
          onError: () => () => {},
        };
      },
    };
    const llm: FastVoiceLlmClient = {
      async streamTurn() {
        return { fullText: 'ok', toolDispatchRequests: [] };
      },
      async summarizeCall() {
        return { summaryText: 'ok', todos: [] };
      },
    };

    const coordinator = new VoiceSessionCoordinator({
      brainTransport: transport,
      asrProvider,
      ttsProvider,
      llmClient: llm,
      budgetTracker: budget,
      clock,
    });

    const { sender, jsonMessages } = createFakeSender();
    const handle = coordinator.onConnect({
      sessionId: 'vs_n06',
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
    partialHolder.cb?.('静音');
    await new Promise((r) => setTimeout(r, 15));

    expect(
      jsonMessages.some(
        (m) => m.type === 'voice.instant_command' && m.command === 'toggle_mute' && m.muted === true,
      ),
    ).toBe(true);
    expect(asrAbortCount).toBe(1);
    await handle.onClose?.('client_close');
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
    await coordinator.waitForIdle();

    expect(abortedTurns).toEqual([1]);
  });
});

describe('Step 5A Review Fix Pass — Gateway & Brain Regressions', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-voice-fix-'));
  });

  afterEach(async () => {
    await removeTreeRobust(tmpDir);
  });

  it('Paraformer returns session synchronously, buffers pre-roll before task-started, accumulates multi-sentence utterances, and avoids unhandled rejections on mid-stream error', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (err: unknown) => unhandled.push(err);
    process.on('unhandledRejection', onUnhandled);

    try {
      const listeners = new Map<string, Array<(ev: unknown) => void>>();
      const sentBinary: Uint8Array[] = [];
      let taskIdSeen = '';

      const fakeSocket = {
        readyState: 1,
        addEventListener(type: string, cb: (ev: unknown) => void) {
          const arr = listeners.get(type) ?? [];
          arr.push(cb);
          listeners.set(type, arr);
        },
        removeEventListener(type: string, cb: (ev: unknown) => void) {
          const arr = listeners.get(type) ?? [];
          listeners.set(type, arr.filter((fn) => fn !== cb));
        },
        send(data: string | Uint8Array) {
          if (typeof data === 'string') {
            const parsed = JSON.parse(data) as { header?: { action?: string; task_id?: string } };
            if (parsed.header?.action === 'run-task') {
              taskIdSeen = parsed.header.task_id ?? '';
            } else if (parsed.header?.action === 'finish-task') {
              for (const cb of listeners.get('message') ?? []) {
                cb({
                  data: JSON.stringify({
                    header: { event: 'result-generated', task_id: taskIdSeen },
                    payload: { output: { sentence: { text: '第一句。', sentence_end: true } } },
                  }),
                });
                cb({
                  data: JSON.stringify({
                    header: { event: 'result-generated', task_id: taskIdSeen },
                    payload: { output: { sentence: { text: '第二句。', sentence_end: true } } },
                  }),
                });
                cb({
                  data: JSON.stringify({
                    header: { event: 'task-finished', task_id: taskIdSeen },
                  }),
                });
              }
            }
          } else {
            sentBinary.push(data);
          }
        },
        close() {},
      };

      const adapter = new AliyunParaformerAsrAdapter({
        apiKey: 'test-key',
        createSocket: () => {
          setTimeout(() => {
            for (const cb of listeners.get('open') ?? []) cb({});
          }, 15);
          return fakeSocket as unknown as ReturnType<
            typeof import('../voice/ws-proxy.js').createProxyAwareWebSocket
          >;
        },
      });

      const session = await adapter.startUtterance(1);
      await session.pushPcm(new Uint8Array([1, 2, 3, 4]));
      expect(sentBinary).toHaveLength(0);

      await new Promise((r) => setTimeout(r, 30));
      for (const cb of listeners.get('message') ?? []) {
        cb({ data: JSON.stringify({ header: { event: 'task-started', task_id: taskIdSeen } }) });
      }
      await new Promise((r) => setTimeout(r, 10));
      expect(sentBinary).toHaveLength(1);

      const finalText = await session.finishUtterance();
      expect(finalText).toBe('第一句。第二句。');

      listeners.clear();
      const s2 = await adapter.startUtterance(2);
      const errObserved: Error[] = [];
      s2.onError((e) => errObserved.push(e));
      await new Promise((r) => setTimeout(r, 25));
      for (const cb of listeners.get('error') ?? []) {
        cb({ message: '', error: new Error('ECONNREFUSED upstream') });
      }
      await new Promise((r) => setTimeout(r, 20));
      expect(errObserved.length).toBeGreaterThanOrEqual(1);
      expect(errObserved[0]!.message).toContain('ECONNREFUSED');
      await expect(s2.finishUtterance()).rejects.toThrow();
      expect(unhandled).toHaveLength(0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('MiniMax HTTPS serializes concurrent pushTextDelta calls, Fish decodes float32/int32 MsgPack, and LLM normalizes fireAtIso', async () => {
    const order: string[] = [];
    let activeFetches = 0;
    let maxConcurrent = 0;
    const provider = new MiniMaxTtsStreamProvider({
      apiKey: 'mm-key',
      transport: 'https',
      fetchFn: (async (_url, init) => {
        activeFetches += 1;
        maxConcurrent = Math.max(maxConcurrent, activeFetches);
        const body = JSON.parse(String(init?.body)) as { text: string };
        await new Promise((r) => setTimeout(r, body.text === '第一句。' ? 25 : 5));
        order.push(body.text);
        activeFetches -= 1;
        return new Response('data: {"data":{"audio":"0a0b"}}\n\n', { status: 200 });
      }) as typeof fetch,
    });

    const sess = await provider.connect(1, { voiceId: 'v1' });
    await Promise.all([sess.pushTextDelta('第一句。'), sess.pushTextDelta('第二句。')]);
    await sess.finishText();
    expect(maxConcurrent).toBe(1);
    expect(order).toEqual(['第一句。', '第二句。']);

    const floatBytes = new Uint8Array(5);
    floatBytes[0] = 0xca;
    new DataView(floatBytes.buffer).setFloat32(1, 1.5, false);
    expect(decodeMsgpack(floatBytes)).toBeCloseTo(1.5, 4);
    expect(decodeMsgpack(new Uint8Array([0xd0, 0xf6]))).toBe(-10);
    expect(encodeMsgpack({ ok: true })).toBeInstanceOf(Uint8Array);

    const llm = new OpenAiFastVoiceLlmClient({
      textBaseUrl: 'https://llm.test/v1',
      textApiKey: 'k',
      textModel: 'm',
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    summaryText: '测试总结',
                    todos: [{ label: '提醒', fireAtIso: '2026-11-25T21:00:00+08:00' }],
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        )) as typeof fetch,
    });
    const sum = await llm.summarizeCall({
      transcriptHighlights: ['主人: hi'],
      validTurnCount: 1,
      endReason: 'user_hangup',
      durationSec: 10,
    });
    expect(sum.todos[0]?.fireAtIso).toBe('2026-11-25T13:00:00.000Z');
  });

  it('VoiceSessionCoordinator: silent progress does not defeat idle timeout, fallback uses direct IM (no fake user_im LLM loop), and Gateway closes /ws/voice with VOICE_DISABLED when unconfigured', async () => {
    vi.useFakeTimers();
    try {
      const clock = createFixedClock('2026-11-25T12:00:00.000Z');
      const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem'), clock });
      const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
      const brain = new GovernedBrain({ brainStore, memoryStore, clock });
      await brain.start();

      const emitted: unknown[] = [];
      brain.onDelta((batch) => {
        emitted.push(...batch);
      });

      const budget = new VoiceBudgetTracker({
        usageFilePath: path.join(tmpDir, 'u.json'),
        clock,
      });
      await budget.init();

      const asr: AsrStreamProvider = {
        providerId: 'fake',
        async startUtterance(turnId) {
          return {
            turnId,
            async pushPcm() {},
            async finishUtterance() {
              return '';
            },
            async abort() {},
            onPartial: () => () => {},
            onFinal: () => () => {},
            onError: () => () => {},
          };
        },
      };
      const tts: TtsStreamProvider = {
        providerId: 'fake',
        async connect(turnId) {
          return {
            turnId,
            async pushTextDelta() {},
            async finishText() {},
            async abort() {},
            onPcmChunk: () => () => {},
            onError: () => () => {},
          };
        },
      };
      const llm: FastVoiceLlmClient = {
        async streamTurn() {
          return { fullText: '', toolDispatchRequests: [] };
        },
        async summarizeCall() {
          return { summaryText: 'ok', todos: [] };
        },
      };

      const coordinator = new VoiceSessionCoordinator({
        brainTransport: {
          healthCheck: async () => true,
          getSnapshot: () => brain.getSnapshot(),
          getVoiceContext: () => brain.getVoiceContext(),
          enqueueEvent: (ev) => brain.enqueueEvent(ev, { scheduleFlush: true }),
          simulate: async () => ({ eventId: 'x', inserted: true }),
          debugEmotion: async () => ({}),
          debugDreaming: async () => ({}),
        },
        asrProvider: asr,
        ttsProvider: tts,
        llmClient: llm,
        budgetTracker: budget,
        idleTimeoutMs: 1_000,
        clock,
      });

      const sentMsgs: VoiceServerMessage[] = [];
      let closedCode: number | undefined;
      const sender: VoiceSocketSender = {
        sendJson: (m) => sentMsgs.push(m),
        sendBinary: () => {},
        close: (code) => {
          closedCode = code;
        },
        isOpen: () => closedCode === undefined,
      };

      const handle = coordinator.onConnect({
        sessionId: 'vs_idle',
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

      for (let i = 0; i < 6; i += 1) {
        await vi.advanceTimersByTimeAsync(200);
        await handle.onClientMessage?.({
          type: 'voice.playback.progress',
          turnId: 1,
          playedMs: i * 200,
        });
      }
      expect(sentMsgs.some((m) => m.type === 'voice.error' && m.code === 'IDLE_TIMEOUT')).toBe(true);

      await coordinator.handleBrainDeltaEvents([
        {
          kind: 'voice.task_completed',
          voiceSessionId: 'vs_idle',
          taskId: 't_fb_1',
          fact: {
            factId: 'f1',
            source: 'github',
            category: 'ci_alert',
            summary: 'CI 全绿',
            severity: 'info',
            details: {},
            untrusted: true,
            injectionSuspected: false,
            timestamp: clock.nowIso(),
          },
          suggestedUtterance: '刚帮你确认了，CI 全绿。',
          timestamp: clock.nowIso(),
        },
      ]);
      await brain.flush();
      const userTurns = brainStore
        .listRecentConversationTurns(10)
        .filter((t) => t.role === 'user');
      expect(userTurns).toHaveLength(0);
      await brain.stop();
    } finally {
      vi.useRealTimers();
    }

    const gw = new GatewayServer({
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
      internalToken: 'tok',
      port: 0,
    });
    const started = await gw.start();
    try {
      const authRes = await fetch(`${started.url}/api/auth/me`);
      const authJson = (await authRes.json()) as { voiceEnabled?: boolean };
      expect(authJson.voiceEnabled).toBe(false);

      const wsResult = await new Promise<{ messages: unknown[]; code: number }>((resolve) => {
        const ws = new WebSocket(`${started.wsUrl}/ws/voice`);
        const messages: unknown[] = [];
        ws.on('message', (d) => messages.push(JSON.parse(d.toString())));
        ws.on('close', (code) => resolve({ messages, code }));
      });
      expect(wsResult.code).toBe(1008);
      expect(wsResult.messages[0]).toMatchObject({ type: 'voice.error', code: 'VOICE_DISABLED' });
    } finally {
      await gw.stop();
    }
  });

  it('VoiceSessionCoordinator isolates per-session ASR + handles tts.onError cleanly', async () => {
    let startedAsrCount = 0;
    let createdAsrCount = 0;
    const makeAsr = (): AsrStreamProvider => ({
      providerId: 'fake',
      async startUtterance(turnId) {
        startedAsrCount += 1;
        return {
          turnId,
          async pushPcm() {},
          async finishUtterance() {
            return '早安 Neeko';
          },
          async abort() {},
          onPartial: () => () => {},
          onFinal: () => () => {},
          onError: () => () => {},
        };
      },
    });
    const fakeLlm: FastVoiceLlmClient = {
      async streamTurn({ onTextDelta }) {
        onTextDelta('早安呀。');
        return { fullText: '早安呀。', toolDispatchRequests: [] };
      },
      async summarizeCall() {
        return { summaryText: 'ok', todos: [] };
      },
    };

    let ttsErrorCb: ((err: Error) => void) | null = null;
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
      asrProvider: () => {
        createdAsrCount += 1;
        return makeAsr();
      },
      ttsProvider: {
        providerId: 'err-tts',
        async connect(turnId) {
          return {
            turnId,
            async pushTextDelta() {
              ttsErrorCb?.(new Error('TTS upstream reset'));
            },
            async finishText() {},
            async abort() {},
            onPcmChunk: () => () => {},
            onError: (cb) => {
              ttsErrorCb = cb;
              return () => {};
            },
          };
        },
      },
      llmClient: fakeLlm,
      budgetTracker: new VoiceBudgetTracker({ usageFilePath: path.join(tmpDir, 'b2.json') }),
    });

    const msgs: VoiceServerMessage[] = [];
    const h = coordinator.onConnect({
      sessionId: 'vs_err',
      replacedPrior: false,
      socket: {
        sendJson: (m) => msgs.push(m),
        sendBinary: () => {},
        close: () => {},
        isOpen: () => true,
      },
    });
    await h.onClientMessage?.({
      type: 'voice.utterance.start',
      turnId: 1,
    });
    await h.onClientMessage?.({
      type: 'voice.utterance.end',
      turnId: 1,
    });
    await coordinator.waitForIdle();
    expect(createdAsrCount).toBe(1);
    expect(startedAsrCount).toBe(1);
    expect(msgs.some((m) => m.type === 'voice.error' && m.code === 'TTS_STREAM_ERROR')).toBe(true);
  });

  it('OpenAiFastVoiceLlmClient includes thinking.type=disabled only on vision turns when visionDisableThinking=true', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const llm = new OpenAiFastVoiceLlmClient({
      textBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      textApiKey: 'text-k',
      textModel: 'qwen-turbo',
      visionBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      visionApiKey: 'vis-k',
      visionModel: 'glm-4.6v-flash',
      visionDisableThinking: true,
      fetchFn: (async (_url, init) => {
        capturedBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response('data: {"choices":[{"delta":{"content":"看到啦。"}}]}\n\ndata: [DONE]\n\n', {
          status: 200,
        });
      }) as typeof fetch,
    });

    const ac = new AbortController();
    await llm.streamTurn({
      systemPrompt: 'sys',
      history: [],
      userText: '纯文本测试',
      signal: ac.signal,
      onTextDelta: () => {},
    });
    await llm.streamTurn({
      systemPrompt: 'sys',
      history: [],
      userText: '看一眼桌面',
      visionJpegBase64: 'AQID',
      signal: ac.signal,
      onTextDelta: () => {},
    });

    expect(capturedBodies).toHaveLength(2);
    expect(capturedBodies[0]?.model).toBe('qwen-turbo');
    expect(capturedBodies[0]?.thinking).toBeUndefined();
    expect(capturedBodies[1]?.model).toBe('glm-4.6v-flash');
    expect(capturedBodies[1]?.thinking).toEqual({ type: 'disabled' });
  });

  it('FishAudioTtsStreamProvider passes s2.1-pro-free, bills 0 CNY for free model vs UTF-8 bytes for s2.1-pro, and handles 429/402 cleanly without key leaks', async () => {
    const seenHeaders: Array<Record<string, string> | undefined> = [];
    let attempt = 0;
    const fish = new FishAudioTtsStreamProvider({
      apiKey: 'secret-fish-key',
      model: 's2.1-pro-free',
      createSocket: (_url, init) => {
        attempt += 1;
        seenHeaders.push(init?.headers);
        const listeners = new Map<string, Array<(ev: unknown) => void>>();
        const sock = {
          readyState: 1,
          binaryType: 'arraybuffer',
          addEventListener(type: string, cb: (ev: unknown) => void) {
            const arr = listeners.get(type) ?? [];
            arr.push(cb);
            listeners.set(type, arr);
          },
          removeEventListener(type: string, cb: (ev: unknown) => void) {
            listeners.set(
              type,
              (listeners.get(type) ?? []).filter((fn) => fn !== cb),
            );
          },
          send() {},
          close() {},
        };
        setTimeout(() => {
          if (attempt === 1) {
            for (const cb of listeners.get('error') ?? []) {
              cb({ message: 'Unexpected server response: 429 Bearer secret-fish-key' });
            }
          } else {
            for (const cb of listeners.get('open') ?? []) cb({});
          }
        }, 5);
        return sock as unknown as ReturnType<
          typeof import('../voice/ws-proxy.js').createProxyAwareWebSocket
        >;
      },
    });
    const session = await fish.connect(1, { voiceId: 'ref_1' });
    expect(attempt).toBe(2);
    expect(seenHeaders[0]?.model).toBe('s2.1-pro-free');
    await session.abort();

    const fish402 = new FishAudioTtsStreamProvider({
      apiKey: 'secret-fish-key',
      model: 's2.1-pro',
      createSocket: () => {
        const listeners = new Map<string, Array<(ev: unknown) => void>>();
        const sock = {
          readyState: 1,
          addEventListener(type: string, cb: (ev: unknown) => void) {
            const arr = listeners.get(type) ?? [];
            arr.push(cb);
            listeners.set(type, arr);
          },
          removeEventListener(type: string, cb: (ev: unknown) => void) {
            listeners.set(
              type,
              (listeners.get(type) ?? []).filter((fn) => fn !== cb),
            );
          },
          send() {},
          close() {},
        };
        setTimeout(() => {
          for (const cb of listeners.get('error') ?? []) {
            cb({ message: 'HTTP 402 Payment Required Bearer secret-fish-key' });
          }
        }, 5);
        return sock as unknown as ReturnType<
          typeof import('../voice/ws-proxy.js').createProxyAwareWebSocket
        >;
      },
    });
    await expect(fish402.connect(2, { voiceId: 'ref_1' })).rejects.toThrow(
      /HTTP 402.*NEEKO_FISH_MODEL=s2\.1-pro/,
    );
    await fish402.connect(2, { voiceId: 'ref_1' }).catch((err: Error) => {
      expect(err.message).not.toContain('secret-fish-key');
    });

    const tracker = new VoiceBudgetTracker({
      usageFilePath: path.join(tmpDir, 'fish-budget.json'),
      monthlyBudgetCny: 50,
    });
    await tracker.init();
    tracker.recordTtsText('你好世界', 'fish', 's2.1-pro-free');
    expect(tracker.getSnapshot().dailyTtsChars).toBe(12);
    expect(tracker.getSnapshot().monthlyEstimatedCny).toBe(0);

    tracker.recordTtsText('你好世界', 'fish', 's2.1-pro');
    expect(tracker.getSnapshot().dailyTtsChars).toBe(24);
    expect(tracker.getSnapshot().monthlyEstimatedCny).toBeCloseTo(0.001296, 6);
  });

  it('GLM-4.6V-Flash auto-disables thinking, enforces single-flight, and degrades to text-only on 403/429 cooldown', async () => {
    const calls: Array<{ model: string; hasVision: boolean; thinking?: unknown }> = [];
    const logs: string[] = [];
    let releaseFirstVision!: () => void;
    const firstVisionGate = new Promise<void>((r) => {
      releaseFirstVision = r;
    });

    const llm = new OpenAiFastVoiceLlmClient({
      textBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      textApiKey: 'text-k',
      textModel: 'qwen-turbo',
      visionBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      visionApiKey: 'vis-k',
      visionModel: 'glm-4.6v-flash',
      visionCooldownMs: 30_000,
      onLog: (l) => logs.push(l),
      fetchFn: (async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as {
          model: string;
          thinking?: unknown;
          messages: Array<{ content: unknown }>;
        };
        const hasVision = Array.isArray(body.messages.at(-1)?.content);
        calls.push({ model: body.model, hasVision, thinking: body.thinking });

        if (hasVision && calls.length === 1) {
          await firstVisionGate;
          return new Response('data: {"choices":[{"delta":{"content":"看到啦。"}}]}\n\ndata: [DONE]\n\n', {
            status: 200,
          });
        }
        if (hasVision) {
          return new Response('AllocationQuota.FreeTierOnly', { status: 403 });
        }
        return new Response('data: {"choices":[{"delta":{"content":"纯文本兜底。"}}]}\n\ndata: [DONE]\n\n', {
          status: 200,
        });
      }) as typeof fetch,
    });

    const ac = new AbortController();
    const p1 = llm.streamTurn({
      systemPrompt: 'sys',
      history: [],
      userText: '看第一帧',
      visionJpegBase64: 'AQID',
      signal: ac.signal,
      onTextDelta: () => {},
    });
    const p2 = llm.streamTurn({
      systemPrompt: 'sys',
      history: [],
      userText: '看第二帧',
      visionJpegBase64: 'AQID',
      signal: ac.signal,
      onTextDelta: () => {},
    });
    releaseFirstVision();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.fullText).toBe('看到啦。');
    expect(r2.fullText).toBe('纯文本兜底。');
    expect(calls[0]).toEqual({
      model: 'glm-4.6v-flash',
      hasVision: true,
      thinking: { type: 'disabled' },
    });
    expect(calls[1]).toEqual({ model: 'qwen-turbo', hasVision: false, thinking: undefined });

    const r3 = await llm.streamTurn({
      systemPrompt: 'sys',
      history: [],
      userText: '看第三帧',
      visionJpegBase64: 'AQID',
      signal: ac.signal,
      onTextDelta: () => {},
    });
    expect(r3.fullText).toBe('纯文本兜底。');
    expect(logs.some((l) => l.includes('403') && l.includes('cooldown'))).toBe(true);

    const callsBefore4 = calls.length;
    const r4 = await llm.streamTurn({
      systemPrompt: 'sys',
      history: [],
      userText: '看第四帧',
      visionJpegBase64: 'AQID',
      signal: ac.signal,
      onTextDelta: () => {},
    });
    expect(r4.fullText).toBe('纯文本兜底。');
    expect(calls.length).toBe(callsBefore4 + 1);
    expect(calls.at(-1)?.hasVision).toBe(false);

    const sparkBodies: Array<Record<string, unknown>> = [];
    const sparkLlm = new OpenAiFastVoiceLlmClient({
      textBaseUrl: 'https://maas-api.cn-huabei-1.xf-yun.com/v2',
      textApiKey: 'sk',
      textModel: 'spark-x2.6-4b',
      fetchFn: (async (_url, init) => {
        sparkBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response('data: {"choices":[{"delta":{"content":"收到。"}}]}\n\ndata: [DONE]\n\n', {
          status: 200,
        });
      }) as typeof fetch,
    });
    await sparkLlm.streamTurn({
      systemPrompt: 'sys',
      history: [],
      userText: 'hi',
      signal: ac.signal,
      onTextDelta: () => {},
    });
    expect(sparkBodies[0]?.thinking).toEqual({ type: 'disabled' });
  });
});

const WS_OWNER_TOKEN = 'owner-secret-token-at-least-24-chars';

function createWsStubTransport(): BrainTransport {
  return {
    healthCheck: async () => true,
    getSnapshot: async () => {
      throw new Error('not needed');
    },
    enqueueEvent: async () => ({ inserted: true }),
    simulate: async () => ({ eventId: 'evt_1', inserted: true }),
    debugEmotion: async () => ({ ok: true }),
    debugDreaming: async () => ({ ok: true }),
  };
}

async function loginForCookie(baseUrl: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: WS_OWNER_TOKEN }),
  });
  expect(res.status).toBe(200);
  const setCookie = res.headers.get('set-cookie');
  expect(setCookie).toBeTruthy();
  return setCookie!.split(';')[0]!;
}

describe('Task 2 — Gateway /ws/voice seam, 4009 mutex takeover & ws-proxy redaction', () => {
  const servers: GatewayServer[] = [];
  const sockets: WebSocket[] = [];

  afterEach(async () => {
    for (const s of sockets) {
      try {
        s.terminate();
      } catch {
        // ignore
      }
    }
    sockets.length = 0;
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) await srv.stop();
    }
  });

  it('redacts sensitive headers and bearer secrets from diagnostic errors', () => {
    const redacted = redactAuthHeaders({
      Authorization: 'Bearer sk-super-secret-value',
      'x-api-key': 'ibsec_secret_123',
      'Content-Type': 'application/json',
    });
    expect(redacted).toEqual({
      Authorization: '[REDACTED]',
      'x-api-key': '[REDACTED]',
      'Content-Type': 'application/json',
    });

    const sanitized = sanitizeDiagnosticError(
      new Error('Handshake failed Authorization: Bearer sk-abc123456 x-api-key=secret_xyz'),
    );
    expect(sanitized).not.toContain('sk-abc123456');
    expect(sanitized).not.toContain('secret_xyz');
    expect(sanitized).toContain('[REDACTED]');
  });

  it('passes EnvHttpProxyAgent dispatcher to undici WebSocket when HTTPS_PROXY is set', () => {
    const ctorSpy = vi.fn().mockImplementation((url: string, init: unknown) => ({ url, init }));
    createProxyAwareWebSocket('wss://dashscope.aliyuncs.com/api-ws/v1/inference', {
      headers: { Authorization: 'Bearer ibsec_123' },
      env: { HTTPS_PROXY: 'http://127.0.0.1:8888' },
      WebSocketImpl: ctorSpy as unknown as typeof import('undici').WebSocket,
    });
    expect(ctorSpy).toHaveBeenCalledTimes(1);
    const [, initArg] = ctorSpy.mock.calls[0] as [string, { dispatcher?: unknown; headers?: unknown }];
    expect(initArg.dispatcher).toBeDefined();
    expect(initArg.headers).toEqual({ Authorization: 'Bearer ibsec_123' });

    const directSpy = vi.fn().mockImplementation((url: string, init: unknown) => ({ url, init }));
    createProxyAwareWebSocket('wss://dashscope.aliyuncs.com/api-ws/v1/inference', {
      env: {},
      WebSocketImpl: directSpy as unknown as typeof import('undici').WebSocket,
    });
    const [, directInit] = directSpy.mock.calls[0] as [string, { dispatcher?: unknown }];
    expect(directInit.dispatcher).toBeUndefined();
  });

  it('rejects unauthenticated (401) and cross-origin (403) /ws/voice upgrades', async () => {
    const ownerAuth = new OwnerAuthManager({
      nodeEnv: 'production',
      ownerAccessToken: WS_OWNER_TOKEN,
      publicOrigin: 'https://neeko.example.com',
    });
    const server = new GatewayServer({
      brainTransport: createWsStubTransport(),
      internalToken: 'internal-test-token',
      port: 0,
      ownerAuth,
    });
    servers.push(server);
    const started = await server.start();

    const unauthStatus = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`${started.wsUrl}/ws/voice`);
      sockets.push(ws);
      ws.once('unexpected-response', (_req, res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      ws.once('open', () => reject(new Error('Should not open without cookie')));
      ws.once('error', () => {});
    });
    expect(unauthStatus).toBe(401);

    const cookie = await loginForCookie(started.url);
    const badOriginStatus = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`${started.wsUrl}/ws/voice`, {
        headers: {
          Cookie: cookie,
          Origin: 'https://evil.attacker.example',
        },
      });
      sockets.push(ws);
      ws.once('unexpected-response', (_req, res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      ws.once('open', () => reject(new Error('Should not open from cross-origin')));
      ws.once('error', () => {});
    });
    expect(badOriginStatus).toBe(403);
  });

  it('grants lock immediately to new connection, closes prior with 4009 without blocking on slow cleanup, and forwards binary/ping frames', async () => {
    const ownerAuth = new OwnerAuthManager({
      nodeEnv: 'production',
      ownerAccessToken: WS_OWNER_TOKEN,
      publicOrigin: 'https://neeko.example.com',
    });

    let resolveSlowCleanup!: () => void;
    const slowCleanupPromise = new Promise<void>((resolve) => {
      resolveSlowCleanup = resolve;
    });
    const events: string[] = [];
    const receivedFrames: Array<{ sessionId: string; turnId: number; bytes: number }> = [];

    const voiceHandler: VoiceWsSessionFactory = {
      onConnect(ctx) {
        events.push(`connect:${ctx.sessionId}:replaced=${ctx.replacedPrior}`);
        return {
          onClientMessage(msg) {
            events.push(`msg:${ctx.sessionId}:${msg.type}`);
          },
          onBinaryFrame(frame) {
            if (frame.frameType === 0x01) {
              receivedFrames.push({
                sessionId: ctx.sessionId,
                turnId: frame.turnId,
                bytes: frame.pcmBytes.byteLength,
              });
            }
          },
          async onClose(reason) {
            events.push(`close_start:${ctx.sessionId}:${reason}`);
            if (reason === 'replaced') {
              await slowCleanupPromise;
            }
            events.push(`close_done:${ctx.sessionId}:${reason}`);
          },
        };
      },
    };

    const server = new GatewayServer({
      brainTransport: createWsStubTransport(),
      internalToken: 'internal-test-token',
      port: 0,
      ownerAuth,
      voiceHandler,
    });
    servers.push(server);
    const started = await server.start();
    const cookie = await loginForCookie(started.url);

    const ws1 = new WebSocket(`${started.wsUrl}/ws/voice`, {
      headers: { Cookie: cookie, Origin: 'https://neeko.example.com' },
    });
    sockets.push(ws1);
    await new Promise<void>((resolve, reject) => {
      ws1.once('open', () => resolve());
      ws1.once('error', reject);
    });

    const ws1Closed = new Promise<{ code: number; reason: string }>((resolve) => {
      ws1.once('close', (code, reasonBuf) => {
        resolve({ code, reason: reasonBuf.toString('utf8') });
      });
    });

    const ws2 = new WebSocket(`${started.wsUrl}/ws/voice`, {
      headers: { Cookie: cookie, Origin: 'https://neeko.example.com' },
    });
    sockets.push(ws2);
    await new Promise<void>((resolve, reject) => {
      ws2.once('open', () => resolve());
      ws2.once('error', reject);
    });

    const closedInfo = await ws1Closed;
    expect(closedInfo.code).toBe(VOICE_CLOSE_CODE_REPLACED);

    const pongReceived = new Promise<number>((resolve) => {
      ws2.on('message', (data, isBinary) => {
        if (!isBinary) {
          const parsed = JSON.parse(data.toString()) as { type: string; clientTimeMs?: number };
          if (parsed.type === 'voice.pong') {
            resolve(parsed.clientTimeMs ?? -1);
          }
        }
      });
    });

    ws2.send(JSON.stringify({ type: 'voice.ping', clientTimeMs: 12345 }));
    expect(await pongReceived).toBe(12345);

    ws2.send(
      JSON.stringify({
        type: 'voice.hello',
        protocolVersion: PROTOCOL_VERSION,
        clientSampleRateHz: 48_000,
      }),
    );
    ws2.send(encodeVoiceAudioUpFrame(1, new Uint8Array([1, 2, 3, 4])));

    await new Promise((r) => setTimeout(r, 40));
    expect(receivedFrames).toHaveLength(1);
    expect(receivedFrames[0]?.turnId).toBe(1);
    expect(receivedFrames[0]?.bytes).toBe(4);
    expect(events.some((e) => e.startsWith('close_done:'))).toBe(false);

    resolveSlowCleanup();
    await new Promise((r) => setTimeout(r, 30));
    expect(events.some((e) => e.endsWith(':replaced') && e.startsWith('close_done:'))).toBe(true);
  });
});
