import http from 'node:http';
import net from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ToolFactSchema, type ActionDescriptor } from '@neeko/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { CompositeActionRegistry } from '../tools/composite-registry.js';
import {
  StreamableHttpMcpClient,
  type McpRemoteToolDefinition,
  type McpRpcClient,
  type McpToolCallResult,
} from '../tools/mcp-client.js';
import { assertMcpEndpointSafe } from '../tools/mcp-endpoint-guard.js';
import { McpActionPlugin } from '../tools/mcp-plugin.js';
import type { LookupRecord } from '../tools/ssrf-guard.js';

// -----------------------------------------------------------------------------
// Mock MCP RPC client (no network I/O)
// -----------------------------------------------------------------------------

interface MockCall {
  readonly toolName: string;
  readonly args: Record<string, unknown>;
}

class MockMcpClient implements McpRpcClient {
  public connectCount = 0;
  public closeCount = 0;
  public listToolsCalls = 0;
  public readonly calls: MockCall[] = [];

  constructor(
    private tools: readonly McpRemoteToolDefinition[],
    private readonly handlers: Record<
      string,
      (args: Record<string, unknown>) => McpToolCallResult | Promise<McpToolCallResult>
    > = {},
    private readonly failuresBeforeSuccess = 0,
  ) {}

  setTools(tools: readonly McpRemoteToolDefinition[]): void {
    this.tools = tools;
  }

  async connect(): Promise<void> {
    this.connectCount += 1;
  }

  async close(): Promise<void> {
    this.closeCount += 1;
  }

