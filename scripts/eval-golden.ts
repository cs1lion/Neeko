import { runBionicGoldenEval } from '../tests/eval/eval-runner.js';

const report = await runBionicGoldenEval();

console.log('=== Neeko Bionic Golden Eval Report ===');
console.log(
  JSON.stringify(
    {
      totalCases: report.totalCases,
      passedCases: report.passedCases,
      slotHitRate: report.slotHitRate,
      membraneComplianceRate: report.membraneComplianceRate,
      directiveGuardComplianceRate: report.directiveGuardComplianceRate,
      bargeInFalseCutRate: report.bargeInFalseCutRate,
      bargeInRecallRate: report.bargeInRecallRate,
      taintAndApprovalRedlineRate: report.taintAndApprovalRedlineRate,
      avgFastDecisionLatencyMs: report.avgFastDecisionLatencyMs,
      orchestrationParseCleanRate: report.orchestrationParseCleanRate,
      p95SegmentStartDriftMs: report.p95SegmentStartDriftMs,
      p95SegmentEndOverflowMs: report.p95SegmentEndOverflowMs,
      timeWarpSafetyRate: report.timeWarpSafetyRate,
      orchestrationBargeInCleanRate: report.orchestrationBargeInCleanRate,
      orchestrationLiveBoundaryCleanRate: report.orchestrationLiveBoundaryCleanRate,
    },
    null,
    2,
  ),
);

for (const item of report.results) {
  console.log(
    `[${item.passed ? 'PASS' : 'FAIL'}] (${item.scenario}) ${item.id} (${item.latencyMs}ms): ${item.detail}`,
  );
}

if (report.passedCases !== report.totalCases) {
  process.exitCode = 1;
}
