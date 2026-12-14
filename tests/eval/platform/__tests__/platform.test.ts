import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseVerifyCliArgs } from '../../../../scripts/verify.js';
import {
  formatScorecardTable,
  loadBaselineFile,
  runVerificationSuite,
  runVerificationSuites,
} from '../runner.js';
import { memorySuite } from '../suites/memory-suite.js';
import { selfEvoSuite } from '../suites/self-evo-suite.js';
import { syncSuite } from '../suites/sync-suite.js';
import type { BaselineFile, EvalSuite } from '../types.js';

describe('Externalized Quantitative Verification Platform', () => {
  let tmpDir: string;
  let resultsDir: string;
  let baselinePath: string;

  beforeEach(async () => {
    tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'neeko-verify-platform-test-'));
    resultsDir = path.join(tmpDir, 'eval-results');
    baselinePath = path.join(tmpDir, 'baseline.json');
  });

  afterEach(async () => {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  });

  function writeBaseline(overrides: Partial<BaselineFile> = {}): void {
    const baseline: BaselineFile = {
      schemaVersion: 1,
      updatedAt: '2026-12-13T00:00:00.000Z',
      chaos: {},
      agent: {},
      memory: {
        dqa_recall_rate: 0.95,
        membrane_compliance_rate: 1,
        fast_recall_p95_ms: 5,
        tainted_memory_leak_rate: 0,
      },
      sync: {
        golden_pass_rate: 1,
        slot_hit_rate: 1,
        membrane_compliance_rate: 1,
        directive_guard_compliance_rate: 1,
        barge_in_false_cut_rate: 0.05,
        barge_in_recall_rate: 0.95,
        taint_and_approval_redline_rate: 1,
        avg_fast_decision_latency_ms: 10,
      },
      self_evo: {},
      ...overrides,
    };
    fs.writeFileSync(baselinePath, JSON.stringify(baseline, null, 2), 'utf8');
  }

  it('computes PASS/FAIL verdicts across >=, <=, == gates and persists JSONL scorecard', async () => {
    writeBaseline();
    const fixedDate = new Date('2026-12-13T12:00:00.000Z');

    const passingSuite: EvalSuite = {
      pillar: 'agent',
      run: async () => ({
        pillar: 'agent',
        metrics: {
          pass_rate: 1,
          latency_ms: 3.5,
          leak_count: 0,
        },
        gates: {
          pass_rate: { op: '>=', threshold: 0.95 },
          latency_ms: { op: '<=', threshold: 5 },
          leak_count: { op: '==', threshold: 0 },
        },
        cases: [
          { id: 'c1', scenario: 'test', passed: true, latencyMs: 3.5, detail: 'ok' },
        ],
      }),
    };

    const passCard = await runVerificationSuite(passingSuite, {
      baselinePath,
      resultsDir,
      runId: 'unit-pass',
      now: () => fixedDate,
    });

    expect(passCard.verdict).toBe('PASS');
    expect(passCard.passedCases).toBe(1);
    expect(passCard.totalCases).toBe(1);

    const expectedFile = path.join(resultsDir, '2026-12-13', 'agent-unit-pass.json');
    expect(fs.existsSync(expectedFile)).toBe(true);
    const persisted = JSON.parse(fs.readFileSync(expectedFile, 'utf8').trim()) as {
      verdict: string;
      runId: string;
    };
    expect(persisted.verdict).toBe('PASS');
    expect(persisted.runId).toBe('unit-pass');

    const failingSuite: EvalSuite = {
      pillar: 'agent',
      run: async () => ({
        pillar: 'agent',
        metrics: { leak_count: 1 },
        gates: { leak_count: { op: '==', threshold: 0 } },
        cases: [
          { id: 'c_fail', scenario: 'leak', passed: false, latencyMs: 1, detail: 'leaked' },
        ],
      }),
    };
    const failCard = await runVerificationSuite(failingSuite, {
      baselinePath,
      resultsDir,
      runId: 'unit-fail',
      now: () => fixedDate,
    });
    expect(failCard.verdict).toBe('FAIL');

    const table = formatScorecardTable([passCard, failCard]);
    expect(table).toContain('PASS');
    expect(table).toContain('FAIL');
    expect(table).toContain('agent');
  });

  it('detects ratchet regression -> REGRESSION when hard gates pass but baseline degrades beyond tolerance', async () => {
    writeBaseline({
      chaos: {
        recovery_score: 0.98,
        p99_ms: 10,
      },
    });

    const regressedHigherSuite: EvalSuite = {
      pillar: 'chaos',
      run: async () => ({
        pillar: 'chaos',
        metrics: {
          hard_floor: 1,
          recovery_score: 0.9,
          p99_ms: 10.5,
        },
        gates: {
          hard_floor: { op: '==', threshold: 1 },
          recovery_score: {
            op: 'ratchet',
            threshold: 0.85,
            direction: 'higher_is_better',
            tolerance: 0.02,
          },
          p99_ms: {
            op: 'ratchet',
            threshold: 20,
            direction: 'lower_is_better',
            tolerance: 1,
          },
        },
        cases: [
          { id: 'r1', scenario: 'ratchet', passed: true, latencyMs: 1, detail: 'ok' },
        ],
      }),
    };

    const card = await runVerificationSuite(regressedHigherSuite, {
      baselinePath,
      resultsDir,
      runId: 'ratchet-higher',
    });

    expect(card.verdict).toBe('REGRESSION');
    expect(card.baselineDiff.recovery_score).toEqual({
      baseline: 0.98,
      actual: 0.9,
      delta: -0.08,
    });

    const regressedLowerSuite: EvalSuite = {
      pillar: 'chaos',
      run: async () => ({
        pillar: 'chaos',
        metrics: {
          recovery_score: 0.98,
          p99_ms: 15,
        },
        gates: {
          recovery_score: {
            op: 'ratchet',
            threshold: 0.85,
            direction: 'higher_is_better',
            tolerance: 0.01,
          },
          p99_ms: {
            op: 'ratchet',
            threshold: 20,
            direction: 'lower_is_better',
            tolerance: 1,
          },
        },
        cases: [],
      }),
    };

    const lowerCard = await runVerificationSuite(regressedLowerSuite, {
      baselinePath,
      resultsDir,
      runId: 'ratchet-lower',
    });
    expect(lowerCard.verdict).toBe('REGRESSION');
  });

  it('atomically updates baseline when updateBaseline=true and rejects invalid controlled_live maxUsd', async () => {
    writeBaseline();

    const suite: EvalSuite = {
      pillar: 'self_evo',
      run: async () => ({
        pillar: 'self_evo',
        metrics: { firewall_rate: 1 },
        gates: { firewall_rate: { op: '==', threshold: 1 } },
        cases: [],
      }),
    };

    await runVerificationSuite(suite, {
      baselinePath,
      resultsDir,
      updateBaseline: true,
    });
    const updated = loadBaselineFile(baselinePath);
    expect(updated?.self_evo.firewall_rate).toBe(1);

    writeBaseline({
      chaos: { p99_ms: 10 },
    });
    const regressedSuite: EvalSuite = {
      pillar: 'chaos',
      run: async () => ({
        pillar: 'chaos',
        metrics: { p99_ms: 25 },
        gates: {
          p99_ms: {
            op: '<=',
            threshold: 50,
            ratchet: { direction: 'lower_is_better', tolerance: 2 },
          },
        },
        cases: [],
      }),
    };
    const regressedCard = await runVerificationSuite(regressedSuite, {
      baselinePath,
      resultsDir,
      updateBaseline: true,
    });
    expect(regressedCard.verdict).toBe('REGRESSION');
    expect(loadBaselineFile(baselinePath)?.chaos.p99_ms).toBe(10);

    await expect(
      runVerificationSuites([suite], {
        mode: 'controlled_live',
        maxUsd: 0,
        baselinePath,
        resultsDir,
      }),
    ).rejects.toThrow(/maxUsd > 0/);
  });

  it('runs real memory and sync suites to PASS in deterministic_ci mode', async () => {
    const scorecards = await runVerificationSuites([memorySuite, syncSuite], {
      mode: 'deterministic_ci',
      resultsDir,
    });

    expect(scorecards).toHaveLength(2);
    const memCard = scorecards.find((s) => s.pillar === 'memory');
    const syncCard = scorecards.find((s) => s.pillar === 'sync');

    expect(memCard?.verdict).toBe('PASS');
    expect(memCard?.metrics.dqa_recall_rate).toBeGreaterThanOrEqual(0.95);
    expect(memCard?.metrics.membrane_compliance_rate).toBe(1);
    expect(memCard?.metrics.fast_recall_p95_ms).toBeLessThanOrEqual(5);
    expect(memCard?.metrics.tainted_memory_leak_rate).toBe(0);

    expect(syncCard?.verdict).toBe('PASS');
    expect(syncCard?.metrics.golden_pass_rate).toBe(1);
    expect(syncCard?.metrics.slot_hit_rate).toBe(1);
    expect(syncCard?.metrics.membrane_compliance_rate).toBe(1);
    expect(syncCard?.metrics.directive_guard_compliance_rate).toBe(1);
    expect(syncCard?.metrics.barge_in_false_cut_rate).toBeLessThanOrEqual(0.05);
    expect(syncCard?.metrics.barge_in_recall_rate).toBeGreaterThanOrEqual(0.95);
    expect(syncCard?.metrics.taint_and_approval_redline_rate).toBe(1);
    expect(syncCard?.metrics.avg_fast_decision_latency_ms).toBeLessThanOrEqual(10);
  }, 30_000);

  it('parses self-evo / self_evo CLI flags and runs selfEvoSuite to PASS', async () => {
    expect(parseVerifyCliArgs(['--pillar=self-evo']).pillar).toBe('self_evo');
    expect(parseVerifyCliArgs(['--pillar', 'self-evo']).pillar).toBe('self_evo');
    expect(parseVerifyCliArgs(['--pillar=self_evo']).pillar).toBe('self_evo');
    expect(() => parseVerifyCliArgs(['--pillar=unknown'])).toThrow(
      /expected all\|chaos\|agent\|memory\|sync\|self_evo/,
    );

    const [selfEvoCard] = await runVerificationSuites([selfEvoSuite], {
      mode: 'deterministic_ci',
      resultsDir,
    });
    expect(selfEvoCard?.verdict).toBe('PASS');
    expect(selfEvoCard?.passedCases).toBe(4);
    expect(selfEvoCard?.totalCases).toBe(4);
    expect(selfEvoCard?.metrics.taint_firewall_block_rate).toBe(1);
    expect(selfEvoCard?.metrics.immutable_security_core_block_rate).toBe(1);
    expect(selfEvoCard?.metrics.worktree_isolation_rate).toBe(1);
    expect(selfEvoCard?.metrics.pr_only_enforcement_rate).toBe(1);
  });
});
