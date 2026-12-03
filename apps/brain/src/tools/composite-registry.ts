import { SpanKind, SpanStatusCode, type Tracer } from '@opentelemetry/api';
import { ATTR, SPAN_NAMES, getTracer, serializeAndTruncate } from '@neeko/telemetry';
import type {
  ActionDescriptor,
  ActionExecutionResult,
  ActionInvocation,
  ActionPlugin,
} from '@neeko/protocol';

/**
 * Composes multiple ActionPlugin instances behind one ActionPlugin interface
 * and centrally enforces `requiresApproval && !approvalId` on all registered tools.
 */
export class CompositeActionRegistry implements ActionPlugin {
  public readonly pluginId = 'neeko-composite-registry';
  public readonly name = 'Neeko Composite Action Registry';
  public readonly description = 'Routes tool invocations across registered plugins with approval enforcement.';

  private readonly plugins: readonly ActionPlugin[];
  private readonly excludeActionNames?: ReadonlySet<string>;
  private readonly tracer?: Tracer;
  private collectedActions: ActionDescriptor[] = [];

  private readonly actionToPlugin = new Map<
    string,
    { readonly plugin: ActionPlugin; readonly descriptor: ActionDescriptor }
  >();

  constructor(
    plugins: readonly ActionPlugin[],
    options: {
      readonly excludeActionNames?: ReadonlySet<string>;
      readonly tracer?: Tracer;
    } = {},
  ) {
    this.plugins = plugins;
    this.excludeActionNames = options.excludeActionNames;
    this.tracer = options.tracer;
    this.refresh();
  }

  /**
   * Re-scan registered plugins and rebuild the action routing table. Keeps
   * construction-time behavior for static plugins while allowing dynamic
   * plugins (e.g. `McpActionPlugin` after a reconnect) to publish new tools.
   */
  public refresh(): void {
    this.actionToPlugin.clear();
    const collected: ActionDescriptor[] = [];
    for (const plugin of this.plugins) {
      for (const descriptor of plugin.actions) {
        if (this.excludeActionNames?.has(descriptor.name)) continue;
        if (this.actionToPlugin.has(descriptor.name)) continue;
        this.actionToPlugin.set(descriptor.name, { plugin, descriptor });
        collected.push(descriptor);
      }
    }
    this.collectedActions = collected;
  }

  public get actions(): readonly ActionDescriptor[] {
    return this.collectedActions;
  }

  public getDescriptor(actionName: string): ActionDescriptor | undefined {
    return this.actionToPlugin.get(actionName)?.descriptor;
  }

  public async execute(invocation: ActionInvocation): Promise<ActionExecutionResult> {
    const tracer = this.tracer ?? getTracer('neeko-brain');
    return tracer.startActiveSpan(
      SPAN_NAMES.GEN_AI_TOOL_CALL,
      {
        kind: SpanKind.CLIENT,
        attributes: {
          [ATTR.GEN_AI_TOOL_NAME]: invocation.actionName,
        },
      },
      async (span) => {
        const args = serializeAndTruncate(invocation.arguments);
        span.setAttribute(ATTR.NEEKO_TOOL_ARGS, args.serialized);
        span.setAttribute(ATTR.NEEKO_TOOL_ARGS_ORIGINAL_BYTES, args.originalBytes);
        try {
          const result = await this.executeInner(invocation);
          const serialized = serializeAndTruncate(result.data ?? result.error ?? null);
          span.setAttribute(ATTR.NEEKO_TOOL_RESULT, serialized.serialized);
          span.setAttribute(ATTR.NEEKO_TOOL_RESULT_ORIGINAL_BYTES, serialized.originalBytes);
          if (!result.success) {
            span.setStatus({
              code: SpanStatusCode.ERROR,
              message: result.error ?? 'tool execution failed',
            });
          }
          return result;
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

  private async executeInner(invocation: ActionInvocation): Promise<ActionExecutionResult> {
    const entry = this.actionToPlugin.get(invocation.actionName);
    if (!entry) {
      return {
        success: false,
        error: `Unknown action: ${invocation.actionName}`,
      };
    }

    if (entry.descriptor.requiresApproval && !invocation.approvalId) {
      return {
        success: false,
        error: `Action ${invocation.actionName} requires an approved DeferredApproval`,
      };
    }

    return entry.plugin.execute(invocation);
  }
}
