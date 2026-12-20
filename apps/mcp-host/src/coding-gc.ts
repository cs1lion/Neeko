import './sqlite-warning.js';
import { lstat, readdir, realpath, rm, rmdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

const requireNodeBuiltin = createRequire(import.meta.url);

export const CODING_JOB_ID_RE = /^job_\d+_[a-f0-9]{8}$/;

export const DEFAULT_CODING_GC_TTL_MS = 72 * 60 * 60 * 1000;
export const DEFAULT_CODING_GC_MIN_GRACE_MS = 60 * 60 * 1000;

/**
 * Strict allowlist of terminal coding job statuses.
 * Any status outside this set (e.g. `running`, `queued`, `submitted`,
 * `waiting_approval`, `waiting_input`, `need_approval`, `idle`, or unknown)
 * is treated as active/protected and is NEVER deleted by TTL or disk watermark.
 */
export const TERMINAL_CODING_STATUSES: ReadonlySet<string> = new Set([
  'exited',
  'completed',
  'failed',
  'cancelled',
  'timed_out',
]);

export type CodingGcTargetKind = 'project' | 'delivery' | 'pi_state';

export type CodingGcDbStatus =
  | 'ok'
  | 'missing'
  | 'corrupt'
  | 'unreadable'
  | 'symlink'
  | 'invalid_schema';

export type CodingGcDeleteReason = 'expired_ttl' | 'orphan_expired_ttl' | 'disk_watermark';

export type CodingGcSkipReason =
  | 'non_terminal'
  | 'pending_approval'
  | 'within_grace'
  | 'unknown_within_grace'
  | 'within_ttl'
  | 'unknown_within_ttl'
  | 'future_timestamp'
  | 'symlink_or_junction'
  | 'path_outside_boundary'
  | 'invalid_job_id'
  | 'not_directory'
  | 'read_error'
  | 'db_fail_safe';

export interface CodingGcOptions {
  /** Shared coding workspace root (e.g. `/workspace`). */
  readonly workspaceDir: string;
  /** Pi state root containing `coding.sqlite` and `pi-coding/<jobId>` (e.g. `/data/pi-state`). */
  readonly stateDir: string;
  /** Optional explicit path to `coding.sqlite` (defaults to `<stateDir>/coding.sqlite`). */
  readonly dbPath?: string;
  /** Retention TTL in milliseconds for terminal/orphan entries (default: 72h). */
  readonly maxAgeMs?: number;
  /** Minimum safety grace window in milliseconds; newer entries are never deleted (default: 1h). */
  readonly minGraceMs?: number;
  /** Optional disk watermark in bytes; oldest eligible terminal jobs are pruned first when exceeded. */
  readonly maxBytes?: number;
  /** When true, inspect and report planned deletions without deleting anything. */
  readonly dryRun?: boolean;
  /** Deterministic clock override in epoch milliseconds (default: `Date.now()`). */
  readonly nowMs?: number;
}

export interface CodingGcTargetEntry {
  readonly kind: CodingGcTargetKind;
  readonly path: string;
  readonly bytes: number;
}

export interface CodingGcJobAction {
  readonly jobId: string;
  readonly dbStatus: string | null;
  readonly reason: CodingGcDeleteReason;
  readonly ageMs: number;
  readonly bytes: number;
  readonly targets: readonly CodingGcTargetEntry[];
  readonly deleted: boolean;
}

export interface CodingGcSkippedEntry {
  readonly jobId: string | null;
  readonly path: string;
  readonly kind: CodingGcTargetKind | 'root';
  readonly dbStatus: string | null;
  readonly reason: CodingGcSkipReason;
  readonly bytes: number;
  readonly detail?: string;
}

export interface CodingGcResult {
  readonly ok: boolean;
  readonly dryRun: boolean;
  readonly abortedSafe: boolean;
  readonly dbStatus: CodingGcDbStatus;
  readonly dbPath: string;
  readonly dbError: string | null;
  readonly workspaceDir: string;
  readonly stateDir: string;
  readonly nowIso: string;
  readonly maxAgeMs: number;
  readonly minGraceMs: number;
  readonly maxBytes: number | null;
  readonly scannedJobs: number;
  readonly totalBytesBefore: number;
  readonly totalBytesAfter: number;
  readonly projectedBytesAfter: number;
  readonly wouldReclaimBytes: number;
  readonly reclaimedBytes: number;
  readonly watermarkSatisfied: boolean;
  readonly plannedDeletes: readonly CodingGcJobAction[];
  readonly deletedJobs: readonly CodingGcJobAction[];
  readonly skipped: readonly CodingGcSkippedEntry[];
  readonly errors: readonly string[];
}

interface CodingDbRecord {
  readonly jobId: string;
  readonly status: string;
  readonly hasPendingApproval: boolean;
  readonly endedAtMs: number | null;
  readonly updatedAtMs: number | null;
}

type DbLoadOutcome =
  | { readonly ok: true; readonly dbStatus: 'ok'; readonly records: ReadonlyMap<string, CodingDbRecord> }
  | { readonly ok: false; readonly dbStatus: Exclude<CodingGcDbStatus, 'ok'>; readonly error: string };

type ContainedDirCheck =
  | { readonly status: 'ok'; readonly realPath: string }
  | { readonly status: 'missing' }
  | {
      readonly status: 'rejected';
      readonly reason: 'symlink_or_junction' | 'path_outside_boundary' | 'invalid_job_id' | 'not_directory';
      readonly path: string;
      readonly detail: string;
    };

interface DiscoveredTarget {
  readonly kind: CodingGcTargetKind;
  readonly rootReal: string;
  readonly segments: readonly string[];
  readonly path: string;
  readonly bytes: number;
  readonly newestMtimeMs: number;
}

interface DiscoveredJob {
  readonly jobId: string;
  readonly targets: DiscoveredTarget[];
}

interface WatermarkCandidate {
  readonly job: DiscoveredJob;
  readonly dbStatus: string;
  readonly completedAtMs: number;
  readonly newestFsMtimeMs: number;
  readonly ageMs: number;
  readonly bytes: number;
}

function getErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseIsoTimestampMs(value: unknown): number | null {
  if (typeof value !== 'string' || value.trim().length === 0) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function assertNonNegativeFinite(value: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a non-negative finite number`);
  }
  return value;
}

function sameResolvedPath(a: string, b: string): boolean {
  const normA = path.resolve(a);
  const normB = path.resolve(b);
  return process.platform === 'win32'
    ? normA.toLowerCase() === normB.toLowerCase()
    : normA === normB;
}

function isPathInsideBoundary(parentReal: string, childReal: string): boolean {
  const rel = path.relative(parentReal, childReal);
  if (!rel || rel === '.' || rel === '..') return false;
  if (rel.startsWith(`..${path.sep}`) || rel.startsWith('../')) return false;
  if (path.isAbsolute(rel)) return false;
  return true;
}

function isSafeSegment(segment: string): boolean {
  if (!segment || segment === '.' || segment === '..') return false;
  if (segment.includes('/') || segment.includes('\\') || segment.includes('\0')) return false;
  return true;
}

/**
 * Validate a relative multi-segment directory path strictly inside `rootReal`.
 * Checks EVERY path component with `lstat` (rejecting symlinks and Windows NTFS
 * junctions) AND `realpath` (rejecting boundary escapes or reparse redirections).
 */
async function inspectContainedDir(
  rootReal: string,
  segments: readonly string[],
): Promise<ContainedDirCheck> {
  let currentReal = rootReal;
  for (const segment of segments) {
    if (!isSafeSegment(segment)) {
      return {
        status: 'rejected',
        reason: 'invalid_job_id',
        path: path.join(currentReal, segment),
        detail: `unsafe path segment: ${segment}`,
      };
    }
    const candidate = path.join(currentReal, segment);
    let stat;
    try {
      stat = await lstat(candidate);
    } catch (error) {
      if (getErrorCode(error) === 'ENOENT') {
        return { status: 'missing' };
      }
      throw error;
    }
    if (stat.isSymbolicLink()) {
      return {
        status: 'rejected',
        reason: 'symlink_or_junction',
        path: candidate,
        detail: 'refusing to traverse or delete symlink/junction',
      };
    }
    if (!stat.isDirectory()) {
      return {
        status: 'rejected',
        reason: 'not_directory',
        path: candidate,
        detail: 'expected directory',
      };
    }
    const resolved = await realpath(candidate);
    if (!isPathInsideBoundary(currentReal, resolved) || !sameResolvedPath(resolved, candidate)) {
      return {
        status: 'rejected',
        reason: 'path_outside_boundary',
        path: candidate,
        detail: `resolved path escaped boundary (${resolved})`,
      };
    }
    currentReal = resolved;
  }
  return { status: 'ok', realPath: currentReal };
}

function openReadOnlySqlite(dbPath: string): DatabaseSync {
  const sqliteModule = requireNodeBuiltin('node:sqlite') as typeof import('node:sqlite');
  return new sqliteModule.DatabaseSync(dbPath, { readOnly: true, timeout: 5_000 });
}

async function loadCodingDbReadOnly(
  dbPath: string,
  expectedParentReal: string | null,
): Promise<DbLoadOutcome> {
  let stat;
  try {
    stat = await lstat(dbPath);
  } catch (error) {
    const code = getErrorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { ok: false, dbStatus: 'missing', error: `coding database not found: ${dbPath}` };
    }
    return {
      ok: false,
      dbStatus: 'unreadable',
      error: `unable to stat coding database: ${formatError(error)}`,
    };
  }

  if (stat.isSymbolicLink()) {
    return {
      ok: false,
      dbStatus: 'symlink',
      error: `coding database must not be a symlink: ${dbPath}`,
    };
  }
  if (!stat.isFile()) {
    return {
      ok: false,
      dbStatus: 'unreadable',
      error: `coding database path is not a regular file: ${dbPath}`,
    };
  }

  let realDbPath: string;
  try {
    realDbPath = await realpath(dbPath);
  } catch (error) {
    return {
      ok: false,
      dbStatus: 'unreadable',
      error: `unable to resolve coding database path: ${formatError(error)}`,
    };
  }

  if (
    expectedParentReal !== null &&
    (!isPathInsideBoundary(expectedParentReal, realDbPath) || !sameResolvedPath(realDbPath, dbPath))
  ) {
    return {
      ok: false,
      dbStatus: 'symlink',
      error: `coding database escaped state directory boundary: ${realDbPath}`,
    };
  }

  let db: DatabaseSync | undefined;
  try {
    db = openReadOnlySqlite(realDbPath);

    const quickCheck = db.prepare('PRAGMA quick_check(1)').get() as
      | { readonly quick_check?: unknown }
      | undefined;
    if (quickCheck?.quick_check !== 'ok') {
      return {
        ok: false,
        dbStatus: 'corrupt',
        error: `sqlite quick_check failed: ${String(quickCheck?.quick_check ?? 'unknown')}`,
      };
    }

    const tableRow = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'coding'")
      .get() as { readonly name?: unknown } | undefined;
    if (tableRow?.name !== 'coding') {
      return {
        ok: false,
        dbStatus: 'invalid_schema',
        error: 'coding database is missing the required `coding` table',
      };
    }

    const rows = db.prepare('SELECT id, snapshot FROM coding').all() as Array<{
      readonly id?: unknown;
      readonly snapshot?: unknown;
    }>;

    const records = new Map<string, CodingDbRecord>();
    for (const row of rows) {
      if (typeof row.id !== 'string' || typeof row.snapshot !== 'string') {
        return {
          ok: false,
          dbStatus: 'corrupt',
          error: 'coding table contains non-text id or snapshot row',
        };
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(row.snapshot);
      } catch (parseError) {
        return {
          ok: false,
          dbStatus: 'corrupt',
          error: `corrupt snapshot JSON for ${row.id}: ${formatError(parseError)}`,
        };
      }
      if (!isPlainRecord(parsed)) {
        return {
          ok: false,
          dbStatus: 'corrupt',
          error: `snapshot for ${row.id} is not a JSON object`,
        };
      }
      if (typeof parsed.status !== 'string' || parsed.status.trim().length === 0) {
        return {
          ok: false,
          dbStatus: 'corrupt',
          error: `snapshot for ${row.id} is missing a valid status string`,
        };
      }
      if (parsed.sessionId !== undefined && parsed.sessionId !== row.id) {
        return {
          ok: false,
          dbStatus: 'corrupt',
          error: `snapshot sessionId mismatch for row ${row.id}`,
        };
      }
      records.set(row.id, {
        jobId: row.id,
        status: parsed.status.trim(),
        hasPendingApproval: parsed.pendingApproval != null,
        endedAtMs: parseIsoTimestampMs(parsed.endedAt),
        updatedAtMs: parseIsoTimestampMs(parsed.updatedAt),
      });
    }

    return { ok: true, dbStatus: 'ok', records };
  } catch (error) {
    const message = formatError(error);
    const code = getErrorCode(error);
    if (/not a database|malformed|corrupt|disk image|database schema/i.test(message)) {
      return { ok: false, dbStatus: 'corrupt', error: message };
    }
    if (code === 'ENOENT' || /unable to open database file/i.test(message)) {
      return { ok: false, dbStatus: 'unreadable', error: message };
    }
    return { ok: false, dbStatus: 'corrupt', error: message };
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close error on already-failed handles
    }
  }
}

/**
 * Iteratively measure total regular-file bytes and maximum mtime inside `dirRealPath`.
 * Never follows symlinks or junctions inside the directory tree.
 */
async function measureDirTree(
  dirRealPath: string,
): Promise<{ readonly bytes: number; readonly newestMtimeMs: number }> {
  const rootStat = await lstat(dirRealPath);
  let bytes = 0;
  let newestMtimeMs = rootStat.mtimeMs;
  const stack: string[] = [dirRealPath];

  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch (error) {
      if (getErrorCode(error) === 'ENOENT') continue;
      throw error;
    }
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      let st;
      try {
        st = await lstat(fullPath);
      } catch (error) {
        if (getErrorCode(error) === 'ENOENT') continue;
        throw error;
      }
      if (st.mtimeMs > newestMtimeMs) {
        newestMtimeMs = st.mtimeMs;
      }
      if (st.isSymbolicLink()) {
        // Never follow symlinks/junctions when measuring size.
        continue;
      }
      if (st.isDirectory()) {
        stack.push(fullPath);
      } else if (st.isFile()) {
        bytes += st.size;
      }
    }
  }

  return { bytes, newestMtimeMs };
}

async function resolveOptionalRootDir(
  dirPath: string,
): Promise<
  | { readonly status: 'ok'; readonly realPath: string }
  | { readonly status: 'missing' }
  | { readonly status: 'invalid'; readonly reason: 'symlink_or_junction' | 'not_directory'; readonly detail: string }
> {
  let stat;
  try {
    stat = await lstat(dirPath);
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') return { status: 'missing' };
    throw error;
  }
  if (stat.isSymbolicLink()) {
    return {
      status: 'invalid',
      reason: 'symlink_or_junction',
      detail: `root directory must not be a symlink/junction: ${dirPath}`,
    };
  }
  if (!stat.isDirectory()) {
    return {
      status: 'invalid',
      reason: 'not_directory',
      detail: `root path is not a directory: ${dirPath}`,
    };
  }
  return { status: 'ok', realPath: await realpath(dirPath) };
}

function buildFailSafeResult(params: {
  readonly dryRun: boolean;
  readonly dbStatus: Exclude<CodingGcDbStatus, 'ok'>;
  readonly dbPath: string;
  readonly dbError: string;
  readonly workspaceDir: string;
  readonly stateDir: string;
  readonly nowMs: number;
  readonly maxAgeMs: number;
  readonly minGraceMs: number;
  readonly maxBytes: number | null;
  readonly skipped?: readonly CodingGcSkippedEntry[];
}): CodingGcResult {
  return {
    ok: false,
    dryRun: params.dryRun,
    abortedSafe: true,
    dbStatus: params.dbStatus,
    dbPath: params.dbPath,
    dbError: params.dbError,
    workspaceDir: params.workspaceDir,
    stateDir: params.stateDir,
    nowIso: new Date(params.nowMs).toISOString(),
    maxAgeMs: params.maxAgeMs,
    minGraceMs: params.minGraceMs,
    maxBytes: params.maxBytes,
    scannedJobs: 0,
    totalBytesBefore: 0,
    totalBytesAfter: 0,
    projectedBytesAfter: 0,
    wouldReclaimBytes: 0,
    reclaimedBytes: 0,
    watermarkSatisfied: params.maxBytes === null,
    plannedDeletes: [],
    deletedJobs: [],
    skipped: [
      ...(params.skipped ?? []),
      {
        jobId: null,
        path: params.dbPath,
        kind: 'root',
        dbStatus: null,
        reason: 'db_fail_safe',
        bytes: 0,
        detail: params.dbError,
      },
    ],
    errors: [params.dbError],
  };
}

/**
 * Safely garbage-collect expired or over-watermark coding workspaces
 * (`/workspace/projects/<jobId>`), deliveries (`/workspace/<jobId>/delivery`),
 * and pi-coding agent state (`/data/pi-state/pi-coding/<jobId>`).
 *
 * Strictly opens `coding.sqlite` read-only and fails safe (zero deletions)
 * whenever the database is missing, corrupt, symlinked, or unreadable.
 */
export async function runCodingGc(options: CodingGcOptions): Promise<CodingGcResult> {
  const workspaceInput = options.workspaceDir?.trim();
  const stateInput = options.stateDir?.trim();
  if (!workspaceInput) throw new Error('workspaceDir is required');
  if (!stateInput) throw new Error('stateDir is required');

  const workspaceResolved = path.resolve(workspaceInput);
  const stateResolved = path.resolve(stateInput);
  const explicitDb = options.dbPath?.trim();
  const maxAgeMs = assertNonNegativeFinite(
    options.maxAgeMs ?? DEFAULT_CODING_GC_TTL_MS,
    'maxAgeMs',
  );
  const minGraceMs = assertNonNegativeFinite(
    options.minGraceMs ?? DEFAULT_CODING_GC_MIN_GRACE_MS,
    'minGraceMs',
  );
  const maxBytes =
    options.maxBytes === undefined
      ? null
      : assertNonNegativeFinite(options.maxBytes, 'maxBytes');
  const dryRun = options.dryRun === true;
  const nowMs = assertNonNegativeFinite(options.nowMs ?? Date.now(), 'nowMs');

  const stateRootCheck = await resolveOptionalRootDir(stateResolved);
  const defaultDbPath = path.join(
    stateRootCheck.status === 'ok' ? stateRootCheck.realPath : stateResolved,
    'coding.sqlite',
  );
  const dbPathResolved = explicitDb ? path.resolve(explicitDb) : defaultDbPath;

  if (stateRootCheck.status === 'invalid') {
    return buildFailSafeResult({
      dryRun,
      dbStatus: stateRootCheck.reason === 'symlink_or_junction' ? 'symlink' : 'unreadable',
      dbPath: dbPathResolved,
      dbError: stateRootCheck.detail,
      workspaceDir: workspaceResolved,
      stateDir: stateResolved,
      nowMs,
      maxAgeMs,
      minGraceMs,
      maxBytes,
    });
  }

  if (stateRootCheck.status === 'missing' && !explicitDb) {
    return buildFailSafeResult({
      dryRun,
      dbStatus: 'missing',
      dbPath: dbPathResolved,
      dbError: `state directory does not exist: ${stateResolved}`,
      workspaceDir: workspaceResolved,
      stateDir: stateResolved,
      nowMs,
      maxAgeMs,
      minGraceMs,
      maxBytes,
    });
  }

  const dbOutcome = await loadCodingDbReadOnly(
    dbPathResolved,
    explicitDb ? null : stateRootCheck.status === 'ok' ? stateRootCheck.realPath : null,
  );
  if (!dbOutcome.ok) {
    return buildFailSafeResult({
      dryRun,
      dbStatus: dbOutcome.dbStatus,
      dbPath: dbPathResolved,
      dbError: dbOutcome.error,
      workspaceDir: workspaceResolved,
      stateDir: stateResolved,
      nowMs,
      maxAgeMs,
      minGraceMs,
      maxBytes,
    });
  }

  const dbRecords = dbOutcome.records;
  const skipped: CodingGcSkippedEntry[] = [];
  const errors: string[] = [];
  const jobsMap = new Map<string, DiscoveredJob>();

  const attachTarget = (jobId: string, target: DiscoveredTarget): void => {
    let entry = jobsMap.get(jobId);
    if (!entry) {
      entry = { jobId, targets: [] };
      jobsMap.set(jobId, entry);
    }
    entry.targets.push(target);
  };

  // 1. Scan workspaceDir: `/workspace/projects/<jobId>` and `/workspace/<jobId>/delivery`
  const workspaceRootCheck = await resolveOptionalRootDir(workspaceResolved);
  let realWorkspaceDir: string | null = null;
  if (workspaceRootCheck.status === 'invalid') {
    errors.push(workspaceRootCheck.detail);
    skipped.push({
      jobId: null,
      path: workspaceResolved,
      kind: 'root',
      dbStatus: null,
      reason: workspaceRootCheck.reason,
      bytes: 0,
      detail: workspaceRootCheck.detail,
    });
  } else if (workspaceRootCheck.status === 'ok') {
    realWorkspaceDir = workspaceRootCheck.realPath;

    // 1a. `/workspace/projects/<jobId>`
    const projectsCheck = await inspectContainedDir(realWorkspaceDir, ['projects']);
    if (projectsCheck.status === 'rejected') {
      skipped.push({
        jobId: null,
        path: projectsCheck.path,
        kind: 'root',
        dbStatus: null,
        reason: projectsCheck.reason,
        bytes: 0,
        detail: projectsCheck.detail,
      });
    } else if (projectsCheck.status === 'ok') {
      const projectEntries = await readdir(projectsCheck.realPath, { withFileTypes: true });
      for (const entry of projectEntries) {
        if (!CODING_JOB_ID_RE.test(entry.name)) {
          skipped.push({
            jobId: null,
            path: path.join(projectsCheck.realPath, entry.name),
            kind: 'project',
            dbStatus: null,
            reason: 'invalid_job_id',
            bytes: 0,
            detail: `ignoring non-job entry in projects/: ${entry.name}`,
          });
          continue;
        }
        const check = await inspectContainedDir(realWorkspaceDir, ['projects', entry.name]);
        if (check.status === 'missing') continue;
        if (check.status === 'rejected') {
          skipped.push({
            jobId: entry.name,
            path: check.path,
            kind: 'project',
            dbStatus: dbRecords.get(entry.name)?.status ?? null,
            reason: check.reason,
            bytes: 0,
            detail: check.detail,
          });
          continue;
        }
        try {
          const stats = await measureDirTree(check.realPath);
          attachTarget(entry.name, {
            kind: 'project',
            rootReal: realWorkspaceDir,
            segments: ['projects', entry.name],
            path: check.realPath,
            bytes: stats.bytes,
            newestMtimeMs: stats.newestMtimeMs,
          });
        } catch (error) {
          const detail = formatError(error);
          errors.push(`failed to measure ${check.realPath}: ${detail}`);
          skipped.push({
            jobId: entry.name,
            path: check.realPath,
            kind: 'project',
            dbStatus: dbRecords.get(entry.name)?.status ?? null,
            reason: 'read_error',
            bytes: 0,
            detail,
          });
        }
      }
    }

    // 1b. `/workspace/<jobId>/delivery`
    const workspaceEntries = await readdir(realWorkspaceDir, { withFileTypes: true });
    for (const entry of workspaceEntries) {
      if (!CODING_JOB_ID_RE.test(entry.name)) {
        // Expected siblings like `projects`, `repo`, `.logs`, `wt-*` are left untouched.
        continue;
      }
      const jobDirCheck = await inspectContainedDir(realWorkspaceDir, [entry.name]);
      if (jobDirCheck.status === 'missing') continue;
      if (jobDirCheck.status === 'rejected') {
        skipped.push({
          jobId: entry.name,
          path: jobDirCheck.path,
          kind: 'delivery',
          dbStatus: dbRecords.get(entry.name)?.status ?? null,
          reason: jobDirCheck.reason,
          bytes: 0,
          detail: jobDirCheck.detail,
        });
        continue;
      }
      const deliveryCheck = await inspectContainedDir(realWorkspaceDir, [entry.name, 'delivery']);
      if (deliveryCheck.status === 'missing') {
        // Could be a non-delivery pi-durable session directory; leave untouched.
        continue;
      }
      if (deliveryCheck.status === 'rejected') {
        skipped.push({
          jobId: entry.name,
          path: deliveryCheck.path,
          kind: 'delivery',
          dbStatus: dbRecords.get(entry.name)?.status ?? null,
          reason: deliveryCheck.reason,
          bytes: 0,
          detail: deliveryCheck.detail,
        });
        continue;
      }
      try {
        const stats = await measureDirTree(deliveryCheck.realPath);
        attachTarget(entry.name, {
          kind: 'delivery',
          rootReal: realWorkspaceDir,
          segments: [entry.name, 'delivery'],
          path: deliveryCheck.realPath,
          bytes: stats.bytes,
          newestMtimeMs: stats.newestMtimeMs,
        });
      } catch (error) {
        const detail = formatError(error);
        errors.push(`failed to measure ${deliveryCheck.realPath}: ${detail}`);
        skipped.push({
          jobId: entry.name,
          path: deliveryCheck.realPath,
          kind: 'delivery',
          dbStatus: dbRecords.get(entry.name)?.status ?? null,
          reason: 'read_error',
          bytes: 0,
          detail,
        });
      }
    }
  }

  // 2. Scan stateDir: `/data/pi-state/pi-coding/<jobId>`
  const realStateDir = stateRootCheck.status === 'ok' ? stateRootCheck.realPath : null;
  if (realStateDir !== null) {
    const piCodingCheck = await inspectContainedDir(realStateDir, ['pi-coding']);
    if (piCodingCheck.status === 'rejected') {
      skipped.push({
        jobId: null,
        path: piCodingCheck.path,
        kind: 'root',
        dbStatus: null,
        reason: piCodingCheck.reason,
        bytes: 0,
        detail: piCodingCheck.detail,
      });
    } else if (piCodingCheck.status === 'ok') {
      const stateEntries = await readdir(piCodingCheck.realPath, { withFileTypes: true });
      for (const entry of stateEntries) {
        if (!CODING_JOB_ID_RE.test(entry.name)) {
          skipped.push({
            jobId: null,
            path: path.join(piCodingCheck.realPath, entry.name),
            kind: 'pi_state',
            dbStatus: null,
            reason: 'invalid_job_id',
            bytes: 0,
            detail: `ignoring non-job entry in pi-coding/: ${entry.name}`,
          });
          continue;
        }
        const check = await inspectContainedDir(realStateDir, ['pi-coding', entry.name]);
        if (check.status === 'missing') continue;
        if (check.status === 'rejected') {
          skipped.push({
            jobId: entry.name,
            path: check.path,
            kind: 'pi_state',
            dbStatus: dbRecords.get(entry.name)?.status ?? null,
            reason: check.reason,
            bytes: 0,
            detail: check.detail,
          });
          continue;
        }
        try {
          const stats = await measureDirTree(check.realPath);
          attachTarget(entry.name, {
            kind: 'pi_state',
            rootReal: realStateDir,
            segments: ['pi-coding', entry.name],
            path: check.realPath,
            bytes: stats.bytes,
            newestMtimeMs: stats.newestMtimeMs,
          });
        } catch (error) {
          const detail = formatError(error);
          errors.push(`failed to measure ${check.realPath}: ${detail}`);
          skipped.push({
            jobId: entry.name,
            path: check.realPath,
            kind: 'pi_state',
            dbStatus: dbRecords.get(entry.name)?.status ?? null,
            reason: 'read_error',
            bytes: 0,
            detail,
          });
        }
      }
    }
  }

  // 3. Classify discovered jobs into Phase 1 TTL deletes, Phase 2 watermark candidates, or protected skips
  const discoveredJobs = [...jobsMap.values()].sort((a, b) => a.jobId.localeCompare(b.jobId));
  let totalBytesBefore = 0;

  interface PlannedJobInternal {
    readonly job: DiscoveredJob;
    readonly dbStatus: string | null;
    readonly reason: CodingGcDeleteReason;
    readonly ageMs: number;
    readonly bytes: number;
  }

  const plannedInternal: PlannedJobInternal[] = [];
  const watermarkCandidates: WatermarkCandidate[] = [];

  const pushSkippedJob = (
    job: DiscoveredJob,
    dbStatus: string | null,
    reason: CodingGcSkipReason,
    detail?: string,
  ): void => {
    for (const target of job.targets) {
      skipped.push({
        jobId: job.jobId,
        path: target.path,
        kind: target.kind,
        dbStatus,
        reason,
        bytes: target.bytes,
        ...(detail ? { detail } : {}),
      });
    }
  };

  for (const job of discoveredJobs) {
    let jobBytes = 0;
    let newestFsMtimeMs = 0;
    for (const target of job.targets) {
      jobBytes += target.bytes;
      if (target.newestMtimeMs > newestFsMtimeMs) {
        newestFsMtimeMs = target.newestMtimeMs;
      }
    }
    totalBytesBefore += jobBytes;

    const record = dbRecords.get(job.jobId);
    if (record) {
      if (!TERMINAL_CODING_STATUSES.has(record.status)) {
        pushSkippedJob(job, record.status, 'non_terminal', `status=${record.status}`);
        continue;
      }
      if (record.hasPendingApproval) {
        pushSkippedJob(job, record.status, 'pending_approval', 'snapshot has pendingApproval');
        continue;
      }

      const completedAtMs = record.endedAtMs ?? record.updatedAtMs ?? newestFsMtimeMs;
      const ageMs = nowMs - completedAtMs;
      if (ageMs < 0) {
        pushSkippedJob(job, record.status, 'future_timestamp', `ageMs=${Math.round(ageMs)}`);
        continue;
      }
      if (ageMs < minGraceMs) {
        pushSkippedJob(job, record.status, 'within_grace', `ageMs=${Math.round(ageMs)} < minGraceMs=${minGraceMs}`);
        continue;
      }
      if (ageMs >= maxAgeMs) {
        plannedInternal.push({
          job,
          dbStatus: record.status,
          reason: 'expired_ttl',
          ageMs,
          bytes: jobBytes,
        });
        continue;
      }
      watermarkCandidates.push({
        job,
        dbStatus: record.status,
        completedAtMs,
        newestFsMtimeMs,
        ageMs,
        bytes: jobBytes,
      });
    } else {
      // Unknown jobId (not present in healthy coding.sqlite)
      const ageMs = nowMs - newestFsMtimeMs;
      if (ageMs < 0) {
        pushSkippedJob(job, null, 'future_timestamp', `ageMs=${Math.round(ageMs)}`);
        continue;
      }
      if (ageMs < minGraceMs) {
        pushSkippedJob(
          job,
          null,
          'unknown_within_grace',
          `unknown jobId within safety grace window (ageMs=${Math.round(ageMs)} < minGraceMs=${minGraceMs})`,
        );
        continue;
      }
      if (ageMs >= maxAgeMs) {
        plannedInternal.push({
          job,
          dbStatus: null,
          reason: 'orphan_expired_ttl',
          ageMs,
          bytes: jobBytes,
        });
        continue;
      }
      pushSkippedJob(
        job,
        null,
        'unknown_within_ttl',
        `unknown jobId retained until TTL expires (ageMs=${Math.round(ageMs)} < maxAgeMs=${maxAgeMs})`,
      );
    }
  }

  // 4. Phase 2: Optional disk-watermark pruning (oldest confirmed terminal jobs first)
  let projectedBytesAfter = totalBytesBefore;
  for (const item of plannedInternal) {
    projectedBytesAfter -= item.bytes;
  }

  watermarkCandidates.sort(
    (a, b) =>
      a.completedAtMs - b.completedAtMs ||
      a.newestFsMtimeMs - b.newestFsMtimeMs ||
      a.job.jobId.localeCompare(b.job.jobId),
  );

  for (const candidate of watermarkCandidates) {
    if (maxBytes !== null && projectedBytesAfter > maxBytes) {
      plannedInternal.push({
        job: candidate.job,
        dbStatus: candidate.dbStatus,
        reason: 'disk_watermark',
        ageMs: candidate.ageMs,
        bytes: candidate.bytes,
      });
      projectedBytesAfter -= candidate.bytes;
    } else {
      pushSkippedJob(
        candidate.job,
        candidate.dbStatus,
        'within_ttl',
        `ageMs=${Math.round(candidate.ageMs)} < maxAgeMs=${maxAgeMs}`,
      );
    }
  }

  const wouldReclaimBytes = totalBytesBefore - projectedBytesAfter;

  // 5. Execute deletions (never mutates filesystem when dryRun=true)
  const plannedDeletes: CodingGcJobAction[] = [];
  const deletedJobs: CodingGcJobAction[] = [];
  let reclaimedBytes = 0;

  for (const item of plannedInternal) {
    const publicTargets: CodingGcTargetEntry[] = item.job.targets.map((t) => ({
      kind: t.kind,
      path: t.path,
      bytes: t.bytes,
    }));

    if (dryRun) {
      plannedDeletes.push({
        jobId: item.job.jobId,
        dbStatus: item.dbStatus,
        reason: item.reason,
        ageMs: item.ageMs,
        bytes: item.bytes,
        targets: publicTargets,
        deleted: false,
      });
      continue;
    }

    let jobReclaimedBytes = 0;
    let allTargetsDeleted = true;
    const actuallyDeletedTargets: CodingGcTargetEntry[] = [];

    for (const target of item.job.targets) {
      // Re-verify boundary & non-symlink right before rm (TOCTOU defense).
      let recheck: ContainedDirCheck;
      try {
        recheck = await inspectContainedDir(target.rootReal, target.segments);
      } catch (error) {
        allTargetsDeleted = false;
        const detail = formatError(error);
        errors.push(`failed to re-verify ${target.path}: ${detail}`);
        skipped.push({
          jobId: item.job.jobId,
          path: target.path,
          kind: target.kind,
          dbStatus: item.dbStatus,
          reason: 'read_error',
          bytes: target.bytes,
          detail,
        });
        continue;
      }

      if (recheck.status === 'missing') {
        continue;
      }
      if (recheck.status === 'rejected' || !sameResolvedPath(recheck.realPath, target.path)) {
        allTargetsDeleted = false;
        const reason =
          recheck.status === 'rejected' ? recheck.reason : 'path_outside_boundary';
        const detail =
          recheck.status === 'rejected'
            ? recheck.detail
            : `path changed prior to deletion (${recheck.realPath})`;
        errors.push(`refused to delete ${target.path}: ${detail}`);
        skipped.push({
          jobId: item.job.jobId,
          path: target.path,
          kind: target.kind,
          dbStatus: item.dbStatus,
          reason,
          bytes: target.bytes,
          detail,
        });
        continue;
      }

      try {
        await rm(recheck.realPath, { recursive: true, force: true, maxRetries: 3 });
        jobReclaimedBytes += target.bytes;
        actuallyDeletedTargets.push({
          kind: target.kind,
          path: target.path,
          bytes: target.bytes,
        });

        // If we removed `<workspace>/<jobId>/delivery`, safely remove the empty
        // parent `<workspace>/<jobId>` ONLY when it contains nothing else.
        if (target.kind === 'delivery' && realWorkspaceDir !== null) {
          const parentCheck = await inspectContainedDir(realWorkspaceDir, [item.job.jobId]);
          if (parentCheck.status === 'ok') {
            try {
              const remaining = await readdir(parentCheck.realPath);
              if (remaining.length === 0) {
                await rmdir(parentCheck.realPath);
              }
            } catch {
              // Non-empty or already removed — preserve safely.
            }
          }
        }
      } catch (error) {
        allTargetsDeleted = false;
        const detail = formatError(error);
        errors.push(`failed to delete ${target.path}: ${detail}`);
      }
    }

    reclaimedBytes += jobReclaimedBytes;
    const action: CodingGcJobAction = {
      jobId: item.job.jobId,
      dbStatus: item.dbStatus,
      reason: item.reason,
      ageMs: item.ageMs,
      bytes: item.bytes,
      targets: publicTargets,
      deleted: allTargetsDeleted && actuallyDeletedTargets.length > 0,
    };
    plannedDeletes.push(action);
    if (actuallyDeletedTargets.length > 0) {
      deletedJobs.push({
        ...action,
        bytes: jobReclaimedBytes,
        targets: actuallyDeletedTargets,
        deleted: true,
      });
    }
  }

  const totalBytesAfter = totalBytesBefore - reclaimedBytes;
  const effectiveAfterBytes = dryRun ? projectedBytesAfter : totalBytesAfter;
  const watermarkSatisfied = maxBytes === null ? true : effectiveAfterBytes <= maxBytes;

  return {
    ok: errors.length === 0,
    dryRun,
    abortedSafe: false,
    dbStatus: 'ok',
    dbPath: dbPathResolved,
    dbError: null,
    workspaceDir: realWorkspaceDir ?? workspaceResolved,
    stateDir: realStateDir ?? stateResolved,
    nowIso: new Date(nowMs).toISOString(),
    maxAgeMs,
    minGraceMs,
    maxBytes,
    scannedJobs: discoveredJobs.length,
    totalBytesBefore,
    totalBytesAfter,
    projectedBytesAfter,
    wouldReclaimBytes,
    reclaimedBytes,
    watermarkSatisfied,
    plannedDeletes,
    deletedJobs,
    skipped,
    errors,
  };
}
