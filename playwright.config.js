import { defineConfig } from '@playwright/test';

// Only tests/e2e holds Playwright specs; tests/*.test.js are node:test files.
export default defineConfig({
  testDir: 'tests/e2e',
  workers: 1,
  retries: 0,
  fullyParallel: false,
  timeout: 90_000,
});
