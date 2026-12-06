import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createFixedClock,
  createInitialEmotionState,
  PROTOCOL_VERSION,
  type AsrStreamProvider,
  type AsrStreamSession,
  type TtsStreamProvider,
  type TtsStreamSession,
  type VoiceContextSnapshot,
  type VoiceServerMessage,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { removeTreeRobust } from '../../../../packages/memory/src/index.js';
import type { BrainTransport } from '../brain-transport.js';
import { matchAnticipatoryCards } from '../voice/anticipatory-card-matcher.js';
import { VoiceBudgetTracker } from '../voice/budget-tracker.js';
import type { FastVoiceLlmClient, VoiceTurnStreamInput } from '../voice/fast-voice-llm.js';
import { VoiceSessionCoordinator } from '../voice/voice-coordinator.js';
import type { VoiceSocketSender } from '../voice/voice-ws-server.js';

describe('Wave 2.4 (#75): Gateway 0ms Anticipatory Cards & Somatic Priming', () => {
  let tmpDir: string;
  const closeHooks: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-gw-cards-'));
  });

  afterEach(async () => {
    for (const fn of closeHooks.splice(0)) {
      await fn().catch(() => {});
    }
    await removeTreeRobust(tmpDir);
  });

  it('matches cards in 0ms purely in memory and prevents repeat triggers in the same call', () => {
    const fired = new Set<string>();
    const cards = [
      {
        cardId: 'card_writing',
        slotKey: 'relationship.open_loop',
        title: '写作约定',
        situationCues: ['好累', '改天', '写作'],
        evidenceSummary: '约定有空提醒练习写作十分钟',
        directorNote: '先共情疲惫，再轻轻提写作约定',
        discretion: 'explicit_mention' as const,
        provenanceEpisodeIds: ['ep_1'],
      },
      {
        cardId: 'card_night',
        slotKey: 'user.somatic_trace',
        title: '熬夜提醒',
        situationCues: ['熬夜'],
        timeWindowHours: { start: 22, end: 4 },
        evidenceSummary: '夜间容易久坐',
        directorNote: '暗中简短温柔',
        discretion: 'silent_inform' as const,
        provenanceEpisodeIds: ['ep_2'],
      },
    ];

    const hit1 = matchAnticipatoryCards({
      cards,
      firedCardIds: fired,
      userText: '今天出差好累，改天再去写吧',
      localHour: 15,
    });
    expect(hit1.map((c) => c.cardId)).toEqual(['card_writing']);

    // Same card MUST NOT fire again on later turns in the same call
    const hit2 = matchAnticipatoryCards({
      cards,
      firedCardIds: fired,
      userText: '真的好累啊',
      localHour: 15,
    });
    expect(hit2).toHaveLength(0);

    // Time-windowed card skipped outside window, matched inside window
    const outsideWindow = matchAnticipatoryCards({
      cards,
      firedCardIds: fired,
      userText: '昨晚又熬夜了',
      localHour: 15,
    });
    expect(outsideWindow).toHaveLength(0);

    const insideWindow = matchAnticipatoryCards({
      cards,
      firedCardIds: fired,
      userText: '昨晚又熬夜了',
      localHour: 23,
    });
    expect(insideWindow.map((c) => c.cardId)).toEqual(['card_night']);
  });

  it('forwards somaticPriming on voice.ready and injects matched card into systemPrompt once per call', async () => {
    const clock = createFixedClock('2026-12-06T12:00:00.000Z');
    const budget = new VoiceBudgetTracker({
      usageFilePath: path.join(tmpDir, 'usage.json'),
      monthlyBudgetCny: 50,
      clock,
    });
    await budget.init();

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

    const pendingAsr = new Map<number, (text: string) => void>();
    const asrProvider: AsrStreamProvider = {
      providerId: 'fake-asr',
      async startUtterance(turnId) {
        const sess: AsrStreamSession = {
          turnId,
          async pushPcm() {},
          finishUtterance: () =>
            new Promise<string>((resolve) => {
              pendingAsr.set(turnId, resolve);
            }),
          async abort() {
            pendingAsr.delete(turnId);
          },
          onPartial: () => () => {},
          onFinal: () => () => {},
          onError: () => () => {},
        };
        return sess;
      },
    };

    const ttsProvider: TtsStreamProvider = {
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
          async abort() {},
          onPcmChunk(cb) {
            chunkCbs.push(cb);
            return () => {};
          },
          onError: () => () => {},
        };
        return sess;
      },
    };

    const seenSystemPrompts: string[] = [];
    const llmClient: FastVoiceLlmClient = {
      async streamTurn(input: VoiceTurnStreamInput) {
        seenSystemPrompts.push(input.systemPrompt);
        input.onTextDelta('先歇一下，写十分钟试试？');
        return { fullText: '先歇一下，写十分钟试试？', toolDispatchRequests: [] };
      },
      async summarizeCall() {
        return { summaryText: '通话结束', todos: [] };
      },
    };

    const snapshot: VoiceContextSnapshot = {
      soulExcerpt: '我是 Neeko。',
      emotionState: createInitialEmotionState(clock.nowIso()),
      recentDiarySummary: '',
      recentTurnHighlights: [],
      pendingApprovalsSummary: [],
      availableTools: [],
      anticipatoryCards: [
        {
          cardId: 'card_write_1',
          slotKey: 'relationship.open_loop',
          title: '写作约定',
          situationCues: ['好累', '改天'],
          evidenceSummary: '之前约定有空练习写作十分钟',
          directorNote: '先共情疲惫，再轻轻鼓励先写十分钟',
          discretion: 'explicit_mention',
          provenanceEpisodeIds: ['ep_write'],
        },
      ],
      somaticPriming: {
        emotionalResidue: '暖暖的陪伴感',
        topOpenLoop: '练习写作十分钟',
        openingPostureHint: 'attentive',
        openingExpressionHint: 'gentle_curious',
        foleyCueHint: 'gentle_sigh',
        generatedAt: clock.nowIso(),
      },
    };

    const brainTransport: BrainTransport = {
      healthCheck: async () => true,
      getSnapshot: async () => {
        throw new Error('unused');
      },
      getVoiceContext: async () => snapshot,
      enqueueEvent: async () => ({ inserted: true }),
      simulate: async () => ({ eventId: 'e1', inserted: true }),
      debugEmotion: async () => ({}),
      debugDreaming: async () => ({}),
    };

    const coordinator = new VoiceSessionCoordinator({
      clock,
      budgetTracker: budget,
      brainTransport,
      asrProvider,
      ttsProvider,
      llmClient,
      fillerDelayGateMs: 0,
    });

    const handle = coordinator.onConnect({
      sessionId: 'vs_card_test',
      replacedPrior: false,
      socket: sender,
    });
    closeHooks.push(async () => {
      await handle.onClose?.('client_close');
    });

    await handle.onClientMessage?.({
      type: 'voice.hello',
      protocolVersion: PROTOCOL_VERSION,
      clientSampleRateHz: 16_000,
      vadProfile: 'headset',
      mode: 'vad',
    });

    await viWaitFor(() => jsonMessages.some((m) => m.type === 'voice.ready'));
    const readyMsg = jsonMessages.find((m) => m.type === 'voice.ready');
    expect(readyMsg?.type === 'voice.ready' && readyMsg.somaticPriming?.topOpenLoop).toBe(
      '练习写作十分钟',
    );

    // Turn 1: hits card_write_1 in 0ms
    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 1 });
    const end1 = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
    pendingAsr.get(1)?.('今天好累啊，改天再写吧');
    await end1;
    await viWaitFor(() => seenSystemPrompts.length >= 1);
    expect(seenSystemPrompts[0]).toContain('之前约定有空练习写作十分钟');

    // Wait for turn 1 to settle before turn 2
    await viWaitFor(() => jsonMessages.some((m) => m.type === 'voice.assistant.turn_end' && m.turnId === 1));

    // Turn 2: same cue MUST NOT re-trigger card_write_1
    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 2 });
    const end2 = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 2 });
    pendingAsr.get(2)?.('真的好累');
    await end2;
    await viWaitFor(() => seenSystemPrompts.length >= 2);
    expect(seenSystemPrompts[1]).not.toContain('之前约定有空练习写作十分钟');
  });
});

async function viWaitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}
