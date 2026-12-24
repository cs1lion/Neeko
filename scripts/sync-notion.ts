import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import notionSdk from '@notionhq/client';
import type {
  BlockObjectRequest,
  CreatePageParameters,
  RichTextItemRequest,
} from '@notionhq/client/build/src/api-endpoints.js';

export type FrontmatterValue = string | string[] | null;
export type FrontmatterRecord = Record<string, FrontmatterValue>;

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

const { Client } = notionSdk;

const MAX_RICH_TEXT_LENGTH = 2000;
const MAX_BLOCKS_PER_REQUEST = 100;
const DEVLOG_FILENAME_REGEX = /^(\d{3})-.*\.md$/i;

export interface DevlogDocument {
  readonly id: string;
  readonly title: string;
  readonly date: string;
  readonly phase: string;
  readonly status: string;
  readonly topics: readonly string[];
  readonly fileName: string;
  readonly relativePath: string;
  readonly body: string;
}

export interface SyncItemResult {
  readonly id: string;
  readonly title: string;
  readonly action: 'create' | 'update' | 'dry-run';
  readonly pageId?: string;
  readonly blockCount: number;
}

export interface NotionSyncSummary {
  readonly dryRun: boolean;
  readonly scanned: number;
  readonly skipped?: number;
  readonly results: readonly SyncItemResult[];
}

export interface NotionSyncClient {
  databases: {
    retrieve(args: { database_id: string }): Promise<{
      data_sources?: Array<{ id: string }>;
      properties?: Record<string, { type?: string }>;
    }>;
  };
  dataSources: {
    retrieve(args: { data_source_id: string }): Promise<{
      properties?: Record<string, { type?: string }>;
    }>;
    query(args: {
      data_source_id: string;
      filter?: {
        property: string;
        rich_text: { equals: string };
      };
      page_size?: number;
    }): Promise<{
      results: Array<{ id: string }>;
    }>;
  };
  pages: {
    create(args: {
      parent:
        | { type?: 'data_source_id'; data_source_id: string }
        | { type?: 'database_id'; database_id: string };
      properties: NonNullable<CreatePageParameters['properties']>;
      children?: BlockObjectRequest[];
    }): Promise<{ id: string }>;
    update(args: {
      page_id: string;
      properties: NonNullable<CreatePageParameters['properties']>;
    }): Promise<{ id: string }>;
  };
  blocks: {
    delete(args: { block_id: string }): Promise<unknown>;
    children: {
      list(args: { block_id: string; start_cursor?: string }): Promise<{
        results: Array<{ id: string }>;
        has_more: boolean;
        next_cursor: string | null;
      }>;
      append(args: {
        block_id: string;
        children: BlockObjectRequest[];
      }): Promise<unknown>;
    };
  };
}

function asString(value: FrontmatterValue | undefined, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asStringArray(value: FrontmatterValue | undefined): string[] {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string' && value.length > 0) return [value];
  return [];
}

/**
 * Outbound sanitization guard for content sent to Notion.
 *
 * Deterministic, zero-dependency, idempotent pure functions. The rules are
 * deliberately conservative: only well-known sensitive shapes are redacted;
 * ordinary prose, years, version numbers, short numbers and markdown link
 * targets are preserved.
 */

const SECRET_PATTERNS: ReadonlyArray<{ re: RegExp; replacement: string }> = [
  // GitHub fine-grained / classic OAuth tokens.
  { re: /github_pat_[A-Za-z0-9_]{20,}/g, replacement: '<redacted-secret>' },
  { re: /\bghp_[A-Za-z0-9]{20,}/g, replacement: '<redacted-secret>' },
  { re: /\bgh[ousr]_[A-Za-z0-9]{20,}/g, replacement: '<redacted-secret>' },
  // OpenAI-style `sk-...` and generic bearer credentials.
  { re: /\bsk-[A-Za-z0-9_-]{16,}/g, replacement: '<redacted-secret>' },
  { re: /Bearer\s+[A-Za-z0-9._~+/=-]+/g, replacement: '<redacted-secret>' },
];

/** Personal home prefixes; the username is removed together with the prefix. */
const HOME_PATH_RE =
  /(?:[A-Za-z]:(?:\\[Uu]sers\\|\/[Uu]sers\/)[A-Za-z0-9._-]+|\/(?:Users|home)\/[A-Za-z0-9._-]+)/g;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/** Phone / QQ / long numeric id: 11+ consecutive digits. */
const LONG_ID_RE = /\d{11,}/g;

/** A markdown link `[label](url)` or a bare `http(s)` URL, kept intact. */
const LINK_OR_URL_RE = /\[[^\]]*\]\(https?:\/\/[^)\s]+\)|https?:\/\/[^)\s]+/g;

