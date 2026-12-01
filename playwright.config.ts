import { defineConfig } from '@playwright/test';

// End-to-end tests launch the built Electron app (out/) against a local fake Gmail server.
// Run `npm run test:e2e`, which builds first.
export default defineConfig({
  testDir: './e2e',
  timeout: 45_000,
  expect: { timeout: 7_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  outputDir: './test-results',
  use: {
    trace: 'retain-on-failure',
  },
});
