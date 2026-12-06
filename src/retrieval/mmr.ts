/**
 * Maximal Marginal Relevance (Carbonell & Goldstein, SIGIR 1998).
 *
 * Fusion optimises *relevance*, but relevance is not the only thing a garden
 * search needs: the top-10 for "vector database" is often ten flavours of the
 * same note, which wastes the reader's attention. MMR greedily re-selects so
 * each new result maximises
 *
 *     λ · relevance(d) − (1 − λ) · max_{s ∈ selected} similarity(d, s)
 *
 * i.e. stay relevant, but pay a price for redundancy. λ = 1 is a pure relevance
 * sort (the formula degenerates to the original ranking); lower λ trades top-1
 * precision for coverage. The default used by the orchestrator is 0.7: it keeps
 * the leader intact in practice while collapsing near-duplicate tails, which is
 * the observed sweet spot for note-sized documents (roughly: two near-identical
 * notes must be ~2.3× more relevant to outrank a distinct one).
 *
 * Pure: no I/O, inputs are never mutated.
 */
import { cosineSimilarity } from '../domain/embedding';

export interface MmrCandidate {
  id: string;
  /** Relevance, already on a comparable scale (e.g. fused RRF score or cosine). */
  score: number;
  /** Unit-normalised-ish embedding; only direction matters for cosine. */
  vector: Float32Array;
}

export interface MmrSelection extends MmrCandidate {
  /** Largest cosine similarity to anything already selected; 0 for the first. */
  maxSimilarityToSelected: number;
}

export interface MmrOptions {
  /** λ ∈ [0, 1]; 1 = pure relevance, 0 = pure diversity. */
  lambda: number;
  /** Number of results to return; values above the input size are harmless. */
  limit: number;
}

/**
 * Select at most `limit` candidates by MMR.
 *
 * Complexity: each of the `limit` rounds scans the remaining candidates and
 * compares each against the already-selected ones — O(limit · n · dim) time
 * (i.e. O(n²·dim) when limit = n) and O(n) auxiliary space. For note-scale
 * result sets (n ≤ a few hundred) that is microseconds, and it avoids the
 * approximation error of the lazy-greedy shortcut.
 *
 * Throws instead of returning garbage when a vector is empty, non-finite or
 * dimensionally inconsistent: a silent zero-similarity fallback would look like
 * "all notes are distinct" and quietly disable the whole feature.
 */
export function selectMMR(
  candidates: readonly MmrCandidate[],
  opts: MmrOptions,
): MmrSelection[] {
  const { lambda, limit } = opts;
  if (!Number.isFinite(lambda) || lambda < 0 || lambda > 1) {
    throw new RangeError(`mmr: lambda must be within [0, 1], received ${String(lambda)}`);
  }
  if (!Number.isInteger(limit) || limit < 0) {
    throw new RangeError(`mmr: limit must be a non-negative integer, received ${String(limit)}`);
  }
  if (candidates.length === 0 || limit === 0) return [];

  const dim = validate(candidates);

  const remaining = candidates.map((_, index) => index);
  const selected: MmrSelection[] = [];
  /** Similarity of every candidate to the selected set, kept up to date. */
  const maxSim = new Float64Array(candidates.length);

  const take = Math.min(limit, candidates.length);
  for (let round = 0; round < take; round++) {
    let bestPos = 0;
    let bestMmr = -Infinity;

    for (let pos = 0; pos < remaining.length; pos++) {
      const index = remaining[pos];
      const candidate = candidates[index];
      const mmr = lambda * candidate.score - (1 - lambda) * maxSim[index];

      if (mmr > bestMmr + 1e-12) {
        bestMmr = mmr;
        bestPos = pos;
      } else if (Math.abs(mmr - bestMmr) <= 1e-12) {
        // Deterministic tie-break: a stable total order regardless of input
        // order keeps MMR reproducible (and diffable in tests).
        const currentBest = candidates[remaining[bestPos]];
        if (compareTie(candidate, currentBest) < 0) bestPos = pos;
      }
    }

    const chosenIndex = remaining[bestPos];
    const chosen = candidates[chosenIndex];
    selected.push({
      id: chosen.id,
      score: chosen.score,
      vector: chosen.vector,
      maxSimilarityToSelected: round === 0 ? 0 : maxSim[chosenIndex],
    });

    remaining.splice(bestPos, 1);

    // Update the redundancy term for everything still in play.
    for (const index of remaining) {
      const sim = cosineSimilarity(candidates[index].vector, chosen.vector);
      if (sim > maxSim[index]) maxSim[index] = sim;
    }
  }

  // `dim` is read by the validator; referencing it here documents that cosine
  // above relies on uniform dimensionality.
  void dim;
  return selected;
}

/**
 * Validate the candidate set up front. Returns the shared dimension.
 */
function validate(candidates: readonly MmrCandidate[]): number {
  let dim = -1;
  const seen = new Set<string>();

  for (const candidate of candidates) {
    if (typeof candidate.id !== 'string' || candidate.id.length === 0) {
      throw new TypeError('mmr: every candidate needs a non-empty string id');
    }
    if (seen.has(candidate.id)) {
      throw new TypeError(`mmr: duplicate candidate id "${candidate.id}"`);
    }
    seen.add(candidate.id);

    if (!Number.isFinite(candidate.score)) {
      throw new TypeError(`mmr: candidate "${candidate.id}" has a non-finite score`);
    }
    if (!(candidate.vector instanceof Float32Array)) {
      throw new TypeError(`mmr: candidate "${candidate.id}" is missing a Float32Array vector`);
    }
    if (candidate.vector.length === 0) {
      throw new TypeError(`mmr: candidate "${candidate.id}" has an empty vector`);
    }
    if (dim === -1) dim = candidate.vector.length;
    else if (candidate.vector.length !== dim) {
      throw new TypeError(
        `mmr: candidate "${candidate.id}" has dimension ${candidate.vector.length}, expected ${dim}`,
      );
    }
    for (let i = 0; i < candidate.vector.length; i++) {
      if (!Number.isFinite(candidate.vector[i])) {
        throw new TypeError(`mmr: candidate "${candidate.id}" has a non-finite vector component`);
      }
    }
  }

  return dim;
}

/** Higher relevance wins; then the smaller id, so the order is total. */
function compareTie(a: MmrCandidate, b: MmrCandidate): number {
  if (Math.abs(a.score - b.score) > 1e-12) return b.score - a.score;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
