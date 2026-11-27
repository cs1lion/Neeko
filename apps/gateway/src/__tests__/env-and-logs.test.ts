import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { removeTreeRobust } from '../../../../packages/memory/src/index.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadRepoEnvFile } from '../env-file.js';
import { parsePositiveNumberEnv } from '../env-parse.js';

const TEST_KEYS = ['NEEKO_ENV_TEST_FOO', 'NEEKO_ENV_TEST_QUOTED', 'NEEKO_ENV_TEST_SINGLE', 'NEEKO_ENV_TEST_EXISTING'];

describe('repo .env loader', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-env-'));
    for (const key of TEST_KEYS) delete process.env[key];
    process.env.NEEKO_ENV_TEST_EXISTING = 'from-process';
  });

  afterEach(async () => {
    for (const key of TEST_KEYS) delete process.env[key];
    await removeTreeRobust(tmpDir);
  });

  it('applies missing keys, preserves existing ones, and never requires quotes', async () => {
    await fs.writeFile(
      path.join(tmpDir, '.env'),
      [
        '# comment line',
        'NEEKO_ENV_TEST_FOO=bar',
        'NEEKO_ENV_TEST_QUOTED="a b"',
        "NEEKO_ENV_TEST_SINGLE='x y'",
        'NEEKO_ENV_TEST_EXISTING=from-file',
        'not a valid line',
        '1NEEKO_ENV_TEST_BAD=no',
        '',
      ].join('\r\n'),
      'utf8',
    );

    const result = loadRepoEnvFile(tmpDir);
    expect(result.found).toBe(true);
    expect(result.appliedKeys).toBe(3);
    expect(process.env.NEEKO_ENV_TEST_FOO).toBe('bar');
    expect(process.env.NEEKO_ENV_TEST_QUOTED).toBe('a b');
    expect(process.env.NEEKO_ENV_TEST_SINGLE).toBe('x y');
    expect(process.env.NEEKO_ENV_TEST_EXISTING).toBe('from-process');
  });

  it('reports a missing .env without touching the environment', async () => {
    const result = loadRepoEnvFile(tmpDir);
    expect(result.found).toBe(false);
    expect(result.appliedKeys).toBe(0);
    expect(process.env.NEEKO_ENV_TEST_FOO).toBeUndefined();
  });
});

describe('parsePositiveNumberEnv safety', () => {
  it('falls back safely on undefined, blank, non-numeric, non-finite, or non-positive values', () => {
    for (const raw of [undefined, '', '   ', '\t\n', 'abc', '12abc', '0', '-5', '-0.1', 'Infinity', '-Infinity', 'NaN']) {
      expect(parsePositiveNumberEnv(raw, 120)).toBe(120);
      expect(parsePositiveNumberEnv(raw, 50, 0.01)).toBe(50);
    }
  });

  it('parses valid positive numbers and clamps to optional min', () => {
    expect(parsePositiveNumberEnv('120', 50)).toBe(120);
    expect(parsePositiveNumberEnv(' 42.5 ', 10)).toBe(42.5);
    expect(parsePositiveNumberEnv('0.2', 50, 1)).toBe(1);
    expect(parsePositiveNumberEnv('0', 50, 1)).toBe(50);
  });
});
