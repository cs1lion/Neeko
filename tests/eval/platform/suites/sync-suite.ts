import { SqliteBrainStore } from '../../../../apps/brain/src/brain-store.js';
import {
  UnifiedProjectionBus,
  projectSessionUpdate,
} from '../../../../apps/brain/src/projection-bus.js';
import {
  createFixedClock,
  type ProjectionEvent,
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

    const goldenPassRate =
      report.totalCases > 0
        ? Number((report.passedCases / report.totalCases).toFixed(4))
        : 0;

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
      },
      cases,
      estimatedUsd: 0,
      notes: [
        'Reserved optional sync hooks (upcoming): text_voice_action_sync_skew_ms, session_hud_consistency_rate',
      ],
    };
  },
};
