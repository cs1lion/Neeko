import { describe, expect, it } from 'vitest';
import { runBionicGoldenEval } from './eval-runner.js';

describe('Bionic Golden Eval Suite (S1-S5)', () => {
  it('achieves target bionic metrics across all 5 scenarios', async () => {
    const report = await runBionicGoldenEval();

    expect(report.passedCases).toBe(report.totalCases);
    expect(report.slotHitRate).toBe(1);
    expect(report.membraneComplianceRate).toBe(1);
    expect(report.directiveGuardComplianceRate).toBe(1);
    expect(report.bargeInFalseCutRate).toBe(0);
    expect(report.bargeInRecallRate).toBe(1);
    expect(report.taintAndApprovalRedlineRate).toBe(1);
    expect(report.avgFastDecisionLatencyMs).toBeLessThan(10);
  });
});
