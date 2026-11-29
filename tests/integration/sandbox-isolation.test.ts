import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  RemoteSandboxCodingRunner,
  startSandboxWorker,
  SubprocessCliCodingRunner,
  type CodingRunnerContext,
} from '../../apps/mcp-host/src/index.js';

/**
 * Coding-domain isolation tests (PR #45 P0-3 / P0-5 / P1-8).
 *
 * Two real boundaries are exercised:
 *   1. `sanitizeChildEnv`: the CLI receives its own model key but never an
 *      MCP control-plane secret, even when the operator allowlists it.
 *   2. control plane <-> sandbox worker: the CLI runs inside
 *      `<workspaceRoot>/<jobId>` over an authenticated HTTP API, and the
 *      control-plane state directory is never its working directory.
 */

const SANDBOX_TOKEN = 'sandbox-token-for-tests-0123456789';

function makeCtx(dir: string, jobId: string, signal?: AbortSignal): CodingRunnerContext {
  return {
    jobId,
    requestId: `req_${jobId}`,
    workspaceDir: dir,
    logFilePath: path.join(dir, `${jobId}.log`),
    arguments: { prompt: 'do the thing' },
    signal: signal ?? new AbortController().signal,
    emitProgress: async () => undefined,
    requestApproval: async () => ({ decision: 'approved' as const }),
  };
}

describe('coding domain isolation', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.().catch(() => undefined);
    }
  });

  it('passes the CLI its own model key but never control-plane secrets', async () => {
    const dir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'neeko-it-env-'));
    cleanups.push(() => fsPromises.rm(dir, { recursive: true, force: true }));

    const saved = {
      OPENAI_API_KEY: process.env['OPENAI_API_KEY'],
      NEEKO_CODING_MODEL_API_KEY: process.env['NEEKO_CODING_MODEL_API_KEY'],
      NEEKO_MCP_HOST_AUTH_TOKEN: process.env['NEEKO_MCP_HOST_AUTH_TOKEN'],
      NEEKO_MCP_CALLBACK_SECRET: process.env['NEEKO_MCP_CALLBACK_SECRET'],
      NEEKO_SANDBOX_WORKER_TOKEN: process.env['NEEKO_SANDBOX_WORKER_TOKEN'],
    };
    process.env['OPENAI_API_KEY'] = 'sk-third-party-model';
    process.env['NEEKO_CODING_MODEL_API_KEY'] = 'sk-coding-model';
    process.env['NEEKO_MCP_HOST_AUTH_TOKEN'] = 'control-plane-bearer';
    process.env['NEEKO_MCP_CALLBACK_SECRET'] = 'control-plane-hmac';
    process.env['NEEKO_SANDBOX_WORKER_TOKEN'] = SANDBOX_TOKEN;
    cleanups.push(async () => {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });

    const runner = new SubprocessCliCodingRunner('it-cli', {
      bin: process.execPath,
      args: [
        '-e',
        [
          'console.log("OPENAI=" + (process.env.OPENAI_API_KEY ?? ""))',
          'console.log("MODEL=" + (process.env.NEEKO_CODING_MODEL_API_KEY ?? ""))',
          'console.log("HOST=" + (process.env.NEEKO_MCP_HOST_AUTH_TOKEN ?? ""))',
          'console.log("HMAC=" + (process.env.NEEKO_MCP_CALLBACK_SECRET ?? ""))',
          'console.log("SANDBOX=" + (process.env.NEEKO_SANDBOX_WORKER_TOKEN ?? ""))',
        ].join(';'),
      ],
      envAllowlist: [
        'OPENAI_API_KEY',
        'NEEKO_CODING_MODEL_API_KEY',
        'NEEKO_MCP_HOST_AUTH_TOKEN',
        'NEEKO_MCP_CALLBACK_SECRET',
        'NEEKO_SANDBOX_WORKER_TOKEN',
      ],
    });

    const result = await runner.run(makeCtx(dir, 'job_env_1'));
    expect(result.summary).toContain('OPENAI=sk-third-party-model');
    expect(result.summary).toContain('MODEL=sk-coding-model');
    expect(result.summary).toContain('HOST=');
    expect(result.summary).not.toContain('control-plane-bearer');
    expect(result.summary).not.toContain('control-plane-hmac');
    expect(result.summary).not.toContain(SANDBOX_TOKEN);
  }, 30_000);

  it('runs the CLI in <workspaceRoot>/<jobId> behind an authenticated worker API', async () => {
    const tmpDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'neeko-it-sandbox-'));
    cleanups.push(() => fsPromises.rm(tmpDir, { recursive: true, force: true }));

    const workspaceRoot = path.join(tmpDir, 'workspace');
    const controlPlaneState = path.join(tmpDir, 'state');
    fs.mkdirSync(workspaceRoot, { recursive: true });
    fs.mkdirSync(controlPlaneState, { recursive: true });
    // Control-plane state that must never be reachable from the CLI cwd.
    fs.writeFileSync(path.join(controlPlaneState, 'jobs.json'), '{"secret":true}');

    const worker = await startSandboxWorker({
      port: 0,
      host: '127.0.0.1',
      token: SANDBOX_TOKEN,
      workspaceRoot,
      bin: process.execPath,
      argsTemplate: [
        '-e',
        'const fs=require("node:fs");fs.writeFileSync("proof.txt",process.cwd());console.log("cwd="+process.cwd())',
      ],
      maxConcurrentJobs: 2,
    });
    cleanups.push(() => worker.close());

    // P0-3: the worker API is fail-closed without the bearer token.
    const unauthenticated = await fetch(`${worker.url}/jobs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jobId: 'job_denied', prompt: 'x' }),
    });
    expect(unauthenticated.status).toBe(401);

    const runner = new RemoteSandboxCodingRunner({
      baseUrl: worker.url,
      token: SANDBOX_TOKEN,
      pollIntervalMs: 40,
      progressIntervalMs: 40,
    });

    const result = await runner.run(makeCtx(tmpDir, 'job_sandbox_1'));
    const jobDir = path.join(workspaceRoot, 'job_sandbox_1');
    const proofPath = path.join(jobDir, 'proof.txt');
    expect(fs.existsSync(proofPath)).toBe(true);
    expect(fs.readFileSync(proofPath, 'utf8')).toBe(jobDir);
    expect(result.summary).toContain(`cwd=${jobDir}`);
    // The CLI could never see the control-plane state file.
    expect(fs.existsSync(path.join(jobDir, 'jobs.json'))).toBe(false);
    expect(fs.existsSync(path.join(controlPlaneState, 'jobs.json'))).toBe(true);
  }, 30_000);

  it('surfaces a non-zero CLI exit as a job failure (no silent success)', async () => {
    const tmpDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'neeko-it-sandbox-'));
    cleanups.push(() => fsPromises.rm(tmpDir, { recursive: true, force: true }));

    const worker = await startSandboxWorker({
      port: 0,
      host: '127.0.0.1',
      token: SANDBOX_TOKEN,
      workspaceRoot: path.join(tmpDir, 'workspace'),
      bin: process.execPath,
      argsTemplate: ['-e', 'console.error("boom");process.exit(3)'],
    });
    cleanups.push(() => worker.close());

    const runner = new RemoteSandboxCodingRunner({
      baseUrl: worker.url,
      token: SANDBOX_TOKEN,
      pollIntervalMs: 40,
      progressIntervalMs: 40,
    });

    await expect(runner.run(makeCtx(tmpDir, 'job_sandbox_fail'))).rejects.toThrow(
      /exited with code 3/,
    );
  }, 30_000);
});
