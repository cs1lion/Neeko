import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RemoteTaskEventSchema } from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { verifyMcpHostSignature } from '../../../gateway/src/webhook-verify.js';
import { CallbackClient } from '../callback-client.js';
import { JobManager } from '../job-manager.js';
import {
  DEFAULT_PLAYWRIGHT_MCP_ARGS,
  MockBrowserRunner,
  PlaywrightBrowserRunner,
  buildPlaywrightMcpLaunchArgs,
  runBrowserSteps,
  type BrowserStep,
} from '../browser-runner.js';
import type { CodingRunnerContext } from '../coding-runner.js';
import { connectHostMcpClient, startHostHttpServer } from '../mcp-server.js';

function makeCtx(overrides: Partial<CodingRunnerContext> = {}): CodingRunnerContext {
  const controller = new AbortController();
  return {
    jobId: 'job_test',
    requestId: 'req_test',
    workspaceDir: os.tmpdir(),
    logFilePath: path.join(os.tmpdir(), `neeko-browser-test-${Math.random().toString(36).slice(2)}.log`),
    arguments: {},
    signal: controller.signal,
    emitProgress: async () => undefined,
    requestApproval: async () => ({ decision: 'approved' }),
    ...overrides,
  };
}

const steps = (...actions: BrowserStep[]) => ({ steps: actions });

describe('runBrowserSteps (policy-guarded shared loop)', () => {
  it('Tier 0 read-only loop runs with zero approvals and produces screenshot artifacts', async () => {
    const approvals: unknown[] = [];
    const ctx = makeCtx({
      requestApproval: async (req) => {
        approvals.push(req);
        return { decision: 'approved' };
      },
    });

    const result = await runBrowserSteps(
      steps(
        { action: 'navigate', url: 'https://x.com/home' },
        { action: 'read_feed' },
        { action: 'scroll' },
        { action: 'screenshot', targetLabel: 'feed_view' },
      ),
      ctx,
      { openPage: async () => createPort() },
    );

    expect(approvals).toHaveLength(0);
    expect(result.artifactRefs.some((a) => a.kind === 'screenshot' && a.label === 'feed_view')).toBe(true);
  });

  it('Tier 1 approves BEFORE mutate; rejection means zero published actions', async () => {
    const calls: string[] = [];
    const port = createPort(calls);

    // Approved path: post executes exactly once, with a post-action screenshot.
    const approved = await runBrowserSteps(
      steps({ action: 'post', text: 'hello world', targetLabel: 'x.com timeline' }),
      makeCtx({
        requestApproval: async (req) => {
          calls.push(`approval:${req.actionType}`);
          return { decision: 'approved' };
        },
      }),
      { openPage: async () => port },
    );
    expect(calls).toEqual([
      'approval:browser.post',
      'mutate:hello world',
    ]);
    expect(approved.artifactRefs.some((a) => a.kind === 'screenshot')).toBe(true);

    // Rejected path: the mutating action must NEVER execute.
    const rejectCalls: string[] = [];
    const rejectPort = createPort(rejectCalls);
    await expect(
      runBrowserSteps(
        steps({ action: 'send_dm', text: 'hi', targetLabel: 'DM @bob' }),
        makeCtx({ requestApproval: async () => ({ decision: 'rejected' }) }),
        { openPage: async () => rejectPort },
      ),
    ).rejects.toThrow(/approval_rejected/);
    expect(rejectCalls.filter((c) => c.startsWith('mutate:'))).toHaveLength(0);
  });

  it('Tier 2 and blocked URLs abort before approval and before touching the browser', async () => {
    let opened = false;
    let approvals = 0;
    const guardedCtx = makeCtx({
      requestApproval: async () => {
        approvals += 1;
        return { decision: 'approved' };
      },
    });

    await expect(
      runBrowserSteps(steps({ action: 'export_cookies' }), guardedCtx, {
        openPage: async () => {
          opened = true;
          return createPort();
        },
      }),
    ).rejects.toThrow(/blocked by policy: export_cookies/);
    expect(opened).toBe(false);
    expect(approvals).toBe(0);

    await expect(
      runBrowserSteps(
        steps({ action: 'navigate', url: 'http://169.254.169.254/latest/meta-data' }),
        guardedCtx,
        { openPage: async () => createPort() },
      ),
    ).rejects.toThrow(/private\/non-public IP/i);

    await expect(
      runBrowserSteps(
        steps({ action: 'reply', url: 'http://127.0.0.1:4200/mcp', text: 'x', targetLabel: 't' }),
        guardedCtx,
        { openPage: async () => createPort() },
      ),
    ).rejects.toThrow(/private\/non-public IP/i);
    expect(approvals).toBe(0); // Tier-1 URL violation happens BEFORE approval
  });

  it('honors per-task allowedDomains (lookalike domains rejected pre-approval)', async () => {
    const ctx = makeCtx();
    await expect(
      runBrowserSteps(
        {
          steps: [{ action: 'navigate', url: 'https://evil-x.com/x' }],
          allowedDomains: ['x.com'],
        },
        ctx,
        { openPage: async () => createPort() },
      ),
    ).rejects.toThrow(/ALLOWED_DOMAINS/i);
  });
});

