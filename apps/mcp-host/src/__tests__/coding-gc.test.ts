import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CODING_JOB_ID_RE,
  DEFAULT_CODING_GC_MIN_GRACE_MS,
  DEFAULT_CODING_GC_TTL_MS,
  TERMINAL_CODING_STATUSES,
  runCodingGc,
} from '../coding-gc.js';
import { openDriverIndexDb } from '../durable-driver.js';

const HOUR_MS = 60 * 60 * 1000;
const DIR_LINK_TYPE: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir';

interface TestEnv {
  readonly root: string;
  readonly workspaceDir: string;
  readonly stateDir: string;
  readonly dbPath: string;
  readonly outsideDir: string;
}

const tempRoots: string[] = [];

afterEach(async () => {
  for (const dir of tempRoots.splice(0)) {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

async function createTestEnv(options: { initDb?: boolean } = {}): Promise<TestEnv> {
  const root = await mkdtemp(path.join(tmpdir(), 'neeko-coding-gc-test-'));
  tempRoots.push(root);
  const workspaceDir = path.join(root, 'workspace');
  const stateDir = path.join(root, 'pi-state');
  const outsideDir = path.join(root, 'outside-secret');
  const dbPath = path.join(stateDir, 'coding.sqlite');
  await mkdir(workspaceDir, { recursive: true });
  await mkdir(stateDir, { recursive: true });
  await mkdir(outsideDir, { recursive: true });
  await writeFile(path.join(outsideDir, 'keep.txt'), 'must-never-be-deleted', 'utf8');

  if (options.initDb !== false) {
    const db = openDriverIndexDb(dbPath);
    try {
      db.exec('CREATE TABLE IF NOT EXISTS coding (id TEXT PRIMARY KEY, snapshot TEXT NOT NULL)');
    } finally {
      db.close();
    }
  }

  return { root, workspaceDir, stateDir, dbPath, outsideDir };
}

function insertCodingRow(
  dbPath: string,
  id: string,
  snapshot: Record<string, unknown>,
): void {
  const db = openDriverIndexDb(dbPath);
  try {
    db.prepare('INSERT OR REPLACE INTO coding (id, snapshot) VALUES (?, ?)').run(
      id,
      JSON.stringify(snapshot),
    );
  } finally {
    db.close();
  }
}

async function seedJobArtifacts(
  env: TestEnv,
  jobId: string,
  opts: {
    readonly projectBytes?: number;
    readonly deliveryBytes?: number;
    readonly stateBytes?: number;
    readonly mtimeMs?: number;
    readonly extraSiblingFile?: string;
  } = {},
): Promise<{
  readonly projectDir?: string;
  readonly deliveryDir?: string;
  readonly jobWrapperDir?: string;
  readonly piStateDir?: string;
}> {
  const created: {
    projectDir?: string;
    deliveryDir?: string;
    jobWrapperDir?: string;
    piStateDir?: string;
  } = {};

  const touchTree = async (dir: string, mtimeMs: number): Promise<void> => {
    const t = new Date(mtimeMs);
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await touchTree(full, mtimeMs);
      } else {
        await utimes(full, t, t);
      }
    }
    await utimes(dir, t, t);
  };

  if (opts.projectBytes !== undefined) {
    const projectDir = path.join(env.workspaceDir, 'projects', jobId);
    await mkdir(projectDir, { recursive: true });
    await writeFile(path.join(projectDir, 'work.bin'), Buffer.alloc(opts.projectBytes, 0x61));
    if (opts.mtimeMs !== undefined) await touchTree(projectDir, opts.mtimeMs);
    created.projectDir = projectDir;
  }
  if (opts.deliveryBytes !== undefined) {
    const jobWrapperDir = path.join(env.workspaceDir, jobId);
    const deliveryDir = path.join(jobWrapperDir, 'delivery');
    await mkdir(deliveryDir, { recursive: true });
    await writeFile(path.join(deliveryDir, 'changes.patch'), Buffer.alloc(opts.deliveryBytes, 0x62));
    if (opts.extraSiblingFile) {
      await writeFile(path.join(jobWrapperDir, opts.extraSiblingFile), 'preserve-sibling', 'utf8');
    }
    if (opts.mtimeMs !== undefined) await touchTree(deliveryDir, opts.mtimeMs);
    created.deliveryDir = deliveryDir;
    created.jobWrapperDir = jobWrapperDir;
  }
  if (opts.stateBytes !== undefined) {
    const piStateDir = path.join(env.stateDir, 'pi-coding', jobId);
    await mkdir(piStateDir, { recursive: true });
    await writeFile(path.join(piStateDir, 'models.json'), Buffer.alloc(opts.stateBytes, 0x63));
    if (opts.mtimeMs !== undefined) await touchTree(piStateDir, opts.mtimeMs);
    created.piStateDir = piStateDir;
  }

  return created;
}

describe('coding-gc safety invariants', () => {
  it('exports strict jobId regex, defaults, and terminal allowlist', () => {
    expect(CODING_JOB_ID_RE.test('job_12_deadbeef')).toBe(true);
    expect(CODING_JOB_ID_RE.test('../job_12_deadbeef')).toBe(false);
    expect(CODING_JOB_ID_RE.test('job_12_DEADBEEF')).toBe(false);
    expect(DEFAULT_CODING_GC_TTL_MS).toBe(72 * HOUR_MS);
    expect(DEFAULT_CODING_GC_MIN_GRACE_MS).toBe(HOUR_MS);
    expect([...TERMINAL_CODING_STATUSES].sort()).toEqual([
      'cancelled',
      'completed',
      'exited',
      'failed',
      'timed_out',
    ]);
  });

  it('strictly skips every non-terminal status and pendingApproval job even under zero TTL and zero maxBytes', async () => {
    const env = await createTestEnv();
    const nowMs = Date.parse('2026-12-20T12:00:00.000Z');
    const ancient = '2020-01-01T00:00:00.000Z';

    const protectedCases = [
      { id: 'job_1_11111111', status: 'running', pendingApproval: null },
      { id: 'job_2_22222222', status: 'queued', pendingApproval: null },
      { id: 'job_3_33333333', status: 'submitted', pendingApproval: null },
      { id: 'job_4_44444444', status: 'waiting_approval', pendingApproval: null },
      { id: 'job_5_55555555', status: 'waiting_input', pendingApproval: null },
      { id: 'job_6_66666666', status: 'need_approval', pendingApproval: null },
      { id: 'job_7_77777777', status: 'idle', pendingApproval: null },
      { id: 'job_8_88888888', status: 'RUNNING', pendingApproval: null },
      { id: 'job_9_99999999', status: 'unknown_future_state', pendingApproval: null },
      {
        id: 'job_10_aaaaaaaa',
        status: 'exited',
        pendingApproval: { approvalId: 'app_1', actionType: 'git.push' },
      },
    ] as const;

    const seeded = [];
    for (const item of protectedCases) {
      insertCodingRow(env.dbPath, item.id, {
        sessionId: item.id,
        status: item.status,
        pendingApproval: item.pendingApproval,
        startedAt: ancient,
        updatedAt: ancient,
        endedAt: ancient,
      });
      seeded.push(
        await seedJobArtifacts(env, item.id, {
          projectBytes: 1_024,
          deliveryBytes: 512,
          stateBytes: 256,
          mtimeMs: Date.parse(ancient),
        }),
      );
    }

    const result = await runCodingGc({
      workspaceDir: env.workspaceDir,
      stateDir: env.stateDir,
      maxAgeMs: 0,
      minGraceMs: 0,
      maxBytes: 0,
      dryRun: false,
      nowMs,
    });

    expect(result.ok).toBe(true);
    expect(result.abortedSafe).toBe(false);
    expect(result.scannedJobs).toBe(protectedCases.length);
    expect(result.plannedDeletes).toEqual([]);
    expect(result.deletedJobs).toEqual([]);
    expect(result.reclaimedBytes).toBe(0);
    expect(result.watermarkSatisfied).toBe(false);

    // Every single protected artifact must still exist on disk
    for (const paths of seeded) {
      expect(fs.existsSync(paths.projectDir!)).toBe(true);
      expect(fs.existsSync(paths.deliveryDir!)).toBe(true);
      expect(fs.existsSync(paths.piStateDir!)).toBe(true);
    }

    const pendingSkip = result.skipped.find((s) => s.jobId === 'job_10_aaaaaaaa');
    expect(pendingSkip?.reason).toBe('pending_approval');
    for (const item of protectedCases.slice(0, 9)) {
      expect(result.skipped.some((s) => s.jobId === item.id && s.reason === 'non_terminal')).toBe(
        true,
      );
    }
  });

  it('enforces exact TTL, minGraceMs, and future-timestamp boundaries and cleans up all 3 coding locations safely', async () => {
    const env = await createTestEnv();
    const nowMs = Date.parse('2026-12-20T12:00:00.000Z');
    const maxAgeMs = 24 * HOUR_MS;
    const minGraceMs = 2 * HOUR_MS;

    // 1. Expired exact boundary (age === maxAgeMs) -> DELETE (all 3 locations + empty wrapper)
    insertCodingRow(env.dbPath, 'job_1_aaaaaaaa', {
      sessionId: 'job_1_aaaaaaaa',
      status: 'exited',
      endedAt: new Date(nowMs - maxAgeMs).toISOString(),
      updatedAt: new Date(nowMs - maxAgeMs).toISOString(),
    });
    const exactExpired = await seedJobArtifacts(env, 'job_1_aaaaaaaa', {
      projectBytes: 2_000,
      deliveryBytes: 500,
      stateBytes: 300,
    });

    // 2. Expired failed job WITH sibling non-delivery file in /workspace/<jobId>/ -> delete delivery only, keep sibling
    insertCodingRow(env.dbPath, 'job_2_bbbbbbbb', {
      sessionId: 'job_2_bbbbbbbb',
      status: 'failed',
      endedAt: new Date(nowMs - 48 * HOUR_MS).toISOString(),
      updatedAt: new Date(nowMs - 48 * HOUR_MS).toISOString(),
    });
    const withSibling = await seedJobArtifacts(env, 'job_2_bbbbbbbb', {
      projectBytes: 1_000,
      deliveryBytes: 400,
      stateBytes: 200,
      extraSiblingFile: 'durable-notes.txt',
    });

    // 3. Just inside TTL (age === maxAgeMs - 1) -> KEEP (within_ttl)
    insertCodingRow(env.dbPath, 'job_3_cccccccc', {
      sessionId: 'job_3_cccccccc',
      status: 'cancelled',
      endedAt: new Date(nowMs - (maxAgeMs - 1)).toISOString(),
      updatedAt: new Date(nowMs - (maxAgeMs - 1)).toISOString(),
    });
    const insideTtl = await seedJobArtifacts(env, 'job_3_cccccccc', {
      projectBytes: 1_000,
      deliveryBytes: 200,
    });

    // 4. Inside minGraceMs (age === minGraceMs - 1) -> KEEP (within_grace)
    insertCodingRow(env.dbPath, 'job_4_dddddddd', {
      sessionId: 'job_4_dddddddd',
      status: 'completed',
      endedAt: new Date(nowMs - (minGraceMs - 1)).toISOString(),
      updatedAt: new Date(nowMs - (minGraceMs - 1)).toISOString(),
    });
    const insideGrace = await seedJobArtifacts(env, 'job_4_dddddddd', {
      projectBytes: 1_000,
    });

    // 5. Future timestamp (clock skew) -> KEEP (future_timestamp)
    insertCodingRow(env.dbPath, 'job_5_eeeeeeee', {
      sessionId: 'job_5_eeeeeeee',
      status: 'timed_out',
      endedAt: new Date(nowMs + 60_000).toISOString(),
      updatedAt: new Date(nowMs + 60_000).toISOString(),
    });
    const futureJob = await seedJobArtifacts(env, 'job_5_eeeeeeee', {
      projectBytes: 1_000,
    });

    // 6. Expired job containing a real git repo clone (tests read-only .git objects cleanup on Windows)
    const gitJobId = 'job_6_ffffffff';
    insertCodingRow(env.dbPath, gitJobId, {
      sessionId: gitJobId,
      status: 'exited',
      endedAt: new Date(nowMs - 72 * HOUR_MS).toISOString(),
    });
    const gitProjectDir = path.join(env.workspaceDir, 'projects', gitJobId);
    await mkdir(gitProjectDir, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: gitProjectDir });
    await writeFile(path.join(gitProjectDir, 'README.md'), 'clone\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: gitProjectDir });
    execFileSync(
      'git',
      ['-c', 'user.email=test@example.invalid', '-c', 'user.name=test', 'commit', '-qm', 'init'],
      { cwd: gitProjectDir },
    );
    execFileSync('git', ['gc', '--quiet'], { cwd: gitProjectDir });

    const result = await runCodingGc({
      workspaceDir: env.workspaceDir,
      stateDir: env.stateDir,
      maxAgeMs,
      minGraceMs,
      dryRun: false,
      nowMs,
    });

    expect(result.ok).toBe(true);
    expect(result.deletedJobs.map((j) => j.jobId).sort()).toEqual([
      'job_1_aaaaaaaa',
      'job_2_bbbbbbbb',
      'job_6_ffffffff',
    ]);
    expect(fs.existsSync(exactExpired.projectDir!)).toBe(false);
    expect(fs.existsSync(exactExpired.deliveryDir!)).toBe(false);
    expect(fs.existsSync(exactExpired.jobWrapperDir!)).toBe(false);
    expect(fs.existsSync(exactExpired.piStateDir!)).toBe(false);

    expect(fs.existsSync(withSibling.projectDir!)).toBe(false);
    expect(fs.existsSync(withSibling.deliveryDir!)).toBe(false);
    expect(fs.existsSync(withSibling.piStateDir!)).toBe(false);
    expect(fs.existsSync(path.join(withSibling.jobWrapperDir!, 'durable-notes.txt'))).toBe(true);

    expect(fs.existsSync(gitProjectDir)).toBe(false);

    expect(fs.existsSync(insideTtl.projectDir!)).toBe(true);
    expect(fs.existsSync(insideTtl.deliveryDir!)).toBe(true);
    expect(fs.existsSync(insideGrace.projectDir!)).toBe(true);
    expect(fs.existsSync(futureJob.projectDir!)).toBe(true);

    expect(result.skipped.some((s) => s.jobId === 'job_3_cccccccc' && s.reason === 'within_ttl')).toBe(true);
    expect(result.skipped.some((s) => s.jobId === 'job_4_dddddddd' && s.reason === 'within_grace')).toBe(true);
    expect(result.skipped.some((s) => s.jobId === 'job_5_eeeeeeee' && s.reason === 'future_timestamp')).toBe(true);
  });

  it('fails safe with zero deletions when coding.sqlite is missing, corrupt, empty, missing table, or has malformed rows', async () => {
    const nowMs = Date.parse('2026-12-20T12:00:00.000Z');
    const ancientMs = Date.parse('2020-01-01T00:00:00.000Z');

    // Case A: Missing coding.sqlite
    {
      const env = await createTestEnv({ initDb: false });
      const seeded = await seedJobArtifacts(env, 'job_1_aaaaaaaa', {
        projectBytes: 1_024,
        deliveryBytes: 512,
        stateBytes: 256,
        mtimeMs: ancientMs,
      });
      const res = await runCodingGc({
        workspaceDir: env.workspaceDir,
        stateDir: env.stateDir,
        maxAgeMs: 0,
        minGraceMs: 0,
        maxBytes: 0,
        nowMs,
      });
      expect(res.ok).toBe(false);
      expect(res.abortedSafe).toBe(true);
      expect(res.dbStatus).toBe('missing');
      expect(res.deletedJobs).toEqual([]);
      expect(fs.existsSync(seeded.projectDir!)).toBe(true);
      expect(fs.existsSync(seeded.deliveryDir!)).toBe(true);
      expect(fs.existsSync(seeded.piStateDir!)).toBe(true);
    }

    // Case B: Corrupt non-SQLite bytes
    {
      const env = await createTestEnv({ initDb: false });
      await writeFile(env.dbPath, 'this is definitely not a sqlite database', 'utf8');
      const seeded = await seedJobArtifacts(env, 'job_1_aaaaaaaa', {
        projectBytes: 1_024,
        mtimeMs: ancientMs,
      });
      const res = await runCodingGc({
        workspaceDir: env.workspaceDir,
        stateDir: env.stateDir,
        maxAgeMs: 0,
        minGraceMs: 0,
        nowMs,
      });
      expect(res.ok).toBe(false);
      expect(res.abortedSafe).toBe(true);
      expect(res.dbStatus).toBe('corrupt');
      expect(res.deletedJobs).toEqual([]);
      expect(fs.existsSync(seeded.projectDir!)).toBe(true);
    }

    // Case C: Empty 0-byte file / missing coding table
    {
      const env = await createTestEnv({ initDb: false });
      await writeFile(env.dbPath, '', 'utf8');
      const seeded = await seedJobArtifacts(env, 'job_1_aaaaaaaa', {
        projectBytes: 1_024,
        mtimeMs: ancientMs,
      });
      const res = await runCodingGc({
        workspaceDir: env.workspaceDir,
        stateDir: env.stateDir,
        maxAgeMs: 0,
        minGraceMs: 0,
        nowMs,
      });
      expect(res.ok).toBe(false);
      expect(res.abortedSafe).toBe(true);
      expect(res.dbStatus).toBe('invalid_schema');
      expect(res.deletedJobs).toEqual([]);
      expect(fs.existsSync(seeded.projectDir!)).toBe(true);
    }

    // Case D: Malformed JSON row in coding table aborts whole GC safely
    {
      const env = await createTestEnv();
      insertCodingRow(env.dbPath, 'job_1_aaaaaaaa', {
        sessionId: 'job_1_aaaaaaaa',
        status: 'exited',
        endedAt: '2020-01-01T00:00:00.000Z',
      });
      const db = openDriverIndexDb(env.dbPath);
      try {
        db.prepare('INSERT INTO coding (id, snapshot) VALUES (?, ?)').run(
          'job_2_bbbbbbbb',
          '{corrupt-json',
        );
      } finally {
        db.close();
      }
      const seeded = await seedJobArtifacts(env, 'job_1_aaaaaaaa', {
        projectBytes: 1_024,
        mtimeMs: ancientMs,
      });
      const res = await runCodingGc({
        workspaceDir: env.workspaceDir,
        stateDir: env.stateDir,
        maxAgeMs: 0,
        minGraceMs: 0,
        nowMs,
      });
      expect(res.ok).toBe(false);
      expect(res.abortedSafe).toBe(true);
      expect(res.dbStatus).toBe('corrupt');
      expect(res.deletedJobs).toEqual([]);
      expect(fs.existsSync(seeded.projectDir!)).toBe(true);
    }

    // Case E: Mismatched sessionId in coding table aborts safely
    {
      const env = await createTestEnv();
      insertCodingRow(env.dbPath, 'job_1_aaaaaaaa', {
        sessionId: 'job_9_99999999',
        status: 'exited',
        endedAt: '2020-01-01T00:00:00.000Z',
      });
      const seeded = await seedJobArtifacts(env, 'job_1_aaaaaaaa', {
        projectBytes: 1_024,
        mtimeMs: ancientMs,
      });
      const res = await runCodingGc({
        workspaceDir: env.workspaceDir,
        stateDir: env.stateDir,
        maxAgeMs: 0,
        minGraceMs: 0,
        nowMs,
      });
      expect(res.ok).toBe(false);
      expect(res.abortedSafe).toBe(true);
      expect(res.dbStatus).toBe('corrupt');
      expect(fs.existsSync(seeded.projectDir!)).toBe(true);
    }

    // Case F: Directory masquerading as coding.sqlite
    {
      const env = await createTestEnv({ initDb: false });
      await mkdir(env.dbPath, { recursive: true });
      const seeded = await seedJobArtifacts(env, 'job_1_aaaaaaaa', {
        projectBytes: 1_024,
        mtimeMs: ancientMs,
      });
      const res = await runCodingGc({
        workspaceDir: env.workspaceDir,
        stateDir: env.stateDir,
        maxAgeMs: 0,
        minGraceMs: 0,
        nowMs,
      });
      expect(res.ok).toBe(false);
      expect(res.abortedSafe).toBe(true);
      expect(res.dbStatus).toBe('unreadable');
      expect(fs.existsSync(seeded.projectDir!)).toBe(true);
    }
  });

  it('reads coding.sqlite strictly read-only alongside an active WAL writer without mutating it', async () => {
    const env = await createTestEnv({ initDb: false });
    const nowMs = Date.parse('2026-12-20T12:00:00.000Z');
    const rw = openDriverIndexDb(env.dbPath);
    try {
      rw.exec('PRAGMA journal_mode = WAL;');
      rw.exec('CREATE TABLE coding (id TEXT PRIMARY KEY, snapshot TEXT NOT NULL)');
      rw.prepare('INSERT INTO coding VALUES (?, ?)').run(
        'job_1_aaaaaaaa',
        JSON.stringify({
          sessionId: 'job_1_aaaaaaaa',
          status: 'exited',
          endedAt: new Date(nowMs - 100 * HOUR_MS).toISOString(),
        }),
      );
      rw.prepare('INSERT INTO coding VALUES (?, ?)').run(
        'job_2_bbbbbbbb',
        JSON.stringify({
          sessionId: 'job_2_bbbbbbbb',
          status: 'running',
          endedAt: null,
        }),
      );

      const expired = await seedJobArtifacts(env, 'job_1_aaaaaaaa', { projectBytes: 1_024 });
      const active = await seedJobArtifacts(env, 'job_2_bbbbbbbb', { projectBytes: 1_024 });

      const result = await runCodingGc({
        workspaceDir: env.workspaceDir,
        stateDir: env.stateDir,
        maxAgeMs: 24 * HOUR_MS,
        minGraceMs: HOUR_MS,
        nowMs,
      });

      expect(result.ok).toBe(true);
      expect(result.deletedJobs.map((j) => j.jobId)).toEqual(['job_1_aaaaaaaa']);
      expect(fs.existsSync(expired.projectDir!)).toBe(false);
      expect(fs.existsSync(active.projectDir!)).toBe(true);

      // SQLite rows must remain untouched (read-only contract)
      const countRow = rw.prepare('SELECT COUNT(*) AS cnt FROM coding').get() as { cnt: number };
      expect(countRow.cnt).toBe(2);
    } finally {
      rw.close();
    }
  });

  it('protects unknown jobIds inside safety grace window and TTL, pruning only stale orphans past both', async () => {
    const env = await createTestEnv();
    const nowMs = Date.parse('2026-12-20T12:00:00.000Z');
    const minGraceMs = 2 * HOUR_MS;
    const maxAgeMs = 24 * HOUR_MS;

    // 1. Unknown job within grace window -> PROTECTED even under maxBytes: 0
    const recentUnknown = await seedJobArtifacts(env, 'job_1_11111111', {
      projectBytes: 2_000,
      mtimeMs: nowMs - 30 * 60 * 1000,
    });

    // 2. Unknown job whose dir is old, except a nested file was just updated -> PROTECTED
    const nestedRecentUnknown = await seedJobArtifacts(env, 'job_2_22222222', {
      projectBytes: 2_000,
      mtimeMs: nowMs - 100 * HOUR_MS,
    });
    const recentFile = path.join(nestedRecentUnknown.projectDir!, 'recent.txt');
    await writeFile(recentFile, 'active-write', 'utf8');
    const recentDate = new Date(nowMs - 10 * 60 * 1000);
    await utimes(recentFile, recentDate, recentDate);
    const oldDirDate = new Date(nowMs - 100 * HOUR_MS);
    await utimes(nestedRecentUnknown.projectDir!, oldDirDate, oldDirDate);

    // 3. Unknown job past grace but within TTL -> PROTECTED from disk watermark
    const midUnknown = await seedJobArtifacts(env, 'job_3_33333333', {
      projectBytes: 2_000,
      mtimeMs: nowMs - 10 * HOUR_MS,
    });

    // 4. Unknown job past BOTH grace and TTL -> PRUNED as orphan_expired_ttl
    const staleUnknown = await seedJobArtifacts(env, 'job_4_44444444', {
      projectBytes: 2_000,
      deliveryBytes: 500,
      stateBytes: 250,
      mtimeMs: nowMs - 48 * HOUR_MS,
    });

    const result = await runCodingGc({
      workspaceDir: env.workspaceDir,
      stateDir: env.stateDir,
      maxAgeMs,
      minGraceMs,
      maxBytes: 0,
      nowMs,
    });

    expect(result.ok).toBe(true);
    expect(result.deletedJobs.map((j) => j.jobId)).toEqual(['job_4_44444444']);
    expect(result.deletedJobs[0]?.reason).toBe('orphan_expired_ttl');
    expect(fs.existsSync(staleUnknown.projectDir!)).toBe(false);
    expect(fs.existsSync(staleUnknown.deliveryDir!)).toBe(false);
    expect(fs.existsSync(staleUnknown.piStateDir!)).toBe(false);

    expect(fs.existsSync(recentUnknown.projectDir!)).toBe(true);
    expect(fs.existsSync(nestedRecentUnknown.projectDir!)).toBe(true);
    expect(fs.existsSync(midUnknown.projectDir!)).toBe(true);

    expect(
      result.skipped.some(
        (s) => s.jobId === 'job_1_11111111' && s.reason === 'unknown_within_grace',
      ),
    ).toBe(true);
    expect(
      result.skipped.some(
        (s) => s.jobId === 'job_2_22222222' && s.reason === 'unknown_within_grace',
      ),
    ).toBe(true);
    expect(
      result.skipped.some(
        (s) => s.jobId === 'job_3_33333333' && s.reason === 'unknown_within_ttl',
      ),
    ).toBe(true);
  });

  it('prunes oldest eligible terminal jobs first under disk-watermark while preserving running and within-grace jobs', async () => {
    const env = await createTestEnv();
    const nowMs = Date.parse('2026-12-20T12:00:00.000Z');
    const maxAgeMs = 72 * HOUR_MS;
    const minGraceMs = HOUR_MS;

    // 1. Running (10 KB) — must NEVER be evicted
    insertCodingRow(env.dbPath, 'job_1_11111111', {
      sessionId: 'job_1_11111111',
      status: 'running',
      endedAt: null,
      updatedAt: new Date(nowMs - 60 * HOUR_MS).toISOString(),
    });
    const j1 = await seedJobArtifacts(env, 'job_1_11111111', { projectBytes: 10_000 });

    // 2. Within grace period (10 KB, 30 min old) — must NEVER be evicted
    insertCodingRow(env.dbPath, 'job_2_22222222', {
      sessionId: 'job_2_22222222',
      status: 'exited',
      endedAt: new Date(nowMs - 30 * 60 * 1000).toISOString(),
    });
    const j2 = await seedJobArtifacts(env, 'job_2_22222222', { projectBytes: 10_000 });

    // 3. Eligible oldest terminal (10 KB, 50h old)
    insertCodingRow(env.dbPath, 'job_3_33333333', {
      sessionId: 'job_3_33333333',
      status: 'exited',
      endedAt: new Date(nowMs - 50 * HOUR_MS).toISOString(),
    });
    const j3 = await seedJobArtifacts(env, 'job_3_33333333', { projectBytes: 10_000 });

    // 4. Eligible second oldest terminal (10 KB, 30h old) — tie-breaker check with job_4b
    const tiedEndedAt = new Date(nowMs - 30 * HOUR_MS).toISOString();
    insertCodingRow(env.dbPath, 'job_4_44444444', {
      sessionId: 'job_4_44444444',
      status: 'failed',
      endedAt: tiedEndedAt,
    });
    const j4 = await seedJobArtifacts(env, 'job_4_44444444', {
      projectBytes: 10_000,
      mtimeMs: nowMs - 30 * HOUR_MS,
    });

    insertCodingRow(env.dbPath, 'job_5_55555555', {
      sessionId: 'job_5_55555555',
      status: 'cancelled',
      endedAt: tiedEndedAt,
    });
    const j5 = await seedJobArtifacts(env, 'job_5_55555555', {
      projectBytes: 10_000,
      mtimeMs: nowMs - 30 * HOUR_MS,
    });

    // Total = 50,000 bytes. Target maxBytes = 32,000 -> must prune job_3 then job_4 (leaving 30,000 <= 32,000)
    const firstPass = await runCodingGc({
      workspaceDir: env.workspaceDir,
      stateDir: env.stateDir,
      maxAgeMs,
      minGraceMs,
      maxBytes: 32_000,
      nowMs,
    });

    expect(firstPass.ok).toBe(true);
    expect(firstPass.totalBytesBefore).toBe(50_000);
    expect(firstPass.totalBytesAfter).toBe(30_000);
    expect(firstPass.reclaimedBytes).toBe(20_000);
    expect(firstPass.watermarkSatisfied).toBe(true);
    expect(firstPass.deletedJobs.map((j) => j.jobId)).toEqual([
      'job_3_33333333',
      'job_4_44444444',
    ]);
    expect(firstPass.deletedJobs.every((j) => j.reason === 'disk_watermark')).toBe(true);
    expect(fs.existsSync(j3.projectDir!)).toBe(false);
    expect(fs.existsSync(j4.projectDir!)).toBe(false);
    expect(fs.existsSync(j5.projectDir!)).toBe(true);
    expect(fs.existsSync(j2.projectDir!)).toBe(true);
    expect(fs.existsSync(j1.projectDir!)).toBe(true);

    // Extreme watermark (5,000 bytes): evicts job_5, STILL refuses to delete j1 (running) or j2 (within grace)
    const secondPass = await runCodingGc({
      workspaceDir: env.workspaceDir,
      stateDir: env.stateDir,
      maxAgeMs,
      minGraceMs,
      maxBytes: 5_000,
      nowMs,
    });

    expect(secondPass.ok).toBe(true);
    expect(secondPass.deletedJobs.map((j) => j.jobId)).toEqual(['job_5_55555555']);
    expect(secondPass.totalBytesAfter).toBe(20_000);
    expect(secondPass.watermarkSatisfied).toBe(false);
    expect(fs.existsSync(j5.projectDir!)).toBe(false);
    expect(fs.existsSync(j2.projectDir!)).toBe(true);
    expect(fs.existsSync(j1.projectDir!)).toBe(true);
  });

  it('rejects symlinks/junctions, boundary escapes, and invalid jobIds without touching outside targets', async () => {
    const env = await createTestEnv();
    const nowMs = Date.parse('2026-12-20T12:00:00.000Z');
    const expiredIso = new Date(nowMs - 100 * HOUR_MS).toISOString();

    const outsideProjectsTarget = path.join(env.outsideDir, 'proj-target');
    const outsideDeliveryTarget = path.join(env.outsideDir, 'delivery-target');
    const outsideWrapperTarget = path.join(env.outsideDir, 'wrapper-target');
    const outsideStateTarget = path.join(env.outsideDir, 'state-target');
    const outsideLoopTarget = path.join(env.outsideDir, 'loop-target');
    for (const dir of [
      outsideProjectsTarget,
      outsideDeliveryTarget,
      path.join(outsideWrapperTarget, 'delivery'),
      outsideStateTarget,
      outsideLoopTarget,
    ]) {
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, 'precious.txt'), 'do-not-touch', 'utf8');
    }

    // Running sibling job that an expired symlink tries to alias
    insertCodingRow(env.dbPath, 'job_99_99999999', {
      sessionId: 'job_99_99999999',
      status: 'running',
      endedAt: null,
    });
    const runningSibling = await seedJobArtifacts(env, 'job_99_99999999', { projectBytes: 1_000 });

    // Malicious DB row containing path traversal id
    insertCodingRow(env.dbPath, '../outside-secret', {
      sessionId: '../outside-secret',
      status: 'exited',
      endedAt: expiredIso,
    });

    // Expired job 1: symlink/junction at projects/<jobId> -> outside & pi-coding/<jobId> -> outside
    insertCodingRow(env.dbPath, 'job_1_aaaaaaaa', {
      sessionId: 'job_1_aaaaaaaa',
      status: 'exited',
      endedAt: expiredIso,
    });
    await mkdir(path.join(env.workspaceDir, 'projects'), { recursive: true });
    await mkdir(path.join(env.stateDir, 'pi-coding'), { recursive: true });
    await symlink(
      outsideProjectsTarget,
      path.join(env.workspaceDir, 'projects', 'job_1_aaaaaaaa'),
      DIR_LINK_TYPE,
    );
    await symlink(
      outsideStateTarget,
      path.join(env.stateDir, 'pi-coding', 'job_1_aaaaaaaa'),
      DIR_LINK_TYPE,
    );

    // Expired job 2: symlink/junction at <workspace>/<jobId>/delivery -> outside
    insertCodingRow(env.dbPath, 'job_2_bbbbbbbb', {
      sessionId: 'job_2_bbbbbbbb',
      status: 'exited',
      endedAt: expiredIso,
    });
    await mkdir(path.join(env.workspaceDir, 'job_2_bbbbbbbb'), { recursive: true });
    await symlink(
      outsideDeliveryTarget,
      path.join(env.workspaceDir, 'job_2_bbbbbbbb', 'delivery'),
      DIR_LINK_TYPE,
    );

    // Expired job 3: symlink/junction at <workspace>/<jobId> -> outsideWrapperTarget (which contains delivery/)
    insertCodingRow(env.dbPath, 'job_3_cccccccc', {
      sessionId: 'job_3_cccccccc',
      status: 'exited',
      endedAt: expiredIso,
    });
    await symlink(
      outsideWrapperTarget,
      path.join(env.workspaceDir, 'job_3_cccccccc'),
      DIR_LINK_TYPE,
    );

    // Expired job 4: symlink/junction at projects/<jobId> pointing to sibling running job INSIDE projects/
    insertCodingRow(env.dbPath, 'job_4_dddddddd', {
      sessionId: 'job_4_dddddddd',
      status: 'exited',
      endedAt: expiredIso,
    });
    await symlink(
      runningSibling.projectDir!,
      path.join(env.workspaceDir, 'projects', 'job_4_dddddddd'),
      DIR_LINK_TYPE,
    );

    // Expired job 5: real directory containing an internal junction to outsideLoopTarget
    insertCodingRow(env.dbPath, 'job_5_eeeeeeee', {
      sessionId: 'job_5_eeeeeeee',
      status: 'exited',
      endedAt: expiredIso,
    });
    const j5 = await seedJobArtifacts(env, 'job_5_eeeeeeee', { projectBytes: 512 });
    await symlink(outsideLoopTarget, path.join(j5.projectDir!, 'escape-link'), DIR_LINK_TYPE);

    // Non-job entries that must never be deleted
    await writeFile(path.join(env.workspaceDir, 'projects', '.neeko-gitconfig'), '[safe]\n', 'utf8');
    await mkdir(path.join(env.workspaceDir, 'projects', 'not-a-job-id'), { recursive: true });
    await mkdir(path.join(env.workspaceDir, 'repo'), { recursive: true });
    await mkdir(path.join(env.workspaceDir, '.logs'), { recursive: true });
    await mkdir(path.join(env.workspaceDir, 'wt-job_1_aaaaaaaa'), { recursive: true });

    const result = await runCodingGc({
      workspaceDir: env.workspaceDir,
      stateDir: env.stateDir,
      maxAgeMs: 24 * HOUR_MS,
      minGraceMs: HOUR_MS,
      nowMs,
    });

    expect(result.ok).toBe(true);
    // Only job_5_eeeeeeee (real dir) should be deleted; internal link unlinked without touching outsideLoopTarget
    expect(result.deletedJobs.map((j) => j.jobId)).toEqual(['job_5_eeeeeeee']);
    expect(result.deletedJobs[0]?.bytes).toBe(512);
    expect(fs.existsSync(j5.projectDir!)).toBe(false);

    // Every outside target and the running sibling must remain 100% intact
    expect(fs.existsSync(path.join(env.outsideDir, 'keep.txt'))).toBe(true);
    expect(fs.existsSync(path.join(outsideProjectsTarget, 'precious.txt'))).toBe(true);
    expect(fs.existsSync(path.join(outsideDeliveryTarget, 'precious.txt'))).toBe(true);
    expect(fs.existsSync(path.join(outsideWrapperTarget, 'delivery', 'precious.txt'))).toBe(true);
    expect(fs.existsSync(path.join(outsideStateTarget, 'precious.txt'))).toBe(true);
    expect(fs.existsSync(path.join(outsideLoopTarget, 'precious.txt'))).toBe(true);
    expect(fs.existsSync(runningSibling.projectDir!)).toBe(true);

    // Symlink/junction rejections must be reported in skipped
    for (const id of ['job_1_aaaaaaaa', 'job_2_bbbbbbbb', 'job_3_cccccccc', 'job_4_dddddddd']) {
      expect(
        result.skipped.some((s) => s.jobId === id && s.reason === 'symlink_or_junction'),
      ).toBe(true);
    }

    // Non-job entries untouched
    expect(fs.existsSync(path.join(env.workspaceDir, 'projects', '.neeko-gitconfig'))).toBe(true);
    expect(fs.existsSync(path.join(env.workspaceDir, 'projects', 'not-a-job-id'))).toBe(true);
    expect(fs.existsSync(path.join(env.workspaceDir, 'repo'))).toBe(true);
    expect(fs.existsSync(path.join(env.workspaceDir, '.logs'))).toBe(true);
    expect(fs.existsSync(path.join(env.workspaceDir, 'wt-job_1_aaaaaaaa'))).toBe(true);
  });

  it('rejects symlinked/junctioned projects/ or pi-coding/ root folders without deleting their targets', async () => {
    const env = await createTestEnv();
    const nowMs = Date.parse('2026-12-20T12:00:00.000Z');
    const expiredIso = new Date(nowMs - 100 * HOUR_MS).toISOString();

    insertCodingRow(env.dbPath, 'job_1_aaaaaaaa', {
      sessionId: 'job_1_aaaaaaaa',
      status: 'exited',
      endedAt: expiredIso,
    });

    const outsideProjects = path.join(env.outsideDir, 'fake-projects');
    const outsidePiCoding = path.join(env.outsideDir, 'fake-pi-coding');
    await mkdir(path.join(outsideProjects, 'job_1_aaaaaaaa'), { recursive: true });
    await writeFile(path.join(outsideProjects, 'job_1_aaaaaaaa', 'a.txt'), 'safe', 'utf8');
    await mkdir(path.join(outsidePiCoding, 'job_1_aaaaaaaa'), { recursive: true });
    await writeFile(path.join(outsidePiCoding, 'job_1_aaaaaaaa', 'b.txt'), 'safe', 'utf8');

    await symlink(outsideProjects, path.join(env.workspaceDir, 'projects'), DIR_LINK_TYPE);
    await symlink(outsidePiCoding, path.join(env.stateDir, 'pi-coding'), DIR_LINK_TYPE);

    const result = await runCodingGc({
      workspaceDir: env.workspaceDir,
      stateDir: env.stateDir,
      maxAgeMs: 24 * HOUR_MS,
      minGraceMs: HOUR_MS,
      nowMs,
    });

    expect(result.deletedJobs).toEqual([]);
    expect(fs.existsSync(path.join(outsideProjects, 'job_1_aaaaaaaa', 'a.txt'))).toBe(true);
    expect(fs.existsSync(path.join(outsidePiCoding, 'job_1_aaaaaaaa', 'b.txt'))).toBe(true);
    expect(
      result.skipped.filter((s) => s.kind === 'root' && s.reason === 'symlink_or_junction'),
    ).toHaveLength(2);

    // Symlinked/junctioned top-level workspaceDir itself must fail with ok=false and delete nothing
    const linkWorkspace = path.join(env.root, 'ws-link');
    await symlink(outsideProjects, linkWorkspace, DIR_LINK_TYPE);
    const badRootResult = await runCodingGc({
      workspaceDir: linkWorkspace,
      stateDir: env.stateDir,
      maxAgeMs: 0,
      minGraceMs: 0,
      nowMs,
    });
    expect(badRootResult.ok).toBe(false);
    expect(badRootResult.deletedJobs).toEqual([]);
    expect(badRootResult.errors.some((e) => /symlink\/junction/i.test(e))).toBe(true);
    expect(fs.existsSync(path.join(outsideProjects, 'job_1_aaaaaaaa', 'a.txt'))).toBe(true);
  });

  it('guarantees --dry-run is a strict no-op while reporting exact planned deletions and bytes', async () => {
    const env = await createTestEnv();
    const nowMs = Date.parse('2026-12-20T12:00:00.000Z');

    insertCodingRow(env.dbPath, 'job_1_aaaaaaaa', {
      sessionId: 'job_1_aaaaaaaa',
      status: 'exited',
      endedAt: new Date(nowMs - 100 * HOUR_MS).toISOString(),
    });
    const j1 = await seedJobArtifacts(env, 'job_1_aaaaaaaa', {
      projectBytes: 4_000,
      deliveryBytes: 1_000,
      stateBytes: 500,
    });

    insertCodingRow(env.dbPath, 'job_2_bbbbbbbb', {
      sessionId: 'job_2_bbbbbbbb',
      status: 'running',
      endedAt: null,
    });
    const j2 = await seedJobArtifacts(env, 'job_2_bbbbbbbb', { projectBytes: 3_000 });

    const result = await runCodingGc({
      workspaceDir: env.workspaceDir,
      stateDir: env.stateDir,
      maxAgeMs: 24 * HOUR_MS,
      minGraceMs: HOUR_MS,
      dryRun: true,
      nowMs,
    });

    expect(result.ok).toBe(true);
    expect(result.dryRun).toBe(true);
    expect(result.plannedDeletes).toHaveLength(1);
    expect(result.plannedDeletes[0]).toMatchObject({
      jobId: 'job_1_aaaaaaaa',
      reason: 'expired_ttl',
      bytes: 5_500,
      deleted: false,
    });
    expect(result.deletedJobs).toEqual([]);
    expect(result.wouldReclaimBytes).toBe(5_500);
    expect(result.reclaimedBytes).toBe(0);
    expect(result.totalBytesBefore).toBe(8_500);
    expect(result.totalBytesAfter).toBe(8_500);
    expect(result.projectedBytesAfter).toBe(3_000);

    // Every single file remains intact on disk
    expect(fs.existsSync(j1.projectDir!)).toBe(true);
    expect(fs.existsSync(j1.deliveryDir!)).toBe(true);
    expect(fs.existsSync(j1.piStateDir!)).toBe(true);
    expect(fs.existsSync(j2.projectDir!)).toBe(true);
  });
});
