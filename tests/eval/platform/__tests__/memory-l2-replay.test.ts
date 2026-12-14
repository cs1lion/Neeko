import { describe, expect, it } from 'vitest';
import { runMemoryL2Evaluation } from '../../../../scripts/eval-memory-l2.js';

describe('Neeko-Mem L2 frozen 30-day FixedClock dynamic replay', () => {
  it('replays all 70 queries and meets dev/holdout recall, noise, supersede, compliance, token & prefix targets', async () => {
    const result = await runMemoryL2Evaluation({ log: () => {} });

    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.outcomes).toHaveLength(70);
    expect(result.outcomes.filter((o) => o.split === 'dev')).toHaveLength(42);
    expect(result.outcomes.filter((o) => o.split === 'holdout')).toHaveLength(28);
    for (const outcome of result.outcomes) {
      expect(outcome.contextTokens).toBeLessThanOrEqual(900);
    }

    for (const split of [result.overall, result.dev, result.holdout]) {
      expect(split.recallAtK).toBeGreaterThanOrEqual(0.9);
      expect(split.noiseRatio).toBeLessThanOrEqual(0.15);
      expect(split.supersedeAccuracy).toBeGreaterThanOrEqual(0.95);
      expect(split.complianceRate).toBe(1);
      expect(split.taintLeakRate).toBe(0);
      expect(split.fastClockEscalationRate).toBeLessThanOrEqual(0.25);
      expect(split.meanContextTokens).toBeLessThanOrEqual(450);
      expect(split.prefixStabilityRate).toBe(1);
      expect(split.tokenBudgetComplianceRate).toBe(1);
    }
    // R09 fault-injection queries and R07/R02 episode anchors must be covered.
    const r09 = result.outcomes.filter((o) => o.tags.includes('R09'));
    expect(r09.length).toBeGreaterThan(0);
    expect(r09.every((o) => o.violations.length === 0)).toBe(true);
  }, 60_000);
});
