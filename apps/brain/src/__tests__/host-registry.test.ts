import { acquireTestLease } from './test-lease.js';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { removeTreeRobust } from '@neeko/memory';
import { initTelemetry, SPAN_NAMES } from '@neeko/telemetry';
import {
  BrainCooldownError,
  createFixedClock,
  type RemoteTask,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteBrainStore } from '../brain-store.js';
import {
  HostRegistry,
  RemoteHostConfigSchema,
  loadRemoteHostConfigsFromEnv,
  type RegisteredRemoteHost,
  type RemoteHostCapability,
  type RemoteHostDriver,
} from '../host-registry.js';
import { UnifiedProjectionBus } from '../projection-bus.js';
import { RemoteTaskCoordinator } from '../remote-task-coordinator.js';
import { SessionMonitor } from '../session-monitor.js';
import { CompositeActionRegistry } from '../tools/composite-registry.js';
import {
  StreamableHttpMcpClient,
  createFileBackedBearerHeaderProvider,
  type McpRemoteToolDefinition,
  type McpRpcClient,
  type McpToolCallResult,
} from '../tools/mcp-client.js';
import {
  McpActionPlugin,
  type McpControlPlaneTool,
  type McpControlToolResult,
} from '../tools/mcp-plugin.js';

// -----------------------------------------------------------------------------
// Deterministic test doubles
// -----------------------------------------------------------------------------

interface FakeTaskState {
  status: RemoteTask['status'];
  summary: string;
  costUsdMicros?: number;
}

class FakeWorkerControlHandle {
  public readonly calls: Array<{ tool: McpControlPlaneTool; args: Record<string, unknown> }> = [];
  public readonly jobs = new Map<string, FakeTaskState>();
  public readonly downloadedFiles: Array<{ jobId: string; hostId: string; file: string }> = [];
  public nextSubmitError: Error | null = null;
  public nextSubmitErrorText: string | null = null;
  private seq = 0;

  constructor(
    public readonly hostId: string,
    private readonly artifactPayload?: Buffer,
  ) {}

  public async invokeControlTool(
    toolName: McpControlPlaneTool,
    args: Record<string, unknown>,
  ): Promise<McpControlToolResult> {
    this.calls.push({ tool: toolName, args });
    if (toolName === 'tasks.submit') {
      if (this.nextSubmitError) {
        const err = this.nextSubmitError;
        this.nextSubmitError = null;
        throw err;
      }
      if (this.nextSubmitErrorText) {
        const text = this.nextSubmitErrorText;
        this.nextSubmitErrorText = null;
        return { isError: true, text };
      }
      this.seq += 1;
      const jobId = `job_${this.hostId}_${this.seq}`;
      this.jobs.set(jobId, { status: 'queued', summary: '' });
      const payload = {
        jobId,
        requestId: String(args['requestId']),
        status: 'queued',
        acceptedAt: '2026-12-20T00:00:00.000Z',
      };
      return { isError: false, text: JSON.stringify(payload), structured: payload };
    }

    const jobId = String(args['jobId']);
    if (toolName === 'tasks.status') {
      const state = this.jobs.get(jobId) ?? { status: 'running' as const, summary: 'running' };
      const payload = {
        jobId,
        status: state.status,
        summary: state.summary,
        artifactRefs: [],
        ...(state.costUsdMicros !== undefined ? { costUsdMicros: state.costUsdMicros } : {}),
        updatedAt: '2026-12-20T00:05:00.000Z',
      };
      return { isError: false, text: JSON.stringify(payload), structured: payload };
    }

    if (toolName === 'tasks.cancel') {
      const state = this.jobs.get(jobId);
      if (state) state.status = 'cancelled';
      const payload = { jobId, accepted: true, status: 'cancelled' };
      return { isError: false, text: JSON.stringify(payload), structured: payload };
    }

    if (toolName === 'tasks.steer') {
      const state = this.jobs.get(jobId);
      if (state) {
        state.status = 'running';
        state.summary = `steered:${String(args['instruction'])}`;
      }
      const payload = { jobId, accepted: true, status: 'running' };
      return { isError: false, text: JSON.stringify(payload), structured: payload };
    }

    if (toolName === 'tasks.approve') {
      const decision = args['decision'];
      const nextStatus = decision === 'approved' ? 'running' : 'cancelled';
      const state = this.jobs.get(jobId);
      if (state) state.status = nextStatus;
      const payload = { jobId, accepted: true, status: nextStatus };
      return { isError: false, text: JSON.stringify(payload), structured: payload };
    }

    return { isError: true, text: `unknown control ${toolName}` };
  }

  public async downloadCompletedArtifact(
    task: RemoteTask | null,
    hostId: string,
    file: string,
  ): Promise<Buffer | null> {
    if (!task || task.hostId !== hostId) return null;
    this.downloadedFiles.push({ jobId: task.jobId, hostId, file });
    return this.artifactPayload ?? Buffer.from(`${this.hostId}:${task.jobId}:${file}`, 'utf8');
  }
}

