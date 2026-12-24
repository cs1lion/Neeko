import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { systemClock, type RemoteTask } from '../../packages/protocol/src/index.js';
import { afterEach, describe, expect, it } from 'vitest';
import {
  RemoteTaskCoordinator,
  SqliteBrainStore,
} from '../../apps/brain/src/index.js';
import { acquireTestLease } from '../../apps/brain/src/__tests__/test-lease.js';
import { HostRegistry, RemoteHostConfigSchema } from '../../apps/brain/src/host-registry.js';
import { McpActionPlugin } from '../../apps/brain/src/tools/mcp-plugin.js';
import { StreamableHttpMcpClient } from '../../apps/brain/src/tools/mcp-client.js';
import {
  JobManager,
  startHostHttpServer,
  type CodingRunnerAdapter,
  type CodingRunnerContext,
  type CodingRunnerResult,
} from '../../apps/mcp-host/src/index.js';

const HOST_TOKEN = 't07-integration-host-token-0123456789';
const HOST_ID = 'neeko-pc';

// WHATWG Fetch / Node undici blocked ports: binding port 0 can occasionally
// land on one of these on Windows dynamic port ranges and make fetch fail with
// `bad port` before the MCP handshake even starts.
const FETCH_BAD_PORTS = new Set<number>([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79,
  87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137,
  139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532,
  540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723,
  2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669,
  6679, 6697, 10080,
]);

class CountingRunner implements CodingRunnerAdapter {
  public readonly runnerId = 't07-integration-runner';
  public started = 0;

  async run(ctx: CodingRunnerContext): Promise<CodingRunnerResult> {
    this.started += 1;
    void ctx;
    return { summary: 'completed once', artifactRefs: [] };
  }

  async steer(): Promise<boolean> {
    return false;
  }
}

class CountingHost2 {
  public readonly pluginId = 't07-host-2';
  public readonly name = 'T07 Host 2';
  public readonly description = 'second host must not be called on ambiguous submit';
  public readonly actions = [];
  public submitCalls = 0;

  async invokeControlTool(
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<{ text: string; structured?: unknown; isError: boolean }> {
    void toolName;
    void args;
    this.submitCalls += 1;
    return {
      isError: false,
      structured: {
        jobId: 'job_host2_should_not_exist',
        requestId: args['requestId'],
        status: 'queued',
        acceptedAt: systemClock.nowIso(),
      },
      text: JSON.stringify({
        jobId: 'job_host2_should_not_exist',
        requestId: args['requestId'],
        status: 'queued',
        acceptedAt: systemClock.nowIso(),
      }),
    };
  }
}

function buildRegistry(
  host1Url: string,
  host1Plugin: McpActionPlugin,
  host2: CountingHost2,
): HostRegistry {
  const makeHost = (hostId: string, url: string, plugin: unknown, priority: number) => {
    const config = RemoteHostConfigSchema.parse({
      hostId,
      endpointUrl: url,
      driver: 'mcp_task_host',
      capabilities: ['coding'],
      priority,
    });
    return {
      hostId,
      config,
      driver: 'mcp_task_host' as const,
      boxType: 'instabox' as const,
      capabilities: new Set(config.capabilities),
      plugin: plugin as never,
    };
  };
  return new HostRegistry({
    clock: systemClock,
    hosts: [
      makeHost(HOST_ID, host1Url, host1Plugin, 10),
      makeHost('host-2', 'https://host-2.example.test/mcp', host2, 20),
    ],
  });
}

async function startRealHost(hostStateDir: string, runner: CountingRunner) {
  const jobManager = new JobManager({
    hostId: HOST_ID,
    runner,
    clock: systemClock,
    stateDir: hostStateDir,
    maxConcurrentJobs: 2,
  });
  let server: Awaited<ReturnType<typeof startHostHttpServer>> | null = null;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const candidate = await startHostHttpServer({
      jobManager,
      port: 0,
      authToken: HOST_TOKEN,
    });
    if (!FETCH_BAD_PORTS.has(candidate.port)) {
      server = candidate;
      break;
    }
    await candidate.close();
  }
  if (!server) {
    throw new Error('Unable to bind a local mcp-host port outside the Fetch blocked-port list');
  }
  const client = new StreamableHttpMcpClient({
    endpointUrl: server.url,
    headers: { authorization: `Bearer ${HOST_TOKEN}` },
    guardOptions: { allowedHosts: new Set(['127.0.0.1']) },
    requestTimeoutMs: 10_000,
    maxRetries: 1,
  });
  const plugin = new McpActionPlugin({ hostId: HOST_ID, client });
  await plugin.initialize();
  return {
    jobManager,
    server,
    client,
    plugin,
    close: async () => {
      await plugin.close();
      await server.close();
    },
  };
}

