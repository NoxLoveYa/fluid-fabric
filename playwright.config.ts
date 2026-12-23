import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests',
  outputDir: 'test-results',
  reporter: [['list']],
  forbidOnly: true,
  retries: 0,
  workers: 1,
  use: {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1,
  },
  projects: [
    { name: 'e2e', testDir: 'tests/e2e', testMatch: '**/*.spec.ts' },
    {
      name: 'perf',
      testDir: 'tests/perf',
      testMatch: '**/*.spec.ts',
      // Timing runs must be the only GPU work, and the long gates need minutes.
      fullyParallel: false,
      timeout: 1_200_000,
      // Without this flag, timestamps are rounded to about 0.1 ms.
      use: { launchOptions: { args: ['--enable-unsafe-webgpu'] } },
    },
  ],
});
