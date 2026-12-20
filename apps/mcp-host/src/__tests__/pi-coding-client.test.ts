import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startCodingResearch } from '../coding-research.js';
import { runPiCoding } from '../pi-coding-client.js';

const sse = (obj: unknown) => `data: ${JSON.stringify(obj)}\n\n`;
const sseText = (text: string, p = 10, c = 5) => [
  sse({ id: 'c1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] }),
  sse({ id: 'c1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
  sse({ id: 'c1', object: 'chat.completion.chunk', choices: [], usage: { prompt_tokens: p, completion_tokens: c, total_tokens: p + c } }),
  'data: [DONE]\n\n',
].join('');
const sseTool = (id: string, name: string, args: unknown, p = 12, c = 6) => [
  sse({ id: 'c1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: '' } }] }, finish_reason: null }] }),
  sse({ id: 'c1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] }, finish_reason: null }] }),
  sse({ id: 'c1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }),
  sse({ id: 'c1', object: 'chat.completion.chunk', choices: [], usage: { prompt_tokens: p, completion_tokens: c, total_tokens: p + c } }),
  'data: [DONE]\n\n',
].join('');

describe('runPiCoding', () => {
  const servers: Server[] = [];
  const dirs: string[] = [];

  afterEach(async () => {
    for (const s of servers.splice(0)) {
      s.closeAllConnections?.();
      await new Promise<void>((r) => s.close(() => r()));
    }
    for (const d of dirs.splice(0)) {
      await rm(d, { recursive: true, force: true, maxRetries: 3 });
    }
  });

  async function setup(handler: Parameters<typeof createServer>[1]) {
    const server = createServer(handler);
    servers.push(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('server failed to bind');
    const stateDir = await mkdtemp(path.join(os.tmpdir(), 'neeko-pi-state-'));
    const workDir = await mkdtemp(path.join(os.tmpdir(), 'neeko-pi-work-'));
    dirs.push(stateDir, workDir);
    return { baseUrl: `http://127.0.0.1:${addr.port}/v1`, stateDir, workDir };
  }

  it('runs isolated --mode rpc with --no-mcp/--no-context-files, handles U+2028/U+2029, ls({}), and steer', async () => {
    const rawBodies: string[] = [];
    let toolNames: string[] = [];
    let turn = 0;
    let sendSteer: ((text: string) => Promise<boolean>) | undefined;
    let steered = false;
    const { baseUrl, stateDir, workDir } = await setup(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const raw = Buffer.concat(chunks).toString('utf8');
      rawBodies.push(raw);
      const parsed = JSON.parse(raw) as { tools?: Array<{ function?: { name?: string } }> };
      toolNames = (parsed.tools ?? []).map((t) => t.function?.name ?? '');
      turn += 1;
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      if (turn === 1) res.end(sseTool('c_ls', 'ls', {}));
      else if (turn === 2) res.end(sseTool('c_rd', 'read', { path: 'sep.txt' }));
      else if (turn === 3) res.end(sseTool('c_wr', 'write', { path: 'proof.txt', content: 'pi-ok' }));
      else if (turn === 4) {
        res.write(sse({ id: 'c4', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: 'partial-' }, finish_reason: null }] }));
        if (sendSteer && !steered) {
          steered = true;
          void sendSteer('steer-marker');
        }
        await new Promise((r) => setTimeout(r, 250));
        res.write(sse({ id: 'c4', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: 'done' }, finish_reason: 'stop' }] }));
        res.write(sse({ id: 'c4', object: 'chat.completion.chunk', choices: [], usage: { prompt_tokens: 15, completion_tokens: 5, total_tokens: 20 } }));
        res.end('data: [DONE]\n\n');
      } else res.end(sseText('Completed after steer.'));
    });

    await mkdir(path.join(workDir, '.pi'), { recursive: true });
    await writeFile(path.join(workDir, 'AGENTS.md'), 'SECRET_AGENTS_MARKER', 'utf8');
    await writeFile(path.join(workDir, 'sep.txt'), 'a\u2028b\u2029c\n', 'utf8');
    await writeFile(path.join(stateDir, 'mcp.json'), JSON.stringify({
      mcpServers: { forbidden: { command: process.execPath, args: ['-e', 'process.exit(99)'], exposure: 'direct' } },
    }), 'utf8');

    const controller = new AbortController();
    const progress: string[] = [];
    const summary = await runPiCoding({
      cwd: workDir, stateDir, modelId: 'mock-model', baseUrl, prompt: 'edit proof', signal: controller.signal,
      onReady: (steer) => {
        sendSteer = steer;
      },
      onProgress: (text) => progress.push(text),
    });

    expect(summary).toContain('Completed after steer');
    expect(await readFile(path.join(workDir, 'proof.txt'), 'utf8')).toBe('pi-ok');
    expect(toolNames).toEqual(['read', 'edit', 'write', 'grep', 'find', 'ls']);
    expect(rawBodies.every((b) => !b.includes('SECRET_AGENTS_MARKER'))).toBe(true);
    expect(rawBodies.some((b) => b.includes('steer-marker'))).toBe(true);
    expect(progress.length).toBeGreaterThan(0);
  }, 45_000);

  it('rejects HTTP 402 budget_exceeded even when CLI exits 0 with omitted text', async () => {
    const { baseUrl, stateDir, workDir } = await setup(async (_req, res) => {
      res.writeHead(402, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'budget_exceeded', message: 'budget_exceeded' } }));
    });
    await expect(runPiCoding({
      cwd: workDir, stateDir, modelId: 'mock-model', baseUrl, prompt: 'over budget',
      signal: new AbortController().signal, onReady: () => undefined, onProgress: () => undefined,
    })).rejects.toThrow(/budget_exceeded|402/i);
  }, 30_000);

  it('rejects length-truncated assistant turns and non-loopback baseUrl', async () => {
    const { baseUrl, stateDir, workDir } = await setup(async (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      res.end([
        sse({ id: 'c1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: 'cut off' }, finish_reason: null }] }),
        sse({ id: 'c1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'length' }] }),
        sse({ id: 'c1', object: 'chat.completion.chunk', choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }),
        'data: [DONE]\n\n',
      ].join(''));
    });
    await expect(runPiCoding({
      cwd: workDir, stateDir, modelId: 'mock-model', baseUrl, prompt: 'truncate me',
      signal: new AbortController().signal, onReady: () => undefined, onProgress: () => undefined,
    })).rejects.toThrow(/length/i);

    await expect(runPiCoding({
      cwd: workDir, stateDir, modelId: 'mock-model', baseUrl: 'https://example.com/v1', prompt: 'nope',
      signal: new AbortController().signal, onReady: () => undefined, onProgress: () => undefined,
    })).rejects.toThrow(/loopback/i);
  }, 30_000);

  it('wires real startCodingResearch() into pi --mode rpc with exact mcp__neeko__research allowlist and no bash', async () => {
    const token = 'test-research-bearer-secret-value';
    const stub = createServer(async (req, res) => {
      if (req.method !== 'POST' || req.url !== '/research' || req.headers.authorization !== `Bearer ${token}`) {
        res.writeHead(401).end();
        return;
      }
      for await (const _chunk of req) { /* drain */ }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        sources: [{ url: 'private:fixture', title: 'fixture', excerpt: 'research-proof', trust: 'untrusted' }],
      }));
    });
    servers.push(stub);
    stub.listen(0, '127.0.0.1');
    await once(stub, 'listening');
    const stubAddr = stub.address();
    if (!stubAddr || typeof stubAddr === 'string') throw new Error('stub failed to bind');

    const rawBodies: string[] = [];
    const seenToolNames: string[][] = [];
    let turn = 0;
    const { baseUrl, stateDir, workDir } = await setup(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const raw = Buffer.concat(chunks).toString('utf8');
      rawBodies.push(raw);
      const parsed = JSON.parse(raw) as {
        tools?: Array<{ function?: { name?: string } }>;
        messages?: Array<{ role: string; content?: string }>;
      };
      seenToolNames.push((parsed.tools ?? []).map((t) => t.function?.name ?? ''));
      turn += 1;
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      if (turn === 1) {
        res.end(sseTool('c_res', 'mcp__neeko__research', { kind: 'private', query: 'fixture' }));
      } else {
        const toolText = JSON.stringify((parsed.messages ?? []).filter((m) => m.role === 'tool'));
        expect(toolText).toContain('<untrusted_sources>');
        expect(toolText).toContain('research-proof');
        res.end(sseText('Research completed.'));
      }
    });

    await writeFile(path.join(workDir, 'AGENTS.md'), 'SECRET_AGENTS_MARKER', 'utf8');
    const sources: Array<{ url: string; title: string }> = [];
    const controller = new AbortController();
    const research = await startCodingResearch({
      url: `http://127.0.0.1:${stubAddr.port}/research`,
      token,
      signal: controller.signal,
      onSource: (source) => { sources.push(source); },
    });
    try {
      expect((await fetch(research.url, { method: 'GET' })).status).toBe(405);
      const badOrigin = new URL('/denied', `https:${'//'}evil.invalid`).origin;
      expect((await fetch(research.url, { method: 'POST', headers: { origin: badOrigin } })).status).toBe(404);

      const summary = await runPiCoding({
        cwd: workDir,
        stateDir,
        modelId: 'mock-model',
        baseUrl,
        researchUrl: research.url,
        prompt: 'look up fixture and finish',
        signal: controller.signal,
        onReady: () => undefined,
        onProgress: () => undefined,
      });

      expect(summary).toContain('Research completed');
      expect(seenToolNames[0]).toEqual(['read', 'edit', 'write', 'grep', 'find', 'ls', 'mcp__neeko__research']);
      expect(seenToolNames.every((list) => !list.includes('bash') && !list.includes('codemode') && !list.includes('tool_search'))).toBe(true);
      expect(rawBodies.every((b) => !b.includes('SECRET_AGENTS_MARKER') && !b.includes(token))).toBe(true);
      expect(sources).toEqual([{ url: 'private:fixture', title: 'fixture' }]);

      const remoteResearchUrl = new URL('/mcp/nope', `https:${'//'}remote.invalid`).href;
      await expect(runPiCoding({
        cwd: workDir,
        stateDir,
        modelId: 'mock-model',
        baseUrl,
        researchUrl: remoteResearchUrl,
        prompt: 'reject remote',
        signal: controller.signal,
        onReady: () => undefined,
        onProgress: () => undefined,
      })).rejects.toThrow(/loopback/i);
    } finally {
      await research.close();
    }
  }, 45_000);
});