function makeRegisteredHost(params: {
  hostId: string;
  capabilities: readonly RemoteHostCapability[];
  driver?: RemoteHostDriver;
  priority?: number;
  boxType?: 'instabox' | 'simular_box' | 'local' | 'custom';
  handle?: FakeWorkerControlHandle;
  ensureAwake?: () => Promise<number | void>;
}): { host: RegisteredRemoteHost; handle: FakeWorkerControlHandle } {
  const driver = params.driver ?? 'mcp_task_host';
  const handle = params.handle ?? new FakeWorkerControlHandle(params.hostId);
  const config = RemoteHostConfigSchema.parse({
    hostId: params.hostId,
    endpointUrl:
      driver === 'native_mcp_computer'
        ? 'https://mcp.box.simular.ai/mcp'
        : `https://${params.hostId}.example.internal/mcp`,
    driver,
    ...(params.boxType ? { boxType: params.boxType } : {}),
    capabilities: [...params.capabilities],
    priority: params.priority ?? 100,
  });
  const host: RegisteredRemoteHost = {
    hostId: config.hostId,
    config,
    driver,
    boxType: params.boxType ?? (driver === 'native_mcp_computer' ? 'simular_box' : 'instabox'),
    capabilities: new Set(config.capabilities),
    plugin: handle,
    client: handle,
    ...(params.ensureAwake ? { ensureAwake: params.ensureAwake } : {}),
  };
  return { host, handle };
}

// -----------------------------------------------------------------------------
// 1. Config parsing + INV-02 single-writer enforcement
// -----------------------------------------------------------------------------

describe('RemoteHostConfigSchema & loadRemoteHostConfigsFromEnv', () => {
  it('parses NEEKO_MCP_HOSTS_JSON with authTokenEnv indirection, oauthTokenFile, and heterogeneous drivers', () => {
    const configs = loadRemoteHostConfigsFromEnv({
      NEEKO_MCP_HOSTS_JSON: JSON.stringify([
        {
          hostId: 'worker-a',
          endpointUrl: 'https://worker-a.tailnet.ts.net/mcp',
          driver: 'mcp_task_host',
          capabilities: ['coding', 'self_dev', 'research'],
          authTokenEnv: 'NEEKO_WORKER_A_TOKEN',
          allowedHosts: ['worker-a.tailnet.ts.net'],
          priority: 10,
          timeoutMs: 20_000,
          maxOutputChars: 12_000,
        },
        {
          hostId: 'worker-b',
          endpointUrl: 'https://worker-b.tailnet.ts.net/mcp',
          driver: 'mcp_task_host',
          capabilities: ['coding', 'browser'],
          authTokenEnv: 'NEEKO_WORKER_B_TOKEN',
          allowedHosts: ['worker-b.tailnet.ts.net'],
          priority: 20,
        },
        {
          hostId: 'simular-1',
          endpointUrl: 'https://mcp.box.simular.ai/mcp',
          driver: 'native_mcp_computer',
          capabilities: ['research', 'browser', 'gui_desktop', 'media'],
          oauthTokenFile: '/var/run/neeko/simular-1.token',
          allowedTools: ['screenshot', 'click', 'navigate'],
          autoApproveTools: ['screenshot'],
          priority: 30,
        },
      ]),
    });

    expect(configs).toHaveLength(3);
    expect(configs[0]).toMatchObject({
      hostId: 'worker-a',
      driver: 'mcp_task_host',
      authTokenEnv: 'NEEKO_WORKER_A_TOKEN',
      priority: 10,
      timeoutMs: 20_000,
      maxOutputChars: 12_000,
    });
    expect(configs[2]).toMatchObject({
      hostId: 'simular-1',
      driver: 'native_mcp_computer',
      oauthTokenFile: '/var/run/neeko/simular-1.token',
      autoApproveTools: ['screenshot'],
    });
  });

  it('rejects >1 enabled self_dev host (INV-02 single-writer) and rejects self_dev on native_mcp_computer', () => {
    expect(() =>
      loadRemoteHostConfigsFromEnv({
        NEEKO_MCP_HOSTS_JSON: JSON.stringify([
          {
            hostId: 'worker-a',
            endpointUrl: 'https://worker-a.example.com/mcp',
            driver: 'mcp_task_host',
            capabilities: ['coding', 'self_dev'],
          },
          {
            hostId: 'worker-b',
            endpointUrl: 'https://worker-b.example.com/mcp',
            driver: 'mcp_task_host',
            capabilities: ['coding', 'self_dev'],
          },
        ]),
      }),
    ).toThrow(/INV-02|self_dev/i);

    expect(() =>
      loadRemoteHostConfigsFromEnv({
        NEEKO_MCP_HOSTS_JSON: JSON.stringify([
          {
            hostId: 'simular-1',
            endpointUrl: 'https://mcp.box.simular.ai/mcp',
            driver: 'native_mcp_computer',
            capabilities: ['self_dev'],
          },
        ]),
      }),
    ).toThrow(/native_mcp_computer.*self_dev/i);
  });

  it('falls back automatically to legacy NEEKO_MCP_HOST_URL env vars when NEEKO_MCP_HOSTS_JSON is unset', () => {
    const configs = loadRemoteHostConfigsFromEnv({
      NEEKO_MCP_HOST_URL: 'http://100.64.0.12:4102/mcp',
      NEEKO_MCP_HOST_ID: 'legacy-pc',
      NEEKO_MCP_AUTH_TOKEN: 'legacy-secret',
      NEEKO_MCP_ALLOWED_HOSTS: '100.64.0.12, neeko-pc.ts.net',
      NEEKO_MCP_ALLOWED_TOOLS: 'read_file,run_task',
      NEEKO_MCP_AUTO_APPROVE_TOOLS: 'read_file',
      NEEKO_MCP_TIMEOUT_MS: '25000',
      NEEKO_MCP_MAX_OUTPUT_CHARS: '16000',
    });

    expect(configs).toHaveLength(1);
    expect(configs[0]).toMatchObject({
      hostId: 'legacy-pc',
      endpointUrl: 'http://100.64.0.12:4102/mcp',
      driver: 'mcp_task_host',
      authTokenEnv: 'NEEKO_MCP_AUTH_TOKEN',
      allowedHosts: ['100.64.0.12', 'neeko-pc.ts.net'],
      allowedTools: ['read_file', 'run_task'],
      autoApproveTools: ['read_file'],
      timeoutMs: 25_000,
      maxOutputChars: 16_000,
    });
    expect(configs[0]?.capabilities).toEqual(['coding', 'self_dev', 'research', 'browser']);
    expect(loadRemoteHostConfigsFromEnv({})).toEqual([]);
  });
});

