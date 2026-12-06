import type { FileMemoryStore } from '@neeko/memory';
import type {
  ActionDescriptor,
  ActionExecutionResult,
  ActionInvocation,
  ActionPlugin,
} from '@neeko/protocol';
import type { BrainStore } from './brain-store.js';
import { syncChangedUserNotesFts } from './memory-context.js';

export interface BuiltinActionRegistryOptions {
  readonly memoryStore?: FileMemoryStore;
  readonly brainStore?: BrainStore;
  readonly onWriteExecuted?: (invocation: ActionInvocation) => void;
  readonly excludeActionNames?: ReadonlySet<string>;
}

/**
 * Computes which built-in stub tools must be hidden when real domain plugins
 * are active so the Tool Brain never sees duplicate stub/real twins (#73).
 */
export function resolveExcludedBuiltinStubNames(options: {
  readonly githubEnabled: boolean;
  readonly emailEnabled: boolean;
  readonly webWeatherEnabled: boolean;
}): Set<string> {
  const excluded = new Set<string>();
  if (options.githubEnabled) {
    excluded.add('github.inspect_ci');
    excluded.add('github.read_pr');
    excluded.add('github.merge_pr');
  }
  if (options.emailEnabled) {
    excluded.add('email.read_summary');
    excluded.add('email.send');
  }
  if (options.webWeatherEnabled) {
    excluded.add('website.update_page');
  }
  return excluded;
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
    description: 'Read-only search across Neeko user notes (returns matching index catalog entries).',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
      },
    },
    requiresApproval: false,
  },
  {
    name: 'memory.read_note',
    description: 'Read-only fetch of full Markdown content for a specific note slug.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string' },
      },
      required: ['slug'],
    },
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
  public readonly actions: readonly ActionDescriptor[];

  private readonly memoryStore?: FileMemoryStore;
  private readonly brainStore?: BrainStore;
  private readonly onWriteExecuted?: (invocation: ActionInvocation) => void;

  constructor(options: BuiltinActionRegistryOptions = {}) {
    this.memoryStore = options.memoryStore;
    this.brainStore = options.brainStore;
    this.onWriteExecuted = options.onWriteExecuted;
    this.actions = options.excludeActionNames
      ? BUILTIN_ACTIONS.filter((a) => !options.excludeActionNames!.has(a.name))
      : BUILTIN_ACTIONS;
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
        if (this.brainStore && this.memoryStore) {
          await syncChangedUserNotesFts(this.brainStore, this.memoryStore);
          const hits = this.brainStore.searchUserNotesFts(query, 5);
          if (hits.length > 0 || !query.trim()) {
            return {
              success: true,
              data: {
                count: hits.length,
                notes: hits.map((n) => ({
                  slug: n.slug,
                  title: n.title,
                  summary: n.summary,
                  tags: n.tags,
                })),
                titles: hits.map((n) => n.title),
              },
            };
          }
        }
        const notes = this.memoryStore ? await this.memoryStore.searchUserNotes(query, 5) : [];
        return {
          success: true,
          data: {
            count: notes.length,
            notes: notes.map((n) => ({
              slug: n.slug,
              title: n.title,
              summary: n.summary,
              tags: n.tags,
            })),
            titles: notes.map((n) => n.title),
          },
        };
      }
      case 'memory.read_note': {
        const slug = String(invocation.arguments.slug ?? '').trim();
        if (!slug) {
          return { success: false, error: 'Missing required argument: slug' };
        }
        const note = this.memoryStore ? await this.memoryStore.readUserNoteBySlug(slug) : null;
        if (!note) {
          return { success: false, error: `Note not found: ${slug}` };
        }
        return {
          success: true,
          data: {
            slug: note.slug,
            title: note.title,
            summary: note.summary,
            tags: note.tags,
            updatedAt: note.updatedAt,
            content: note.content,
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
