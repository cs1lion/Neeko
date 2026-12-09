import {
  createFixedClock,
  PROTOCOL_VERSION,
  VoiceDirectivePayloadSchema,
  VoiceServerMessageSchema,
  type AsrStreamProvider,
  type BrainDeltaEvent,
  type EmotionState,
  type TtsStreamProvider,
  type VoiceContextSnapshot,
} from '@neeko/protocol';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { removeTreeRobust } from '../../../../packages/memory/src/index.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { VoiceBudgetTracker } from '../voice/budget-tracker.js';
import { buildVoiceSystemPrompt, type FastVoiceLlmClient } from '../voice/fast-voice-llm.js';
import { FishAudioTtsStreamProvider, decodeMsgpack } from '../voice/tts-fish.js';
import { MiniMaxTtsStreamProvider, resolveMiniMaxEmotion } from '../voice/tts-minimax.js';
import { VoiceActionGuard } from '../voice/voice-action-guard.js';
import { resolveDynamicTtsProsody, VoiceSessionCoordinator } from '../voice/voice-coordinator.js';
import type { ProxyWebSocketFactory } from '../voice/ws-proxy.js';

function createEmotionState(overrides: Partial<EmotionState['current']> = {}): EmotionState {
  return {
    baseline: { valence: 0.25, arousal: 0.45, affection: 0.7 },
    current: { valence: 0.25, arousal: 0.45, affection: 0.7, ...overrides },
    activeMoment: null,
    updatedAt: '2026-12-06T10:00:00.000Z',
  };
}

function makeFakeBrainTransport(getVoiceContext: () => Promise<VoiceContextSnapshot>) {
  return {
    healthCheck: async () => true,
    getSnapshot: async () => {
      throw new Error('not used');
    },
    enqueueEvent: async () => ({ inserted: true }),
    simulate: async () => ({ eventId: 'evt_sim', inserted: true }),
    debugEmotion: async () => ({}),
    debugDreaming: async () => ({}),
    getVoiceContext,
  };
}

