/**
 * Named eval suite path (see BUILD_CONTRACT: `tests/evals/**` belongs to the
 * retrieval agent). The assertions live in
 * `tests/unit/retrieval.eval-gate.test.ts` because `vitest.config.mts` only
 * includes `tests/unit/**` and `tests/integration/**`.
 *
 * This file keeps the contract's path meaningful and is runnable on its own:
 *
 *   npx vitest run tests/evals --config vitest.evals.config.mts
 *
 * It imports the same gate module so there is exactly one definition of the bar
 * and no chance of the two copies drifting apart.
 */
import '../unit/retrieval.eval-gate.test';
