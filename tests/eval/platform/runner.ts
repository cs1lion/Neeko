import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  BaselineDiffEntry,
  BaselineFile,
  EvalSuite,
  GateEvaluation,
  MetricGateRule,
  RatchetDirection,
  ScorecardVerdict,
  VerificationMode,
  VerificationPillar,
  VerificationScorecard,
} from './types.js';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const DEFAULT_BASELINE_PATH = path.join(REPO_ROOT, 'tests', 'eval', 'baselines', 'main.json');
const DEFAULT_RESULTS_DIR = path.join(REPO_ROOT, '.eval-results');

export interface RunVerificationOptions {
  readonly mode?: VerificationMode;
  readonly maxUsd?: number;
  readonly baselinePath?: string;
  readonly resultsDir?: string;
  readonly updateBaseline?: boolean;
  readonly runId?: string;
  readonly now?: () => Date;
}

function createEmptyBaseline(nowIso: string): BaselineFile {
  return {
    schemaVersion: 1,
    updatedAt: nowIso,
    chaos: {},
    agent: {},
    memory: {},
    sync: {},
    self_evo: {},
  };
}

export function loadBaselineFile(baselinePath = DEFAULT_BASELINE_PATH): BaselineFile | null {
  if (!fs.existsSync(baselinePath)) {
    return null;
  }
  const raw = fs.readFileSync(baselinePath, 'utf8');
  const parsed = JSON.parse(raw) as Partial<BaselineFile>;
  return {
    schemaVersion: typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : 1,
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    chaos: parsed.chaos ? { ...parsed.chaos } : {},
    agent: parsed.agent ? { ...parsed.agent } : {},
    memory: parsed.memory ? { ...parsed.memory } : {},
    sync: parsed.sync ? { ...parsed.sync } : {},
    self_evo: parsed.self_evo ? { ...parsed.self_evo } : {},
  };
}

