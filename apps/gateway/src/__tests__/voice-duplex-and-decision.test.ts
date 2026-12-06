import {
  createFixedClock,
  encodeVoiceAudioUpFrame,
  PROTOCOL_VERSION,
  VOICE_BINARY_FRAME_TYPES,
  type AsrStreamProvider,
  type AsrStreamSession,
  type FastDecisionInput,
  type FastDecisionProvider,
  type TtsStreamProvider,
  type TtsStreamSession,
  type VoiceServerMessage,
} from '@neeko/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrainTransport } from '../brain-transport.js';
import { VoiceBudgetTracker } from '../voice/budget-tracker.js';
import {
  createFastDecisionProviderFromEnv,
  DeterministicFastDecisionFallback,
  HttpFastDecisionProvider,
  QwenAudioJevProvider,
} from '../voice/fast-decision-provider.js';
import type { FastVoiceLlmClient, VoiceTurnStreamResult } from '../voice/fast-voice-llm.js';
import { FillerRouter, type VoiceFillerEntry } from '../voice/filler-router.js';
import {
  getCalibratedSpeechRateCps,
  VoiceSessionCoordinator,
  type VoiceTurnLatencyMetrics,
} from '../voice/voice-coordinator.js';
import type { VoiceSocketSender } from '../voice/voice-ws-server.js';

const SAMPLE_FILLERS: VoiceFillerEntry[] = [
  {
    id: 'confirm_01',
    category: 'confirm',
    text: '好嘞，我马上看看……',
    durationMs: 950,
    mood: 'happy',
    vfx: null,
    outfitFilter: null,
    audioUrl: '/audio/fillers/confirm_01.pcm',
    byteLength: 45_600,
  },
  {
    id: 'curious_01',
    category: 'curious',
    text: '诶？让我想想哦……',
    durationMs: 900,
    mood: 'neutral',
    vfx: 'vfx_question',
    outfitFilter: null,
    audioUrl: '/audio/fillers/curious_01.pcm',
    byteLength: 43_200,
  },
];

function createStubTransport(): BrainTransport {
  return {
    healthCheck: async () => true,
    getSnapshot: async () => {
      throw new Error('unused');
    },
    enqueueEvent: async () => ({ inserted: true }),
    simulate: async () => ({ eventId: 'e1', inserted: true }),
    debugEmotion: async () => ({}),
    debugDreaming: async () => ({}),
  };
}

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

function createControllableAsr() {
  const sessions = new Map<
    number,
    {
      pcmCount: number;
      partialCbs: Array<(t: string) => void>;
      resolveFinish?: (text: string) => void;
    }
  >();

  const provider: AsrStreamProvider = {
    providerId: 'controllable-asr',
    async startUtterance(turnId) {
      const partialCbs: Array<(t: string) => void> = [];
      const rec = { pcmCount: 0, partialCbs } as {
        pcmCount: number;
        partialCbs: Array<(t: string) => void>;
        resolveFinish?: (text: string) => void;
      };
      sessions.set(turnId, rec);

      const session: AsrStreamSession = {
        turnId,
        async pushPcm() {
          rec.pcmCount += 1;
        },
        finishUtterance() {
          return new Promise<string>((resolve) => {
            rec.resolveFinish = resolve;
          });
        },
        async abort() {
          rec.resolveFinish?.('');
          sessions.delete(turnId);
        },
        onPartial(cb) {
          partialCbs.push(cb);
          return () => {};
        },
        onFinal: () => () => {},
        onError: () => () => {},
      };
      return session;
    },
  };

  return {
    provider,
    emitPartial(turnId: number, text: string) {
      const rec = sessions.get(turnId);
      if (!rec) return;
      for (const cb of rec.partialCbs) cb(text);
    },
    resolveUtterance(turnId: number, text: string) {
      const rec = sessions.get(turnId);
      rec?.resolveFinish?.(text);
      sessions.delete(turnId);
    },
    getPcmCount(turnId: number) {
      return sessions.get(turnId)?.pcmCount ?? 0;
    },
  };
}