function sanitizePlainText(text: string): string {
  let out = text;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern.re, pattern.replacement);
  }
  out = out.replace(HOME_PATH_RE, '<home>');
  out = out.replace(EMAIL_RE, '<email>');
  out = out.replace(LONG_ID_RE, '<redacted-id>');
  return out;
}

function sanitizeMarkdownToken(token: string): string {
  const linkMatch = token.match(/^\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)$/);
  if (!linkMatch) return token; // bare URL: leave untouched
  const safeLabel = sanitizePlainText(linkMatch[1]!);
  return `[${safeLabel}](${linkMatch[2]!})`;
}

/**
 * Redacts well-known sensitive shapes before content leaves for Notion.
 *
 * Rules, applied in this order (the second pass is a no-op, i.e. idempotent):
 * 1. Secret material — `github_pat_...`, `ghp_/gho_/ghu_/ghs_/ghr_...`,
 *    `sk-...`, `Bearer <token>` → `<redacted-secret>`.
 * 2. Personal home prefixes — `C:\Users\<name>\...`, `C:/Users/<name>/...`,
 *    `D:\Users\<name>\...`, `/Users/<name>/...`, `/home/<name>/...` → `<home>`
 *    (the username and the prefix are removed; the remainder of the path is kept).
 * 3. Email addresses → `<email>`.
 * 4. Runs of 11+ consecutive digits (phone / QQ / long numeric id) →
 *    `<redacted-id>`. Years, version numbers and short ids are untouched.
 *
 * Markdown link targets and bare `http(s)` URLs are preserved verbatim; only
 * the link label is sanitized. Other markdown structure (`**bold**`,
 * `` `code` ``, headings, fences) is left intact.
 */
export function sanitizeNotionText(text: string): string {
  let out = '';
  let lastIndex = 0;
  for (const match of text.matchAll(LINK_OR_URL_RE)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      out += sanitizePlainText(text.slice(lastIndex, idx));
    }
    out += sanitizeMarkdownToken(match[0]);
    lastIndex = idx + match[0].length;
  }
  if (lastIndex < text.length) {
    out += sanitizePlainText(text.slice(lastIndex));
  }
  return out;
}

/**
 * Returns a copy of a devlog document with every outbound text field
 * sanitized. The internal sequence `id` is kept unchanged because it doubles
 * as the idempotency lookup key; short sequence numbers are never matched by
 * the long-id rule anyway.
 */
export function sanitizeDevlogDocument(doc: DevlogDocument): DevlogDocument {
  return {
    ...doc,
    title: sanitizeNotionText(doc.title),
    phase: sanitizeNotionText(doc.phase),
    status: sanitizeNotionText(doc.status),
    topics: doc.topics.map((topic) => sanitizeNotionText(topic)),
    body: sanitizeNotionText(doc.body),
  };
}

/**
 * Scans `devlog/[0-9][0-9][0-9]-*.md` (explicitly ignoring TEMPLATE.md).
 */
export function scanDevlogFiles(rootDir: string): DevlogDocument[] {
  const devlogDir = path.join(rootDir, 'devlog');
  if (!fs.existsSync(devlogDir)) {
    return [];
  }

  const files = fs
    .readdirSync(devlogDir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        entry.name.toUpperCase() !== 'TEMPLATE.MD' &&
        DEVLOG_FILENAME_REGEX.test(entry.name),
    )
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const docs = files.map((fileName) => {
    const fullPath = path.join(devlogDir, fileName);
    const raw = fs.readFileSync(fullPath, 'utf8');
    const { frontmatter, body } = parseFrontmatter(raw);
    const numMatch = fileName.match(DEVLOG_FILENAME_REGEX);
    const id = asString(frontmatter.id, '').trim() || (numMatch?.[1] ?? '000');

    return {
      id,
      title: asString(frontmatter.title, fileName.replace(/\.md$/i, '')),
      date: asString(frontmatter.date, ''),
      phase: asString(frontmatter.phase, ''),
      status: asString(frontmatter.status, ''),
      topics: asStringArray(frontmatter.topics ?? frontmatter.tags),
      fileName,
      relativePath: `devlog/${fileName}`,
      body,
    };
  });

  const seenIds = new Map<string, string>();
  for (const doc of docs) {
    const prev = seenIds.get(doc.id);
    if (prev) {
      throw new Error(
        `Duplicate devlog id "${doc.id}" found in ${prev} and ${doc.relativePath}. ` +
          'Each numbered devlog file must have a unique id because Notion sync uses it as the idempotency key.',
      );
    }
    seenIds.set(doc.id, doc.relativePath);
  }

  return docs;
}

