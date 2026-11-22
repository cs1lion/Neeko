import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildKnowledgeIndex,
  parseFrontmatter,
  renderKnowledgeIndex,
  scanKnowledgeBase,
} from '../build-knowledge-index.js';

const tempDirs: string[] = [];

function createTempRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-kb-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('parseFrontmatter', () => {
  it('parses scalars, null, inline arrays, and multi-line arrays', () => {
    const md = [
      '---',
      'id: "ADR-002"',
      'title: "Use File-Backed Memory"',
      'date: "2026-11-22"',
      'status: active',
      'superseded_by: null',
      'topics: ["memory", "markdown"]',
      'decisions:',
      '  - ADR-001',
      '  - ADR-002',
      '---',
      '',
      '# Body',
    ].join('\n');

    const { frontmatter, body } = parseFrontmatter(md);
    expect(frontmatter.id).toBe('ADR-002');
    expect(frontmatter.title).toBe('Use File-Backed Memory');
    expect(frontmatter.status).toBe('active');
    expect(frontmatter.superseded_by).toBeNull();
    expect(frontmatter.topics).toEqual(['memory', 'markdown']);
    expect(frontmatter.decisions).toEqual(['ADR-001', 'ADR-002']);
    expect(body.trim()).toBe('# Body');
  });

  it('handles CRLF line endings and missing frontmatter gracefully', () => {
    const crlf = '---\r\nid: "001"\r\ntitle: "Genesis"\r\n---\r\nHello';
    const parsed = parseFrontmatter(crlf);
    expect(parsed.frontmatter.id).toBe('001');
    expect(parsed.body).toBe('Hello');

    const noFm = '# Just Markdown\nContent';
    expect(parseFrontmatter(noFm)).toEqual({ frontmatter: {}, body: noFm });
  });
});

describe('scanKnowledgeBase & renderKnowledgeIndex', () => {
  it('handles empty/missing directories cleanly without crashing', () => {
    const repo = createTempRepo();
    const snapshot = scanKnowledgeBase(repo);

    expect(snapshot.activeAdrs).toEqual([]);
    expect(snapshot.supersededAdrs).toEqual([]);
    expect(snapshot.devlogs).toEqual([]);
    expect(snapshot.ideasBacklog.exists).toBe(false);

    const rendered = renderKnowledgeIndex(snapshot);
    expect(rendered).toContain('AUTO-GENERATED FILE: DO NOT EDIT MANUALLY');
    expect(rendered).toContain('_No active ADRs yet._');
    expect(rendered).toContain('_No superseded ADRs._');
    expect(rendered).toContain('_No devlog entries yet._');
  });

  it('sorts devlogs newest-first, separates superseded ADRs, and indexes ideas', () => {
    const repo = createTempRepo();
    fs.mkdirSync(path.join(repo, 'docs', 'ADR'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'devlog'), { recursive: true });

    fs.writeFileSync(
      path.join(repo, 'docs', 'ADR', 'ADR-001-old.md'),
      [
        '---',
        'id: "ADR-001"',
        'title: "Old Approach"',
        'date: "2026-11-20"',
        'status: "superseded"',
        'superseded_by: "ADR-002"',
        'topics: ["protocol"]',
        '---',
      ].join('\n'),
    );

    fs.writeFileSync(
      path.join(repo, 'docs', 'ADR', 'ADR-002-new.md'),
      [
        '---',
        'id: "ADR-002"',
        'title: "Provider-Agnostic Core"',
        'date: "2026-11-22"',
        'status: "active"',
        'superseded_by: null',
        'topics: ["protocol", "architecture"]',
        '---',
      ].join('\n'),
    );

    fs.writeFileSync(path.join(repo, 'devlog', 'TEMPLATE.md'), '# Template');

    fs.writeFileSync(
      path.join(repo, 'devlog', '001-genesis.md'),
      [
        '---',
        'id: "001"',
        'title: "001 - Genesis"',
        'date: "2026-11-21"',
        'phase: "Phase 1"',
        'status: "Done"',
        'topics: ["setup"]',
        'decisions: ["ADR-001"]',
        '---',
      ].join('\n'),
    );

    fs.writeFileSync(
      path.join(repo, 'devlog', '002-knowledge.md'),
      [
        '---',
        'id: "002"',
        'title: "002 - Knowledge Base"',
        'date: "2026-11-22"',
        'phase: "Phase 1"',
        'status: "Done"',
        'topics: ["docs", "knowledge"]',
        'decisions: ["ADR-002"]',
        '---',
      ].join('\n'),
    );

    fs.writeFileSync(
      path.join(repo, 'docs', 'IDEAS_BACKLOG.md'),
      ['# Ideas Backlog', '', '- **[2026-11-22]** `[3d]` Dynamic rain on window'].join('\n'),
    );

    const { outputPath, content, snapshot } = buildKnowledgeIndex(repo);
    expect(fs.existsSync(outputPath)).toBe(true);
    expect(snapshot.activeAdrs.map((a) => a.id)).toEqual(['ADR-002']);
    expect(snapshot.supersededAdrs.map((a) => a.id)).toEqual(['ADR-001']);
    expect(snapshot.supersededAdrs[0]?.supersededBy).toBe('ADR-002');
    // Latest numbered devlog comes first
    expect(snapshot.devlogs.map((d) => d.id)).toEqual(['002', '001']);
    expect(snapshot.ideasBacklog.items).toHaveLength(1);

    expect(content).toContain('| ADR-002 | Provider-Agnostic Core |');
    expect(content).toContain('| ADR-001 | Old Approach | `ADR-002` |');
    expect(content).toContain('Dynamic rain on window');
    expect(content).not.toContain('TEMPLATE.md');
  });
});
