import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  REMOTE_TASK_JOB_NOT_FOUND,
  RemoteTaskApproveInputSchema,
  RemoteTaskCancelInputSchema,
  RemoteTaskSteerInputSchema,
  RemoteTaskStatusInputSchema,
  RemoteTaskSubmitInputSchema,
  TraceparentSchema,
} from '@neeko/protocol';
import { z } from 'zod';
import { verifyHostBearer } from './auth.js';
import { DOWNLOAD_PATH, readDelivery } from './coding-artifacts.js';
import type { JobManager } from './job-manager.js';

/**
 * Stateless Streamable HTTP MCP server (Phase 4, issue #40).
 *
 * Critical SDK 1.32 constraint (verified during Phase 2 testing): a
 * stateless-mode StreamableHTTPServerTransport CANNOT be reused across HTTP
 * requests — every POST builds a fresh McpServer + transport pair bound to the
 * shared JobManager, then closes on response end.
 *
 * Approval policy mirrors Phase 2 McpActionPlugin's fail-closed default:
 * `tasks.status` is annotated `readOnlyHint: true` (Brain polls it without
 * approval); every other control tool is unannotated and therefore requires
 * DeferredApproval on the Brain side.
 */

interface ToolResultShape {
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  structuredContent: Record<string, unknown>;
}

function jsonResult(payload: unknown): ToolResultShape {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload as Record<string, unknown>,
  };
}

