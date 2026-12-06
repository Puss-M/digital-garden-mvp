/**
 * Retrieval quality CLI.
 *
 *   npx tsx scripts/eval-retrieval.ts
 *
 * Runs the labelled fixture corpus through all three retrieval modes over the
 * real orchestrator and an in-memory index, then prints recall@5 / nDCG@10 / MRR
 * / latency per mode plus the hybrid-vs-baseline deltas. Exits non-zero if the
 * hybrid fails to beat the degenerate outcome (it must at least not lose to
 * either single signal), so this doubles as a manual smoke test of the gate the
 * eval test enforces in CI.
 */
import { evaluateRetrieval, formatEvalTable } from '../src/retrieval/eval-harness';
import { CORPUS, QUERIES, assertFixtureIntegrity } from '../tests/fixtures/corpus';

async function main(): Promise<void> {
  assertFixtureIntegrity();

  const report = await evaluateRetrieval(CORPUS, QUERIES, { limit: 20 });
  process.stdout.write(`\n${formatEvalTable(report)}\n\n`);

  const hybrid = report.modes.find((mode) => mode.mode === 'hybrid');
  if (!hybrid) {
    process.stderr.write('eval: hybrid mode missing from report\n');
    process.exitCode = 1;
    return;
  }

  const losses = report.deltas.filter((delta) => delta.recall5 < -1e-9);
  if (losses.length > 0) {
    process.stderr.write(
      `eval: hybrid recall@5 is worse than ${losses.map((d) => d.mode).join(', ')}\n`,
    );
    process.exitCode = 1;
    return;
  }

  process.stdout.write('eval: hybrid meets the baseline comparison (no single-signal win).\n');
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`eval: ${message}\n`);
  process.exitCode = 1;
});
