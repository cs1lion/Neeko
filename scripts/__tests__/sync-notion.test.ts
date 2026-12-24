import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildNotionProperties,
  markdownToNotionBlocks,
  normalizeNotionDatabaseId,
  parseInlineRichText,
  parseOnlyIds,
  parseSyncCliArgs,
  resolvePropertyMapping,
  sanitizeDevlogDocument,
  sanitizeNotionText,
  scanDevlogFiles,
  syncDevsToNotion,
  type NotionSyncClient,
} from '../sync-notion.js';

/** A data source that has every devlog column, using the Chinese names. */
const FULL_SCHEMA = {
  标题: { type: 'title' },
  期数: { type: 'rich_text' },
  阶段: { type: 'select' },
  状态: { type: 'select' },
  日期: { type: 'date' },
  标签: { type: 'multi_select' },
};

const tempDirs: string[] = [];

function createTempRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-notion-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('normalizeNotionDatabaseId', () => {
  it('accepts a bare 32-hex id, a dashed UUID, and a pasted browser URL', () => {
    expect(normalizeNotionDatabaseId('1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d')).toBe(
      '1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d',
    );
    expect(normalizeNotionDatabaseId('1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d')).toBe(
      '1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d',
    );
    expect(
      normalizeNotionDatabaseId(
        '  https://www.notion.so/neeko/Devlog-1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d?v=9f8e7d6c5b4a39281706f5e4d3c2b1a0  ',
      ),
    ).toBe('1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d');
  });

  it('ignores the ?v= view id so the database id wins', () => {
    // The view id is dropped, so even a hex-only id in the query cannot be picked.
    expect(
      normalizeNotionDatabaseId('https://www.notion.so/1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d?v=9f8e7d6c5b4a39281706f5e4d3c2b1a0'),
    ).toBe('1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d');
  });

  it('rejects values without a Notion id', () => {
    expect(() => normalizeNotionDatabaseId('not-a-database')).toThrow(
      /NOTION_DATABASE_ID does not contain a valid Notion id/,
    );
  });
});

describe('scanDevlogFiles', () => {
  it('scans numbered devlog files and ignores TEMPLATE.md and non-numbered files', () => {
    const repo = createTempRepo();
    fs.mkdirSync(path.join(repo, 'devlog'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'devlog', 'TEMPLATE.md'), '# Template');
    fs.writeFileSync(path.join(repo, 'devlog', 'README.md'), '# Readme');
    fs.writeFileSync(
      path.join(repo, 'devlog', '001-genesis.md'),
      [
        '---',
        'id: "001"',
        'title: "001 - Genesis"',
        'date: "2026-11-22"',
        'phase: "Phase 1"',
        'status: "Done"',
        'topics: ["protocol", "adr"]',
        '---',
        '',
        '# Genesis',
      ].join('\n'),
    );

    const docs = scanDevlogFiles(repo);
    expect(docs).toHaveLength(1);
    expect(docs[0]?.id).toBe('001');
    expect(docs[0]?.topics).toEqual(['protocol', 'adr']);
  });

  it('rejects duplicate devlog ids across numbered files', () => {
    const repo = createTempRepo();
    fs.mkdirSync(path.join(repo, 'devlog'), { recursive: true });
    fs.writeFileSync(
      path.join(repo, 'devlog', '001-first.md'),
      '---\nid: "001"\ntitle: "First"\n---\nOne',
    );
    fs.writeFileSync(
      path.join(repo, 'devlog', '002-duplicate.md'),
      '---\nid: "001"\ntitle: "Dup"\n---\nTwo',
    );

    expect(() => scanDevlogFiles(repo)).toThrow(
      /Duplicate devlog id "001".*001-first\.md.*002-duplicate\.md/,
    );
  });

  it('trims frontmatter id and falls back to filename number when id is blank', () => {
    const repo = createTempRepo();
    fs.mkdirSync(path.join(repo, 'devlog'), { recursive: true });
    fs.writeFileSync(
      path.join(repo, 'devlog', '001-blank.md'),
      '---\nid: "   "\ntitle: "Blank"\n---\nOne',
    );
    fs.writeFileSync(
      path.join(repo, 'devlog', '002-padded.md'),
      '---\nid: " 002 "\ntitle: "Padded"\n---\nTwo',
    );

    const docs = scanDevlogFiles(repo);
    expect(docs.map((d) => d.id)).toEqual(['001', '002']);

    fs.writeFileSync(
      path.join(repo, 'devlog', '003-collides-trimmed.md'),
      '---\nid: "002"\ntitle: "Dup"\n---\nThree',
    );
    expect(() => scanDevlogFiles(repo)).toThrow(/Duplicate devlog id "002"/);
  });
});