describe('JobManager domain routing (Phase 5 #43)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-host-domains-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('fails closed on browser submits when no browser runner is configured', () => {
    const coding = new MockBrowserRunner(); // any adapter; must NOT receive it
    const manager = new JobManager({
      hostId: 'neeko-pc',
      runner: coding,
      stateDir: tmpDir,
    });

    expect(() =>
      manager.submit({
        requestId: 'req_no_browser',
        toolName: 'browser.run_task',
        domain: 'browser',
        arguments: { steps: [{ action: 'navigate', url: 'https://x.com' }] },
      }),
    ).toThrow(/Browser domain is not enabled/i);
    // Coding runner untouched, job never queued.
    expect(coding.calls).toHaveLength(0);
    expect(manager.listJobs()).toHaveLength(0);
    manager.abortAll();
  });

  it('routes coding/general to the coding runner and browser to the browser runner', async () => {
    const codingRunner = new MockBrowserRunner();
    const browserRunner = new MockBrowserRunner();
    const manager = new JobManager({
      hostId: 'neeko-pc',
      runner: codingRunner,
      browserRunner,
      stateDir: tmpDir,
      defaultTtlMs: 60_000,
    });

    const codeJob = manager.submit({
      requestId: 'req_code',
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: { steps: [{ action: 'navigate', url: 'https://x.com' }] },
    });
    const webJob = manager.submit({
      requestId: 'req_web',
      toolName: 'browser.run_task',
      domain: 'browser',
      arguments: { steps: [{ action: 'navigate', url: 'https://github.com' }] },
    });

    await waitUntil(() => manager.getStatus(webJob.jobId)?.status === 'completed');
    expect(manager.getStatus(codeJob.jobId)?.status).toBe('completed');

    // The browser job used the browser runner; coding used the coding runner.
    expect(browserRunner.calls.some((c) => c.detail === 'https://github.com')).toBe(true);
    expect(codingRunner.calls.some((c) => c.detail === 'https://github.com')).toBe(false);
    expect(codingRunner.calls.some((c) => c.detail === 'https://x.com')).toBe(true);
    manager.abortAll();
  });
});

describe('MockBrowserRunner via JobManager end-to-end (approval loop)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-host-browsere2e-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('need_approval callback carries draft preview; approved post publishes once; rejected never does', async () => {
    const callbackEvents: Array<Record<string, unknown>> = [];
    const browserRunner = new MockBrowserRunner();
    const manager = new JobManager({
      hostId: 'neeko-pc',
      runner: new MockBrowserRunner(),
      browserRunner,
      stateDir: tmpDir,
      defaultCallbackUrl: 'https://gateway.test/api/webhooks/mcp_host',
      callbackClient: {
        send: async (
          _url: string,
          event: Record<string, unknown>,
        ): Promise<{ delivered: boolean }> => {
          callbackEvents.push(event);
          return { delivered: true };
        },
      } as never,
    });

    const { jobId } = manager.submit({
      requestId: 'req_post1',
      toolName: 'browser.run_task',
      domain: 'browser',
      arguments: {
        steps: [
          { action: 'navigate', url: 'https://x.com/home' },
          { action: 'post', text: 'Neeko 的第一条远程帖子', targetLabel: 'x.com timeline' },
        ],
      },
    });

    await waitUntil(() => manager.getStatus(jobId)?.status === 'waiting_approval');
    const needApproval = callbackEvents.find((e) => e.kind === 'need_approval')!;
    expect(needApproval.actionType).toBe('browser.post');
    expect(needApproval.riskLevel).toBe('high');
    expect(needApproval.summary).toContain('Neeko 的第一条远程帖子');
    expect((needApproval.payload as Record<string, unknown>).textPreview).toContain('帖子');

    // Owner approves -> published, job completes with screenshot + log artifacts.
    const approvalId = manager.getStatus(jobId)!.approvalId!;
    manager.approve(jobId, approvalId, 'approved');
    await waitUntil(() => manager.getStatus(jobId)?.status === 'completed');
    expect(browserRunner.mutateCount).toBe(1);
    const done = manager.getStatus(jobId)!;
    expect(done.artifactRefs.some((a) => a.kind === 'screenshot')).toBe(true);

    // Rejected scenario: fresh job, reject -> cancelled and mutate count stays 1.
    const { jobId: job2 } = manager.submit({
      requestId: 'req_post2',
      toolName: 'browser.run_task',
      domain: 'browser',
      arguments: { steps: [{ action: 'reply', text: 'r', targetLabel: 'x.com thread' }] },
    });
    await waitUntil(() => manager.getStatus(job2)?.status === 'waiting_approval');
    manager.approve(job2, manager.getStatus(job2)!.approvalId!, 'rejected');
    await waitUntil(() => manager.getStatus(job2)?.status === 'cancelled');
    expect(browserRunner.mutateCount).toBe(1); // second publish NEVER happened

    manager.abortAll();
  });
});

