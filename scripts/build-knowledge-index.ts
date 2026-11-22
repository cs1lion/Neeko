import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type FrontmatterValue = string | string[] | null;
export type FrontmatterRecord = Record<string, FrontmatterValue>;

export interface AdrEntry {
  readonly id: string;
  readonly title: string;
  readonly date: string;
  readonly status: string;
  readonly supersededBy: string | null;
  readonly topics: readonly string[];
  readonly relativePath: string;
}

export interface DevlogEntry {
  readonly id: string;
  readonly title: string;
  readonly date: string;
  readonly phase: string;
  readonly status: string;
  readonly topics: readonly string[];
  readonly decisions: readonly string[];
  readonly relativePath: string;
}

export interface IdeasBacklogSummary {
  readonly exists: boolean;
  readonly relativePath: string;
  readonly items: readonly string[];
}

export interface KnowledgeBaseSnapshot {
  readonly activeAdrs: readonly AdrEntry[];
  readonly supersededAdrs: readonly AdrEntry[];
  readonly devlogs: readonly DevlogEntry[];
  readonly ideasBacklog: IdeasBacklogSummary;
}

function unquote(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseInlineArray(raw: string): string[] {
  const inner = raw.slice(1, -1).trim();
  if (!inner) return [];
  return inner
    .split(',')
    .map((item) => unquote(item))
    .filter((item) => item.length > 0);
}

/**
 * Deterministic, zero-dependency YAML frontmatter parser supporting scalars,
 * null, inline arrays (`["a", "b"]`), and multi-line `- item` lists.
 */
export function parseFrontmatter(markdown: string): {
  frontmatter: FrontmatterRecord;
  body: string;
} {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n([\s\S]*))?$/);
  if (!match) {
    return { frontmatter: {}, body: markdown };
  }

  const rawYaml = match[1] ?? '';
  const body = match[2] ?? '';
  const lines = rawYaml.split(/\r?\n/);
  const frontmatter: FrontmatterRecord = {};

  let currentArrayKey: string | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    if (currentArrayKey && /^-\s+/.test(trimmed)) {
      const item = unquote(trimmed.replace(/^-\s+/, ''));
      const existing = frontmatter[currentArrayKey];
      if (Array.isArray(existing) && item.length > 0) {
        existing.push(item);
      }
      continue;
    }

    currentArrayKey = null;
    const kvMatch = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kvMatch) {
      continue;
    }

    const key = kvMatch[1]!;
    const rawValue = (kvMatch[2] ?? '').trim();

    if (rawValue === '') {
      frontmatter[key] = [];
      currentArrayKey = key;
    } else if (rawValue === 'null' || rawValue === '~') {
      frontmatter[key] = null;
    } else if (rawValue.startsWith('[') && rawValue.endsWith(']')) {
      frontmatter[key] = parseInlineArray(rawValue);
    } else {
      frontmatter[key] = unquote(rawValue);
    }
  }

  return { frontmatter, body };
}

function asString(value: FrontmatterValue | undefined, fallback = ''): string {
  if (typeof value === 'string') return value;
  return fallback;
}

function asStringArray(value: FrontmatterValue | undefined): string[] {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string' && value.length > 0) return [value];
  return [];
}

function extractNumericOrder(value: string): number {
  const match = value.match(/(\d+)/);
  return match ? Number.parseInt(match[1]!, 10) : 0;
}