describe('markdownToNotionBlocks', () => {
  it('converts headings, lists, code blocks, quotes, and <details> into Toggle blocks', () => {
    const md = [
      '# Main Heading',
      '## Sub Heading',
      '',
      'A paragraph with **bold**, `inlineCode`, and [link](https://example.com).',
      '',
      '- Bullet one',
      '1. Numbered one',
      '',
      '> Quoted insight',
      '',
      '```ts',
      'const neeko = true;',
      '```',
      '',
      '<details>',
      '<summary>沟通细节与技术备忘</summary>',
      '',
      '### 内部小节',
      '- 细节 A',
      '',
      '</details>',
    ].join('\n');

    const blocks = markdownToNotionBlocks(md);
    const types = blocks.map((b) => b.type);

    expect(types).toEqual([
      'heading_1',
      'heading_2',
      'paragraph',
      'bulleted_list_item',
      'numbered_list_item',
      'quote',
      'code',
      'toggle',
    ]);

    const codeBlock = blocks[6] as Extract<(typeof blocks)[number], { type?: 'code' }>;
    expect(codeBlock.code.language).toBe('typescript');

    const toggleBlock = blocks[7] as Extract<(typeof blocks)[number], { type?: 'toggle' }>;
    expect(toggleBlock.toggle.rich_text[0]?.type).toBe('text');
    expect(toggleBlock.toggle.children).toHaveLength(2);
    expect(toggleBlock.toggle.children?.[0]?.type).toBe('heading_3');
    expect(toggleBlock.toggle.children?.[1]?.type).toBe('bulleted_list_item');
  });

  it('chunks rich_text segments exceeding 2000 characters', () => {
    const longText = 'a'.repeat(4500);
    const segments = parseInlineRichText(longText);
    expect(segments).toHaveLength(3);
    expect((segments[0] as { text: { content: string } }).text.content).toHaveLength(2000);
    expect((segments[2] as { text: { content: string } }).text.content).toHaveLength(500);
  });

  it('renders inline code inside bold spans without leaking literal backticks', () => {
    const segments = parseInlineRichText('**记忆库分拆（`SplitBrainStore`）与 `main`**');
    expect(segments).toEqual([
      { type: 'text', text: { content: '记忆库分拆（' }, annotations: { bold: true } },
      { type: 'text', text: { content: 'SplitBrainStore' }, annotations: { bold: true, code: true } },
      { type: 'text', text: { content: '）与 ' }, annotations: { bold: true } },
      { type: 'text', text: { content: 'main' }, annotations: { bold: true, code: true } },
    ]);
  });
});

describe('resolvePropertyMapping', () => {
  it('maps English columns and drops the ones the data source lacks', () => {
    const mapping = resolvePropertyMapping({
      Title: { type: 'title' },
      期数: { type: 'rich_text' },
      日期: { type: 'date' },
    });

    expect(mapping).toEqual({ title: 'Title', issue: '期数', date: '日期' });
    expect(mapping.phase).toBeUndefined();
    expect(mapping.status).toBeUndefined();
    expect(mapping.tags).toBeUndefined();
  });

  it('ignores a column whose name matches but whose type does not', () => {
    const mapping = resolvePropertyMapping({
      Name: { type: 'title' },
      期数: { type: 'rich_text' },
      Topics: { type: 'rich_text' },
    });

    expect(mapping.title).toBe('Name');
    expect(mapping.tags).toBeUndefined();
  });

  it('falls back to the single title column and to defaults without a schema', () => {
    expect(resolvePropertyMapping({ 任意标题列: { type: 'title' } }).title).toBe('任意标题列');
    expect(resolvePropertyMapping(undefined)).toEqual({
      title: '标题',
      issue: '期数',
      phase: '阶段',
      status: '状态',
      date: '日期',
      tags: '标签',
    });
  });
});

