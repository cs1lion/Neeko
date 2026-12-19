import { createHash } from 'node:crypto';
import type { RemoteTask, RemoteTaskArtifactRef } from '@neeko/protocol';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  assertMcpEndpointSafe,
  type McpEndpointGuardOptions,
} from './mcp-endpoint-guard.js';

/**
 * Thin injectable MCP RPC client (issue #27): the official SDK's Streamable
 * HTTP transport with header auth, per-request timeouts and bounded
 * reconnect-retry, abstracted behind `McpRpcClient` so unit tests can inject a
 * mock server/client without any network I/O.
 */

export interface McpRemoteToolDefinition {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: Record<string, unknown>;
  readonly annotations?: {
    readonly readOnlyHint?: boolean;
    readonly destructiveHint?: boolean;
  };
}

export interface McpToolCallContentBlock {
  readonly type: string;
  readonly text?: string;
  readonly [key: string]: unknown;
}

export interface McpToolCallResult {
  readonly content: readonly McpToolCallContentBlock[];
  readonly isError?: boolean;
  readonly structuredContent?: Record<string, unknown>;
}

export interface McpRpcClient {
  connect(): Promise<void>;
  close(): Promise<void>;
  listTools(): Promise<readonly McpRemoteToolDefinition[]>;
  callTool(
    name: string,
    args: Record<string, unknown>,
    options?: { readonly timeoutMs?: number; readonly traceparent?: string },
  ): Promise<McpToolCallResult>;
}

export interface StreamableHttpMcpClientOptions {
  readonly endpointUrl: string;
  readonly headers?: Record<string, string>;
  readonly clientName?: string;
  readonly clientVersion?: string;
  readonly requestTimeoutMs?: number;
  readonly maxRetries?: number;
  readonly guardOptions?: McpEndpointGuardOptions;
}

export class StreamableHttpMcpClient implements McpRpcClient {
  private client: Client | null = null;
  private transport: StreamableHTTPClientTransport | null = null;
  private readonly requestTimeoutMs: number;
  private readonly maxRetries: number;

  constructor(private readonly options: StreamableHttpMcpClientOptions) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
    this.maxRetries = options.maxRetries ?? 1;
  }

  public async downloadCompletedArtifact(
    task: RemoteTask | null,
    hostId: string,
    file: string,
  ): Promise<Buffer | null> {
    if (!task || task.hostId !== hostId || task.domain !== 'coding' || task.status !== 'completed') {
      return null;
    }
    const ref = task.artifactRefs.find((item) => item.uri.startsWith(`/artifacts/${task.jobId}/${file}#`));
    return ref ? this.downloadArtifact(task.jobId, ref) : null;
  }

  /** Resolve only the two job-scoped paths on the operator's MCP origin. */
  public async downloadArtifact(jobId: string, ref: RemoteTaskArtifactRef): Promise<Buffer> {
    const match = /^\/artifacts\/(job_\d+_[a-f0-9]{8})\/(changes\.patch|verification\.json)#sha256=([a-f0-9]{64})$/.exec(ref.uri);
    if (!match || match[1] !== jobId || ref.kind !== (match[2] === 'changes.patch' ? 'diff' : 'file')) {
      throw new Error('invalid_artifact_reference');
    }
    const endpoint = await assertMcpEndpointSafe(this.options.endpointUrl, this.options.guardOptions);
    const response = await fetch(new URL(ref.uri, endpoint), {
      headers: this.options.headers,
      redirect: 'error',
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
    const size = Number(response.headers.get('content-length'));
    if (!response.ok || !Number.isSafeInteger(size) || size < 1 || size > 2 * 1024 * 1024 || !response.body) {
      await response.body?.cancel();
      throw new Error('artifact_unavailable');
    }
    const bytes = Buffer.alloc(size);
    let offset = 0;
    const reader = response.body.getReader();
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        if (offset + next.value.length > size) {
          await reader.cancel();
          throw new Error('artifact_size_mismatch');
        }
        bytes.set(next.value, offset);
        offset += next.value.length;
      }
    } finally {
      reader.releaseLock();
    }
    if (offset !== size || createHash('sha256').update(bytes).digest('hex') !== match[3]) {
      throw new Error('artifact_digest_mismatch');
    }
    return bytes;
  }

  public async connect(): Promise<void> {
    if (this.client) return;
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      try {
        const { client, transport } = await this.openConnection();
        this.transport = transport;
        this.client = client;
        return;
      } catch (err) {
        lastError = err;
        await this.close().catch(() => undefined);
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  /**
   * Seam for tests: builds and wires the SDK client + transport. Failures here
   * exercise `withReconnect`'s retry path without touching the network.
   */
  protected async openConnection(): Promise<{
    client: Client;
    transport: StreamableHTTPClientTransport;
  }> {
    const safeUrl = await assertMcpEndpointSafe(
      this.options.endpointUrl,
      this.options.guardOptions,
    );
    const transport = new StreamableHTTPClientTransport(safeUrl, {
      requestInit: this.options.headers ? { headers: this.options.headers } : undefined,
    });
    const client = new Client(
      {
        name: this.options.clientName ?? 'neeko-brain',
        version: this.options.clientVersion ?? '0.1.0',
      },
      { capabilities: {} },
    );
    await client.connect(transport);
    return { client, transport };
  }

  public async close(): Promise<void> {
    const client = this.client;
    const transport = this.transport;
    this.client = null;
    this.transport = null;
    await client?.close().catch(() => undefined);
    await transport?.close().catch(() => undefined);
  }

  public async listTools(): Promise<readonly McpRemoteToolDefinition[]> {
    return this.withReconnect(async (client) => {
      const res = await client.listTools(undefined, { timeout: this.requestTimeoutMs });
      return res.tools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: (t.inputSchema as Record<string, unknown> | undefined) ?? {
          type: 'object',
          properties: {},
        },
        annotations: t.annotations
          ? {
              readOnlyHint: t.annotations.readOnlyHint,
              destructiveHint: t.annotations.destructiveHint,
            }
          : undefined,
      }));
    });
  }

  public async callTool(
    name: string,
    args: Record<string, unknown>,
    options?: { readonly timeoutMs?: number; readonly traceparent?: string },
  ): Promise<McpToolCallResult> {
    const timeout = options?.timeoutMs ?? this.requestTimeoutMs;
    return this.withReconnect(async (client) => {
      const res = await client.callTool(
        {
          name,
          arguments: args,
          ...(options?.traceparent
            ? { _meta: { traceparent: options.traceparent } }
            : {}),
        },
        undefined,
        { timeout },
      );
      return {
        content: Array.isArray(res.content)
          ? (res.content as readonly McpToolCallContentBlock[])
          : [],
        isError: Boolean(res.isError),
        structuredContent:
          res.structuredContent && typeof res.structuredContent === 'object'
            ? (res.structuredContent as Record<string, unknown>)
            : undefined,
      };
    });
  }

  private async withReconnect<T>(fn: (client: Client) => Promise<T>): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      try {
        if (!this.client) {
          await this.connect();
        }
        const client = this.client;
        if (!client) {
          throw new Error('MCP client failed to initialize after connect()');
        }
        return await fn(client);
      } catch (err) {
        lastError = err;
        await this.close();
        if (attempt >= this.maxRetries) break;
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
}