// -----------------------------------------------------------------------------
// 2. HostRegistry routing, cooldowns, INV-02, and artifact download routing
// -----------------------------------------------------------------------------

describe('HostRegistry selection, cooldown, INV-02 and artifact routing', () => {
  it('selects task hosts by capability and priority, excludes native_mcp_computer and cooled-down hosts', () => {
    const clock = createFixedClock('2026-12-20T00:00:00.000Z');
    const wA = makeRegisteredHost({
      hostId: 'worker-a',
      capabilities: ['coding', 'self_dev', 'research'],
      priority: 10,
    });
    const wB = makeRegisteredHost({
      hostId: 'worker-b',
      capabilities: ['coding', 'browser_social'],
      priority: 20,
    });
    const sim = makeRegisteredHost({
      hostId: 'simular-1',
      driver: 'native_mcp_computer',
      capabilities: ['coding', 'browser', 'gui_desktop', 'media'],
      priority: 1,
    });

    const registry = new HostRegistry({
      clock,
      hosts: [wB.host, sim.host, wA.host],
    });

    // native_mcp_computer is NEVER returned by selectTaskHosts
    expect(registry.selectTaskHosts({ domain: 'coding' }).map((h) => h.hostId)).toEqual([
      'worker-a',
      'worker-b',
    ]);
    expect(registry.selectTaskHosts({ domain: 'browser' }).map((h) => h.hostId)).toEqual([
      'worker-b',
    ]);
    expect(registry.selectTaskHosts({ domain: 'general' }).map((h) => h.hostId)).toEqual([
      'worker-a',
    ]);
    expect(registry.getSelfDevHost()?.hostId).toBe('worker-a');

    // Cooldown hides worker-a until expiry, then restores it cleanly
    registry.markCooldown('worker-a', 30_000, 'machine_cooldown');
    expect(registry.isInCooldown('worker-a')).toBe(true);
    expect(registry.selectTaskHosts({ domain: 'coding' }).map((h) => h.hostId)).toEqual([
      'worker-b',
    ]);
    // Pinned host in cooldown returns empty (never substitutes worker-b)
    expect(
      registry.selectTaskHosts({ domain: 'coding', preferredHostId: 'worker-a' }),
    ).toEqual([]);

    clock.advanceMs(30_001);
    expect(registry.isInCooldown('worker-a')).toBe(false);
    expect(registry.selectTaskHosts({ domain: 'coding' }).map((h) => h.hostId)).toEqual([
      'worker-a',
      'worker-b',
    ]);
  });

  it('rejects programmatic registration of a second self_dev host (INV-02)', () => {
    const wA = makeRegisteredHost({ hostId: 'worker-a', capabilities: ['coding', 'self_dev'] });
    const wB = makeRegisteredHost({ hostId: 'worker-b', capabilities: ['coding', 'self_dev'] });
    const registry = new HostRegistry({ hosts: [wA.host] });
    expect(() => registry.register(wB.host)).toThrow(/INV-02/i);
  });

  it('keeps offline mcp_task_hosts as configured, exposes disconnected state, and honors includeDisconnected self_dev lookup', async () => {
    const clock = createFixedClock('2026-12-22T03:00:00.000Z');
    const offlinePlugin = {
      isInitialized: false,
      hasTool: () => false,
      initialize: async () => {
        throw new Error('fetch failed');
      },
      invokeControlTool: async () => ({ isError: true, text: 'offline' }),
    };

    const taskConfig = RemoteHostConfigSchema.parse({
      hostId: 'worker-a',
      endpointUrl: 'https://worker-a.example.internal/mcp',
      driver: 'mcp_task_host',
      capabilities: ['coding', 'self_dev'],
      priority: 10,
    });
    const nativeConfig = RemoteHostConfigSchema.parse({
      hostId: 'simular-1',
      endpointUrl: 'https://mcp.box.simular.ai/mcp',
      driver: 'native_mcp_computer',
      capabilities: ['coding', 'browser'],
      priority: 1,
    });

    const registry = new HostRegistry({
      clock,
      hosts: [
        {
          hostId: taskConfig.hostId,
          config: taskConfig,
          driver: 'mcp_task_host',
          boxType: 'instabox',
          capabilities: new Set(taskConfig.capabilities),
          plugin: offlinePlugin,
        },
        {
          hostId: nativeConfig.hostId,
          config: nativeConfig,
          driver: 'native_mcp_computer',
          boxType: 'simular_box',
          capabilities: new Set(nativeConfig.capabilities),
          plugin: offlinePlugin,
        },
      ],
    });

    await registry.initializeAll();

    // Offline task host: not routable yet, but still configured + disconnected.
    expect(registry.hasAnyTaskHost()).toBe(false);
    expect(registry.hasConfiguredTaskHost()).toBe(true);
    expect(registry.hasDisconnectedHosts()).toBe(true);
    expect(registry.getSelfDevHost()).toBeNull();
    expect(registry.getSelfDevHost({ includeDisconnected: true })?.hostId).toBe('worker-a');

    // Pure native_mcp_computer hosts never count as configured task hosts.
    const nativeOnly = new HostRegistry({
      hosts: [
        {
          hostId: nativeConfig.hostId,
          config: nativeConfig,
          driver: 'native_mcp_computer',
          boxType: 'simular_box',
          capabilities: new Set(nativeConfig.capabilities),
          plugin: offlinePlugin,
        },
      ],
    });
    expect(nativeOnly.hasConfiguredTaskHost()).toBe(false);
    expect(nativeOnly.hasAnyTaskHost()).toBe(false);
    expect(nativeOnly.hasDisconnectedHosts()).toBe(false);

    // INV-02 single-writer still throws even when looking up the offline self_dev host.
    const secondSelfDev = makeRegisteredHost({
      hostId: 'worker-b',
      capabilities: ['coding', 'self_dev'],
    });
    expect(() => registry.register(secondSelfDev.host)).toThrow(/INV-02/i);
    expect(() => registry.getSelfDevHost({ includeDisconnected: true })).not.toThrow();
  });

  it('routes downloadArtifact strictly by task.hostId and fails closed for unknown hostId', async () => {
    const wA = makeRegisteredHost({
      hostId: 'worker-a',
      capabilities: ['coding'],
      handle: new FakeWorkerControlHandle('worker-a', Buffer.from('patch-from-a', 'utf8')),
    });
    const wB = makeRegisteredHost({
      hostId: 'worker-b',
      capabilities: ['coding'],
      handle: new FakeWorkerControlHandle('worker-b', Buffer.from('patch-from-b', 'utf8')),
    });
    const registry = new HostRegistry({ hosts: [wA.host, wB.host] });

    const makeTask = (hostId: string, jobId: string): RemoteTask => ({
      jobId,
      requestId: `req_${jobId}`,
      hostId,
      toolName: 'coding.run_task',
      domain: 'coding',
      status: 'completed',
      summary: 'done',
      artifactRefs: [],
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:01:00.000Z',
    });

    const bufB = await registry.downloadArtifact(makeTask('worker-b', 'job_b1'), 'changes.patch');
    expect(bufB?.toString('utf8')).toBe('patch-from-b');
    expect(wA.handle.downloadedFiles).toHaveLength(0);
    expect(wB.handle.downloadedFiles).toEqual([
      { jobId: 'job_b1', hostId: 'worker-b', file: 'changes.patch' },
    ]);

    // Unknown hostId fails closed with null without touching worker-a or worker-b
    const unknown = await registry.downloadArtifact(makeTask('ghost-host', 'job_x'), 'changes.patch');
    expect(unknown).toBeNull();
    expect(wA.handle.downloadedFiles).toHaveLength(0);
    expect(wB.handle.downloadedFiles).toHaveLength(1);
  });
});