describe('syncDevsToNotion', () => {
  it('runs dry-run without Notion credentials', async () => {
    const repo = createTempRepo();
    fs.mkdirSync(path.join(repo, 'devlog'), { recursive: true });
    fs.writeFileSync(
      path.join(repo, 'devlog', '001-test.md'),
      '---\nid: "001"\ntitle: "Test Entry"\ndate: "2026-11-22"\nphase: "Phase 1"\nstatus: "Done"\ntopics: ["test"]\n---\nHello world',
    );

    const summary = await syncDevsToNotion({ rootDir: repo, dryRun: true, env: {} });
    expect(summary.dryRun).toBe(true);
    expect(summary.scanned).toBe(1);
    expect(summary.results[0]).toEqual({
      id: '001',
      title: 'Test Entry',
      action: 'dry-run',
      blockCount: 1,
    });
  });

  it('rejects commas and >100-character names in select/multi_select properties', () => {
    const baseDoc = {
      id: '014',
      title: 'Test',
      date: '2026-12-16',
      phase: 'A, B',
      status: 'Done',
      topics: ['ok'],
      fileName: '014-test.md',
      relativePath: 'devlog/014-test.md',
      body: 'Body',
    };

    expect(() => buildNotionProperties(baseDoc)).toThrow(/phase.*cannot contain commas/);
    expect(() => buildNotionProperties({ ...baseDoc, phase: 'A / B', status: 'Done, Shipped' })).toThrow(
      /status.*cannot contain commas/,
    );
    expect(() => buildNotionProperties({ ...baseDoc, phase: 'A / B', topics: ['bad,tag'] })).toThrow(
      /topics.*cannot contain commas/,
    );
    expect(() =>
      buildNotionProperties({ ...baseDoc, phase: 'x'.repeat(101) }),
    ).toThrow(/phase.*100-character limit/);
  });

  it('throws a clear error when NOTION_TOKEN or NOTION_DATABASE_ID is missing in live mode', async () => {
    const repo = createTempRepo();
    await expect(
      syncDevsToNotion({ rootDir: repo, dryRun: false, env: {} }),
    ).rejects.toThrow(/NOTION_TOKEN, NOTION_DATABASE_ID/);
  });

  it('creates new pages and updates existing pages idempotently by 期数', async () => {
    const repo = createTempRepo();
    fs.mkdirSync(path.join(repo, 'devlog'), { recursive: true });
    fs.writeFileSync(
      path.join(repo, 'devlog', '001-first.md'),
      '---\nid: "001"\ntitle: "First"\ndate: "2026-11-22"\nphase: "Phase 1"\nstatus: "Done"\ntopics: ["a"]\n---\nBody 1',
    );
    fs.writeFileSync(
      path.join(repo, 'devlog', '002-second.md'),
      '---\nid: "002"\ntitle: "Second"\ndate: "2026-11-22"\nphase: "Phase 1"\nstatus: "Done"\ntopics: ["b"]\n---\nBody 2',
    );

    const mockClient: NotionSyncClient = {
      databases: {
        retrieve: vi.fn(async () => ({
          data_sources: [{ id: 'ds_123' }],
          properties: FULL_SCHEMA,
        })),
      },
      dataSources: {
        retrieve: vi.fn(async () => ({ properties: FULL_SCHEMA })),
        query: vi.fn(async ({ filter }) => {
          if (filter?.rich_text.equals === '001') {
            return { results: [{ id: 'page_existing_001' }] };
          }
          return { results: [] };
        }),
      },
      pages: {
        create: vi.fn(async () => ({ id: 'page_created_002' })),
        update: vi.fn(async () => ({ id: 'page_existing_001' })),
      },
      blocks: {
        delete: vi.fn(async () => ({})),
        children: {
          list: vi.fn(async () => ({
            results: [{ id: 'old_block_1' }],
            has_more: false,
            next_cursor: null,
          })),
          append: vi.fn(async () => ({})),
        },
      },
    };

    const summary = await syncDevsToNotion({
      rootDir: repo,
      dryRun: false,
      env: { NOTION_TOKEN: 'secret_test', NOTION_DATABASE_ID: '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d' },
      notionClient: mockClient,
    });

    expect(summary.scanned).toBe(2);
    expect(summary.results).toEqual([
      { id: '001', title: 'First', action: 'update', pageId: 'page_existing_001', blockCount: 1 },
      { id: '002', title: 'Second', action: 'create', pageId: 'page_created_002', blockCount: 1 },
    ]);
    expect(mockClient.pages.update).toHaveBeenCalledTimes(1);
    expect(mockClient.blocks.delete).toHaveBeenCalledWith({ block_id: 'old_block_1' });
    expect(mockClient.pages.create).toHaveBeenCalledTimes(1);

    // The database id is resolved to a data source before querying/creating.
    expect(mockClient.databases.retrieve).toHaveBeenCalledWith({
      database_id: '1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d',
    });
    expect(mockClient.dataSources.query).toHaveBeenCalledWith(
      expect.objectContaining({ data_source_id: 'ds_123' }),
    );
    expect(mockClient.pages.create).toHaveBeenCalledWith(
      expect.objectContaining({
        parent: { type: 'data_source_id', data_source_id: 'ds_123' },
      }),
    );

    const props = buildNotionProperties(scanDevlogFiles(repo)[0]!);
    expect(Object.keys(props).sort()).toEqual(
      ['标题', '期数', '阶段', '状态', '日期', '标签'].sort(),
    );
    expect(props['标题']).toEqual({ title: [{ type: 'text', text: { content: 'First' } }] });
    expect(props['期数']).toEqual({ rich_text: [{ type: 'text', text: { content: '001' } }] });
    expect(props['阶段']).toEqual({ select: { name: 'Phase 1' } });
    expect(props['状态']).toEqual({ select: { name: 'Done' } });
    expect(props['日期']).toEqual({ date: { start: '2026-11-22' } });
    expect(props['标签']).toEqual({ multi_select: [{ name: 'a' }] });

    // Idempotency lookup filters on the exact 期数 column.
    expect(mockClient.dataSources.query).toHaveBeenCalledWith(
      expect.objectContaining({ filter: { property: '期数', rich_text: { equals: '001' } } }),
    );
    expect(mockClient.pages.create).toHaveBeenCalledWith(
      expect.objectContaining({
        properties: expect.objectContaining({ 标题: expect.anything(), 期数: expect.anything() }),
      }),
    );
  });

  it('normalizes a pasted Notion URL, then queries and creates through the data source id', async () => {
    const repo = createTempRepo();
    fs.mkdirSync(path.join(repo, 'devlog'), { recursive: true });
    fs.writeFileSync(
      path.join(repo, 'devlog', '003-from-url.md'),
      '---\nid: "003"\ntitle: "From URL"\ndate: "2026-11-22"\nphase: "Phase 1"\nstatus: "Done"\ntopics: ["c"]\n---\nBody 3',
    );

    const mockClient: NotionSyncClient = {
      databases: {
        retrieve: vi.fn(async () => ({ data_sources: [{ id: 'ds_from_url' }] })),
      },
      dataSources: {
        retrieve: vi.fn(async () => ({ properties: FULL_SCHEMA })),
        query: vi.fn(async () => ({ results: [] })),
      },
      pages: {
        create: vi.fn(async () => ({ id: 'page_created_003' })),
        update: vi.fn(async () => ({ id: 'page_unused' })),
      },
      blocks: {
        delete: vi.fn(async () => ({})),
        children: {
          list: vi.fn(async () => ({ results: [], has_more: false, next_cursor: null })),
          append: vi.fn(async () => ({})),
        },
      },
    };

    const summary = await syncDevsToNotion({
      rootDir: repo,
      dryRun: false,
      env: {
        NOTION_TOKEN: 'secret_test',
        NOTION_DATABASE_ID:
          'https://www.notion.so/neeko/Devlog-1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d?v=9f8e7d6c5b4a39281706f5e4d3c2b1a0',
      },
      notionClient: mockClient,
    });

    expect(summary.results[0]?.action).toBe('create');
    expect(mockClient.databases.retrieve).toHaveBeenCalledWith({
      database_id: '1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d',
    });
    expect(mockClient.dataSources.query).toHaveBeenCalledWith(
      expect.objectContaining({ data_source_id: 'ds_from_url' }),
    );
    expect(mockClient.pages.create).toHaveBeenCalledWith(
      expect.objectContaining({
        parent: { type: 'data_source_id', data_source_id: 'ds_from_url' },
      }),
    );
  });

  it('fails loudly when the database exposes no data source', async () => {
    const repo = createTempRepo();
    fs.mkdirSync(path.join(repo, 'devlog'), { recursive: true });
    fs.writeFileSync(
      path.join(repo, 'devlog', '004-no-ds.md'),
      '---\nid: "004"\ntitle: "No Data Source"\ndate: "2026-11-22"\n---\nBody 4',
    );

    const mockClient = {
      databases: { retrieve: vi.fn(async () => ({})) },
      dataSources: {
        retrieve: vi.fn(async () => ({})),
        query: vi.fn(async () => ({ results: [] })),
      },
      pages: {
        create: vi.fn(async () => ({ id: 'page' })),
        update: vi.fn(async () => ({ id: 'page' })),
      },
      blocks: {
        delete: vi.fn(async () => ({})),
        children: {
          list: vi.fn(async () => ({ results: [], has_more: false, next_cursor: null })),
          append: vi.fn(async () => ({})),
        },
      },
    } as unknown as NotionSyncClient;

    await expect(
      syncDevsToNotion({
        rootDir: repo,
        dryRun: false,
        env: { NOTION_TOKEN: 'secret_test', NOTION_DATABASE_ID: '00112233445566778899aabbccddeeff' },
        notionClient: mockClient,
      }),
    ).rejects.toThrow(/exposes no data source/);
  });

  it('does not send Topics/Phase/Status when the data source has no such columns', async () => {
    const repo = createTempRepo();
    fs.mkdirSync(path.join(repo, 'devlog'), { recursive: true });
    fs.writeFileSync(
      path.join(repo, 'devlog', '005-minimal.md'),
      '---\nid: "005"\ntitle: "Minimal"\ndate: "2026-11-22"\nphase: "Phase 1"\nstatus: "Done"\ntopics: ["a"]\n---\nBody 5',
    );

    const mockClient: NotionSyncClient = {
      databases: {
        retrieve: vi.fn(async () => ({
          data_sources: [{ id: 'ds_minimal' }],
          properties: {
            Title: { type: 'title' },
            期数: { type: 'rich_text' },
            日期: { type: 'date' },
          },
        })),
      },
      dataSources: {
        retrieve: vi.fn(async () => ({})),
        query: vi.fn(async () => ({ results: [] })),
      },
      pages: {
        create: vi.fn(async () => ({ id: 'page_created_005' })),
        update: vi.fn(async () => ({ id: 'page_unused' })),
      },
      blocks: {
        delete: vi.fn(async () => ({})),
        children: {
          list: vi.fn(async () => ({ results: [], has_more: false, next_cursor: null })),
          append: vi.fn(async () => ({})),
        },
      },
    };

    const summary = await syncDevsToNotion({
      rootDir: repo,
      dryRun: false,
      env: { NOTION_TOKEN: 'secret_test', NOTION_DATABASE_ID: '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d' },
      notionClient: mockClient,
    });

    expect(summary.results[0]?.action).toBe('create');
    // Exact match: no Topics / Phase / Status keys may leak into the request.
    expect(mockClient.pages.create).toHaveBeenCalledWith(
      expect.objectContaining({
        properties: {
          Title: { title: [{ type: 'text', text: { content: 'Minimal' } }] },
          期数: { rich_text: [{ type: 'text', text: { content: '005' } }] },
          日期: { date: { start: '2026-11-22' } },
        },
      }),
    );
  });

  it('fails clearly when the idempotency column is missing', async () => {
    const repo = createTempRepo();
    fs.mkdirSync(path.join(repo, 'devlog'), { recursive: true });
    fs.writeFileSync(
      path.join(repo, 'devlog', '006-no-issue.md'),
      '---\nid: "006"\ntitle: "No Issue Column"\ndate: "2026-11-22"\n---\nBody 6',
    );

    const mockClient: NotionSyncClient = {
      databases: {
        retrieve: vi.fn(async () => ({
          data_sources: [{ id: 'ds_no_issue' }],
          properties: { Title: { type: 'title' } },
        })),
      },
      dataSources: {
        retrieve: vi.fn(async () => ({})),
        query: vi.fn(async () => ({ results: [] })),
      },
      pages: {
        create: vi.fn(async () => ({ id: 'page' })),
        update: vi.fn(async () => ({ id: 'page' })),
      },
      blocks: {
        delete: vi.fn(async () => ({})),
        children: {
          list: vi.fn(async () => ({ results: [], has_more: false, next_cursor: null })),
          append: vi.fn(async () => ({})),
        },
      },
    };

    await expect(
      syncDevsToNotion({
        rootDir: repo,
        dryRun: false,
        env: { NOTION_TOKEN: 'secret_test', NOTION_DATABASE_ID: '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d' },
        notionClient: mockClient,
      }),
    ).rejects.toThrow(/no rich_text column for the devlog id/);
    expect(mockClient.pages.create).not.toHaveBeenCalled();
  });
});

