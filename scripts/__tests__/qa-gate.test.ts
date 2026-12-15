import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'rendering-lab', 'qa-gate.mjs');

interface GateCheck {
  id: string;
  caseId?: string;
  kind: string;
  passed: boolean;
  severity: string;
  baseline: unknown;
  candidate: unknown;
  delta?: number;
  message: string;
}

interface GateReport {
  generatedAt: string;
  baselineDir: string | null;
  candidateDir: string | null;
  thresholds: Record<string, number>;
  passed: boolean;
  summary: { casesCompared: number; failures: number; warnings: number };
  checks: GateCheck[];
}

interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
}

function runGate(args: string[]): RunResult {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    const failure = err as { status?: number | null; stdout?: unknown; stderr?: unknown };
    return {
      status: typeof failure.status === 'number' ? failure.status : -1,
      stdout: typeof failure.stdout === 'string' ? failure.stdout : String(failure.stdout ?? ''),
      stderr: typeof failure.stderr === 'string' ? failure.stderr : String(failure.stderr ?? ''),
    };
  }
}

type Rgb = [number, number, number];

interface CaseSpec {
  id: string;
  width?: number;
  height?: number;
  dc?: number;
  tris?: string | number;
  foregroundPct?: number;
  meanRGB?: Rgb;
  clippedAnyChannelPct?: number;
  hairNeutralBrightPct?: number;
  faceMeanRGB?: Rgb;
}

interface PairSpec {
  comparable?: boolean;
  meanAbsDiff?: number;
}

interface ArtifactOptions {
  cases?: CaseSpec[];
  omittedCaseIds?: string[];
  metricsMissingCaseIds?: string[];
  extraCases?: CaseSpec[];
  consoleErrors?: string[];
  exceptions?: string[];
  pairs?: Record<string, PairSpec> | null;
}

const BASELINE_CASES: CaseSpec[] = [
  {
    id: 'front_full',
    width: 1080,
    height: 852,
    dc: 61,
    tris: '167,293',
    foregroundPct: 43.69,
    meanRGB: [73.2, 75.45, 99.44],
    clippedAnyChannelPct: 0,
  },
  {
    id: 'face_closeup',
    width: 1080,
    height: 852,
    dc: 61,
    tris: '167,293',
    foregroundPct: 46.47,
    meanRGB: [86.83, 89.02, 109.84],
    clippedAnyChannelPct: 0,
    hairNeutralBrightPct: 8.793,
    faceMeanRGB: [127.22, 113.81, 113.36],
  },
];

const DEFAULT_PAIRS: Record<string, PairSpec> = {
  face_closeup__vs__expr_happy: { comparable: true, meanAbsDiff: 1.0 },
};

function writeArtifacts(dir: string, options: ArtifactOptions = {}): void {
  fs.mkdirSync(dir, { recursive: true });
  const cases = [...(options.cases ?? BASELINE_CASES), ...(options.extraCases ?? [])];
  const omitted = new Set(options.omittedCaseIds ?? []);
  const metricsMissing = new Set(options.metricsMissingCaseIds ?? []);
  const presentCases = cases.filter((spec) => !omitted.has(spec.id));

  const manifestCases = presentCases.map((spec) => ({
    id: spec.id,
    request: { id: spec.id },
    file: `fixtures/${spec.id}.png`,
    bytes: 1234,
    png: { width: spec.width ?? 1080, height: spec.height ?? 852 },
    state: { telemetry: { fps: 116, dc: spec.dc ?? 61, tris: spec.tris ?? '167,293' } },
  }));

  const metricsCases = presentCases
    .filter((spec) => !metricsMissing.has(spec.id))
    .map((spec) => {
      const record: Record<string, unknown> = {
        id: spec.id,
        width: spec.width ?? 1080,
        height: spec.height ?? 852,
        foregroundPct: spec.foregroundPct ?? 43.69,
        foreground: {
          meanRGB: spec.meanRGB ?? [73.2, 75.45, 99.44],
          clippedAnyChannelPct: spec.clippedAnyChannelPct ?? 0,
        },
        telemetry: { fps: 116, dc: spec.dc ?? 61, tris: spec.tris ?? '167,293' },
      };
      if (spec.hairNeutralBrightPct !== undefined) {
        record.hairCrown = { neutralBrightPct: spec.hairNeutralBrightPct };
      }
      if (spec.faceMeanRGB !== undefined) {
        record.faceSkin = { meanRGB: spec.faceMeanRGB };
      }
      return record;
    });

  const manifest = {
    capturedAt: '2026-01-01T00:00:00.000Z',
    url: 'http://127.0.0.1:5178',
    viewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
    consoleErrors: options.consoleErrors ?? [],
    exceptions: options.exceptions ?? [],
    cases: manifestCases,
  };
  const metrics: Record<string, unknown> = {
    qaDir: dir.replaceAll('\\', '/'),
    capturedAt: '2026-01-01T00:00:00.000Z',
    cases: metricsCases,
  };
  if (options.pairs !== null) {
    metrics.pairs = options.pairs ?? DEFAULT_PAIRS;
  }
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'metrics.json'), JSON.stringify(metrics, null, 2), 'utf8');
}

