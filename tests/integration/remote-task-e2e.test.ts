import crypto from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  systemClock,
  type BrainDeltaEvent,
  type ProjectionEvent,
} from '../../packages/protocol/src/index.js';
import {
  ATTR,
  SPAN_NAMES,
  createSpanLinkFromTraceparent,
  initTelemetry,
  injectTraceparent,
  type JsonlSpanRecord,
  type TelemetryHandle,
} from '../../packages/telemetry/src/index.js';
import { FileMemoryStore, removeTreeRobust } from '../../packages/memory/src/index.js';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CompositeActionRegistry,
  GovernedBrain,
  RemoteTaskCoordinator,
  SessionMonitor,
  SqliteBrainStore,
  UnifiedProjectionBus,
  type StoredApprovalRecord,
} from '../../apps/brain/src/index.js';
import { McpActionPlugin } from '../../apps/brain/src/tools/mcp-plugin.js';
import { StreamableHttpMcpClient } from '../../apps/brain/src/tools/mcp-client.js';
import { RemoteTaskActionPlugin } from '../../apps/brain/src/tools/remote-task-plugin.js';
import { verifyMcpHostSignature } from '../../apps/gateway/src/webhook-verify.js';
import {
  CallbackClient,
  JobManager,
  startHostHttpServer,
  type CodingRunnerAdapter,
  type CodingRunnerContext,
  type CodingRunnerResult,
} from '../../apps/mcp-host/src/index.js';

/**
 * Real cross-process-chain integration test for the remote-task loop.
 *
 * Everything below is production code except the coding CLI itself:
 *   CompositeActionRegistry -> RemoteTaskActionPlugin -> RemoteTaskCoordinator
 *   -> StreamableHttpMcpClient --HTTP--> McpServer + JobManager (host)
 *   --signed callback--> verifyMcpHostSignature -> GovernedBrain inbox
 *   -> need_approval -> DeferredApproval -> forwardApprovalDecision
 *   -> tasks.approve (with the HOST-side approvalId) -> completed.
 *
 * This is the regression guard for PR #45 P0-1 (approval never crossed the
 * process boundary) and P0-2/P1-2/P1-3 (no production submit entry point, and
 * control-plane tools being exposed to the Reasoning Loop).
 */

const HOST_ID = 'neeko-pc';
const CALLBACK_SECRET = crypto.randomBytes(24).toString('hex');
const HOST_TOKEN = crypto.randomBytes(24).toString('hex');

class GatedApprovalRunner implements CodingRunnerAdapter {
  public readonly runnerId = 'it-gated-approval-runner';
  public approvalRequests = 0;
  public sawWorkspaceDir = '';
  private releaseCompletion: (() => void) | null = null;
  private readonly completionGate = new Promise<void>((resolve) => {
    this.releaseCompletion = resolve;
  });

  public release(): void {
    this.releaseCompletion?.();
  }

  public async run(ctx: CodingRunnerContext): Promise<CodingRunnerResult> {
    this.sawWorkspaceDir = ctx.workspaceDir;
    await ctx.emitProgress('已克隆仓库，开始修改');
    const decision = await ctx.requestApproval({
      actionType: 'git.push',
      target: 'cs1lion/Neeko@main',
      summary: '准备推送修复分支',
      riskLevel: 'high',
    });
    this.approvalRequests += 1;
    if (decision.decision !== 'approved') {
      throw new Error('approval_rejected');
    }
    // Hold the job in `running` until the test has observed the ack, so the
    // assertion on host state is not racing the completion callback.
    await this.completionGate;
    return {
      summary: 'PR #100 已创建并 CI 通过',
      artifactRefs: [
        { kind: 'pr', label: 'PR #100', uri: 'https://github.com/cs1lion/Neeko/pull/100' },
      ],
    };
  }
}

