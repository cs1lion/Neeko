import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  PROTOCOL_VERSION,
  type AsrStreamProvider,
  type TtsStreamProvider,
} from '@neeko/protocol';
import { initTelemetry, SPAN_NAMES } from '@neeko/telemetry';
import { removeTreeRobust } from '../../../../packages/memory/src/index.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { VoiceBudgetTracker } from '../voice/budget-tracker.js';
import type { FastVoiceLlmClient } from '../voice/fast-voice-llm.js';
import { VoiceSessionCoordinator } from '../voice/voice-coordinator.js';

describe('Slice 2 Voice Telemetry Spans (neeko.jev.route & neeko.embodiment.act)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-slice2-gw-'));
  });

  afterEach(async () => {
    await removeTreeRobust(tmpDir);
  });

  it('emits neeko.jev.route and neeko.embodiment.act spans including client_telemetry outcomes', async () => {
    const traceDir = path.join(tmpDir, 'traces');
    const telemetry = initTelemetry({
      serviceName: 'neeko-gateway',
      traceDir,
      registerGlobal: false,
    });
    const budgetTracker = new VoiceBudgetTracker({
      usageFilePath: path.join(tmpDir, 'budget.json'),
      monthlyBudgetCny: 50,
    });
    await budgetTracker.init();

    const coordinator = new VoiceSessionCoordinator({
      brainTransport: {
        healthCheck: async () => true,
        getSnapshot: async () => {
          throw new Error('not used');
        },
        enqueueEvent: async () => ({ inserted: true }),
        simulate: async () => ({ eventId: 'evt_sim', inserted: true }),
        debugEmotion: async () => ({}),
        debugDreaming: async () => ({}),
        getVoiceContext: async () => ({
          soulExcerpt: '你是 Neeko。',
          emotionState: {
            baseline: { valence: 0.25, arousal: 0.45, affection: 0.7 },
            current: { valence: 0.25, arousal: 0.45, affection: 0.7 },
            activeMoment: null,
            updatedAt: '2026-12-06T10:00:00.000Z',
          },
          recentDiarySummary: '',
          recentTurnHighlights: [],
          pendingApprovalsSummary: [],
          availableTools: [],
        }),
      },
      asrProvider: (): AsrStreamProvider => ({
        providerId: 'mock-asr',
        startUtterance: async (turnId) => ({
          turnId,
          pushPcm: async () => {},
          finishUtterance: async () => '早呀，今天有什么安排',
          abort: async () => {},
          onPartial: () => () => {},
          onFinal: () => () => {},
          onError: () => () => {},
        }),
      }),
      ttsProvider: {
        providerId: 'mock-tts',
        connect: async (turnId) => ({
          turnId,
          pushTextDelta: async () => {},
          finishText: async () => {},
          abort: async () => {},
          onPcmChunk: () => () => {},
          onError: () => () => {},
        }),
      } satisfies TtsStreamProvider,
      llmClient: {
        streamTurn: async ({ onDirective, onTextDelta }) => {
          onDirective?.({ mood: 'happy', motion: 'wave' });
          onTextDelta('早呀主人！');
          return { fullText: '早呀主人！', toolDispatchRequests: [] };
        },
        summarizeCall: async () => ({ summaryText: 'ok', todos: [] }),
      } satisfies FastVoiceLlmClient,
      budgetTracker,
      fillerDelayGateMs: 250,
      tracer: telemetry.tracer,
    });

    const handle = coordinator.onConnect({
      sessionId: 'sess_tel_1',
      replacedPrior: false,
      socket: { sendJson: () => {}, sendBinary: () => {}, close: () => {}, isOpen: () => true },
    });

    await handle.onClientMessage?.({
      type: 'voice.hello',
      protocolVersion: PROTOCOL_VERSION,
      clientSampleRateHz: 16_000,
      vadProfile: 'headset',
      mode: 'vad',
    });
    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 1 });
    await handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
    await coordinator.waitForIdle();

    await handle.onClientMessage?.({
      type: 'voice.client_telemetry',
      turnId: 1,
      eventKind: 'segment_drift',
      segmentId: 0,
      segmentStartDriftMs: 42,
      segmentTextChars: 18,
    });
    await handle.onClientMessage?.({
      type: 'voice.client_telemetry',
      turnId: 1,
      eventKind: 'foley_outcome',
      foleyCategory: 'emotion_gasp',
      foleyPlayed: true,
      foleyReason: 'played',
    });
    await handle.onClientMessage?.({
      type: 'voice.client_telemetry',
      turnId: 1,
      eventKind: 'arbiter_downgrade',
      guardFlags: ['arbiter_off_duty_mutex'],
      arbiterFlags: ['arbiter_off_duty_mutex'],
      motionSlot: 'adjust_glasses',
    });

    await handle.onClose?.('client_close');
    await telemetry.forceFlush();
    await telemetry.shutdown();

    const files = await fs.readdir(traceDir);
    const jsonlPath = path.join(traceDir, files.find((f) => f.endsWith('.jsonl'))!);
    const records = (await fs.readFile(jsonlPath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((l) => JSON.parse(l) as { name: string; attributes: Record<string, unknown> });

    expect(records.some((r) => r.name === SPAN_NAMES.JEV_ROUTE)).toBe(true);
    const embodimentSpans = records.filter((r) => r.name === SPAN_NAMES.EMBODIMENT_ACT);
    expect(
      embodimentSpans.some(
        (r) =>
          r.attributes['neeko.embodiment.event_kind'] === 'server_directive' &&
          r.attributes['neeko.embodiment.source'] === 'filler',
      ),
    ).toBe(true);
    expect(
      embodimentSpans.some(
        (r) =>
          r.attributes['neeko.embodiment.event_kind'] === 'server_directive' &&
          r.attributes['neeko.embodiment.source'] === 'llm',
      ),
    ).toBe(true);
    expect(
      embodimentSpans.some(
        (r) =>
          r.attributes['neeko.embodiment.event_kind'] === 'segment_drift' &&
          r.attributes['neeko.embodiment.segment_start_drift_ms'] === 42 &&
          r.attributes['neeko.embodiment.segment_text_chars'] === 18 &&
          r.attributes['neeko.embodiment.tts_vendor'] === 'minimax',
      ),
    ).toBe(true);
    expect(
      records.some(
        (r) =>
          r.name === SPAN_NAMES.VOICE_TURN &&
          r.attributes['neeko.voice.turn.tts_vendor'] === 'minimax',
      ),
    ).toBe(true);
    expect(
      embodimentSpans.some(
        (r) =>
          r.attributes['neeko.embodiment.event_kind'] === 'foley_outcome' &&
          r.attributes['neeko.embodiment.foley_played'] === true,
      ),
    ).toBe(true);
    expect(
      embodimentSpans.some(
        (r) =>
          r.attributes['neeko.embodiment.event_kind'] === 'arbiter_downgrade' &&
          r.attributes['neeko.embodiment.arbiter_flags'] === 'arbiter_off_duty_mutex',
      ),
    ).toBe(true);
  });
});
