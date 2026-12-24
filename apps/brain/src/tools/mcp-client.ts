import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import type { RemoteTask, RemoteTaskArtifactRef } from '@neeko/protocol';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  assertMcpEndpointSafe,
  createPinnedMcpFetch,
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

export type McpHeadersProvider = () =>
  | Promise<Record<string, string>>
  | Record<string, string>;

export interface FileBackedTokenProviderOptions {
  readonly filePath: string;
  /** Header to populate (default `'Authorization'`). */
  readonly headerName?: string;
  /** Prefix placed before the token value (default `'Bearer '`). */
  readonly tokenPrefix?: string;
  /**
   * Fail closed unless POSIX file permissions restrict group/other access
   * (`(mode & 0o077) === 0`, e.g. `0600` or `0400`). Defaults to `true` on
   * non-Windows platforms and `false` on Windows.
   */
  readonly enforcePosixMode0600?: boolean;
  /**
   * Optional refresh hook invoked when a JSON token's expiry is within
   * `refreshSkewMs` of `nowMs()`. May return the refreshed bearer token or
   * update `filePath` on disk.
   */
  readonly onRefresh?: () => Promise<string | void>;
  readonly refreshSkewMs?: number;
  readonly nowMs?: () => number;
  /** Injectable filesystem seam for deterministic unit testing. */
  readonly fsOps?: {
    readonly stat: (
      p: string,
    ) => Promise<{ readonly mode: number; readonly mtimeMs: number; readonly size: number }>;
    readonly readFile: (p: string, encoding: 'utf8') => Promise<string>;
  };
}

interface ParsedTokenFile {
  readonly token: string;
  readonly expiresAtMs: number | null;
}

function parseTokenExpiryMs(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    // Support both Unix seconds (< 1e12) and Unix milliseconds.
    return raw < 1_000_000_000_000 ? Math.floor(raw * 1000) : Math.floor(raw);
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      return parseTokenExpiryMs(Number(trimmed));
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function parseTokenFileContent(raw: string): ParsedTokenFile {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error('oauth_token_file_empty');
  }
  if (trimmed.startsWith('{')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error('oauth_token_file_invalid_json');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('oauth_token_file_invalid_format');
    }
    const obj = parsed as Record<string, unknown>;
    const rawToken = obj['accessToken'] ?? obj['access_token'] ?? obj['token'];
    if (typeof rawToken !== 'string' || rawToken.trim().length === 0) {
      throw new Error('oauth_token_file_missing_token');
    }
    const expiresAtMs = parseTokenExpiryMs(obj['expiresAt'] ?? obj['expires_at']);
    return { token: rawToken.trim(), expiresAtMs };
  }
  return { token: trimmed, expiresAtMs: null };
}

/**
 * 0600 file-backed refreshable bearer header provider (Slice M-3 Simular Box).
 * Reads fresh tokens whenever the file mtime/size changes on disk, validates
 * owner-only permissions on POSIX, and never echoes secret tokens in errors.
 */
export function createFileBackedBearerHeaderProvider(
  options: FileBackedTokenProviderOptions,
): McpHeadersProvider {
  const headerName = options.headerName ?? 'Authorization';
  const tokenPrefix = options.tokenPrefix ?? 'Bearer ';
  const enforcePosixMode0600 = options.enforcePosixMode0600 ?? process.platform !== 'win32';
  const refreshSkewMs = Math.max(0, options.refreshSkewMs ?? 60_000);
  const nowMs = options.nowMs ?? (() => Date.now());
  const fsOps = options.fsOps ?? {
    stat: (p: string) => fs.stat(p),
    readFile: (p: string, encoding: 'utf8') => fs.readFile(p, encoding),
  };

  let cached: {
    mtimeMs: number;
    size: number;
    token: string;
    expiresAtMs: number | null;
  } | null = null;

  const loadFromDisk = async (): Promise<{
    mtimeMs: number;
    size: number;
    token: string;
    expiresAtMs: number | null;
  }> => {
    let st: { readonly mode: number; readonly mtimeMs: number; readonly size: number };
    try {
      st = await fsOps.stat(options.filePath);
    } catch {
      throw new Error('oauth_token_file_unreadable');
    }
    if (enforcePosixMode0600 && (st.mode & 0o077) !== 0) {
      throw new Error('oauth_token_file_insecure_permissions');
    }
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      return cached;
    }
    let content: string;
    try {
      content = await fsOps.readFile(options.filePath, 'utf8');
    } catch {
      throw new Error('oauth_token_file_unreadable');
    }
    const parsed = parseTokenFileContent(content);
    cached = {
      mtimeMs: st.mtimeMs,
      size: st.size,
      token: parsed.token,
      expiresAtMs: parsed.expiresAtMs,
    };
    return cached;
  };

  return async (): Promise<Record<string, string>> => {
    let entry = await loadFromDisk();
    const now = nowMs();
    if (entry.expiresAtMs !== null && now + refreshSkewMs >= entry.expiresAtMs) {
      if (options.onRefresh) {
        const refreshed = await options.onRefresh();
        if (typeof refreshed === 'string' && refreshed.trim().length > 0) {
          cached = {
            mtimeMs: entry.mtimeMs,
            size: entry.size,
            token: refreshed.trim(),
            expiresAtMs: null,
          };
          return { [headerName]: `${tokenPrefix}${cached.token}` };
        }
        // Invalidate cache and re-read file written by onRefresh().
        cached = null;
        entry = await loadFromDisk();
      }
      if (entry.expiresAtMs !== null && nowMs() >= entry.expiresAtMs) {
        throw new Error('oauth_token_expired');
      }
    }
    return { [headerName]: `${tokenPrefix}${entry.token}` };
  };
}

