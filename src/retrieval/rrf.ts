/**
 * Reciprocal Rank Fusion (Cormack, Clarke & Buettcher, SIGIR 2009).
 *
 * RRF exists because our two signals are *not comparable numbers*. A cosine
 * similarity is bounded in [-1, 1] and compresses near the top; a BM25 score is
 * unbounded, corpus-size dependent and drifts when the corpus grows. Any
 * weighted sum of the two requires per-query score normalisation (min-max or
 * z-score), and per-query normalisation is both unstable (one outlier rescales
 * everything) and non-monotonic across queries (the same score means different
 * things in different queries).
 *
 * RRF throws the magnitudes away and keeps only *order*:
 *
 *     score(d) = Σ_i weight_i / (k + rank_i(d))
 *
 * Rank is a unit-free quantity, so heterogeneous signals fuse without any
 * calibration. The k constant (60 in the original paper, reused here) flattens
 * the curve so that being ranked 1st instead of 2nd is not worth 2× — deep
 * ranks still contribute, which is what makes fusion robust when one retriever
 * is confidently wrong at the top.
 *
 * This function is pure: no I/O, no mutation of its inputs, and the output
 * order is total (score desc, then id asc) so callers can diff it in tests.
 */

export interface ScoredId {
  id: string;
  score: number;
}

/** One ranked list from one signal, plus how much that signal counts. */
export interface WeightedRanking {
  weight: number;
  /** Expected best-first, but this module re-ranks defensively (see below). */
  items: readonly ScoredId[];
}

export interface FusedItem {
  id: string;
  score: number;
}

/**
 * 60 is the value from the RRF paper and the de-facto default in Elasticsearch,
 * Vespa and Weaviate. It is large relative to typical list lengths (10–200), so
 * the denominator stays in a narrow band and every returning signal contributes
 * something; a smaller k would make the top of one list dominate and reduce
 * fusion to "trust the loudest retriever".
 */
export const DEFAULT_RRF_K = 60;

/**
 * Scores are sums of a handful of reciprocals, so distinct documents can land
 * on the same value to within a few ULPs. Anything inside this window is a tie
 * and is broken by id, which makes the result independent of summation order.
 */
const SCORE_EPSILON = 1e-12;

/**
 * Fuse ranked lists into one ranked list.
 *
 * @param rankings one entry per signal. A zero weight contributes nothing and is
 *   skipped; a negative or non-finite weight is a programming error, not data,
 *   so it throws rather than silently corrupting the ranking.
 * @param k RRF smoothing constant. `k = 0` degrades to plain reciprocal rank.
 */
export function fuseRankings(
  rankings: readonly WeightedRanking[],
  k: number = DEFAULT_RRF_K,
): FusedItem[] {
  if (!Number.isFinite(k) || k < 0) {
    throw new RangeError(`rrf: k must be a finite number >= 0, received ${String(k)}`);
  }

  const fused = new Map<string, number>();

  for (const ranking of rankings) {
    if (!Number.isFinite(ranking.weight) || ranking.weight < 0) {
      throw new RangeError(`rrf: weight must be finite and >= 0, received ${String(ranking.weight)}`);
    }
    if (ranking.weight === 0) continue;

    // Rank must be well defined even if a driver returns items out of order or
    // repeats an id (a JOIN can duplicate rows). We sort by score desc / id asc,
    // then keep the first occurrence so each document gets exactly one rank in
    // this list — otherwise a duplicate would be paid for twice.
    const ordered = rankOnce(ranking.items);

    for (let i = 0; i < ordered.length; i++) {
      const id = ordered[i];
      const contribution = ranking.weight / (k + i + 1);
      fused.set(id, (fused.get(id) ?? 0) + contribution);
    }
  }

  const result: FusedItem[] = [];
  for (const [id, score] of fused) result.push({ id, score });
  result.sort(compareFused);
  return result;
}

/** Order a list by score desc then id asc, dropping repeated ids. */
function rankOnce(items: readonly ScoredId[]): string[] {
  const sorted = items
    .filter((item) => typeof item.id === 'string' && item.id.length > 0)
    .slice()
    .sort((a, b) => {
      if (Math.abs(a.score - b.score) > SCORE_EPSILON) return b.score - a.score;
      return compareIds(a.id, b.id);
    });

  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const item of sorted) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    ordered.push(item.id);
  }
  return ordered;
}

/** Plain code-unit ordering: stable across platforms, unlike locale collation. */
function compareIds(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function compareFused(a: FusedItem, b: FusedItem): number {
  if (Math.abs(a.score - b.score) > SCORE_EPSILON) return b.score - a.score;
  return compareIds(a.id, b.id);
}
