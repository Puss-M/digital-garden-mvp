/**
 * Retrieval quality metrics, implemented to the standard IR definitions
 * (Manning, Raghavan & Schütze, *Introduction to Information Retrieval*, ch. 8).
 *
 * These are pure, order-aware functions of ids only — they never look at scores,
 * which is deliberate: a metric that trusted the retriever's own scores could be
 * gamed by rescaling them. Everything the harness reports is computed from the
 * returned *order* against externally-authored relevance judgements.
 */

/** Clamp k to a positive integer; a metric with k < 1 is meaningless. */
function normalizeK(k: number): number {
  if (!Number.isFinite(k) || k < 1) {
    throw new RangeError(`metrics: k must be a finite number >= 1, received ${String(k)}`);
  }
  return Math.floor(k);
}

/**
 * Fraction of the relevant set found in the top k.
 *
 * Denominator is |relevant|, not k: a query with 2 known answers is solved by
 * retrieving both, regardless of how many slots we had.
 */
export function recallAtK(
  retrieved: readonly string[],
  relevant: ReadonlySet<string>,
  k: number,
): number {
  const cutoff = normalizeK(k);
  if (relevant.size === 0) return 0;

  let hits = 0;
  const seen = new Set<string>();
  for (let i = 0; i < Math.min(cutoff, retrieved.length); i++) {
    const id = retrieved[i];
    if (seen.has(id)) continue;
    seen.add(id);
    if (relevant.has(id)) hits++;
  }
  return hits / relevant.size;
}

/**
 * Fraction of the top k slots that are relevant.
 *
 * Denominator is k (the standard P@k), so a result list shorter than k is
 * penalised for its empty slots — which is honest: fewer results means fewer
 * chances to be right, and a well-behaved retriever fills its quota.
 */
export function precisionAtK(
  retrieved: readonly string[],
  relevant: ReadonlySet<string>,
  k: number,
): number {
  const cutoff = normalizeK(k);
  let hits = 0;
  const seen = new Set<string>();
  for (let i = 0; i < Math.min(cutoff, retrieved.length); i++) {
    const id = retrieved[i];
    if (seen.has(id)) continue;
    seen.add(id);
    if (relevant.has(id)) hits++;
  }
  return hits / cutoff;
}

/** 1/rank of the first relevant hit, or 0 if none was retrieved. */
export function reciprocalRank(
  retrieved: readonly string[],
  relevant: ReadonlySet<string>,
): number {
  const seen = new Set<string>();
  for (let i = 0; i < retrieved.length; i++) {
    const id = retrieved[i];
    if (seen.has(id)) continue;
    seen.add(id);
    if (relevant.has(id)) return 1 / (i + 1);
  }
  return 0;
}

export interface QueryJudgement {
  retrieved: readonly string[];
  relevant: ReadonlySet<string>;
}

/**
 * Mean Reciprocal Rank over a query set. Queries with no relevant documents are
 * excluded from the mean rather than counted as 0 — otherwise the metric would
 * depend on how many unanswerable queries a fixture happens to contain.
 */
export function mrr(queries: readonly QueryJudgement[]): number {
  let sum = 0;
  let counted = 0;
  for (const query of queries) {
    if (query.relevant.size === 0) continue;
    sum += reciprocalRank(query.retrieved, query.relevant);
    counted++;
  }
  return counted === 0 ? 0 : sum / counted;
}

/**
 * Discounted Cumulative Gain at k with graded relevance.
 *
 * Uses the "exponential" gain form 2^rel − 1, which is the convention under
 * which nDCG is comparable across datasets and is what TREC/MTEB report.
 *   DCG@k  = Σ_{i=1..k} (2^{rel_i} − 1) / log2(i + 1)
 *   nDCG@k = DCG@k / IDCG@k,  IDCG sorted from the grades actually available
 */
export function ndcgAtK(
  retrieved: readonly string[],
  grades: ReadonlyMap<string, number>,
  k: number,
): number {
  const cutoff = normalizeK(k);
  if (grades.size === 0) return 0;

  let dcg = 0;
  const seen = new Set<string>();
  let position = 0;
  for (let i = 0; i < retrieved.length && position < cutoff; i++) {
    const id = retrieved[i];
    if (seen.has(id)) continue; // a duplicate must not be double-credited
    seen.add(id);
    position++;
    const grade = grades.get(id) ?? 0;
    if (grade <= 0) continue;
    dcg += (Math.pow(2, grade) - 1) / Math.log2(position + 1);
  }

  const ideal = [...grades.values()].filter((g) => g > 0).sort((a, b) => b - a);
  let idcg = 0;
  for (let i = 0; i < Math.min(cutoff, ideal.length); i++) {
    // `i` is 0-based but the discount is defined on 1-based rank: log2(rank+1),
    // so rank 1 discounts by log2(2) = 1, not log2(1) = 0 (which would make the
    // ideal sum infinite and every nDCG zero).
    idcg += (Math.pow(2, ideal[i]) - 1) / Math.log2(i + 2);
  }

  return idcg === 0 ? 0 : dcg / idcg;
}

/** Build a graded-relevance map from binary ids (every id gets grade 1). */
export function binaryGrades(relevant: Iterable<string>): Map<string, number> {
  const grades = new Map<string, number>();
  for (const id of relevant) grades.set(id, 1);
  return grades;
}

/** Arithmetic mean; returns 0 for an empty sample rather than NaN. */
export function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (const value of values) sum += value;
  return sum / values.length;
}
