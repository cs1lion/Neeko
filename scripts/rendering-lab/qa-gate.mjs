#!/usr/bin/env node
/**
 * Rendering Lab QA threshold gate (G2-7, zero npm dependencies, Node 22+).
 *
 * Compares a candidate QA capture directory against a baseline directory. Each
 * directory must contain manifest.json + metrics.json as produced by
 * scripts/rendering-lab/qa-capture.mjs and scripts/rendering-lab/qa-analyze.py.
 *
 * Usage:
 *   node scripts/rendering-lab/qa-gate.mjs --baseline <dir> --candidate <dir>
 *     [--thresholds <json file>] [--out <dir>] [--allow-missing-pairs]
 *
 * Outputs (documented default):
 *   <out>/gate-report.json + <out>/gate-report.md
 *   --out defaults to the candidate directory. Pass --out to write reports into
 *   a temporary/report directory instead of an evidence directory.
 *   --allow-missing-pairs downgrades baseline pairs that are absent from the
 *   candidate metrics to warnings instead of failures.
 *
 * Exit codes: 0 = pass, 1 = gate failure(s), 2 = usage / IO / parse error.
 *
 * Thresholds JSON (all optional, non-negative finite numbers):
 *   maxDc (90), dcRelativeMax (0.10), trisRelativeMax (0.015),
 *   clippedMaxPct (0.0), meanRgbMaxAbsDelta (12),
 *   foregroundPctMaxAbsDelta (3), hairBrightMaxAbsDelta (1.5),
 *   faceRgbMaxAbsDelta (8), pairDiffRelativeMax (0.25)
 *
 * Pure entry point for programmatic use:
 *   evaluateQaGate(baselineManifest, baselineMetrics, candidateManifest,
 *     candidateMetrics, thresholds?, options?)
 *   options?: { allowMissingPairs?: boolean, baselineDir?: string|null, candidateDir?: string|null }
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_THRESHOLDS = Object.freeze({
  maxDc: 90,
  dcRelativeMax: 0.1,
  trisRelativeMax: 0.015,
  clippedMaxPct: 0,
  meanRgbMaxAbsDelta: 12,
  foregroundPctMaxAbsDelta: 3,
  hairBrightMaxAbsDelta: 1.5,
  faceRgbMaxAbsDelta: 8,
  pairDiffRelativeMax: 0.25,
});

const USAGE = `Usage: node scripts/rendering-lab/qa-gate.mjs --baseline <dir> --candidate <dir> [--thresholds <json file>] [--out <dir>] [--allow-missing-pairs]

Compares a candidate QA capture (manifest.json + metrics.json) against a baseline.
Writes <out>/gate-report.json and <out>/gate-report.md; --out defaults to the candidate directory.
--allow-missing-pairs downgrades missing baseline pairs to warnings instead of failures.
Exit codes: 0 = pass, 1 = gate failure(s), 2 = usage/IO/parse error.`;

const EPSILON = 1e-9;

class CliError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CliError';
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseNumberLike(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const cleaned = value.trim().replaceAll(',', '');
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function round(value, digits = 4) {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function fmtNum(value, digits = 4) {
  if (value === null || value === undefined) return 'n/a';
  if (typeof value !== 'number' || !Number.isFinite(value)) return String(value);
  return String(Number(value.toFixed(digits)));
}

function parseRgb(value) {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const channels = value.map((item) => parseNumberLike(item));
  if (channels.some((item) => item === null)) return null;
  return channels;
}

function normalizeThresholds(input) {
  if (input === undefined || input === null) return { ...DEFAULT_THRESHOLDS };
  if (!isRecord(input)) throw new Error('thresholds must be a JSON object');
  const out = { ...DEFAULT_THRESHOLDS };
  for (const key of Object.keys(DEFAULT_THRESHOLDS)) {
    if (!(key in input)) continue;
    const raw = input[key];
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
      throw new Error(`threshold "${key}" must be a non-negative finite number, got: ${JSON.stringify(raw)}`);
    }
    out[key] = raw;
  }
  return out;
}

function addCheck(checks, fields) {
  const {
    id,
    caseId,
    kind,
    passed,
    baseline = null,
    candidate = null,
    delta,
    message,
    severity,
  } = fields;
  const check = {
    id,
    ...(caseId !== undefined ? { caseId } : {}),
    kind,
    passed: Boolean(passed),
    baseline,
    candidate,
    ...(delta !== undefined ? { delta } : {}),
    message,
    severity: severity ?? (passed ? 'ok' : 'error'),
  };
  checks.push(check);
  return check;
}

function addSkip(checks, fields) {
  return addCheck(checks, { ...fields, passed: true, severity: 'warn' });
}

function collectCases(source) {
  const rawList = isRecord(source) && Array.isArray(source.cases) ? source.cases : [];
  const list = [];
  const byId = new Map();
  for (const item of rawList) {
    if (!isRecord(item) || typeof item.id !== 'string' || item.id.length === 0) continue;
    if (byId.has(item.id)) continue;
    byId.set(item.id, item);
    list.push(item);
  }
  return { list, byId };
}

function resolveDimensions(manifestCase, metricCase) {
  const png = manifestCase?.png;
  if (isRecord(png)) {
    const width = parseNumberLike(png.width);
    const height = parseNumberLike(png.height);
    if (width !== null && height !== null && width > 0 && height > 0) return { width, height };
  }
  if (isRecord(metricCase)) {
    const width = parseNumberLike(metricCase.width);
    const height = parseNumberLike(metricCase.height);
    if (width !== null && height !== null && width > 0 && height > 0) return { width, height };
  }
  return null;
}

function resolveTelemetry(manifestCase, metricCase) {
  const fromManifest = isRecord(manifestCase?.state?.telemetry) ? manifestCase.state.telemetry : null;
  const fromMetrics = isRecord(metricCase?.telemetry) ? metricCase.telemetry : null;
  if (!fromManifest && !fromMetrics) return null;
  const dc = parseNumberLike(fromManifest?.dc) ?? parseNumberLike(fromMetrics?.dc);
  const tris = parseNumberLike(fromManifest?.tris) ?? parseNumberLike(fromMetrics?.tris);
  if (dc === null && tris === null) return null;
  return { dc, tris };
}

function evaluateTelemetry(checks, { caseId, baselineTelemetry, candidateTelemetry, thresholds }) {
  if (
    !candidateTelemetry ||
    (candidateTelemetry.dc === null && candidateTelemetry.tris === null)
  ) {
    addSkip(checks, {
      id: `${caseId}:telemetry`,
      caseId,
      kind: 'telemetry',
      baseline: baselineTelemetry,
      candidate: null,
      message: 'telemetry check skipped: candidate telemetry missing',
    });
    return;
  }

  if (candidateTelemetry.dc !== null) {
    if (baselineTelemetry && baselineTelemetry.dc !== null) {
      const factor = 1 + thresholds.dcRelativeMax;
      const limit = baselineTelemetry.dc * factor;
      const passed = candidateTelemetry.dc <= limit + EPSILON;
      addCheck(checks, {
        id: `${caseId}:telemetry:dcRelative`,
        caseId,
        kind: 'telemetry',
        passed,
        baseline: baselineTelemetry.dc,
        candidate: candidateTelemetry.dc,
        delta: round(candidateTelemetry.dc - baselineTelemetry.dc),
        message: passed
          ? `DC ${fmtNum(candidateTelemetry.dc)} <= baseline ${fmtNum(baselineTelemetry.dc)} x ${fmtNum(factor)} (${fmtNum(limit)})`
          : `DC ${fmtNum(candidateTelemetry.dc)} > baseline ${fmtNum(baselineTelemetry.dc)} x ${fmtNum(factor)} (${fmtNum(limit)})`,
      });
    } else {
      addSkip(checks, {
        id: `${caseId}:telemetry:dcRelative`,
        caseId,
        kind: 'telemetry',
        baseline: baselineTelemetry?.dc ?? null,
        candidate: candidateTelemetry.dc,
        message: 'DC relative check skipped: baseline telemetry missing',
      });
    }

    const maxPassed = candidateTelemetry.dc <= thresholds.maxDc + EPSILON;
    const baselineDc = baselineTelemetry?.dc ?? null;
    addCheck(checks, {
      id: `${caseId}:telemetry:dcMax`,
      caseId,
      kind: 'telemetry',
      passed: maxPassed,
      baseline: baselineDc,
      candidate: candidateTelemetry.dc,
      ...(baselineDc !== null ? { delta: round(candidateTelemetry.dc - baselineDc) } : {}),
      message: maxPassed
        ? `DC ${fmtNum(candidateTelemetry.dc)} <= maxDc ${fmtNum(thresholds.maxDc)}`
        : `DC ${fmtNum(candidateTelemetry.dc)} > maxDc ${fmtNum(thresholds.maxDc)}`,
    });
  } else if (baselineTelemetry && baselineTelemetry.dc !== null) {
    addSkip(checks, {
      id: `${caseId}:telemetry:dcRelative`,
      caseId,
      kind: 'telemetry',
      baseline: baselineTelemetry.dc,
      candidate: null,
      message: 'DC check skipped: candidate DC missing',
    });
  }

  if (candidateTelemetry.tris !== null) {
    if (baselineTelemetry && baselineTelemetry.tris !== null) {
      const factor = 1 + thresholds.trisRelativeMax;
      const limit = baselineTelemetry.tris * factor;
      const passed = candidateTelemetry.tris <= limit + EPSILON;
      addCheck(checks, {
        id: `${caseId}:telemetry:trisRelative`,
        caseId,
        kind: 'telemetry',
        passed,
        baseline: baselineTelemetry.tris,
        candidate: candidateTelemetry.tris,
        delta: round(candidateTelemetry.tris - baselineTelemetry.tris),
        message: passed
          ? `tris ${fmtNum(candidateTelemetry.tris)} <= baseline ${fmtNum(baselineTelemetry.tris)} x ${fmtNum(factor)} (${fmtNum(limit)})`
          : `tris ${fmtNum(candidateTelemetry.tris)} > baseline ${fmtNum(baselineTelemetry.tris)} x ${fmtNum(factor)} (${fmtNum(limit)})`,
      });
    } else {
      addSkip(checks, {
        id: `${caseId}:telemetry:trisRelative`,
        caseId,
        kind: 'telemetry',
        baseline: baselineTelemetry?.tris ?? null,
        candidate: candidateTelemetry.tris,
        message: 'tris relative check skipped: baseline telemetry missing',
      });
    }
  } else if (baselineTelemetry && baselineTelemetry.tris !== null) {
    addSkip(checks, {
      id: `${caseId}:telemetry:trisRelative`,
      caseId,
      kind: 'telemetry',
      baseline: baselineTelemetry.tris,
      candidate: null,
      message: 'tris check skipped: candidate tris missing',
    });
  }
}

function evaluateRgbMetric(
  checks,
  {
    caseId,
    checkId,
    metricLabel,
    baselineRaw,
    candidateRaw,
    maxDelta,
    optionalAbsentInBoth,
  },
) {
  const baselineRgb = parseRgb(baselineRaw);
  const candidateRgb = parseRgb(candidateRaw);
  if (!baselineRgb && !candidateRgb && optionalAbsentInBoth) return;
  if (!baselineRgb || !candidateRgb) {
    addSkip(checks, {
      id: checkId,
      caseId,
      kind: 'imageMetrics',
      baseline: baselineRgb,
      candidate: candidateRgb,
      message: `${metricLabel} meanRGB check skipped: ${!baselineRgb ? 'baseline' : 'candidate'} metric missing or malformed`,
    });
    return;
  }
  const channelDeltas = candidateRgb.map((value, index) => value - baselineRgb[index]);
  const maxAbsDelta = Math.max(...channelDeltas.map((value) => Math.abs(value)));
  const passed = maxAbsDelta <= maxDelta + EPSILON;
  addCheck(checks, {
    id: checkId,
    caseId,
    kind: 'imageMetrics',
    passed,
    baseline: baselineRgb,
    candidate: candidateRgb,
    delta: round(maxAbsDelta),
    message: passed
      ? `${metricLabel} mean RGB max channel drift ${fmtNum(maxAbsDelta, 2)} <= ${fmtNum(maxDelta)}`
      : `${metricLabel} mean RGB max channel drift ${fmtNum(maxAbsDelta, 2)} > ${fmtNum(maxDelta)} (channel deltas: ${channelDeltas.map((value) => fmtNum(value, 2)).join(', ')})`,
  });
}

function evaluateScalarDeltaMetric(
  checks,
  {
    caseId,
    checkId,
    metricLabel,
    baselineValue,
    candidateValue,
    maxDelta,
    optionalAbsentInBoth,
  },
) {
  if (baselineValue === null && candidateValue === null && optionalAbsentInBoth) return;
  if (baselineValue === null || candidateValue === null) {
    addSkip(checks, {
      id: checkId,
      caseId,
      kind: 'imageMetrics',
      baseline: baselineValue,
      candidate: candidateValue,
      message: `${metricLabel} check skipped: ${baselineValue === null ? 'baseline' : 'candidate'} metric missing`,
    });
    return;
  }
  const delta = candidateValue - baselineValue;
  const absDelta = Math.abs(delta);
  const passed = absDelta <= maxDelta + EPSILON;
  addCheck(checks, {
    id: checkId,
    caseId,
    kind: 'imageMetrics',
    passed,
    baseline: baselineValue,
    candidate: candidateValue,
    delta: round(delta),
    message: passed
      ? `${metricLabel} delta ${fmtNum(delta)} (abs ${fmtNum(absDelta)}) <= ${fmtNum(maxDelta)}`
      : `${metricLabel} delta ${fmtNum(delta)} (abs ${fmtNum(absDelta)}) > ${fmtNum(maxDelta)}`,
  });
}

function evaluateImageMetrics(checks, { caseId, baselineMetric, candidateMetric, thresholds }) {
  if (!baselineMetric || !candidateMetric) {
    addSkip(checks, {
      id: `${caseId}:imageMetrics`,
      caseId,
      kind: 'imageMetrics',
      baseline: baselineMetric ? 'present' : null,
      candidate: candidateMetric ? 'present' : null,
      message: `image metrics skipped: metrics.json case missing for ${!baselineMetric ? 'baseline' : 'candidate'}`,
    });
    return;
  }

  const baselineClipped =
    parseNumberLike(baselineMetric.foreground?.clippedAnyChannelPct) ??
    parseNumberLike(baselineMetric.clippedAnyChannelPct);
  const candidateClipped =
    parseNumberLike(candidateMetric.foreground?.clippedAnyChannelPct) ??
    parseNumberLike(candidateMetric.clippedAnyChannelPct);
  if (candidateClipped === null) {
    addSkip(checks, {
      id: `${caseId}:image:clippedAnyChannelPct`,
      caseId,
      kind: 'imageMetrics',
      baseline: baselineClipped,
      candidate: null,
      message: 'clippedAnyChannelPct check skipped: candidate metric missing',
    });
  } else {
    const passed = candidateClipped <= thresholds.clippedMaxPct + EPSILON;
    addCheck(checks, {
      id: `${caseId}:image:clippedAnyChannelPct`,
      caseId,
      kind: 'imageMetrics',
      passed,
      baseline: baselineClipped,
      candidate: candidateClipped,
      ...(baselineClipped !== null ? { delta: round(candidateClipped - baselineClipped) } : {}),
      message: passed
        ? `clippedAnyChannelPct ${fmtNum(candidateClipped)}% <= ${fmtNum(thresholds.clippedMaxPct)}%`
        : `clippedAnyChannelPct ${fmtNum(candidateClipped)}% > ${fmtNum(thresholds.clippedMaxPct)}%`,
    });
  }

  evaluateRgbMetric(checks, {
    caseId,
    checkId: `${caseId}:image:foregroundMeanRgb`,
    metricLabel: 'foreground',
    baselineRaw: baselineMetric.foreground?.meanRGB,
    candidateRaw: candidateMetric.foreground?.meanRGB,
    maxDelta: thresholds.meanRgbMaxAbsDelta,
    optionalAbsentInBoth: false,
  });

  evaluateScalarDeltaMetric(checks, {
    caseId,
    checkId: `${caseId}:image:foregroundPct`,
    metricLabel: 'foregroundPct',
    baselineValue: parseNumberLike(baselineMetric.foregroundPct),
    candidateValue: parseNumberLike(candidateMetric.foregroundPct),
    maxDelta: thresholds.foregroundPctMaxAbsDelta,
    optionalAbsentInBoth: false,
  });

  evaluateScalarDeltaMetric(checks, {
    caseId,
    checkId: `${caseId}:image:hairCrownNeutralBrightPct`,
    metricLabel: 'hairCrown.neutralBrightPct',
    baselineValue: parseNumberLike(baselineMetric.hairCrown?.neutralBrightPct),
    candidateValue: parseNumberLike(candidateMetric.hairCrown?.neutralBrightPct),
    maxDelta: thresholds.hairBrightMaxAbsDelta,
    optionalAbsentInBoth: true,
  });

  evaluateRgbMetric(checks, {
    caseId,
    checkId: `${caseId}:image:faceSkinMeanRgb`,
    metricLabel: 'faceSkin',
    baselineRaw: baselineMetric.faceSkin?.meanRGB,
    candidateRaw: candidateMetric.faceSkin?.meanRGB,
    maxDelta: thresholds.faceRgbMaxAbsDelta,
    optionalAbsentInBoth: true,
  });
}

function evaluatePairs(checks, { baselineMetrics, candidateMetrics, thresholds, allowMissingPairs }) {
  const baselinePairs = isRecord(baselineMetrics?.pairs) ? baselineMetrics.pairs : null;
  const candidatePairs = isRecord(candidateMetrics?.pairs) ? candidateMetrics.pairs : null;
  const baselineKeys = baselinePairs
    ? Object.keys(baselinePairs).filter((key) => isRecord(baselinePairs[key]))
    : [];
  const candidateKeys = candidatePairs
    ? Object.keys(candidatePairs).filter((key) => isRecord(candidatePairs[key]))
    : [];
  const baselineKeySet = new Set(baselineKeys);
  const extraPairKeys = candidateKeys.filter((key) => !baselineKeySet.has(key));

  if (baselineKeys.length === 0) {
    addSkip(checks, {
      id: 'pairs',
      kind: 'pairs',
      baseline: baselineKeys,
      candidate: candidateKeys,
      message: 'pairs check skipped: baseline metrics.pairs absent or empty',
    });
    if (extraPairKeys.length > 0) {
      addSkip(checks, {
        id: 'pairs:extra',
        kind: 'pairs',
        baseline: baselineKeys,
        candidate: extraPairKeys,
        message: `extra candidate pairs not in baseline (warning only): ${extraPairKeys.join(', ')}`,
      });
    }
    return;
  }

  for (const key of baselineKeys) {
    const checkId = `pairs:${key}`;
    const baselinePair = baselinePairs[key];
    const candidatePair = candidatePairs ? candidatePairs[key] : undefined;
    const baselineDiff = parseNumberLike(baselinePair.meanAbsDiff);
    if (!isRecord(candidatePair)) {
      if (allowMissingPairs) {
        addSkip(checks, {
          id: `${checkId}:missing`,
          kind: 'pairs',
          baseline: baselineDiff,
          candidate: null,
          message: `pairs.${key} missing in candidate (allowed by --allow-missing-pairs)`,
        });
      } else {
        addCheck(checks, {
          id: `${checkId}:missing`,
          kind: 'pairs',
          passed: false,
          baseline: baselineDiff,
          candidate: null,
          message: `pairs.${key} missing in candidate metrics (use --allow-missing-pairs to downgrade to a warning)`,
        });
      }
      continue;
    }
    if (baselinePair.comparable === false || candidatePair.comparable === false) {
      addSkip(checks, {
        id: checkId,
        kind: 'pairs',
        baseline: baselineDiff,
        candidate: parseNumberLike(candidatePair.meanAbsDiff),
        message: `pairs.${key} skipped: not comparable`,
      });
      continue;
    }
    const candidateDiff = parseNumberLike(candidatePair.meanAbsDiff);
    if (baselineDiff === null || candidateDiff === null) {
      addSkip(checks, {
        id: checkId,
        kind: 'pairs',
        baseline: baselineDiff,
        candidate: candidateDiff,
        message: `pairs.${key} skipped: meanAbsDiff missing`,
      });
      continue;
    }
    const relative =
      baselineDiff === 0
        ? candidateDiff === 0
          ? 0
          : Number.POSITIVE_INFINITY
        : Math.abs(candidateDiff - baselineDiff) / Math.abs(baselineDiff);
    const maxRelative = thresholds.pairDiffRelativeMax;
    const passed = relative <= maxRelative + EPSILON;
    const relativeText = Number.isFinite(relative) ? `${fmtNum(relative * 100, 2)}%` : 'infinite';
    addCheck(checks, {
      id: checkId,
      kind: 'pairs',
      passed,
      baseline: baselineDiff,
      candidate: candidateDiff,
      delta: round(candidateDiff - baselineDiff),
      message: passed
        ? `pairs.${key} meanAbsDiff relative change ${relativeText} <= ${fmtNum(maxRelative * 100, 2)}%`
        : `pairs.${key} meanAbsDiff relative change ${relativeText} > ${fmtNum(maxRelative * 100, 2)}%`,
    });
  }

  if (extraPairKeys.length > 0) {
    addSkip(checks, {
      id: 'pairs:extra',
      kind: 'pairs',
      baseline: baselineKeys,
      candidate: extraPairKeys,
      message: `extra candidate pairs not in baseline (warning only): ${extraPairKeys.join(', ')}`,
    });
  }
}

/**
 * Pure gate evaluation. Does not touch the filesystem.
 * @param {unknown} baselineManifest
 * @param {unknown} baselineMetrics
 * @param {unknown} candidateManifest
 * @param {unknown} candidateMetrics
 * @param {Record<string, number> | undefined | null} thresholdsInput
 * @param {{ allowMissingPairs?: boolean, baselineDir?: string | null, candidateDir?: string | null }} [options]
 */