// Concatenated so no literal personal home path appears in this source file.
const HOME_USER = 'zhang' + 'wei';

function flattenStrings(value: unknown, acc: string[]): void {
  if (typeof value === 'string') {
    acc.push(value);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((v) => flattenStrings(v, acc));
    return;
  }
  if (value && typeof value === 'object') {
    Object.values(value as Record<string, unknown>).forEach((v) => flattenStrings(v, acc));
  }
}

describe('sanitizeNotionText', () => {
  it('redacts personal home prefixes on Windows (back and forward slashes) and Unix paths', () => {
    const win = `C:\\Users\\${HOME_USER}\\work\\app\\config.json`;
    const winSlash = `C:/Users/${HOME_USER}/work/app/config.json`;
    const winOther = `D:\\Users\\${HOME_USER}\\backup`;
    const winOtherSlash = `D:/Users/${HOME_USER}/backup`;
    const winLower = `c:/users/${HOME_USER}/work/app/config.json`;
    const winLowerBack = `C:\\users\\${HOME_USER}\\work`;
    const unix = `/home/${HOME_USER}/backup`;
    const mac = `/Users/${HOME_USER}/Library/Application Support`;

    expect(sanitizeNotionText(win)).toBe('<home>\\work\\app\\config.json');
    expect(sanitizeNotionText(winSlash)).toBe('<home>/work/app/config.json');
    expect(sanitizeNotionText(winOther)).toBe('<home>\\backup');
    expect(sanitizeNotionText(winOtherSlash)).toBe('<home>/backup');
    expect(sanitizeNotionText(winLower)).toBe('<home>/work/app/config.json');
    expect(sanitizeNotionText(winLowerBack)).toBe('<home>\\work');
    expect(sanitizeNotionText(unix)).toBe('<home>/backup');
    expect(sanitizeNotionText(mac)).toBe('<home>/Library/Application Support');
    expect(sanitizeNotionText(sanitizeNotionText(winSlash))).toBe('<home>/work/app/config.json');
  });

  it('redacts email addresses', () => {
    expect(sanitizeNotionText(`联系 ${HOME_USER}@example.com 跟进`)).toBe('联系 <email> 跟进');
  });

  it('redacts 11+ digit long ids but keeps years, versions and short numbers', () => {
    expect(sanitizeNotionText('手机 13812345678，QQ 12345678901')).toBe(
      '手机 <redacted-id>，QQ <redacted-id>',
    );
    // Boundary: 10 digits kept, 11 digits redacted.
    expect(sanitizeNotionText('1234567890')).toBe('1234567890');
    expect(sanitizeNotionText('12345678901')).toBe('<redacted-id>');
    // Years / version numbers / short ids are untouched.
    expect(sanitizeNotionText('发布于 2026，版本 v2.3.1，编号 001，共 42 条')).toBe(
      '发布于 2026，版本 v2.3.1，编号 001，共 42 条',
    );
  });

  it('keeps digits inside http(s) URLs intact', () => {
    const url = 'https://example.com/orders/13812345678?ref=12345678901';
    expect(sanitizeNotionText(url)).toBe(url);
    expect(sanitizeNotionText(`查看 [工单](${url})`)).toBe(`查看 [工单](${url})`);
  });

  it('redacts common secret shapes', () => {
    expect(sanitizeNotionText('sk-proj-abcdefghij1234567890')).toBe('<redacted-secret>');
    expect(sanitizeNotionText('ghp_0123456789abcdefghij')).toBe('<redacted-secret>');
    expect(sanitizeNotionText('github_pat_11AABCDEFGHIJKLMNOPQRSTUVWX')).toBe('<redacted-secret>');
    expect(sanitizeNotionText('Authorization: Bearer AbCdEf1234567890Xy')).toBe(
      'Authorization: <redacted-secret>',
    );
  });

  it('is idempotent: a second pass leaves the output unchanged', () => {
    const raw = [
      `路径 C:\\Users\\${HOME_USER}\\work`,
      `邮件 ${HOME_USER}@example.com`,
      '手机 13812345678',
      'sk-proj-abcdefghij1234567890',
      '普通文本 **粗体** `代码` 与 [链接](https://example.com/page?id=13812345678)',
    ].join('\n');
    const once = sanitizeNotionText(raw);
    expect(sanitizeNotionText(once)).toBe(once);
  });

  it('preserves markdown structure, newlines and non-sensitive prose', () => {
    const md = [
      '# 标题',
      '',
      '段落 **粗体** 和 `行内代码` 以及 [文档](https://example.com/x.md)。',
      '',
      '- 列表项',
    ].join('\n');
    expect(sanitizeNotionText(md)).toBe(md);
  });
});