const SAFE_GIT_REF_RE = /^[A-Za-z0-9._/^~@{}:-]+$/;

export function parseOnlyIds(raw: string): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const part of raw.split(',')) {
    const id = part.trim();
    if (!id) continue;
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  if (ids.length === 0) {
    throw new Error('--only requires at least one devlog id (e.g. --only 012,013).');
  }
  return ids;
}

export function listChangedDevlogPaths(rootDir: string, sinceRef: string): string[] {
  const ref = sinceRef.trim();
  if (!ref || ref.startsWith('-') || !SAFE_GIT_REF_RE.test(ref)) {
    throw new Error(`Invalid git ref for --changed-since: "${sinceRef}".`);
  }

  let output: string;
  try {
    output = execFileSync(
      'git',
      ['diff', '--name-only', '--diff-filter=AMR', '--no-ext-diff', ref, 'HEAD', '--', 'devlog'],
      { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to compute changed devlog files since "${ref}": ${detail}`);
  }

  return output
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/\\/g, '/'))
    .filter((line) => line.length > 0);
}

export function parseSyncCliArgs(argv: readonly string[]): {
  dryRun: boolean;
  onlyIds?: string[];
  changedSince?: string;
} {
  let dryRun = false;
  const collectedOnly: string[] = [];
  let changedSince: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    // pnpm v11 forwards a literal "--" separator to script binaries.
    if (arg === '--') {
      continue;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--only') {
      const next = argv[++i];
      if (!next) {
        throw new Error('Missing value for --only (expected comma-separated devlog ids).');
      }
      for (const id of parseOnlyIds(next)) {
        if (!collectedOnly.includes(id)) collectedOnly.push(id);
      }
    } else if (arg.startsWith('--only=')) {
      for (const id of parseOnlyIds(arg.slice('--only='.length))) {
        if (!collectedOnly.includes(id)) collectedOnly.push(id);
      }
    } else if (arg === '--changed-since') {
      const next = argv[++i];
      if (!next) {
        throw new Error('Missing value for --changed-since (expected a git ref or SHA).');
      }
      changedSince = next.trim();
    } else if (arg.startsWith('--changed-since=')) {
      changedSince = arg.slice('--changed-since='.length).trim();
    } else {
      throw new Error(`Unknown CLI argument: "${arg}".`);
    }
  }

  return {
    dryRun,
    ...(collectedOnly.length > 0 ? { onlyIds: collectedOnly } : {}),
    ...(changedSince !== undefined ? { changedSince } : {}),
  };
}

function chunkString(text: string, maxLen = MAX_RICH_TEXT_LENGTH): string[] {
  if (text.length <= maxLen) return [text];
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += maxLen) {
    chunks.push(text.slice(i, i + maxLen));
  }
  return chunks;
}

function pushTextSegments(
  target: RichTextItemRequest[],
  content: string,
  options?: { bold?: boolean; code?: boolean; url?: string },
): void {
  if (!content) return;
  for (const part of chunkString(content)) {
    target.push({
      type: 'text',
      text: {
        content: part,
        ...(options?.url ? { link: { url: options.url } } : {}),
      },
      ...(options?.bold || options?.code
        ? {
            annotations: {
              ...(options.bold ? { bold: true } : {}),
              ...(options.code ? { code: true } : {}),
            },
          }
        : {}),
    });
  }
}

/**
 * Parses inline markdown (`**bold**`, `` `code` ``, `[label](https://...)`)
 * into Notion RichTextItemRequest[] while respecting the 2000-char limit.
 */
export function parseInlineRichText(text: string): RichTextItemRequest[] {
  const result: RichTextItemRequest[] = [];
  const tokenRegex = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
  let lastIndex = 0;

  for (const match of text.matchAll(tokenRegex)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      pushTextSegments(result, text.slice(lastIndex, idx));
    }

    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      const inner = token.slice(2, -2);
      const codeRegex = /`[^`]+`/g;
      let innerLast = 0;
      for (const codeMatch of inner.matchAll(codeRegex)) {
        const codeIdx = codeMatch.index ?? 0;
        if (codeIdx > innerLast) {
          pushTextSegments(result, inner.slice(innerLast, codeIdx), { bold: true });
        }
        pushTextSegments(result, codeMatch[0].slice(1, -1), { bold: true, code: true });
        innerLast = codeIdx + codeMatch[0].length;
      }
      if (innerLast < inner.length) {
        pushTextSegments(result, inner.slice(innerLast), { bold: true });
      }
    } else if (token.startsWith('`') && token.endsWith('`')) {
      pushTextSegments(result, token.slice(1, -1), { code: true });
    } else {
      const linkMatch = token.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
      if (linkMatch) {
        pushTextSegments(result, linkMatch[1]!, { url: linkMatch[2]! });
      } else {
        pushTextSegments(result, token);
      }
    }

    lastIndex = idx + token.length;
  }

  if (lastIndex < text.length) {
    pushTextSegments(result, text.slice(lastIndex));
  }

  return result.length > 0 ? result : [{ type: 'text', text: { content: '' } }];
}

type NotionCodeLanguage = Extract<
  BlockObjectRequest,
  { type?: 'code' }
>['code']['language'];

const SUPPORTED_CODE_LANGUAGES = new Set<string>([
  'abap', 'abc', 'agda', 'arduino', 'ascii art', 'assembly', 'bash', 'basic', 'bnf',
  'c', 'c#', 'c++', 'clojure', 'coffeescript', 'coq', 'css', 'dart', 'dhall', 'diff',
  'docker', 'ebnf', 'elixir', 'elm', 'erlang', 'f#', 'flow', 'fortran', 'gherkin',
  'glsl', 'go', 'graphql', 'groovy', 'haskell', 'hcl', 'html', 'idris', 'java',
  'javascript', 'json', 'julia', 'kotlin', 'latex', 'less', 'lisp', 'livescript',
  'llvm ir', 'lua', 'makefile', 'markdown', 'markup', 'matlab', 'mathematica',
  'mermaid', 'nix', 'notion formula', 'objective-c', 'ocaml', 'pascal', 'perl',
  'php', 'plain text', 'powershell', 'prolog', 'protobuf', 'purescript', 'python',
  'r', 'racket', 'reason', 'ruby', 'rust', 'sass', 'scala', 'scheme', 'scss',
  'shell', 'smalltalk', 'solidity', 'sql', 'swift', 'toml', 'typescript', 'vb.net',
  'verilog', 'vhdl', 'visual basic', 'webassembly', 'xml', 'yaml', 'java/c/c++/c#',
]);

function mapCodeLanguage(langRaw: string): NotionCodeLanguage {
  const normalized = langRaw.trim().toLowerCase();
  const aliases: Record<string, string> = {
    ts: 'typescript',
    tsx: 'typescript',
    js: 'javascript',
    jsx: 'javascript',
    sh: 'bash',
    zsh: 'bash',
    pwsh: 'powershell',
    yml: 'yaml',
    md: 'markdown',
    txt: 'plain text',
    text: 'plain text',
  };
  const mapped = aliases[normalized] ?? normalized;
  return (SUPPORTED_CODE_LANGUAGES.has(mapped) ? mapped : 'plain text') as NotionCodeLanguage;
}

type ToggleChildBlock = NonNullable<
  Extract<BlockObjectRequest, { type?: 'toggle' }>['toggle']['children']
>[number];

function convertMarkdownLines(lines: string[], allowToggle: boolean): BlockObjectRequest[] {
  const blocks: BlockObjectRequest[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // <details> ... <summary>...</summary> ... </details> -> Notion Toggle block
    if (allowToggle && /^<details>/i.test(trimmed)) {
      const innerLines: string[] = [];
      let summaryText = 'Details';
      i++;
      while (i < lines.length && !/^<\/details>/i.test(lines[i]!.trim())) {
        const innerLine = lines[i]!;
        const summaryMatch = innerLine.match(/<summary>([\s\S]*?)<\/summary>/i);
        if (summaryMatch) {
          summaryText = summaryMatch[1]!.trim() || 'Details';
        } else {
          innerLines.push(innerLine);
        }
        i++;
      }
      if (i < lines.length && /^<\/details>/i.test(lines[i]!.trim())) {
        i++;
      }

      const childBlocks = convertMarkdownLines(innerLines, false) as ToggleChildBlock[];
      blocks.push({
        object: 'block',
        type: 'toggle',
        toggle: {
          rich_text: parseInlineRichText(summaryText),
          ...(childBlocks.length > 0 ? { children: childBlocks } : {}),
        },
      });
      continue;
    }

    // Fenced code block ```lang
    if (trimmed.startsWith('```')) {
      const lang = mapCodeLanguage(trimmed.slice(3));
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith('```')) {
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length && lines[i]!.trim().startsWith('```')) {
        i++;
      }
      const codeContent = codeLines.join('\n');
      blocks.push({
        object: 'block',
        type: 'code',
        code: {
          language: lang,
          rich_text: chunkString(codeContent).map((part) => ({
            type: 'text',
            text: { content: part },
          })),
        },
      });
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ object: 'block', type: 'divider', divider: {} });
      i++;
      continue;
    }

    // Headings
    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const text = headingMatch[2]!.trim();
      const richText = parseInlineRichText(text);
      if (level === 1) {
        blocks.push({ object: 'block', type: 'heading_1', heading_1: { rich_text: richText } });
      } else if (level === 2) {
        blocks.push({ object: 'block', type: 'heading_2', heading_2: { rich_text: richText } });
      } else {
        blocks.push({ object: 'block', type: 'heading_3', heading_3: { rich_text: richText } });
      }
      i++;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith('>')) {
        quoteLines.push(lines[i]!.trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push({
        object: 'block',
        type: 'quote',
        quote: { rich_text: parseInlineRichText(quoteLines.join('\n')) },
      });
      continue;
    }

    // Bulleted list item
    const bulletMatch = line.match(/^\s*[-*+]\s+(.+)$/);
    if (bulletMatch) {
      blocks.push({
        object: 'block',
        type: 'bulleted_list_item',
        bulleted_list_item: { rich_text: parseInlineRichText(bulletMatch[1]!.trim()) },
      });
      i++;
      continue;
    }

    // Numbered list item
    const numberedMatch = line.match(/^\s*\d+\.\s+(.+)$/);
    if (numberedMatch) {
      blocks.push({
        object: 'block',
        type: 'numbered_list_item',
        numbered_list_item: { rich_text: parseInlineRichText(numberedMatch[1]!.trim()) },
      });
      i++;
      continue;
    }

    // Paragraph (collect consecutive plain lines)
    const paraLines: string[] = [trimmed];
    i++;
    while (i < lines.length) {
      const next = lines[i]!;
      const nextTrimmed = next.trim();
      if (
        !nextTrimmed ||
        nextTrimmed.startsWith('```') ||
        nextTrimmed.startsWith('>') ||
        /^#{1,6}\s+/.test(next) ||
        /^\s*[-*+]\s+/.test(next) ||
        /^\s*\d+\.\s+/.test(next) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(nextTrimmed) ||
        (allowToggle && /^<details>/i.test(nextTrimmed))
      ) {
        break;
      }
      paraLines.push(nextTrimmed);
      i++;
    }

    blocks.push({
      object: 'block',
      type: 'paragraph',
      paragraph: { rich_text: parseInlineRichText(paraLines.join(' ')) },
    });
  }

  return blocks;
}

