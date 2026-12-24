import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { GovernedBrain, RemoteTaskCoordinator, SqliteBrainStore } from '../../apps/brain/src/index.js';
import { BrainHttpServer } from '../../apps/brain/src/http-server.js';
import { StreamableHttpMcpClient } from '../../apps/brain/src/tools/mcp-client.js';
import { McpActionPlugin } from '../../apps/brain/src/tools/mcp-plugin.js';
import { RemoteTaskActionPlugin } from '../../apps/brain/src/tools/remote-task-plugin.js';
import { HttpBrainTransport } from '../../apps/gateway/src/brain-transport.js';
import { GatewayServer } from '../../apps/gateway/src/gateway-server.js';
import { OwnerAuthManager } from '../../apps/gateway/src/owner-auth.js';
import { createVerifier } from '../../apps/mcp-host/src/coding-verifier.js';
import { createResearchServer } from '../../apps/mcp-host/src/research-service.js';
import {
  CallbackClient,
  JobManager,
  PiDurableSessionDriver,
  RemoteSandboxCodingRunner,
  startHostHttpServer,
  startSandboxWorker,
} from '../../apps/mcp-host/src/index.js';
import { FileMemoryStore } from '../../packages/memory/src/index.js';
import { systemClock } from '../../packages/protocol/src/index.js';
import { fixtureModel, type FixtureMode } from './pi-coding-model.js';