export function evaluateQaGate(
  baselineManifest,
  baselineMetrics,
  candidateManifest,
  candidateMetrics,
  thresholdsInput,
  options,
) {
  const thresholds = normalizeThresholds(thresholdsInput);
  const opts = isRecord(options) ? options : {};
  const baselineDir =
    typeof opts.baselineDir === 'string'
      ? opts.baselineDir
      : isRecord(baselineMetrics) && typeof baselineMetrics.qaDir === 'string'
        ? baselineMetrics.qaDir
        : null;
  const candidateDir =
    typeof opts.candidateDir === 'string'
      ? opts.candidateDir
      : isRecord(candidateMetrics) && typeof candidateMetrics.qaDir === 'string'
        ? candidateMetrics.qaDir
        : null;
  const allowMissingPairs = opts.allowMissingPairs === true;

  const checks = [];

  // a. Runtime errors (hard gate, no threshold).
  const baselineConsoleErrors = Array.isArray(baselineManifest?.consoleErrors)
    ? baselineManifest.consoleErrors
    : [];
  const baselineExceptions = Array.isArray(baselineManifest?.exceptions)
    ? baselineManifest.exceptions
    : [];
  const candidateConsoleErrors = Array.isArray(candidateManifest?.consoleErrors)
    ? candidateManifest.consoleErrors
    : [];
  const candidateExceptions = Array.isArray(candidateManifest?.exceptions)
    ? candidateManifest.exceptions
    : [];
  const runtimePassed = candidateConsoleErrors.length === 0 && candidateExceptions.length === 0;
  addCheck(checks, {
    id: 'runtimeErrors',
    kind: 'runtimeErrors',
    passed: runtimePassed,
    baseline: {
      consoleErrors: baselineConsoleErrors.length,
      exceptions: baselineExceptions.length,
    },
    candidate: {
      consoleErrors: candidateConsoleErrors.length,
      exceptions: candidateExceptions.length,
    },
    message: runtimePassed
      ? 'no console errors or exceptions'
      : `runtime errors in candidate: consoleErrors=${candidateConsoleErrors.length}, exceptions=${candidateExceptions.length}`,
  });

  // b. Case coverage.
  const baselineCases = collectCases(baselineManifest);
  const candidateCases = collectCases(candidateManifest);
  const baselineIds = baselineCases.list.map((item) => item.id);
  const candidateIds = candidateCases.list.map((item) => item.id);
  const missingCaseIds = baselineIds.filter((id) => !candidateCases.byId.has(id));
  const extraCaseIds = candidateIds.filter((id) => !baselineCases.byId.has(id));
  const coveragePassed = missingCaseIds.length === 0;
  let coverageMessage = coveragePassed
    ? `all ${baselineIds.length} baseline case(s) present in candidate`
    : `missing case(s) in candidate: ${missingCaseIds.join(', ')}`;
  if (extraCaseIds.length > 0) {
    coverageMessage += `; extra case(s) not in baseline: ${extraCaseIds.join(', ')}`;
  }
  addCheck(checks, {
    id: 'caseCoverage',
    kind: 'caseCoverage',
    passed: coveragePassed,
    baseline: baselineIds,
    candidate: candidateIds,
    message: coverageMessage,
  });
  if (extraCaseIds.length > 0) {
    addSkip(checks, {
      id: 'caseCoverage:extra',
      kind: 'caseCoverage',
      baseline: baselineIds,
      candidate: extraCaseIds,
      message: `extra candidate case(s) not in baseline (warning only): ${extraCaseIds.join(', ')}`,
    });
  }
  if (baselineIds.length === 0) {
    addSkip(checks, {
      id: 'caseCoverage:emptyBaseline',
      kind: 'caseCoverage',
      baseline: [],
      candidate: candidateIds,
      message: 'baseline manifest contains no cases; nothing was compared',
    });
  }

  // c/d/e. Per-case checks for every baseline case present in candidate.
  const baselineMetricsCases = collectCases(baselineMetrics);
  const candidateMetricsCases = collectCases(candidateMetrics);
  let casesCompared = 0;
  for (const baselineCase of baselineCases.list) {
    const caseId = baselineCase.id;
    const candidateCase = candidateCases.byId.get(caseId);
    if (!candidateCase) continue;
    casesCompared++;

    const baselineMetric = baselineMetricsCases.byId.get(caseId) ?? null;
    const candidateMetric = candidateMetricsCases.byId.get(caseId) ?? null;

    // c. PNG dimensions must match baseline exactly.
    const baselineDims = resolveDimensions(baselineCase, baselineMetric);
    const candidateDims = resolveDimensions(candidateCase, candidateMetric);
    if (!baselineDims || !candidateDims) {
      addSkip(checks, {
        id: `${caseId}:dimensions`,
        caseId,
        kind: 'dimensions',
        baseline: baselineDims,
        candidate: candidateDims,
        message: `dimensions check skipped: PNG size missing in ${!baselineDims ? 'baseline' : 'candidate'}`,
      });
    } else {
      const dimsPassed =
        baselineDims.width === candidateDims.width && baselineDims.height === candidateDims.height;
      addCheck(checks, {
        id: `${caseId}:dimensions`,
        caseId,
        kind: 'dimensions',
        passed: dimsPassed,
        baseline: baselineDims,
        candidate: candidateDims,
        message: dimsPassed
          ? `dimensions ${candidateDims.width}x${candidateDims.height} match baseline`
          : `dimensions ${candidateDims.width}x${candidateDims.height} != baseline ${baselineDims.width}x${baselineDims.height}`,
      });
    }

    // d. Telemetry (skipped with a note when missing).
    evaluateTelemetry(checks, {
      caseId,
      baselineTelemetry: resolveTelemetry(baselineCase, baselineMetric),
      candidateTelemetry: resolveTelemetry(candidateCase, candidateMetric),
      thresholds,
    });

    // e. Image metrics from metrics.json.
    evaluateImageMetrics(checks, {
      caseId,
      baselineMetric,
      candidateMetric,
      thresholds,
    });
  }

  // f. Pairs.
  evaluatePairs(checks, {
    baselineMetrics,
    candidateMetrics,
    thresholds,
    allowMissingPairs,
  });

  const failures = checks.filter((check) => !check.passed).length;
  const warnings = checks.filter((check) => check.passed && check.severity === 'warn').length;

  return {
    generatedAt: new Date().toISOString(),
    baselineDir,
    candidateDir,
    thresholds,
    passed: failures === 0,
    summary: {
      casesCompared,
      failures,
      warnings,
    },
    checks,
  };
}

