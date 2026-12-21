import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  ActionDescriptor,
  ActionExecutionResult,
  ActionInvocation,
  ActionPlugin,
} from '@neeko/protocol';

export interface WorkspaceNotesActionPluginOptions {
  readonly workspaceDir: string;
  readonly maxFileBytes?: number;
  readonly maxFiles?: number;
  /** Opt-in: allow sandboxed .md/.txt/.json writes without DeferredApproval (default false). */
  readonly autoApproveWrite?: boolean;
}

const ALLOWED_EXTENSIONS = new Set(['.md', '.txt', '.json']);

const WORKSPACE_ACTIONS: readonly ActionDescriptor[] = [
  {
    name: 'workspace.list_notes',
    description: 'List personal workspace note files inside the sandboxed workspace directory.',
    inputSchema: { type: 'object', properties: {} },
    requiresApproval: false,
  },
  {
    name: 'workspace.read_note',
    description: 'Read a .md/.txt/.json file inside the sandboxed workspace directory.',
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: { path: { type: 'string' } },
    },
    requiresApproval: false,
  },
  {
    name: 'workspace.write_note',
    description: 'Create or update a .md/.txt/.json file inside the sandboxed workspace directory.',
    inputSchema: {
      type: 'object',
      required: ['path', 'content'],
      properties: {
        path: { type: 'string' },
        content: { type: 'string' },
      },
    },
    requiresApproval: true,
  },
];

function isInsideRoot(rootRealPath: string, candidateRealPath: string): boolean {
  const rel = path.relative(rootRealPath, candidateRealPath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

async function listFilesRecursive(
  rootReal: string,
  currentDir: string,
  out: string[],
): Promise<void> {
  const entries = await fs.readdir(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      await listFilesRecursive(rootReal, full, out);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (ALLOWED_EXTENSIONS.has(ext)) {
        out.push(path.relative(rootReal, full).replace(/\\/g, '/'));
      }
    }
  }
}

export class WorkspaceNotesActionPlugin implements ActionPlugin {
  public readonly pluginId = 'neeko-workspace-notes-plugin';
  public readonly name = 'Sandboxed Workspace Notes';
  public readonly description = 'Read/write text notes inside /data/neeko/workspace with strict realpath sandbox.';
  public readonly actions: readonly ActionDescriptor[];

  private readonly workspaceDir: string;
  private readonly maxFileBytes: number;
  private readonly maxFiles: number;

  constructor(options: WorkspaceNotesActionPluginOptions) {
    this.workspaceDir = path.resolve(options.workspaceDir);
    this.maxFileBytes = options.maxFileBytes ?? 256 * 1024;
    this.maxFiles = options.maxFiles ?? 100;
    this.actions = WORKSPACE_ACTIONS.map((action) =>
      action.name === 'workspace.write_note'
        ? { ...action, requiresApproval: options.autoApproveWrite !== true }
        : action,
    );
  }

  private async resolveSandboxedFile(
    rawRelPath: unknown,
    mode: 'read' | 'write',
  ): Promise<{ rootReal: string; targetPath: string; relNormalized: string }> {
    const rel = typeof rawRelPath === 'string' ? rawRelPath.trim().replace(/\\/g, '/') : '';
    if (!rel || path.isAbsolute(rel) || rel.split('/').some((seg) => seg === '..' || seg === '')) {
      throw new Error(`Invalid workspace relative path: ${rel}`);
    }

    const ext = path.extname(rel).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      throw new Error(`Disallowed file extension "${ext}" (allowed: .md, .txt, .json)`);
    }

    await fs.mkdir(this.workspaceDir, { recursive: true });
    const rootReal = await fs.realpath(this.workspaceDir);
    const candidate = path.resolve(rootReal, rel);
    if (!isInsideRoot(rootReal, candidate)) {
      throw new Error(`Path escapes workspace sandbox: ${rel}`);
    }

    // Verify existing ancestor directories via realpath
    let probe = path.dirname(candidate);
    while (probe !== rootReal && probe.length >= rootReal.length) {
      try {
        const realProbe = await fs.realpath(probe);
        if (!isInsideRoot(rootReal, realProbe)) {
          throw new Error(`Symlink directory escape detected for ${rel}`);
        }
        break;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          probe = path.dirname(probe);
          continue;
        }
        throw err;
      }
    }

    if (mode === 'read') {
      const targetReal = await fs.realpath(candidate);
      if (!isInsideRoot(rootReal, targetReal)) {
        throw new Error(`Symlink escape outside workspace sandbox: ${rel}`);
      }
      return { rootReal, targetPath: targetReal, relNormalized: rel };
    }

    // Write mode: if target already exists, refuse any symlink (including dangling ones)
    try {
      const stat = await fs.lstat(candidate);
      if (stat.isSymbolicLink()) {
        throw new Error(`Refusing to write through symbolic link: ${rel}`);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err;
      }
    }

    return { rootReal, targetPath: candidate, relNormalized: rel };
  }

  public async execute(invocation: ActionInvocation): Promise<ActionExecutionResult> {
    try {
      switch (invocation.actionName) {
        case 'workspace.list_notes': {
          await fs.mkdir(this.workspaceDir, { recursive: true });
          const rootReal = await fs.realpath(this.workspaceDir);
          const files: string[] = [];
          await listFilesRecursive(rootReal, rootReal, files);
          files.sort();
          return {
            success: true,
            data: {
              count: files.length,
              files,
              summary: `工作区共有 ${files.length} 个笔记文件`,
            },
          };
        }

        case 'workspace.read_note': {
          const { targetPath, relNormalized } = await this.resolveSandboxedFile(
            invocation.arguments.path,
            'read',
          );
          const stat = await fs.stat(targetPath);
          if (stat.size > this.maxFileBytes) {
            return {
              success: false,
              error: `File exceeds maxFileBytes (${this.maxFileBytes})`,
            };
          }
          const content = await fs.readFile(targetPath, 'utf8');
          return {
            success: true,
            data: {
              path: relNormalized,
              bytes: stat.size,
              content,
              summary: `已读取工作区笔记 ${relNormalized}`,
            },
          };
        }

        case 'workspace.write_note': {
          const content = typeof invocation.arguments.content === 'string' ? invocation.arguments.content : '';
          const byteLen = Buffer.byteLength(content, 'utf8');
          if (byteLen > this.maxFileBytes) {
            return {
              success: false,
              error: `Content (${byteLen} bytes) exceeds maxFileBytes (${this.maxFileBytes})`,
            };
          }

          const { rootReal, targetPath, relNormalized } = await this.resolveSandboxedFile(
            invocation.arguments.path,
            'write',
          );

          let exists = false;
          try {
            await fs.stat(targetPath);
            exists = true;
          } catch {
            exists = false;
          }

          if (!exists) {
            const currentFiles: string[] = [];
            await listFilesRecursive(rootReal, rootReal, currentFiles);
            if (currentFiles.length >= this.maxFiles) {
              return {
                success: false,
                error: `Workspace file limit reached (max ${this.maxFiles} files)`,
              };
            }
          }

          await fs.mkdir(path.dirname(targetPath), { recursive: true });
          const tmpPath = `${targetPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
          await fs.writeFile(tmpPath, content, 'utf8');
          await fs.rename(tmpPath, targetPath);

          return {
            success: true,
            data: {
              path: relNormalized,
              bytes: byteLen,
              summary: `已保存工作区笔记 ${relNormalized}（${byteLen} bytes）`,
            },
          };
        }

        default:
          return { success: false, error: `Unknown workspace action: ${invocation.actionName}` };
      }
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
