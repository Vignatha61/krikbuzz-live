import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    testTimeout: 25_000,
    hookTimeout: 25_000,
    fileParallelism: false,
    include: ['tests/**/*.test.{ts,tsx}'],
  },
});
