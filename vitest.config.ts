import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/**/*.test.ts', 'apps/**/*.test.ts', 'scripts/**/*.test.ts'],
    environment: 'node',
    globals: false,
    passWithNoTests: false,
    retry: process.env.CI ? 2 : 0,
  },
});
