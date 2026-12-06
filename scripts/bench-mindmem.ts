import {
  runMemRealScorecard,
  runMindMemLatencyScaleBenchmark,
} from '../apps/brain/src/memreal-bench-kit.js';

async function main(): Promise<void> {
  const scorecard = await runMemRealScorecard();

  console.log('\n=== Neeko MindMem+ MemReal-Bench-Aligned Scorecard ===');
  console.log(
    `Total: ${scorecard.passedCases}/${scorecard.totalCases} | DQA: ${scorecard.dqaPassed}/${scorecard.dqaTotal} | SMR-5: ${scorecard.smrPassed}/${scorecard.smrTotal} | Beyond-MindMem: ${scorecard.beyondPassed}/${scorecard.beyondTotal}`,
  );
  console.log(
    `Paper §4.4 Attribution -> Recall Miss: ${scorecard.recallMissCount} | Realization Failure: ${scorecard.realizationFailureCount} | Prompt Prefix Cache Stable: ${scorecard.promptPrefixCacheStable}`,
  );
  console.log('');
  console.log('| ID | Axis | Pass | Recalled | Stage-B Realized | Latency (ms) | Detail |');
  console.log('| :--- | :--- | :---: | :---: | :---: | :---: | :--- |');
  for (const c of scorecard.cases) {
    console.log(
      `| ${c.id} | ${c.axis} | ${c.passed ? 'PASS' : 'FAIL'} | ${c.recalled} | ${c.realizedInStageB} | ${c.latencyMs.toFixed(4)} | ${c.detail} |`,
    );
  }

  const scales = [1_000, 5_000];
  console.log('\n=== Fast-Clock Latency & Speedup vs MindMem Baselines (1700ms 2B / 3500ms Flash) ===');
  console.log('| Episodes | Slots | Queries | p50 (ms) | p95 (ms) | p99 (ms) | Mean (ms) | QPS | Speedup vs 2B (1.7s) | Speedup vs Flash (3.5s) |');
  console.log('| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |');
  for (const episodeCount of scales) {
    const r = runMindMemLatencyScaleBenchmark({ episodeCount, queryCount: 200 });
    console.log(
      `| ${r.episodeCount} | ${r.slotCount} | ${r.queryCount} | ${r.p50Ms.toFixed(4)} | ${r.p95Ms.toFixed(4)} | ${r.p99Ms.toFixed(4)} | ${r.meanMs.toFixed(4)} | ${r.qps} | ${r.speedupVsMindMem2B}x | ${r.speedupVsMindMemFlash}x |`,
    );
  }
  console.log('');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