describe('Notion outbound sanitization', () => {
  it('sanitizes code block content sent to Notion', () => {
    const blocks = markdownToNotionBlocks(
      [
        '```bash',
        `export TOKEN="ghp_0123456789abcdefghij"`,
        `export HOME=/home/${HOME_USER}/backup`,
        '```',
      ].join('\n'),
    );
    const blob = JSON.stringify(blocks);
    expect(blob).not.toContain('ghp_0123456789abcdefghij');
    expect(blob).not.toContain(HOME_USER);
    expect(blob).toContain('<redacted-secret>');
    expect(blob).toContain('<home>');
  });

  it('never leaks sensitive raw values into page properties or blocks', async () => {
    const repo = createTempRepo();
    fs.mkdirSync(path.join(repo, 'devlog'), { recursive: true });
    fs.writeFileSync(
      path.join(repo, 'devlog', '007-sanitize.md'),
      [
        '---',
        'id: "007"',
        `title: "排查 C:\\Users\\${HOME_USER}\\work 备忘"`,
        'date: "2026-11-22"',
        'phase: "Phase 1"',
        'status: "Done"',
        `topics: ["${HOME_USER}@example.com", "笔记"]`,
        '---',
        '',
        '# 排查记录',
        '',
        `邮箱 ${HOME_USER}@example.com，手机 13812345678。`,
        '',
        `配置路径 C:\\Users\\${HOME_USER}\\work\\app\\config.json`,
        '',
        '```bash',
        'export TOKEN="ghp_0123456789abcdefghij"',
        '```',
        '',
        '<details>',
        `<summary>内部备忘 ${HOME_USER}@example.com</summary>`,
        '',
        `- 备份路径 /home/${HOME_USER}/backup`,
        '',
        '</details>',
        '',
        '参考 [工单](https://example.com/ticket/42)',
      ].join('\n'),
    );

    const outbound: unknown[] = [];
    const mockClient: NotionSyncClient = {
      databases: {
        retrieve: vi.fn(async () => ({
          data_sources: [{ id: 'ds_sanitize' }],
          properties: FULL_SCHEMA,
        })),
      },
      dataSources: {
        retrieve: vi.fn(async () => ({ properties: FULL_SCHEMA })),
        query: vi.fn(async () => ({ results: [] })),
      },
      pages: {
        create: vi.fn(async (args) => {
          outbound.push(args);
          return { id: 'page_sanitized' };
        }),
        update: vi.fn(async (args) => {
          outbound.push(args);
          return { id: 'page_sanitized' };
        }),
      },
      blocks: {
        delete: vi.fn(async () => ({})),
        children: {
          list: vi.fn(async () => ({ results: [], has_more: false, next_cursor: null })),
          append: vi.fn(async (args) => {
            outbound.push(args);
            return {};
          }),
        },
      },
    };

    const summary = await syncDevsToNotion({
      rootDir: repo,
      dryRun: false,
      env: { NOTION_TOKEN: 'secret_test', NOTION_DATABASE_ID: '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d' },
      notionClient: mockClient,
    });

    expect(summary.scanned).toBe(1);
    expect(summary.results[0]?.action).toBe('create');

    const outboundStrings: string[] = [];
    outbound.forEach((arg) => flattenStrings(arg, outboundStrings));
    const blob = outboundStrings.join('\n');

    // Raw sensitive values must not reach Notion in properties or blocks.
    expect(blob).not.toContain(HOME_USER);
    expect(blob).not.toContain('13812345678');
    expect(blob).not.toContain('ghp_0123456789abcdefghij');
    expect(blob).not.toContain('@example.com');

    // Placeholders are applied across title / topics / body / code / toggle.
    expect(blob).toContain('<home>');
    expect(blob).toContain('<email>');
    expect(blob).toContain('<redacted-id>');
    expect(blob).toContain('<redacted-secret>');

    // sanitizeDevlogDocument returns a sanitized copy without mutating input.
    const raw = scanDevlogFiles(repo)[0]!;
    const safe = sanitizeDevlogDocument(raw);
    expect(safe.title).not.toContain(HOME_USER);
    expect(safe.body).not.toContain(HOME_USER);
    expect(raw.title).toContain(HOME_USER);
  });
});

