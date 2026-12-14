import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatScorecardTable, runVerificationSuites } from '../tests/eval/platform/runner.js';
import { agentSuite } from '../tests/eval/platform/suites/agent-suite.js';
import { chaosSuite } from '../tests/eval/platform/suites/chaos-suite.js';
import { memorySuite } from '../tests/eval/platform/suites/memory-suite.js';
import { selfEvoSuite } from '../tests/eval/platform/suites/self-evo-suite.js';
import { syncSuite } from '../tests/eval/platform/suites/sync-suite.js';
import type { EvalSuite, VerificationMode } from '../tests/eval/platform/types.js';

export type CliPillarSelection = 'all' | 'chaos' | 'agent' | 'memory' | 'sync' | 'self_evo';

export interface VerifyCliArgs {
  readonly pillar: CliPillarSelection;
  readonly mode: VerificationMode;
  readonly maxUsd: number;
  readonly updateBaseline: boolean;
}

const SUITE_MAP: Readonly<Record<Exclude<CliPillarSelection, 'all'>, EvalSuite>> = {
  chaos: chaosSuite,
  agent: agentSuite,
  memory: memorySuite,
  sync: syncSuite,
  self_evo: selfEvoSuite,
};

function parsePillarArg(rawVal: string): CliPillarSelection {
  const normalized = rawVal === 'self-evo' ? 'self_evo' : rawVal;
  if (
    normalized === 'all' ||
    normalized === 'chaos' ||
    normalized === 'agent' ||
    normalized === 'memory' ||
    normalized === 'sync' ||
    normalized === 'self_evo'
  ) {
    return normalized;
  }
  throw new Error(
    `Invalid --pillar value: ${rawVal} (expected all|chaos|agent|memory|sync|self_evo)`,
  );
}

export function parseVerifyCliArgs(argv: readonly string[]): VerifyCliArgs {
  let pillar: CliPillarSelection = 'all';
  let mode: VerificationMode = 'deterministic_ci';
  let maxUsd = 1.0;
  let updateBaseline = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg.startsWith('--pillar=')) {
      pillar = parsePillarArg(arg.slice('--pillar='.length));
    } else if (arg === '--pillar' && argv[i + 1]) {
      pillar = parsePillarArg(argv[++i]!);
    } else if (arg.startsWith('--mode=')) {
      const val = arg.slice('--mode='.length);
      if (val === 'deterministic_ci' || val === 'controlled_live') {
        mode = val;
      } else {
        throw new Error(`Invalid --mode value: ${val} (expected deterministic_ci|controlled_live)`);
      }
    } else if (arg === '--mode' && argv[i + 1]) {
      const val = argv[++i]!;
      if (val === 'deterministic_ci' || val === 'controlled_live') {
        mode = val;
      } else {
        throw new Error(`Invalid --mode value: ${val} (expected deterministic_ci|controlled_live)`);
      }
    } else if (arg.startsWith('--max-usd=')) {
      maxUsd = Number(arg.slice('--max-usd='.length));
    } else if (arg === '--max-usd' && argv[i + 1]) {
      maxUsd = Number(argv[++i]!);
    } else if (arg === '--update-baseline') {
      updateBaseline = true;
    } else if (arg === '--') {
      continue;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown CLI flag: ${arg}`);
    }
  }

  if (mode === 'controlled_live' && (!Number.isFinite(maxUsd) || maxUsd <= 0)) {
    throw new Error(`--max-usd must be > 0 in controlled_live mode (received ${String(maxUsd)})`);
  }

  return { pillar, mode, maxUsd, updateBaseline };
}

export async function runVerifyCli(argv: readonly string[]): Promise<number> {
  const args = parseVerifyCliArgs(argv);
  const suites: EvalSuite[] =
    args.pillar === 'all'
      ? [memorySuite, syncSuite, chaosSuite, agentSuite, selfEvoSuite]
      : [SUITE_MAP[args.pillar]];

  const scorecards = await runVerificationSuites(suites, {
    mode: args.mode,
    maxUsd: args.maxUsd,
    updateBaseline: args.updateBaseline,
  });

  console.log('');
  console.log(formatScorecardTable(scorecards));
  console.log('');

  const allPass = scorecards.every((sc) => sc.verdict === 'PASS');
  return allPass ? 0 : 1;
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]!) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  runVerifyCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      console.error('[verify] fatal error:', err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
