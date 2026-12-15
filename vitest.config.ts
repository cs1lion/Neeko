import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@neeko/client': path.resolve(ROOT_DIR, 'apps/client/src/index.ts'),
      '@neeko/live2d': path.resolve(ROOT_DIR, 'packages/live2d/src/index.ts'),
    },
  },
  test: {
    include: [
      'packages/**/*.test.ts',
      'apps/**/*.test.ts',
      'scripts/**/*.test.ts',
      // Cross-app integration tests must run against the real apps; they live
      // outside the per-app src trees on purpose.
      'tests/**/*.test.ts',
    ],
    environment: 'node',
    globals: false,
    passWithNoTests: false,
    hookTimeout: 30_000,
    testTimeout: 30_000,
    poolOptions: {
      forks: {
        // Node 22 emits a one-time ExperimentalWarning for `node:sqlite` in every
        // fork (tests import it directly). Keep test logs clean without hiding
        // runtime warnings in production processes.
        execArgv: [
          '--disable-warning=ExperimentalWarning',
          '--disable-warning=DeprecationWarning',
        ],
      },
    },
    retry: process.env.CI ? 2 : 0,
  },
});
