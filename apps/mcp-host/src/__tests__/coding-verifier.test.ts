import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { prepareCodingProject } from '../coding-project.js';
import { createVerifier, requestVerification } from '../coding-verifier.js';

const TEST_VERIFIER_TOKEN = 'verifier-test-token-0123456789abcdef';

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    [
      '-c', 'user.name=Test Author',
      '-c', 'user.email=test@example.invalid',
      '-c', 'commit.gpgsign=false',
      '-c', 'core.autocrlf=false',
      ...args,
    ],
    { cwd, encoding: 'utf8' },
  ).trim();
}

async function listenServer(
  server: http.Server,
  cleanups: Array<() => Promise<void>>,
): Promise<string> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(async () => {
    server.closeIdleConnections?.();
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('server did not bind');
  }
  return `http://127.0.0.1:${addr.port}/verify`;
}

describe('coding-verifier requestVerification bounded 409 retry', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) {
      await fn();
    }
  });

  it('retries HTTP 409 verifier_busy with bounded backoff and succeeds on subsequent 200', async () => {
    const jobId = 'job_1_aaaabbbb';
    const baseSha = 'a'.repeat(40);
    const patchBytes = Buffer.from('diff --git a/a.txt b/a.txt\n', 'utf8');
    let calls = 0;

    const server = http.createServer((_req, res) => {
      calls += 1;
      if (calls <= 2) {
        res.writeHead(409).end('verifier_busy');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          jobId,
          baseSha,
          patch: patchBytes.toString('base64'),
          changedFiles: ['a.txt'],
          checks: [{ command: ['node', '-v'], exitCode: 0, output: 'v22\n' }],
        }),
      );
    });
    const url = await listenServer(server, cleanups);

    const retries: Array<{ attempt: number; delayMs: number; elapsedMs: number }> = [];
    const verified = await requestVerification(url, jobId, baseSha, new AbortController().signal, TEST_VERIFIER_TOKEN, {
      busyRetryTimeoutMs: 2_000,
      busyRetryInitialDelayMs: 10,
      busyRetryMaxDelayMs: 40,
      onBusyRetry: (info) => retries.push(info),
    });

    expect(calls).toBe(3);
    expect(retries).toHaveLength(2);
    expect(retries.map((r) => r.attempt)).toEqual([1, 2]);
    for (const r of retries) {
      expect(r.delayMs).toBeGreaterThanOrEqual(0);
      expect(r.delayMs).toBeLessThanOrEqual(40);
    }
    expect(verified.jobId).toBe(jobId);
    expect(verified.baseSha).toBe(baseSha);
    expect(verified.patch.equals(patchBytes)).toBe(true);
    expect(verified.changedFiles).toEqual(['a.txt']);
  });

  it('fails cleanly with verification_failed: verifier_busy when retry budget expires', async () => {
    const jobId = 'job_2_bbbbcccc';
    const baseSha = 'b'.repeat(40);
    let calls = 0;

    const server = http.createServer((_req, res) => {
      calls += 1;
      res.writeHead(409).end('verifier_busy');
    });
    const url = await listenServer(server, cleanups);

    const startedAt = Date.now();
    await expect(
      requestVerification(url, jobId, baseSha, new AbortController().signal, TEST_VERIFIER_TOKEN, {
        busyRetryTimeoutMs: 50,
        busyRetryInitialDelayMs: 10,
        busyRetryMaxDelayMs: 20,
      }),
    ).rejects.toThrow(/^verification_failed: verifier_busy$/);
    const elapsedMs = Date.now() - startedAt;

    expect(calls).toBeGreaterThanOrEqual(2);
    expect(elapsedMs).toBeLessThan(1_500);

    // Zero budget fails immediately on first 409 without retrying
    const callsBeforeZero = calls;
    await expect(
      requestVerification(url, jobId, baseSha, new AbortController().signal, TEST_VERIFIER_TOKEN, {
        busyRetryTimeoutMs: 0,
        busyRetryInitialDelayMs: 10,
        busyRetryMaxDelayMs: 20,
      }),
    ).rejects.toThrow(/^verification_failed: verifier_busy$/);
    expect(calls - callsBeforeZero).toBe(1);
  });

  it('does not retry non-409 errors or non-verifier_busy 409 responses', async () => {
    const jobId = 'job_3_ccccdddd';
    const baseSha = 'c'.repeat(40);
    let status = 422;
    let body = 'checks_failed';
    let calls = 0;

    const server = http.createServer((_req, res) => {
      calls += 1;
      res.writeHead(status).end(body);
    });
    const url = await listenServer(server, cleanups);

    for (const tc of [
      { status: 400, body: 'invalid_request' },
      { status: 422, body: 'checks_failed' },
      { status: 500, body: 'internal_error' },
      { status: 409, body: 'unrelated_conflict' },
    ]) {
      status = tc.status;
      body = tc.body;
      const before = calls;
      await expect(
        requestVerification(url, jobId, baseSha, new AbortController().signal, TEST_VERIFIER_TOKEN, {
          busyRetryTimeoutMs: 2_000,
          busyRetryInitialDelayMs: 10,
          busyRetryMaxDelayMs: 40,
        }),
      ).rejects.toThrow(`verification_failed: ${tc.body}`);
      expect(calls - before).toBe(1);
    }
  });

  it('aborts promptly via AbortSignal while sleeping in retry backoff', async () => {
    const jobId = 'job_4_ddddeeee';
    const baseSha = 'd'.repeat(40);
    let calls = 0;

    const server = http.createServer((_req, res) => {
      calls += 1;
      res.writeHead(409).end('verifier_busy');
    });
    const url = await listenServer(server, cleanups);

    const controller = new AbortController();
    const startedAt = Date.now();
    await expect(
      requestVerification(url, jobId, baseSha, controller.signal, TEST_VERIFIER_TOKEN, {
        busyRetryTimeoutMs: 30_000,
        busyRetryInitialDelayMs: 10_000,
        busyRetryMaxDelayMs: 10_000,
        onBusyRetry: () => {
          setTimeout(() => controller.abort('cancelled_by_owner'), 25);
        },
      }),
    ).rejects.toBe('cancelled_by_owner');
    const elapsedMs = Date.now() - startedAt;

    expect(calls).toBe(1);
    expect(elapsedMs).toBeLessThan(1_500);

    // Also verify default AbortError when abort() is called without a custom reason
    const defaultController = new AbortController();
    const callsBeforeDefault = calls;
    await expect(
      requestVerification(url, jobId, baseSha, defaultController.signal, TEST_VERIFIER_TOKEN, {
        busyRetryTimeoutMs: 30_000,
        busyRetryInitialDelayMs: 10_000,
        busyRetryMaxDelayMs: 10_000,
        onBusyRetry: () => {
          setTimeout(() => defaultController.abort(), 20);
        },
      }),
    ).rejects.toThrow(/abort/i);
    expect(calls - callsBeforeDefault).toBe(1);
  });

  it('completes 4 concurrent jobs against real 2-slot createVerifier with zero drops while preserving server cap', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-verifier-burst-'));
    cleanups.push(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5 }));
    const repoRoot = path.join(root, 'repo');
    const workspaceRoot = path.join(root, 'workspace');
    const activeDir = path.join(root, 'active-slots');
    const peaksFile = path.join(root, 'peaks.log');
    await fs.mkdir(repoRoot, { recursive: true });
    await fs.mkdir(activeDir, { recursive: true });

    git(repoRoot, 'init', '-q');
    await fs.writeFile(path.join(repoRoot, 'README.md'), 'base\n', 'utf8');
    git(repoRoot, 'add', '.');
    git(repoRoot, 'commit', '-qm', 'base');

    const jobIds = [
      'job_1_11111111',
      'job_2_22222222',
      'job_3_33333333',
      'job_4_44444444',
    ] as const;

    let baseSha = '';
    for (const [idx, jobId] of jobIds.entries()) {
      const workspaceDir = path.join(workspaceRoot, 'projects', jobId);
      const prepared = await prepareCodingProject({
        repoRoot,
        workspaceDir,
        signal: new AbortController().signal,
      });
      baseSha = prepared.baseSha;
      await fs.writeFile(path.join(workspaceDir, `job-${idx + 1}.txt`), `change-${idx + 1}\n`, 'utf8');
    }

    const checkScript = [
      "const fs = require('node:fs'), path = require('node:path');",
      'const activeDir = process.argv[1], peaksFile = process.argv[2];',
      'const marker = path.join(activeDir, `${process.pid}-${Math.random().toString(16).slice(2)}.slot`);',
      "fs.writeFileSync(marker, '1');",
      "const concurrent = fs.readdirSync(activeDir).filter((f) => f.endsWith('.slot')).length;",
      "fs.appendFileSync(peaksFile, `${concurrent}\\n`);",
      'setTimeout(() => { try { fs.unlinkSync(marker); } catch {} console.log("verified"); }, 350);',
    ].join(' ');

    const verifierServer = createVerifier({
      repoRoot,
      workspaceRoot,
      commands: [[process.execPath, '-e', checkScript, activeDir, peaksFile]],
      token: TEST_VERIFIER_TOKEN,
    });
    const verifierUrl = await listenServer(verifierServer, cleanups);

    let totalBusyRetries = 0;
    const results = await Promise.all(
      jobIds.map((jobId) =>
        requestVerification(verifierUrl, jobId, baseSha, new AbortController().signal, TEST_VERIFIER_TOKEN, {
          busyRetryTimeoutMs: 25_000,
          busyRetryInitialDelayMs: 40,
          busyRetryMaxDelayMs: 120,
          onBusyRetry: () => {
            totalBusyRetries += 1;
          },
        }),
      ),
    );

    expect(results).toHaveLength(4);
    for (const [idx, verified] of results.entries()) {
      expect(verified.jobId).toBe(jobIds[idx]);
      expect(verified.baseSha).toBe(baseSha);
      expect(verified.changedFiles).toEqual([`job-${idx + 1}.txt`]);
      expect(verified.checks).toHaveLength(1);
      expect(verified.checks[0]?.exitCode).toBe(0);
    }

    // Proves server-side 2-slot cap stayed active and triggered client retries without dropping any job
    expect(totalBusyRetries).toBeGreaterThanOrEqual(2);
    const observedCounts = (await fs.readFile(peaksFile, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => Number(line));
    expect(observedCounts).toHaveLength(4);
    expect(Math.max(...observedCounts)).toBeLessThanOrEqual(2);
  }, 30_000);
});