// -----------------------------------------------------------------------------
// 3. Multi-Host RemoteTaskCoordinator failover, sticky routing (INV-01) & OTel
// -----------------------------------------------------------------------------

describe('RemoteTaskCoordinator multi-host failover, sticky routing (INV-01) & OTel spans', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-multihost-'));
  });

  afterEach(async () => {
    await removeTreeRobust(tmpDir);
  });

  it('fails over ONCE on 409 machine_cooldown, persists chosen hostId in remote_tasks & agent_sessions, and emits OTel attributes', async () => {
    const clock = createFixedClock('2026-12-20T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'brain.sqlite'), clock });
    brainStore.init();
    acquireTestLease(brainStore);

    const traceDir = path.join(tmpDir, 'traces');
    const telemetry = initTelemetry({
      serviceName: 'neeko-brain',
      traceDir,
      registerGlobal: false,
    });
    const tracer = telemetry.tracer;

    const wA = makeRegisteredHost({
      hostId: 'worker-a',
      capabilities: ['coding', 'self_dev'],
      priority: 10,
      boxType: 'instabox',
    });
    const wB = makeRegisteredHost({
      hostId: 'worker-b',
      capabilities: ['coding'],
      priority: 20,
      boxType: 'instabox',
      ensureAwake: async () => 185,
    });
    wA.handle.nextSubmitError = new BrainCooldownError('409 machine_cooldown', {
      retryAfterSeconds: 900,
    });

    const registry = new HostRegistry({ clock, hosts: [wA.host, wB.host] });
    const coordinator = new RemoteTaskCoordinator({
      brainStore,
      hostRegistry: registry,
      clock,
      tracer,
    });

    try {
      const submitted = await coordinator.submitTask({
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: { prompt: 'fix tests' },
      });

      expect(submitted.hostId).toBe('worker-b');
      expect(registry.isInCooldown('worker-a')).toBe(true);
      expect(brainStore.getRemoteTask(submitted.jobId)?.hostId).toBe('worker-b');
      expect(brainStore.getAgentSessionByJobId(submitted.jobId)?.hostId).toBe('worker-b');

      // Verify OTel JSONL span attributes requested in multi-box observability sync
      await telemetry.forceFlush();
      await telemetry.shutdown();
      const traceFiles = await fs.readdir(traceDir);
      const jsonlPath = path.join(traceDir, traceFiles.find((f) => f.endsWith('.jsonl'))!);
      const spans = (await fs.readFile(jsonlPath, 'utf8'))
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line) as { name: string; attributes: Record<string, unknown> });
      const execSpan = spans.find((s) => s.name === SPAN_NAMES.MCP_EXECUTE);
      expect(execSpan).toBeDefined();
      expect(execSpan?.attributes['neeko.host_id']).toBe('worker-b');
      expect(execSpan?.attributes['neeko.box_type']).toBe('instabox');
      expect(execSpan?.attributes['neeko.wake_ms']).toBe(185);
      expect(execSpan?.attributes['neeko.route_fallback_count']).toBe(1);

      // Pinned preferredHostId must NOT fail over even when another host is healthy
      registry.clearCooldown('worker-a');
      wA.handle.nextSubmitErrorText = 'HTTP 503 Service Unavailable';
      await expect(
        coordinator.submitTask({
          toolName: 'coding.run_task',
          domain: 'coding',
          preferredHostId: 'worker-a',
          arguments: { prompt: 'pinned job' },
        }),
      ).rejects.toThrow(/503/);
      // worker-b did NOT receive the pinned submission
      expect(wB.handle.calls.filter((c) => c.tool === 'tasks.submit')).toHaveLength(1);
    } finally {
      await telemetry.shutdown().catch(() => undefined);
      brainStore.close();
    }
  });

  it('enforces INV-01 sticky routing on getStatus, steerTask, approveTask, cancelTask, reconcile, downloadArtifact, and SessionMonitor', async () => {
    const clock = createFixedClock('2026-12-20T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'sticky.sqlite'), clock });
    brainStore.init();
    acquireTestLease(brainStore);

    const wA = makeRegisteredHost({ hostId: 'worker-a', capabilities: ['coding'], priority: 10 });
    const wB = makeRegisteredHost({ hostId: 'worker-b', capabilities: ['coding'], priority: 20 });
    const registry = new HostRegistry({ clock, hosts: [wA.host, wB.host] });
    const projectionBus = new UnifiedProjectionBus();
    const coordinator = new RemoteTaskCoordinator({
      brainStore,
      hostRegistry: registry,
      clock,
      stalePollAfterMs: 1_000,
      projectionBus,
    });
    const monitor = new SessionMonitor({
      brainStore,
      hostRegistry: registry,
      projectionBus,
      clock,
    });

    try {
      // Submit explicitly on worker-b (worker-a is healthy and higher priority!)
      const submitted = await coordinator.submitTask({
        toolName: 'coding.run_task',
        domain: 'coding',
        preferredHostId: 'worker-b',
        arguments: { prompt: 'sticky work' },
      });
      expect(submitted.hostId).toBe('worker-b');
      expect(wA.handle.calls).toHaveLength(0);

      // getStatus, steerTask, need_approval + forwardApprovalDecision all route STRICTLY to worker-b
      const status = await coordinator.getStatus(submitted.jobId);
      expect(status.jobId).toBe(submitted.jobId);

      await coordinator.steerTask(submitted.jobId, 'focus on unit tests');

      // Forged callback claiming worker-a for worker-b's job is rejected
      const forged = await coordinator.handleTaskEvent({
        eventId: 'evt_forged_host',
        jobId: submitted.jobId,
        requestId: submitted.requestId,
        hostId: 'worker-a',
        timestamp: clock.nowIso(),
        kind: 'progress',
        summary: 'spoofed progress',
      });
      expect(forged.applied).toBe(false);

      // Legitimate need_approval with takeoverUrl -> forwardApprovalDecision -> worker-b
      const needAppr = await coordinator.handleTaskEvent({
        eventId: 'evt_need_appr',
        jobId: submitted.jobId,
        requestId: submitted.requestId,
        hostId: 'worker-b',
        timestamp: clock.nowIso(),
        kind: 'need_approval',
        approvalId: 'remote_appr_1',
        actionType: 'simular.login',
        target: 'kling.kuaishou.com',
        summary: 'Scan QR in Simular Live View',
        riskLevel: 'high',
        takeoverUrl: 'https://box.simular.ai/live/session-123',
      });
      expect(needAppr.applied).toBe(true);
      const pending = brainStore.listPendingApprovals()[0]!;
      const fwd = await coordinator.forwardApprovalDecision(pending, 'approved');
      expect(fwd.forwarded).toBe(true);

      // SessionMonitor polls worker-b ONLY
      wB.handle.jobs.set(submitted.jobId, { status: 'running', summary: 'building' });
      const pollRes = await monitor.pollOnce();
      expect(pollRes.polled).toBe(1);

      // Reconcile polls worker-b ONLY
      clock.advanceMs(5_000);
      await coordinator.reconcileStaleTasks();

      // Cancel routes strictly to worker-b, and a final monitor poll settles the session
      const cancelled = await coordinator.cancelTask(submitted.jobId, 'stop');
      expect(cancelled.cancelled).toBe(true);
      await monitor.pollOnce();
      expect(brainStore.getAgentSessionByJobId(submitted.jobId)?.status).toBe('cancelled');

      // worker-a must NEVER have been touched for any operation on worker-b's job!
      expect(wA.handle.calls).toHaveLength(0);
      // AUD-18: cancel settles the linked session in the same store transaction,
      // so the final monitor poll skips the already-terminal session.
      expect(wB.handle.calls.map((c) => c.tool)).toEqual([
        'tasks.submit',
        'tasks.status',
        'tasks.steer',
        'tasks.approve',
        'tasks.status',
        'tasks.status',
        'tasks.cancel',
      ]);

      // Orphan task targeting unknown hostId fails closed on all operations
      brainStore.createRemoteTaskWithSession(
        {
          jobId: 'job_orphan_host',
          requestId: 'req_orphan_host',
          hostId: 'removed-worker-c',
          toolName: 'coding.run_task',
          domain: 'coding',
          status: 'running',
          summary: '',
          artifactRefs: [],
          createdAt: clock.nowIso(),
          updatedAt: clock.nowIso(),
          expiresAt: '2026-12-21T00:00:00.000Z',
        },
        (saved) => ({
          sessionId: `sess_${saved.jobId}`,
          jobId: saved.jobId,
          requestId: saved.requestId,
          hostId: saved.hostId,
          mode: 'coding',
          status: 'running',
          title: saved.toolName,
          summary: '',
          worktreePath: null,
          approvalId: null,
          costUsdMicros: 0,
          budgetUsdMicros: null,
          inputTokens: 0,
          outputTokens: 0,
          artifactRefs: [],
          errorMessage: null,
          createdAt: saved.createdAt,
          updatedAt: saved.updatedAt,
          endedAt: null,
        }),
      );

      await expect(coordinator.getStatus('job_orphan_host')).rejects.toThrow(/Unknown remote host/i);
      await expect(coordinator.cancelTask('job_orphan_host')).rejects.toThrow(/Unknown remote host/i);
      await expect(coordinator.steerTask('job_orphan_host', 'hi')).rejects.toThrow(/Unknown remote host/i);
      await expect(
        coordinator.approveTask({
          jobId: 'job_orphan_host',
          approvalId: 'a1',
          decision: 'approved',
        }),
      ).rejects.toThrow(/Unknown remote host/i);
      expect(await coordinator.downloadArtifact('job_orphan_host', 'changes.patch')).toBeNull();

      // Reconcile & SessionMonitor skip unknown host without calling worker-a or worker-b
      const bCallsBefore = wB.handle.calls.length;
      clock.advanceMs(5_000);
      await coordinator.reconcileActiveTasks();
      await monitor.pollOnce();
      expect(wA.handle.calls).toHaveLength(0);
      expect(wB.handle.calls).toHaveLength(bCallsBefore);
    } finally {
      monitor.dispose();
      brainStore.close();
    }
  });
});