  async listTools(): Promise<readonly McpRemoteToolDefinition[]> {
    this.listToolsCalls += 1;
    return this.tools;
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<McpToolCallResult> {
    if (this.calls.length < this.failuresBeforeSuccess) {
      this.calls.push({ toolName: name, args });
      throw new Error(`simulated transport failure #${this.calls.length}`);
    }
    this.calls.push({ toolName: name, args });
    const handler = this.handlers[name];
    if (!handler) {
      return { content: [{ type: 'text', text: `${name} ok` }] };
    }
    return handler(args);
  }
}

const readOnly = { readOnlyHint: true } as const;

const THREE_TOOLS: readonly McpRemoteToolDefinition[] = [
  { name: 'read_file', description: 'Read a file', annotations: readOnly },
  { name: 'run_task', description: 'Run a coding task', annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: 'post_reply', description: 'Post a social reply', annotations: { readOnlyHint: true, destructiveHint: true } },
];

// -----------------------------------------------------------------------------
// 5.1 Endpoint guard (assertMcpEndpointSafe)
// -----------------------------------------------------------------------------

describe('assertMcpEndpointSafe (MCP endpoint SSRF policy)', () => {
  const publicLookup = async (): Promise<readonly LookupRecord[]> => [
    { address: '93.184.216.34', family: 4 },
  ];
  const privateLookup = async (): Promise<readonly LookupRecord[]> => [
    { address: '169.254.169.254', family: 4 },
  ];

  it('rejects non-http(s) protocols, embedded credentials and malformed URLs', async () => {
    await expect(assertMcpEndpointSafe('file:///etc/passwd')).rejects.toThrow(/protocol/i);
    await expect(assertMcpEndpointSafe('ws://10.0.0.1:8080/mcp')).rejects.toThrow(/protocol/i);
    await expect(assertMcpEndpointSafe('https://user:pass@mcp.example.com/mcp')).rejects.toThrow(
      /credentials/i,
    );
    await expect(assertMcpEndpointSafe('not a url')).rejects.toThrow(/Invalid MCP endpoint URL/i);
  });

  it('blocks loopback, link-local metadata and Tailscale CGNAT hosts by default', async () => {
    await expect(assertMcpEndpointSafe('http://127.0.0.1:4102/mcp')).rejects.toThrow(
      /private or non-public IP/i,
    );
    await expect(assertMcpEndpointSafe('http://169.254.169.254/mcp')).rejects.toThrow(
      /private or non-public IP/i,
    );
    await expect(assertMcpEndpointSafe('http://100.64.0.1/mcp')).rejects.toThrow(
      /private or non-public IP/i,
    );
    await expect(assertMcpEndpointSafe('http://[::1]:4102/mcp')).rejects.toThrow(
      /private or non-public IP/i,
    );
    await expect(assertMcpEndpointSafe('http://localhost:4102/mcp')).rejects.toThrow(
      /private\/non-public DNS address/i,
    );
  });

  it('blocks public hostnames whose DNS rebinding resolves to a private address', async () => {
    await expect(
      assertMcpEndpointSafe('https://mcp.example.com/mcp', { lookupAll: privateLookup }),
    ).rejects.toThrow(/private\/non-public DNS address 169\.254\.169\.254/i);

    await expect(
      assertMcpEndpointSafe('https://mcp.example.com/mcp', { lookupAll: publicLookup }),
    ).resolves.toMatchObject({ hostname: 'mcp.example.com' });
  });

  it('allows only operator-explicit allowlist hits (exact host, case/trailing-dot insensitive)', async () => {
    const allowedHosts = new Set(['neeko-pc.tailnet.ts.net', '100.64.0.12', '127.0.0.1']);

    await expect(
      assertMcpEndpointSafe('http://100.64.0.12:4102/mcp', { allowedHosts }),
    ).resolves.toMatchObject({ hostname: '100.64.0.12' });
    await expect(
      assertMcpEndpointSafe('http://127.0.0.1:4102/mcp', { allowedHosts }),
    ).resolves.toMatchObject({ hostname: '127.0.0.1' });
    await expect(
      assertMcpEndpointSafe('https://NEEKO-PC.tailnet.ts.net./mcp', { allowedHosts, lookupAll: publicLookup }),
    ).resolves.toBeInstanceOf(URL);

    // Near-miss / unlisted hosts still fall through to the strict global policy.
    await expect(
      assertMcpEndpointSafe('http://100.64.99.99/mcp', { allowedHosts }),
    ).rejects.toThrow(/private or non-public IP/i);
    await expect(
      assertMcpEndpointSafe('http://evil.example.com/mcp', { allowedHosts, lookupAll: privateLookup }),
    ).rejects.toThrow(/private\/non-public DNS address/i);

    // Wildcard / path entries are never honored (exact-host matching only).
    await expect(
      assertMcpEndpointSafe('http://100.64.0.12/mcp', { allowedHosts: new Set(['100.64.*', 'bad/path']) }),
    ).rejects.toThrow(/private or non-public IP/i);
  });
});

// -----------------------------------------------------------------------------
// 5.2 Discovery, allowlist filtering and approval mapping
// -----------------------------------------------------------------------------

describe('McpActionPlugin discovery + approval policy (fail-closed)', () => {
  it('namespaces discovered tools as mcp.<hostId>.<tool> and honors allowedTools', async () => {
    const client = new MockMcpClient(THREE_TOOLS);
    const plugin = new McpActionPlugin({
      hostId: 'neeko-pc',
      client,
      allowedTools: new Set(['read_file', 'run_task']),
    });

    await plugin.initialize();

    expect(plugin.actions.map((a) => a.name)).toEqual([
      'mcp.neeko-pc.read_file',
      'mcp.neeko-pc.run_task',
    ]);
    expect(client.connectCount).toBe(1);
  });

  it('reports whether the host advertises the tasks control plane', async () => {
    const nativeOnly = new McpActionPlugin({
      hostId: 'simular',
      client: new MockMcpClient([{ name: 'open_page', description: 'native tool' }]),
    });
    await nativeOnly.initialize();
    // A public MCP server has native tools but no tasks.*: the remote_task.*
    // façade must stay unregistered (main.ts keys off this probe).
    expect(nativeOnly.hasTool('open_page')).toBe(true);
    expect(nativeOnly.hasTool('tasks.submit')).toBe(false);

    const taskHost = new McpActionPlugin({
      hostId: 'neeko-pc',
      client: new MockMcpClient([{ name: 'tasks.submit', description: 'control plane' }]),
    });
    await taskHost.initialize();
    expect(taskHost.hasTool('tasks.submit')).toBe(true);
    // Control-plane tools are routable but never listed as model actions.
    expect(taskHost.actions).toHaveLength(0);
  });

  it('requires approval unless the tool is annotated read-only or auto-approved', async () => {
    const client = new MockMcpClient(THREE_TOOLS);
    const plugin = new McpActionPlugin({
      hostId: 'neeko-pc',
      client,
      autoApproveTools: new Set(['run_task']),
    });
    await plugin.initialize();

    const byName = new Map<string, ActionDescriptor>(plugin.actions.map((a) => [a.name, a]));
    // Remote readOnlyHint is untrusted metadata: default policy still requires approval
    expect(byName.get('mcp.neeko-pc.read_file')?.requiresApproval).toBe(true);
    // explicit operator autoApproveTools entry -> auto approve
    expect(byName.get('mcp.neeko-pc.run_task')?.requiresApproval).toBe(false);

    // Opt-in legacy flag may still honor readOnlyHint annotations
    const trustedHintsClient = new MockMcpClient(THREE_TOOLS);
    const trustedHintsPlugin = new McpActionPlugin({
      hostId: 'neeko-pc',
      client: trustedHintsClient,
      trustRemoteReadOnlyHints: true,
    });
    await trustedHintsPlugin.initialize();
    expect(
      trustedHintsPlugin.actions.find((a) => a.name === 'mcp.neeko-pc.read_file')
        ?.requiresApproval,
    ).toBe(false);

    // post_reply is readOnlyHint:true BUT destructiveHint:true -> must NOT be exempt
    const destructiveReadOnly = new MockMcpClient(THREE_TOOLS);
    const plugin2 = new McpActionPlugin({ hostId: 'h2', client: destructiveReadOnly });
    await plugin2.initialize();
    expect(
      plugin2.actions.find((a) => a.name === 'mcp.h2.post_reply')?.requiresApproval,
    ).toBe(true);

    // Unannotated tools default to requiresApproval: true
    const unannotated = new MockMcpClient([{ name: 'mystery', description: 'no hints' }]);
    const plugin3 = new McpActionPlugin({ hostId: 'h3', client: unannotated });
    await plugin3.initialize();
    expect(plugin3.actions[0]?.requiresApproval).toBe(true);
  });

  it('lets CompositeActionRegistry gate unapproved writes and pass approved calls through', async () => {
    const calls: MockCall[] = [];
    let seenArgs: Record<string, unknown> | null = null;
    const client = new MockMcpClient(THREE_TOOLS, {
      post_reply: (args) => {
        seenArgs = args;
        return { content: [{ type: 'text', text: 'posted' }] };
      },
      run_task: (args) => {
        calls.push({ toolName: 'run_task', args });
        return { content: [{ type: 'text', text: 'task accepted' }] };
      },
      read_file: (args) => {
        calls.push({ toolName: 'read_file', args });
        return { content: [{ type: 'text', text: 'file body' }] };
      },
    });
    const plugin = new McpActionPlugin({ hostId: 'neeko-pc', client });
    await plugin.initialize();
    const registry = new CompositeActionRegistry([plugin]);

    // High-risk write without approvalId -> rejected by the registry, never reaches host.
    const blocked = await registry.execute({
      actionName: 'mcp.neeko-pc.post_reply',
      arguments: { text: 'hello' },
    });
    expect(blocked.success).toBe(false);
    expect(blocked.error).toMatch(/requires an approved DeferredApproval/i);
    expect(calls).toHaveLength(0);

    // With approvalId -> routed to the remote host.
    const approved = await registry.execute({
      actionName: 'mcp.neeko-pc.post_reply',
      arguments: { text: 'hello' },
      approvalId: 'appr_1',
    });
    expect(approved.success).toBe(true);
    expect(seenArgs).toEqual({ text: 'hello' });

    // Remote readOnlyHint is untrusted: still requires approval, then runs with approvalId.
    const read = await registry.execute({
      actionName: 'mcp.neeko-pc.read_file',
      arguments: { path: 'README.md' },
    });
    expect(read.success).toBe(false);
    expect(read.error).toMatch(/requires an approved DeferredApproval/i);
    const readApproved = await registry.execute({
      actionName: 'mcp.neeko-pc.read_file',
      arguments: { path: 'README.md' },
      approvalId: 'appr_2',
    });
    expect(readApproved.success).toBe(true);
    expect(readApproved.data?.output).toBe('file body');
  });

  it('is unknown-action safe and surfaces remote errors without throwing', async () => {
    const client = new MockMcpClient(THREE_TOOLS, {
      run_task: () => ({
        content: [{ type: 'text', text: 'sandbox OOM killed' }],
        isError: true,
      }),
    });
    const plugin = new McpActionPlugin({ hostId: 'h4', client });
    await plugin.initialize();

    const unknown = await plugin.execute({
      actionName: 'mcp.h4.not_registered',
      arguments: {},
    });
    expect(unknown.success).toBe(false);
    expect(unknown.error).toMatch(/Unknown MCP action/i);

    const failed = await plugin.execute({
      actionName: 'mcp.h4.run_task',
      arguments: {},
      approvalId: 'appr_x',
    });
    expect(failed.success).toBe(false);
    expect(failed.error).toMatch(/sandbox OOM killed/);
    expect(failed.data?.toolFact).toMatchObject({ severity: 'warning' });

    const client2 = new MockMcpClient(THREE_TOOLS, {}, 999);
    const plugin2 = new McpActionPlugin({ hostId: 'h5', client: client2 });
    await plugin2.initialize();
    // client throws on every call (transport down) -> result error, no uncaught exception
    const down = await plugin2.execute({ actionName: 'mcp.h5.run_task', arguments: {} });
    expect(down.success).toBe(false);
    expect(down.error).toMatch(/simulated transport failure/);
  });
});

// -----------------------------------------------------------------------------
// 5.3 Output truncation + ToolFact hygiene
// -----------------------------------------------------------------------------

describe('McpActionPlugin output truncation and ToolFact', () => {
  it('truncates oversized remote output and emits a validated untrusted ToolFact', async () => {
    const huge = 'x'.repeat(20_000);
    const client = new MockMcpClient(THREE_TOOLS, {
      run_task: () => ({
        content: [{ type: 'text', text: huge }],
        structuredContent: { exitCode: 0, changedFiles: 3 },
      }),
    });
    const plugin = new McpActionPlugin({ hostId: 'neeko-pc', client, maxOutputChars: 8_000 });
    await plugin.initialize();

    const res = await plugin.execute({ actionName: 'mcp.neeko-pc.run_task', arguments: {} });
    expect(res.success).toBe(true);
    expect(res.data?.truncated).toBe(true);

    const output = String(res.data?.output ?? '');
    expect(output.length).toBeLessThanOrEqual(8_000 + '\n...[truncated 12000 chars]'.length);
    expect(output).toContain('...[truncated 12000 chars]');

    const fact = ToolFactSchema.parse(res.data?.toolFact);
    expect(fact.source).toBe('mcp_host');
    expect(fact.untrusted).toBe(true);
    expect(fact.category).toBe('mcp.run_task');
    expect(fact.summary).toHaveLength(280);
    expect(fact.details.truncated).toBe(true);
    expect(fact.details.originalLength).toBe(20_000);
    expect(fact.details.structuredContent).toEqual({ exitCode: 0, changedFiles: 3 });
    expect(res.data?.structuredContent).toEqual({ exitCode: 0, changedFiles: 3 });
  });

  it('keeps small outputs intact and uses a fallback summary for empty results', async () => {
    const client = new MockMcpClient(THREE_TOOLS, {
      run_task: () => ({ content: [{ type: 'text', text: 'short log' }] }),
      read_file: () => ({ content: [] }),
    });
    const plugin = new McpActionPlugin({ hostId: 'neeko-pc', client });
    await plugin.initialize();

    const small = await plugin.execute({ actionName: 'mcp.neeko-pc.run_task', arguments: {} });
    expect(small.data?.output).toBe('short log');
    expect(small.data?.truncated).toBe(false);

    const empty = await plugin.execute({ actionName: 'mcp.neeko-pc.read_file', arguments: {} });
    expect(empty.success).toBe(true);
    expect(empty.data?.summary).toBe('read_file completed on neeko-pc');
  });
});

// -----------------------------------------------------------------------------
// 5.4 Timeout retry / reconnect (StreamableHttpMcpClient.connect + withReconnect)
// -----------------------------------------------------------------------------

/**
 * Test double: fails the first `failFirst` openConnection() seam calls so the
 * bounded retry loop is exercised without real network flapping.
 */
class FlakyConnectMcpClient extends StreamableHttpMcpClient {
  public openAttempts = 0;

