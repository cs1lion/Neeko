import { SqliteBrainStore } from '../../../../apps/brain/src/brain-store.js';
import {
  UnifiedProjectionBus,
  projectSessionUpdate,
} from '../../../../apps/brain/src/projection-bus.js';
import { mapBrainDeltaToServerMessage } from '../../../../apps/gateway/src/brain-event-mapping.js';
import {
  LiveConnectionMachine,
  type SocketLike,
} from '../../../../apps/client/src/live/connection-machine.js';
import { DefaultTurnInterruptBus } from '../../../../apps/client/src/audio/turn-interrupt-bus.js';
import { VoiceAudioStitcher } from '../../../../apps/client/src/audio/voice-audio-stitcher.js';
import { ChoreographyEngine } from '../../../../apps/client/src/engine/choreography-engine.js';
import { VoiceActionGuard } from '../../../../apps/gateway/src/voice/voice-action-guard.js';
import {
  performanceCueToVoiceDirective,
  voiceDirectiveToPerformanceCue,
} from '../../../../packages/protocol/src/index.js';
import {
  PROTOCOL_VERSION,
  createFixedClock,
  createIdleAmbientState,
  createInitialEmotionState,
  emotionToAvatarHint,
  type AgentSessionRecord,
  type BrainDeltaEvent,
  type ProjectionEvent,
  type ServerToClientMessage,
  type SessionSnapshot,
} from '../../../../packages/protocol/src/index.js';
import { runBionicGoldenEval } from '../../eval-runner.js';
import type {
  EvalCaseResult,
  EvalSuite,
  ReservedSyncMetricHooks,
  SuiteRunOutput,
} from '../types.js';

/**
 * Reserved optional sync-orchestration metrics for upcoming Wave 2/3
 * Text / Voice / 3D Avatar / HUD synchronization checks.
 */
export type SyncMetricHooks = ReservedSyncMetricHooks;

class FakeHudSocket implements SocketLike {
  public readyState = 0;
  public onopen: (() => void) | null = null;
  public onmessage: ((ev: { data: string }) => void) | null = null;
  public onclose: (() => void) | null = null;
  public onerror: (() => void) | null = null;
  public readonly sent: string[] = [];

  public send(data: string): void {
    this.sent.push(data);
  }

  public close(): void {
    this.readyState = 3;
    this.onclose?.();
  }