function formatCell(value) {
  if (value === undefined || value === null) return '-';
  let text;
  if (typeof value === 'number') {
    text = Number.isFinite(value) ? String(round(value, 4)) : String(value);
  } else if (typeof value === 'string') {
    text = value;
  } else if (Array.isArray(value)) {
    if (value.length > 0 && value.every((item) => typeof item === 'number')) {
      text = `[${value.map((item) => (Number.isFinite(item) ? String(round(item, 4)) : String(item))).join(', ')}]`;
    } else {
      text = JSON.stringify(value);
    }
  } else if (typeof value === 'object') {
    text = JSON.stringify(value);
  } else {
    text = String(value);
  }
  return text.replaceAll('|', '\\|').replace(/\r?\n/g, ' ');
}

/** Render the report as a concise Markdown document (JSON report is the machine-readable source of truth). */
export function formatGateReportMarkdown(report) {
  const lines = [];
  lines.push('# Rendering Lab QA Gate Report', '');
  lines.push(`- Generated: ${report.generatedAt}`);
  lines.push(`- Result: **${report.passed ? 'PASS' : 'FAIL'}**`);
  lines.push(`- Baseline: \`${report.baselineDir ?? '-'}\``);
  lines.push(`- Candidate: \`${report.candidateDir ?? '-'}\``);
  lines.push(
    `- Summary: ${report.summary.casesCompared} case(s) compared, ${report.summary.failures} failure(s), ${report.summary.warnings} warning(s)`,
  );
  lines.push('', '## Thresholds', '', '| Threshold | Value |', '| --- | ---: |');
  for (const [key, value] of Object.entries(report.thresholds)) {
    lines.push(`| ${formatCell(key)} | ${formatCell(value)} |`);
  }
  lines.push(
    '',
    '## Checks',
    '',
    '| Status | Kind | Case | Check | Baseline | Candidate | Delta | Message |',
    '| --- | --- | --- | --- | --- | --- | ---: | --- |',
  );
  for (const check of report.checks) {
    const status = !check.passed ? 'FAIL' : check.severity === 'warn' ? 'WARN' : 'PASS';
    lines.push(
      `| ${status} | ${formatCell(check.kind)} | ${formatCell(check.caseId ?? '-')} | ${formatCell(check.id)} | ${formatCell(check.baseline)} | ${formatCell(check.candidate)} | ${formatCell(check.delta)} | ${formatCell(check.message)} |`,
    );
  }
  lines.push('');
  return lines.join('\n');
}

