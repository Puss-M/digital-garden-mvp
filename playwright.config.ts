import { defineConfig, devices } from '@playwright/test';

/**
 * E2E runs against a real dev server with the API stubbed per-test via
 * `page.route()`, so it needs neither a database nor network access. Stubbing
 * keeps the suite deterministic while still exercising real rendering, routing,
 * accessibility semantics and interaction.
 *
 * Why `next dev` and not `next start`: the production config sets
 * `output: 'standalone'`, and Next explicitly refuses `next start` in that mode.
 * The standalone artefact is the *deployment* target and is exercised by the
 * Docker image build on Linux; E2E is testing the application, so a dev server
 * is the honest choice here. (Standalone output also cannot be copied on
 * Windows: Turbopack emits chunk names containing `:`, which NTFS rejects.)
 */
export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  timeout: 30_000,
  expect: { timeout: 5_000 },
  use: {
    baseURL: 'http://127.0.0.1:3411',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    locale: 'zh-CN',
    colorScheme: 'light',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npx next dev -p 3411',
    url: 'http://127.0.0.1:3411/api/health',
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    env: {
      // Embedded engine: no database service required.
      SQL_DIALECT: 'portable',
      EMBEDDING_PROVIDER: 'offline',
    },
  },
});
