import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  controlCharProblems,
  currentStateLineBudgetProblems,
  deadMarkdownLinkProblems,
  largeFileProblems,
  parseWorkflowJobs,
  personalPathProblems,
  secretFileProblems,
  trackedCacheProblems,
  workflowProblems,
} from './check-hygiene.mjs';

describe('control characters', () => {
  it('flags raw control characters in tracked text files', () => {
    const problems = controlCharProblems([
      { path: 'apps/x/src/a.ts', text: 'const re = /\x08/;\nconst ok = 1;\n' },
    ]);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /a\.ts:1: control character U\+0008/);
  });

  it('allows tab, newline and carriage return and skips binary extensions', () => {
    assert.deepEqual(controlCharProblems([{ path: 'a.md', text: 'a\tb\r\nc' }]), []);
    assert.deepEqual(controlCharProblems([{ path: 'a.png', text: '\x01\x02' }]), []);
  });
});

describe('CURRENT_STATE line budget', () => {
  it('passes at exactly 80 lines and fails above', () => {
    const ok = Array.from({ length: 80 }, () => 'line').join('\n');
    assert.deepEqual(currentStateLineBudgetProblems([{ path: 'docs/CURRENT_STATE.md', text: `${ok}\n` }]), []);
    const bad = Array.from({ length: 81 }, () => 'line').join('\n');
    const problems = currentStateLineBudgetProblems([{ path: 'docs/CURRENT_STATE.md', text: `${bad}\n` }]);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /81 lines exceeds the 80-line budget/);
  });
});

describe('secret files', () => {
  it('flags tracked .env variants and key material but not templates', () => {
    const problems = secretFileProblems([
      '.env',
      'apps/gateway/.env.production',
      'certs/server.pem',
      'keys/id_rsa',
      '.env.example',
      'deploy/env.example',
      'docs/app.env.md',
    ]);
    assert.deepEqual(problems, [
      '.env: tracked secret/local-config file must not be committed',
      'apps/gateway/.env.production: tracked secret/local-config file must not be committed',
      'certs/server.pem: tracked secret/local-config file must not be committed',
      'keys/id_rsa: tracked secret/local-config file must not be committed',
    ]);
  });
});

describe('.cache ratchet', () => {
  it('allows the reviewed inventory and rejects any new .cache artifact', () => {
    const existing = 'apps/rendering-lab/experiments/anime-material-lab/.cache/asset-audit/hair_uv_triangles.json';
    const problems = trackedCacheProblems([existing, 'apps/rendering-lab/.cache/new_render.png'], {
      allowlist: [existing],
    });
    assert.deepEqual(problems, [
      'apps/rendering-lab/.cache/new_render.png: tracked .cache artifact must not be committed (gitignore it)',
    ]);
  });

  it('reports stale allowlist entries once the file is deleted from git', () => {
    const problems = trackedCacheProblems([], { allowlist: ['apps/x/.cache/old.png'] });
    assert.deepEqual(problems, [
      'TRACKED_CACHE_ALLOWLIST: stale entry apps/x/.cache/old.png is no longer tracked; remove it',
    ]);
  });
});

describe('large tracked files', () => {
  it('allows evidence trees and flags oversized files elsewhere', () => {
    const twoMiB = 2 * 1024 * 1024;
    const problems = largeFileProblems([
      { path: 'docs/rendering/evidence/g4/sample.bin', size: twoMiB + 1 },
      { path: 'apps/client/public/models/neeko.vrm', size: twoMiB + 1 },
      { path: 'docs/note.md', size: twoMiB },
    ]);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /apps\/client\/public\/models\/neeko\.vrm: 2\.0 MiB/);
  });
});

