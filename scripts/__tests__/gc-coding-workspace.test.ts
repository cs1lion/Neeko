import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { openDriverIndexDb } from '../../apps/mcp-host/src/durable-driver.js';
import type { CodingGcResult } from '../../apps/mcp-host/src/coding-gc.js';
import { parseGcArgs, runGcCli } from '../gc-coding-workspace.js';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const TSX_CLI = path.join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const GC_SCRIPT = path.join(REPO_ROOT, 'scripts', 'gc-coding-workspace.ts');
const HOUR_MS = 60 * 60 * 1000;

const tempRoots: string[] = [];

afterEach(async () => {
  for (const dir of tempRoots.splice(0)) {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

describe('scripts/gc-coding-workspace.ts CLI', () => {
  it('parses CLI flags, env defaults, inline =value syntax, and rejects invalid/conflicting flags', () => {
    const fromEnv = parseGcArgs([], {
      NEEKO_SANDBOX_WORKSPACE_DIR: '/custom/ws',
      NEEKO_PI_STATE_DIR: '/custom/state',
    });
    expect(fromEnv.help).toBe(false);
    expect(fromEnv.json).toBe(false);
    expect(fromEnv.options).toMatchObject({
      workspaceDir: '/custom/ws',
      stateDir: '/custom/state',
      maxAgeMs: 72 * HOUR_MS,
      minGraceMs: HOUR_MS,
      dryRun: false,
    });

    const explicit = parseGcArgs([
      '--workspace-dir=/ws',
      '--state-dir',
      '/st',
      '--db=/st/custom.sqlite',
      '--ttl-hours',
      '12.5',
      '--grace-minutes=30',
      '--max-bytes',
      '1048576',
      '--dry-run',
      '--json',
    ]);
    expect(explicit.json).toBe(true);
    expect(explicit.options).toEqual({
      workspaceDir: '/ws',
      stateDir: '/st',
      dbPath: '/st/custom.sqlite',
      maxAgeMs: Math.round(12.5 * HOUR_MS),
      minGraceMs: 30 * 60 * 1000,
      maxBytes: 1_048_576,
      dryRun: true,
    });

    const byMs = parseGcArgs(['--max-age-ms=60000', '--min-grace-ms', '5000']);
    expect(byMs.options.maxAgeMs).toBe(60_000);
    expect(byMs.options.minGraceMs).toBe(5_000);

    expect(() => parseGcArgs(['--ttl-hours', '1', '--max-age-ms', '1000'])).toThrow(
      /mutually exclusive/,
    );
    expect(() => parseGcArgs(['--grace-minutes', '1', '--min-grace-ms', '1000'])).toThrow(
      /mutually exclusive/,
    );
    expect(() => parseGcArgs(['--ttl-hours', '-5'])).toThrow(/non-negative/);
    expect(() => parseGcArgs(['--max-bytes', 'abc'])).toThrow(/non-negative integer/);
    expect(() => parseGcArgs(['--workspace-dir'])).toThrow(/requires a value/);
    expect(() => parseGcArgs(['--unknown-flag'])).toThrow(/unknown option/);
  });

  it('supports --help, --dry-run --json, real apply, and fail-safe exit 1 on missing/corrupt DB', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'neeko-gc-cli-test-'));
    tempRoots.push(root);
    const workspaceDir = path.join(root, 'workspace');
    const stateDir = path.join(root, 'pi-state');
    const dbPath = path.join(stateDir, 'coding.sqlite');
    await mkdir(path.join(workspaceDir, 'projects', 'job_1_aaaaaaaa'), { recursive: true });
    await writeFile(
      path.join(workspaceDir, 'projects', 'job_1_aaaaaaaa', 'payload.bin'),
      Buffer.alloc(2_048, 0x78),
    );
    await mkdir(path.join(workspaceDir, 'job_1_aaaaaaaa', 'delivery'), { recursive: true });
    await writeFile(
      path.join(workspaceDir, 'job_1_aaaaaaaa', 'delivery', 'changes.patch'),
      'diff --git a/a b/a\n',
      'utf8',
    );
    await mkdir(path.join(stateDir, 'pi-coding', 'job_1_aaaaaaaa'), { recursive: true });
    await writeFile(
      path.join(stateDir, 'pi-coding', 'job_1_aaaaaaaa', 'settings.json'),
      '{}',
      'utf8',
    );

    // 1. Missing coding.sqlite -> fail-safe exit 1 + valid JSON output + zero deletions
    const missingLogs: string[] = [];
    const missingCode = await runGcCli(
      ['--workspace-dir', workspaceDir, '--state-dir', stateDir, '--json'],
      { stdout: (line) => missingLogs.push(line) },
    );
    expect(missingCode).toBe(1);
    const missingReport = JSON.parse(missingLogs.join('\n')) as CodingGcResult;
    expect(missingReport.abortedSafe).toBe(true);
    expect(missingReport.dbStatus).toBe('missing');
    expect(missingReport.deletedJobs).toEqual([]);
    expect(fs.existsSync(path.join(workspaceDir, 'projects', 'job_1_aaaaaaaa'))).toBe(true);

    // Seed valid coding.sqlite with expired terminal job (relative to real clock so subprocess test is clock-independent)
    const nowMs = Date.now();
    const db = openDriverIndexDb(dbPath);
    try {
      db.exec('CREATE TABLE coding (id TEXT PRIMARY KEY, snapshot TEXT NOT NULL)');
      db.prepare('INSERT INTO coding VALUES (?, ?)').run(
        'job_1_aaaaaaaa',
        JSON.stringify({
          sessionId: 'job_1_aaaaaaaa',
          status: 'exited',
          endedAt: new Date(nowMs - 96 * HOUR_MS).toISOString(),
        }),
      );
    } finally {
      db.close();
    }

    // 2. --dry-run --json via in-process runGcCli
    const dryLogs: string[] = [];
    const dryCode = await runGcCli(
      [
        '--workspace-dir',
        workspaceDir,
        '--state-dir',
        stateDir,
        '--ttl-hours',
        '24',
        '--dry-run',
        '--json',
      ],
      { stdout: (line) => dryLogs.push(line), nowMs },
    );
    expect(dryCode).toBe(0);
    const dryReport = JSON.parse(dryLogs.join('\n')) as CodingGcResult;
    expect(dryReport.dryRun).toBe(true);
    expect(dryReport.plannedDeletes).toHaveLength(1);
    expect(dryReport.deletedJobs).toEqual([]);
    expect(fs.existsSync(path.join(workspaceDir, 'projects', 'job_1_aaaaaaaa'))).toBe(true);

    // 3. Real subprocess execution via tsx (--help and apply --json)
    const helpProc = spawnSync(process.execPath, [TSX_CLI, GC_SCRIPT, '--help'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    expect(helpProc.status, helpProc.stderr).toBe(0);
    expect(helpProc.stdout).toContain('Usage: tsx scripts/gc-coding-workspace.ts');

    const applyProc = spawnSync(
      process.execPath,
      [
        TSX_CLI,
        GC_SCRIPT,
        '--workspace-dir',
        workspaceDir,
        '--state-dir',
        stateDir,
        '--ttl-hours',
        '24',
        '--json',
      ],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(applyProc.status, applyProc.stderr).toBe(0);
    const applyReport = JSON.parse(applyProc.stdout) as CodingGcResult;
    expect(applyReport.ok).toBe(true);
    expect(applyReport.deletedJobs.map((j) => j.jobId)).toEqual(['job_1_aaaaaaaa']);
    expect(fs.existsSync(path.join(workspaceDir, 'projects', 'job_1_aaaaaaaa'))).toBe(false);
    expect(fs.existsSync(path.join(workspaceDir, 'job_1_aaaaaaaa'))).toBe(false);
    expect(fs.existsSync(path.join(stateDir, 'pi-coding', 'job_1_aaaaaaaa'))).toBe(false);
  });
});