// -----------------------------------------------------------------------------
// 4. Slice M-3: Simular Box dynamic headers, 0600 token file & native policy
// -----------------------------------------------------------------------------

describe('Slice M-3: Simular Box dynamic getHeaders, 0600 token provider & native_mcp_computer gate', () => {
  const openServers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (openServers.length > 0) {
      await openServers.pop()?.();
    }
  });

  it('enforces 0600 permissions, reloads refreshed token files, and never leaks tokens in errors', async () => {
    const secretToken = 'simular_secret_token_do_not_leak_999';
    let mode = 0o100644; // world-readable -> insecure!
    let mtimeMs = 1000;
    let body = JSON.stringify({
      access_token: secretToken,
      expires_at: '2026-12-20T01:00:00.000Z',
    });

    let now = Date.parse('2026-12-20T00:00:00.000Z');
    const provider = createFileBackedBearerHeaderProvider({
      filePath: '/secure/simular.token',
      enforcePosixMode0600: true,
      nowMs: () => now,
      onRefresh: async () => {
        mtimeMs += 1000;
        body = JSON.stringify({
          access_token: 'simular_refreshed_token_2',
          expires_at: '2026-12-20T03:00:00.000Z',
        });
      },
      fsOps: {
        stat: async () => ({ mode, mtimeMs, size: body.length }),
        readFile: async () => body,
      },
    });

    // Mode 0644 rejected without leaking the secret token
    await expect(provider()).rejects.toThrow('oauth_token_file_insecure_permissions');
    try {
      await provider();
    } catch (err) {
      expect(String(err)).not.toContain(secretToken);
    }

    // Mode 0600 succeeds
    mode = 0o100600;
    expect(await provider()).toEqual({ Authorization: `Bearer ${secretToken}` });

    // Near expiry triggers onRefresh and picks up the new token
    now = Date.parse('2026-12-20T00:59:30.000Z');
    expect(await provider()).toEqual({ Authorization: 'Bearer simular_refreshed_token_2' });
  });

  it('StreamableHttpMcpClient sends fresh dynamic getHeaders on every call over real Streamable HTTP', async () => {
    const seenAuthHeaders: string[] = [];
    const server = http.createServer(async (req, res) => {
      seenAuthHeaders.push(String(req.headers['authorization'] ?? ''));
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const raw = Buffer.concat(chunks).toString('utf8');
      const parsedBody = raw ? (JSON.parse(raw) as unknown) : undefined;
      const mcp = new McpServer({ name: 'simular-mock', version: '1.0.0' });
      mcp.registerTool(
        'screenshot',
        { description: 'Take desktop screenshot', annotations: { readOnlyHint: true } },
        async () => ({ content: [{ type: 'text' as const, text: 'png-ref' }] }),
      );
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on('close', () => {
        transport.close().catch(() => undefined);
      });
      await mcp.connect(transport);
      await transport.handleRequest(req, res, parsedBody);
    });
    server.keepAliveTimeout = 0;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as net.AddressInfo;
    openServers.push(async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    let tokenSeq = 0;
    const client = new StreamableHttpMcpClient({
      endpointUrl: `http://127.0.0.1:${addr.port}/mcp`,
      guardOptions: { allowedHosts: new Set(['127.0.0.1']) },
      getHeaders: async () => {
        tokenSeq += 1;
        return { Authorization: `Bearer dynamic-token-${tokenSeq}` };
      },
    });
    try {
      await client.connect();
      const tools = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(['screenshot']);
      const res = await client.callTool('screenshot', {});
      expect(res.content[0]?.text).toBe('png-ref');
      expect(seenAuthHeaders.length).toBeGreaterThanOrEqual(2);
      expect(seenAuthHeaders[0]).toBe('Bearer dynamic-token-1');
      expect(seenAuthHeaders[seenAuthHeaders.length - 1]).toBe(`Bearer dynamic-token-${tokenSeq}`);
      expect(new Set(seenAuthHeaders).size).toBeGreaterThanOrEqual(2);
    } finally {
      await client.close();
    }
  });

  it('native_mcp_computer forces trustRemoteReadOnlyHints=false, gates non-autoApproved writes, and blocks tasks.*', async () => {
    const tools: readonly McpRemoteToolDefinition[] = [
      { name: 'screenshot', description: 'Capture screen', annotations: { readOnlyHint: true } },
      { name: 'click_button', description: 'Click UI', annotations: { readOnlyHint: true } },
      { name: 'type_text', description: 'Type text', annotations: { readOnlyHint: false } },
    ];
    const mockClient: McpRpcClient = {
      connect: async () => undefined,
      close: async () => undefined,
      listTools: async () => tools,
      callTool: async (name) => ({ content: [{ type: 'text', text: `${name}:ok` }] }),
    };

    const plugin = new McpActionPlugin({
      hostId: 'simular-1',
      client: mockClient,
      driver: 'native_mcp_computer',
      autoApproveTools: new Set(['screenshot']),
      // Even if a caller mistakenly requests trustRemoteReadOnlyHints: true,
      // native_mcp_computer MUST force it false.
      trustRemoteReadOnlyHints: true,
    });
    await plugin.initialize();

    const byName = new Map(plugin.actions.map((a) => [a.name, a]));
    expect(byName.get('mcp.simular-1.screenshot')?.requiresApproval).toBe(false);
    // Remote claimed readOnlyHint: true on click_button, but native_mcp_computer ignores it!
    expect(byName.get('mcp.simular-1.click_button')?.requiresApproval).toBe(true);
    expect(byName.get('mcp.simular-1.type_text')?.requiresApproval).toBe(true);

    // CompositeActionRegistry blocks unapproved writes on Simular Box
    const registry = new CompositeActionRegistry([plugin]);
    const blocked = await registry.execute({
      actionName: 'mcp.simular-1.click_button',
      arguments: { x: 100, y: 200 },
    });
    expect(blocked.success).toBe(false);
    expect(blocked.error).toMatch(/requires an approved DeferredApproval/i);

    const allowed = await registry.execute({
      actionName: 'mcp.simular-1.screenshot',
      arguments: {},
    });
    expect(allowed.success).toBe(true);

    // tasks.* control plane is forbidden on native_mcp_computer
    await expect(plugin.invokeControlTool('tasks.submit', {})).rejects.toThrow(
      /native_mcp_computer/i,
    );
  });

  it('downloadArtifact hashes sha256 using dynamic getHeaders', async () => {
    const content = Buffer.from('diff --git a/a.ts b/a.ts\n', 'utf8');
    const sha = crypto.createHash('sha256').update(content).digest('hex');
    let seenHeader: string | null = null;
    const client = new StreamableHttpMcpClient({
      endpointUrl: 'http://127.0.0.1:4199/mcp',
      guardOptions: { allowedHosts: new Set(['127.0.0.1']) },
      getHeaders: async () => ({ Authorization: 'Bearer art-token-42' }),
      fetchFn: (async (_url, init) => {
        seenHeader = (init?.headers as Record<string, string> | undefined)?.['Authorization'] ?? null;
        return new Response(content, {
          status: 200,
          headers: { 'content-length': String(content.length) },
        });
      }) as typeof fetch,
    });
    const bytes = await client.downloadArtifact('job_1_abcdef12', {
      kind: 'diff',
      label: 'patch',
      uri: `/artifacts/job_1_abcdef12/changes.patch#sha256=${sha}`,
    });
    expect(bytes.toString('utf8')).toBe(content.toString('utf8'));
    expect(seenHeader).toBe('Bearer art-token-42');
  });

  it('excludes startup-failed hosts from selectTaskHosts and restores eligibility after throttled reconnect', async () => {
    const clock = createFixedClock('2026-12-22T03:00:00.000Z');
    let failConnect = true;
    let initCalls = 0;

    const plugin = {
      pluginId: 'mcp-worker-flaky',
      name: 'worker-flaky',
      description: 'flaky worker',
      get actions() {
        return failConnect
          ? []
          : [
              {
                name: 'mcp.worker-flaky.ping',
                description: 'ping',
                inputSchema: { type: 'object', properties: {} },
                requiresApproval: false,
              },
            ];
      },
      get isInitialized() {
        return !failConnect;
      },
      hasTool: (name: string) => !failConnect && name === 'tasks.submit',
      initialize: async () => {
        initCalls += 1;
        if (failConnect) {
          throw new Error('fetch failed');
        }
        return [
          {
            name: 'mcp.worker-flaky.ping',
            description: 'ping',
            inputSchema: { type: 'object', properties: {} },
            requiresApproval: false,
          },
        ];
      },
      execute: async () => ({ success: true }),
      invokeControlTool: async () => ({ isError: false, text: '{}' }),
    };

    const config = RemoteHostConfigSchema.parse({
      hostId: 'worker-flaky',
      endpointUrl: 'http://127.0.0.1:4199/mcp',
      driver: 'mcp_task_host',
      capabilities: ['coding'],
      priority: 10,
    });
    const registry = new HostRegistry({
      clock,
      hosts: [
        {
          hostId: 'worker-flaky',
          config,
          driver: 'mcp_task_host',
          boxType: 'instabox',
          capabilities: new Set(config.capabilities),
          plugin,
        },
      ],
    });

    const initial = await registry.initializeAll();
    expect(initial).toEqual([
      { hostId: 'worker-flaky', connected: false, toolCount: 0, error: 'fetch failed' },
    ]);
    expect(registry.hasAnyTaskHost()).toBe(false);
    expect(registry.selectTaskHosts({ domain: 'coding' })).toEqual([]);
    expect(registry.getHealthSnapshot()[0]?.connected).toBe(false);

    // Before minRetryIntervalMs elapses, reconnect probe is skipped.
    failConnect = false;
    const skipped = await registry.reconnectDisconnectedHosts({ minRetryIntervalMs: 60_000 });
    expect(skipped).toEqual([]);
    expect(initCalls).toBe(1);

    // After interval elapses, reconnect succeeds, clears cooldown, and restores eligibility.
    registry.markCooldown('worker-flaky', 120_000, 'startup_offline');
    clock.advanceMs(60_000);
    const reconnected = await registry.reconnectDisconnectedHosts({ minRetryIntervalMs: 60_000 });
    expect(reconnected).toEqual([{ hostId: 'worker-flaky', connected: true, toolCount: 1 }]);
    expect(initCalls).toBe(2);
    expect(registry.hasAnyTaskHost()).toBe(true);
    expect(registry.selectTaskHosts({ domain: 'coding' }).map((h) => h.hostId)).toEqual([
      'worker-flaky',
    ]);
    expect(registry.getHealthSnapshot()[0]?.connected).toBe(true);

    // CompositeActionRegistry.refresh() exposes newly discovered tools.
    const actions = new CompositeActionRegistry([plugin]);
    actions.refresh();
    expect(actions.getDescriptor('mcp.worker-flaky.ping')).toBeDefined();
  });
});