async function listen(server: Server, cleanup: Array<() => Promise<void>>): Promise<string> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanup.push(async () => {
    server.closeIdleConnections();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('server did not bind');
  return `http://127.0.0.1:${addr.port}`;
}

async function createStack(mode: FixtureMode, opts: { allowUnauthenticated?: boolean; budgetUsd?: number; withResearch?: boolean } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-pc-delivery-'));
  const cleanup: Array<() => Promise<void>> = [];
  const workspaceRoot = path.join(root, 'workspace');
  const repoRoot = path.join(root, 'repo');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
  await fs.mkdir(repoRoot);
  git('init', '-q');
  await fs.writeFile(path.join(repoRoot, 'README.md'), 'original\n');
  git('add', '.');
  git('-c', 'user.email=test@example.invalid', '-c', 'user.name=test', 'commit', '-qm', 'base');
  const baseSha = git('rev-parse', 'HEAD');

  const baseUrl = `${await listen(fixtureModel(mode), cleanup)}/v1`;
  const verifierToken = 'verifier-test-token-0123456789abcdef';
  const verifierUrl = `${await listen(createVerifier({
    repoRoot,
    workspaceRoot,
    commands: [['node', '-e', "require('assert').equal(require('fs').readFileSync('proof.txt','utf8').trim(),'zero-cost')"]],
    token: verifierToken,
  }), cleanup)}/verify`;

  const hostId = 'neeko-pc';
  const authToken = randomUUID();
  const workerToken = randomUUID();
  const stateDir = path.join(root, 'state');
  let researchEndpoint: string | undefined;
  let researchToken: string | undefined;
  if (opts.withResearch) {
    const privateDir = path.join(root, 'research-docs');
    await fs.mkdir(privateDir, { recursive: true });
    await fs.writeFile(path.join(privateDir, 'fixture.txt'), 'research-proof', 'utf8');
    researchToken = randomUUID();
    const researchServer = createResearchServer({
      token: researchToken,
      privateDocs: { fixture: 'fixture.txt' },
      privateDir,
    });
    researchEndpoint = `${await listen(researchServer, cleanup)}/research`;
  }

  const driver = new PiDurableSessionDriver({ workspaceRoot, repoRoot, dbPath: path.join(stateDir, 'pi.sqlite') });
  const worker = await startSandboxWorker({
    host: '127.0.0.1',
    port: 0,
    token: workerToken,
    bin: process.execPath,
    workspaceRoot,
    driver,
    piCoding: {
      repoRoot,
      stateDir,
      baseUrl,
      modelId: 'fake',
      verifierUrl,
      verifierToken,
      pricing: { input: 1, output: 2 },
      maxTokens: 512,
      budgetUsd: opts.budgetUsd ?? 1,
      ...(researchEndpoint && researchToken
        ? { research: { url: researchEndpoint, token: researchToken } }
        : {}),
    },
  });
  cleanup.push(worker.close);

  const runner = new RemoteSandboxCodingRunner({
    baseUrl: worker.url,
    token: workerToken,
    useDurableSessions: true,
    pollIntervalMs: 40,
  });
  const jobManager = new JobManager({
    hostId,
    runner,
    workspaceDir: workspaceRoot,
    callbackClient: new CallbackClient({ secret: randomUUID() }),
  });
  const host = await startHostHttpServer({
    jobManager,
    port: 0,
    authToken,
    allowUnauthenticated: opts.allowUnauthenticated,
    workspaceDir: workspaceRoot,
  });
  cleanup.push(host.close);

  const headers = { authorization: `Bearer ${authToken}` };
  const client = new StreamableHttpMcpClient({
    endpointUrl: host.url,
    headers,
    guardOptions: { allowedHosts: new Set(['127.0.0.1']) },
  });
  const mcpPlugin = new McpActionPlugin({ hostId, client });
  await mcpPlugin.initialize();
  cleanup.push(() => mcpPlugin.close());

  const brainStore = new SqliteBrainStore({ dbPath: path.join(root, 'brain.sqlite'), clock: systemClock });
  brainStore.init();
  brainStore.acquireLease('test-pi-coding-delivery', 24 * 60 * 60 * 1000);
  cleanup.push(async () => brainStore.close());
  const coordinator = new RemoteTaskCoordinator({ brainStore, mcpPlugin, hostId, stalePollAfterMs: 0 });
  const internalToken = randomUUID();
  const ownerAccessToken = randomUUID();
  const brain = new GovernedBrain({
    brainStore,
    memoryStore: new FileMemoryStore({ rootDir: path.join(root, 'memory') }),
    clock: systemClock,
  });
  const api = new BrainHttpServer({
    brain,
    internalToken,
    port: 0,
    downloadArtifact: (id, file) => client.downloadCompletedArtifact(brainStore.getRemoteTask(id), hostId, file),
  });
  const brainBaseUrl = (await api.start()).url;
  cleanup.push(() => api.stop());

  const gateway = new GatewayServer({
    brainTransport: new HttpBrainTransport({ brainBaseUrl, internalToken }),
    internalToken,
    port: 0,
    ownerAuth: new OwnerAuthManager({ nodeEnv: 'production', ownerAccessToken }),
  });
  const edge = (await gateway.start()).url;
  cleanup.push(() => gateway.stop());

  const login = await fetch(`${edge}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: ownerAccessToken }),
  });
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  const plugin = new RemoteTaskActionPlugin({ coordinator, brainStore });

  return {
    root, stateDir, workspaceRoot, repoRoot, git, baseSha, host, headers, client, researchEndpoint, researchToken,
    brainStore, coordinator, edge, cookie, plugin,
    close: async () => {
      for (const fn of cleanup.reverse()) await fn();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}

async function waitTerminal(stack: Awaited<ReturnType<typeof createStack>>, jobId: string) {
  for (;;) {
    await stack.coordinator.reconcileActiveTasks();
    const task = stack.brainStore.getRemoteTask(jobId)!;
    if (!['running', 'queued', 'submitted'].includes(task.status)) return task;
    await new Promise((r) => setTimeout(r, 150));
  }
}

describe('pi-coding delivery end-to-end', () => {
  it('delivers verified SHA-256 patch through 3-hop auth chain and rejects unauthorized/non-terminal/tampered downloads', async () => {
    const stack = await createStack('write_proof', { allowUnauthenticated: true });
    try {
      const submitted = await stack.plugin.execute({
        actionName: 'remote_task.submit',
        arguments: {
          domain: 'coding',
          prompt: 'Create proof.txt containing zero-cost.',
          request_id: randomUUID(),
        },
      });
      expect(submitted.success, submitted.error).toBe(true);
      const { jobId } = submitted.data as { jobId: string };
      const hostArtifactUrl = new URL(`/artifacts/${jobId}/changes.patch`, stack.host.url);

      // Non-terminal download rejected (404) & unauthenticated rejected (401) even with allowUnauthenticated=true
      expect((await fetch(hostArtifactUrl)).status).toBe(401);
      expect((await fetch(hostArtifactUrl, { headers: stack.headers })).status).toBe(404);

      const task = await waitTerminal(stack, jobId);
      expect(task.status, JSON.stringify(task)).toBe('completed');
      expect(task.artifactRefs).toHaveLength(2);
      const [patch, evidence] = await Promise.all(
        task.artifactRefs.map((ref) => stack.client.downloadArtifact(jobId, ref)),
      );
      const proof = JSON.parse(evidence!.toString()) as {
        jobId: string;
        baseSha: string;
        changedFiles: string[];
        checks: Array<{ exitCode: number }>;
        usage: { inputTokens: number; outputTokens: number; costUsdMicros: number };
        patchSha256: string;
      };
      expect(proof).toMatchObject({ jobId, baseSha: stack.baseSha, changedFiles: ['proof.txt'] });
      expect(proof.checks.map((c) => c.exitCode)).toEqual([0]);
      expect(proof.usage).toEqual({ inputTokens: 200, outputTokens: 80, costUsdMicros: 360 });
      expect(task.artifactRefs[0]!.uri).toContain(`#sha256=${proof.patchSha256}`);

      for (const [name, expected] of [
        ['changes.patch', patch!],
        ['verification.json', evidence!],
      ] as const) {
        const downloadUrl = `${stack.edge}/api/artifacts/${jobId}/${name}`;
        expect((await fetch(downloadUrl)).status).toBe(401);
        const res = await fetch(downloadUrl, { headers: { cookie: stack.cookie } });
        expect(res.status).toBe(200);
        expect(res.headers.get('content-disposition')).toContain('attachment');
        expect(res.headers.get('x-content-type-options')).toBe('nosniff');
        expect(res.headers.get('cache-control')).toContain('no-store');
        expect(Buffer.from(await res.arrayBuffer()).equals(expected)).toBe(true);
      }

      expect(stack.brainStore.getAgentSessionByJobId(jobId)).toMatchObject(proof.usage);
      expect(stack.git('status', '--porcelain')).toBe('');
      expect(stack.git('rev-parse', 'HEAD')).toBe(stack.baseSha);
      execFileSync('git', ['apply', '--check', '-'], { cwd: stack.repoRoot, input: patch });
      execFileSync('git', ['apply', '-'], { cwd: stack.repoRoot, input: patch });
      expect((await fs.readFile(path.join(stack.repoRoot, 'proof.txt'), 'utf8')).trim()).toBe('zero-cost');

      expect((await fetch(hostArtifactUrl)).status).toBe(401);
      await expect(stack.client.downloadArtifact('job_0_00000000', task.artifactRefs[0]!)).rejects.toThrow();

      await fs.appendFile(path.join(stack.workspaceRoot, jobId, 'delivery', 'changes.patch'), 'tampered');
      expect((await fetch(hostArtifactUrl, { headers: stack.headers })).status).toBe(404);
    } finally {
      await stack.close();
    }
  }, 60_000);

  it('fails closed on overspend (402 budget_exceeded) and empty patch without publishing artifacts', async () => {
    const over = await createStack('overspend', { budgetUsd: 1 });
    try {
      const sub = await over.plugin.execute({
        actionName: 'remote_task.submit',
        arguments: { domain: 'coding', prompt: 'overspend', request_id: randomUUID() },
      });
      expect(sub.success, sub.error).toBe(true);
      const { jobId } = sub.data as { jobId: string };
      const task = await waitTerminal(over, jobId);
      expect(task.status).toBe('failed');
      expect(task.artifactRefs).toEqual([]);
      expect((task.errorMessage ?? '').toLowerCase()).toMatch(/budget_exceeded|402/);
    } finally {
      await over.close();
    }

    const empty = await createStack('no_edit');
    try {
      const sub = await empty.plugin.execute({
        actionName: 'remote_task.submit',
        arguments: { domain: 'coding', prompt: 'do nothing', request_id: randomUUID() },
      });
      expect(sub.success, sub.error).toBe(true);
      const { jobId } = sub.data as { jobId: string };
      const task = await waitTerminal(empty, jobId);
      expect(task.status).toBe('failed');
      expect(task.artifactRefs).toEqual([]);
      expect((task.errorMessage ?? '').toLowerCase()).toMatch(/empty|verification_failed/);
    } finally {
      await empty.close();
    }
  }, 60_000);

  it('enforces bounded <= 2 MiB streaming reads in Gateway HttpBrainTransport when content-length is missing or spoofed', async () => {
    const cleanup: Array<() => Promise<void>> = [];
    let mode: 'oversized_chunked' | 'mismatch' | 'ok' = 'oversized_chunked';
    const server = createServer((_req, res) => {
      if (mode === 'oversized_chunked') {
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        const chunk = Buffer.alloc(512 * 1024, 0x61);
        for (let i = 0; i < 6; i += 1) res.write(chunk);
        res.end();
      } else if (mode === 'mismatch') {
        res.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-length': '10',
          connection: 'close',
        });
        res.end('short');
      } else {
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        res.end('ok-bytes');
      }
    });
    const brainBaseUrl = await listen(server, cleanup);
    try {
      const transport = new HttpBrainTransport({ brainBaseUrl, internalToken: 'tok-test' });
      expect(await transport.downloadArtifact('job_1_aaaabbbb', 'changes.patch')).toBeNull();
      mode = 'mismatch';
      expect(await transport.downloadArtifact('job_1_aaaabbbb', 'changes.patch')).toBeNull();
      mode = 'ok';
      expect((await transport.downloadArtifact('job_1_aaaabbbb', 'changes.patch'))?.toString()).toBe('ok-bytes');
    } finally {
      for (const fn of cleanup.reverse()) await fn();
    }
  }, 30_000);

  it('delivers verified patch with read-only research intermediary sources and keeps bearer out of CLI', async () => {
    const stack = await createStack('write_proof_with_research', { withResearch: true });
    try {
      expect(stack.researchEndpoint).toBeDefined();
      const unauth = await fetch(stack.researchEndpoint!, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'private', query: 'fixture' }),
      });
      expect(unauth.status).toBe(401);

      const submitted = await stack.plugin.execute({
        actionName: 'remote_task.submit',
        arguments: {
          domain: 'coding',
          prompt: 'Look up private fixture via mcp__neeko__research then create proof.txt containing zero-cost.',
          request_id: randomUUID(),
        },
      });
      expect(submitted.success, submitted.error).toBe(true);
      const { jobId } = submitted.data as { jobId: string };

      const task = await waitTerminal(stack, jobId);
      expect(task.status, JSON.stringify(task)).toBe('completed');
      expect(task.artifactRefs).toHaveLength(2);
      const [patch, evidence] = await Promise.all(
        task.artifactRefs.map((ref) => stack.client.downloadArtifact(jobId, ref)),
      );
      const proof = JSON.parse(evidence!.toString()) as {
        jobId: string;
        baseSha: string;
        changedFiles: string[];
        checks: Array<{ exitCode: number }>;
        sources: Array<{ url: string; title: string }>;
        usage: { inputTokens: number; outputTokens: number; costUsdMicros: number };
        patchSha256: string;
      };
      expect(proof).toMatchObject({ jobId, baseSha: stack.baseSha, changedFiles: ['proof.txt'] });
      expect(proof.checks.map((c) => c.exitCode)).toEqual([0]);
      expect(proof.sources).toContainEqual({ url: 'private:fixture', title: 'fixture' });
      expect(proof.usage).toEqual({ inputTokens: 300, outputTokens: 120, costUsdMicros: 540 });
      expect(task.artifactRefs[0]!.uri).toContain(`#sha256=${proof.patchSha256}`);

      execFileSync('git', ['apply', '--check', '-'], { cwd: stack.repoRoot, input: patch });
      execFileSync('git', ['apply', '-'], { cwd: stack.repoRoot, input: patch });
      expect((await fs.readFile(path.join(stack.repoRoot, 'proof.txt'), 'utf8')).trim()).toBe('zero-cost');

      expect(stack.researchToken).toBeDefined();
      const taskStateDir = path.join(stack.stateDir, 'pi-coding', jobId);
      for (const configFile of ['mcp.json', 'models.json', 'settings.json'] as const) {
        const content = await fs.readFile(path.join(taskStateDir, configFile), 'utf8');
        expect(content, configFile).not.toContain(stack.researchToken!);
      }
    } finally {
      await stack.close();
    }
  }, 60_000);
});