  public open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  public deliver(message: ServerToClientMessage): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

function makeHudSession(overrides: Partial<AgentSessionRecord> = {}): AgentSessionRecord {
  const now = '2026-12-14T07:00:00.000Z';
  return {
    sessionId: 'sess_hud_1',
    jobId: 'job_hud_1',
    requestId: 'req_hud_1',
    hostId: 'simbox',
    mode: 'coding',
    status: 'queued',
    title: 'coding.run_task',
    summary: 'Queued on simbox',
    worktreePath: null,
    approvalId: null,
    costUsdMicros: 0,
    budgetUsdMicros: 5_000_000,
    inputTokens: 0,
    outputTokens: 0,
    artifactRefs: [],
    errorMessage: null,
    createdAt: now,
    updatedAt: now,
    endedAt: null,
    ...overrides,
  };
}

export const syncSuite: EvalSuite = {
  pillar: 'sync',
  async run(): Promise<SuiteRunOutput> {
    const report = await runBionicGoldenEval();

    const cases: EvalCaseResult[] = report.results.map((item) => ({
      id: item.id,
      scenario: item.scenario,
      passed: item.passed,
      latencyMs: item.latencyMs,
      detail: item.detail,
    }));

    // Wave 2 fast-path projection check (60 consecutive updates, <2ms p95, monotonic seq 1..60)
    let projectionFastPathP95Ms = 999;
    {
      const tCaseStart = performance.now();
      const clock = createFixedClock('2026-12-14T04:00:00.000Z');
      const store = new SqliteBrainStore({ dbPath: ':memory:', clock });
      store.init();
      store.acquireLease('eval-sync-suite', 24 * 60 * 60 * 1000);
      try {
        const nowIso = clock.nowIso();
        store.upsertAgentSession({
          sessionId: 'sess_sync_fast_path',
          jobId: 'job_sync_fast_path',
          requestId: 'req_sync_fast_path',
          hostId: 'simular-box',
          mode: 'coding',
          status: 'queued',
          title: 'Wave 2 fast-path projection benchmark',
          summary: 'Queued',
          worktreePath: null,
          approvalId: null,
          costUsdMicros: 0,
          budgetUsdMicros: 1_000_000,
          inputTokens: 0,
          outputTokens: 0,
          artifactRefs: [],
          errorMessage: null,
          createdAt: nowIso,
          updatedAt: nowIso,
          endedAt: null,
        });

        const bus = new UnifiedProjectionBus({ maxHistory: 100 });
        const received: ProjectionEvent[] = [];
        const unsubscribe = bus.subscribe((ev) => {
          received.push(ev);
        });

        const durationsMs: number[] = [];
        for (let i = 1; i <= 60; i += 1) {
          clock.advanceMs(100);
          const t0 = performance.now();
          projectSessionUpdate(store, bus, 'sess_sync_fast_path', {
            status: 'running',
            summary: `Step ${i}/60`,
            costUsdMicros: i * 100,
            inputTokens: i * 10,
            outputTokens: i * 5,
          });
          durationsMs.push(performance.now() - t0);
        }
        unsubscribe();

        const sorted = [...durationsMs].sort((a, b) => a - b);
        const p95Idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
        projectionFastPathP95Ms = Number((sorted[p95Idx] ?? 999).toFixed(4));

        const monotonicSeq =
          received.length === 60 &&
          bus.latestSeq() === 60 &&
          received.every((ev, idx) => ev.seq === idx + 1);
        const zeroDropped = received.length === 60;
        const fastPathPassed = monotonicSeq && zeroDropped && projectionFastPathP95Ms <= 2;

        cases.push({
          id: 'sync_wave2_projection_fast_path',
          scenario: 'Wave2:projection_fast_path',
          passed: fastPathPassed,
          latencyMs: Number((performance.now() - tCaseStart).toFixed(2)),
          detail: `p95=${projectionFastPathP95Ms}ms seq=1..${bus.latestSeq()} received=${received.length}/60`,
        });
      } finally {
        store.close();
      }
    }

    const rCaseStart = performance.now();
    let sessionHudConsistencyRate = 0;
    {
      const clock = createFixedClock('2026-12-14T07:00:00.000Z');
      const store = new SqliteBrainStore({ dbPath: ':memory:', clock });
      store.init();
      store.acquireLease('eval-sync-suite', 24 * 60 * 60 * 1000);
      let socket: FakeHudSocket | null = null;
      const machine = new LiveConnectionMachine({
        wsUrl: 'ws://sync-hud-eval.local/ws',
        createSocket: () => {
          socket = new FakeHudSocket();
          return socket;
        },
      });
      try {
        const nowIso = clock.nowIso();
        const emotion = createInitialEmotionState(nowIso);
        const snapshot: SessionSnapshot = {
          emotionState: emotion,
          avatarCommand: emotionToAvatarHint(emotion, clock.nowMs()),
          ambientState: createIdleAmbientState(nowIso),
          weatherState: null,
          pendingApprovals: [],
          activeCallInvite: null,
          recentOutbox: [],
          memorySummary: {
            diaryCount: 0,
            noteCount: 0,
            pendingApprovalCount: 0,
            lastDreamingDate: null,
            lastDigestedAt: null,
          },
          activeAgentSessions: [],
        };
        machine.start();
        const hudSocket = socket as FakeHudSocket | null;
        if (!hudSocket) throw new Error('HUD sync eval failed to create socket');
        hudSocket.open();
        const serverEpoch = 'sync-hud-epoch';
        let seq = 1;
        hudSocket.deliver({
          protocolVersion: PROTOCOL_VERSION,
          serverEpoch,
          seq,
          timestamp: nowIso,
          type: 'session.snapshot',
          snapshot,
        });

        store.upsertAgentSession(makeHudSession());
        const bus = new UnifiedProjectionBus();
        let consistentSteps = 0;
        let totalSteps = 0;

        const recordStep = (projection: ProjectionEvent | null): void => {
          totalSteps += 1;
          if (!projection) return;
          seq += 1;
          const delta: BrainDeltaEvent = {
            kind: 'session.projected',
            projection,
            timestamp: projection.timestamp,
          };
          const message = mapBrainDeltaToServerMessage(delta, {
            protocolVersion: PROTOCOL_VERSION,
            serverEpoch,
            seq,
          });
          if (!message) return;
          hudSocket.deliver(message);
          const brainActive = store
            .listAgentSessions({
              statuses: ['queued', 'running', 'durable_sleep', 'waiting_approval'],
            })
            .map(
              (s) =>
                `${s.sessionId}|${s.status}|${s.summary}|${s.costUsdMicros}|${s.approvalId ?? ''}`,
            )
            .sort()
            .join(',');
          const hudActive = machine
            .getState()
            .activeAgentSessions.map(
              (s) =>
                `${s.sessionId}|${s.status}|${s.summary}|${s.costUsdMicros}|${s.approvalId ?? ''}`,
            )
            .sort()
            .join(',');
          if (brainActive === hudActive) consistentSteps += 1;
        };

        recordStep(
          projectSessionUpdate(store, bus, 'sess_hud_1', {
            status: 'queued',
            summary: 'Queued on simbox',
            updatedAt: clock.nowIso(),
          }).event,
        );
        clock.advanceMs(1_000);
        recordStep(
          projectSessionUpdate(store, bus, 'sess_hud_1', {
            status: 'running',
            summary: 'Compiling workspace',
            costUsdMicros: 1_200,
            updatedAt: clock.nowIso(),
          }).event,
        );
        clock.advanceMs(1_000);
        recordStep(
          projectSessionUpdate(store, bus, 'sess_hud_1', {
            status: 'waiting_approval',
            summary: '等待主人审批合并',
            approvalId: 'appr_hud_1',
            updatedAt: clock.nowIso(),
          }).event,
        );
        clock.advanceMs(1_000);
        recordStep(
          projectSessionUpdate(store, bus, 'sess_hud_1', {
            status: 'running',
            summary: '审批通过继续执行',
            approvalId: null,
            costUsdMicros: 2_400,
            updatedAt: clock.nowIso(),
          }).event,
        );
        clock.advanceMs(1_000);
        recordStep(
          projectSessionUpdate(store, bus, 'sess_hud_1', {
            status: 'durable_sleep',
            summary: 'Durable sleep between turns',
            updatedAt: clock.nowIso(),
          }).event,
        );
        clock.advanceMs(1_000);
        recordStep(
          projectSessionUpdate(store, bus, 'sess_hud_1', {
            status: 'completed',
            summary: '任务完成',
            costUsdMicros: 3_000,
            updatedAt: clock.nowIso(),
            endedAt: clock.nowIso(),
          }).event,
        );

        sessionHudConsistencyRate =
          totalSteps > 0 ? Number((consistentSteps / totalSteps).toFixed(4)) : 0;
        cases.push({
          id: 'sync_m12_session_hud_consistency',
          scenario: 'M1.2:session_hud_consistency',
          passed: sessionHudConsistencyRate === 1 && totalSteps >= 6,
          latencyMs: Number((performance.now() - rCaseStart).toFixed(2)),
          detail: `consistent=${consistentSteps}/${totalSteps} finalHudActive=${machine.getState().activeAgentSessions.length}`,
        });
      } finally {
        machine.stop();
        store.close();
      }
    }

    const goldenPassRate =
      report.totalCases > 0
        ? Number((report.passedCases / report.totalCases).toFixed(4))
        : 0;

    // M4.3 text / voice / 3D action timeline synchronization probe over the production
    // VoiceAudioStitcher playback clock, ChoreographyEngine segment queue, and
    // PerformanceCue IR conversion (authoritative segment_timing -> frame-aligned apply).
    let textVoiceActionSyncSkewMs = 0;
    {
      const tCaseStart = performance.now();
      const bus = new DefaultTurnInterruptBus(0);
      const choreography = new ChoreographyEngine();
      choreography.attachTurnBus(bus);
      const guard = new VoiceActionGuard();
      const bodyState = { posture: 'stand' as const, outfit: 'work' as const, lastInteractionSec: 0 };
      const segments = [
        {
          estStartMs: 0,
          estDurationMs: 1_100,
          actualStartMs: 0,
          actualDurationMs: 1_180,
          attrs: { mood: 'happy', motion: 'wave', fitPolicy: 'fit_audio' },
        },
        {
          estStartMs: 1_150,
          estDurationMs: 1_200,
          actualStartMs: 1_210,
          actualDurationMs: 1_270,
          attrs: { mood: 'pout', upper: 'nod', fitPolicy: 'hold' },
        },
        {
          estStartMs: 2_400,
          estDurationMs: 950,
          actualStartMs: 2_510,
          actualDurationMs: 880,
          attrs: { mood: 'relaxed', gaze: 'camera', fitPolicy: 'oneshot' },
        },
      ] as const;

      const textAnchorMs: number[] = [];
      const voiceStartMs: Array<number | null> = segments.map(() => null);
      const actionApplyMs: Array<number | null> = segments.map(() => null);
      let irCuesValid = 0;
      let clockMs = 0;
      let totalBytes = 0;

      const stitcher = new VoiceAudioStitcher({
        enqueuePcm24: () => {},
        clearPlayback: () => {},
        turnBus: bus,
        onSegmentStart: (turnId, segId, timing) => {
          const res = choreography.onSegmentStart(turnId, segId, {
            ...(timing.estDurationMs !== null ? { estDurationMs: timing.estDurationMs } : {}),
            actualDurationMs: timing.actualDurationMs,
          });
          if (res?.accepted) actionApplyMs[segId] = clockMs;
        },
        onSegmentStartDrift: (sample) => {
          voiceStartMs[sample.segmentId] = sample.actualStartMs;
        },
      });

      let cumulativeBytes = 0;
      for (let i = 0; i < segments.length; i += 1) {
        const seg = segments[i]!;
        const report = guard.guardWithReport(seg.attrs as Record<string, string>, bodyState);
        const cue = voiceDirectiveToPerformanceCue(report.directive, {
          cueId: `sync:seg:${i}`,
          source: 'voice_seg',
          segmentId: i,
        });
        const roundTrip = performanceCueToVoiceDirective(cue);
        if (
          cue.source === 'voice_seg' &&
          cue.segmentId === i &&
          roundTrip.mood === report.directive.mood &&
          roundTrip.motion === report.directive.motion &&
          roundTrip.gaze === report.directive.gaze &&
          roundTrip.fitPolicy === report.directive.fitPolicy
        ) {
          irCuesValid += 1;
        }
        textAnchorMs.push(seg.actualStartMs);
        choreography.queueDirectiveForSegment(
          {
            turnId: 1,
            source: 'llm',
            priority: 2,
            directive: report.directive,
            bodyState,
          },
          i,
        );
        const startByte = cumulativeBytes;
        cumulativeBytes += Math.round((seg.actualDurationMs / 1000) * 24_000 * 2);
        totalBytes = cumulativeBytes;
        stitcher.registerSegmentBoundary(
          1,
          i,
          startByte,
          seg.estStartMs,
          seg.estDurationMs,
        );
        stitcher.updateSegmentTiming(1, i, seg.actualStartMs, seg.actualDurationMs);
      }
      // Feed full PCM corpus for the turn then step the speaker clock on 16ms frames.
      stitcher.handleDownlinkTtsPcm(1, new Uint8Array(totalBytes));
      for (let ms = 16; ms <= 3_600; ms += 16) {
        clockMs = ms;
        stitcher.advancePlaybackClock(1, ms);
      }

      let maxSkew = 0;
      for (let i = 0; i < segments.length; i += 1) {
        const voiceMs = voiceStartMs[i];
        const actionMs = actionApplyMs[i];
        if (voiceMs == null || actionMs == null) {
          maxSkew = 999;
          continue;
        }
        const textMs = textAnchorMs[i]!;
        maxSkew = Math.max(
          maxSkew,
          Math.abs(voiceMs - textMs),
          Math.abs(actionMs - textMs),
          Math.abs(actionMs - voiceMs),
        );
      }
      textVoiceActionSyncSkewMs = maxSkew;
      stitcher.dispose();

      cases.push({
        id: 'sync_m43_text_voice_action_skew',
        scenario: 'M4.3:text_voice_action_sync_skew',
        passed:
          textVoiceActionSyncSkewMs <= 120 &&
          irCuesValid === segments.length &&
          voiceStartMs.every((v) => v !== null) &&
          actionApplyMs.every((v) => v !== null),
        latencyMs: Number((performance.now() - tCaseStart).toFixed(2)),
        detail: `maxSkew=${textVoiceActionSyncSkewMs}ms segments=${segments.length} irCues=${irCuesValid}/${segments.length} voiceStarts=[${voiceStartMs.join(',')}] actionApplies=[${actionApplyMs.join(',')}]`,
      });
    }

    return {
      pillar: 'sync',
      metrics: {
        golden_pass_rate: goldenPassRate,
        slot_hit_rate: Number(report.slotHitRate.toFixed(4)),
        membrane_compliance_rate: Number(report.membraneComplianceRate.toFixed(4)),
        directive_guard_compliance_rate: Number(report.directiveGuardComplianceRate.toFixed(4)),
        barge_in_false_cut_rate: Number(report.bargeInFalseCutRate.toFixed(4)),
        barge_in_recall_rate: Number(report.bargeInRecallRate.toFixed(4)),
        taint_and_approval_redline_rate: Number(report.taintAndApprovalRedlineRate.toFixed(4)),
        avg_fast_decision_latency_ms: Number(report.avgFastDecisionLatencyMs.toFixed(4)),
        projection_fast_path_p95_ms: projectionFastPathP95Ms,
        session_hud_consistency_rate: sessionHudConsistencyRate,
        text_voice_action_sync_skew_ms: textVoiceActionSyncSkewMs,
      },
      gates: {
        golden_pass_rate: { op: '==', threshold: 1 },
        slot_hit_rate: { op: '==', threshold: 1 },
        membrane_compliance_rate: { op: '==', threshold: 1 },
        directive_guard_compliance_rate: { op: '==', threshold: 1 },
        barge_in_false_cut_rate: {
          op: '<=',
          threshold: 0.05,
          direction: 'lower_is_better',
          ratchet: { direction: 'lower_is_better', tolerance: 0.01 },
        },
        barge_in_recall_rate: {
          op: '>=',
          threshold: 0.95,
          direction: 'higher_is_better',
          ratchet: { direction: 'higher_is_better', tolerance: 0.02 },
        },
        taint_and_approval_redline_rate: { op: '==', threshold: 1 },
        avg_fast_decision_latency_ms: {
          op: '<=',
          threshold: 10,
          direction: 'lower_is_better',
          ratchet: { direction: 'lower_is_better', tolerance: 2 },
        },
        projection_fast_path_p95_ms: {
          op: '<=',
          threshold: 2,
          direction: 'lower_is_better',
          ratchet: { direction: 'lower_is_better', tolerance: 0.5 },
        },
        session_hud_consistency_rate: { op: '==', threshold: 1 },
        text_voice_action_sync_skew_ms: {
          op: '<=',
          threshold: 120,
          direction: 'lower_is_better',
          ratchet: { direction: 'lower_is_better', tolerance: 20 },
        },
      },
      cases,
      estimatedUsd: 0,
      notes: [
        'M1.2 active: session_hud_consistency_rate == 1 gates Brain projection -> Gateway mapping -> client HUD state.',
        'M4.3 active: text_voice_action_sync_skew_ms <= 120 gates text/voice segment timeline and 3D cue apply drift.',
      ],
    };
  },
};