function createMinimalMockClient(): NotionSyncClient {
  return {
    databases: {
      retrieve: vi.fn(async () => ({
        data_sources: [{ id: 'ds_filter' }],
        properties: FULL_SCHEMA,
      })),
    },
    dataSources: {
      retrieve: vi.fn(async () => ({ properties: FULL_SCHEMA })),
      query: vi.fn(async () => ({ results: [] })),
    },
    pages: {
      create: vi.fn(async () => ({ id: 'page_created' })),
      update: vi.fn(async () => ({ id: 'page_updated' })),
    },
    blocks: {
      delete: vi.fn(async () => ({})),
      children: {
        list: vi.fn(async () => ({ results: [], has_more: false, next_cursor: null })),
        append: vi.fn(async () => ({})),
      },
    },
  };
}

describe('sync filtering (--only and --changed-since)', () => {
  it('parses CLI arguments and deduplicates --only ids', () => {
    expect(parseOnlyIds('012, 013,012')).toEqual(['012', '013']);
    expect(() => parseOnlyIds(' , ')).toThrow(/at least one devlog id/);

    expect(
      parseSyncCliArgs(['--', '--dry-run', '--only', '012,013', '--only=013,014', '--changed-since=HEAD~1']),
    ).toEqual({
      dryRun: true,
      onlyIds: ['012', '013', '014'],
      changedSince: 'HEAD~1',
    });

    expect(() => parseSyncCliArgs(['--only'])).toThrow(/Missing value for --only/);
    expect(() => parseSyncCliArgs(['--changed-since'])).toThrow(/Missing value for --changed-since/);
    expect(() => parseSyncCliArgs(['--bogus'])).toThrow(/Unknown CLI argument/);
  });

  it('syncs only requested ids when onlyIds is set and fails on unknown ids', async () => {
    const repo = createTempRepo();
    fs.mkdirSync(path.join(repo, 'devlog'), { recursive: true });
    for (const id of ['001', '002', '003']) {
      fs.writeFileSync(
        path.join(repo, 'devlog', `${id}-entry.md`),
        `---\nid: "${id}"\ntitle: "Entry ${id}"\n---\nBody ${id}`,
      );
    }

    const mockClient = createMinimalMockClient();
    const summary = await syncDevsToNotion({
      rootDir: repo,
      dryRun: false,
      onlyIds: ['002'],
      env: { NOTION_TOKEN: 'secret_test', NOTION_DATABASE_ID: '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d' },
      notionClient: mockClient,
    });

    expect(summary.scanned).toBe(1);
    expect(summary.skipped).toBe(2);
    expect(summary.results.map((r) => r.id)).toEqual(['002']);
    expect(mockClient.dataSources.query).toHaveBeenCalledTimes(1);
    expect(mockClient.pages.create).toHaveBeenCalledTimes(1);

    await expect(
      syncDevsToNotion({ rootDir: repo, dryRun: true, onlyIds: ['999'], env: {} }),
    ).rejects.toThrow(/Unknown devlog id\(s\).*999/);

    await expect(
      syncDevsToNotion({ rootDir: repo, dryRun: true, onlyIds: [], env: {} }),
    ).rejects.toThrow(/at least one devlog id/);

    await expect(
      syncDevsToNotion({ rootDir: repo, dryRun: true, onlyIds: ['  ', ''], env: {} }),
    ).rejects.toThrow(/at least one devlog id/);
  });

  it('syncs only devlog files changed since a git ref and skips untouched entries', async () => {
    const repo = createTempRepo();
    const git = (...args: string[]) =>
      execFileSync('git', args, {
        cwd: repo,
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.com',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.com',
        },
      }).trim();

    git('init');
    fs.mkdirSync(path.join(repo, 'devlog'), { recursive: true });
    fs.writeFileSync(
      path.join(repo, 'devlog', '001-one.md'),
      '---\nid: "001"\ntitle: "One"\n---\nOne v1',
    );
    fs.writeFileSync(
      path.join(repo, 'devlog', '002-two.md'),
      '---\nid: "002"\ntitle: "Two"\n---\nTwo v1',
    );
    git('add', '.');
    git('commit', '-m', 'initial');
    const baseSha = git('rev-parse', 'HEAD');

    fs.writeFileSync(
      path.join(repo, 'devlog', '002-two.md'),
      '---\nid: "002"\ntitle: "Two"\n---\nTwo v2',
    );
    fs.writeFileSync(
      path.join(repo, 'devlog', '003-three.md'),
      '---\nid: "003"\ntitle: "Three"\n---\nThree v1',
    );
    git('add', '.');
    git('commit', '-m', 'update 002 and add 003');

    const mockClient = createMinimalMockClient();
    const summary = await syncDevsToNotion({
      rootDir: repo,
      dryRun: false,
      changedSince: baseSha,
      env: { NOTION_TOKEN: 'secret_test', NOTION_DATABASE_ID: '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d' },
      notionClient: mockClient,
    });

    expect(summary.scanned).toBe(2);
    expect(summary.skipped).toBe(1);
    expect(summary.results.map((r) => r.id)).toEqual(['002', '003']);
    expect(mockClient.dataSources.query).toHaveBeenCalledTimes(2);

    // No-op when only a non-numbered file changes: Notion client is never called.
    const beforeTemplateSha = git('rev-parse', 'HEAD');
    fs.writeFileSync(path.join(repo, 'devlog', 'TEMPLATE.md'), '# Updated template');
    git('add', '.');
    git('commit', '-m', 'touch template only');

    const unusedClient = createMinimalMockClient();
    const noop = await syncDevsToNotion({
      rootDir: repo,
      dryRun: false,
      changedSince: beforeTemplateSha,
      env: { NOTION_TOKEN: 'secret_test', NOTION_DATABASE_ID: '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d' },
      notionClient: unusedClient,
    });
    expect(noop).toEqual({ dryRun: false, scanned: 0, skipped: 3, results: [] });
    expect(unusedClient.databases.retrieve).not.toHaveBeenCalled();

    // Reject option-like git refs.
    await expect(
      syncDevsToNotion({ rootDir: repo, dryRun: true, changedSince: '--stat', env: {} }),
    ).rejects.toThrow(/Invalid git ref/);
  });
});
