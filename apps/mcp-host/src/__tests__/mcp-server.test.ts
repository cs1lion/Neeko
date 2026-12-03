import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RemoteTaskEventSchema, type RemoteTaskEvent } from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { verifyMcpHostSignature } from '../../../gateway/src/webhook-verify.js';
import { CallbackClient } from '../callback-client.js';
import { JobManager } from '../job-manager.js';
import { MockCodingRunner } from '../coding-runner.js';
import { connectHostMcpClient, startHostHttpServer, type RunningHostServer } from '../mcp-server.js';
import { verifyHostBearer } from '../auth.js';

const AUTH_TOKEN = 'host-bearer-token-abcdef-0123456789';
const CALLBACK_SECRET = 'host-callback-secret-0123456789';
const SUBMIT_TRACEPARENT = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';

describe('mcp-host auth (fail-closed Bearer)', () => {
  it('rejects missing, malformed, and wrong tokens; accepts exact token', () => {
    expect(verifyHostBearer(undefined, { authToken: AUTH_TOKEN })).toBe(false);
    expect(verifyHostBearer('Basic xyz', { authToken: AUTH_TOKEN })).toBe(false);
    expect(verifyHostBearer('Bearer wrong-token', { authToken: AUTH_TOKEN })).toBe(false);
    expect(verifyHostBearer(`Bearer ${AUTH_TOKEN}`, { authToken: AUTH_TOKEN })).toBe(true);
    // No token configured + no explicit dev switch => nobody gets in.
    expect(verifyHostBearer(`Bearer ${AUTH_TOKEN}`, {})).toBe(false);
    // Dev switch accepts any bearer-shaped token.
    expect(verifyHostBearer('Bearer whatever', { allowUnauthenticated: true })).toBe(true);
    expect(verifyHostBearer(undefined, { allowUnauthenticated: true })).toBe(true);
  });
});

