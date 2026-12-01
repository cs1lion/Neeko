import { defineConfig } from 'vitest/config';

export default defineConfig({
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