/**
 * Converts Markdown content (including `<details><summary>...</summary>...</details>`)
 * into Notion API BlockObjectRequest[].
 */
export function markdownToNotionBlocks(markdown: string): BlockObjectRequest[] {
  return convertMarkdownLines(sanitizeNotionText(markdown).split(/\r?\n/), true);
}

/**
 * Exact (Chinese) column names of the Notion devlog database.
 * Notion matches property names literally, so these MUST equal the database columns.
 */
export const NOTION_PROPERTY_NAMES = {
  /** title */
  title: '标题',
  /** rich_text — also the idempotency key used by `dataSources.query` */
  issue: '期数',
  /** select */
  phase: '阶段',
  /** select */
  status: '状态',
  /** date */
  date: '日期',
  /** multi_select */
  tags: '标签',
} as const;

/** Shape of the property schema returned by `databases.retrieve` / `dataSources.retrieve`. */
export type NotionPropertySchema = Record<string, { type?: string }>;

/** Maps a logical devlog field onto the column that actually exists in the data source. */
export interface NotionPropertyMapping {
  readonly title: string;
  readonly issue?: string;
  readonly phase?: string;
  readonly status?: string;
  readonly date?: string;
  readonly tags?: string;
}

type PropertyFieldKey = keyof NotionPropertyMapping;