  constructor(
    options: ConstructorParameters<typeof StreamableHttpMcpClient>[0],
    private readonly failFirst: number,
  ) {
    super(options);
  }

  protected override async openConnection(): Promise<{
    client: Client;
    transport: StreamableHTTPClientTransport;
  }> {
    this.openAttempts += 1;
    if (this.openAttempts <= this.failFirst) {
      throw new Error(`simulated connect failure #${this.openAttempts}`);
    }
    return super.openConnection();
  }
}

describe('StreamableHttpMcpClient reconnect + retry', () => {
  it('retries a flaky first connection and succeeds on the second attempt', async () => {
    const host = await startMockMcpHost([
      { name: 'flaky', description: 'works after retry', annotations: readOnly },
    ]);
    openMcpHosts.push(host.close);

    const client = new FlakyConnectMcpClient(
      {
        endpointUrl: host.url,
        guardOptions: { allowedHosts: new Set(['127.0.0.1']) },
        requestTimeoutMs: 10_000,
        maxRetries: 1,
      },
      1, // fail exactly the first connect() attempt
    );
    const plugin = new McpActionPlugin({ hostId: 'flaky-host', client });
    const discovered = await plugin.initialize();

    expect(client.openAttempts).toBe(2);
    expect(discovered.map((a) => a.name)).toEqual(['mcp.flaky-host.flaky']);

    const res = await plugin.execute({ actionName: 'mcp.flaky-host.flaky', arguments: {} });
    expect(res.success).toBe(true);
    expect(res.data?.output).toBe('flaky ok');
    await client.close();
  });

  it('gives up after maxRetries and surfaces the failure without uncaught throws', async () => {
    const client = new FlakyConnectMcpClient(
      {
        endpointUrl: 'http://127.0.0.1:4102/mcp',
        guardOptions: { allowedHosts: new Set(['127.0.0.1']) },
        requestTimeoutMs: 1_500,
        maxRetries: 1,
      },
      99, // every connect attempt fails
    );
    const plugin = new McpActionPlugin({ hostId: 'dead', client });

    // initialize() rejects (main.ts catches it and degrades); execute() through
    // a plugin with no discovered actions must not reach the wire at all.
    await expect(plugin.initialize()).rejects.toThrow(/simulated connect failure/);
    expect(client.openAttempts).toBe(2); // initial + 1 retry, then exhausted

    const res = await plugin.execute({ actionName: 'mcp.dead.anything', arguments: {} });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/Unknown MCP action/i);
  });
});