describe('Phase 3 — FastDecisionProvider (Jev HTTP + Deterministic Fallback)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('DeterministicFastDecisionFallback distinguishes backchannels, explicit barge-ins, and short noise', async () => {
    const fallback = new DeterministicFastDecisionFallback();
    const base: FastDecisionInput = {
      sessionId: 'vs_1',
      inputTurnId: 2,
      activeOutputTurnId: 1,
      transcript: '',
      isFinal: true,
      assistantBusy: true,
      playedMs: 420,
    };

    for (const phrase of ['嗯嗯', '对', '哈哈', '继续', '好的', 'ok']) {
      const res = await fallback.decide({ ...base, transcript: phrase });
      expect(res.turnAction).toBe('backchannel_only');
      expect(res.escalateToSlowBrain).toBe(false);
      expect(res.source).toBe('fallback');
    }

    for (const phrase of ['等等', '停', '不对', '换一个', '等一下别说了']) {
      const res = await fallback.decide({ ...base, transcript: phrase });
      expect(res.turnAction).toBe('interrupt_and_reply');
      expect(res.escalateToSlowBrain).toBe(true);
      expect(res.source).toBe('fallback');
    }

    for (const noise of ['', '...', '呃']) {
      const res = await fallback.decide({ ...base, transcript: noise });
      expect(res.turnAction).toBe('ignore_noise');
      expect(res.escalateToSlowBrain).toBe(false);
    }
  });

  it('HttpFastDecisionProvider supports Jev + OpenAI JSON endpoints and falls back cleanly on 220ms timeout', async () => {
    const jevProvider = new HttpFastDecisionProvider({
      endpointUrl: 'https://jev.local/v1/turn-decide',
      apiKey: 'secret-token',
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            turnAction: 'backchannel_only',
            fastReaction: { immediateMood: 'happy', gazeShift: 'camera' },
            escalateToSlowBrain: false,
            confidence: 0.94,
          }),
          { status: 200 },
        )) as typeof fetch,
    });

    const jevRes = await jevProvider.decide({
      sessionId: 'vs_jev',
      inputTurnId: 1,
      activeOutputTurnId: 1,
      transcript: '嗯嗯我在听',
      isFinal: true,
      assistantBusy: true,
      playedMs: 200,
    });
    expect(jevRes.turnAction).toBe('backchannel_only');
    expect(jevRes.source).toBe('remote');
    expect(jevRes.fastReaction?.immediateMood).toBe('happy');

    const openaiProvider = new HttpFastDecisionProvider({
      endpointUrl: 'https://llm.local/v1/chat/completions',
      apiKey: 'sk-test',
      model: 'gpt-4o-mini',
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    turnAction: 'interrupt_and_reply',
                    fastReaction: { immediateMood: 'surprised' },
                    escalateToSlowBrain: true,
                    confidence: 0.91,
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        )) as typeof fetch,
    });

    const oaiRes = await openaiProvider.decide({
      sessionId: 'vs_oai',
      inputTurnId: 2,
      activeOutputTurnId: 1,
      transcript: '等一下不对',
      isFinal: true,
      assistantBusy: true,
      playedMs: 350,
    });
    expect(oaiRes.turnAction).toBe('interrupt_and_reply');
    expect(oaiRes.source).toBe('remote');

    // Slow remote endpoint must abort at 220ms and fall back deterministically
    vi.useFakeTimers();
    const slowProvider = new HttpFastDecisionProvider({
      endpointUrl: 'https://jev.local/v1/slow',
      timeoutMs: 220,
      fetchFn: ((_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('TimeoutError', 'TimeoutError')),
            { once: true },
          );
        })) as typeof fetch,
    });

    const decidePromise = slowProvider.decide({
      sessionId: 'vs_timeout',
      inputTurnId: 3,
      activeOutputTurnId: 1,
      transcript: '等等换一个话题',
      isFinal: true,
      assistantBusy: true,
      playedMs: 500,
    });
    await vi.advanceTimersByTimeAsync(225);
    const timeoutRes = await decidePromise;
    expect(timeoutRes.source).toBe('fallback');
    expect(timeoutRes.turnAction).toBe('interrupt_and_reply');
    expect(timeoutRes.escalateToSlowBrain).toBe(true);
  });
});