export function buildHostMcpServer(jobManager: JobManager): McpServer {
  const server = new McpServer({ name: 'neeko-mcp-host', version: '0.1.0' });

  server.registerTool(
    'tasks.submit',
    {
      title: 'Submit remote coding task',
      description:
        'Accept a long-horizon coding task and start it in the background. Returns immediately with a jobId (idempotent on requestId).',
      inputSchema: {
        requestId: z.string().min(1),
        toolName: z.string().min(1),
        domain: z.enum(['coding', 'browser', 'general']),
        arguments: z.record(z.string(), z.unknown()).optional(),
        callbackUrl: z.string().url().optional(),
        ttlMs: z.number().int().positive().optional(),
        attempt: z.number().int().positive().optional(),
        traceparent: TraceparentSchema.optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (raw: Record<string, unknown>, extra) => {
      const headerTraceparent = extra.requestInfo?.headers['traceparent'];
      const metaTraceparent = (
        extra._meta as Record<string, unknown> | undefined
      )?.['traceparent'];
      const traceparent = Array.isArray(headerTraceparent)
        ? headerTraceparent[0]
        : headerTraceparent ??
          (typeof metaTraceparent === 'string' ? metaTraceparent : undefined) ??
          (typeof raw.traceparent === 'string' ? raw.traceparent : undefined);
      const input = RemoteTaskSubmitInputSchema.parse({
        requestId: raw.requestId,
        toolName: raw.toolName,
        domain: raw.domain,
        arguments: raw.arguments ?? {},
        ...(typeof raw.callbackUrl === 'string' ? { callbackUrl: raw.callbackUrl } : {}),
        ...(typeof raw.ttlMs === 'number' ? { ttlMs: raw.ttlMs } : {}),
        ...(typeof raw.attempt === 'number' ? { attempt: raw.attempt } : {}),
        ...(traceparent ? { traceparent } : {}),
      });
      const accepted = jobManager.submit({
        requestId: input.requestId,
        toolName: input.toolName,
        domain: input.domain,
        arguments: input.arguments,
        callbackUrl: input.callbackUrl,
        ttlMs: input.ttlMs,
        traceparent: input.traceparent,
        attempt: input.attempt,
      });
      return jsonResult({
        jobId: accepted.jobId,
        requestId: accepted.requestId,
        status: accepted.status,
        acceptedAt: accepted.acceptedAt,
        attempt: accepted.attempt,
        checkpointSeq: accepted.checkpointSeq,
      });
    },
  );

  server.registerTool(
    'tasks.status',
    {
      title: 'Query remote task status',
      description: 'Read-only status snapshot of a remote task (fallback polling for lost callbacks).',
      inputSchema: { jobId: z.string().min(1) },
      annotations: { readOnlyHint: true, destructiveHint: false },
    },
    async (raw: Record<string, unknown>) => {
      const { jobId } = RemoteTaskStatusInputSchema.parse(raw);
      const job = await jobManager.getStatusWithWorkspace(jobId);
      if (!job) {
        return jsonResult({
          jobId,
          status: 'failed' as const,
          summary: '',
          artifactRefs: [],
          errorMessage: REMOTE_TASK_JOB_NOT_FOUND,
          updatedAt: new Date().toISOString(),
        });
      }
      return jsonResult({
        jobId: job.jobId,
        status: job.status,
        summary: job.summary,
        artifactRefs: job.artifactRefs,
        costUsdMicros: job.costUsdMicros,
        inputTokens: job.inputTokens,
        outputTokens: job.outputTokens,
        errorMessage: job.errorMessage,
        // Recovery channel: if the signed `need_approval` webhook was lost, the
        // Brain rebuilds the approval from this snapshot and still needs the
        // host-side id to make `tasks.approve` succeed.
        ...(job.status === 'waiting_approval' && job.approvalId
          ? { approvalId: job.approvalId }
          : {}),
        ...(typeof job.workspaceDir === 'string' ? { workspaceDir: job.workspaceDir } : {}),
        ...(typeof job.worktreeBranch === 'string'
          ? { worktreeBranch: job.worktreeBranch }
          : {}),
        ...(job.gitReceipt ? { gitReceipt: job.gitReceipt } : {}),
        ...(job.verificationReceipt ? { verificationReceipt: job.verificationReceipt } : {}),
        ...(job.attempt !== undefined ? { attempt: job.attempt } : {}),
        ...(job.checkpointSeq !== undefined ? { checkpointSeq: job.checkpointSeq } : {}),
        updatedAt: job.updatedAt,
      });
    },
  );

  server.registerTool(
    'tasks.cancel',
    {
      title: 'Cancel a remote task',
      description: 'Abort a running/queued task and its process tree; settles it to cancelled.',
      inputSchema: { jobId: z.string().min(1), reason: z.string().optional() },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (raw: Record<string, unknown>) => {
      const input = RemoteTaskCancelInputSchema.parse(raw);
      return jsonResult(await jobManager.cancel(input.jobId, input.reason));
    },
  );

  server.registerTool(
    'tasks.steer',
    {
      title: 'Steer a running task',
      description: 'Inject a course-correction instruction into a running or queued task.',
      inputSchema: { jobId: z.string().min(1), instruction: z.string().min(1) },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (raw: Record<string, unknown>) => {
      const input = RemoteTaskSteerInputSchema.parse(raw);
      return jsonResult(await jobManager.steer(input.jobId, input.instruction));
    },
  );

  server.registerTool(
    'tasks.approve',
    {
      title: 'Forward an approval decision',
      description: 'Resolve a parked need_approval wait: approved resumes the task, rejected cancels it.',
      inputSchema: {
        jobId: z.string().min(1),
        approvalId: z.string().min(1),
        decision: z.enum(['approved', 'rejected']),
        note: z.string().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (raw: Record<string, unknown>) => {
      const input = RemoteTaskApproveInputSchema.parse(raw);
      return jsonResult(
        jobManager.approve(input.jobId, input.approvalId, input.decision, input.note),
      );
    },
  );

  return server;
}

export interface HostHttpServerOptions {
  readonly jobManager: JobManager;
  readonly workspaceDir?: string;
  readonly host?: string;
  readonly port?: number;
  readonly path?: string;
  readonly authToken?: string;
  readonly allowUnauthenticated?: boolean;
  readonly maxBodyBytes?: number;
}

export interface RunningHostServer {
  readonly url: string;
  readonly port: number;
  close(): Promise<void>;
}

async function readRawBody(req: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error('payload_too_large');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

/**
 * Boot the HTTP layer: POST <path> runs the stateless MCP transport; GET
 * /health is an unauthenticated liveness probe (no task data).
 */
export async function startHostHttpServer(
  options: HostHttpServerOptions,
): Promise<RunningHostServer> {
  const mcpPath = options.path ?? '/mcp';
  const maxBodyBytes = options.maxBodyBytes ?? 1024 * 1024;
  const activeTransports = new Set<StreamableHTTPServerTransport>();

  const httpServer = http.createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);

      if (req.method === 'GET' && url.pathname === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, service: 'neeko-mcp-host' }));
        return;
      }

      const download = req.method === 'GET' ? DOWNLOAD_PATH.exec(url.pathname) : null;
      if (!download && (req.method !== 'POST' || url.pathname !== mcpPath)) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'not_found' }));
        return;
      }

      if (
        !verifyHostBearer(req.headers.authorization, {
          authToken: options.authToken,
          allowUnauthenticated: !download && options.allowUnauthenticated,
        })
      ) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }

      if (download) {
        const [, id, file] = download;
        const job = options.jobManager.getStatus(id!);
        const bytes = options.workspaceDir && job?.domain === 'coding' && job.status === 'completed'
          ? await readDelivery(options.workspaceDir, id!, file!, job.artifactRefs).catch(() => null)
          : null;
        if (!bytes) {
          res.writeHead(404).end();
          return;
        }
        res.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-length': bytes.length,
          'content-disposition': `attachment; filename="${file}"`,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        });
        res.end(bytes);
        return;
      }

      let rawBody: Buffer;
      try {
        rawBody = await readRawBody(req, maxBodyBytes);
      } catch (err) {
        const tooLarge = err instanceof Error && err.message === 'payload_too_large';
        res.writeHead(tooLarge ? 413 : 400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: tooLarge ? 'payload_too_large' : 'bad_request' }));
        return;
      }
      let parsedBody: unknown;
      if (rawBody.length > 0) {
        try {
          parsedBody = JSON.parse(rawBody.toString('utf8'));
        } catch {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'invalid_json' }));
          return;
        }
      }

      // Stateless: fresh McpServer + transport per request (SDK 1.32 rule).
      const server = buildHostMcpServer(options.jobManager);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      activeTransports.add(transport);
      res.on('close', () => {
        activeTransports.delete(transport);
        transport.close().catch(() => undefined);
      });
      try {
        await server.connect(transport);
        await transport.handleRequest(req, res, parsedBody);
      } catch {
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'internal' }));
        }
      }
    })().catch(() => {
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'internal' }));
      }
    });
  });
  httpServer.keepAliveTimeout = 5_000;

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(options.port ?? 4200, options.host ?? '127.0.0.1', () => resolve());
  });
  const address = httpServer.address() as AddressInfo;

  return {
    url: `http://${address.address}:${address.port}${mcpPath}`,
    port: address.port,
    close: async () => {
      for (const transport of activeTransports) {
        await transport.close().catch(() => undefined);
      }
      activeTransports.clear();
      httpServer.closeAllConnections?.();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}

/**
 * Convenience client factory used by tests and local smoke runs (reuses the
 * Phase 2 client stack against the local host endpoint).
 */
export async function connectHostMcpClient(
  url: string,
  authToken?: string,
): Promise<{ client: Client; close: () => Promise<void> }> {
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: authToken ? { headers: { Authorization: `Bearer ${authToken}` } } : undefined,
  });
  const client = new Client({ name: 'neeko-host-tester', version: '0.1.0' }, { capabilities: {} });
  await client.connect(transport);
  return {
    client,
    close: async () => {
      await client.close().catch(() => undefined);
      await transport.close().catch(() => undefined);
    },
  };
}