function parseOptionValue(argv, index, flag, inline) {
  if (inline !== undefined) {
    if (inline === '') throw new CliError(`Empty value for ${flag}`);
    return { value: inline, nextIndex: index };
  }
  const next = argv[index + 1];
  if (next === undefined || next.startsWith('--')) throw new CliError(`Missing value for ${flag}`);
  if (next === '') throw new CliError(`Empty value for ${flag}`);
  return { value: next, nextIndex: index + 1 };
}

function parseArgs(argv) {
  const opts = {
    baseline: null,
    candidate: null,
    thresholds: null,
    out: null,
    allowMissingPairs: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
      continue;
    }
    if (!arg.startsWith('--')) throw new CliError(`Unexpected positional argument: ${arg}`);
    const eq = arg.indexOf('=');
    const flag = eq >= 0 ? arg.slice(0, eq) : arg;
    const inline = eq >= 0 ? arg.slice(eq + 1) : undefined;
    if (flag === '--baseline' || flag === '--candidate' || flag === '--thresholds' || flag === '--out') {
      const { value, nextIndex } = parseOptionValue(argv, i, flag, inline);
      i = nextIndex;
      if (flag === '--baseline') opts.baseline = value;
      else if (flag === '--candidate') opts.candidate = value;
      else if (flag === '--thresholds') opts.thresholds = value;
      else opts.out = value;
    } else if (flag === '--allow-missing-pairs') {
      if (inline !== undefined) throw new CliError('--allow-missing-pairs does not take a value');
      opts.allowMissingPairs = true;
    } else {
      throw new CliError(`Unknown option: ${flag}`);
    }
  }
  return opts;
}