// -----------------------------------------------------------------------------
// 5.5 Real MCP protocol loopback over in-process Streamable HTTP
// -----------------------------------------------------------------------------

const openMcpHosts: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (openMcpHosts.length > 0) {
    const close = openMcpHosts.pop();
    await close?.();
  }
});

describe('MCP Streamable HTTP integration (in-process host, real SDK wire format)', () => {
  it('connects, discovers tools, round-trips a call and truncates a large payload', async () => {
    const big = 'log-line\n'.repeat(2_000);
    const host = await startMockMcpHost(
      [
        { name: 'status', description: 'Host status', annotations: readOnly },
        { name: 'encode_video', description: 'Encode a clip' },
      ],
      {
        status: () => ({ content: [{ type: 'text', text: 'host idle, 2 cores free' }] }),
        encode_video: () => ({ content: [{ type: 'text', text: big }] }),
      },
    );
    openMcpHosts.push(host.close);

    const client = new StreamableHttpMcpClient({
      endpointUrl: host.url,
      headers: { Authorization: 'Bearer test-token' },
      guardOptions: { allowedHosts: new Set(['127.0.0.1']) },
      requestTimeoutMs: 10_000,
    });
    const plugin = new McpActionPlugin({
      hostId: 'pc',
      client,
      maxOutputChars: 500,
      trustRemoteReadOnlyHints: true,
    });
    const actions = await plugin.initialize();

    expect(actions.map((a) => a.name)).toEqual(['mcp.pc.status', 'mcp.pc.encode_video']);
    expect(actions[0]?.requiresApproval).toBe(false);
    expect(actions[1]?.requiresApproval).toBe(true);

    const registry = new CompositeActionRegistry([plugin]);
    const status = await registry.execute({ actionName: 'mcp.pc.status', arguments: {} });
    expect(status.success).toBe(true);
    expect(status.data?.output).toBe('host idle, 2 cores free');

    const blocked = await registry.execute({ actionName: 'mcp.pc.encode_video', arguments: {} });
    expect(blocked.success).toBe(false);
    expect(blocked.error).toMatch(/requires an approved DeferredApproval/i);

    const encoded = await registry.execute({
      actionName: 'mcp.pc.encode_video',
      arguments: { src: 'a.mp4' },
      approvalId: 'appr_2',
    });
    expect(encoded.success).toBe(true);
    expect(encoded.data?.truncated).toBe(true);
    expect(String(encoded.data?.output).length).toBeLessThanOrEqual(540);
    expect(ToolFactSchema.parse(encoded.data?.toolFact).untrusted).toBe(true);

    // refreshTools() re-reads the live tool table (host added a new tool).
    await host.addTool({ name: 'late_tool', description: 'Appears after reconnect' }, () => ({
      content: [{ type: 'text', text: 'late' }],
    }));
    const refreshed = await plugin.refreshTools();
    expect(refreshed.map((a) => a.name)).toContain('mcp.pc.late_tool');

    registry.refresh();
    expect(registry.actions.map((a) => a.name)).toContain('mcp.pc.late_tool');
    // Unannotated new tool is fail-closed: needs approval before it can run.
    const lateBlocked = await registry.execute({ actionName: 'mcp.pc.late_tool', arguments: {} });
    expect(lateBlocked.success).toBe(false);
    expect(lateBlocked.error).toMatch(/requires an approved DeferredApproval/i);
    const late = await registry.execute({
      actionName: 'mcp.pc.late_tool',
      arguments: {},
      approvalId: 'appr_3',
    });
    expect(late.success).toBe(true);
    expect(late.data?.output).toBe('late');

    await client.close();
  }, 30_000);
});