describe('T7 submit intent idempotency integration (real mcp-host + jobs.json reload)', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!().catch(() => undefined);
    }
  });

  it('Brain crash + mcp-host jobs.json reload reconciles Host 1 only with exactly one runner execution', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-t07-it-'));
    cleanups.push(() => fs.rm(tmpDir, { recursive: true, force: true }));
    const brainDbPath = path.join(tmpDir, 'brain.sqlite');
    const hostStateDir = path.join(tmpDir, 'host-state');

    const store1 = new SqliteBrainStore({ dbPath: brainDbPath, clock: systemClock });
    store1.init();
    acquireTestLease(store1);
    cleanups.push(async () => store1.close());

    const runner1 = new CountingRunner();
    const host1 = await startRealHost(hostStateDir, runner1);
    cleanups.push(() => host1.close());

    let failFirstSubmit = true;
    const flakyHost1Plugin: Pick<McpActionPlugin, 'invokeControlTool'> = {
      invokeControlTool: async (toolName, args, opts) => {
        const res = await host1.plugin.invokeControlTool(toolName, args, opts);
        if (toolName === 'tasks.submit' && failFirstSubmit) {
          failFirstSubmit = false;
          // Real mcp-host has already accepted and persisted the job; lose the
          // response to force an ambiguous Brain intent.
          const timeout = new Error('request timeout after host accept');
          timeout.name = 'TimeoutError';
          throw timeout;
        }
        return res;
      },
    };
    const host2 = new CountingHost2();
    const coordinator1 = new RemoteTaskCoordinator({
      brainStore: store1,
      hostRegistry: buildRegistry(host1.server.url, flakyHost1Plugin as never, host2),
      clock: systemClock,
      defaultTtlMs: 60_000,
    });

    await expect(
      coordinator1.submitTask({
        requestId: 'req-t07-real-crash',
        toolName: 'coding.run_task',
        domain: 'coding',
      }),
    ).rejects.toThrow();
    expect(host2.submitCalls).toBe(0);
    expect(store1.getSubmitIntent('req-t07-real-crash')).toMatchObject({
      status: 'ambiguous',
      hostId: HOST_ID,
      attempt: 1,
    });
    expect(runner1.started).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await host1.close();
    store1.close();

    // Simulate both processes restarting: Brain SQLite reopens, host reloads
    // jobs.json from the same stateDir into a new JobManager/runner.
    const runner2 = new CountingRunner();
    const host1Reloaded = await startRealHost(hostStateDir, runner2);
    cleanups.push(() => host1Reloaded.close());

    const store2 = new SqliteBrainStore({ dbPath: brainDbPath, clock: systemClock });
    store2.init();
    acquireTestLease(store2);
    cleanups.push(async () => store2.close());
    expect(store2.getSubmitIntent('req-t07-real-crash')).toMatchObject({
      status: 'ambiguous',
      hostId: HOST_ID,
      attempt: 1,
    });

    const coordinator2 = new RemoteTaskCoordinator({
      brainStore: store2,
      hostRegistry: buildRegistry(host1Reloaded.server.url, host1Reloaded.plugin, host2),
      clock: systemClock,
      defaultTtlMs: 60_000,
    });
    const result = await coordinator2.reconcileSubmitIntents();
    expect(result).toMatchObject({ reconciled: 1, accepted: 1 });
    expect(host2.submitCalls).toBe(0);
    expect(runner2.started).toBe(0);
    expect(runner1.started).toBe(1);

    const reconciledTask = store2.getRemoteTaskByRequestId('req-t07-real-crash');
    expect(reconciledTask).not.toBeNull();
    expect(reconciledTask).toMatchObject({ requestId: 'req-t07-real-crash', hostId: HOST_ID });
    expect(store2.listAgentSessions({ limit: 10 })).toHaveLength(1);
    expect(store2.getSubmitIntent('req-t07-real-crash')).toMatchObject({
      status: 'accepted',
      hostId: HOST_ID,
      attempt: 1,
      jobId: reconciledTask!.jobId,
    });
    // Row exists only once (unique requestId), and the real host did not
    // execute a second runner.
    const raw = store2.getRemoteTaskByRequestId('req-t07-real-crash') as RemoteTask | null;
    expect(raw?.jobId).toBe(reconciledTask!.jobId);
  });
});