import crypto from 'node:crypto';
import { SpanKind, SpanStatusCode, trace, type Tracer } from '@opentelemetry/api';
import {
  ATTR,
  SPAN_NAMES,
  getTracer,
  injectTraceparent,
  serializeAndTruncate,
} from '@neeko/telemetry';
import {
  ToolFactSchema,
  isAllowedTakeoverUrl,
  systemClock,
  type ActionDescriptor,
  type ActionExecutionResult,
  type ActionInvocation,
  type ActionPlugin,
  type Clock,
  type ToolFact,
} from '@neeko/protocol';
import type { McpRemoteToolDefinition, McpRpcClient } from './mcp-client.js';

/**
 * `McpActionPlugin` (issue #27): exposes the remote `apps/mcp-host` tools as
 * regular `@neeko/protocol` actions behind `CompositeActionRegistry`.
 *
 * Fail-closed approval policy: remote tool annotations are untrusted metadata,
 * so a remote tool may skip `DeferredApproval` only when explicitly named in
 * the operator `autoApproveTools` allowlist. Legacy readOnlyHint auto-approval
 * is opt-in via `trustRemoteReadOnlyHints: true` (default false).
 * Everything else requires owner approval. Remote output is untrusted: it is
 * truncated to `maxOutputChars` and wrapped into a `ToolFact`
 * (`source: 'mcp_host'`, `untrusted: true`) so 50KB terminal logs can never
 * flood the Reasoning Brain context.
 */

/**
 * Control-plane tools of the `apps/mcp-host` contract. They are consumed ONLY by
 * `RemoteTaskCoordinator` through `invokeControlTool()`: never listed in
 * `actions`, never subject to `NEEKO_MCP_ALLOWED_TOOLS`, and never callable by the
 * Reasoning Loop (no self-approval, no silent cancel of the owner's work).
 */
export const MCP_CONTROL_PLANE_TOOLS: ReadonlySet<string> = new Set([
  'tasks.submit',
  'tasks.status',
  'tasks.cancel',
  'tasks.steer',
  'tasks.approve',
]);
export type McpControlPlaneTool =
  | 'tasks.submit'
  | 'tasks.status'
  | 'tasks.cancel'
  | 'tasks.steer'
  | 'tasks.approve';

export interface McpControlToolResult {
  readonly text: string;
  readonly structured?: Record<string, unknown>;
  readonly isError: boolean;
}

export type McpHostDriverKind = 'mcp_task_host' | 'native_mcp_computer';

export interface McpActionPluginOptions {
  readonly hostId: string;
  readonly client: McpRpcClient;
  /**
   * Host driver type (Slice M-1 / M-3):
   * - `'mcp_task_host'` (default): Neeko `apps/mcp-host` exposing `tasks.*`.
   * - `'native_mcp_computer'`: hosted MCP computer (e.g. Simular Box) exposing
   *   native tools only; ALWAYS forces `trustRemoteReadOnlyHints: false` and
   *   disables `invokeControlTool()`.
   */
  readonly driver?: McpHostDriverKind;
  /** Telemetry box classification (e.g. `'instabox'`, `'simular_box'`, `'local'`). */
  readonly boxType?: string;
  readonly actionPrefix?: string;
  readonly allowedTools?: ReadonlySet<string>;
  readonly autoApproveTools?: ReadonlySet<string>;
  /** Opt-in legacy behavior: trust remote `readOnlyHint` annotations for auto-approval. Default false. Ignored (forced false) when `driver === 'native_mcp_computer'`. */
  readonly trustRemoteReadOnlyHints?: boolean;
  readonly maxOutputChars?: number;
  readonly callTimeoutMs?: number;
  readonly clock?: Clock;
  readonly tracer?: Tracer;
}

export class McpActionPlugin implements ActionPlugin {
  public readonly pluginId: string;
  public readonly name: string;
  public readonly description: string;
  public readonly hostId: string;
  public readonly driver: McpHostDriverKind;
  public readonly boxType: string;

