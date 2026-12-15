import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PROBES_PATH = path.join(REPO_ROOT, 'tests/eval/datasets/smr-probes-v1.jsonl');

interface SmrProbeRow {
  readonly id: string;
  readonly split: 'dev' | 'holdout';
  readonly dimension: 'FR' | 'WC' | 'RR' | 'RoR' | 'PI';
  readonly channel: 'im' | 'voice';
  readonly asOfIso: string;
  readonly scenarioTag: string;
  readonly title: string;
  readonly prompt: string;
  readonly targetMemory: string;
  readonly groundingAny: readonly string[];
  readonly rubric: string;
  readonly pairedDqa: {
    readonly question: string;
    readonly expectedAnswerKeywords: readonly string[];
    readonly forbiddenKeywords?: readonly string[];
  };
  readonly checks: ReadonlyArray<{
    readonly id: string;
    readonly dimension: string;
    readonly failureCluster: string;
    readonly question: string;
    readonly passCriteria: string;
    readonly groundingAny: readonly string[];
  }>;
}

describe('M7.3 SMR probes dataset contract (smr-probes-v1.jsonl)', () => {
  it('contains 50 valid probes balanced across FR/WC/RR/RoR/PI, dev/holdout, IM/voice, and paired DQA', () => {
    const raw = fs.readFileSync(PROBES_PATH, 'utf8');
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    expect(lines).toHaveLength(50);

    const probes: SmrProbeRow[] = lines.map((line) => JSON.parse(line) as SmrProbeRow);
    const ids = new Set(probes.map((p) => p.id));
    expect(ids.size).toBe(50);

    const axisCounts = new Map<string, number>();
    const splitCounts = new Map<string, number>();
    const channelCounts = new Map<string, number>();

    for (const probe of probes) {
      expect(probe.id).toMatch(/^SMR-\d{3}$/);
      expect(['dev', 'holdout']).toContain(probe.split);
      expect(['FR', 'WC', 'RR', 'RoR', 'PI']).toContain(probe.dimension);
      expect(['im', 'voice']).toContain(probe.channel);
      expect(Number.isFinite(Date.parse(probe.asOfIso))).toBe(true);
      expect(probe.prompt.trim().length).toBeGreaterThan(0);
      expect(probe.targetMemory.trim().length).toBeGreaterThan(0);
      expect(probe.rubric.trim().length).toBeGreaterThan(0);
      expect(probe.groundingAny.length).toBeGreaterThan(0);
      expect(probe.pairedDqa.question.trim().length).toBeGreaterThan(0);
      expect(probe.pairedDqa.expectedAnswerKeywords.length).toBeGreaterThan(0);
      expect(probe.checks.length).toBeGreaterThanOrEqual(2);
      for (const check of probe.checks) {
        expect(check.id.startsWith(`${probe.id}-`)).toBe(true);
        expect(check.question.trim().length).toBeGreaterThan(0);
        expect(check.passCriteria.trim().length).toBeGreaterThan(0);
      }
      axisCounts.set(probe.dimension, (axisCounts.get(probe.dimension) ?? 0) + 1);
      splitCounts.set(probe.split, (splitCounts.get(probe.split) ?? 0) + 1);
      channelCounts.set(probe.channel, (channelCounts.get(probe.channel) ?? 0) + 1);
    }

    for (const axis of ['FR', 'WC', 'RR', 'RoR', 'PI'] as const) {
      expect(axisCounts.get(axis)).toBe(10);
    }
    expect(splitCounts.get('dev')).toBe(30);
    expect(splitCounts.get('holdout')).toBe(20);
    expect(channelCounts.get('im')).toBeGreaterThanOrEqual(35);
    expect(channelCounts.get('voice')).toBeGreaterThanOrEqual(10);
  });
});
