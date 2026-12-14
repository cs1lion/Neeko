import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createFixedClock,
  PROTOCOL_VERSION,
  type AsrStreamProvider,
  type AsrStreamSession,
  type FastRecallRequest,
  type FastRecallResponse,
  type TtsStreamProvider,
  type VoiceContextSnapshot,
  type VoiceServerMessage,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BrainTransport } from '../brain-transport.js';
import { VoiceBudgetTracker } from '../voice/budget-tracker.js';
import type {
  FastVoiceLlmClient,
  VoiceTurnStreamInput,
  VoiceTurnStreamResult,
} from '../voice/fast-voice-llm.js';
import { VoiceSessionCoordinator } from '../voice/voice-coordinator.js';
import type { VoiceSocketSender } from '../voice/voice-ws-server.js';

function createFakeSender(): { sender: VoiceSocketSender; messages: VoiceServerMessage[] } {
  const messages: VoiceServerMessage[] = [];
  let open = true;
  return {
    messages,
    sender: {
      sendJson: (message) => messages.push(message),
      sendBinary: () => undefined,
      close: () => {
        open = false;
      },
      isOpen: () => open,
    },
  };
}

function createFakeAsr(): {
  provider: AsrStreamProvider;
  resolveUtterance: (turnId: number, text: string) => void;
} {
  const pending = new Map<
    number,
    { resolve: (text: string) => void; finals: Array<(text: string) => void> }
  >();
  const provider: AsrStreamProvider = {
    providerId: 'fake-asr',
    async startUtterance(turnId) {
      const finals: Array<(text: string) => void> = [];
      const sess: AsrStreamSession = {
        turnId,
        async pushPcm() {},
        finishUtterance() {
          return new Promise<string>((resolve) => {
            pending.set(turnId, { resolve, finals });
          });
        },
        async abort() {
          pending.delete(turnId);
        },
        onPartial: () => () => {},
        onFinal: (cb) => {
          finals.push(cb);
          return () => undefined;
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
      for (const cb of entry.finals) cb(text);
      entry.resolve(text);
      pending.delete(turnId);
    },
  };
}

function createFakeTts(): TtsStreamProvider {
  return {
    providerId: 'fake-tts',
    async connect(turnId) {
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
          return () => undefined;
        },
        onError: () => () => {},
      };
    },
  };
}

