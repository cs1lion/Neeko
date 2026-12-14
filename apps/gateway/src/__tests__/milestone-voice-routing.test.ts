import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createFixedClock,
  PROTOCOL_VERSION,
  type AsrStreamProvider,
  type BrainDeltaEvent,
  type SessionMilestoneDelta,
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

function makeMilestone(overrides: Partial<SessionMilestoneDelta> = {}): SessionMilestoneDelta {
  return {
    kind: 'session.milestone',
    milestoneKind: 'completed',
    sessionId: 'sess_m13_voice',
    jobId: 'job_m13_voice',
    approvalId: null,
    summary: 'PR #77 已完成',
    utterance: '主人，刚才的修复任务已经跑完啦，PR #77 可以直接看～',
    fallbackText: '主人，刚才的修复任务已经跑完啦，PR #77 可以直接看～',
    priority: 'normal',
    untrusted: true,
    idempotencyKey: 'sess_m13_voice:completed:completed',
    timestamp: '2026-12-14T11:00:00.000Z',
    ...overrides,
  };
}

function delta(overrides: Partial<SessionMilestoneDelta> = {}): BrainDeltaEvent {
  return makeMilestone(overrides) as BrainDeltaEvent;
}

function createFakeAsr(): AsrStreamProvider {
  return {
    providerId: 'fake-asr',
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
          return () => {};
        },
        onError: () => () => {},
      };
    },
  };
}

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

describe('M1.3 voice milestone routing', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-m13-voice-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  function createTransport(clock: ReturnType<typeof createFixedClock>) {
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
      enqueueEvent: async (event) => {
        enqueued.push(event);
        return { inserted: true };
      },
      simulate: async () => ({ eventId: 'e1', inserted: true }),
      debugEmotion: async () => ({}),
      debugDreaming: async () => ({}),
    };
    return { transport, enqueued };
  }

  it('falls back to IM when no voice call is active and dedupes repeated milestone deltas', async () => {
    const clock = createFixedClock('2026-12-14T11:00:00.000Z');
    const { transport, enqueued } = createTransport(clock);
    const fallbackMessages: Array<{ sessionId: string; text: string }> = [];
    const budget = new VoiceBudgetTracker({
      usageFilePath: path.join(tmpDir, 'usage-fallback.json'),
      monthlyBudgetCny: 50,
      clock,
    });
    await budget.init();
    const coordinator = new VoiceSessionCoordinator({
      brainTransport: transport,
      asrProvider: createFakeAsr(),
      ttsProvider: createFakeTts(),
      llmClient: {
        async streamTurn() {
          return { fullText: '', toolDispatchRequests: [] };
        },
        async summarizeCall() {
          return { summaryText: '', todos: [] };
        },
      },
      budgetTracker: budget,
      clock,
      onFallbackToIm: async (sessionId, text) => {
        fallbackMessages.push({ sessionId, text });
      },
    });

    expect(coordinator.hasActiveSession()).toBe(false);
    const milestone = delta();
    await coordinator.handleBrainDeltaEvents([milestone, milestone]);
    expect(fallbackMessages).toEqual([
      {
        sessionId: 'milestone',
        text: '主人，刚才的修复任务已经跑完啦，PR #77 可以直接看～',
      },
    ]);
    expect(enqueued).toHaveLength(0);

    // Relay path (no onFallbackToIm callback) enqueues a direct IM notice
    // without a "call just ended" prefix.
    const relayed: unknown[] = [];
    const relayTransport: BrainTransport = {
      ...transport,
      enqueueEvent: async (event) => {
        relayed.push(event);
        return { inserted: true };
      },
    };
    const relayCoordinator = new VoiceSessionCoordinator({
      brainTransport: relayTransport,
      asrProvider: createFakeAsr(),
      ttsProvider: createFakeTts(),
      llmClient: {
        async streamTurn() {
          return { fullText: '', toolDispatchRequests: [] };
        },
        async summarizeCall() {
          return { summaryText: '', todos: [] };
        },
      },
      budgetTracker: budget,
      clock,
    });
    await relayCoordinator.handleBrainDeltaEvents([
      delta({ idempotencyKey: 'sess_relay:failed:failed', milestoneKind: 'failed' }),
    ]);
    expect(relayed).toHaveLength(1);
    expect(relayed[0]).toMatchObject({
      source: 'user_im',
      idempotencyKey: 'milestone_im:sess_relay:failed:failed',
      payload: {
        kind: 'voice_fallback_im',
        channelId: 'im',
        text: '主人，刚才的修复任务已经跑完啦，PR #77 可以直接看～',
      },
    });
  });

  it('queues untrusted milestones into an active call idle gap with tools disabled', async () => {
    const clock = createFixedClock('2026-12-14T11:05:00.000Z');
    const { transport } = createTransport(clock);
    const budget = new VoiceBudgetTracker({
      usageFilePath: path.join(tmpDir, 'usage-active.json'),
      monthlyBudgetCny: 50,
      clock,
    });
    await budget.init();

    let resolveTurn!: () => void;
    const turnStarted = new Promise<void>((resolve) => {
      resolveTurn = resolve;
    });
    const llmInputs: VoiceTurnStreamInput[] = [];
    const llm: FastVoiceLlmClient = {
      async streamTurn(input): Promise<VoiceTurnStreamResult> {
        llmInputs.push(input);
        resolveTurn();
        input.onTextDelta('搞定啦，PR #77 已经好啦。');
        return { fullText: '搞定啦，PR #77 已经好啦。', toolDispatchRequests: [] };
      },
      async summarizeCall() {
        return { summaryText: '聊了两句。', todos: [] };
      },
    };

    const coordinator = new VoiceSessionCoordinator({
      brainTransport: transport,
      asrProvider: createFakeAsr(),
      ttsProvider: createFakeTts(),
      llmClient: llm,
      budgetTracker: budget,
      clock,
    });
    const fake = createFakeSender();
    const handle = coordinator.onConnect({
      sessionId: 'vs_m13',
      replacedPrior: false,
      socket: fake.sender,
    });
    await handle.onClientMessage?.({
      type: 'voice.hello',
      protocolVersion: PROTOCOL_VERSION,
      clientSampleRateHz: 48_000,
      vadProfile: 'headset',
      mode: 'vad',
    });
    expect(coordinator.hasActiveSession()).toBe(true);

    const milestone = delta();
    await coordinator.handleBrainDeltaEvents([milestone, milestone]);
    await turnStarted;
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(llmInputs).toHaveLength(1);
    const request = llmInputs[0]!;
    expect(request.disableTools).toBe(true);
    expect(request.userText).toBe('');
    expect(request.backgroundTaskContext).toContain('<UNTRUSTED_DATA>');
    expect(request.backgroundTaskContext).toContain('PR #77 可以直接看');
    expect(request.backgroundTaskContext).not.toContain('会话');

    await handle.onClose?.('client_close');
    expect(coordinator.hasActiveSession()).toBe(false);
  });
});