describe('browser domain over the real MCP protocol + signed callbacks (E2E)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-host-browser-prot-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('client submit -> verified need_approval webhook -> tasks.approve -> completed', async () => {
    const CALLBACK_SECRET = 'browser-e2e-hmac-secret-0123456789';
    const AUTH_TOKEN = 'browser-e2e-bearer-token-0123456789';
    const received: Array<{ event: ReturnType< typeof RemoteTaskEventSchema.parse>; verified: boolean }> = [];

    // Fake Gateway: verifies Phase 3 signature rules with the real wall clock.
    const http = await import('node:http');
    const gateway = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks);
        const verified = verifyMcpHostSignature(
          raw,
          req.headers['x-neeko-mcp-timestamp'],
          req.headers['x-neeko-mcp-signature'],
          CALLBACK_SECRET,
        );
        if (!verified) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'bad signature' }));
          return;
        }
        const event = RemoteTaskEventSchema.parse(JSON.parse(raw.toString('utf8')));
        received.push({ event, verified });
        res.writeHead(202, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ accepted: true }));
      });
    });
    await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', () => resolve()));
    const gatewayUrl = `http://127.0.0.1:${(gateway.address() as { port: number }).port}/api/webhooks/mcp_host`;

    const browserRunner = new MockBrowserRunner();
    const jobManager = new JobManager({
      hostId: 'neeko-pc',
      runner: new MockBrowserRunner(),
      browserRunner,
      stateDir: tmpDir,
      callbackClient: new CallbackClient({ secret: CALLBACK_SECRET, sleep: async () => undefined }),
      defaultCallbackUrl: gatewayUrl,
    });
    const hostServer = await startHostHttpServer({
      jobManager,
      port: 0,
      host: '127.0.0.1',
      authToken: AUTH_TOKEN,
    });

    const { client, close } = await connectHostMcpClient(hostServer.url, AUTH_TOKEN);
    const submit = (await client.callTool({
      name: 'tasks.submit',
      arguments: {
        requestId: 'req_browser_e2e',
        toolName: 'browser.run_task',
        domain: 'browser',
        arguments: {
          steps: [
            { action: 'navigate', url: 'https://x.com/home' },
            { action: 'post', text: '来自 mcp-host 的真协议帖子', targetLabel: 'x.com timeline' },
          ],
        },
      },
    })) as unknown as { structuredContent: { jobId: string } };
    const jobId = submit.structuredContent.jobId;

    await waitUntil(() =>
      received.some((r) => r.event.kind === 'need_approval' && r.event.jobId === jobId),
    );
    const needApproval = received.find(
      (r) => r.event.kind === 'need_approval' && r.event.jobId === jobId,
    )!;
    expect(needApproval.verified).toBe(true);
    const approvalPayload = needApproval.event as Extract<
      ReturnType<typeof RemoteTaskEventSchema.parse>,
      { kind: 'need_approval' }
    >;
    expect(approvalPayload.actionType).toBe('browser.post');
    expect(approvalPayload.riskLevel).toBe('high');
    expect(approvalPayload.summary).toContain('真协议帖子');

    const jobRow = jobManager.listJobs().find((j) => j.jobId === jobId)!;
    const approve = (await client.callTool({
      name: 'tasks.approve',
      arguments: { jobId, approvalId: jobRow.approvalId, decision: 'approved' },
    })) as unknown as { structuredContent: { accepted: boolean; status: string } };
    expect(approve.structuredContent).toMatchObject({ accepted: true, status: 'running' });

    await waitUntil(() =>
      received.some((r) => r.event.kind === 'completed' && r.event.jobId === jobId),
    );
    expect(browserRunner.mutateCount).toBe(1);
    const completed = received.find((r) => r.event.kind === 'completed' && r.event.jobId === jobId)!;
    expect(completed.event.kind === 'completed' && completed.event.artifactRefs.some((a) => a.kind === 'screenshot')).toBe(true);

    await close();
    jobManager.abortAll();
    await hostServer.close();
    gateway.closeAllConnections?.();
    await new Promise<void>((resolve) => gateway.close(() => resolve()));
  }, 30_000);
});

