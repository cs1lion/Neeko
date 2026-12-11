import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@neeko/client': path.resolve(ROOT_DIR, 'apps/client/src/index.ts'),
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
    retry: process.env.CI ? 2 : 0,
  },
});