const DEFAULT_PROPERTY_MAPPING: NotionPropertyMapping = {
  title: NOTION_PROPERTY_NAMES.title,
  issue: NOTION_PROPERTY_NAMES.issue,
  phase: NOTION_PROPERTY_NAMES.phase,
  status: NOTION_PROPERTY_NAMES.status,
  date: NOTION_PROPERTY_NAMES.date,
  tags: NOTION_PROPERTY_NAMES.tags,
};

/** Accepted column names per field, so both Chinese and English databases work. */
const FIELD_ALIASES: Record<PropertyFieldKey, readonly string[]> = {
  title: [NOTION_PROPERTY_NAMES.title, 'Title', 'Name', '名称'],
  issue: [NOTION_PROPERTY_NAMES.issue, 'Issue'],
  phase: [NOTION_PROPERTY_NAMES.phase, 'Phase'],
  status: [NOTION_PROPERTY_NAMES.status, 'Status'],
  date: [NOTION_PROPERTY_NAMES.date, 'Date'],
  tags: [NOTION_PROPERTY_NAMES.tags, 'Topics', 'Tags'],
};

const FIELD_TYPES: Record<PropertyFieldKey, string> = {
  title: 'title',
  issue: 'rich_text',
  phase: 'select',
  status: 'select',
  date: 'date',
  tags: 'multi_select',
};