async function waitFor(condition: () => boolean, timeoutMs = 2_000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('M3.4 gateway fast-recall fuse and voice.somatic_event', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-m34-voice-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  function baseTransport(clock: ReturnType<typeof createFixedClock>): BrainTransport {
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
      enqueueEvent: async () => ({ inserted: true }),
      simulate: async () => ({ eventId: 'e1', inserted: true }),
      debugEmotion: async () => ({}),
      debugDreaming: async () => ({}),
    };
  }

  async function startSession(
    coordinator: VoiceSessionCoordinator,
  ): Promise<{
    handle: ReturnType<VoiceSessionCoordinator['onConnect']>;
    sender: ReturnType<typeof createFakeSender>;
  }> {
    const sender = createFakeSender();
    const handle = coordinator.onConnect({
      sessionId: 'vs_m34',
      replacedPrior: false,
      socket: sender.sender,
    });
    await handle.onClientMessage?.({
      type: 'voice.hello',
      protocolVersion: PROTOCOL_VERSION,
      clientSampleRateHz: 48_000,
      vadProfile: 'headset',
      mode: 'vad',
    });
    return { handle, sender };
  }

  it('hard-fuses a slow fast-recall at 25ms without delaying the assistant turn', async () => {
    const clock = createFixedClock('2026-12-14T14:10:00.000Z');
    const budget = new VoiceBudgetTracker({
      usageFilePath: path.join(tmpDir, 'usage-slow.json'),
      monthlyBudgetCny: 50,
      clock,
    });
    await budget.init();
    let recallSignal: AbortSignal | undefined;
    const llmInputs: VoiceTurnStreamInput[] = [];
    const asr = createFakeAsr();
    const transport: BrainTransport = {
      ...baseTransport(clock),
      fastRecall: async (_input: FastRecallRequest, options?: { signal?: AbortSignal }) => {
        recallSignal = options?.signal;
        return new Promise<FastRecallResponse>((resolve, reject) => {
          const slowTimer = setTimeout(() => {
            resolve({ hit: false, note: '', latencyMs: 200, guidance: null });
          }, 200);
          options?.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(slowTimer);
              reject(new Error('aborted by 25ms fuse'));
            },
            { once: true },
          );
        });
      },
    };
    const llm: FastVoiceLlmClient = {
      async streamTurn(input): Promise<VoiceTurnStreamResult> {
        llmInputs.push(input);
        input.onTextDelta('我在呢，先别急。');
        return { fullText: '我在呢，先别急。', toolDispatchRequests: [] };
      },
      async summarizeCall() {
        return { summaryText: '聊了两句。', todos: [] };
      },
    };
    const coordinator = new VoiceSessionCoordinator({
      brainTransport: transport,
      asrProvider: asr.provider,
      ttsProvider: createFakeTts(),
      llmClient: llm,
      budgetTracker: budget,
      clock,
    });
    const { handle } = await startSession(coordinator);

    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 1 });
    const endP = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const startedAt = performance.now();
    asr.resolveUtterance(1, '帮我看看上周那个报错');
    await endP;
    await waitFor(() => llmInputs.length === 1);
    const elapsedMs = performance.now() - startedAt;

    expect(recallSignal?.aborted).toBe(true);
    expect(elapsedMs).toBeLessThan(120);
    expect(llmInputs[0]!.systemPrompt).not.toContain('即时记忆召回');
    await handle.onClose?.('client_close');
  });

  it('injects a fast-recall hit and non-interrupting voice.somatic_event notes into the next turn prompt', async () => {
    const clock = createFixedClock('2026-12-14T14:20:00.000Z');
    const budget = new VoiceBudgetTracker({
      usageFilePath: path.join(tmpDir, 'usage-hit.json'),
      monthlyBudgetCny: 50,
      clock,
    });
    await budget.init();
    const llmInputs: VoiceTurnStreamInput[] = [];
    const asr = createFakeAsr();
    let recallRequests: FastRecallRequest[] = [];
    const transport: BrainTransport = {
      ...baseTransport(clock),
      fastRecall: async (input) => {
        recallRequests.push(input);
        return {
          hit: true,
          note: 'user.preference_life: 戒咖啡改喝热大麦茶',
          latencyMs: 0.8,
          confidence: 0.92,
          guidance: null,
        };
      },
    };
    const llm: FastVoiceLlmClient = {
      async streamTurn(input): Promise<VoiceTurnStreamResult> {
        llmInputs.push(input);
        input.onTextDelta('我记得你最近改喝大麦茶啦。');
        return { fullText: '我记得你最近改喝大麦茶啦。', toolDispatchRequests: [] };
      },
      async summarizeCall() {
        return { summaryText: '聊了两句。', todos: [] };
      },
    };
    const coordinator = new VoiceSessionCoordinator({
      brainTransport: transport,
      asrProvider: asr.provider,
      ttsProvider: createFakeTts(),
      llmClient: llm,
      budgetTracker: budget,
      clock,
    });
    const { handle, sender } = await startSession(coordinator);

    await handle.onClientMessage?.({
      type: 'voice.somatic_event',
      kind: 'head_pat',
      zone: 'head',
      summary: '主人轻轻摸了摸 Neeko 的头',
      escalationLevel: 1,
    });
    // Same-kind event within 4s is coalesced.
    await handle.onClientMessage?.({
      type: 'voice.somatic_event',
      kind: 'head_pat',
      zone: 'head',
      summary: '主人又摸了摸 Neeko 的头',
      escalationLevel: 1,
    });
    expect(sender.messages.some((m) => m.type === 'voice.turn_aborted')).toBe(false);

    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 2 });
    const endP = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 2 });
    await new Promise((resolve) => setTimeout(resolve, 10));
    asr.resolveUtterance(2, '我最近喝什么提神呀');
    await endP;
    await waitFor(() => llmInputs.length === 1);

    const prompt = llmInputs[0]!.systemPrompt;
    expect(prompt).toContain('即时记忆召回');
    expect(prompt).toContain('戒咖啡改喝热大麦茶');
    expect(prompt).toContain('房间即时互动');
    expect(prompt).toContain('主人轻轻摸了摸 Neeko 的头');
    expect(prompt).not.toContain('主人又摸了摸 Neeko 的头');
    expect(recallRequests[0]?.userText).toBe('我最近喝什么提神呀');
    await handle.onClose?.('client_close');
  });
});