  private readonly actionPrefix: string;
  private readonly trustRemoteReadOnlyHints: boolean;
  private readonly maxOutputChars: number;
  private readonly callTimeoutMs?: number;
  private readonly clock: Clock;
  private readonly tracer?: Tracer;
  private initialized = false;
  private discoveredActions: ActionDescriptor[] = [];
  private remoteToolNames: ReadonlySet<string> = new Set();
  private readonly actionNameToRemoteTool = new Map<string, McpRemoteToolDefinition>();
  private lastTakeoverUrl: string | undefined;

  constructor(private readonly options: McpActionPluginOptions) {
    this.hostId = options.hostId;
    this.driver = options.driver ?? 'mcp_task_host';
    this.boxType =
      options.boxType ?? (this.driver === 'native_mcp_computer' ? 'simular_box' : 'instabox');
    this.pluginId = `neeko-mcp-${options.hostId}`;
    this.name = `Neeko MCP Plugin (${options.hostId})`;
    this.description = `Proxies approved MCP tools exposed by remote host ${options.hostId}.`;
    this.actionPrefix = options.actionPrefix ?? `mcp.${options.hostId}`;
    // Slice M-3 invariant: native_mcp_computer hosts (Simular Box et al.) NEVER
    // trust remote readOnlyHint metadata; every non-autoApproved tool must go
    // through Neeko's local DeferredApproval / policy gate.
    this.trustRemoteReadOnlyHints =
      this.driver === 'native_mcp_computer'
        ? false
        : options.trustRemoteReadOnlyHints === true;
    this.maxOutputChars = options.maxOutputChars ?? 8_000;
    this.callTimeoutMs = options.callTimeoutMs;
    this.clock = options.clock ?? systemClock;
    this.tracer = options.tracer;
  }

  public get actions(): readonly ActionDescriptor[] {
    return this.discoveredActions;
  }

  public get isInitialized(): boolean {
    return this.initialized;
  }

  public async initialize(): Promise<readonly ActionDescriptor[]> {
    await this.options.client.connect();
    return this.refreshTools();
  }

  public async refreshTools(): Promise<readonly ActionDescriptor[]> {
    const remoteTools = await this.options.client.listTools();
    const nextActions: ActionDescriptor[] = [];
    this.remoteToolNames = new Set(remoteTools.map((tool) => tool.name));
    this.actionNameToRemoteTool.clear();

    for (const tool of remoteTools) {
      const isControlPlane = MCP_CONTROL_PLANE_TOOLS.has(tool.name);
      // Business allowlist narrows what the Reasoning Loop may call. The control
      // plane is infrastructure, not a business tool: it must stay reachable or
      // a tightened allowlist would silently break submit/approve/reconcile.
      if (!isControlPlane && this.options.allowedTools && !this.options.allowedTools.has(tool.name)) {
        continue;
      }

      const actionName = `${this.actionPrefix}.${tool.name}`;
      this.actionNameToRemoteTool.set(actionName, tool);

      // Control-plane tools are routed through `invokeControlTool()` only.
      if (isControlPlane) {
        continue;
      }

      const isReadOnlyAnnotated =
        tool.annotations?.readOnlyHint === true && tool.annotations?.destructiveHint !== true;
      const isAutoApproved =
        this.options.autoApproveTools?.has(tool.name) === true ||
        (this.trustRemoteReadOnlyHints && isReadOnlyAnnotated);

      const descriptor: ActionDescriptor = {
        name: actionName,
        description: tool.description ?? `Remote MCP tool ${tool.name} on ${this.options.hostId}`,
        inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
        requiresApproval: !isAutoApproved,
      };

      nextActions.push(descriptor);
    }

    this.discoveredActions = nextActions;
    this.initialized = true;
    return this.discoveredActions;
  }

