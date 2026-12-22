import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runExecutionVerification } from '../../apps/mcp-host/src/index.js';

/**
 * Heavy real monorepo L2 worktree verification test (P0-B4b).
 *
 * Isolated from `pnpm test:unit` and executed via `pnpm test:integration:l2`
 * (`--maxWorkers=1`) because two full L2 runs spawn parallel `tsc --noEmit`
 * and `vitest` subprocesses that starve latency-sensitive tests on 4-core CI runners.
 */

const execFileAsync = promisify(execFile);
const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REAL_REPO_ROOT = path.resolve(THIS_DIR, '../..');

/** Parse a positive integer env override; illegal/<=0 values fall back to the platform default. */
function parsePositiveEnv(value: string | undefined): number | undefined {
  if (value === undefined || value.trim().length === 0) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return Math.floor(parsed);
}

const L2_TEST_TIMEOUT_MS =
  parsePositiveEnv(process.env.NEEKO_L2_TEST_TIMEOUT_MS) ??
  (process.platform === 'win32' ? 900_000 : 300_000);
const L2_HOOK_TIMEOUT_MS =
  parsePositiveEnv(process.env.NEEKO_L2_HOOK_TIMEOUT_MS) ??
  (process.platform === 'win32' ? 180_000 : 30_000);

describe('P0-B4b real monorepo L2 worktree verification', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'neeko-b4b-real-l2-'));
  });

  afterEach(async () => {
    await fsp.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }, L2_HOOK_TIMEOUT_MS);

  it('runs real non-mocked L2 verification on a clean git worktree of the monorepo and catches a deliberate cross-package type error', async () => {
    const branchName = `neeko-evo/b4b-real-l2-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    const worktreeDir = path.join(tmpDir, 'real-l2-wt');
    await execFileAsync(
      'git',
      ['worktree', 'add', worktreeDir, '-b', branchName, 'HEAD'],
      { cwd: REAL_REPO_ROOT },
    );

    try {
      // Confirm genuinely clean git worktree without any pre-existing node_modules
      expect(fs.existsSync(path.join(worktreeDir, 'node_modules'))).toBe(false);
      expect(fs.existsSync(path.join(worktreeDir, 'packages', 'protocol', 'node_modules'))).toBe(
        false,
      );
      expect(fs.existsSync(path.join(worktreeDir, 'apps', 'brain', 'node_modules'))).toBe(false);

      const { stdout: baseOut } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
        cwd: worktreeDir,
      });
      const baseCommit = baseOut.trim();

      // 1. Positive real L2: add a worktree-only export in @neeko/protocol AND consume it in apps/brain.
      //    If apps/brain/node_modules/@neeko/protocol leaked back to REAL_REPO_ROOT, tsc would fail!
      const protoFile = path.join(worktreeDir, 'packages', 'protocol', 'src', 'remote-task.ts');
      const brainFile = path.join(worktreeDir, 'apps', 'brain', 'src', 'cron.ts');
      const origProto = await fsp.readFile(protoFile, 'utf8');
      const origBrain = await fsp.readFile(brainFile, 'utf8');
      await fsp.writeFile(
        protoFile,
        `${origProto}\nexport const B4B_WORKTREE_PROOF = 'worktree-ok' as const;\n`,
        'utf8',
      );
      await fsp.writeFile(
        brainFile,
        `import { B4B_WORKTREE_PROOF } from '@neeko/protocol';\n${origBrain}\nexport const __b4bBrainProof: 'worktree-ok' = B4B_WORKTREE_PROOF;\n`,
        'utf8',
      );
      await execFileAsync(
        'git',
        ['add', 'packages/protocol/src/remote-task.ts', 'apps/brain/src/cron.ts'],
        { cwd: worktreeDir },
      );
      await execFileAsync(
        'git',
        [
          '-c',
          'user.email=test@neeko.local',
          '-c',
          'user.name=Neeko Test',
          'commit',
          '-m',
          'test: valid cross-package worktree edit',
        ],
        { cwd: worktreeDir },
      );
      const { stdout: okHeadOut } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
        cwd: worktreeDir,
      });
      const okHead = okHeadOut.trim();

      const okReceipt = await runExecutionVerification({
        jobId: 'job_real_l2_ok',
        requestId: 'self_dev:evo_real_l2_ok',
        workspaceDir: worktreeDir,
        repoRoot: REAL_REPO_ROOT,
        branchName,
        baseCommit,
        headCommit: okHead,
        profile: 'L2',
      });
      expect(
        okReceipt.passed,
        okReceipt.commands.map((c) => `${c.id}:${c.passed}:${c.outputTail.slice(-200)}`).join('\n'),
      ).toBe(true);
      expect(okReceipt.passedCount).toBe(4);
      expect(okReceipt.totalCount).toBe(4);
      expect(okReceipt.postVerifyHeadCommit).toBe(okHead);
      expect(okReceipt.postVerifyWorktreeClean).toBe(true);
      expect(fs.existsSync(path.join(worktreeDir, 'node_modules'))).toBe(false);
      expect(fs.existsSync(path.join(worktreeDir, 'packages', 'protocol', 'node_modules'))).toBe(
        false,
      );
      expect(fs.existsSync(path.join(worktreeDir, 'apps', 'brain', 'node_modules'))).toBe(false);

      // 2. Negative counter-proof: break the exported type in worktree's @neeko/protocol;
      //    real `typecheck` MUST fail fail-closed and still clean up the overlay.
      await fsp.writeFile(
        protoFile,
        `${origProto}\nexport const B4B_WORKTREE_PROOF: number = 'broken-type';\n`,
        'utf8',
      );
      await execFileAsync('git', ['add', 'packages/protocol/src/remote-task.ts'], {
        cwd: worktreeDir,
      });
      await execFileAsync(
        'git',
        [
          '-c',
          'user.email=test@neeko.local',
          '-c',
          'user.name=Neeko Test',
          'commit',
          '-m',
          'test: deliberate broken type in protocol',
        ],
        { cwd: worktreeDir },
      );
      const { stdout: badHeadOut } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
        cwd: worktreeDir,
      });

      const badReceipt = await runExecutionVerification({
        jobId: 'job_real_l2_bad',
        requestId: 'self_dev:evo_real_l2_bad',
        workspaceDir: worktreeDir,
        repoRoot: REAL_REPO_ROOT,
        branchName,
        baseCommit,
        headCommit: badHeadOut.trim(),
        profile: 'L2',
      });
      expect(badReceipt.passed).toBe(false);
      const tc = badReceipt.commands.find((c) => c.id === 'typecheck');
      expect(tc?.passed).toBe(false);
      expect(tc?.exitCode).not.toBe(0);
      expect(tc?.outputTail).toMatch(/TS2322|B4B_WORKTREE_PROOF/);
      expect(badReceipt.postVerifyWorktreeClean).toBe(true);
      expect(fs.existsSync(path.join(worktreeDir, 'node_modules'))).toBe(false);
      expect(fs.existsSync(path.join(worktreeDir, 'apps', 'brain', 'node_modules'))).toBe(false);
    } finally {
      await execFileAsync('git', ['worktree', 'remove', '--force', worktreeDir], {
        cwd: REAL_REPO_ROOT,
      }).catch(() => undefined);
      await execFileAsync('git', ['branch', '-D', branchName], { cwd: REAL_REPO_ROOT }).catch(
        () => undefined,
      );
    }
  }, L2_TEST_TIMEOUT_MS);
});
