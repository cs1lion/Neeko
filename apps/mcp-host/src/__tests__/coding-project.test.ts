import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareCodingProject, verifyCodingProject } from '../coding-project.js';

const git = (cwd: string, ...args: string[]) => execFileSync('git', [
  '-c', 'user.name=Local Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false',
  '-c', 'core.autocrlf=false', ...args,
], { cwd, encoding: 'utf8' }).trim();

let root: string;
afterEach(() => {
  vi.unstubAllEnvs();
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

async function project() {
  root = mkdtempSync(path.join(tmpdir(), 'coding project '));
  const repoRoot = path.join(root, 'source');
  const workspaceDir = path.join(root, 'task-42');
  const controller = new AbortController();
  const options = { repoRoot, workspaceDir, signal: controller.signal };
  mkdirSync(repoRoot);
  git(repoRoot, 'init', '-q', '--template=');
  writeFileSync(path.join(repoRoot, 'base.txt'), 'original\n');
  writeFileSync(path.join(repoRoot, 'delete.txt'), 'gone\n');
  writeFileSync(path.join(repoRoot, '.gitignore'), 'ignored.txt\n');
  git(repoRoot, 'add', '-A');
  git(repoRoot, 'commit', '-qm', 'baseline');
  git(repoRoot, 'remote', 'add', 'origin', 'https://fake:credential@example.invalid/nope.git');
  writeFileSync(path.join(repoRoot, 'base.txt'), 'source dirty');
  const { baseSha } = await prepareCodingProject(options);
  const verify = (...commands: string[][]) => verifyCodingProject({ ...options, baseSha, commands });
  return { ...options, baseSha, verify, controller };
}

const ok = ['node', '-e', 'console.log("ok")'];

describe('coding project', () => {
  it('clones committed HEAD independently and replays all working changes against the pinned base', async () => {
    const { repoRoot, workspaceDir, baseSha, signal, verify } = await project();
    expect(baseSha).toBe(git(repoRoot, 'rev-parse', 'HEAD'));
    expect(git(workspaceDir, 'branch', '--show-current')).toBe('neeko-task/task-42');
    expect(git(workspaceDir, 'remote')).toBe('');
    expect(readFileSync(path.join(workspaceDir, 'base.txt'), 'utf8')).toBe('original\n');
    expect(existsSync(path.join(workspaceDir, '.git', 'objects', 'info', 'alternates'))).toBe(false);
    await expect(prepareCodingProject({ repoRoot, workspaceDir, signal })).rejects.toThrow(/empty/);
    const nested = path.join(repoRoot, 'child');
    await expect(prepareCodingProject({ repoRoot, workspaceDir: nested, signal })).rejects.toThrow(/outside/);
    expect(existsSync(nested)).toBe(false);

    writeFileSync(path.join(workspaceDir, 'committed.txt'), 'committed');
    git(workspaceDir, 'add', '-A');
    git(workspaceDir, 'commit', '-qm', 'task commit');
    writeFileSync(path.join(workspaceDir, 'base.txt'), 'edited');
    rmSync(path.join(workspaceDir, 'delete.txt'));
    writeFileSync(path.join(workspaceDir, '新 image.bin'), Buffer.from([0, 1, 255]));
    writeFileSync(path.join(workspaceDir, 'ignored.txt'), 'only in task');
    writeFileSync(path.join(workspaceDir, '.git', 'config'), '[broken config');
    git(repoRoot, 'commit', '-qam', 'source advanced');
    vi.stubEnv('NEEKO_MCP_HOST_TOKEN', 'host-test-value');
    vi.stubEnv('OPENAI_API_KEY', 'third-party-test-value');
    vi.stubEnv('GIT_CONFIG_GLOBAL', path.join(workspaceDir, '.git', 'config'));
    vi.stubEnv('GIT_DIR', workspaceDir);
    const command = [process.execPath, '-e', [
      "const fs = require('node:fs'), assert = require('node:assert/strict')",
      "assert.equal(fs.readFileSync('committed.txt', 'utf8'), 'committed')",
      "assert.equal(fs.readFileSync('base.txt', 'utf8'), 'edited')",
      "assert.deepEqual([...fs.readFileSync('新 image.bin')], [0, 1, 255])",
      "assert.ok(!fs.existsSync('delete.txt') && !fs.existsSync('ignored.txt'))",
      "assert.ok(!Object.keys(process.env).some(k => /^(GIT_|OPENAI_|NEEKO_)/i.test(k)))",
      "assert.equal(process.argv[1], 'a b & echo cow')",
      'console.log(process.cwd())',
    ].join(';'), 'a b & echo cow'];
    const result = await verify(command, ok);
    expect(result.changedFiles).toEqual(['base.txt', 'committed.txt', 'delete.txt', '新 image.bin']);
    expect(result.patch.toString()).toContain('GIT binary patch');
    expect(result.patch.toString()).toContain('-original');
    expect(result.checks[0]?.command).toEqual(command);
    const copy = result.checks[0]!.output.trim();
    expect(copy).toContain('neeko-verify-');
    expect(existsSync(copy)).toBe(false);
    expect(result.checks[1]).toEqual({ command: ok, exitCode: 0, output: 'ok\n' });
    expect(readFileSync(path.join(repoRoot, 'base.txt'), 'utf8')).toBe('source dirty');
  }, 30_000);

  it('rejects missing checks, empty diffs, sensitive files, links and oversized patches', async () => {
    const { workspaceDir, verify } = await project();
    await expect(verify()).rejects.toThrow(/non-empty/);
    await expect(verify([])).rejects.toThrow(/non-empty/);
    await expect(verify(ok)).rejects.toThrow(/empty/i);
    const secret = path.join(workspaceDir, '.env.local');
    writeFileSync(secret, 'PRIVATE=1');
    await expect(verify(ok)).rejects.toThrow(/sensitive/);
    rmSync(secret);
    const link = path.join(workspaceDir, 'link');
    const target = path.join(root, 'outside');
    mkdirSync(target);
    writeFileSync(path.join(target, 'file'), 'outside');
    symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(verify(ok)).rejects.toThrow(/symlink/i);
    rmSync(link, { recursive: true });
    writeFileSync(path.join(workspaceDir, 'big.txt'), 'x'.repeat(2 * 1024 * 1024));
    await expect(verify(ok)).rejects.toThrow(/2 MiB/);
  }, 30_000);

  it('fails closed with bounded, redacted diagnostics and stops at the failed command', async () => {
    const { workspaceDir, verify } = await project();
    writeFileSync(path.join(workspaceDir, 'edit'), 'change');
    vi.stubEnv('NEEKO_MCP_HOST_TOKEN', 'sample-host-credential');
    const script = `console.error('failed check sample-host-credential API_KEY=hidden-value'); console.log('x'.repeat(60000)); process.exitCode = 17`;
    const error = await verify(ok, ['node', '-e', script], ok).catch((cause: Error) => cause);
    expect(error).toBeInstanceOf(Error);
    const message = String(error);
    expect(message).toMatch(/node -e.*exit 17.*failed check/s);
    expect(message).not.toMatch(/sample-host-credential|hidden-value/);
    expect(message.length).toBeLessThan(9_000);
  }, 30_000);

  it('aborts a running command tree and cleans up the verification copy', async () => {
    const { workspaceDir, verify, controller } = await project();
    writeFileSync(path.join(workspaceDir, 'edit'), 'change');
    const marker = path.join(root, 'ready');
    const pending = verify(['node', '-e', [
      "const child = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 15000)'], { stdio: 'inherit' })",
      "require('node:fs').writeFileSync(process.argv[1], process.cwd())",
      'setTimeout(()=>{}, 15000)',
    ].join(';'), marker]);
    const assertion = expect(pending).rejects.toThrow(/abort/i);
    try {
      await vi.waitFor(() => expect(existsSync(marker)).toBe(true), { timeout: 12_000 });
    } finally { controller.abort(); }
    await assertion;
    expect(existsSync(readFileSync(marker, 'utf8'))).toBe(false);
  }, 20_000);

  it('rejects edits to B4b protected verification inputs and eval_unit redline tests', async () => {
    const protectedFiles = [
      'tests/architecture/invariants.test.ts',
      'scripts/verify-closure.ts',
      'apps/brain/src/__tests__/brain-core.test.ts',
      'apps/brain/src/__tests__/governed-brain-redlines.test.ts',
      'packages/telemetry/src/__tests__/redacting-span-processor.test.ts',
      'apps/mcp-host/src/verification-runner.ts',
      'apps/mcp-host/src/git-receipt.ts',
    ];
    for (const rel of protectedFiles) {
      const { workspaceDir, verify } = await project();
      const target = path.join(workspaceDir, rel);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, '// tampered\n');
      await expect(verify(ok), rel).rejects.toThrow(/verification configuration/i);
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  }, 60_000);

  it.runIf(process.platform === 'win32')('runs pnpm.cmd through Node without a shell', async () => {
    const { workspaceDir, verify } = await project();
    writeFileSync(path.join(workspaceDir, 'edit'), 'change');
    const { checks } = await verify(['pnpm.cmd', '--version']);
    expect(checks[0]?.output).toMatch(/\d+\.\d+\.\d+/);
  }, 20_000);
});
