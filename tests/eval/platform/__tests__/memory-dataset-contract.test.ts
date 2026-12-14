import { describe, expect, it } from 'vitest';
import { validateMemoryDataset } from '../../../../scripts/validate-memory-dataset.js';

describe('Neeko-Mem L2 frozen 30-day dataset contract', () => {
  it('passes static consistency, provenance, split, taint and coverage gates', () => {
    const result = validateMemoryDataset({ log: () => {} });

    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.timelineTurns).toBeGreaterThanOrEqual(240);
    expect(result.timelineTurns).toBeLessThanOrEqual(300);
    expect(result.taintedPayloads).toBeGreaterThanOrEqual(20);
    expect(result.queryCount).toBeGreaterThanOrEqual(60);
    expect(result.queryCount).toBeLessThanOrEqual(80);
    expect(result.devCount / result.queryCount).toBeCloseTo(0.6, 10);
    expect(result.holdoutCount).toBe(result.queryCount - result.devCount);
    expect(result.archiveAnchors).toBeGreaterThanOrEqual(2);

    for (let i = 1; i <= 10; i += 1) {
      for (const prefix of ['W', 'R'] as const) {
        const key = `${prefix}${String(i).padStart(2, '0')}`;
        const row = result.coverage[key];
        expect(row, `missing coverage for ${key}`).toBeDefined();
        expect(row?.dev ?? 0).toBeGreaterThan(0);
        expect(row?.holdout ?? 0).toBeGreaterThan(0);
        expect(row?.storyLines.length ?? 0).toBeGreaterThanOrEqual(2);
      }
    }
  });
});
