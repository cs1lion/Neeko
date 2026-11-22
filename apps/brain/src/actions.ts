import type { FileMemoryStore } from '@neeko/memory';
import type {
  ActionDescriptor,
  ActionExecutionResult,
  ActionInvocation,
  ActionPlugin,
} from '@neeko/protocol';

export interface BuiltinActionRegistryOptions {
  readonly memoryStore?: FileMemoryStore;
  readonly onWriteExecuted?: (invocation: ActionInvocation) => void;
}

const BUILTIN_ACTIONS: readonly ActionDescriptor[] = [
  {
    name: 'email.read_summary',
    description: 'Read-only summary extraction of an inbound email.',
    inputSchema: { type: 'object' },
    requiresApproval: false,
  },
  {
    name: 'github.inspect_ci',
    description: 'Read-only inspection of a failed GitHub CI run.',
    inputSchema: { type: 'object' },
    requiresApproval: false,
  },
  {
    name: 'github.read_pr',
    description: 'Read-only summary of a GitHub pull request.',
    inputSchema: { type: 'object' },
    requiresApproval: false,
  },
  {
    name: 'memory.search_notes',
    description: 'Read-only search across Neeko user notes.',
    inputSchema: { type: 'object' },
    requiresApproval: false,
  },
  {
    name: 'email.send',
    description: 'External write action: send an email reply.',
    inputSchema: { type: 'object' },
    requiresApproval: true,
  },
  {
    name: 'github.merge_pr',
    description: 'External write action: merge a GitHub pull request.',
    inputSchema: { type: 'object' },
    requiresApproval: true,
  },
  {
    name: 'website.update_page',
    description: 'External write action: publish changes to a live website page.',
    inputSchema: { type: 'object' },
    requiresApproval: true,
  },
];

/**
 * 100% deterministic offline ActionPlugin implementing Step 3's 7 built-in actions
 * (4 Auto Mode read-only tools + 3 DeferredApproval write tools).
 */
export class BuiltinActionRegistry implements ActionPlugin {
  public readonly pluginId = 'neeko-builtin-actions';
  public readonly name = 'Neeko Built-in Actions';
  public readonly description = 'Deterministic offline read/write tools with strict approval boundaries.';
  public readonly actions = BUILTIN_ACTIONS;

  private readonly memoryStore?: FileMemoryStore;
  private readonly onWriteExecuted?: (invocation: ActionInvocation) => void;

  constructor(options: BuiltinActionRegistryOptions = {}) {
    this.memoryStore = options.memoryStore;
    this.onWriteExecuted = options.onWriteExecuted;
  }

  public getDescriptor(actionName: string): ActionDescriptor | undefined {
    return this.actions.find((a) => a.name === actionName);
  }

  public async execute(invocation: ActionInvocation): Promise<ActionExecutionResult> {
    const descriptor = this.getDescriptor(invocation.actionName);
    if (!descriptor) {
      return {
        success: false,
        error: `Unknown action: ${invocation.actionName}`,
      };
    }

    if (descriptor.requiresApproval && !invocation.approvalId) {
      return {
        success: false,
        error: `Action ${invocation.actionName} requires an approved DeferredApproval`,
      };
    }

    if (descriptor.requiresApproval) {
      this.onWriteExecuted?.(invocation);
    }

    switch (invocation.actionName) {
      case 'email.read_summary': {
        const subject = String(invocation.arguments.subject ?? '重要邮件');
        const from = String(invocation.arguments.from ?? 'partner@example.com');
        return {
          success: true,
          data: {
            from,
            subject,
            summary: `来自 ${from} 的邮件「${subject}」需要确认今晚联调时间。`,
          },
        };
      }
      case 'github.inspect_ci': {
        const repo = String(invocation.arguments.repo ?? 'cs1lion/Neeko');
        const branch = String(invocation.arguments.branch ?? 'main');
        const prNumber = Number(invocation.arguments.prNumber ?? 42);
        return {
          success: true,
          data: {
            repo,
            branch,
            prNumber,
            failingJob: 'vitest-typecheck',
            summary: `${repo} (${branch}) CI 检查失败，关联修复 PR #${prNumber} 已就绪。`,
          },
        };
      }
      case 'github.read_pr': {
        const prNumber = Number(invocation.arguments.prNumber ?? 42);
        return {
          success: true,
          data: {
            prNumber,
            title: `fix: stabilize step3 bridge (#${prNumber})`,
            mergeable: true,
          },
        };
      }
      case 'memory.search_notes': {
        const query = String(invocation.arguments.query ?? '');
        const notes = this.memoryStore ? await this.memoryStore.searchUserNotes(query, 5) : [];
        return {
          success: true,
          data: {
            count: notes.length,
            titles: notes.map((n) => n.title),
          },
        };
      }
      case 'email.send': {
        const to = String(invocation.arguments.to ?? 'partner@example.com');
        const subject = String(invocation.arguments.subject ?? 'Re: 联调安排');
        return {
          success: true,
          data: {
            summary: `已向 ${to} 发送邮件回执（${subject}）`,
          },
        };
      }
      case 'github.merge_pr': {
        const target = String(invocation.arguments.target ?? 'cs1lion/Neeko#42');
        return {
          success: true,
          data: {
            summary: `已合并修复 PR ${target}`,
          },
        };
      }
      case 'website.update_page': {
        const page = String(invocation.arguments.page ?? '/status');
        return {
          success: true,
          data: {
            summary: `已更新站点页面 ${page}`,
          },
        };
      }
      default:
        return { success: false, error: `Unhandled action: ${invocation.actionName}` };
    }
  }
}
