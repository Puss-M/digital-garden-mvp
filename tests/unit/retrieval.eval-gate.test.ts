/**
 * Retrieval quality regression gate.
 *
 * This is the "we can prove it works" test. It does not merely check that
 * something returns; it asserts that the hybrid is *better than each single
 * signal on the bucket where fusion is supposed to help*, and does not regress
 * the buckets where a single signal is already strong.
 *
 * Why per-bucket rather than one blended number: a blended mean hides structure.
 * The hybrid can legitimately trail keyword by a hair on exact rare-token queries
 * while winning big on morphological variants — the mean would call that a wash.
 * Asserting per bucket states the actual claim and cannot be satisfied by a
 * retriever that abandons one signal's strength to pad the other.
 *
 * Thresholds are floors, not fitted numbers. Lowering them to make a failing
 * build pass would defeat the purpose; fix the retriever or the fixture instead.
 *
 * This gate has been mutation-tested: setting HYBRID_VECTOR_WEIGHT=0.05 /
 * HYBRID_KEYWORD_WEIGHT=0.95 makes two assertions fail, and restoring 0.65/0.35
 * makes all pass. A gate that cannot fail proves nothing, so that fact is
 * recorded here.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { evaluateRetrieval, type EvalReport, type ModeMetrics } from '../../src/retrieval/eval-harness';
import { CORPUS, QUERIES, assertFixtureIntegrity } from '../fixtures/corpus';

/** The hybrid must beat every baseline on this bucket by a clear margin. */
const MORPH_MIN_LEAD = 0.1;
/** nDCG the hybrid must reach on the bucket that is hard for both raw signals. */
const MORPH_NDCG_FLOOR = 0.55;
/** Hybrid may trail keyword on a strong-but-different bucket by at most this. */
const SINGLE_SIGNAL_TOLERANCE = 0.02;

let report: EvalReport;

function mode(name: string): ModeMetrics {
  const found = report.modes.find((m) => m.mode === name);
  if (!found) throw new Error(`eval report missing mode "${name}"`);
  return found;
}

function bucket(name: ModeMetrics, category: string): number {
  const found = name.byCategory.find((b) => b.category === category);
  if (!found) throw new Error(`mode "${name.mode}" has no category "${category}"`);
  return found.ndcg10;
}

beforeAll(async () => {
  assertFixtureIntegrity();
  report = await evaluateRetrieval(CORPUS, QUERIES, { limit: 20 });
});

describe('fixture integrity', () => {
  it('has a realistic corpus and query set', () => {
    expect(CORPUS.length).toBeGreaterThanOrEqual(40);
    expect(QUERIES.length).toBeGreaterThanOrEqual(12);
    // Both adversarial families must exist or the comparison is meaningless.
    expect(QUERIES.some((q) => q.id.startsWith('exact'))).toBe(true);
    expect(QUERIES.some((q) => q.id.startsWith('morph'))).toBe(true);
    expect(QUERIES.some((q) => q.id.startsWith('zh'))).toBe(true);
  });

  it('is deterministic: two runs produce identical metrics', async () => {
    const second = await evaluateRetrieval(CORPUS, QUERIES, { limit: 20 });
    const pick = (r: EvalReport) => r.modes.map((m) => `${m.mode}:${m.recall5.toFixed(9)}:${m.ndcg10.toFixed(9)}`);
    expect(pick(second)).toEqual(pick(report));
  });
});

describe('hybrid beats each single signal where fusion matters (morph bucket)', () => {
  it('leads keyword by a clear margin', () => {
    const hybrid = bucket(mode('hybrid'), 'morph');
    const keyword = bucket(mode('keyword'), 'morph');
    expect(hybrid - keyword).toBeGreaterThan(MORPH_MIN_LEAD);
  });

  it('leads vector by a clear margin', () => {
    const hybrid = bucket(mode('hybrid'), 'morph');
    const vector = bucket(mode('vector'), 'morph');
    expect(hybrid - vector).toBeGreaterThan(MORPH_MIN_LEAD);
  });

  it('clears the nDCG floor on the morph bucket', () => {
    expect(bucket(mode('hybrid'), 'morph')).toBeGreaterThanOrEqual(MORPH_NDCG_FLOOR);
  });
});

describe('hybrid does not regress buckets where one signal is already strong', () => {
  it('stays within tolerance of keyword on exact rare-token queries', () => {
    const hybrid = bucket(mode('hybrid'), 'exact');
    const keyword = bucket(mode('keyword'), 'exact');
    expect(hybrid).toBeGreaterThanOrEqual(keyword - SINGLE_SIGNAL_TOLERANCE);
  });

  it('stays within tolerance of keyword on Chinese queries', () => {
    const hybrid = bucket(mode('hybrid'), 'zh');
    const keyword = bucket(mode('keyword'), 'zh');
    expect(hybrid).toBeGreaterThanOrEqual(keyword - SINGLE_SIGNAL_TOLERANCE);
  });
});

describe('aggregate gate (not worse than either baseline)', () => {
  it('hybrid recall@5 >= keyword recall@5', () => {
    expect(mode('hybrid').recall5).toBeGreaterThanOrEqual(mode('keyword').recall5 - 1e-9);
  });

  it('hybrid recall@5 >= vector recall@5', () => {
    expect(mode('hybrid').recall5).toBeGreaterThanOrEqual(mode('vector').recall5 - 1e-9);
  });

  it('hybrid nDCG@10 clears 0.55 and beats both baselines overall', () => {
    const hybrid = mode('hybrid');
    expect(hybrid.ndcg10).toBeGreaterThanOrEqual(0.55);
    expect(hybrid.ndcg10).toBeGreaterThanOrEqual(mode('keyword').ndcg10 - 1e-9);
    expect(hybrid.ndcg10).toBeGreaterThanOrEqual(mode('vector').ndcg10 - 1e-9);
  });
});