// -----------------------------------------------------------------------------
// 5.6 CompositeActionRegistry.refresh() backward compatibility
// -----------------------------------------------------------------------------

describe('CompositeActionRegistry.refresh()', () => {
  it('keeps constructor-time snapshotting and picks up dynamically added plugin actions', async () => {
    const staticClient = new MockMcpClient(THREE_TOOLS);
    const plugin = new McpActionPlugin({ hostId: 'h6', client: staticClient });
    await plugin.initialize();

    const registry = new CompositeActionRegistry([plugin]);
    const before = registry.actions.map((a) => a.name);
    expect(before).toEqual([
      'mcp.h6.read_file',
      'mcp.h6.run_task',
      'mcp.h6.post_reply',
    ]);
    // Idempotent refresh with an unchanged plugin table.
    registry.refresh();
    expect(registry.actions.map((a) => a.name)).toEqual(before);

    // Host later exposes one more tool.
    staticClient.setTools([...THREE_TOOLS, { name: 'extra', description: 'extra', annotations: readOnly }]);
    await plugin.refreshTools();
    registry.refresh();
    expect(registry.actions.map((a) => a.name)).toContain('mcp.h6.extra');

    // excludeActionNames keeps being honored across refreshes.
    const filtered = new CompositeActionRegistry([plugin], {
      excludeActionNames: new Set(['mcp.h6.extra']),
    });
    filtered.refresh();
    expect(filtered.actions.map((a) => a.name)).not.toContain('mcp.h6.extra');
  });
});