function readJsonFile(filePath, label) {
  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new CliError(`Failed to read ${label}: ${filePath} (${err instanceof Error ? err.message : String(err)})`);
  }
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new CliError(`Invalid JSON in ${label}: ${filePath} (${err instanceof Error ? err.message : String(err)})`);
  }
}

function validateManifest(value, label, filePath) {
  if (!isRecord(value) || !Array.isArray(value.cases)) {
    throw new CliError(`Invalid ${label}: ${filePath} (expected a JSON object with a "cases" array)`);
  }
  return value;
}

function validateMetrics(value, label, filePath) {
  if (!isRecord(value)) {
    throw new CliError(`Invalid ${label}: ${filePath} (expected a JSON object)`);
  }
  return value;
}

function toDisplayDir(dir) {
  return dir.replaceAll('\\', '/');
}

function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    console.error(`qa-gate: ${err instanceof Error ? err.message : String(err)}`);
    console.error(USAGE);
    return 2;
  }
  if (opts.help) {
    console.log(USAGE);
    return 0;
  }
  try {
    if (!opts.baseline) throw new CliError('Missing required option: --baseline <dir>');
    if (!opts.candidate) throw new CliError('Missing required option: --candidate <dir>');

    const baselineDir = path.resolve(opts.baseline);
    const candidateDir = path.resolve(opts.candidate);
    const outDir = opts.out ? path.resolve(opts.out) : candidateDir;

    const baselineManifestPath = path.join(baselineDir, 'manifest.json');
    const baselineMetricsPath = path.join(baselineDir, 'metrics.json');
    const candidateManifestPath = path.join(candidateDir, 'manifest.json');
    const candidateMetricsPath = path.join(candidateDir, 'metrics.json');

    const baselineManifest = validateManifest(
      readJsonFile(baselineManifestPath, 'baseline manifest'),
      'baseline manifest',
      baselineManifestPath,
    );
    const baselineMetrics = validateMetrics(
      readJsonFile(baselineMetricsPath, 'baseline metrics'),
      'baseline metrics',
      baselineMetricsPath,
    );
    const candidateManifest = validateManifest(
      readJsonFile(candidateManifestPath, 'candidate manifest'),
      'candidate manifest',
      candidateManifestPath,
    );
    const candidateMetrics = validateMetrics(
      readJsonFile(candidateMetricsPath, 'candidate metrics'),
      'candidate metrics',
      candidateMetricsPath,
    );

    let thresholds;
    if (opts.thresholds) {
      const thresholdsPath = path.resolve(opts.thresholds);
      const rawThresholds = readJsonFile(thresholdsPath, 'thresholds file');
      try {
        thresholds = normalizeThresholds(rawThresholds);
      } catch (err) {
        throw new CliError(
          `Invalid thresholds file: ${thresholdsPath} (${err instanceof Error ? err.message : String(err)})`,
        );
      }
    }

    const report = evaluateQaGate(
      baselineManifest,
      baselineMetrics,
      candidateManifest,
      candidateMetrics,
      thresholds,
      {
        allowMissingPairs: opts.allowMissingPairs,
        baselineDir: toDisplayDir(baselineDir),
        candidateDir: toDisplayDir(candidateDir),
      },
    );

    let jsonPath;
    let mdPath;
    try {
      fs.mkdirSync(outDir, { recursive: true });
      jsonPath = path.join(outDir, 'gate-report.json');
      mdPath = path.join(outDir, 'gate-report.md');
      fs.writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
      fs.writeFileSync(mdPath, formatGateReportMarkdown(report), 'utf8');
    } catch (err) {
      throw new CliError(
        `Failed to write reports to ${outDir} (${err instanceof Error ? err.message : String(err)})`,
      );
    }

    console.log(
      `[qa-gate] ${report.passed ? 'PASS' : 'FAIL'}: casesCompared=${report.summary.casesCompared} failures=${report.summary.failures} warnings=${report.summary.warnings}`,
    );
    for (const check of report.checks) {
      if (!check.passed) console.log(`[qa-gate] FAIL ${check.id}: ${check.message}`);
    }
    console.log(`[qa-gate] JSON: ${jsonPath}`);
    console.log(`[qa-gate] Markdown: ${mdPath}`);
    return report.passed ? 0 : 1;
  } catch (err) {
    console.error(`[qa-gate] Error: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