async function startGatewayReceiver(deps: {
  secret: string;
  onEvent: (event: unknown) => Promise<void>;
}): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    void (async () => {
      if (req.method !== 'POST') {
        res.writeHead(405, { 'content-type': 'application/json' });
        res.end('{"error":"method_not_allowed"}');
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const raw = Buffer.concat(chunks);
      const valid = verifyMcpHostSignature(
        raw,
        req.headers['x-neeko-mcp-timestamp'],
        req.headers['x-neeko-mcp-signature'],
        deps.secret,
      );
      if (!valid) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end('{"error":"bad_signature"}');
        return;
      }
      await deps.onEvent(JSON.parse(raw.toString('utf8')) as unknown);
      res.writeHead(202, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    })().catch(() => {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
      res.end('{"error":"internal"}');
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/api/webhooks/mcp_host`,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function waitFor<T>(probe: () => Promise<T | null>, timeoutMs: number): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error(`waitFor timed out after ${timeoutMs}ms`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function readSpans(traceDir: string, service: string): JsonlSpanRecord[] {
  return readdirSync(traceDir)
    .filter((file) => file.endsWith(`-${service}.jsonl`))
    .flatMap((file) =>
      readFileSync(path.join(traceDir, file), 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as JsonlSpanRecord),
    );
}

describe('remote task end-to-end (real MCP server + real HMAC callbacks)', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      await fn?.().catch(() => undefined);
    }
  });

  it(
    'submit -> need_approval(host approvalId) -> owner approve -> completed + outbox',
    async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-it-rt-'));
      cleanups.push(() => removeTreeRobust(tmpDir));

      const traceDir = path.join(tmpDir, 'traces');
      const gatewayTelemetry = initTelemetry({
        serviceName: 'neeko-gateway',
        traceDir,
        env: {},
        registerGlobal: false,
      });
      const brainTelemetry = initTelemetry({
        serviceName: 'neeko-brain',
        traceDir,
        env: {},
        registerGlobal: false,
      });
      const mcpHostTelemetry = initTelemetry({
        serviceName: 'neeko-mcp-host',
        traceDir,
        env: {},
        registerGlobal: false,
      });
      const telemetryHandles: TelemetryHandle[] = [
        gatewayTelemetry,
        brainTelemetry,
        mcpHostTelemetry,
      ];
      cleanups.push(async () => {
        await Promise.all(telemetryHandles.map((handle) => handle.forceFlush()));
        await Promise.all(telemetryHandles.map((handle) => handle.shutdown()));
      });

      const clock = systemClock;
      const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory'), clock });
      const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'brain.sqlite'), clock });
      brainStore.init();
      const warmupLeaseId = brainStore.acquireLease('test-it-remote-task-warmup', 24 * 60 * 60 * 1000);
      if (!warmupLeaseId) throw new Error('Failed to acquire test warmup lease');
      cleanups.push(async () => brainStore.close());

      // Warm SQLite statement / page caches so the <2ms emit gate below
      // measures the production write+emit path, not first-insert page setup.
      const warmupIso = clock.nowIso();
      brainStore.createRemoteTaskIdempotent({
        jobId: 'job_it_warmup',
        requestId: 'req_it_warmup',
        hostId: HOST_ID,
        toolName: 'coding.run_task',
        domain: 'coding',
        status: 'completed',
        summary: 'warmup',
        artifactRefs: [],
        createdAt: warmupIso,
        updatedAt: warmupIso,
      });
      brainStore.upsertAgentSession({
        sessionId: 'sess_job_it_warmup',
        jobId: 'job_it_warmup',
        requestId: 'req_it_warmup',
        hostId: HOST_ID,
        mode: 'coding',
        status: 'completed',
        title: 'coding.run_task',
        summary: 'warmup',
        worktreePath: null,
        approvalId: null,
        costUsdMicros: 0,
        budgetUsdMicros: null,
        inputTokens: 0,
        outputTokens: 0,
        artifactRefs: [],
        errorMessage: null,
        createdAt: warmupIso,
        updatedAt: warmupIso,
        endedAt: warmupIso,
      });

      // M1.1: unified projection bus + on-demand SessionMonitor across the real
      // remote-task loop (no mocked MCP/callback contracts).
      const projectionBus = new UnifiedProjectionBus({ maxHistory: 100 });
      const projectionEvents: Array<{ event: ProjectionEvent; atMs: number }> = [];
      projectionBus.subscribe((event) => {
        projectionEvents.push({ event, atMs: performance.now() });
      });
      let submitControlReturnedAtMs = -1;
      let sessionUpsertFinishedAtMs = -1;
      const baseUpsertAgentSession = brainStore.upsertAgentSession.bind(brainStore);
      brainStore.upsertAgentSession = (record) => {
        const saved = baseUpsertAgentSession(record);
        if (submitControlReturnedAtMs > 0) {
          sessionUpsertFinishedAtMs = performance.now();
        }
        return saved;
      };
      const baseCreateRemoteTaskWithSession =
        brainStore.createRemoteTaskWithSession.bind(brainStore);
      brainStore.createRemoteTaskWithSession = (task, buildSession) => {
        const saved = baseCreateRemoteTaskWithSession(task, buildSession);
        if (submitControlReturnedAtMs > 0 && saved.sessionCreated) {
          sessionUpsertFinishedAtMs = performance.now();
        }
        return saved;
      };

      let brain: GovernedBrain | null = null;
      const receiver = await startGatewayReceiver({
        secret: CALLBACK_SECRET,
        onEvent: async (event) => {
          const payload = event as {
            eventId: string;
            traceparent?: string;
            jobId?: string;
          };
          const link = createSpanLinkFromTraceparent(
            payload.traceparent,
            payload.jobId ? { [ATTR.NEEKO_REMOTE_TASK_ID]: payload.jobId } : undefined,
          );
          await gatewayTelemetry.tracer.startActiveSpan(
            SPAN_NAMES.MCP_CALLBACK,
            {
              root: true,
              ...(link ? { links: [link] } : {}),
              attributes: {
                'neeko.inbox.source': 'mcp_host',
                ...(payload.jobId
                  ? { [ATTR.NEEKO_REMOTE_TASK_ID]: payload.jobId }
                  : {}),
              },
            },
            async (span) => {
              const traceparent = injectTraceparent();
              await brain?.enqueueEvent({
                id: payload.eventId,
                source: 'mcp_host',
                idempotencyKey: `mcp_event:${HOST_ID}:${payload.eventId}`,
                timestamp: new Date().toISOString(),
                trustLevel: 'trusted', // gateway claim; zero-trust must downgrade
                payload: event as Record<string, unknown>,
                ...(traceparent ? { traceparent } : {}),
              });
              span.end();
            },
          );
        },
      });
      cleanups.push(() => receiver.close());

      const runner = new GatedApprovalRunner();
      const jobManager = new JobManager({
        hostId: HOST_ID,
        runner,
        callbackClient: new CallbackClient({ secret: CALLBACK_SECRET, sleep: async () => undefined }),
        defaultCallbackUrl: receiver.url,
        stateDir: path.join(tmpDir, 'host-state'),
        workspaceDir: path.join(tmpDir, 'host-workspace'),
        maxConcurrentJobs: 2,
        tracer: mcpHostTelemetry.tracer,
      });
      const host = await startHostHttpServer({ jobManager, port: 0, authToken: HOST_TOKEN });
      cleanups.push(() => host.close());

      const client = new StreamableHttpMcpClient({
        endpointUrl: host.url,
        headers: { authorization: `Bearer ${HOST_TOKEN}` },
        guardOptions: { allowedHosts: new Set(['127.0.0.1']) },
        requestTimeoutMs: 10_000,
        maxRetries: 1,
      });
      const mcpPlugin = new McpActionPlugin({
        hostId: HOST_ID,
        client,
        tracer: brainTelemetry.tracer,
      });
      await mcpPlugin.initialize();
      cleanups.push(() => mcpPlugin.close());

      const coordinator = new RemoteTaskCoordinator({
        brainStore,
        mcpPlugin: {
          invokeControlTool: async (toolName, args) => {
            const result = await mcpPlugin.invokeControlTool(toolName, args);
            if (toolName === 'tasks.submit') {
              submitControlReturnedAtMs = performance.now();
            }
            return result;
          },
        },
        clock,
        hostId: HOST_ID,
        callbackUrl: receiver.url,
        stalePollAfterMs: 2_000,
        defaultTtlMs: 120_000,
        projectionBus,
      });
      const sessionMonitor = new SessionMonitor({
        brainStore,
        mcpCaller: mcpPlugin,
        projectionBus,
        clock,
        pollIntervalMs: 60_000,
      });
      cleanups.push(async () => sessionMonitor.dispose());
      brain = new GovernedBrain({
        brainStore,
        memoryStore,
        clock,
        workerId: 'it-remote-task',
        remoteTaskCoordinator: coordinator,
        projectionBus,
        tracer: brainTelemetry.tracer,
      });
      brainStore.releaseLease(warmupLeaseId);
      await brain.start();
      cleanups.push(async () => brain?.stop());
      sessionMonitor.syncRunningState();
      expect(sessionMonitor.isRunning()).toBe(false);

      const registry = new CompositeActionRegistry(
        [
          new RemoteTaskActionPlugin({ coordinator, brainStore }),
          mcpPlugin,
        ],
        { tracer: brainTelemetry.tracer },
      );

      // P1-2/P1-3: the control plane is not a model-facing action. The host
      // publishes ONLY tasks.* tools, so the MCP plugin contributes zero
      // actions; remote work is reachable solely via remote_task.submit.
      expect(registry.actions.filter((a) => a.name.startsWith('mcp.'))).toHaveLength(0);
      expect(registry.actions.filter((a) => a.name.startsWith('remote_task.'))).toHaveLength(4);
      const planeAttempt = await registry.execute({
        actionName: `mcp.${HOST_ID}.tasks.approve`,
        arguments: { jobId: 'x', approvalId: 'y', decision: 'approved' },
      });
      expect(planeAttempt.success).toBe(false);
      expect(planeAttempt.error).toContain('Unknown action');

      const deltas: BrainDeltaEvent[] = [];
      brain.onDelta((events) => {
        deltas.push(...events);
      });

      // 1. Production submit entry point (P0-2), inside a simulated Gateway turn
      // span so the remote task persists the turn's W3C trace context.
      const submitted = await gatewayTelemetry.tracer.startActiveSpan(
        SPAN_NAMES.VOICE_TURN,
        async (span) => {
          try {
            return {
              traceId: span.spanContext().traceId,
              result: await registry.execute({
                actionName: 'remote_task.submit',
                arguments: { prompt: '修复 flaky 测试并提交 PR', domain: 'coding' },
                approvalId: 'appr_it_remote_submit',
              }),
            };
          } finally {
            span.end();
          }
        },
      );
      expect(submitted.result.success).toBe(true);
      const jobId = String((submitted.result.data as { jobId: string }).jobId);
      const clientTraceId = submitted.traceId;
      expect(jobId.length).toBeGreaterThan(0);
      expect(brainStore.getRemoteTask(jobId)?.status).toBe('queued');
      expect(brainStore.getRemoteTask(jobId)?.traceparent?.split('-')[1]).toBe(clientTraceId);
      // M1.1 gate: submit auto-creates agent_sessions and emits session.started <2ms.
      const linkedSession = brainStore.getAgentSessionByJobId(jobId);
      expect(linkedSession).toMatchObject({
        sessionId: `sess_${jobId}`,
        jobId,
        mode: 'coding',
        status: 'queued',
        title: 'coding.run_task',
      });
      const startedProjection = projectionEvents.find(
        (item) =>
          item.event.kind === 'session.started' &&
          item.event.sessionId === `sess_${jobId}`,
      );
      expect(startedProjection).toBeDefined();
      expect(submitControlReturnedAtMs).toBeGreaterThan(0);
      expect(sessionUpsertFinishedAtMs).toBeGreaterThanOrEqual(submitControlReturnedAtMs);
      expect(startedProjection!.atMs).toBeGreaterThanOrEqual(sessionUpsertFinishedAtMs);
      expect(startedProjection!.atMs - sessionUpsertFinishedAtMs).toBeLessThan(2);
      // Full control-return -> persist -> emit path stays sub-frame even under
      // parallel CI load (micro-jitter here is scheduler noise, not DB work).
      expect(startedProjection!.atMs - submitControlReturnedAtMs).toBeLessThan(50);
      expect(sessionMonitor.isRunning()).toBe(true);

      // 2. Signed need_approval reaches the Brain and mints a DeferredApproval.
      const approval = await waitFor<StoredApprovalRecord>(async () => {
        await brain?.flush();
        return (
          brainStore
            .listPendingApprovals()
            .find((p) => p.actionInvocation.arguments['jobId'] === jobId) ?? null
        );
      }, 20_000);

      const hostJob = jobManager.getStatus(jobId);
      expect(hostJob?.status).toBe('waiting_approval');
      expect(hostJob?.approvalId).toBeTruthy();
      const waitingSnapshot = await brain.getSnapshot();
      expect(
        waitingSnapshot.activeAgentSessions?.some(
          (session) => session.sessionId === `sess_${jobId}`,
        ),
      ).toBe(true);

      // 3. P0-1 regression guard: the two ids differ, and the Brain-side id is
      //    rejected by the host — this is exactly the old failure mode.
      expect(approval.actionInvocation.arguments['remoteApprovalId']).toBe(hostJob?.approvalId);
      expect(approval.id).not.toBe(hostJob?.approvalId);
      expect(approval.taskProgressId).toBe(jobId);
      const wrongIdAck = jobManager.approve(jobId, approval.id, 'approved');
      expect(wrongIdAck.accepted).toBe(false);
      expect(wrongIdAck.message).toContain('not waiting for this approval');

      // 4. Owner approves -> forwarded over MCP with the host-side id.
      const forwarded = await coordinator.forwardApprovalDecision(approval, 'approved');
      expect(forwarded.forwarded).toBe(true);
      expect(forwarded.task?.status).toBe('running');
      expect(jobManager.getStatus(jobId)?.status).toBe('running');
      expect(runner.approvalRequests).toBe(1);
      // The coding CLI workspace is a per-job directory, never the state dir.
      expect(runner.sawWorkspaceDir).toBe(path.join(tmpDir, 'host-workspace', jobId));

      // 5. Completion callback settles the local row and emits the outbox.
      runner.release();
      await waitFor(async () => {
        await brain?.flush();
        return brainStore.getRemoteTask(jobId)?.status === 'completed' ? true : null;
      }, 20_000);

      const finished = brainStore.getRemoteTask(jobId);
      expect(finished?.artifactRefs[0]?.uri).toContain('pull/100');
      expect(brainStore.listActiveRemoteTasks()).toHaveLength(0);
      // M1.1 gate: terminal callback drains the last active session -> monitor stops.
      expect(brainStore.getAgentSessionByJobId(jobId)?.status).toBe('completed');
      expect(sessionMonitor.isRunning()).toBe(false);
      expect(deltas.some((d) => d.kind === 'approval.updated')).toBe(true);

      // M1.3: terminal milestone is personalized by Deferred Stage B (no
      // mechanical template) and emitted as a session.milestone delta.
      await brain?.flushMilestoneNarrations();
      const milestone = deltas.find(
        (d) => d.kind === 'session.milestone' && d.milestoneKind === 'completed',
      );
      expect(milestone).toBeDefined();
      if (milestone?.kind === 'session.milestone') {
        expect(milestone.utterance).toContain('pull/100');
        expect(milestone.untrusted).toBe(true);
      }

      // 6. Telemetry: the real submit path shares one turn trace, while the
      // asynchronous host execution starts a fresh trace linked back to it.
      await Promise.all(telemetryHandles.map((handle) => handle.forceFlush()));
      const gatewaySpans = readSpans(traceDir, 'neeko-gateway');
      const brainSpans = readSpans(traceDir, 'neeko-brain');
      const mcpHostSpans = readSpans(traceDir, 'neeko-mcp-host');

      expect(
        gatewaySpans.some(
          (span) => span.name === SPAN_NAMES.VOICE_TURN && span.trace_id === clientTraceId,
        ),
      ).toBe(true);
      expect(
        brainSpans.some(
          (span) =>
            span.name === SPAN_NAMES.GEN_AI_TOOL_CALL && span.trace_id === clientTraceId,
        ),
      ).toBe(true);
      expect(
        brainSpans.some(
          (span) =>
            span.name === SPAN_NAMES.GEN_AI_TOOL_CALL &&
            span.attributes['neeko.mcp.control_plane'] === true,
        ),
      ).toBe(true);
      expect(
        gatewaySpans.some(
          (span) =>
            span.name === SPAN_NAMES.MCP_CALLBACK &&
            span.links.some((link) => link.trace_id === clientTraceId),
        ),
      ).toBe(true);
      expect(
        brainSpans.some((span) => span.name === SPAN_NAMES.MCP_CALLBACK),
      ).toBe(true);

      const mcpExecute = mcpHostSpans.find(
        (span) => span.name === SPAN_NAMES.MCP_EXECUTE,
      );
      expect(mcpExecute).toBeDefined();
      expect(mcpExecute?.trace_id).not.toBe(clientTraceId);
      expect(
        mcpExecute?.links.some((link) => link.trace_id === clientTraceId),
      ).toBe(true);
      expect(mcpExecute?.links[0]?.attributes?.[ATTR.NEEKO_REMOTE_TASK_ID]).toBe(jobId);
    },
    60_000,
  );
});
