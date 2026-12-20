import { PROTOCOL_VERSION, createInitialEmotionState } from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import { mapBrainDeltaToServerMessage } from '../brain-event-mapping.js';
import { HttpBrainTransport } from '../brain-transport.js';
import { buildVoiceSystemPrompt } from '../voice/fast-voice-llm.js';

describe('memory voice prompt contract', () => {
  it('enforces memory discretion/realization rules, hides silent card evidence, and keeps fast recall note', () => {
    const prompt = buildVoiceSystemPrompt(null, {
      matchedCards: [
        {
          cardId: 'card_silent',
          slotKey: 'user.somatic_trace',
          title: '熬夜提醒',
          situationCues: ['熬夜'],
          evidenceSummary: 'SECRET_SILENT_EVIDENCE_SHOULD_NOT_APPEAR',
          directorNote: '暗中简短温柔地照顾',
          discretion: 'silent_inform',
          provenanceEpisodeIds: ['ep_1'],
        },
        {
          cardId: 'card_explicit',
          slotKey: 'relationship.open_loop',
          title: '写作约定',
          situationCues: ['写作'],
          evidenceSummary: '[2026-12-01] 约定提醒写作十分钟',
          directorNote: '先共情疲惫再轻轻提醒',
          discretion: 'explicit_mention',
          provenanceEpisodeIds: ['ep_2'],
        },
      ],
      fastRecallNote: '最新更正优先: 主人改喝热大麦茶',
    });
    expect(prompt).toContain('记忆与召回铁律');
    expect(prompt).toContain('silent_inform · 勿点破');
    expect(prompt).toContain('暗中简短温柔地照顾');
    expect(prompt).not.toContain('SECRET_SILENT_EVIDENCE_SHOULD_NOT_APPEAR');
    expect(prompt).toContain('事实依据：约定提醒写作十分钟');
    expect(prompt).not.toContain('[2026-12-01]');
    expect(prompt).toContain('即时记忆召回');
    expect(prompt).toContain('主人改喝热大麦茶');
  });

  it('M7.0: HttpBrainTransport.fastRecall respects 25ms AbortSignal even while wakeController.ensureAwake() hangs', async () => {
    let wakeTimer: ReturnType<typeof setTimeout> | undefined;
    const hangingWake = {
      controllerId: 'test-hanging-wake',
      async ensureAwake(): Promise<void> {
        await new Promise<void>((resolve) => {
          wakeTimer = setTimeout(resolve, 2_000);
          wakeTimer.unref?.();
        });
      },
      recordActivity(): void {},
      getState() {
        return { status: 'waking' as const, lastActivityAt: null };
      },
    };
    const transport = new HttpBrainTransport({
      brainBaseUrl: 'http://127.0.0.1:1',
      internalToken: 'tok_test',
      wakeController: hangingWake,
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('fast_recall_timeout')), 25);
    const started = performance.now();
    try {
      await expect(
        transport.fastRecall({ userText: '测试唤醒熔断' }, { signal: controller.signal }),
      ).rejects.toThrow(/fast_recall_timeout|Aborted/);
      expect(performance.now() - started).toBeLessThan(300);
    } finally {
      clearTimeout(timer);
      if (wakeTimer) clearTimeout(wakeTimer);
    }
  });

  it('M7.2 (B2): mapBrainDeltaToServerMessage forwards somaticPriming and somaticBias on memory.updated', () => {
    const nowIso = '2026-12-15T10:00:00.000Z';
    const mapped = mapBrainDeltaToServerMessage(
      {
        kind: 'memory.updated',
        memorySummary: {
          diaryCount: 1,
          noteCount: 2,
          pendingApprovalCount: 0,
          lastDreamingDate: '2026-12-15',
          lastDigestedAt: nowIso,
        },
        somaticPriming: {
          emotionalResidue: '改喝热大麦茶后很安心',
          topOpenLoop: '今晚给绿植浇水',
          openingPostureHint: 'warm_lean',
          openingExpressionHint: 'happy_bright',
          generatedAt: nowIso,
        },
        somaticBias: {
          gazeDwellBias: 0.1,
          closenessBias: 0.2,
          blushSensitivity: 0.05,
          smileBaseline: 0.15,
          gestureTempoBias: -0.05,
          voiceSoftnessBias: 0.12,
        },
        timestamp: nowIso,
      },
      {
        protocolVersion: PROTOCOL_VERSION,
        serverEpoch: 'ep-1',
        seq: 7,
      },
    );
    expect(mapped?.type).toBe('memory.updated');
    if (mapped?.type === 'memory.updated') {
      expect(mapped.somaticPriming?.topOpenLoop).toBe('今晚给绿植浇水');
      expect(mapped.somaticBias?.closenessBias).toBe(0.2);
    }
    expect(createInitialEmotionState(nowIso).current.valence).toBeGreaterThanOrEqual(-1);
  });

  it('maps the self_awareness.updated delta onto the /ws message with signal fields', () => {
    const nowIso = '2026-12-20T09:00:00.000Z';
    const mapped = mapBrainDeltaToServerMessage(
      {
        kind: 'self_awareness.updated',
        profileRevision: 4,
        generatedAt: nowIso,
        ideaCount: 2,
        gateAllowed: false,
        timestamp: nowIso,
      },
      { protocolVersion: PROTOCOL_VERSION, serverEpoch: 'ep-1', seq: 12 },
    );
    expect(mapped?.type).toBe('self_awareness.updated');
    if (mapped?.type === 'self_awareness.updated') {
      expect(mapped.profileRevision).toBe(4);
      expect(mapped.generatedAt).toBe(nowIso);
      expect(mapped.ideaCount).toBe(2);
      expect(mapped.gateAllowed).toBe(false);
    }
  });
});