describe('personal paths', () => {
  it('flags non-placeholder home paths and honours the allowlist', () => {
    const files = [
      { path: 'docs/a.md', text: 'see C:\\Users\\alice\\secret and /home/runner/work ok' },
      { path: 'docs/legacy.md', text: 'C:\\Users\\bob\\old' },
    ];
    const problems = personalPathProblems(files, { allowlist: ['docs/legacy.md'] });
    assert.deepEqual(problems, [
      'docs/a.md:1: personal home path "C:\\Users\\alice\\" (use a placeholder or relative path)',
    ]);
  });

  it('flags stale allowlist entries', () => {
    const problems = personalPathProblems(
      [{ path: 'docs/a.md', text: 'no personal paths here' }],
      { allowlist: ['docs/a.md'] },
    );
    assert.equal(problems.length, 1);
    assert.match(problems[0], /PERSONAL_PATH_ALLOWLIST: stale entry docs\/a\.md/);
  });
});

describe('dead markdown links', () => {
  const exists = (p) => p === 'docs/REAL.md';

  it('flags dead local .md links and non-portable file: links while ignoring urls, anchors, and code fences', () => {
    const text = [
      '[ok](./REAL.md)',
      '[bad](./MISSING.md#part)',
      '[abs](file:///d:/Neeko-project/docs/REAL.md)',
      '[site](https://example.com/x.md)',
      '[anchor](#section)',
      '```md',
      '[in-fence](./ALSO_MISSING.md)',
      '```',
    ].join('\n');
    const problems = deadMarkdownLinkProblems([{ path: 'docs/a.md', text }], exists, { allowlist: [] });
    assert.deepEqual(problems, [
      'docs/a.md:2: dead local markdown link -> ./MISSING.md#part',
      'docs/a.md:3: non-portable file: link -> file:///d:/Neeko-project/docs/REAL.md (use a repo-relative path)',
    ]);
  });

  it('honours the allowlist and reports stale entries', () => {
    const allowed = deadMarkdownLinkProblems(
      [{ path: 'devlog/007.md', text: '[bad](./MISSING.md)' }],
      exists,
      { allowlist: ['devlog/007.md'] },
    );
    assert.deepEqual(allowed, []);
    const stale = deadMarkdownLinkProblems(
      [{ path: 'devlog/007.md', text: '[ok](../docs/REAL.md)' }],
      exists,
      { allowlist: ['devlog/007.md'] },
    );
    assert.equal(stale.length, 1);
    assert.match(stale[0], /DEAD_LINK_ALLOWLIST: stale entry/);
  });
});

describe('workflow guardrails', () => {
  const pinned = 'actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09';

  it('parses 2-space jobs and their blocks', () => {
    const jobs = parseWorkflowJobs(`on: [push]\njobs:\n  one:\n    runs-on: ubuntu-latest\n  two:\n    timeout-minutes: 5\n`);
    assert.deepEqual(Object.keys(jobs), ['one', 'two']);
    assert.match(jobs.one.join('\n'), /runs-on/);
  });

  it('accepts a minimal hardened workflow', () => {
    const text = [
      'name: CI',
      'on: [pull_request]',
      'permissions:',
      '  contents: read',
      'concurrency:',
      '  group: ci',
      'jobs:',
      '  verify:',
      '    runs-on: ubuntu-latest',
      '    timeout-minutes: 20',
      '    steps:',
      `      - uses: ${pinned} # v5`,
      '      - uses: ./local-action',
    ].join('\n');
    assert.deepEqual(workflowProblems([{ path: '.github/workflows/ci.yml', text }]), []);
  });

  it('flags missing permissions, concurrency, timeout and unpinned actions', () => {
    const text = [
      'name: CI',
      'on: [push]',
      'jobs:',
      '  verify:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: actions/checkout@v4',
    ].join('\n');
    const problems = workflowProblems([{ path: '.github/workflows/ci.yml', text }]);
    assert.equal(problems.length, 4);
    assert.ok(problems.some((p) => /missing top-level `permissions:`/.test(p)));
    assert.ok(problems.some((p) => /missing top-level `concurrency:`/.test(p)));
    assert.ok(problems.some((p) => /job "verify" is missing `timeout-minutes:`/.test(p)));
    assert.ok(problems.some((p) => /actions\/checkout@v4 must be pinned/.test(p)));
  });
});