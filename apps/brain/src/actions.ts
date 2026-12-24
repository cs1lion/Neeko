import type { FileMemoryStore } from '@neeko/memory';
import type {
  ActionDescriptor,
  ActionExecutionResult,
  ActionInvocation,
  ActionPlugin,
} from '@neeko/protocol';
import type { BrainStore } from './brain-store.js';
import {
  CANDIDATE_FILE_SHA256_FIELD,
  ImportRejectionError,
  importCandidateArgumentsMatch,
  isValidCandidateFileSha256,
  readCandidateJsonlFileWithDigest,
  resolveSafeImportRegularFile,
  type ImportCandidateRecord,
} from './import-candidates.js';
import { syncChangedUserNotesFts } from './memory-context.js';

export interface BuiltinActionRegistryOptions {
  readonly memoryStore?: FileMemoryStore;
  readonly brainStore?: BrainStore;
  readonly onWriteExecuted?: (invocation: ActionInvocation) => void;
  readonly excludeActionNames?: ReadonlySet<string>;
  /** 候选 JSONL 文件允许所在的目录白名单（默认空，调用方按需注入）。 */
  readonly allowedImportRoots?: readonly string[];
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
  {
    name: 'memory.import_candidates',
    description:
      'Approval-gated write: import externally staged chat-history candidate facts into the tainted external-untrusted episode quarantine. Read-only before approval.',
    inputSchema: {
      type: 'object',
      properties: {
        candidateFile: { type: 'string' },
        candidateCount: { type: 'number' },
      },
      required: ['candidateFile', 'candidateCount'],
    },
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
  private readonly allowedImportRoots: readonly string[];

  constructor(options: BuiltinActionRegistryOptions = {}) {
    this.memoryStore = options.memoryStore;
    this.brainStore = options.brainStore;
    this.onWriteExecuted = options.onWriteExecuted;
    this.allowedImportRoots = options.allowedImportRoots ?? [];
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
      case 'memory.import_candidates': {
        if (!this.brainStore) {
          return { success: false, error: 'brainStore 不可用，无法落地导入候选事实' };
        }
        const candidateFile = String(invocation.arguments.candidateFile ?? '');
        const declaredCount = Number(invocation.arguments.candidateCount ?? Number.NaN);
        if (!candidateFile) {
          return { success: false, error: '缺少必填参数: candidateFile' };
        }

        // 二次审批校验：仅允许正常执行态 executing（由 claimApprovalForExecution
        // 原子领取）；pending/executed/rejected/expired/failed 一律拒绝，防重放。
        // 动作名与调用参数必须与审批冻结内容一致，防审批被挪用。
        const approval = invocation.approvalId
          ? this.brainStore.getApproval(invocation.approvalId)
          : null;
        if (!approval) {
          return { success: false, error: `审批记录不存在: ${invocation.approvalId ?? '(空)'}` };
        }
        if (approval.status !== 'executing') {
          return { success: false, error: `审批状态为 ${approval.status}，拒绝执行导入` };
        }
        if (approval.actionInvocation.actionName !== invocation.actionName) {
          return { success: false, error: '审批动作与请求动作不一致，拒绝执行' };
        }
        if (
          !importCandidateArgumentsMatch(
            approval.actionInvocation.arguments,
            invocation.arguments,
          )
        ) {
          return {
            success: false,
            error: '调用参数与审批冻结参数不一致，拒绝执行导入',
          };
        }

        let candidates: ImportCandidateRecord[];
        let fileSha256: string;
        try {
          const resolvedPath = resolveSafeImportRegularFile(candidateFile, this.allowedImportRoots);
          const readResult = readCandidateJsonlFileWithDigest(resolvedPath);
          candidates = readResult.candidates;
          fileSha256 = readResult.sha256;
        } catch (err) {
          const message =
            err instanceof ImportRejectionError
              ? err.message
              : `候选文件校验失败: ${err instanceof Error ? err.message : String(err)}`;
          return { success: false, error: message };
        }

        // 审批时记录的候选文件摘要必须存在且与当前文件字节一致（fail-closed）。
        const recordedDigest = approval.payload?.[CANDIDATE_FILE_SHA256_FIELD];
        if (!isValidCandidateFileSha256(recordedDigest)) {
          return {
            success: false,
            error: '审批记录缺少候选文件摘要，拒绝执行导入（请重新 stage 生成审批）',
          };
        }
        if (fileSha256 !== recordedDigest) {
          return {
            success: false,
            error: '候选文件内容与审批时不一致（SHA-256 摘要不匹配），拒绝执行导入',
          };
        }

        if (Number.isFinite(declaredCount) && declaredCount !== candidates.length) {
          return {
            success: false,
            error: `候选条数不一致: 审批单声明 ${declaredCount}，文件实际 ${candidates.length}`,
          };
        }

        // 幂等：按确定性 id 跳过已存在的隔离区条目，重复执行不重复写入。
        const existing = new Set(
          this.brainStore
            .getEpisodesByIds(candidates.map((candidate) => candidate.id))
            .map((episode) => episode.id),
        );
        let inserted = 0;
        let skipped = 0;
        for (const candidate of candidates) {
          if (existing.has(candidate.id)) {
            skipped += 1;
            continue;
          }
          this.brainStore.appendEpisode({
            id: candidate.id,
            modality: 'dialogue',
            source: 'external_import',
            role: 'external',
            channel: 'imported_chat_history',
            summary: candidate.fact,
            content: candidate.fact,
            origin: 'external_untrusted',
            tainted: true,
            metadata: {
              provenance: 'external_import',
              untrusted: true,
              category: candidate.category,
              evidence: candidate.evidence,
            },
          });
          inserted += 1;
        }

        return {
          success: true,
          data: {
            summary: `导入完成：新增 ${inserted} 条，跳过重复 ${skipped} 条（共 ${candidates.length} 条）`,
            inserted,
            skipped,
            total: candidates.length,
          },
        };
      }
      default:
        return { success: false, error: `Unhandled action: ${invocation.actionName}` };
    }
  }
}
