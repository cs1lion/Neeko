import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { ExecutionGitReceiptSchema, type ExecutionGitReceipt } from '@neeko/protocol';

const execFileAsync = promisify(execFile);
const GIT_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const GIT_SHA_RE = /^[0-9a-f]{40}$/i;

export interface CollectExecutionGitReceiptInput {
  readonly jobId: string;
  readonly requestId?: string | null;
  readonly workspaceDir: string;
  readonly baseCommit: string;
  readonly collectedAt?: string;
}

function addUnique(target: string[], seen: Set<string>, value: string): void {
  if (value.length === 0 || seen.has(value)) return;
  seen.add(value);
  target.push(value);
}

/**
 * Parse `git status --porcelain=v1 -z -uall` NUL-delimited output.
 * Every modified, staged, deleted, renamed/copied (both paths), or untracked
 * entry is captured verbatim without shell quoting or escaping.
 */
export function parsePorcelainStatusZ(raw: string): string[] {
  const dirtyPaths: string[] = [];
  const seen = new Set<string>();
  const tokens = raw.split('\0');
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry || entry.length < 4) continue;
    const statusCode = entry.slice(0, 2);
    const primaryPath = entry.slice(3);
    addUnique(dirtyPaths, seen, primaryPath);
    if (
      statusCode[0] === 'R' ||
      statusCode[0] === 'C' ||
      statusCode[1] === 'R' ||
      statusCode[1] === 'C'
    ) {
      const origPath = tokens[i + 1];
      if (origPath) {
        addUnique(dirtyPaths, seen, origPath);
      }
      i += 1;
    }
  }
  return dirtyPaths;
}

/**
 * Parse `git diff --raw -z -M <base> <head>` NUL-delimited output.
 * Collects all changed paths (including BOTH old and new paths on renames/copies)
 * and flags any entry whose old or new Git mode is `120000` (symlink).
 */
export function parseRawDiffZ(raw: string): {
  readonly changedPaths: string[];
  readonly symlinkPaths: string[];
} {
  const changedPaths: string[] = [];
  const symlinkPaths: string[] = [];
  const seenChanged = new Set<string>();
  const seenSymlinks = new Set<string>();
  const tokens = raw.split('\0');

  for (let i = 0; i < tokens.length; i += 1) {
    const header = tokens[i];
    if (!header || !header.startsWith(':')) continue;
    const parts = header.slice(1).trim().split(/\s+/);
    const oldMode = parts[0] ?? '';
    const newMode = parts[1] ?? '';
    const status = parts[4] ?? '';
    const isSymlinkMode = oldMode === '120000' || newMode === '120000';
    const statusKind = status[0] ?? '';

    if (statusKind === 'R' || statusKind === 'C') {
      const oldPath = tokens[i + 1] ?? '';
      const newPath = tokens[i + 2] ?? '';
      addUnique(changedPaths, seenChanged, oldPath);
      addUnique(changedPaths, seenChanged, newPath);
      if (isSymlinkMode) {
        addUnique(symlinkPaths, seenSymlinks, oldPath);
        addUnique(symlinkPaths, seenSymlinks, newPath);
      }
      i += 2;
    } else {
      const filePath = tokens[i + 1] ?? '';
      addUnique(changedPaths, seenChanged, filePath);
      if (isSymlinkMode) {
        addUnique(symlinkPaths, seenSymlinks, filePath);
      }
      i += 1;
    }
  }

  return { changedPaths, symlinkPaths };
}

/**
 * Execution-domain on-disk symlink/junction & realpath escape inspection for
 * paths relative to the isolated worktree root.
 */
function detectOnDiskSymlinkOrEscape(
  workspaceDir: string,
  candidatePaths: readonly string[],
): string[] {
  const flagged: string[] = [];
  const seen = new Set<string>();
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(workspaceDir);
  } catch {
    return flagged;
  }

  for (const relPath of candidatePaths) {
    const segments = relPath.split('/').filter((s) => s.length > 0);
    if (segments.length === 0) continue;
    let cursor = workspaceDir;
    let hit = false;
    for (const seg of segments) {
      cursor = path.join(cursor, seg);
      try {
        const stat = fs.lstatSync(cursor);
        if (stat.isSymbolicLink()) {
          hit = true;
          break;
        }
      } catch {
        break;
      }
    }
    if (hit) {
      addUnique(flagged, seen, relPath);
      continue;
    }
    try {
      const fullPath = path.join(workspaceDir, ...segments);
      const targetReal = fs.realpathSync(fullPath);
      const rel = path.relative(realRoot, targetReal);
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        addUnique(flagged, seen, relPath);
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code !== 'ENOENT') {
        addUnique(flagged, seen, relPath);
      }
    }
  }

  return flagged;
}

/**
 * Collect an authoritative execution-domain Git receipt directly from the
 * isolated worktree. Never performs implicit `git add` or `git commit`.
 */
export async function collectExecutionGitReceipt(
  input: CollectExecutionGitReceiptInput,
): Promise<ExecutionGitReceipt> {
  const baseCommit = input.baseCommit.trim();
  if (!GIT_SHA_RE.test(baseCommit)) {
    throw new Error(`invalid_base_commit: ${input.baseCommit}`);
  }
  const cwd = input.workspaceDir;

  const [headRes, branchRes, statusRes] = await Promise.all([
    execFileAsync('git', ['rev-parse', 'HEAD'], { cwd, maxBuffer: GIT_MAX_BUFFER_BYTES }),
    execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd,
      maxBuffer: GIT_MAX_BUFFER_BYTES,
    }),
    execFileAsync('git', ['status', '--porcelain=v1', '-z', '-uall'], {
      cwd,
      maxBuffer: GIT_MAX_BUFFER_BYTES,
    }),
  ]);

  const headCommit = headRes.stdout.trim();
  if (!GIT_SHA_RE.test(headCommit)) {
    throw new Error(`invalid_head_commit: ${headCommit}`);
  }
  const branchName = branchRes.stdout.trim();
  const dirtyPaths = parsePorcelainStatusZ(statusRes.stdout);
  const worktreeClean = dirtyPaths.length === 0;

  let changedPaths: string[] = [];
  let symlinkPaths: string[] = [];
  if (headCommit.toLowerCase() !== baseCommit.toLowerCase()) {
    const diffRes = await execFileAsync(
      'git',
      ['diff', '--raw', '-z', '-M', baseCommit, headCommit],
      { cwd, maxBuffer: GIT_MAX_BUFFER_BYTES },
    );
    const parsedDiff = parseRawDiffZ(diffRes.stdout);
    changedPaths = parsedDiff.changedPaths;
    symlinkPaths = [...parsedDiff.symlinkPaths];
  }

  const onDiskSymlinks = detectOnDiskSymlinkOrEscape(cwd, [...changedPaths, ...dirtyPaths]);
  const seenSymlinks = new Set(symlinkPaths);
  for (const p of onDiskSymlinks) {
    addUnique(symlinkPaths, seenSymlinks, p);
  }

  return ExecutionGitReceiptSchema.parse({
    jobId: input.jobId,
    ...(input.requestId ? { requestId: input.requestId } : {}),
    workspaceDir: input.workspaceDir,
    branchName,
    baseCommit,
    headCommit,
    worktreeClean,
    dirtyPaths,
    changedPaths,
    symlinkPaths,
    collectedAt: input.collectedAt ?? new Date().toISOString(),
  });
}