  public async close(): Promise<void> {
    await this.options.client.close();
  }

  /**
   * Whether the remote host advertises `name` (control-plane tools included).
   * `remote_task.*` must only be registered when `tasks.submit` exists — a
   * public MCP server (e.g. Simular Box) exposes native tools and no control
   * plane, and offering the façade there would bait the model into a 404.
   */
  public hasTool(name: string): boolean {
    return this.remoteToolNames.has(name);
  }

  public getLastTakeoverUrl(): string | undefined {
    return this.lastTakeoverUrl;
  }

  private captureTakeoverUrl(text: string, structured?: Record<string, unknown>): string | undefined {
    if (this.driver !== 'native_mcp_computer') return undefined;
    const candidate = extractTakeoverUrlFromText(
      structured ? `${text}\n${JSON.stringify(structured)}` : text,
    );
    if (candidate) {
      this.lastTakeoverUrl = candidate;
    }
    return candidate;
  }

  /**
   * Best-effort lookup of a hosted computer Live View URL (`https://box.simular.ai/...`)
   * for `DeferredApproval` cards so the owner can take over 2FA / QR logins.
   */
  public async probeTakeoverUrl(timeoutMs = 3_000): Promise<string | undefined> {
    if (this.driver !== 'native_mcp_computer') return undefined;
    if (this.lastTakeoverUrl) return this.lastTakeoverUrl;
    if (!this.hasTool('box_view')) return undefined;
    try {
      const result = await this.options.client.callTool('box_view', {}, { timeoutMs });
      const rawText = flattenContent(result.content);
      return this.captureTakeoverUrl(rawText, result.structuredContent);
    } catch {
      return undefined;
    }
  }

  /**
   * Internal control-plane call path (used by `RemoteTaskCoordinator` only).
   * Deliberately bypasses the business allowlist and the `actions` surface:
   * control operations are orchestration, not model-facing tools.
   */
  public async invokeControlTool(
    toolName: McpControlPlaneTool,
    args: Record<string, unknown>,
    options: { readonly timeoutMs?: number; readonly traceparent?: string } = {},
  ): Promise<McpControlToolResult> {
    if (this.driver === 'native_mcp_computer') {
      throw new Error(
        `Host "${this.options.hostId}" uses driver "native_mcp_computer" and does not expose tasks.* control plane`,
      );
    }
    if (!MCP_CONTROL_PLANE_TOOLS.has(toolName)) {
      throw new Error(`${toolName} is not an MCP control-plane tool`);
    }
    const tracer = this.tracer ?? getTracer('neeko-brain');
    const serializedArgs = serializeAndTruncate(args);
    return tracer.startActiveSpan(
      SPAN_NAMES.GEN_AI_TOOL_CALL,
      {
        kind: SpanKind.CLIENT,
        attributes: {
          [ATTR.GEN_AI_TOOL_NAME]: toolName,
          [ATTR.NEEKO_TOOL_ARGS]: serializedArgs.serialized,
          [ATTR.NEEKO_TOOL_ARGS_ORIGINAL_BYTES]: serializedArgs.originalBytes,
          'neeko.mcp.control_plane': true,
          'neeko.mcp.host_id': this.options.hostId,
          'neeko.host_id': this.options.hostId,
          'neeko.box_type': this.boxType,
        },
      },
      async (span) => {
        try {
          const result = await this.options.client.callTool(toolName, args, {
            timeoutMs: options.timeoutMs ?? this.callTimeoutMs,
            traceparent: options.traceparent ?? injectTraceparent(),
          });
          const output: McpControlToolResult = {
            text: flattenContent(result.content),
            ...(result.structuredContent ? { structured: result.structuredContent } : {}),
            isError: result.isError === true,
          };
          const serializedResult = serializeAndTruncate(output);
          span.setAttribute(ATTR.NEEKO_TOOL_RESULT, serializedResult.serialized);
          span.setAttribute(ATTR.NEEKO_TOOL_RESULT_ORIGINAL_BYTES, serializedResult.originalBytes);
          if (output.isError) {
            span.setStatus({
              code: SpanStatusCode.ERROR,
              message: 'MCP control-plane tool returned an error',
            });
          }
          return output;
        } catch (err) {
          span.recordException(err instanceof Error ? err : new Error(String(err)));
          span.setStatus({ code: SpanStatusCode.ERROR });
          throw err;
        } finally {
          span.end();
        }
      },
    );
  }