describe('Slice 1 Gateway Voice Closure (AV-3, AV-6, AV-7, self-awareness)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-slice1-gw-'));
  });

  afterEach(async () => {
    await removeTreeRobust(tmpDir);
  });

  it('AV-3: validates foleyCategory & fastReaction in VoiceServerMessageSchema and forwards them from VoiceCoordinator', async () => {
    const parsedDirective = VoiceServerMessageSchema.parse({
      type: 'voice.assistant.directive',
      turnId: 1,
      source: 'filler',
      priority: 1,
      directive: VoiceDirectivePayloadSchema.parse({ mood: 'surprised', foleyCategory: 'emotion_gasp' }),
      foleyCategory: 'emotion_gasp',
      fastReaction: { foleyCategory: 'emotion_gasp', immediateMood: 'surprised' },
    });
    expect(parsedDirective.type).toBe('voice.assistant.directive');

    const sentJson: Array<Record<string, unknown>> = [];
    const budgetTracker = new VoiceBudgetTracker({
      usageFilePath: path.join(tmpDir, 'budget.json'),
      monthlyBudgetCny: 50,
    });
    await budgetTracker.init();

    const coordinator = new VoiceSessionCoordinator({
      brainTransport: {
        ...makeFakeBrainTransport(async () => ({
          soulExcerpt: '你是 Neeko。',
          emotionState: createEmotionState(),
          recentDiarySummary: '',
          recentTurnHighlights: [],
          pendingApprovalsSummary: [],
          availableTools: [],
        })),
      },
      asrProvider: (): AsrStreamProvider => ({
        providerId: 'mock-asr',
        startUtterance: async (turnId) => ({
          turnId,
          pushPcm: async () => {},
          finishUtterance: async () => '刚才差点吓死我了',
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
        streamTurn: async ({ onTextDelta }) => {
          onTextDelta('没事吧？');
          return { fullText: '没事吧？', toolDispatchRequests: [] };
        },
        summarizeCall: async () => ({ summaryText: 'ok', todos: [] }),
      } satisfies FastVoiceLlmClient,
      budgetTracker,
      fastDecisionProvider: {
        providerId: 'mock-jev',
        decide: async () => ({
          turnAction: 'yield_and_listen',
          fastReaction: {
            foleyCategory: 'emotion_gasp',
            immediateMood: 'surprised',
            gazeShift: 'camera',
          },
          escalateToSlowBrain: false,
          confidence: 0.9,
          latencyMs: 25,
          source: 'remote',
        }),
      },
      fillerDelayGateMs: 200,
    });

    const handle = coordinator.onConnect({
      sessionId: 'sess_av3',
      replacedPrior: false,
      socket: {
        sendJson: (payload) => sentJson.push(payload as Record<string, unknown>),
        sendBinary: () => {},
        close: () => {},
        isOpen: () => true,
      },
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

    // Turn 2 consumes async fastReaction computed from turn 1 and forwards foleyCategory on filler directive
    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 2 });
    await handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 2 });
    await coordinator.waitForIdle();

    const fillerCue = sentJson.find(
      (m) =>
        m.type === 'voice.assistant.directive' &&
        m.source === 'filler' &&
        m.foleyCategory === 'emotion_gasp',
    );
    expect(fillerCue?.foleyCategory).toBe('emotion_gasp');
    expect((fillerCue?.fastReaction as { foleyCategory?: string } | undefined)?.foleyCategory).toBe(
      'emotion_gasp',
    );
    await handle.onClose?.('client_close');
  });

  it('AV-6: Fish respects config.speed, MiniMax forwards emotion, and resolveDynamicTtsProsody derives speed & emotion', async () => {
    const fishFrames: Array<Record<string, unknown>> = [];
    const createSocket: ProxyWebSocketFactory = () => {
      const sock = {
        binaryType: 'arraybuffer',
        addEventListener: (type: string, cb: (ev?: unknown) => void) => {
          if (type === 'open') queueMicrotask(() => cb());
        },
        removeEventListener: () => {},
        send: (data: unknown) => {
          const bytes = data instanceof Uint8Array ? data : new Uint8Array(data as ArrayBuffer);
          fishFrames.push(decodeMsgpack(bytes) as Record<string, unknown>);
        },
        close: () => {},
      };
      return sock as unknown as ReturnType<ProxyWebSocketFactory>;
    };

    const fishProvider = new FishAudioTtsStreamProvider({
      apiKey: 'fish-test',
      speed: 1.15,
      createSocket,
    });
    const fishSession = await fishProvider.connect(1, {
      voiceId: 'v1',
      speed: 0.92,
      emotion: 'sad',
    });
    await fishSession.abort();
    const startReq = fishFrames[0]?.request as { prosody?: { speed?: number } } | undefined;
    expect(startReq?.prosody?.speed).toBeCloseTo(0.92, 2);

    const minimaxBodies: Array<Record<string, unknown>> = [];
    const minimaxHttp = new MiniMaxTtsStreamProvider({
      apiKey: 'mm-test',
      transport: 'https',
      fetchFn: (async (_url, init) => {
        minimaxBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        return new Response('data: {"data":{"status":2}}\n', { status: 200 });
      }) as typeof fetch,
    });
    const mmSession = await minimaxHttp.connect(1, {
      voiceId: 'mm-v1',
      speed: 1.12,
      emotion: 'pout',
    });
    await mmSession.pushTextDelta('哼，才不是呢。');
    await mmSession.finishText();
    expect(resolveMiniMaxEmotion('pout')).toBe('angry');
    expect((minimaxBodies[0]?.voice_setting as { emotion?: string } | undefined)?.emotion).toBe(
      'angry',
    );

    const hyped = resolveDynamicTtsProsody(
      createEmotionState({ valence: 0.65, arousal: 0.8 }),
      { posture: 'stand', outfit: 'work', lastInteractionSec: 0 },
    );
    expect(hyped.emotion).toBe('happy');
    expect(hyped.speed).toBeGreaterThan(1.1);

    const sleepyOffDuty = resolveDynamicTtsProsody(
      createEmotionState({ valence: -0.45, arousal: 0.3 }),
      { posture: 'sit', outfit: 'off_duty', lastInteractionSec: 0 },
    );
    expect(sleepyOffDuty.emotion).toBe('sad');
    expect(sleepyOffDuty.speed).toBeLessThan(0.92);
  });

  it('AV-7 gateway: enforces adjust_glasses in off_duty, filters sit_only in stand, maps idle->sit_idle in sit, and separates constraints', () => {
    const guard = new VoiceActionGuard();
    const standWork = { posture: 'stand' as const, outfit: 'work' as const, lastInteractionSec: 0 };
    const standOffDuty = {
      posture: 'stand' as const,
      outfit: 'off_duty' as const,
      lastInteractionSec: 0,
    };
    const sitWork = { posture: 'sit' as const, outfit: 'work' as const, lastInteractionSec: 0 };

    const standPrompt = guard.buildCapabilitiesPromptBlock(standWork);
    expect(standPrompt).not.toContain('motion[walk|sit_idle');
    expect(standPrompt).toContain('站姿禁sit_idle/typing_desk');

    const standOffDutyPrompt = guard.buildCapabilitiesPromptBlock(standOffDuty);
    expect(standOffDutyPrompt).toContain('站姿禁sit_idle/typing_desk');
    expect(standOffDutyPrompt).toContain('休闲装禁trip_recover/flustered_intern/adjust_glasses');
    expect(standOffDutyPrompt).not.toMatch(/motion\[[^\]]*adjust_glasses/);

    const sitIdleRes = guard.guardWithReport({ motion: 'idle' }, sitWork);
    expect(sitIdleRes.directive.motion).toBe('sit_idle');
    expect(sitIdleRes.guardFlags).toContain('sit_posture_mutex');

    const standSitMotionRes = guard.guardWithReport({ motion: 'sit_idle' }, standWork);
    expect(standSitMotionRes.directive.motion).toBe('idle');
    expect(standSitMotionRes.guardFlags).toContain('stand_posture_mutex');

    const offDutyGlasses = guard.guardWithReport(
      { motion: 'adjust_glasses', rightArm: 'adjust_glasses' },
      standOffDuty,
    );
    expect(offDutyGlasses.directive.motion).toBeUndefined();
    expect(offDutyGlasses.directive.rightArm).toBeUndefined();
    expect(offDutyGlasses.guardFlags).toContain('off_duty_outfit_mutex');
  });

  it('Self-awareness: uses formatMoodCue without raw float mood numbers and handles live BrainDeltaEvents in VoiceCoordinator', async () => {
    const tools = Array.from({ length: 15 }, (_, idx) => ({
      name: `tool.item_${idx + 1}`,
      description: `Tool ${idx + 1}`,
      requiresApproval: idx % 2 === 0,
    }));
    const prompt = buildVoiceSystemPrompt({
      soulExcerpt: '你是 Neeko。',
      emotionState: {
        ...createEmotionState({ valence: 0.6, arousal: 0.72, affection: 0.85 }),
        activeMoment: {
          type: 'milestone_celebration',
          intensity: 0.88,
          reason: '全部测试跑绿',
          triggeredAt: '2026-12-06T10:00:00.000Z',
          expiresAt: '2026-12-06T11:00:00.000Z',
        },
      },
      activeMomentSummary: 'milestone_celebration (intensity=0.88): 全部测试跑绿',
      recentDiarySummary: '',
      recentTurnHighlights: [],
      pendingApprovalsSummary: [],
      availableTools: tools,
      ambientState: {
        monitorMode: 'ci_alert',
        accentHex: '#ff6b6b',
        pulse: 'alert_blink',
        label: 'CI 红灯告警',
        updatedAt: '2026-12-06T10:00:00.000Z',
      },
    });
    expect(prompt).not.toContain('valence=');
    expect(prompt).not.toContain('arousal=');
    expect(prompt).not.toContain('intensity=');
    expect(prompt).toContain('兴致很高');
    expect(prompt).toContain('tool.item_15');
    expect(prompt).toContain('CI 红灯告警');

    const budgetTracker = new VoiceBudgetTracker({
      usageFilePath: path.join(tmpDir, 'budget-delta.json'),
      monthlyBudgetCny: 50,
    });
    await budgetTracker.init();
    const coordinator = new VoiceSessionCoordinator({
      brainTransport: makeFakeBrainTransport(async () => ({
        soulExcerpt: '你是 Neeko。',
        emotionState: createEmotionState(),
        recentDiarySummary: '',
        recentTurnHighlights: [],
        pendingApprovalsSummary: [],
        availableTools: [],
      })),
      asrProvider: (): AsrStreamProvider => ({
        providerId: 'mock-asr',
        startUtterance: async (turnId) => ({
          turnId,
          pushPcm: async () => {},
          finishUtterance: async () => '',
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
      },
      llmClient: {
        streamTurn: async () => ({ fullText: '', toolDispatchRequests: [] }),
        summarizeCall: async () => ({ summaryText: 'ok', todos: [] }),
      },
      budgetTracker,
      clock: createFixedClock('2026-12-06T10:00:00.000Z'),
    });

    const handle = coordinator.onConnect({
      sessionId: 'sess_delta',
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

    const nextEmotion: EmotionState = {
      ...createEmotionState({ valence: -0.4, arousal: 0.7 }),
      activeMoment: {
        type: 'late_night_coding',
        intensity: 0.75,
        reason: '深夜还在调试',
        triggeredAt: '2026-12-06T10:01:00.000Z',
        expiresAt: '2026-12-06T11:01:00.000Z',
      },
    };
    const deltas: BrainDeltaEvent[] = [
      {
        kind: 'emotion.updated',
        emotionState: nextEmotion,
        timestamp: '2026-12-06T10:01:00.000Z',
      },
      {
        kind: 'ambient.updated',
        ambientState: {
          monitorMode: 'email_urgent',
          accentHex: '#f59e0b',
          pulse: 'breathe',
          label: '收到重要邮件',
          updatedAt: '2026-12-06T10:01:00.000Z',
        },
        timestamp: '2026-12-06T10:01:00.000Z',
      },
      {
        kind: 'approval.updated',
        approval: {
          id: 'appr_live_1',
          actionType: 'github.merge_pr',
          target: 'cs1lion/Neeko#99',
          summary: '合并 PR #99',
          riskLevel: 'high',
          status: 'pending',
          requestedAt: '2026-12-06T10:01:00.000Z',
        },
        timestamp: '2026-12-06T10:01:00.000Z',
      },
    ];
    await coordinator.handleBrainDeltaEvents(deltas);

    const active = (coordinator as unknown as {
      activeSession: {
        context: {
          emotionState: EmotionState;
          activeMomentSummary?: string | null;
          ambientState?: { label: string };
          pendingApprovalsSummary: string[];
        } | null;
      } | null;
    }).activeSession;
    expect(active?.context?.emotionState.current.valence).toBe(-0.4);
    expect(active?.context?.activeMomentSummary).not.toContain('intensity=');
    expect(active?.context?.ambientState?.label).toBe('收到重要邮件');
    expect(active?.context?.pendingApprovalsSummary[0]).toContain('github.merge_pr (cs1lion/Neeko#99)');
    await handle.onClose?.('client_close');
  });
});