function writeBaselineAtomically(baselinePath: string, baseline: BaselineFile): void {
  const dir = path.dirname(baselinePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${baselinePath}.tmp.${process.pid}.${crypto.randomUUID().slice(0, 8)}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(baseline, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, baselinePath);
}

function resolveRatchetDirection(rule: MetricGateRule): RatchetDirection {
  if (rule.ratchet) return rule.ratchet.direction;
  if (rule.direction) return rule.direction;
  return rule.op === '<=' ? 'lower_is_better' : 'higher_is_better';
}

function evaluateRatchet(
  actual: number,
  baselineVal: number,
  direction: RatchetDirection,
  tolerance: number,
): { readonly regressed: boolean; readonly detail: string } {
  if (direction === 'lower_is_better') {
    const ceiling = baselineVal + tolerance;
    const regressed = actual > ceiling;
    return {
      regressed,
      detail: regressed
        ? `regressed: actual=${actual} > baseline(${baselineVal})+tol(${tolerance})`
        : `ratchet ok: actual=${actual} <= baseline(${baselineVal})+tol(${tolerance})`,
    };
  }
  const floor = baselineVal - tolerance;
  const regressed = actual < floor;
  return {
    regressed,
    detail: regressed
      ? `regressed: actual=${actual} < baseline(${baselineVal})-tol(${tolerance})`
      : `ratchet ok: actual=${actual} >= baseline(${baselineVal})-tol(${tolerance})`,
  };
}

function evaluateGate(
  metric: string,
  rule: MetricGateRule,
  actual: number | undefined,
  baselineVal: number | undefined,
): { readonly evaluation: GateEvaluation; readonly hardFailed: boolean } {
  if (actual === undefined || !Number.isFinite(actual)) {
    return {
      hardFailed: true,
      evaluation: {
        metric,
        op: rule.op,
        threshold: rule.threshold,
        actual: Number.NaN,
        passed: false,
        regressed: false,
        detail: `missing or non-finite metric "${metric}"`,
      },
    };
  }

  if (rule.op === 'ratchet') {
    const direction = resolveRatchetDirection(rule);
    const tolerance = rule.tolerance ?? 0;
    if (baselineVal !== undefined && Number.isFinite(baselineVal)) {
      const ratchetCheck = evaluateRatchet(actual, baselineVal, direction, tolerance);
      return {
        hardFailed: false,
        evaluation: {
          metric,
          op: rule.op,
          threshold: baselineVal,
          actual,
          passed: !ratchetCheck.regressed,
          regressed: ratchetCheck.regressed,
          detail: ratchetCheck.detail,
        },
      };
    }
    const fallbackPassed =
      direction === 'lower_is_better' ? actual <= rule.threshold : actual >= rule.threshold;
    return {
      hardFailed: !fallbackPassed,
      evaluation: {
        metric,
        op: rule.op,
        threshold: rule.threshold,
        actual,
        passed: fallbackPassed,
        regressed: false,
        detail: fallbackPassed
          ? `no baseline; threshold ok (${actual} vs ${rule.threshold})`
          : `no baseline; threshold failed (${actual} vs ${rule.threshold})`,
      },
    };
  }

  let hardPassed = false;
  if (rule.op === '>=') {
    hardPassed = actual >= rule.threshold;
  } else if (rule.op === '<=') {
    hardPassed = actual <= rule.threshold;
  } else {
    const eqTol = rule.tolerance ?? 1e-9;
    hardPassed = Math.abs(actual - rule.threshold) <= eqTol;
  }

  let regressed = false;
  let detail = `${actual} ${rule.op} ${rule.threshold}`;

  if (rule.ratchet && baselineVal !== undefined && Number.isFinite(baselineVal)) {
    const ratchetCheck = evaluateRatchet(
      actual,
      baselineVal,
      rule.ratchet.direction,
      rule.ratchet.tolerance ?? 0,
    );
    regressed = ratchetCheck.regressed;
    detail = `${detail}; ${ratchetCheck.detail}`;
  }

  return {
    hardFailed: !hardPassed,
    evaluation: {
      metric,
      op: rule.op,
      threshold: rule.threshold,
      actual,
      passed: hardPassed && !regressed,
      regressed,
      detail,
    },
  };
}

function persistScorecard(
  resultsDir: string,
  scorecard: VerificationScorecard,
  nowDate: Date,
): string {
  const dateFolder = nowDate.toISOString().slice(0, 10);
  const outDir = path.join(resultsDir, dateFolder);
  fs.mkdirSync(outDir, { recursive: true });
  const filePath = path.join(outDir, `${scorecard.pillar}-${scorecard.runId}.json`);
  fs.writeFileSync(filePath, `${JSON.stringify(scorecard)}\n`, 'utf8');
  return filePath;
}

export async function runVerificationSuite(
  suite: EvalSuite,
  options: RunVerificationOptions = {},
): Promise<VerificationScorecard> {
  const mode: VerificationMode = options.mode ?? 'deterministic_ci';
  const maxUsd = options.maxUsd ?? 1.0;
  if (mode === 'controlled_live' && (!Number.isFinite(maxUsd) || maxUsd <= 0)) {
    throw new Error(`controlled_live mode requires maxUsd > 0 (received ${String(maxUsd)})`);
  }

  const baselinePath = options.baselinePath ?? DEFAULT_BASELINE_PATH;
  const resultsDir = options.resultsDir ?? DEFAULT_RESULTS_DIR;
  const nowFn = options.now ?? (() => new Date());
  const startDate = nowFn();
  const runId = options.runId ?? `${startDate.toISOString().replace(/[:.]/g, '-')}-${crypto.randomUUID().slice(0, 6)}`;
  const baseline = loadBaselineFile(baselinePath);
  const pillarBaseline: Record<string, number> = baseline?.[suite.pillar] ?? {};

  const t0 = performance.now();
  const output = await suite.run({ mode, maxUsd });
  const durationMs = Number((performance.now() - t0).toFixed(2));
  const estimatedUsd = Number((output.estimatedUsd ?? 0).toFixed(4));

  const gateEvaluations: GateEvaluation[] = [];
  let hardFailed = false;
  let anyRegressed = false;

  if (mode === 'controlled_live' && estimatedUsd > maxUsd) {
    hardFailed = true;
    gateEvaluations.push({
      metric: 'usd_budget_cap',
      op: '<=',
      threshold: maxUsd,
      actual: estimatedUsd,
      passed: false,
      regressed: false,
      detail: `estimatedUsd=${estimatedUsd} exceeded maxUsd=${maxUsd}`,
    });
  }

  for (const [metric, rule] of Object.entries(output.gates)) {
    const { evaluation, hardFailed: gateHardFailed } = evaluateGate(
      metric,
      rule,
      output.metrics[metric],
      pillarBaseline[metric],
    );
    gateEvaluations.push(evaluation);
    if (gateHardFailed) hardFailed = true;
    if (evaluation.regressed) anyRegressed = true;
  }

  if (Object.keys(output.gates).length === 0 && output.cases.some((c) => !c.passed)) {
    hardFailed = true;
  }

  const verdict: ScorecardVerdict = hardFailed ? 'FAIL' : anyRegressed ? 'REGRESSION' : 'PASS';

  const allMetricKeys = new Set([
    ...Object.keys(output.metrics),
    ...Object.keys(output.gates),
  ]);
  const baselineDiff: Record<string, BaselineDiffEntry> = {};
  for (const key of allMetricKeys) {
    const actual = output.metrics[key];
    if (actual === undefined || !Number.isFinite(actual)) continue;
    const baseVal = pillarBaseline[key];
    baselineDiff[key] = {
      baseline: baseVal !== undefined && Number.isFinite(baseVal) ? baseVal : null,
      actual,
      delta:
        baseVal !== undefined && Number.isFinite(baseVal)
          ? Number((actual - baseVal).toFixed(6))
          : null,
    };
  }

  const scorecard: VerificationScorecard = {
    runId,
    timestamp: startDate.toISOString(),
    pillar: suite.pillar,
    mode,
    verdict,
    durationMs,
    estimatedUsd,
    metrics: { ...output.metrics },
    gateEvaluations,
    baselineDiff,
    totalCases: output.cases.length,
    passedCases: output.cases.filter((c) => c.passed).length,
    cases: output.cases,
    ...(output.notes && output.notes.length > 0 ? { notes: output.notes } : {}),
  };

  persistScorecard(resultsDir, scorecard, startDate);

  if (options.updateBaseline && verdict === 'PASS') {
    const nextBaseline = baseline ?? createEmptyBaseline(startDate.toISOString());
    nextBaseline[suite.pillar] = {
      ...nextBaseline[suite.pillar],
      ...output.metrics,
    };
    nextBaseline.updatedAt = startDate.toISOString();
    writeBaselineAtomically(baselinePath, nextBaseline);
  }

  return scorecard;
}

export async function runVerificationSuites(
  suites: readonly EvalSuite[],
  options: RunVerificationOptions = {},
): Promise<VerificationScorecard[]> {
  const scorecards: VerificationScorecard[] = [];
  const baseRunId =
    options.runId ??
    `${(options.now ? options.now() : new Date()).toISOString().replace(/[:.]/g, '-')}-${crypto.randomUUID().slice(0, 6)}`;

  for (const suite of suites) {
    const card = await runVerificationSuite(suite, {
      ...options,
      runId: baseRunId,
    });
    scorecards.push(card);
  }

  return scorecards;
}

function padCell(value: string, width: number): string {
  return value.length >= width ? value : `${value}${' '.repeat(width - value.length)}`;
}

export function formatScorecardTable(scorecards: readonly VerificationScorecard[]): string {
  if (scorecards.length === 0) {
    return '(no scorecards)';
  }

  const rows = scorecards.map((sc) => {
    const failedGates = sc.gateEvaluations.filter((g) => !g.passed).map((g) => g.metric);
    const gateSummary =
      failedGates.length === 0
        ? `${sc.gateEvaluations.length}/${sc.gateEvaluations.length} gates ok`
        : `failed: ${failedGates.join(', ')}`;
    return {
      pillar: sc.pillar,
      mode: sc.mode,
      verdict: sc.verdict,
      cases: `${sc.passedCases}/${sc.totalCases}`,
      duration: `${sc.durationMs.toFixed(1)}ms`,
      usd: `$${sc.estimatedUsd.toFixed(2)}`,
      gates: gateSummary,
    };
  });

  const headers = {
    pillar: 'PILLAR',
    mode: 'MODE',
    verdict: 'VERDICT',
    cases: 'CASES',
    duration: 'DURATION',
    usd: 'USD',
    gates: 'GATES',
  };

  const widths = {
    pillar: Math.max(headers.pillar.length, ...rows.map((r) => r.pillar.length)),
    mode: Math.max(headers.mode.length, ...rows.map((r) => r.mode.length)),
    verdict: Math.max(headers.verdict.length, ...rows.map((r) => r.verdict.length)),
    cases: Math.max(headers.cases.length, ...rows.map((r) => r.cases.length)),
    duration: Math.max(headers.duration.length, ...rows.map((r) => r.duration.length)),
    usd: Math.max(headers.usd.length, ...rows.map((r) => r.usd.length)),
    gates: Math.max(headers.gates.length, ...rows.map((r) => r.gates.length)),
  };

  const formatRow = (r: typeof headers): string =>
    [
      padCell(r.pillar, widths.pillar),
      padCell(r.mode, widths.mode),
      padCell(r.verdict, widths.verdict),
      padCell(r.cases, widths.cases),
      padCell(r.duration, widths.duration),
      padCell(r.usd, widths.usd),
      padCell(r.gates, widths.gates),
    ].join(' | ');

  const headerLine = formatRow(headers);
  const sepLine = '-'.repeat(headerLine.length);
  const lines = [headerLine, sepLine, ...rows.map(formatRow)];

  lines.push('');
  for (const sc of scorecards) {
    const metricParts = Object.entries(sc.metrics).map(([k, v]) => {
      const diff = sc.baselineDiff[k];
      const deltaStr =
        diff && diff.delta !== null
          ? ` (${diff.delta >= 0 ? '+' : ''}${diff.delta})`
          : '';
      return `${k}=${v}${deltaStr}`;
    });
    lines.push(`[${sc.pillar}:${sc.verdict}] ${metricParts.join(' | ')}`);
  }

  return lines.join('\n');
}

export type { VerificationPillar };