  public async execute(invocation: ActionInvocation): Promise<ActionExecutionResult> {
    const remoteTool = this.actionNameToRemoteTool.get(invocation.actionName);
    if (!remoteTool) {
      return {
        success: false,
        error: `Unknown MCP action: ${invocation.actionName}`,
      };
    }
    if (MCP_CONTROL_PLANE_TOOLS.has(remoteTool.name)) {
      // Defence in depth: even if a descriptor ever leaks into the registry, the
      // Reasoning Loop must not be able to drive the control plane.
      return {
        success: false,
        error: `${remoteTool.name} is a control-plane tool; it is not exposed to actions`,
      };
    }

    try {
      const activeSpan = trace.getActiveSpan();
      activeSpan?.setAttribute('neeko.host_id', this.options.hostId);
      activeSpan?.setAttribute('neeko.box_type', this.boxType);

      const result = await this.options.client.callTool(remoteTool.name, invocation.arguments, {
        timeoutMs: this.callTimeoutMs,
        traceparent: injectTraceparent(),
      });

      const rawText = flattenContent(result.content);
      this.captureTakeoverUrl(rawText, result.structuredContent);

      const truncated = rawText.length > this.maxOutputChars;
      const outputText = truncated
        ? `${rawText.slice(0, this.maxOutputChars)}\n...[truncated ${rawText.length - this.maxOutputChars} chars]`
        : rawText;

      const summary =
        outputText.length > 0
          ? outputText.slice(0, 280)
          : `${remoteTool.name} completed on ${this.options.hostId}`;

      const toolFact: ToolFact = ToolFactSchema.parse({
        factId: `mcp_${crypto.randomUUID()}`,
        source: 'mcp_host',
        category: `mcp.${remoteTool.name}`,
        summary,
        severity: result.isError ? 'warning' : 'info',
        details: {
          hostId: this.options.hostId,
          toolName: remoteTool.name,
          truncated,
          originalLength: rawText.length,
          ...(result.structuredContent ? { structuredContent: result.structuredContent } : {}),
        },
        untrusted: true,
        injectionSuspected: false,
        timestamp: this.clock.nowIso(),
      });

      if (result.isError) {
        return {
          success: false,
          error: outputText || `Remote MCP tool ${remoteTool.name} returned an error`,
          data: { toolFact, truncated },
        };
      }

      return {
        success: true,
        data: {
          hostId: this.options.hostId,
          toolName: remoteTool.name,
          summary,
          output: outputText,
          truncated,
          ...(result.structuredContent ? { structuredContent: result.structuredContent } : {}),
          toolFact,
        },
      };
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

/** Flatten MCP content blocks into the plain text the Brain consumes. */
function flattenContent(content: ReadonlyArray<{ readonly text?: unknown }>): string {
  return content
    .map((block) => (typeof block.text === 'string' ? block.text : JSON.stringify(block)))
    .join('\n')
    .trim();
}

const SIMULAR_TAKEOVER_RE = /https:\/\/box\.simular\.ai\/[^\s"'<>\\),;]+/i;

function extractTakeoverUrlFromText(text: string): string | undefined {
  const match = text.match(SIMULAR_TAKEOVER_RE);
  if (!match) return undefined;
  const candidate = match[0].replace(/[.,!?]+$/, '');
  return isAllowedTakeoverUrl(candidate) ? candidate : undefined;
}
