import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteBrainStore } from '../../apps/brain/src/brain-store.js';
import {
  candidatesToJsonl,
  extractCandidates,
  parseExportJson,
} from '../lib/chat-importers.js';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const TSX_CLI = path.join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const IMPORT_SCRIPT = path.join(REPO_ROOT, 'scripts', 'import-chat-history.ts');

const CHATGPT_EXPORT = [
  {
    id: 'conv_lease_stage',
    title: 'lease stage',
    mapping: {
      node_root: { id: 'node_root', parent: null, children: ['node_a'], message: null },
      node_a: {
        id: 'node_a',
        parent: 'node_root',
        children: [],
        message: {
          id: 'msg_lease_stage',
          author: { role: 'user' },
          content: { parts: ['我喜欢深夜安静地写代码'] },
          create_time: 1730000000,
        },
      },
    },
  },
];

const tempRoots: string[] = [];

afterEach(async () => {
  for (const dir of tempRoots.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function writeCandidateFile(dir: string): Promise<string> {
  const candidates = extractCandidates(
    parseExportJson(CHATGPT_EXPORT),
    '2026-12-24T00:00:00.000Z',
  );
  const file = path.join(dir, 'candidates.jsonl');
  await writeFile(file, `${candidatesToJsonl(candidates)}\n`, 'utf8');
  return file;
}

function runStageCli(dataRoot: string, candidateFile: string) {
  return spawnSync(
    process.execPath,
    [TSX_CLI, IMPORT_SCRIPT, 'stage', '--in', candidateFile, '--data-dir', dataRoot],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'production' },
      timeout: 30_000,
    },
  );
}

describe('T8 F1 import-chat-history stage explicit offline lease', () => {
  it('stage acquires and releases an explicit offline lease before writing task progress', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'neeko-t08-import-offline-'));
    tempRoots.push(root);
    const candidateFile = await writeCandidateFile(root);
    const dataRoot = path.join(root, 'data');

    const res = runStageCli(dataRoot, candidateFile);
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
    expect(res.stdout).toContain('approvalId=appr_import_');

    const db = new DatabaseSync(path.join(dataRoot, 'brain', 'brain.sqlite'));
    const approvals = db
      .prepare(
        `SELECT action_type, status FROM deferred_approvals
         WHERE action_type = 'memory.import_candidates'`,
      )
      .all() as Array<{ action_type: string; status: string }>;
    const leases = db.prepare('SELECT lease_id FROM worker_lease').all();
    db.close();
    expect(approvals).toEqual([{ action_type: 'memory.import_candidates', status: 'pending' }]);
    expect(leases).toHaveLength(0);

    const taskFiles = await readdir(path.join(dataRoot, 'memory', 'task_progress')).catch(() => []);
    expect(taskFiles.filter((name) => name.endsWith('.json'))).toHaveLength(1);
  });

  it('stage exits non-zero with an online-Brain message and writes no FileMemoryStore state when another lease is held', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'neeko-t08-import-online-'));
    tempRoots.push(root);
    const candidateFile = await writeCandidateFile(root);
    const dataRoot = path.join(root, 'data');
    const brainDbPath = path.join(dataRoot, 'brain', 'brain.sqlite');
    fs.mkdirSync(path.dirname(brainDbPath), { recursive: true });

    const onlineStore = new SqliteBrainStore({ dbPath: brainDbPath });
    onlineStore.init();
    const onlineLease = onlineStore.acquireLease('online-brain', 60_000);
    expect(onlineLease).not.toBeNull();
    try {
      const res = runStageCli(dataRoot, candidateFile);
      expect(res.status, `${res.stdout}\n${res.stderr}`).not.toBe(0);
      expect(res.stderr).toContain('在线 Brain 正在运行，请停机后重试');

      const db = new DatabaseSync(brainDbPath);
      const approvals = db
        .prepare(
          `SELECT COUNT(*) AS count FROM deferred_approvals
           WHERE action_type = 'memory.import_candidates'`,
        )
        .get() as { count: number };
      db.close();
      expect(approvals.count).toBe(0);

      // FileMemoryStore must not be initialized or written before the lease check.
      expect(fs.existsSync(path.join(dataRoot, 'memory'))).toBe(false);
      const taskFiles = await readdir(path.join(dataRoot, 'memory', 'task_progress')).catch(() => []);
      expect(taskFiles.filter((name) => name.endsWith('.json'))).toHaveLength(0);
    } finally {
      onlineStore.releaseLease(onlineLease!);
      onlineStore.close();
    }
  });
});