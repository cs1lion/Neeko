#!/usr/bin/env node

/**
 * Safe TTL and disk-watermark garbage collector CLI for isolated coding jobs.
 *
 * Targets ONLY:
 *   - `<workspaceDir>/projects/<jobId>`
 *   - `<workspaceDir>/<jobId>/delivery` (and empty `<workspaceDir>/<jobId>`)
 *   - `<stateDir>/pi-coding/<jobId>`
 *
 * Reads `<stateDir>/coding.sqlite` strictly read-only, fails safe (zero
 * deletions) if the DB is missing/corrupt/unreadable, and never deletes
 * non-terminal jobs or entries inside the safety grace window.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_CODING_GC_MIN_GRACE_MS,
  DEFAULT_CODING_GC_TTL_MS,
  runCodingGc,
  type CodingGcOptions,
  type CodingGcResult,
} from '../apps/mcp-host/src/coding-gc.js';

export interface ParsedGcCliArgs {
  readonly help: boolean;
  readonly json: boolean;
  readonly options: CodingGcOptions;
}

const MS_PER_MINUTE = 60 * 1000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;

function parseNonNegativeNumber(raw: string, flag: string): number {
  const trimmed = raw.trim();
  if (!trimmed || !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimmed)) {
    throw new Error(`${flag} must be a non-negative number (received "${raw}")`);
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${flag} must be a finite non-negative number`);
  }
  return value;
}

function parseNonNegativeInteger(raw: string, flag: string): number {
  const trimmed = raw.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) {
    throw new Error(`${flag} must be a non-negative integer (received "${raw}")`);
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${flag} must be a safe non-negative integer`);
  }
  return value;
}

export function parseGcArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): ParsedGcCliArgs {
  let workspaceDir = env.NEEKO_SANDBOX_WORKSPACE_DIR?.trim() || '/workspace';
  let stateDir = env.NEEKO_PI_STATE_DIR?.trim() || '/data/pi-state';
  let dbPath: string | undefined;
  let ttlHours: number | undefined;
  let maxAgeMs: number | undefined;
  let graceMinutes: number | undefined;
  let minGraceMs: number | undefined;
  let maxBytes: number | undefined;
  let dryRun = false;
  let json = false;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i]!;
    if (raw === '--help' || raw === '-h') {
      help = true;
      continue;
    }
    if (raw === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (raw === '--json') {
      json = true;
      continue;
    }

    const eqIdx = raw.indexOf('=');
    const flag = eqIdx === -1 ? raw : raw.slice(0, eqIdx);
    const readValue = (): string => {
      if (eqIdx !== -1) {
        const inline = raw.slice(eqIdx + 1);
        if (inline.length === 0) {
          throw new Error(`${flag} requires a non-empty value`);
        }
        return inline;
      }
      const next = argv[i + 1];
      if (next === undefined || next.length === 0 || next.startsWith('--')) {
        throw new Error(`${flag} requires a value`);
      }
      i += 1;
      return next;
    };

    switch (flag) {
      case '--workspace-dir':
      case '--workspace':
        workspaceDir = readValue();
        break;
      case '--state-dir':
      case '--state':
        stateDir = readValue();
        break;
      case '--db':
        dbPath = readValue();
        break;
      case '--ttl-hours':
        ttlHours = parseNonNegativeNumber(readValue(), flag);
        break;
      case '--max-age-ms':
        maxAgeMs = parseNonNegativeInteger(readValue(), flag);
        break;
      case '--grace-minutes':
        graceMinutes = parseNonNegativeNumber(readValue(), flag);
        break;
      case '--min-grace-ms':
        minGraceMs = parseNonNegativeInteger(readValue(), flag);
        break;
      case '--max-bytes':
        maxBytes = parseNonNegativeInteger(readValue(), flag);
        break;
      default:
        throw new Error(`unknown option: ${raw}`);
    }
  }

  if (ttlHours !== undefined && maxAgeMs !== undefined) {
    throw new Error('--ttl-hours and --max-age-ms are mutually exclusive');
  }
  if (graceMinutes !== undefined && minGraceMs !== undefined) {
    throw new Error('--grace-minutes and --min-grace-ms are mutually exclusive');
  }

  const resolvedMaxAgeMs =
    maxAgeMs !== undefined
      ? maxAgeMs
      : ttlHours !== undefined
        ? Math.round(ttlHours * MS_PER_HOUR)
        : DEFAULT_CODING_GC_TTL_MS;

  const resolvedMinGraceMs =
    minGraceMs !== undefined
      ? minGraceMs
      : graceMinutes !== undefined
        ? Math.round(graceMinutes * MS_PER_MINUTE)
        : DEFAULT_CODING_GC_MIN_GRACE_MS;

  return {
    help,
    json,
    options: {
      workspaceDir,
      stateDir,
      ...(dbPath !== undefined ? { dbPath } : {}),
      maxAgeMs: resolvedMaxAgeMs,
      minGraceMs: resolvedMinGraceMs,
      ...(maxBytes !== undefined ? { maxBytes } : {}),
      dryRun,
    },
  };
}

export function getGcHelpText(): string {
  return [
    'Usage: tsx scripts/gc-coding-workspace.ts [options]',
    '',
    'Options:',
    '  --workspace-dir <path>   Coding workspace root (default: $NEEKO_SANDBOX_WORKSPACE_DIR or /workspace)',
    '  --state-dir <path>       Pi state directory (default: $NEEKO_PI_STATE_DIR or /data/pi-state)',
    '  --db <path>              Explicit path to coding.sqlite (default: <state-dir>/coding.sqlite)',
    `  --ttl-hours <hours>      Retention TTL in hours (default: ${DEFAULT_CODING_GC_TTL_MS / MS_PER_HOUR})`,
    '  --max-age-ms <ms>        Retention TTL in milliseconds (mutually exclusive with --ttl-hours)',
    `  --grace-minutes <min>    Minimum safety grace window in minutes (default: ${DEFAULT_CODING_GC_MIN_GRACE_MS / MS_PER_MINUTE})`,
    '  --min-grace-ms <ms>      Minimum safety grace window in milliseconds (mutually exclusive with --grace-minutes)',
    '  --max-bytes <bytes>      Optional disk watermark in bytes (oldest eligible terminal jobs pruned first)',
    '  --dry-run                Preview planned deletions without modifying the filesystem',
    '  --json                   Print machine-readable JSON summary to stdout',
    '  -h, --help               Show this help message',
  ].join('\n');
}

export function formatGcSummary(result: CodingGcResult): string {
  const mode = result.dryRun ? 'dry-run' : 'apply';
  if (result.abortedSafe) {
    return [
      `[gc-coding-workspace] ABORTED SAFE (${mode}): dbStatus=${result.dbStatus}`,
      `  dbPath=${result.dbPath}`,
      `  reason=${result.dbError ?? 'unknown database error'}`,
      '  deletedJobs=0 reclaimedBytes=0',
    ].join('\n');
  }

  const lines: string[] = [
    `[gc-coding-workspace] ${result.ok ? 'OK' : 'COMPLETED WITH ERRORS'} (${mode})`,
    `  scannedJobs=${result.scannedJobs} plannedDeletes=${result.plannedDeletes.length} deletedJobs=${result.deletedJobs.length} skipped=${result.skipped.length}`,
    `  bytesBefore=${result.totalBytesBefore} bytesAfter=${result.totalBytesAfter} wouldReclaim=${result.wouldReclaimBytes} reclaimed=${result.reclaimedBytes}`,
  ];
  if (result.maxBytes !== null) {
    lines.push(
      `  maxBytes=${result.maxBytes} watermarkSatisfied=${result.watermarkSatisfied}`,
    );
  }
  for (const item of result.plannedDeletes) {
    const verb = result.dryRun ? 'WOULD DELETE' : item.deleted ? 'DELETED' : 'FAILED DELETE';
    lines.push(
      `  - ${verb} ${item.jobId} (status=${item.dbStatus ?? 'unknown'}, reason=${item.reason}, bytes=${item.bytes}, targets=${item.targets.map((t) => t.kind).join(',')})`,
    );
  }
  for (const err of result.errors) {
    lines.push(`  ! ERROR: ${err}`);
  }
  return lines.join('\n');
}

export async function runGcCli(
  argv: readonly string[] = process.argv.slice(2),
  io: {
    readonly stdout?: (text: string) => void;
    readonly stderr?: (text: string) => void;
    readonly env?: NodeJS.ProcessEnv;
    readonly nowMs?: number;
  } = {},
): Promise<number> {
  const stdout = io.stdout ?? ((line: string) => console.log(line));
  const stderr = io.stderr ?? ((line: string) => console.error(line));
  let parsed: ParsedGcCliArgs;
  try {
    parsed = parseGcArgs(argv, io.env ?? process.env);
  } catch (error) {
    stderr(`[gc-coding-workspace] ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }

  if (parsed.help) {
    stdout(getGcHelpText());
    return 0;
  }

  const result = await runCodingGc({
    ...parsed.options,
    ...(io.nowMs !== undefined ? { nowMs: io.nowMs } : {}),
  });

  stdout(parsed.json ? JSON.stringify(result, null, 2) : formatGcSummary(result));
  return result.ok && !result.abortedSafe ? 0 : 1;
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]!) === path.resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  runGcCli()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      console.error(
        `[gc-coding-workspace] ${error instanceof Error ? error.message : String(error)}`,
      );
      process.exitCode = 1;
    });
}