describe('apps/mcp-host end-to-end (real MCP wire ↔ signed Gateway callbacks)', () => {
  let tmpDir: string;
  let hostServer: RunningHostServer | null = null;
  let fakeGatewayUrl: string | null = null;
  let fakeGateway: RunningHostServer | null = null;
  const receivedCallbacks: Array<{
    raw: Buffer;
    timestamp?: string;
    signature?: string;
    event: RemoteTaskEvent;
  }> = [];

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-host-e2e-'));
    receivedCallbacks.length = 0;
  });

  afterEach(async () => {
    await hostServer?.close();
    hostServer = null;
    await fakeGateway?.close();
    fakeGateway = null;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  /** Minimal stand-in for the Phase 3 Gateway webhook: verifies signature. */
  async function startFakeGateway(secret: string): Promise<RunningHostServer> {
    const http = await import('node:http');
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks);
        const ok = verifyMcpHostSignature(
          raw,
          req.headers['x-neeko-mcp-timestamp'],
          req.headers['x-neeko-mcp-signature'],
          secret,
        );
        if (!ok) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid MCP host webhook signature' }));
          return;
        }
        try {
          const event = RemoteTaskEventSchema.parse(JSON.parse(raw.toString('utf8')));
          receivedCallbacks.push({
            raw,
            timestamp: req.headers['x-neeko-mcp-timestamp'] as string | undefined,
            signature: req.headers['x-neeko-mcp-signature'] as string | undefined,
            event,
          });
          res.writeHead(202, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ accepted: true }));
        } catch {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid RemoteTaskEvent payload' }));
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    return {
      url: `http://127.0.0.1:${addr.port}/api/webhooks/mcp_host`,
      port: addr.port,
      close: async () => {
        server.closeAllConnections?.();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      },
    };
  }

  it('discover 5 tools, full submit->approval->complete loop over the real protocol, callbacks verify at the Gateway', async () => {
    fakeGateway = await startFakeGateway(CALLBACK_SECRET);
    fakeGatewayUrl = fakeGateway.url;

    // NOTE: real wall clock here — the fake gateway's verifyMcpHostSignature
    // enforces a +/-5min skew against Date.now(), so callback timestamps must
    // come from the system clock (unlike the fixed-clock unit suites).
    const callbackClient = new CallbackClient({
      secret: CALLBACK_SECRET,
      // No sleeps in the happy path; keep tests fast.
      sleep: async () => undefined,
    });

    const jobManager = new JobManager({
      hostId: 'neeko-pc',
      callbackClient,
      defaultCallbackUrl: fakeGatewayUrl ?? undefined,
      stateDir: tmpDir,
      maxConcurrentJobs: 2,
      // Pauses once for the approval gate, then completes.
      runner: new MockCodingRunner(async (ctx) => {
        await ctx.emitProgress('patch authored, CI local green');
        const decision = await ctx.requestApproval({
          actionType: 'git.push',
          target: 'cs1lion/Neeko@fix/flaky',
          summary: '推送修复分支并创建 PR',
          riskLevel: 'high',
        });
        if (decision.decision !== 'approved') throw new Error('approval_rejected');
        return {
          summary: 'PR #123 created with green CI',
          artifactRefs: [{ kind: 'pr', label: 'PR #123', uri: 'https://github.com/cs1lion/Neeko/pull/123' }],
        };
      }),
    });

    hostServer = await startHostHttpServer({
      jobManager,
      port: 0,
      host: '127.0.0.1',
      authToken: AUTH_TOKEN,
    });

    // --- 401 behavior on the MCP endpoint itself -------------------------
    const unauthorized = await fetch(hostServer.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer nope' },
      body: '{}',
    });
    expect(unauthorized.status).toBe(401);

    // --- Phase 2-style client connects (real Streamable HTTP) ------------
    const { client, close } = await connectHostMcpClient(hostServer.url, AUTH_TOKEN);
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name).sort()).toEqual([
      'tasks.approve',
      'tasks.cancel',
      'tasks.status',
      'tasks.steer',
      'tasks.submit',
    ]);
    const statusTool = tools.tools.find((t) => t.name === 'tasks.status');
    expect(statusTool?.annotations?.readOnlyHint).toBe(true);
    const submitTool = tools.tools.find((t) => t.name === 'tasks.submit');
    expect(submitTool?.annotations?.readOnlyHint).toBe(false);

    // --- submit ----------------------------------------------------------
    const submitted = await client.callTool({
      name: 'tasks.submit',
      arguments: {
        requestId: 'req_e2e_1',
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: { prompt: 'fix flaky lighting test' },
      },
      _meta: { traceparent: SUBMIT_TRACEPARENT },
    });
    const submitOut = submitted.structuredContent as {
      jobId: string;
      status: string;
      requestId: string;
    };
    expect(submitOut.status).toBe('queued');
    const jobId = submitOut.jobId;
    expect(jobManager.getStatus(jobId)?.traceparent).toBe(SUBMIT_TRACEPARENT);

    // Idempotent retry returns the same job without relaunching.
    const retry = await client.callTool({
      name: 'tasks.submit',
      arguments: {
        requestId: 'req_e2e_1',
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: {},
      },
    });
    expect((retry.structuredContent as { jobId: string }).jobId).toBe(jobId);

    // --- wait for need_approval (via polling = status tool) --------------
    await waitUntil(() =>
      receivedCallbacks.some((c) => c.event.kind === 'need_approval' && c.event.jobId === jobId),
    );
    const approvalEvent = receivedCallbacks.find(
      (c) => c.event.kind === 'need_approval' && c.event.jobId === jobId,
    )!.event as Extract<RemoteTaskEvent, { kind: 'need_approval' }>;
    expect(approvalEvent.riskLevel).toBe('high');

    // The Gateway-side signature verification already happened in the fake
    // server (verifyMcpHostSignature), proving byte-level wire compatibility.
    const needApprovalReq = await client.callTool({
      name: 'tasks.status',
      arguments: { jobId },
    });
    const statusOut = needApprovalReq.structuredContent as {
      status: string;
      jobId: string;
    };
    expect(statusOut.status).toBe('waiting_approval');

    // --- approve -> completed ---------------------------------------------
    // approvalId lives host-side on the job; fetch it through the manager the
    // same way the MCP tool does (jobs are host-internal, Brain keys off jobId).
    const jobRow = jobManager.listJobs().find((j) => j.jobId === jobId)!;
    const approveRes = await client.callTool({
      name: 'tasks.approve',
      arguments: { jobId, approvalId: jobRow.approvalId, decision: 'approved' },
    });
    expect((approveRes.structuredContent as { accepted: boolean; status: string })).toMatchObject({
      accepted: true,
      status: 'running',
    });

    await waitUntil(() =>
      receivedCallbacks.some((c) => c.event.kind === 'completed' && c.event.jobId === jobId),
    );
    const completed = receivedCallbacks.find(
      (c) => c.event.kind === 'completed' && c.event.jobId === jobId,
    )!.event as Extract<RemoteTaskEvent, { kind: 'completed' }>;
    expect(completed.summary).toContain('PR #123');
    expect(completed.artifactRefs.some((a) => a.kind === 'pr')).toBe(true);
    // Log artifact always accompanies completion.
    expect(completed.artifactRefs.some((a) => a.kind === 'log')).toBe(true);
    expect(completed.traceparent).toBe(SUBMIT_TRACEPARENT);

    // --- stateless transport reuse: many sequential calls must not error ---
    for (let i = 0; i < 3; i += 1) {
      const st = await client.callTool({ name: 'tasks.status', arguments: { jobId } });
      expect((st.structuredContent as { status: string }).status).toBe('completed');
    }

    await close();
    jobManager.abortAll();
  });
});

// -- helpers -----------------------------------------------------------------

async function waitUntil(cond: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('waitUntil: condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