function listMarkdownFiles(dirPath: string): string[] {
  if (!fs.existsSync(dirPath)) {
    return [];
  }
  return fs
    .readdirSync(dirPath, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

function resolveAdrDir(rootDir: string): string | null {
  const upper = path.join(rootDir, 'docs', 'ADR');
  if (fs.existsSync(upper)) return upper;
  const lower = path.join(rootDir, 'docs', 'adr');
  if (fs.existsSync(lower)) return lower;
  return null;
}

/**
 * Scans `docs/ADR/*.md`, `devlog/*.md`, and `docs/IDEAS_BACKLOG.md` under `rootDir`.
 */
export function scanKnowledgeBase(rootDir: string): KnowledgeBaseSnapshot {
  const activeAdrs: AdrEntry[] = [];
  const supersededAdrs: AdrEntry[] = [];

  const adrDir = resolveAdrDir(rootDir);
  if (adrDir) {
    const adrDirName = path.basename(adrDir);
    for (const fileName of listMarkdownFiles(adrDir)) {
      const fullPath = path.join(adrDir, fileName);
      const raw = fs.readFileSync(fullPath, 'utf8');
      const { frontmatter } = parseFrontmatter(raw);

      const id = asString(frontmatter.id, fileName.replace(/\.md$/i, ''));
      const title = asString(frontmatter.title, fileName.replace(/\.md$/i, ''));
      const date = asString(frontmatter.date, '-');
      const status = asString(frontmatter.status, 'active').toLowerCase();
      const supersededBy =
        typeof frontmatter.superseded_by === 'string' && frontmatter.superseded_by.length > 0
          ? frontmatter.superseded_by
          : null;
      const topics = asStringArray(frontmatter.topics ?? frontmatter.tags);

      const entry: AdrEntry = {
        id,
        title,
        date,
        status,
        supersededBy,
        topics,
        relativePath: `${adrDirName}/${fileName}`,
      };

      if (status === 'superseded') {
        supersededAdrs.push(entry);
      } else {
        activeAdrs.push(entry);
      }
    }
  }

  activeAdrs.sort((a, b) => extractNumericOrder(a.id) - extractNumericOrder(b.id) || a.id.localeCompare(b.id));
  supersededAdrs.sort(
    (a, b) => extractNumericOrder(a.id) - extractNumericOrder(b.id) || a.id.localeCompare(b.id),
  );

  const devlogs: DevlogEntry[] = [];
  const devlogDir = path.join(rootDir, 'devlog');
  for (const fileName of listMarkdownFiles(devlogDir)) {
    if (fileName.toUpperCase() === 'TEMPLATE.MD') {
      continue;
    }
    const fullPath = path.join(devlogDir, fileName);
    const raw = fs.readFileSync(fullPath, 'utf8');
    const { frontmatter } = parseFrontmatter(raw);

    const idMatch = fileName.match(/^(\d+)/);
    const id = asString(frontmatter.id, idMatch ? idMatch[1]! : fileName.replace(/\.md$/i, ''));
    const title = asString(frontmatter.title, fileName.replace(/\.md$/i, ''));
    const date = asString(frontmatter.date, '-');
    const phase = asString(frontmatter.phase, '-');
    const status = asString(frontmatter.status, '-');
    const topics = asStringArray(frontmatter.topics ?? frontmatter.tags);
    const decisions = asStringArray(frontmatter.decisions);

    devlogs.push({
      id,
      title,
      date,
      phase,
      status,
      topics,
      decisions,
      relativePath: `../devlog/${fileName}`,
    });
  }

  // Latest numbered devlog first
  devlogs.sort((a, b) => extractNumericOrder(b.id) - extractNumericOrder(a.id) || b.id.localeCompare(a.id));

  const backlogPath = path.join(rootDir, 'docs', 'IDEAS_BACKLOG.md');
  let ideasBacklog: IdeasBacklogSummary = {
    exists: false,
    relativePath: 'IDEAS_BACKLOG.md',
    items: [],
  };

  if (fs.existsSync(backlogPath)) {
    const rawBacklog = fs.readFileSync(backlogPath, 'utf8');
    const { body } = parseFrontmatter(rawBacklog);
    const items = body
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith('- ') || line.startsWith('* '))
      .map((line) => line.slice(2).trim());

    ideasBacklog = {
      exists: true,
      relativePath: 'IDEAS_BACKLOG.md',
      items,
    };
  }

  return {
    activeAdrs,
    supersededAdrs,
    devlogs,
    ideasBacklog,
  };
}

function formatTags(items: readonly string[]): string {
  return items.length > 0 ? items.map((t) => `\`${t}\``).join(', ') : '-';
}

function escapePipes(text: string): string {
  return text.replace(/\|/g, '\\|');
}

/**
 * Renders the lightweight `docs/KNOWLEDGE_INDEX.md` document.
 */
export function renderKnowledgeIndex(snapshot: KnowledgeBaseSnapshot): string {
  const lines: string[] = [
    '<!-- AUTO-GENERATED FILE: DO NOT EDIT MANUALLY. Run `pnpm knowledge:index` to regenerate. -->',
    '',
    '# Neeko Knowledge Index',
    '',
    '> Progressive retrieval index for `docs/ADR/`, `devlog/`, and `docs/IDEAS_BACKLOG.md`.',
    '> Precedence on conflicts: **active `docs/ADR/` > latest numbered `devlog/` > older `devlog/` entries**.',
    '',
    '## Active ADRs',
    '',
  ];

  if (snapshot.activeAdrs.length === 0) {
    lines.push('_No active ADRs yet._');
  } else {
    lines.push('| ID | Title | Date | Status | Topics | File |');
    lines.push('| :--- | :--- | :--- | :--- | :--- | :--- |');
    for (const adr of snapshot.activeAdrs) {
      lines.push(
        `| ${escapePipes(adr.id)} | ${escapePipes(adr.title)} | ${escapePipes(adr.date)} | ${escapePipes(adr.status)} | ${formatTags(adr.topics)} | [${escapePipes(adr.id)}](${adr.relativePath}) |`,
      );
    }
  }

  lines.push('', '## Superseded ADRs', '');

  if (snapshot.supersededAdrs.length === 0) {
    lines.push('_No superseded ADRs._');
  } else {
    lines.push('| ID | Title | Superseded By | File |');
    lines.push('| :--- | :--- | :--- | :--- |');
    for (const adr of snapshot.supersededAdrs) {
      const replacedBy = adr.supersededBy ? `\`${adr.supersededBy}\`` : '-';
      lines.push(
        `| ${escapePipes(adr.id)} | ${escapePipes(adr.title)} | ${replacedBy} | [${escapePipes(adr.id)}](${adr.relativePath}) |`,
      );
    }
  }

  lines.push('', '## Devlog Topic Index', '');

  if (snapshot.devlogs.length === 0) {
    lines.push('_No devlog entries yet._');
  } else {
    lines.push('| ID | Title | Date | Phase | Status | Topics | Decisions | File |');
    lines.push('| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |');
    for (const entry of snapshot.devlogs) {
      lines.push(
        `| ${escapePipes(entry.id)} | ${escapePipes(entry.title)} | ${escapePipes(entry.date)} | ${escapePipes(entry.phase)} | ${escapePipes(entry.status)} | ${formatTags(entry.topics)} | ${formatTags(entry.decisions)} | [View](${entry.relativePath}) |`,
      );
    }
  }

  lines.push('', '## Ideas Backlog', '');

  if (!snapshot.ideasBacklog.exists) {
    lines.push('_`docs/IDEAS_BACKLOG.md` not created yet. Capture ideas via `/capture-idea`._');
  } else {
    lines.push(
      `- Source: [IDEAS_BACKLOG.md](${snapshot.ideasBacklog.relativePath}) (${snapshot.ideasBacklog.items.length} item${snapshot.ideasBacklog.items.length === 1 ? '' : 's'})`,
    );
    for (const item of snapshot.ideasBacklog.items.slice(0, 10)) {
      lines.push(`  - ${item}`);
    }
    if (snapshot.ideasBacklog.items.length > 10) {
      lines.push(`  - _...and ${snapshot.ideasBacklog.items.length - 10} more in IDEAS_BACKLOG.md_`);
    }
  }

  lines.push('');
  return lines.join('\n');
}

export function buildKnowledgeIndex(rootDir = process.cwd()): {
  outputPath: string;
  content: string;
  snapshot: KnowledgeBaseSnapshot;
} {
  const snapshot = scanKnowledgeBase(rootDir);
  const content = renderKnowledgeIndex(snapshot);
  const docsDir = path.join(rootDir, 'docs');
  fs.mkdirSync(docsDir, { recursive: true });
  const outputPath = path.join(docsDir, 'KNOWLEDGE_INDEX.md');
  fs.writeFileSync(outputPath, content, 'utf8');
  return { outputPath, content, snapshot };
}

const isMainModule =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  const { outputPath, snapshot } = buildKnowledgeIndex();
  console.log(
    `Generated ${path.relative(process.cwd(), outputPath)} ` +
      `(active ADRs: ${snapshot.activeAdrs.length}, superseded ADRs: ${snapshot.supersededAdrs.length}, devlogs: ${snapshot.devlogs.length})`,
  );
}
