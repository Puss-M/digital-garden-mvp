/**
 * Vitest config for the eval suite only.
 *
 * The main `vitest.config.mts` includes `tests/unit/**` and `tests/integration/**`
 * (the CI gate), which means the contract-named `tests/evals/**` path is not
 * selected by a bare `vitest run`. This config makes that path directly runnable
 * so the eval can be executed and read on its own, without the DB suites.
 *
 *   npx vitest run tests/evals --config vitest.evals.config.mts
 */
import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/evals/**/*.test.ts', 'tests/unit/retrieval*.test.ts'],
    exclude: ['tests/e2e/**', 'node_modules/**'],
    globals: false,
    pool: 'forks',
    fileParallelism: false,
    testTimeout: 30_000,
  },
  resolve: {
    alias: { '@': root },
  },
});
