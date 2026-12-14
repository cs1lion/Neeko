import { describe, expect, it } from 'vitest';
import { runBionicGoldenEval } from './eval-runner.js';

describe('Bionic Golden Eval Suite (S1-S6)', () => {
  it('achieves target bionic and orchestration metrics across all 6 scenarios', async () => {
    const report = await runBionicGoldenEval();

    expect(report.passedCases).toBe(report.totalCases);
    expect(report.slotHitRate).toBe(1);
    expect(report.membraneComplianceRate).toBe(1);
    expect(report.directiveGuardComplianceRate).toBe(1);
    expect(report.bargeInFalseCutRate).toBe(0);
    expect(report.bargeInRecallRate).toBe(1);
    expect(report.taintAndApprovalRedlineRate).toBe(1);
    expect(report.avgFastDecisionLatencyMs).toBeLessThan(10);
    expect(report.orchestrationParseCleanRate).toBe(1);
    expect(report.p95SegmentStartDriftMs).toBeLessThan(50);
    expect(report.p95SegmentEndOverflowMs).toBeLessThan(120);
    expect(report.timeWarpSafetyRate).toBe(1);
    expect(report.orchestrationBargeInCleanRate).toBe(1);
  });
});
