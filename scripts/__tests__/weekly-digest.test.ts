import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildWeeklyDigest, listDiaryDatesInRange } from '../weekly-digest.js';

const tempDirs: string[] = [];

function makeDiaryDir(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-weekly-digest-'));
  tempDirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content, 'utf8');
  }
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('weekly-digest', () => {
  it('aggregates only the trailing N days from Dreaming diary files', () => {
    const dir = makeDiaryDir({
      '2026-12-10.md': [
        '---',
        'date: 2026-12-10',
        'title: 旧日记',
        '---',
        '# 旧日记',
        '- 不应出现',
      ].join('\n'),
      '2026-12-14.md': [
        '---',
        'date: 2026-12-14',
        'title: 夜聊与调试',
        '---',
        '# 夜聊与调试',
        '- 帮主人排查了 CI 漂移',
        '- 约定周末一起看 Live2D',
      ].join('\n'),
      '2026-12-15.md': ['---', 'date: 2026-12-15', 'title: 安静的一天', '---', '# 安静的一天'].join('\n'),
    });

    const digest = buildWeeklyDigest({ diaryDir: dir, endDate: '2026-12-16', days: 7 });
    expect(digest.rangeStart).toBe('2026-12-10');
    expect(digest.rangeEnd).toBe('2026-12-16');
    expect(digest.entries.map((e) => e.date)).toEqual(['2026-12-10', '2026-12-14', '2026-12-15']);
    expect(digest.missingDates).toEqual([
      '2026-12-11',
      '2026-12-12',
      '2026-12-13',
      '2026-12-16',
    ]);
    expect(digest.markdown).toContain('夜聊与调试');
    expect(digest.markdown).toContain('- 帮主人排查了 CI 漂移');
    expect(digest.markdown).toContain('3 天有日记，4 天无日记');
  });

  it('handles an empty or missing diary directory without throwing', () => {
    const dir = path.join(os.tmpdir(), `neeko-weekly-missing-${Date.now()}`);
    const digest = buildWeeklyDigest({ diaryDir: dir, endDate: '2026-12-16', days: 3 });
    expect(digest.entries).toHaveLength(0);
    expect(digest.missingDates).toEqual(['2026-12-14', '2026-12-15', '2026-12-16']);
    expect(digest.markdown).toContain('本周没有 Dreaming 日记记录');
    expect(listDiaryDatesInRange(dir, '2026-12-01', '2026-12-31')).toEqual([]);
  });

  it('sanitizes personal paths, emails, long ids and secrets in the digest output', () => {
    const dir = makeDiaryDir({
      '2026-12-16.md': [
        '---',
        'title: 敏感日记',
        '---',
        '# 敏感日记',
        '- 联系 owner@example.com 或 13800138000',
        `- 路径 ${['C:', 'Users', 'alice', 'Neeko'].join(String.fromCharCode(92))}`,
        '- token sk-abcdefghijklmnopqrstuvwx',
      ].join('\n'),
    });
    const digest = buildWeeklyDigest({ diaryDir: dir, endDate: '2026-12-16', days: 1 });
    expect(digest.markdown).not.toContain('owner@example.com');
    expect(digest.markdown).not.toContain('13800138000');
    expect(digest.markdown).not.toContain('alice');
    expect(digest.markdown).not.toContain('sk-abcdefghijklmnopqrstuvwx');
    expect(digest.markdown).toContain('<email>');
    expect(digest.markdown).toContain('<redacted-id>');
  });

  it('rejects invalid date windows instead of guessing', () => {
    const dir = makeDiaryDir({});
    expect(() => buildWeeklyDigest({ diaryDir: dir, endDate: '2026/12/16' })).toThrow(
      /Invalid --end date/,
    );
    expect(() => buildWeeklyDigest({ diaryDir: dir, endDate: '2026-12-16', days: 0 })).toThrow(
      /days must be an integer/,
    );
    expect(() => buildWeeklyDigest({ diaryDir: dir, endDate: '2026-12-16', days: 32 })).toThrow(
      /days must be an integer/,
    );
  });

  it('keeps diary bodies verbatim when no bullet highlights exist', () => {
    const dir = makeDiaryDir({
      '2026-12-16.md': '---\ntitle: 纯段落\n---\n# 纯段落\n今天什么也没发生，只是静静陪着。\n',
    });
    const digest = buildWeeklyDigest({ diaryDir: dir, endDate: '2026-12-16', days: 1 });
    expect(digest.entries[0]!.highlights).toEqual([]);
    expect(digest.markdown).toContain('今天什么也没发生，只是静静陪着。');
  });
});