describe('coding-verifier token auth (T9 / D-03)', () => {
  const cleanups: Array<() => Promise<void>> = [];
  const token = 'verifier-token-0123456789abcdef';

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) {
      await fn();
    }
  });

  it('rejects /verify and /health without a token or with a wrong token', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-verifier-auth-'));
    cleanups.push(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5 }));
    const server = createVerifier({
      repoRoot: path.join(root, 'repo'),
      workspaceRoot: path.join(root, 'workspace'),
      commands: [[process.execPath, '-e', 'process.exit(0)']],
      token,
    });
    const verifyUrl = await listenServer(server, cleanups);
    const baseUrl = verifyUrl.replace(/\/verify$/, '');
    const payload = JSON.stringify({ jobId: 'job_1_aaaabbbb', baseSha: 'a'.repeat(40) });

    const noToken = await fetch(verifyUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: payload,
    });
    expect(noToken.status).toBe(401);
    expect(await noToken.text()).toContain('unauthorized');

    const wrongToken = await fetch(verifyUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer wrong-token-0123456789abcdef',
      },
      body: payload,
    });
    expect(wrongToken.status).toBe(401);

    const healthNoToken = await fetch(`${baseUrl}/health`);
    expect(healthNoToken.status).toBe(401);

    const withToken = await fetch(verifyUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: payload,
    });
    // Auth passes; verification itself fails with 422 because repoRoot does not exist.
    expect(withToken.status).toBe(422);
  });

  it('refuses to construct a verifier when the token is missing, blank, or short', () => {
    const options = { repoRoot: '/repo', workspaceRoot: '/workspace', commands: [['node', '-v']] };
    expect(() => createVerifier({ ...options, token: '' })).toThrow(/token/i);
    expect(() => createVerifier({ ...options, token: '   ' })).toThrow(/token/i);
    expect(() => createVerifier({ ...options, token: 'short' })).toThrow(/token/i);
  });

  it('sends the bearer token from requestVerification and refuses an empty token', async () => {
    const jobId = 'job_5_eeeeffff';
    const baseSha = 'e'.repeat(40);
    const patchBytes = Buffer.from('diff --git a/a.txt b/a.txt\n', 'utf8');
    const seenAuth: Array<string | undefined> = [];
    const server = http.createServer((req, res) => {
      seenAuth.push(req.headers.authorization);
      if (req.headers.authorization !== `Bearer ${token}`) {
        res.writeHead(401).end('unauthorized');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          jobId,
          baseSha,
          patch: patchBytes.toString('base64'),
          changedFiles: ['a.txt'],
          checks: [{ command: ['node', '-v'], exitCode: 0, output: 'v22\n' }],
        }),
      );
    });
    const url = await listenServer(server, cleanups);
    const verified = await requestVerification(url, jobId, baseSha, new AbortController().signal, token);
    expect(verified.jobId).toBe(jobId);
    expect(seenAuth).toEqual([`Bearer ${token}`]);

    const callsBefore = seenAuth.length;
    await expect(
      requestVerification(url, jobId, baseSha, new AbortController().signal, '   '),
    ).rejects.toThrow(/token/i);
    expect(seenAuth.length).toBe(callsBefore);
  });

  it('coding-verifier-main refuses to start when NEEKO_CODING_VERIFIER_TOKEN is unset', async () => {
    const repoRootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
    const env = { ...process.env };
    delete env.NEEKO_CODING_VERIFIER_TOKEN;
    const result = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
      const child = spawn(
        process.execPath,
        ['--import', 'tsx', 'apps/mcp-host/src/coding-verifier-main.ts'],
        { cwd: repoRootDir, env, stdio: ['ignore', 'ignore', 'pipe'] },
      );
      let stderr = '';
      child.stderr.on('data', (chunk) => {
        stderr += String(chunk);
      });
      // Hang guard; normal rejection exits in a couple of seconds.
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
      }, 15_000);
      child.on('exit', (code) => {
        clearTimeout(timer);
        resolve({ code, stderr });
      });
    });
    expect(result.stderr).toContain('NEEKO_CODING_VERIFIER_TOKEN');
    expect(result.code).not.toBe(0);
    expect(result.code).not.toBeNull();
  }, 30_000);
});