describe('Phase 3 — VoiceSessionCoordinator Full-Duplex, 250ms Adaptive Filler Gate & Calibrated Drift', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('decouples uplink from downlink: backchannels preserve active TTS with priority-1 micro-ack, while barge-ins abort cleanly', async () => {
    const clock = createFixedClock('2026-12-01T10:00:00.000Z');
    const asr = createControllableAsr();
    const abortedTtsTurns: number[] = [];
    const startedLlmTurns: string[] = [];

    let releaseTurn1!: () => void;
    const turn1Gate = new Promise<void>((r) => {
      releaseTurn1 = r;
    });
    let llmCallIdx = 0;

    const tts: TtsStreamProvider = {
      providerId: 'duplex-tts',
      async connect(turnId) {
        const chunkCbs: Array<(pcm: Uint8Array, seq: number) => void> = [];
        let seq = 0;
        const sess: TtsStreamSession = {
          turnId,
          async pushTextDelta(text) {
            for (const cb of chunkCbs) cb(new Uint8Array(Math.max(4800, text.length * 1200)), seq++);
          },
          async finishText() {},
          async abort() {
            abortedTtsTurns.push(turnId);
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

    const llm: FastVoiceLlmClient = {
      async streamTurn({ userText, onTextDelta, signal }): Promise<VoiceTurnStreamResult> {
        llmCallIdx += 1;
        startedLlmTurns.push(userText);
        if (llmCallIdx === 1) {
          onTextDelta('第一段先开始说了。');
          await Promise.race([
            turn1Gate,
            new Promise<void>((resolve) => {
              if (signal.aborted) resolve();
              else signal.addEventListener('abort', () => resolve(), { once: true });
            }),
          ]);
          if (signal.aborted) {
            return { fullText: '第一段先开始说了。', toolDispatchRequests: [] };
          }
          onTextDelta('然后顺畅讲完收尾。');
          return { fullText: '第一段先开始说了。然后顺畅讲完收尾。', toolDispatchRequests: [] };
        }
        onTextDelta('好嘞，已切换到新话题。');
        return { fullText: '好嘞，已切换到新话题。', toolDispatchRequests: [] };
      },
      async summarizeCall() {
        return { summaryText: 'ok', todos: [] };
      },
    };

    const coordinator = new VoiceSessionCoordinator({
      brainTransport: createStubTransport(),
      asrProvider: asr.provider,
      ttsProvider: tts,
      llmClient: llm,
      budgetTracker: new VoiceBudgetTracker({ clock }),
      fillerRouter: new FillerRouter({ entries: SAMPLE_FILLERS }),
      fillerDelayGateMs: 250,
      clock,
    });

    const { sender, jsonMessages, binaryFrames } = createFakeSender();
    const handle = coordinator.onConnect({
      sessionId: 'vs_duplex',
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

    // Turn 1: utterance.end returns non-blockingly as soon as ASR resolves!
    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 1 });
    const end1P = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
    asr.resolveUtterance(1, '给我讲一下最近部署情况');
    await end1P;
    await new Promise((r) => setTimeout(r, 15));

    expect(startedLlmTurns).toEqual(['给我讲一下最近部署情况']);
    expect(binaryFrames.some((f) => f[0] === VOICE_BINARY_FRAME_TYPES.audioDown)).toBe(true);

    // While Turn 1 TTS is STILL streaming (`assistantBusy === true`), Uplink receives Turn 2 ("嗯嗯" backchannel)
    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 2 });
    await handle.onBinaryFrame?.({
      frameType: 0x01,
      turnId: 2,
      pcmBytes: encodeVoiceAudioUpFrame(2, new Uint8Array(320)).subarray(5),
    });
    expect(asr.getPcmCount(2)).toBe(1);
    asr.emitPartial(2, '嗯嗯');
    await new Promise((r) => setTimeout(r, 10));

    const end2P = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 2 });
    asr.resolveUtterance(2, '嗯嗯');
    await end2P;

    // Backchannel must NOT abort Turn 1 TTS, and must emit a priority-1 smile/nod micro-ack
    expect(abortedTtsTurns).toHaveLength(0);
    expect(jsonMessages.some((m) => m.type === 'voice.turn_aborted')).toBe(false);
    expect(
      jsonMessages.some(
        (m) =>
          m.type === 'voice.assistant.directive' &&
          m.turnId === 1 &&
          m.priority === 1 &&
          m.directive.quietListen === true,
      ),
    ).toBe(true);

    // Let Turn 1 finish cleanly
    releaseTurn1();
    await coordinator.waitForIdle();
    expect(
      jsonMessages.some((m) => m.type === 'voice.assistant.turn_end' && m.turnId === 1),
    ).toBe(true);

    // Now test explicit barge-in while Turn 2 (outputTurnId=2) is streaming
    llmCallIdx = 0; // reset gate to hold outputTurnId=2 open
    let releaseHold!: () => void;
    const holdPromise = new Promise<void>((r) => {
      releaseHold = r;
    });
    const origStream = llm.streamTurn;
    llm.streamTurn = async (input) => {
      if (input.userText === '继续详细讲') {
        startedLlmTurns.push(input.userText);
        input.onTextDelta('好的我展开说说。');
        await Promise.race([
          holdPromise,
          new Promise<void>((resolve) => {
            if (input.signal.aborted) resolve();
            else input.signal.addEventListener('abort', () => resolve(), { once: true });
          }),
        ]);
        return { fullText: '好的我展开说说。', toolDispatchRequests: [] };
      }
      return origStream(input);
    };

    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 3 });
    const end3P = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 3 });
    asr.resolveUtterance(3, '继续详细讲');
    await end3P;
    await new Promise((r) => setTimeout(r, 15));

    // User interrupts with "等等换一个" -> FastDecisionProvider aborts active TTS and starts Turn 4 immediately
    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 4 });
    const end4P = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 4 });
    asr.resolveUtterance(4, '等等换一个');
    await end4P;
    await coordinator.waitForIdle();
    releaseHold();

    expect(abortedTtsTurns).toContain(2);
    expect(
      jsonMessages.some(
        (m) => m.type === 'voice.turn_aborted' && m.turnId === 2 && m.reason === 'barge_in',
      ),
    ).toBe(true);
    expect(startedLlmTurns).toContain('等等换一个');
    expect(
      jsonMessages.some((m) => m.type === 'voice.assistant.turn_end' && m.turnId === 4),
    ).toBe(true);
  });

  it('queues yield_and_listen overlap near turn end without aborting active turn or blocking inbound frames', async () => {
    const clock = createFixedClock('2026-12-01T10:00:00.000Z');
    const asr = createControllableAsr();
    let releaseTurn1!: () => void;
    const turn1Hold = new Promise<void>((r) => {
      releaseTurn1 = r;
    });
    const completedOrder: number[] = [];

    const decisionProvider: FastDecisionProvider = {
      providerId: 'overlap-yield-test',
      async decide(input) {
        if (input.assistantBusy && input.isFinal) {
          return {
            turnAction: 'yield_and_listen',
            escalateToSlowBrain: true,
            confidence: 0.9,
            latencyMs: 5,
            source: 'remote',
          };
        }
        return {
          turnAction: 'interrupt_and_reply',
          escalateToSlowBrain: true,
          confidence: 0.9,
          latencyMs: 5,
          source: 'remote',
        };
      },
    };

    const coordinator = new VoiceSessionCoordinator({
      brainTransport: createStubTransport(),
      asrProvider: asr.provider,
      ttsProvider: {
        providerId: 'fake-tts',
        async connect(turnId) {
          return {
            turnId,
            async pushTextDelta() {},
            async finishText() {
              completedOrder.push(turnId);
            },
            async abort() {},
            onPcmChunk: () => () => {},
            onError: () => () => {},
          };
        },
      },
      llmClient: {
        async streamTurn({ userText, onTextDelta }) {
          if (userText === '第一轮快说完了') {
            onTextDelta('马上说完啦。');
            await turn1Hold;
            return { fullText: '马上说完啦。', toolDispatchRequests: [] };
          }
          onTextDelta('收到你的下一句。');
          return { fullText: '收到你的下一句。', toolDispatchRequests: [] };
        },
        async summarizeCall() {
          return { summaryText: 'ok', todos: [] };
        },
      },
      budgetTracker: new VoiceBudgetTracker({ clock }),
      fastDecisionProvider: decisionProvider,
      fillerDelayGateMs: 0,
      clock,
    });

    const { sender, jsonMessages } = createFakeSender();
    const handle = coordinator.onConnect({
      sessionId: 'vs_overlap',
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
    asr.resolveUtterance(1, '第一轮快说完了');
    await end1;

    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 2 });
    const end2 = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 2 });
    asr.resolveUtterance(2, '顺便再问一个问题');
    await end2;

    // Neither aborted while turn 1 is still draining
    expect(jsonMessages.some((m) => m.type === 'voice.turn_aborted')).toBe(false);

    releaseTurn1();
    await coordinator.waitForIdle();

    expect(completedOrder).toEqual([1, 2]);
    expect(
      jsonMessages.some((m) => m.type === 'voice.assistant.turn_end' && m.turnId === 1),
    ).toBe(true);
    expect(
      jsonMessages.some((m) => m.type === 'voice.assistant.turn_end' && m.turnId === 2),
    ).toBe(true);
  });

  it('250ms Adaptive Filler Delay Gate cancels spoken filler on fast TTS (<250ms) and emits it on slow TTS (>250ms)', async () => {
    vi.useFakeTimers();
    const clock = createFixedClock('2026-12-01T10:00:00.000Z');
    const asr = createControllableAsr();
    let ttsDelayMs = 100;

    const coordinator = new VoiceSessionCoordinator({
      brainTransport: createStubTransport(),
      asrProvider: asr.provider,
      ttsProvider: {
        providerId: 'timed-tts',
        async connect(turnId) {
          const chunkCbs: Array<(pcm: Uint8Array, seq: number) => void> = [];
          return {
            turnId,
            async pushTextDelta() {
              await new Promise((r) => setTimeout(r, ttsDelayMs));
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
      },
      llmClient: {
        async streamTurn({ onTextDelta }) {
          onTextDelta('我马上帮你看一眼！');
          return { fullText: '我马上帮你看一眼！', toolDispatchRequests: [] };
        },
        async summarizeCall() {
          return { summaryText: 'ok', todos: [] };
        },
      },
      budgetTracker: new VoiceBudgetTracker({ clock }),
      fillerRouter: new FillerRouter({ entries: SAMPLE_FILLERS }),
      fillerDelayGateMs: 250,
      clock,
    });

    const { sender, jsonMessages } = createFakeSender();
    const handle = coordinator.onConnect({
      sessionId: 'vs_gate',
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

    // Turn 1: Fast TTS (100ms < 250ms) -> immediate t=0 listening cue, ZERO spoken filler
    ttsDelayMs = 100;
    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 1 });
    const end1 = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
    asr.resolveUtterance(1, '帮我查一下这个仓库的状态');
    await end1;

    // t=0 listening cue emitted right away, no spoken filler yet
    expect(
      jsonMessages.some(
        (m) => m.type === 'voice.assistant.directive' && m.turnId === 1 && m.source === 'filler',
      ),
    ).toBe(true);
    expect(
      jsonMessages.some((m) => m.type === 'voice.assistant.filler' && m.turnId === 1),
    ).toBe(false);

    await vi.advanceTimersByTimeAsync(350);
    await coordinator.waitForIdle();
    expect(
      jsonMessages.some((m) => m.type === 'voice.assistant.filler' && m.turnId === 1),
    ).toBe(false);

    // Turn 2: Slow TTS (400ms > 250ms) -> spoken filler fires at 250ms
    ttsDelayMs = 400;
    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 2 });
    const end2 = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 2 });
    asr.resolveUtterance(2, '帮我查一下今天的日程安排');
    await end2;

    await vi.advanceTimersByTimeAsync(200);
    expect(
      jsonMessages.some((m) => m.type === 'voice.assistant.filler' && m.turnId === 2),
    ).toBe(false);

    await vi.advanceTimersByTimeAsync(60); // 260ms > 250ms, still before 400ms TTS
    expect(
      jsonMessages.some((m) => m.type === 'voice.assistant.filler' && m.turnId === 2),
    ).toBe(true);

    await vi.advanceTimersByTimeAsync(200);
    await coordinator.waitForIdle();
    expect(
      jsonMessages.some((m) => m.type === 'voice.assistant.turn_end' && m.turnId === 2),
    ).toBe(true);
  });

  it('uses vendor-calibrated speech rates and records segmentStartDriftMs telemetry', async () => {
    expect(getCalibratedSpeechRateCps('fish')).toBeGreaterThan(
      getCalibratedSpeechRateCps('minimax'),
    );
    expect(getCalibratedSpeechRateCps('unknown')).toBe(getCalibratedSpeechRateCps(undefined));
    expect(getCalibratedSpeechRateCps('toString')).toBe(getCalibratedSpeechRateCps(undefined));
    expect(getCalibratedSpeechRateCps('constructor')).toBe(getCalibratedSpeechRateCps(undefined));

    const clock = createFixedClock('2026-12-01T10:00:00.000Z');
    const asr = createControllableAsr();
    const metricsList: VoiceTurnLatencyMetrics[] = [];

    const coordinator = new VoiceSessionCoordinator({
      brainTransport: createStubTransport(),
      asrProvider: asr.provider,
      ttsVendor: 'fish',
      ttsProvider: {
        providerId: 'fish-mock',
        async connect(turnId) {
          const cbs: Array<(pcm: Uint8Array, seq: number) => void> = [];
          let seq = 0;
          return {
            turnId,
            async pushTextDelta() {
              // Emit 1.0s of 24kHz PCM (48_000 bytes) per sentence
              for (const cb of cbs) cb(new Uint8Array(48_000), seq++);
            },
            async finishText() {},
            async abort() {},
            onPcmChunk(cb) {
              cbs.push(cb);
              return () => {};
            },
            onError: () => () => {},
          };
        },
      },
      llmClient: {
        async streamTurn({ onTextDelta }) {
          onTextDelta('第一句短一些。第二句紧接着播出来。');
          return { fullText: '第一句短一些。第二句紧接着播出来。', toolDispatchRequests: [] };
        },
        async summarizeCall() {
          return { summaryText: 'ok', todos: [] };
        },
      },
      budgetTracker: new VoiceBudgetTracker({ clock }),
      fillerDelayGateMs: 0,
      onTurnLatencyMetrics: (m) => metricsList.push(m),
      clock,
    });

    const { sender, jsonMessages } = createFakeSender();
    const handle = coordinator.onConnect({
      sessionId: 'vs_drift',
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
    asr.resolveUtterance(1, '测试语速校准');
    await endP;
    await coordinator.waitForIdle();

    const boundaries = jsonMessages.filter(
      (m): m is Extract<VoiceServerMessage, { type: 'voice.assistant.segment_boundary' }> =>
        m.type === 'voice.assistant.segment_boundary',
    );
    expect(boundaries.length).toBeGreaterThanOrEqual(2);
    const fishEst1 = Math.round((7 / getCalibratedSpeechRateCps('fish')) * 1000);
    expect(boundaries[1]!.estStartMs).toBe(fishEst1);

    expect(metricsList).toHaveLength(1);
    expect(metricsList[0]!.segmentStartDriftMs).toBeTypeOf('number');
  });

  it('QwenAudioJevProvider maps CHOICE/NOUL/SCORE readouts and receives capped 480ms 16kHz rolling audio from coordinator', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const jevProvider = new QwenAudioJevProvider({
      endpointUrl: 'https://colab-jev.local/decide',
      variant: 'qwen-audio-3.1-jev-tiny',
      fetchFn: (async (_url: unknown, init?: RequestInit) => {
        capturedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        return new Response(
          JSON.stringify({
            choice: 'backchannel',
            probabilities: { backchannel: 0.91, barge_in: 0.06, noise: 0.03 },
            noulSpeechPresent: 0.94,
            fatigueScore: 4.1,
          }),
          { status: 200 },
        );
      }) as typeof fetch,
    });

    const direct = await jevProvider.decide({
      sessionId: 'vs_jev_audio',
      inputTurnId: 1,
      activeOutputTurnId: 1,
      transcript: '还好吧',
      isFinal: true,
      assistantBusy: true,
      playedMs: 420,
      audioClip16kPcmBase64: Buffer.alloc(640, 1).toString('base64'),
      audioSampleRateHz: 16_000,
    });
    expect(direct.source).toBe('remote');
    expect(direct.turnAction).toBe('backchannel_only');
    expect(direct.confidence).toBeCloseTo(0.91, 2);
    expect(direct.fastReaction?.immediateMood).toBe('sad');
    expect(direct.fastReaction?.foleyCategory).toBe('backchannel_empathy');

    // Noise gate via Noul speech-presence probability
    const noiseJev = new QwenAudioJevProvider({
      endpointUrl: 'https://colab-jev.local/decide',
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            choice: 'barge_in',
            noulSpeechPresent: 0.12,
          }),
          { status: 200 },
        )) as typeof fetch,
    });
    const noiseRes = await noiseJev.decide({
      sessionId: 'vs_jev_noise',
      inputTurnId: 2,
      activeOutputTurnId: 1,
      transcript: '啊',
      isFinal: true,
      assistantBusy: true,
      playedMs: 120,
    });
    expect(noiseRes.turnAction).toBe('ignore_noise');

    // Coordinator attaches capped <= 15_360-byte (480ms @ 16kHz) PCM window to acceptsAudioWindow providers
    const clock = createFixedClock('2026-12-01T10:15:00.000Z');
    const asr = createControllableAsr();
    const coordinator = new VoiceSessionCoordinator({
      brainTransport: createStubTransport(),
      asrProvider: asr.provider,
      ttsProvider: {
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
      },
      llmClient: {
        async streamTurn({ onTextDelta }) {
          onTextDelta?.('收到啦。');
          return { fullText: '收到啦。', toolDispatchRequests: [] };
        },
        async summarizeCall() {
          return { summaryText: 'ok', todos: [] };
        },
      },
      budgetTracker: new VoiceBudgetTracker({ clock }),
      fastDecisionProvider: jevProvider,
      fillerDelayGateMs: 0,
      clock,
    });

    const { sender } = createFakeSender();
    const handle = coordinator.onConnect({
      sessionId: 'vs_jev_coord',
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
    // Push 20_000 bytes (> 15_360 cap) across two frames
    await handle.onBinaryFrame?.({
      frameType: VOICE_BINARY_FRAME_TYPES.audioUp,
      turnId: 1,
      pcmBytes: new Uint8Array(10_000).fill(3),
    });
    await handle.onBinaryFrame?.({
      frameType: VOICE_BINARY_FRAME_TYPES.audioUp,
      turnId: 1,
      pcmBytes: new Uint8Array(10_000).fill(7),
    });

    const endP = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
    asr.resolveUtterance(1, '帮我看下日志');
    await endP;
    await coordinator.waitForIdle();

    const coordCall = capturedBodies[capturedBodies.length - 1]!;
    expect(typeof coordCall.audio_base64).toBe('string');
    const decoded = Buffer.from(coordCall.audio_base64 as string, 'base64');
    expect(decoded.byteLength).toBe(15_360);
    // Tail bytes belong to the second frame (filled with 7)
    expect(decoded[decoded.byteLength - 1]).toBe(7);
  });

  it('HttpFastDecisionProvider auto-downgrades unsupported response_format and logs fallback diagnostics', async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    const logs: string[] = [];
    let callIdx = 0;

    const provider = new HttpFastDecisionProvider({
      endpointUrl: 'https://compat.local/v1/chat/completions',
      model: 'custom-fast',
      onLog: (line) => logs.push(line),
      fetchFn: (async (_url: unknown, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        sentBodies.push(body);
        const idx = callIdx++;
        if (idx === 0) {
          return new Response(
            JSON.stringify({ error: { message: 'response_format json_object is not supported' } }),
            { status: 400 },
          );
        }
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    turnAction: 'backchannel_only',
                    escalateToSlowBrain: false,
                    confidence: 0.9,
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        );
      }) as typeof fetch,
    });

    const sampleInput: FastDecisionInput = {
      sessionId: 'vs_compat',
      inputTurnId: 1,
      activeOutputTurnId: 1,
      transcript: '嗯嗯',
      isFinal: true,
      assistantBusy: true,
      playedMs: 300,
    };

    const first = await provider.decide(sampleInput);
    expect(first.source).toBe('remote');
    expect(first.turnAction).toBe('backchannel_only');
    expect(sentBodies).toHaveLength(2);
    expect(sentBodies[0]!.response_format).toEqual({ type: 'json_object' });
    expect(sentBodies[1]!.response_format).toBeUndefined();
    expect(logs.some((l) => l.includes('downgrading'))).toBe(true);

    // Subsequent call remembers supportsJsonObject = false without wasting a 400 round-trip
    const second = await provider.decide(sampleInput);
    expect(second.source).toBe('remote');
    expect(sentBodies).toHaveLength(3);
    expect(sentBodies[2]!.response_format).toBeUndefined();
  });

  it('createFastDecisionProviderFromEnv wires fallback, HttpFastDecisionProvider, and QwenAudioJevProvider from env', () => {
    const defaultProvider = createFastDecisionProviderFromEnv({});
    expect(defaultProvider.providerId).toBe('deterministic-fallback');

    const httpProvider = createFastDecisionProviderFromEnv({
      NEEKO_FAST_DECISION_URL: 'https://llm.local/v1/chat/completions',
      NEEKO_FAST_DECISION_MODEL: 'qwen-turbo',
      NEEKO_FAST_DECISION_JSON_MODE: 'prompt_only',
    });
    expect(httpProvider.providerId).toBe('http-fast-decision');

    const jevProvider = createFastDecisionProviderFromEnv({
      NEEKO_FAST_DECISION_PROVIDER: 'qwen-audio-jev',
      NEEKO_FAST_DECISION_URL: 'https://jev.local/decide',
      NEEKO_JEV_VARIANT: 'qwen-audio-3.1-jev-tiny',
    });
    expect(jevProvider.providerId).toBe('qwen-audio-jev');

    const forcedFallback = createFastDecisionProviderFromEnv({
      NEEKO_FAST_DECISION_PROVIDER: 'fallback',
      NEEKO_FAST_DECISION_URL: 'https://jev.local/decide',
    });
    expect(forcedFallback.providerId).toBe('deterministic-fallback');
  });

  it('#74: skips synchronous 220ms FastDecision wait on idle turns, runs async update for next turn, and survives provider errors', async () => {
    const asr = createControllableAsr();
    let decideCalls = 0;
    let resolveSlowDecision: (() => void) | null = null;
    let shouldThrowNext = false;
    const llmStartedAt: number[] = [];

    const slowJevProvider: FastDecisionProvider = {
      providerId: 'slow-jev-test',
      async decide() {
        decideCalls += 1;
        if (shouldThrowNext) {
          throw new Error('Jev endpoint 503');
        }
        await new Promise<void>((resolve) => {
          resolveSlowDecision = resolve;
          setTimeout(resolve, 250);
        });
        return {
          turnAction: 'interrupt_and_reply',
          fastReaction: {
            immediateMood: 'sad',
            gazeShift: 'camera',
          },
          escalateToSlowBrain: true,
          confidence: 0.91,
          latencyMs: 250,
          source: 'remote',
        };
      },
    };

    const clock = createFixedClock('2026-12-06T12:00:00.000Z');
    const coordinator = new VoiceSessionCoordinator({
      brainTransport: createStubTransport(),
      asrProvider: asr.provider,
      ttsProvider: {
        providerId: 'fake-tts',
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
      },
      llmClient: {
        async streamTurn({ onTextDelta }) {
          llmStartedAt.push(Date.now());
          onTextDelta?.('收到啦。');
          return { fullText: '收到啦。', toolDispatchRequests: [] };
        },
        async summarizeCall() {
          return { summaryText: 'ok', todos: [] };
        },
      },
      budgetTracker: new VoiceBudgetTracker({ clock }),
      fastDecisionProvider: slowJevProvider,
      clock,
    });

    const { sender, jsonMessages } = createFakeSender();
    const handle = coordinator.onConnect({
      sessionId: 'vs_74_idle',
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

    // Turn 1 (idle): must launch LLM immediately without waiting 250ms on slowJevProvider
    const t0 = Date.now();
    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 1 });
    const end1 = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
    await new Promise((r) => setTimeout(r, 5));
    asr.resolveUtterance(1, '今天天气怎么样');
    await end1;
    await new Promise((r) => setTimeout(r, 15));
    const elapsedBeforeDecision = Date.now() - t0;
    expect(elapsedBeforeDecision).toBeLessThan(120);
    expect(llmStartedAt).toHaveLength(1);

    // Background decision is still pending and settles cleanly via waitForIdle()
    expect(decideCalls).toBe(1);
    (resolveSlowDecision as (() => void) | null)?.();
    await coordinator.waitForIdle();

    // Turn 2 (idle): picks up async mood ('concerned') from Turn 1 and survives a background error
    shouldThrowNext = true;
    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 2 });
    const end2 = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 2 });
    await new Promise((r) => setTimeout(r, 5));
    asr.resolveUtterance(2, '有点累了');
    await end2;
    await coordinator.waitForIdle();

    expect(decideCalls).toBe(2);
    expect(llmStartedAt).toHaveLength(2);
    const turn2Cue = jsonMessages.find(
      (m) => m.type === 'voice.assistant.directive' && m.turnId === 2 && m.source === 'filler',
    );
    expect(turn2Cue).toBeDefined();
    if (turn2Cue && turn2Cue.type === 'voice.assistant.directive') {
      expect(turn2Cue.directive.mood).toBe('sad');
    }
  });

  it('#73: spoken/protocol voice task cancel calls Brain cancelEvent and drops late results without TTS or Feishu fallback', async () => {
    const asr = createControllableAsr();
    const cancelledEventIds: string[] = [];
    const fallbackTexts: string[] = [];
    const spokenUserTexts: string[] = [];

    const stubTransport: BrainTransport = {
      ...createStubTransport(),
      async cancelEvent(eventId: string) {
        cancelledEventIds.push(eventId);
        return { cancelledPending: false, abortedInFlight: true };
      },
    };

    const clock = createFixedClock('2026-12-06T12:30:00.000Z');
    const coordinator = new VoiceSessionCoordinator({
      brainTransport: stubTransport,
      asrProvider: asr.provider,
      ttsProvider: {
        providerId: 'fake-tts',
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
      },
      llmClient: {
        async streamTurn({ userText, onTextDelta }) {
          spokenUserTexts.push(userText);
          if (userText.includes('查下日志')) {
            onTextDelta('我帮你去看看日志。');
            return {
              fullText: '我帮你去看看日志。',
              toolDispatchRequests: [
                {
                  toolName: 'github.inspect_ci',
                  label: '查看 CI 日志',
                  query: '帮我查一下最近的 CI 日志',
                },
              ],
            };
          }
          onTextDelta('好呀，那就不查了。');
          return { fullText: '好呀，那就不查了。', toolDispatchRequests: [] };
        },
        async summarizeCall() {
          return { summaryText: 'ok', todos: [] };
        },
      },
      budgetTracker: new VoiceBudgetTracker({ clock }),
      onFallbackToIm: async (_sessionId, text) => {
        fallbackTexts.push(text);
      },
      fillerDelayGateMs: 0,
      clock,
    });

    const { sender, jsonMessages } = createFakeSender();
    const handle = coordinator.onConnect({
      sessionId: 'vs_73_cancel',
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

    // Turn 1 queues a background task
    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 1 });
    const end1 = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
    await new Promise((r) => setTimeout(r, 5));
    asr.resolveUtterance(1, '帮我查下日志');
    await end1;
    await coordinator.waitForIdle();

    const queuedMsg = jsonMessages.find((m) => m.type === 'voice.tool.queued');
    expect(queuedMsg).toBeDefined();
    const taskId =
      queuedMsg && queuedMsg.type === 'voice.tool.queued' ? queuedMsg.taskId : undefined;
    expect(typeof taskId).toBe('string');

    // Turn 2: owner says "算了不用查了" -> triggers Brain cancel
    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 2 });
    const end2 = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 2 });
    await new Promise((r) => setTimeout(r, 5));
    asr.resolveUtterance(2, '算了不用查了');
    await end2;
    await coordinator.waitForIdle();

    expect(cancelledEventIds).toEqual([taskId!]);

    // Late completion delta from Brain while still connected -> silently dropped (no TTS playback)
    const turnsBeforeLateDelta = spokenUserTexts.length;
    await coordinator.handleBrainDeltaEvents([
      {
        kind: 'voice.task_completed',
        voiceSessionId: 'vs_73_cancel',
        taskId: taskId!,
        fact: {
          factId: 'f_late_1',
          source: 'github',
          category: 'github.inspect_ci',
          summary: 'CI failed on step 3',
          severity: 'warning',
          details: {},
          untrusted: false,
          injectionSuspected: false,
          timestamp: clock.nowIso(),
        },
        suggestedUtterance: '查好啦，第三步报错了',
        timestamp: clock.nowIso(),
      },
    ]);
    await coordinator.waitForIdle();
    expect(spokenUserTexts).toHaveLength(turnsBeforeLateDelta);
    expect(fallbackTexts).toHaveLength(0);

    // Hang up, then simulate an even later Brain delta -> still zero Feishu IM fallback spam
    await handle.onClientMessage?.({ type: 'voice.bye', reason: 'user_hangup' });
    await coordinator.handleBrainDeltaEvents([
      {
        kind: 'voice.task_completed',
        voiceSessionId: 'vs_73_cancel',
        taskId: taskId!,
        fact: {
          factId: 'f_late_2',
          source: 'github',
          category: 'github.inspect_ci',
          summary: 'Late CI result after hangup',
          severity: 'info',
          details: {},
          untrusted: false,
          injectionSuspected: false,
          timestamp: clock.nowIso(),
        },
        suggestedUtterance: '挂断后迟到的结果',
        timestamp: clock.nowIso(),
      },
    ]);
    expect(fallbackTexts).toHaveLength(0);
  });
});