function readReport(outDir: string): GateReport {
  return JSON.parse(fs.readFileSync(path.join(outDir, 'gate-report.json'), 'utf8')) as GateReport;
}

function withCase(cases: CaseSpec[], id: string, patch: Partial<CaseSpec>): CaseSpec[] {
  return cases.map((spec) => (spec.id === id ? { ...spec, ...patch } : spec));
}

function failedIds(report: GateReport): string[] {
  return report.checks.filter((check) => !check.passed).map((check) => check.id);
}

function withTempDir(run: (tmp: string) => void): void {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-qa-gate-'));
  try {
    run(tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
}

describe('scripts/rendering-lab/qa-gate.mjs', () => {
  it('passes identical baseline and candidate (exit 0) and writes default reports into the candidate dir', () => {
    withTempDir((tmp) => {
      const baseline = path.join(tmp, 'baseline');
      const candidate = path.join(tmp, 'candidate');
      writeArtifacts(baseline);
      writeArtifacts(candidate);

      const result = runGate(['--baseline', baseline, '--candidate', candidate]);

      expect(result.status).toBe(0);
      const report = readReport(candidate);
      expect(report.passed).toBe(true);
      expect(report.summary).toEqual({ casesCompared: 2, failures: 0, warnings: 0 });
      expect(report.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(report.baselineDir).toBe(baseline.replaceAll('\\', '/'));
      expect(report.candidateDir).toBe(candidate.replaceAll('\\', '/'));
      expect(report.thresholds.maxDc).toBe(90);
      expect(report.thresholds.dcRelativeMax).toBe(0.1);
      expect(report.thresholds.trisRelativeMax).toBe(0.015);
      expect(report.thresholds.clippedMaxPct).toBe(0);
      expect(report.thresholds.meanRgbMaxAbsDelta).toBe(12);
      expect(report.thresholds.foregroundPctMaxAbsDelta).toBe(3);
      expect(report.thresholds.hairBrightMaxAbsDelta).toBe(1.5);
      expect(report.thresholds.faceRgbMaxAbsDelta).toBe(8);
      expect(report.thresholds.pairDiffRelativeMax).toBe(0.25);

      const checkIds = report.checks.map((check) => check.id);
      expect(checkIds).toContain('runtimeErrors');
      expect(checkIds).toContain('caseCoverage');
      expect(checkIds).toContain('front_full:dimensions');
      expect(checkIds).toContain('front_full:telemetry:dcRelative');
      expect(checkIds).toContain('front_full:telemetry:dcMax');
      expect(checkIds).toContain('front_full:telemetry:trisRelative');
      expect(checkIds).toContain('front_full:image:clippedAnyChannelPct');
      expect(checkIds).toContain('front_full:image:foregroundMeanRgb');
      expect(checkIds).toContain('front_full:image:foregroundPct');
      expect(checkIds).toContain('face_closeup:image:hairCrownNeutralBrightPct');
      expect(checkIds).toContain('face_closeup:image:faceSkinMeanRgb');
      expect(checkIds).toContain('pairs:face_closeup__vs__expr_happy');
      expect(report.checks.every((check) => check.passed)).toBe(true);

      expect(fs.existsSync(path.join(candidate, 'gate-report.json'))).toBe(true);
      const markdown = fs.readFileSync(path.join(candidate, 'gate-report.md'), 'utf8');
      expect(markdown).toContain('**PASS**');
      expect(markdown).toContain('runtimeErrors');
      expect(markdown).toContain('## Thresholds');
    });
  });

  it('fails on candidate runtime errors (exit 1) and honors --out', () => {
    withTempDir((tmp) => {
      const baseline = path.join(tmp, 'baseline');
      const candidate = path.join(tmp, 'candidate');
      const out = path.join(tmp, 'out');
      writeArtifacts(baseline);
      writeArtifacts(candidate, {
        consoleErrors: ['TypeError: boom'],
        exceptions: ['Error: thrown in frame loop'],
      });

      const result = runGate(['--baseline', baseline, '--candidate', candidate, '--out', out]);

      expect(result.status).toBe(1);
      const report = readReport(out);
      expect(report.passed).toBe(false);
      const runtimeCheck = report.checks.find((check) => check.id === 'runtimeErrors');
      expect(runtimeCheck?.passed).toBe(false);
      expect(runtimeCheck?.candidate).toEqual({ consoleErrors: 1, exceptions: 1 });
      expect(report.summary.failures).toBe(1);
      expect(fs.existsSync(path.join(candidate, 'gate-report.json'))).toBe(false);
      expect(fs.existsSync(path.join(out, 'gate-report.md'))).toBe(true);
    });
  });

  it('fails when candidate telemetry exceeds maxDc or regresses DC/tris relative to baseline', () => {
    withTempDir((tmp) => {
      const baseline = path.join(tmp, 'baseline');
      const candidate = path.join(tmp, 'candidate');
      const out = path.join(tmp, 'out');
      writeArtifacts(baseline);
      const candidateCases = withCase(BASELINE_CASES, 'front_full', { dc: 95, tris: '170,000' });
      writeArtifacts(candidate, { cases: candidateCases });

      const result = runGate(['--baseline', baseline, '--candidate', candidate, '--out', out]);

      expect(result.status).toBe(1);
      const report = readReport(out);
      expect(report.passed).toBe(false);
      const failed = failedIds(report);
      expect(failed).toContain('front_full:telemetry:dcMax');
      expect(failed).toContain('front_full:telemetry:dcRelative');
      expect(failed).toContain('front_full:telemetry:trisRelative');
      expect(failed).not.toContain('face_closeup:telemetry:dcMax');
      const dcMaxCheck = report.checks.find((check) => check.id === 'front_full:telemetry:dcMax');
      expect(dcMaxCheck?.baseline).toBe(61);
      expect(dcMaxCheck?.candidate).toBe(95);
    });
  });

  it('fails on a missing baseline case (exit 1)', () => {
    withTempDir((tmp) => {
      const baseline = path.join(tmp, 'baseline');
      const candidate = path.join(tmp, 'candidate');
      const out = path.join(tmp, 'out');
      writeArtifacts(baseline);
      writeArtifacts(candidate, { omittedCaseIds: ['face_closeup'] });

      const result = runGate(['--baseline', baseline, '--candidate', candidate, '--out', out]);

      expect(result.status).toBe(1);
      const report = readReport(out);
      expect(report.passed).toBe(false);
      expect(report.summary.casesCompared).toBe(1);
      const coverage = report.checks.find((check) => check.id === 'caseCoverage');
      expect(coverage?.passed).toBe(false);
      expect(coverage?.message).toContain('face_closeup');
    });
  });

  it('fails on a PNG dimension mismatch (exit 1)', () => {
    withTempDir((tmp) => {
      const baseline = path.join(tmp, 'baseline');
      const candidate = path.join(tmp, 'candidate');
      const out = path.join(tmp, 'out');
      writeArtifacts(baseline);
      const candidateCases = withCase(BASELINE_CASES, 'front_full', { width: 1080, height: 853 });
      writeArtifacts(candidate, { cases: candidateCases });

      const result = runGate(['--baseline', baseline, '--candidate', candidate, '--out', out]);

      expect(result.status).toBe(1);
      const report = readReport(out);
      const failed = failedIds(report);
      expect(failed).toEqual(['front_full:dimensions']);
      const dimsCheck = report.checks.find((check) => check.id === 'front_full:dimensions');
      expect(dimsCheck?.baseline).toEqual({ width: 1080, height: 852 });
      expect(dimsCheck?.candidate).toEqual({ width: 1080, height: 853 });
    });
  });

  it('fails on clipped pixels, RGB/Pct/hair/skin drift, and pair drift', () => {
    withTempDir((tmp) => {
      const baseline = path.join(tmp, 'baseline');
      const candidate = path.join(tmp, 'candidate');
      const out = path.join(tmp, 'out');
      writeArtifacts(baseline);
      let candidateCases = withCase(BASELINE_CASES, 'front_full', {
        clippedAnyChannelPct: 0.5,
        meanRGB: [93.2, 75.45, 99.44],
        foregroundPct: 47.69,
      });
      candidateCases = withCase(candidateCases, 'face_closeup', {
        hairNeutralBrightPct: 11.793,
        faceMeanRGB: [137.22, 113.81, 113.36],
      });
      writeArtifacts(candidate, {
        cases: candidateCases,
        pairs: { face_closeup__vs__expr_happy: { comparable: true, meanAbsDiff: 2.0 } },
      });

      const result = runGate(['--baseline', baseline, '--candidate', candidate, '--out', out]);

      expect(result.status).toBe(1);
      const report = readReport(out);
      expect(report.passed).toBe(false);
      expect(report.summary.failures).toBe(6);
      const failed = failedIds(report);
      expect(failed).toContain('front_full:image:clippedAnyChannelPct');
      expect(failed).toContain('front_full:image:foregroundMeanRgb');
      expect(failed).toContain('front_full:image:foregroundPct');
      expect(failed).toContain('face_closeup:image:hairCrownNeutralBrightPct');
      expect(failed).toContain('face_closeup:image:faceSkinMeanRgb');
      expect(failed).toContain('pairs:face_closeup__vs__expr_happy');
    });
  });

  it('passes when threshold overrides relax every violation (exit 0)', () => {
    withTempDir((tmp) => {
      const baseline = path.join(tmp, 'baseline');
      const candidate = path.join(tmp, 'candidate');
      const defaultOut = path.join(tmp, 'out-default');
      const overrideOut = path.join(tmp, 'out-override');
      const thresholdsFile = path.join(tmp, 'thresholds.json');
      writeArtifacts(baseline);
      let candidateCases = withCase(BASELINE_CASES, 'front_full', {
        dc: 95,
        clippedAnyChannelPct: 0.5,
        meanRGB: [93.2, 75.45, 99.44],
        foregroundPct: 47.69,
      });
      candidateCases = withCase(candidateCases, 'face_closeup', {
        hairNeutralBrightPct: 11.793,
        faceMeanRGB: [137.22, 113.81, 113.36],
      });
      writeArtifacts(candidate, {
        cases: candidateCases,
        pairs: { face_closeup__vs__expr_happy: { comparable: true, meanAbsDiff: 1.3 } },
      });
      const overrides = {
        maxDc: 100,
        dcRelativeMax: 0.6,
        trisRelativeMax: 0.015,
        clippedMaxPct: 1,
        meanRgbMaxAbsDelta: 25,
        foregroundPctMaxAbsDelta: 5,
        hairBrightMaxAbsDelta: 4,
        faceRgbMaxAbsDelta: 12,
        pairDiffRelativeMax: 0.4,
      };
      fs.writeFileSync(thresholdsFile, JSON.stringify(overrides), 'utf8');

      const defaultResult = runGate(['--baseline', baseline, '--candidate', candidate, '--out', defaultOut]);
      expect(defaultResult.status).toBe(1);
      expect(readReport(defaultOut).passed).toBe(false);

      const overrideResult = runGate([
        '--baseline',
        baseline,
        '--candidate',
        candidate,
        '--thresholds',
        thresholdsFile,
        '--out',
        overrideOut,
      ]);

      expect(overrideResult.status).toBe(0);
      const report = readReport(overrideOut);
      expect(report.passed).toBe(true);
      expect(report.summary).toEqual({ casesCompared: 2, failures: 0, warnings: 0 });
      expect(report.thresholds).toEqual(overrides);
    });
  });

  it('skips pairs when absent in both, and fails missing candidate pairs unless --allow-missing-pairs', () => {
    withTempDir((tmp) => {
      const baselineNoPairs = path.join(tmp, 'baseline-no-pairs');
      const candidateNoPairs = path.join(tmp, 'candidate-no-pairs');
      const outSkip = path.join(tmp, 'out-skip');
      writeArtifacts(baselineNoPairs, { pairs: null });
      writeArtifacts(candidateNoPairs, { pairs: null });

      const skipResult = runGate([
        '--baseline',
        baselineNoPairs,
        '--candidate',
        candidateNoPairs,
        '--out',
        outSkip,
      ]);
      expect(skipResult.status).toBe(0);
      const skipReport = readReport(outSkip);
      expect(skipReport.passed).toBe(true);
      expect(skipReport.summary.warnings).toBe(1);
      const skipCheck = skipReport.checks.find((check) => check.id === 'pairs');
      expect(skipCheck?.passed).toBe(true);
      expect(skipCheck?.severity).toBe('warn');
      expect(skipCheck?.message).toContain('skipped');

      const baseline = path.join(tmp, 'baseline');
      const candidate = path.join(tmp, 'candidate');
      const strictOut = path.join(tmp, 'out-strict');
      const allowedOut = path.join(tmp, 'out-allowed');
      writeArtifacts(baseline);
      writeArtifacts(candidate, { pairs: null });

      const strictResult = runGate(['--baseline', baseline, '--candidate', candidate, '--out', strictOut]);
      expect(strictResult.status).toBe(1);
      const strictReport = readReport(strictOut);
      expect(failedIds(strictReport)).toContain('pairs:face_closeup__vs__expr_happy:missing');

      const allowedResult = runGate([
        '--baseline',
        baseline,
        '--candidate',
        candidate,
        '--out',
        allowedOut,
        '--allow-missing-pairs',
      ]);
      expect(allowedResult.status).toBe(0);
      const allowedReport = readReport(allowedOut);
      expect(allowedReport.passed).toBe(true);
      expect(allowedReport.summary.warnings).toBe(1);
      const missingCheck = allowedReport.checks.find(
        (check) => check.id === 'pairs:face_closeup__vs__expr_happy:missing',
      );
      expect(missingCheck?.passed).toBe(true);
      expect(missingCheck?.severity).toBe('warn');
    });
  });

  it('warns but passes on extra candidate cases not present in the baseline', () => {
    withTempDir((tmp) => {
      const baseline = path.join(tmp, 'baseline');
      const candidate = path.join(tmp, 'candidate');
      const out = path.join(tmp, 'out');
      writeArtifacts(baseline);
      writeArtifacts(candidate, { extraCases: [{ id: 'extra_case' }] });

      const result = runGate(['--baseline', baseline, '--candidate', candidate, '--out', out]);

      expect(result.status).toBe(0);
      const report = readReport(out);
      expect(report.passed).toBe(true);
      expect(report.summary.casesCompared).toBe(2);
      expect(report.summary.warnings).toBe(1);
      const extraCheck = report.checks.find((check) => check.id === 'caseCoverage:extra');
      expect(extraCheck?.passed).toBe(true);
      expect(extraCheck?.severity).toBe('warn');
      expect(extraCheck?.candidate).toEqual(['extra_case']);
    });
  });

  it('exits 2 on usage, missing-file, and parse errors', () => {
    withTempDir((tmp) => {
      const baseline = path.join(tmp, 'baseline');
      const candidate = path.join(tmp, 'candidate');
      const out = path.join(tmp, 'out');
      writeArtifacts(baseline);
      writeArtifacts(candidate);

      const noArgs = runGate([]);
      expect(noArgs.status).toBe(2);
      expect(noArgs.stderr).toContain('Missing required option');

      const missingCandidateArg = runGate(['--baseline', baseline]);
      expect(missingCandidateArg.status).toBe(2);

      const unknownFlag = runGate(['--baseline', baseline, '--candidate', candidate, '--bogus']);
      expect(unknownFlag.status).toBe(2);
      expect(unknownFlag.stderr).toContain('Unknown option');

      const missingDir = runGate([
        '--baseline',
        path.join(tmp, 'does-not-exist'),
        '--candidate',
        candidate,
        '--out',
        out,
      ]);
      expect(missingDir.status).toBe(2);
      expect(fs.existsSync(path.join(out, 'gate-report.json'))).toBe(false);

      const badThresholds = path.join(tmp, 'bad-thresholds.json');
      fs.writeFileSync(badThresholds, JSON.stringify({ maxDc: -1 }), 'utf8');
      const invalidThresholds = runGate([
        '--baseline',
        baseline,
        '--candidate',
        candidate,
        '--thresholds',
        badThresholds,
        '--out',
        out,
      ]);
      expect(invalidThresholds.status).toBe(2);
      expect(invalidThresholds.stderr).toContain('Invalid thresholds file');

      const brokenDir = path.join(tmp, 'broken');
      fs.mkdirSync(brokenDir, { recursive: true });
      fs.writeFileSync(path.join(brokenDir, 'manifest.json'), '{not valid json', 'utf8');
      fs.writeFileSync(path.join(brokenDir, 'metrics.json'), '{}', 'utf8');
      const invalidJson = runGate(['--baseline', baseline, '--candidate', brokenDir, '--out', out]);
      expect(invalidJson.status).toBe(2);
      expect(invalidJson.stderr).toContain('Invalid JSON');
    });
  });
});