describe('Playwright MCP --no-webmcp fail-closed enforcement', () => {
  it('always includes --no-webmcp in default and customized launch args', () => {
    expect(DEFAULT_PLAYWRIGHT_MCP_ARGS).toEqual(['--no-webmcp']);
    expect(buildPlaywrightMcpLaunchArgs()).toEqual(['--no-webmcp']);
    expect(
      buildPlaywrightMcpLaunchArgs({
        cdpEndpoint: 'http://browser-runtime:9222',
        userDataDir: '/data/browser-profile',
        headless: true,
        extraArgs: ['--no-webmcp', '--isolated'],
      }),
    ).toEqual([
      '--no-webmcp',
      '--cdp-endpoint',
      'http://browser-runtime:9222',
      '--user-data-dir',
      '/data/browser-profile',
      '--headless',
      '--isolated',
    ]);
  });

  it('throws fail-closed if noWebMcp is explicitly disabled in launch args', () => {
    expect(() => buildPlaywrightMcpLaunchArgs({ noWebMcp: false })).toThrow(
      'webmcp_must_remain_disabled',
    );
  });

  it('PlaywrightBrowserRunner fails closed when noWebMcp is false or env disables it', () => {
    expect(
      () =>
        new PlaywrightBrowserRunner({
          profileDir: os.tmpdir(),
          noWebMcp: false,
        }),
    ).toThrow('webmcp_must_remain_disabled');

    const prev = process.env.NEEKO_BROWSER_NO_WEBMCP;
    process.env.NEEKO_BROWSER_NO_WEBMCP = 'false';
    try {
      expect(
        () =>
          new PlaywrightBrowserRunner({
            profileDir: os.tmpdir(),
          }),
      ).toThrow('webmcp_must_remain_disabled');
    } finally {
      if (prev === undefined) delete process.env.NEEKO_BROWSER_NO_WEBMCP;
      else process.env.NEEKO_BROWSER_NO_WEBMCP = prev;
    }
  });
});

// -- helpers -----------------------------------------------------------------

interface PortCallRecorder {
  push(s: string): void;
}

function createPort(calls: string[] = []): {
  goto(url: string): Promise<void>;
  currentUrl(): string;
  extractText(): Promise<string>;
  screenshot(label: string): Promise<{ kind: 'screenshot'; label: string; uri: string }>;
  scroll(): Promise<void>;
  mutate(step: BrowserStep): Promise<string>;
  close(): Promise<void>;
} {
  let url = 'about:blank';
  const portCallRecorder: PortCallRecorder = { push: (s) => calls.push(s) };
  return {
    goto: async (target) => {
      url = target;
      portCallRecorder.push(`goto:${target}`);
    },
    currentUrl: () => url,
    extractText: async () => 'mock page text',
    screenshot: async (label) => ({
      kind: 'screenshot',
      label,
      uri: `file:///mock/${label.replace(/[^\w-]/g, '_')}.png`,
    }),
    scroll: async () => portCallRecorder.push('scroll'),
    mutate: async (step) => {
      portCallRecorder.push(`mutate:${step.text ?? step.action}`);
      return `${step.action} ok`;
    },
    close: async () => undefined,
  };
}

async function waitUntil(cond: () => boolean, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('waitUntil: condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
