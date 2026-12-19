import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type * as NodeSqlite from 'node:sqlite';
import { createFixedClock } from '@neeko/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { buildFtsMatchQuery } from '../storage/fts-tokenizer.js';
import {
  SqliteMemoryRepository,
  buildEpisodesFtsSearchSql,
} from '../storage/sqlite-repo.js';

const requireNodeBuiltin = createRequire(import.meta.url);

function openReadOnlySqlite(dbPath: string): NodeSqlite.DatabaseSync {
  const sqlite = requireNodeBuiltin('node:sqlite') as typeof import('node:sqlite');
  return new sqlite.DatabaseSync(dbPath, { readOnly: true });
}

interface QueryPlanRow {
  readonly id: number;
  readonly parent: number;
  readonly detail: string;
}

describe('SqliteMemoryRepository FTS5 CROSS JOIN query plan regression (SQLite 3.51+)', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps episodes_fts as the outer driving table in EXPLAIN QUERY PLAN (never inverted into episodes index loop)', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-fts5-plan-'));
    tempDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, 'memory.sqlite');
    const clock = createFixedClock('2026-12-10T10:00:00.000Z');
    const repo = new SqliteMemoryRepository({ dbPath, clock });
    repo.init();

    const readDb = openReadOnlySqlite(dbPath);
    try {
      const matchExpr = buildFtsMatchQuery('周末去公园散步晒太阳了吗');
      expect(matchExpr).toBeTruthy();

      const variants: Array<{
        readonly label: string;
        readonly clauses: readonly string[];
        readonly params: ReadonlyArray<string | number>;
      }> = [
        {
          label: 'characterId + taint filter',
          clauses: [
            'episodes_fts MATCH ?',
            'e.tainted = 0',
            "e.origin != 'external_untrusted'",
            'e.character_id = ?',
          ],
          params: [matchExpr!, 'neeko', 8],
        },
        {
          label: 'characterId + visibilityScope + asOfIso',
          clauses: [
            'episodes_fts MATCH ?',
            'e.tainted = 0',
            "e.origin != 'external_untrusted'",
            'e.character_id = ?',
            'e.visibility_scope IN (SELECT value FROM json_each(?))',
            'e.created_at <= ?',
          ],
          params: [
            matchExpr!,
            'neeko',
            JSON.stringify(['private:neeko', 'shared:loft']),
            '2026-12-10T00:00:00.000Z',
            8,
          ],
        },
      ];

      for (const variant of variants) {
        const sql = buildEpisodesFtsSearchSql(variant.clauses);
        const plan = readDb
          .prepare(`EXPLAIN QUERY PLAN ${sql}`)
          .all(...variant.params) as unknown as QueryPlanRow[];

        const details = plan.map((row) => row.detail);
        const ftsStepIdx = details.findIndex((d) =>
          /SCAN episodes_fts VIRTUAL TABLE/i.test(d),
        );
        const epPkStepIdx = details.findIndex(
          (d, idx) => idx > ftsStepIdx && /SEARCH e USING INTEGER PRIMARY KEY/i.test(d),
        );

        expect(ftsStepIdx, `${variant.label}: ${details.join(' | ')}`).toBeGreaterThanOrEqual(0);
        expect(epPkStepIdx, `${variant.label}: ${details.join(' | ')}`).toBeGreaterThan(ftsStepIdx);
        // Must NOT probe episodes_fts by rowid inside an episodes index scan loop (INDEX 0:=M2)
        expect(
          details.some((d) => /idx_episodes_char/i.test(d)),
          `${variant.label} unexpectedly drove from episodes index: ${details.join(' | ')}`,
        ).toBe(false);
        expect(
          details.some((d) => /episodes_fts.*:=M/i.test(d)),
          `${variant.label} unexpectedly probed episodes_fts by rowid: ${details.join(' | ')}`,
        ).toBe(false);
      }
    } finally {
      readDb.close();
      repo.close();
    }
  });

  it('completes multi-term CJK searchEpisodesFts over 5,000 episodes quickly with exact recall', () => {
    const clock = createFixedClock('2026-12-10T10:00:00.000Z');
    const repo = new SqliteMemoryRepository({ dbPath: ':memory:', clock });
    repo.init();

    try {
      const distractors = [
        '整理书桌换了新的键盘手托与屏幕挂灯',
        '晚饭煮了番茄鸡蛋面并加了青菜',
        '听了两首轻音乐缓解肩颈酸痛',
        '去超市买了水果、酸奶和全麦面包',
        '给阳台的多肉植物浇水并修剪枯叶',
        '看了半小时架构设计博客做笔记',
        '下午下雨在窗边听雨声发呆休息',
        '清理了桌面文件与旧下载目录',
        '测试本地音频输出设备音量校准',
        '买了一包新的高山冻顶茶叶回来试泡',
      ];
      const targetIdx = 3750;
      for (let i = 0; i < 5_000; i += 1) {
        const isTarget = i === targetIdx;
        const topic = distractors[i % distractors.length]!;
        repo.appendEpisode({
          id: `ep_5k_${i}`,
          modality: 'dialogue',
          source: 'user_im',
          role: i % 2 === 0 ? 'user' : 'assistant',
          channel: 'im',
          summary: isTarget
            ? 'Vitest 用例与 CI 流水线并发超时排查'
            : `日常交互记录 #${i}：${topic}`,
          content: isTarget
            ? '之前讨论 Vitest 和流水线的时候说过：并发太高容易抢占 SQLite 锁，需要隔离临时目录。'
            : `第 ${i} 条纵向对话片段：${topic}。`,
          origin: 'owner_trusted',
          tainted: false,
          characterId: 'neeko',
          visibilityScope: 'private:neeko',
          createdAt: '2026-11-15T12:00:00.000Z',
        });
      }

      // Warm up prepared statement cache
      repo.searchEpisodesFts('Vitest 和流水线并发超时怎么排查', 8, {
        characterId: 'neeko',
        excludeTainted: true,
        excludeExternalUntrusted: true,
      });

      const t0 = performance.now();
      const hits = repo.searchEpisodesFts('Vitest 和流水线并发超时怎么排查', 8, {
        characterId: 'neeko',
        excludeTainted: true,
        excludeExternalUntrusted: true,
      });
      const elapsedMs = performance.now() - t0;

      expect(hits.map((ep) => ep.id)).toContain(`ep_5k_${targetIdx}`);
      expect(elapsedMs).toBeLessThan(50);
    } finally {
      repo.close();
    }
  });
});
