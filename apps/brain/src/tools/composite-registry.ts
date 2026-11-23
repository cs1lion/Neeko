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
  public readonly actions: readonly ActionDescriptor[];

  private readonly actionToPlugin = new Map<
    string,
    { readonly plugin: ActionPlugin; readonly descriptor: ActionDescriptor }
  >();

  constructor(
    plugins: readonly ActionPlugin[],
    options: { readonly excludeActionNames?: ReadonlySet<string> } = {},
  ) {
    const collected: ActionDescriptor[] = [];
    for (const plugin of plugins) {
      for (const descriptor of plugin.actions) {
        if (options.excludeActionNames?.has(descriptor.name)) continue;
        if (this.actionToPlugin.has(descriptor.name)) continue;
        this.actionToPlugin.set(descriptor.name, { plugin, descriptor });
        collected.push(descriptor);
      }
    }
    this.actions = collected;
  }

  public getDescriptor(actionName: string): ActionDescriptor | undefined {
    return this.actionToPlugin.get(actionName)?.descriptor;
  }

  public async execute(invocation: ActionInvocation): Promise<ActionExecutionResult> {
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