/** Fields that are simply skipped (with a warning) when the column is absent. */
const OPTIONAL_FIELDS = ['phase', 'status', 'date', 'tags'] as const;

/**
 * Resolves devlog fields against the real data source schema. A column that is
 * missing — or exists with a different type — is left unmapped instead of being
 * sent to Notion, which would reject the whole request with `validation_error`.
 */
export function resolvePropertyMapping(
  schema: NotionPropertySchema | undefined,
): NotionPropertyMapping {
  if (!schema || Object.keys(schema).length === 0) {
    return DEFAULT_PROPERTY_MAPPING;
  }

  const resolved: Partial<Record<PropertyFieldKey, string>> = {};

  for (const key of Object.keys(FIELD_ALIASES) as PropertyFieldKey[]) {
    const expectedType = FIELD_TYPES[key];
    resolved[key] = FIELD_ALIASES[key].find((name) => schema[name]?.type === expectedType);
  }

  // A Notion data source always has exactly one title column; fall back to it.
  resolved.title ??= Object.entries(schema).find(([, prop]) => prop?.type === 'title')?.[0];

  return { ...resolved, title: resolved.title ?? NOTION_PROPERTY_NAMES.title };
}

const MAX_SELECT_OPTION_LENGTH = 100;

function validateSelectOptionName(fieldName: string, rawName: string): string {
  const sanitized = sanitizeNotionText(rawName);
  if (sanitized.includes(',')) {
    throw new Error(
      `Invalid Notion ${fieldName} option "${sanitized}": Notion select/multi_select option names cannot contain commas.`,
    );
  }
  if (sanitized.length > MAX_SELECT_OPTION_LENGTH) {
    throw new Error(
      `Invalid Notion ${fieldName} option "${sanitized}": length ${sanitized.length} exceeds Notion's ${MAX_SELECT_OPTION_LENGTH}-character limit.`,
    );
  }
  return sanitized;
}

/**
 * Builds Notion database page properties from a parsed DevlogDocument,
 * writing only the columns resolved by `resolvePropertyMapping`.
 */
export function buildNotionProperties(
  doc: DevlogDocument,
  mapping: NotionPropertyMapping = DEFAULT_PROPERTY_MAPPING,
): NonNullable<CreatePageParameters['properties']> {
  const properties: NonNullable<CreatePageParameters['properties']> = {
    [mapping.title]: {
      title: [{ type: 'text', text: { content: sanitizeNotionText(doc.title) } }],
    },
  };

  if (mapping.issue) {
    properties[mapping.issue] = {
      rich_text: [{ type: 'text', text: { content: sanitizeNotionText(doc.id) } }],
    };
  }
  if (mapping.tags) {
    properties[mapping.tags] = {
      multi_select: doc.topics.map((name) => ({
        name: validateSelectOptionName('topics', name),
      })),
    };
  }
  if (doc.date && mapping.date) {
    properties[mapping.date] = { date: { start: doc.date } };
  }
  if (doc.phase && mapping.phase) {
    properties[mapping.phase] = {
      select: { name: validateSelectOptionName('phase', doc.phase) },
    };
  }
  if (doc.status && mapping.status) {
    properties[mapping.status] = {
      select: { name: validateSelectOptionName('status', doc.status) },
    };
  }

  return properties;
}

/**
 * Accepts a bare 32-hex id, a dashed UUID, or the URL copied from a Notion
 * browser tab (`https://www.notion.so/<workspace>/<name>-<32hex>?v=<viewId>`)
 * and returns the canonical dashed database id.
 */