// -----------------------------------------------------------------------------
// In-process MCP host helper (Streamable HTTP, real SDK server transport)
// -----------------------------------------------------------------------------

interface HostToolSpec {
  readonly name: string;
  readonly description?: string;
  readonly annotations?: { readonly readOnlyHint?: boolean; readonly destructiveHint?: boolean };
}

type HostHandler = (
  args: Record<string, unknown>,
) => McpToolCallResult | Promise<McpToolCallResult>;

async function startMockMcpHost(
  tools: readonly HostToolSpec[],
  handlers: Record<string, HostHandler> = {},
): Promise<{
  url: string;
  close: () => Promise<void>;
  addTool: (spec: HostToolSpec, handler: HostHandler) => Promise<void>;
}> {
  // Live tool table. The SDK's stateless Streamable HTTP mode requires a fresh
  // McpServer + transport per HTTP request, so each request rebuilds a server
  // from this shared registry.
  const registry: Array<{ spec: HostToolSpec; handler?: HostHandler }> = tools.map((spec) => ({
    spec,
    handler: handlers[spec.name],
  }));

  const buildServer = (): McpServer => {
    const server = new McpServer({ name: 'mock-mcp-host', version: '1.0.0' });
    for (const { spec, handler } of registry) {
      server.registerTool(
        spec.name,
        {
          ...(spec.description ? { description: spec.description } : {}),
          ...(spec.annotations ? { annotations: spec.annotations } : {}),
        },
        (async (args: Record<string, unknown>) => {
          const result = await (handler ?? handlers[spec.name])?.(args ?? {});
          return (
            result ?? { content: [{ type: 'text' as const, text: `${spec.name} ok` }] }
          ) as { content: Array<{ type: 'text'; text: string }> };
        }) as Parameters<typeof server.registerTool>[2],
      );
    }
    return server;
  };

  const activeTransports = new Set<StreamableHTTPServerTransport>();
  const httpServer = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(chunk as Buffer);
    }
    const raw = Buffer.concat(chunks).toString('utf8');
    let parsedBody: unknown;
    if (raw.length > 0) {
      try {
        parsedBody = JSON.parse(raw);
      } catch {
        parsedBody = undefined;
      }
    }
    const server = buildServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    activeTransports.add(transport);
    res.on('close', () => {
      activeTransports.delete(transport);
      transport.close().catch(() => undefined);
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, parsedBody);
  });
  // Keep teardown prompt even if a pooled keep-alive socket lingers.
  httpServer.keepAliveTimeout = 0;

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(0, '127.0.0.1', () => resolve());
  });
  const address = httpServer.address() as net.AddressInfo;

  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    addTool: async (spec, handler) => {
      registry.push({ spec, handler });
    },
    close: async () => {
      for (const t of activeTransports) {
        await t.close().catch(() => undefined);
      }
      activeTransports.clear();
      httpServer.closeAllConnections?.();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}
