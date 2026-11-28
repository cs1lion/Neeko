import crypto from 'node:crypto';
import {
  ToolFactSchema,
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
 * Fail-closed approval policy: a remote tool may skip `DeferredApproval` only
 * when it is explicitly annotated read-only (`readOnlyHint === true` and not
 * `destructiveHint`) or named in the operator `autoApproveTools` allowlist.
 * Everything else requires owner approval. Remote output is untrusted: it is
 * truncated to `maxOutputChars` and wrapped into a `ToolFact`
 * (`source: 'mcp_host'`, `untrusted: true`) so 50KB terminal logs can never
 * flood the Reasoning Brain context.
 */

export interface McpActionPluginOptions {
  readonly hostId: string;
  readonly client: McpRpcClient;
  readonly actionPrefix?: string;
  readonly allowedTools?: ReadonlySet<string>;
  readonly autoApproveTools?: ReadonlySet<string>;
  readonly maxOutputChars?: number;
  readonly callTimeoutMs?: number;
  readonly clock?: Clock;
}

export class McpActionPlugin implements ActionPlugin {
  public readonly pluginId: string;
  public readonly name: string;
  public readonly description: string;

  private readonly actionPrefix: string;
  private readonly maxOutputChars: number;
  private readonly callTimeoutMs?: number;
  private readonly clock: Clock;
  private discoveredActions: ActionDescriptor[] = [];
  private readonly actionNameToRemoteTool = new Map<string, McpRemoteToolDefinition>();

  constructor(private readonly options: McpActionPluginOptions) {
    this.pluginId = `neeko-mcp-${options.hostId}`;
    this.name = `Neeko MCP Plugin (${options.hostId})`;
    this.description = `Proxies approved MCP tools exposed by remote host ${options.hostId}.`;
    this.actionPrefix = options.actionPrefix ?? `mcp.${options.hostId}`;
    this.maxOutputChars = options.maxOutputChars ?? 8_000;
    this.callTimeoutMs = options.callTimeoutMs;
    this.clock = options.clock ?? systemClock;
  }

  public get actions(): readonly ActionDescriptor[] {
    return this.discoveredActions;
  }

  public async initialize(): Promise<readonly ActionDescriptor[]> {
    await this.options.client.connect();
    return this.refreshTools();
  }

  public async refreshTools(): Promise<readonly ActionDescriptor[]> {
    const remoteTools = await this.options.client.listTools();
    const nextActions: ActionDescriptor[] = [];
    this.actionNameToRemoteTool.clear();

    for (const tool of remoteTools) {
      if (this.options.allowedTools && !this.options.allowedTools.has(tool.name)) {
        continue;
      }

      const actionName = `${this.actionPrefix}.${tool.name}`;
      const isReadOnlyAnnotated =
        tool.annotations?.readOnlyHint === true && tool.annotations?.destructiveHint !== true;
      const isAutoApproved =
        this.options.autoApproveTools?.has(tool.name) === true || isReadOnlyAnnotated;

      const descriptor: ActionDescriptor = {
        name: actionName,
        description: tool.description ?? `Remote MCP tool ${tool.name} on ${this.options.hostId}`,
        inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
        requiresApproval: !isAutoApproved,
      };

      this.actionNameToRemoteTool.set(actionName, tool);
      nextActions.push(descriptor);
    }

    this.discoveredActions = nextActions;
    return this.discoveredActions;
  }

  public async close(): Promise<void> {
    await this.options.client.close();
  }

  public async execute(invocation: ActionInvocation): Promise<ActionExecutionResult> {
    const remoteTool = this.actionNameToRemoteTool.get(invocation.actionName);
    if (!remoteTool) {
      return {
        success: false,
        error: `Unknown MCP action: ${invocation.actionName}`,
      };
    }

    try {
      const result = await this.options.client.callTool(remoteTool.name, invocation.arguments, {
        timeoutMs: this.callTimeoutMs,
      });

      const rawText = result.content
        .map((block) => (typeof block.text === 'string' ? block.text : JSON.stringify(block)))
        .join('\n')
        .trim();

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