/**
 * Env-backed bearer header provider: keeps secrets out of JSON configs and
 * reads live values without storing raw tokens in config snapshots.
 */
export function createEnvBearerHeaderProvider(
  env: Readonly<Record<string, string | undefined>>,
  envVarName: string,
  headerName = 'Authorization',
  tokenPrefix = 'Bearer ',
): McpHeadersProvider {
  return (): Record<string, string> => {
    const token = env[envVarName]?.trim();
    if (!token) return {};
    return { [headerName]: `${tokenPrefix}${token}` };
  };
}

export interface StreamableHttpMcpClientOptions {
  readonly endpointUrl: string;
  readonly headers?: Record<string, string>;
  /**
   * Optional dynamic header resolver invoked before each HTTP request / artifact
   * download (Slice M-3: supports static personal keys or 0600 file-backed
   * refreshable OAuth tokens). Auth headers are never logged.
   */
  readonly getHeaders?: McpHeadersProvider;
  /** Optional fetch implementation seam for unit testing. */
  readonly fetchFn?: typeof fetch;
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
  private pinnedFetch: typeof fetch | null = null;

  constructor(private readonly options: StreamableHttpMcpClientOptions) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
    this.maxRetries = options.maxRetries ?? 1;
  }

  /**
   * Default transport fetch: validates each request/redirect hop and pins the
   * connection to that validated DNS record (no second lookup between
   * validation and connect). An injected `fetchFn` remains a test seam.
   */
  private getDefaultFetch(): typeof fetch {
    if (!this.pinnedFetch) {
      this.pinnedFetch = createPinnedMcpFetch({
        ...(this.options.guardOptions ?? {}),
        responseHeaderTimeoutMs: this.requestTimeoutMs,
      });
    }
    return this.pinnedFetch;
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

  private async resolveHeaders(): Promise<Record<string, string> | undefined> {
    const base = this.options.headers;
    const dynamic = this.options.getHeaders ? await this.options.getHeaders() : undefined;
    if (!base && !dynamic) return undefined;
    const merged: Record<string, string> = {};
    if (base) {
      for (const [k, v] of Object.entries(base)) {
        if (k.trim().length > 0 && v.length > 0) merged[k] = v;
      }
    }
    if (dynamic) {
      for (const [k, v] of Object.entries(dynamic)) {
        if (k.trim().length > 0 && v.length > 0) merged[k] = v;
      }
    }
    return Object.keys(merged).length > 0 ? merged : undefined;
  }

  /** Resolve only the two job-scoped paths on the operator's MCP origin. */
  public async downloadArtifact(jobId: string, ref: RemoteTaskArtifactRef): Promise<Buffer> {
    const match = /^\/artifacts\/(job_\d+_[a-f0-9]{8})\/(changes\.patch|verification\.json)#sha256=([a-f0-9]{64})$/.exec(ref.uri);
    if (!match || match[1] !== jobId || ref.kind !== (match[2] === 'changes.patch' ? 'diff' : 'file')) {
      throw new Error('invalid_artifact_reference');
    }
    const endpoint = await assertMcpEndpointSafe(this.options.endpointUrl, this.options.guardOptions);
    const resolvedHeaders = await this.resolveHeaders();
    const fetchImpl = this.options.fetchFn ?? this.getDefaultFetch();
    const response = await fetchImpl(new URL(ref.uri, endpoint), {
      headers: resolvedHeaders,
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
    const baseFetch = this.options.fetchFn ?? this.getDefaultFetch();
    const transportFetch = this.options.getHeaders
      ? async (url: string | URL, init?: RequestInit): Promise<Response> => {
          const mergedHeaders = new Headers(init?.headers);
          const dynamic = await this.resolveHeaders();
          if (dynamic) {
            for (const [key, value] of Object.entries(dynamic)) {
              mergedHeaders.set(key, value);
            }
          }
          return baseFetch(url, { ...init, headers: mergedHeaders });
        }
      : baseFetch;
    const transport = new StreamableHTTPClientTransport(safeUrl, {
      ...(!this.options.getHeaders && this.options.headers
        ? { requestInit: { headers: this.options.headers } }
        : {}),
      ...(transportFetch ? { fetch: transportFetch } : {}),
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
