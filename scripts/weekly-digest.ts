/**
 * Weekly diary digest — aggregates the diary entries that Dreaming already
 * writes under `<memoryRoot>/diary/YYYY-MM-DD.md` into one reviewable Markdown
 * summary. No LLM calls, no network I/O; deterministic and offline.
 *
 * Usage:
 *   tsx scripts/weekly-digest.ts [--dir <dir>] [--end YYYY-MM-DD] [--days 7] [--out <file>]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFrontmatter, sanitizeNotionText } from './sync-notion.js';

export const DEFAULT_WEEKLY_DIGEST_DAYS = 7;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS_WINDOW = 31;
const MAX_DIARY_BYTES = 512 * 1024;

export interface WeeklyDiaryEntry {
  readonly date: string;
  readonly title: string;
  readonly highlights: readonly string[];
  readonly body: string;
}

export interface WeeklyDiaryDigest {
  readonly rangeStart: string;
  readonly rangeEnd: string;
  readonly days: number;
  readonly entries: readonly WeeklyDiaryEntry[];
  readonly missingDates: readonly string[];
  readonly markdown: string;
}

function parseIsoDate(dateStr: string): Date | null {
  if (!DATE_RE.test(dateStr)) return null;
  const ms = Date.parse(`${dateStr}T00:00:00.000Z`);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms);
}

function formatIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(dateStr: string, delta: number): string {
  const parsed = parseIsoDate(dateStr);
  if (!parsed) throw new Error(`Invalid date (expected YYYY-MM-DD): ${dateStr}`);
  return formatIsoDate(new Date(parsed.getTime() + delta * 86_400_000));
}

/** Lists dates inside [rangeStart, rangeEnd] that have a diary file. */
export function listDiaryDatesInRange(
  diaryDir: string,
  rangeStart: string,
  rangeEnd: string,
): string[] {
  const names = fs.existsSync(diaryDir) ? fs.readdirSync(diaryDir) : [];
  return names
    .filter((name) => /^\d{4}-\d{2}-\d{2}\.md$/.test(name))
    .map((name) => name.slice(0, 10))
    .filter((date) => date >= rangeStart && date <= rangeEnd)
    .sort();
}

function extractHighlights(body: string): string[] {
  const highlights: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    const match = /^\s*[-*]\s+(.+)$/.exec(line);
    if (!match) continue;
    const item = match[1]!.trim();
    if (item) highlights.push(item);
  }
  return highlights;
}

function renderMarkdown(input: {
  readonly rangeStart: string;
  readonly rangeEnd: string;
  readonly entries: readonly WeeklyDiaryEntry[];
  readonly missingDates: readonly string[];
}): string {
  const lines: string[] = [
    `# Neeko 每周记忆摘要（${input.rangeStart} ~ ${input.rangeEnd}）`,
    '',
    `- 覆盖天数：${input.entries.length} 天有日记，${input.missingDates.length} 天无日记`,
    `- 数据来源：Dreaming diary（只读聚合，不修改记忆）`,
    '',
  ];
  if (input.entries.length === 0) {
    lines.push('本周没有 Dreaming 日记记录。', '');
  }
  for (const entry of input.entries) {
    lines.push(`## ${entry.date} · ${entry.title}`, '');
    if (entry.highlights.length > 0) {
      for (const highlight of entry.highlights) {
        lines.push(`- ${highlight}`);
      }
    } else {
      lines.push(entry.body.trim().slice(0, 800));
    }
    lines.push('');
  }
  return sanitizeNotionText(lines.join('\n')).trimEnd() + '\n';
}

export function buildWeeklyDigest(options: {
  readonly diaryDir: string;
  readonly endDate?: string;
  readonly days?: number;
}): WeeklyDiaryDigest {
  const days = options.days ?? DEFAULT_WEEKLY_DIGEST_DAYS;
  if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS_WINDOW) {
    throw new Error(`days must be an integer between 1 and ${MAX_DAYS_WINDOW}`);
  }
  const rangeEnd = options.endDate ?? new Date().toISOString().slice(0, 10);
  if (!parseIsoDate(rangeEnd)) {
    throw new Error(`Invalid --end date (expected YYYY-MM-DD): ${rangeEnd}`);
  }
  const rangeStart = addDays(rangeEnd, -(days - 1));

  const presentDates = new Set(listDiaryDatesInRange(options.diaryDir, rangeStart, rangeEnd));
  const entries: WeeklyDiaryEntry[] = [];
  const missingDates: string[] = [];

  for (let i = 0; i < days; i += 1) {
    const date = addDays(rangeStart, i);
    if (!presentDates.has(date)) {
      missingDates.push(date);
      continue;
    }
    const filePath = path.join(options.diaryDir, `${date}.md`);
    const stat = fs.statSync(filePath);
    if (stat.size > MAX_DIARY_BYTES) continue;
    const raw = fs.readFileSync(filePath, 'utf8');
    const { frontmatter, body } = parseFrontmatter(raw);
    const title =
      typeof frontmatter.title === 'string' && frontmatter.title.trim().length > 0
        ? frontmatter.title.trim()
        : `Neeko 的日记 ${date}`;
    entries.push({
      date,
      title,
      highlights: extractHighlights(body),
      body,
    });
  }

  const markdown = renderMarkdown({ rangeStart, rangeEnd, entries, missingDates });
  return { rangeStart, rangeEnd, days, entries, missingDates, markdown };
}

interface WeeklyDigestArgs {
  readonly diaryDir: string;
  readonly endDate?: string;
  readonly days: number;
  readonly outPath?: string;
}

function parseArgs(argv: readonly string[], repoRoot: string): WeeklyDigestArgs {
  let diaryDir = path.join(repoRoot, 'data', 'memory', 'diary');
  let endDate: string | undefined;
  let days = DEFAULT_WEEKLY_DIGEST_DAYS;
  let outPath: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--dir' && next) {
      diaryDir = path.resolve(next);
      i += 1;
    } else if (arg === '--end' && next) {
      endDate = next;
      i += 1;
    } else if (arg === '--days' && next) {
      days = Number(next);
      i += 1;
    } else if (arg === '--out' && next) {
      outPath = path.resolve(next);
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: tsx scripts/weekly-digest.ts [--dir <memory/diary>] [--end YYYY-MM-DD] [--days 7] [--out <file>]',
      );
      process.exit(0);
    }
  }
  return { diaryDir, endDate, days, outPath };
}

const isMainModule =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  try {
    const args = parseArgs(process.argv.slice(2), repoRoot);
    const digest = buildWeeklyDigest({
      diaryDir: args.diaryDir,
      ...(args.endDate ? { endDate: args.endDate } : {}),
      days: args.days,
    });
    if (args.outPath) {
      fs.mkdirSync(path.dirname(args.outPath), { recursive: true });
      fs.writeFileSync(args.outPath, digest.markdown, 'utf8');
      console.log(
        `[weekly-digest] wrote ${args.outPath} (${digest.entries.length}/${digest.days} days, ${digest.rangeStart} ~ ${digest.rangeEnd})`,
      );
    } else {
      process.stdout.write(digest.markdown);
    }
  } catch (err) {
    console.error(`[weekly-digest] Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}