export function normalizeNotionDatabaseId(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('NOTION_DATABASE_ID is empty.');
  }

  const dashed = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(trimmed);
  if (dashed) {
    return dashed[0].toLowerCase();
  }

  // A pasted browser URL carries a `?v=<viewId>` suffix; only the path holds the database id.
  const pathOnly = trimmed.split(/[?#]/, 1)[0] ?? trimmed;
  const hexRuns = pathOnly.match(/[0-9a-f]{32}/gi);
  const bare = hexRuns?.[hexRuns.length - 1];

  if (!bare) {
    throw new Error(
      `NOTION_DATABASE_ID does not contain a valid Notion id: "${raw}". ` +
        'Expected a 32-character hex id or a Notion database URL.',
    );
  }

  const hex = bare.toLowerCase();
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function resolveDatabaseTarget(
  notion: NotionSyncClient,
  databaseId: string,
): Promise<{ dataSourceId: string; schema: NotionPropertySchema | undefined }> {
  // A browser URL / database id is NOT a data source id. Resolve it first:
  // `dataSources.query` and `pages.create` both need the data source id.
  const db = await notion.databases.retrieve({ database_id: databaseId });
  const dataSourceId = db.data_sources?.[0]?.id;

  if (!dataSourceId) {
    throw new Error(
      `Notion database ${databaseId} exposes no data source. ` +
        'Make sure NOTION_DATABASE_ID points at a database (not a page) and that the integration has access to it.',
    );
  }

  // Since API version 2025-09-03 the column definitions live on the data source.
  let schema = db.properties;
  if (!schema) {
    const ds = await notion.dataSources.retrieve({ data_source_id: dataSourceId });
    schema = ds.properties;
  }

  return { dataSourceId, schema };
}

async function replacePageBlocks(
  notion: NotionSyncClient,
  pageId: string,
  blocks: BlockObjectRequest[],
): Promise<void> {
  let cursor: string | undefined;
  const existingIds: string[] = [];

  do {
    const res = await notion.blocks.children.list({
      block_id: pageId,
      ...(cursor ? { start_cursor: cursor } : {}),
    });
    for (const block of res.results) {
      existingIds.push(block.id);
    }
    cursor = res.has_more && res.next_cursor ? res.next_cursor : undefined;
  } while (cursor);

  for (const blockId of existingIds) {
    await notion.blocks.delete({ block_id: blockId });
  }

  for (let i = 0; i < blocks.length; i += MAX_BLOCKS_PER_REQUEST) {
    await notion.blocks.children.append({
      block_id: pageId,
      children: blocks.slice(i, i + MAX_BLOCKS_PER_REQUEST),
    });
  }
}

export interface SyncOptions {
  readonly rootDir?: string;
  readonly dryRun?: boolean;
  readonly env?: NodeJS.ProcessEnv;
  readonly notionClient?: NotionSyncClient;
  readonly onlyIds?: readonly string[];
  readonly changedSince?: string;
}

/**
 * Synchronizes numbered `devlog/00N-*.md` entries into the configured Notion Database.
 * Optionally restricts the run to `--only` IDs and/or files changed since a git ref.
 */
export async function syncDevsToNotion(options: SyncOptions = {}): Promise<NotionSyncSummary> {
  const rootDir = options.rootDir ?? process.cwd();
  const dryRun = options.dryRun ?? false;
  const env = options.env ?? process.env;

  const allDocs = scanDevlogFiles(rootDir);
  let docs = allDocs;
  const hasFilter = options.onlyIds !== undefined || options.changedSince !== undefined;

  if (options.onlyIds !== undefined) {
    const requested = new Set(
      options.onlyIds.map((id) => id.trim()).filter((id) => id.length > 0),
    );
    if (requested.size === 0) {
      throw new Error('--only requires at least one devlog id (e.g. --only 012,013).');
    }
    const available = new Set(allDocs.map((doc) => doc.id));
    const missingIds = [...requested].filter((id) => !available.has(id));
    if (missingIds.length > 0) {
      throw new Error(`Unknown devlog id(s) requested via --only: ${missingIds.join(', ')}.`);
    }
    docs = docs.filter((doc) => requested.has(doc.id));
  }

  if (options.changedSince !== undefined) {
    const changedSet = new Set(listChangedDevlogPaths(rootDir, options.changedSince));
    docs = docs.filter((doc) => changedSet.has(doc.relativePath));
  }

  const skipped = allDocs.length - docs.length;

  if (docs.length === 0 && hasFilter) {
    return { dryRun, scanned: 0, skipped, results: [] };
  }

  if (dryRun) {
    const results: SyncItemResult[] = docs.map((doc) => {
      const blocks = markdownToNotionBlocks(doc.body);
      buildNotionProperties(doc);
      return {
        id: doc.id,
        title: doc.title,
        action: 'dry-run',
        blockCount: blocks.length,
      };
    });
    return {
      dryRun: true,
      scanned: docs.length,
      ...(hasFilter ? { skipped } : {}),
      results,
    };
  }

  const token = env.NOTION_TOKEN?.trim();
  const rawDatabaseId = env.NOTION_DATABASE_ID?.trim();
  const missing: string[] = [];
  if (!token) missing.push('NOTION_TOKEN');
  if (!rawDatabaseId) missing.push('NOTION_DATABASE_ID');

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missing.join(', ')}. ` +
        'Set them in your environment (or GitHub Secrets), or pass --dry-run to preview locally.',
    );
  }

  const databaseId = normalizeNotionDatabaseId(rawDatabaseId!);

  const notion: NotionSyncClient =
    options.notionClient ?? (new Client({ auth: token }) as unknown as NotionSyncClient);

  const { dataSourceId, schema } = await resolveDatabaseTarget(notion, databaseId);
  const mapping = resolvePropertyMapping(schema);
  const issueProperty = mapping.issue;

  if (!issueProperty) {
    throw new Error(
      'The Notion data source has no rich_text column for the devlog id ' +
        `(expected one of: ${FIELD_ALIASES.issue.join(', ')}). ` +
        'Add it so repeated runs update the same page instead of creating duplicates.',
    );
  }

  for (const field of OPTIONAL_FIELDS) {
    if (!mapping[field]) {
      console.warn(
        `[sync-notion] Skipping "${field}": no ${FIELD_TYPES[field]} column named ` +
          `${FIELD_ALIASES[field].join(' / ')} in the data source. ` +
          'Add that column in Notion to sync this field.',
      );
    }
  }

  const results: SyncItemResult[] = [];

  for (const doc of docs) {
    const properties = buildNotionProperties(doc, mapping);
    const blocks = markdownToNotionBlocks(doc.body);

    const existing = await notion.dataSources.query({
      data_source_id: dataSourceId,
      filter: {
        property: issueProperty,
        rich_text: { equals: doc.id },
      },
      page_size: 1,
    });

    const existingPage = existing.results[0];
    if (existingPage) {
      await notion.pages.update({ page_id: existingPage.id, properties });
      await replacePageBlocks(notion, existingPage.id, blocks);
      results.push({
        id: doc.id,
        title: doc.title,
        action: 'update',
        pageId: existingPage.id,
        blockCount: blocks.length,
      });
    } else {
      const initialChunk = blocks.slice(0, MAX_BLOCKS_PER_REQUEST);
      const created = await notion.pages.create({
        parent: { type: 'data_source_id', data_source_id: dataSourceId },
        properties,
        children: initialChunk,
      });
      for (let i = MAX_BLOCKS_PER_REQUEST; i < blocks.length; i += MAX_BLOCKS_PER_REQUEST) {
        await notion.blocks.children.append({
          block_id: created.id,
          children: blocks.slice(i, i + MAX_BLOCKS_PER_REQUEST),
        });
      }
      results.push({
        id: doc.id,
        title: doc.title,
        action: 'create',
        pageId: created.id,
        blockCount: blocks.length,
      });
    }
  }

  return {
    dryRun: false,
    scanned: docs.length,
    ...(hasFilter ? { skipped } : {}),
    results,
  };
}

const isMainModule =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  try {
    const cli = parseSyncCliArgs(process.argv.slice(2));
    const summary = await syncDevsToNotion({
      dryRun: cli.dryRun,
      ...(cli.onlyIds ? { onlyIds: cli.onlyIds } : {}),
      ...(cli.changedSince !== undefined ? { changedSince: cli.changedSince } : {}),
    });
    const modeLabel = summary.dryRun ? '[DRY-RUN]' : '[LIVE]';
    const skipNote =
      summary.skipped !== undefined && summary.skipped > 0
        ? ` (skipped ${summary.skipped})`
        : '';
    console.log(`${modeLabel} Scanned ${summary.scanned} devlog file(s)${skipNote}:`);
    for (const item of summary.results) {
      console.log(
        `  - #${item.id} (${item.action}, ${item.blockCount} blocks): ${item.title}` +
          (item.pageId ? ` -> ${item.pageId}` : ''),
      );
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[sync-notion] Error: ${message}`);
    process.exitCode = 1;
  }
}
