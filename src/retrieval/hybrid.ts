/**
 * The retrieval orchestrator.
 *
 * This is the only module that knows the *policy* of search: which signals run,
 * how they are weighted, how many candidates to over-fetch, and what to tell the
 * reader about why a note matched. Everything it calls is a port, everything it
 * computes is pure, so the same object serves production Postgres, an in-memory
 * fake in tests, and the eval harness without a branch.
 */
import type { EmbeddingProvider } from '../domain/embedding';
import type { KeywordIndex, StoredNote, VectorIndex } from '../domain/ports';
import type { Note, SearchHit, SearchRequest } from '../domain/types';
import { DEFAULT_RRF_K, fuseRankings, type FusedItem, type WeightedRanking } from './rrf';
import { selectMMR, type MmrCandidate } from './mmr';

/**
 * Vector is trusted more than keyword for a *garden*, because notes are
 * long-form prose: the intent of "how do I run migrations" lives in a paragraph
 * that may never use the word "migrations". Keyword remains essential for the
 * cases embeddings are famously bad at — exact identifiers (`pgvector`,
 * `0.7.0`), rare names, and CJK phrases where the tokenizer's segmentation
 * decides everything. 65/35 keeps semantics leading without letting a strong
 * literal match fall out of the top results.
 *
 * The split is measured, not assumed. On the eval corpus (scripts/eval-retrieval.ts)
 * a weight sweep gave overall nDCG@10: 0.35 -> 0.868, 0.50 -> 0.870, 0.65 -> 0.896,
 * with the morphological-variant bucket 0.657 / 0.662 / 0.749 and exact/Chinese
 * still within 0.02 of keyword. 0.65 dominates every lower weight that was tried,
 * so it is the setting the regression gate enforces.
 */
export const HYBRID_VECTOR_WEIGHT = 0.65;
export const HYBRID_KEYWORD_WEIGHT = 0.35;

/**
 * MMR λ. At 0.7 a near-duplicate must be ~2.3x more relevant than a distinct
 * note to win the next slot: enough to collapse redundant tails while leaving a
 * clear winner at rank 1.
 */
export const MMR_LAMBDA = 0.7;

/**
 * Diversification needs spare candidates to choose *from*; 4x the visible limit
 * is the smallest multiple that leaves real choice without inflating the ANN
 * fetch into a full scan.
 */
export const DIVERSIFY_OVERFETCH = 4;

export const MIN_LIMIT = 1;
export const MAX_LIMIT = 50;

/** Fetch bound, so a request for 50 diversified hits never asks for 1000 rows. */
const MAX_FETCH = 200;

export type RetrievalErrorCode = 'empty_query' | 'invalid_limit';

/** A request the retriever refuses. Typed so the HTTP layer can map it to 400. */
export class RetrievalError extends Error {
  constructor(
    readonly code: RetrievalErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'RetrievalError';
  }
}

export interface RetrieverDeps {
  vectors: VectorIndex;
  keywords: KeywordIndex;
  embed: EmbeddingProvider;
}

export interface Retriever {
  search(req: SearchRequest): Promise<SearchHit[]>;
}

/** One signal's view of one note, with the rank that signal assigned it. */
interface SignalEntry {
  note: StoredNote;
  rank: number; // 1-based
  score: number; // vectors: cosine similarity; keyword: the index's own score
}

interface SignalBundle {
  vector: Map<string, SignalEntry>;
  keyword: Map<string, SignalEntry>;
}

interface ScoredEntry {
  item: FusedItem;
  normalized: number;
  maxSimilarity?: number;
}

interface IndexOpts {
  limit: number;
  viewerId?: string;
  authorId?: string;
}

export function createRetriever(deps: RetrieverDeps): Retriever {
  return {
    async search(req: SearchRequest): Promise<SearchHit[]> {
      const query = req.query.trim();
      if (query.length === 0) {
        throw new RetrievalError('empty_query', 'search query must not be empty');
      }
      const limit = clampLimit(req.limit);
      const fetchLimit = req.diversify
        ? Math.min(MAX_FETCH, limit * DIVERSIFY_OVERFETCH)
        : limit;

      const opts: IndexOpts = {
        limit: fetchLimit,
        viewerId: req.viewerId,
        authorId: req.authorId,
      };

      const signals = await runSignals(deps, req.mode, query, opts);
      const rankings = toRankings(signals, req.mode);
      if (rankings.length === 0) return [];

      const fused = fuseRankings(rankings, DEFAULT_RRF_K);
      const maxPossible = theoreticalMax(rankings);
      const scored: ScoredEntry[] = fused.map((item) => ({
        item,
        normalized: normalize(item.score, maxPossible),
      }));

      const selected = req.diversify
        ? await diversify(deps, scored, signals, limit)
        : scored.slice(0, limit);

      const terms = extractTerms(query);
      return selected.map((entry) => toHit(entry, signals, terms));
    },
  };
}

// ---------------------------------------------------------------------------
// Request validation
// ---------------------------------------------------------------------------

/**
 * Clamp rather than reject: an oversized limit is a client convenience issue,
 * not a malformed request, and the contract promises the range [1, 50].
 */
function clampLimit(raw: number): number {
  if (!Number.isFinite(raw)) {
    throw new RetrievalError('invalid_limit', `limit must be a finite number, received ${String(raw)}`);
  }
  return Math.min(MAX_LIMIT, Math.max(MIN_LIMIT, Math.floor(raw)));
}

// ---------------------------------------------------------------------------
// Signal execution
// ---------------------------------------------------------------------------

async function runSignals(
  deps: RetrieverDeps,
  mode: SearchRequest['mode'],
  query: string,
  opts: IndexOpts,
): Promise<SignalBundle> {
  const bundle: SignalBundle = { vector: new Map(), keyword: new Map() };

  if (mode === 'hybrid') {
    // The embedding is needed to issue the vector query, so it is computed
    // first; the two index calls then genuinely overlap in time.
    const embedding = await deps.embed.embed(query);
    const [vectorRows, keywordRows] = await Promise.all([
      deps.vectors.nearest(embedding, opts),
      deps.keywords.search(query, opts),
    ]);
    bundle.vector = rankVectorRows(vectorRows);
    bundle.keyword = rankKeywordRows(keywordRows);
    return bundle;
  }

  if (mode === 'vector') {
    const embedding = await deps.embed.embed(query);
    bundle.vector = rankVectorRows(await deps.vectors.nearest(embedding, opts));
    return bundle;
  }

  bundle.keyword = rankKeywordRows(await deps.keywords.search(query, opts));
  return bundle;
}

/**
 * Ascending distance is the index's contract; rank is re-derived here so a
 * driver that returns unordered rows cannot corrupt the fusion.
 */
/**
 * Two-part participation rule for the vector signal.
 *
 * 1. Relative floor (ratio of the query's best score) removes the long tail of
 *    an ANN result set that is merely "closest", not "close".
 * 2. Absolute floor removes the case the relative rule cannot: when the *whole*
 *    result set is noise, every hit is similar to the top hit, so a purely
 *    relative rule admits all of it. Empirically the hashed offline embedder
 *    puts unrelated Chinese text at 0.08–0.20 cosine, so a query like
 *    "向量检索" returns bakery notes at 0.10 and would otherwise rank them.
 *
 * 0.22 sits just under the offline embedder's median (≈0.27) for this corpus:
 * high enough to drop the noise band, low enough not to require a strong
 * embedder. A hosted sentence-embedding model puts genuine matches far above
 * it, so the constant is a *lower bound for all supported embedders*, not a
 * tuned value for one.
 *
 * Neither floor can manufacture relevance: if nothing clears them the vector
 * signal simply contributes nothing and the keyword signal answers the query
 * alone, which is the honest outcome.
 */
export const MIN_VECTOR_SIMILARITY_RATIO = 0.5;
export const MIN_VECTOR_SIMILARITY_ABSOLUTE = 0.22;

function rankVectorRows(
  rows: readonly { note: StoredNote; distance: number }[],
): Map<string, SignalEntry> {
  const ordered = rows
    .filter((row) => row.note && Number.isFinite(row.distance))
    .slice()
    .sort((a, b) => a.distance - b.distance || compareIds(a.note.id, b.note.id));

  const map = new Map<string, SignalEntry>();
  // Cosine distance is 1 - cosine similarity; the clamp guards a driver that
  // returns a distance slightly outside [0, 2] through float error.
  const topSimilarity = ordered.length > 0 ? clampSimilarity(1 - ordered[0].distance) : 0;
  const floor = Math.max(
    MIN_VECTOR_SIMILARITY_ABSOLUTE,
    topSimilarity * MIN_VECTOR_SIMILARITY_RATIO,
  );

  ordered.forEach((row) => {
    if (map.has(row.note.id)) return; // first (best) occurrence wins
    const similarity = clampSimilarity(1 - row.distance);
    // A hit far below this query's own best is not a match, it is the tail of an
    // ANN result set. Including it would give noise a rank, and RRF rewards rank.
    if (similarity < floor) return;
    map.set(row.note.id, { note: row.note, rank: map.size + 1, score: similarity });
  });
  return map;
}

function rankKeywordRows(
  rows: readonly { note: StoredNote; score: number }[],
): Map<string, SignalEntry> {
  const ordered = rows
    .filter((row) => row.note && Number.isFinite(row.score))
    .slice()
    .sort((a, b) => b.score - a.score || compareIds(a.note.id, b.note.id));

  const map = new Map<string, SignalEntry>();
  ordered.forEach((row) => {
    if (map.has(row.note.id)) return;
    map.set(row.note.id, { note: row.note, rank: map.size + 1, score: row.score });
  });
  return map;
}

// ---------------------------------------------------------------------------
// Fusion
// ---------------------------------------------------------------------------

/**
 * Only the signals that actually ran contribute, and they contribute with the
 * configured weight — a vector-only search must not be diluted by an absent
 * keyword weight.
 */
function toRankings(signals: SignalBundle, mode: SearchRequest['mode']): WeightedRanking[] {
  const rankings: WeightedRanking[] = [];
  if (mode !== 'keyword' && signals.vector.size > 0) {
    rankings.push({
      weight: mode === 'hybrid' ? HYBRID_VECTOR_WEIGHT : 1,
      items: [...signals.vector.values()].map((entry) => ({ id: entry.note.id, score: entry.score })),
    });
  }
  if (mode !== 'vector' && signals.keyword.size > 0) {
    rankings.push({
      weight: mode === 'hybrid' ? HYBRID_KEYWORD_WEIGHT : 1,
      items: [...signals.keyword.values()].map((entry) => ({ id: entry.note.id, score: entry.score })),
    });
  }
  return rankings;
}

/**
 * The score a document would get by ranking first in every active signal.
 * Dividing by it maps RRF output into [0, 1] without distorting relative order,
 * which keeps `SearchHit.score` comparable to the cosine-like values the rest of
 * the app already deals with.
 */
function theoreticalMax(rankings: readonly WeightedRanking[]): number {
  let max = 0;
  for (const ranking of rankings) max += ranking.weight / (DEFAULT_RRF_K + 1);
  return max;
}

function normalize(score: number, maxPossible: number): number {
  if (maxPossible <= 0) return 0;
  return Math.max(0, Math.min(1, score / maxPossible));
}

// ---------------------------------------------------------------------------
// Diversification
// ---------------------------------------------------------------------------

/**
 * Re-select the over-fetched candidates with MMR. Similarity needs a vector for
 * every candidate; vector hits already carry one, keyword-only hits may have a
 * null stored embedding and are embedded on demand.
 */
async function diversify(
  deps: RetrieverDeps,
  scored: readonly ScoredEntry[],
  signals: SignalBundle,
  limit: number,
): Promise<ScoredEntry[]> {
  if (scored.length === 0) return [];

  const notes = scored.map((entry) => noteFor(signals, entry.item.id));
  const byId = new Map(scored.map((entry) => [entry.item.id, entry]));

  const missing = notes.flatMap((note, index) =>
    note.embedding ? [] : [{ index, text: note.body }],
  );
  if (missing.length > 0) {
    const vectors = await deps.embed.embedBatch(missing.map((m) => m.text));
    if (vectors.length !== missing.length) {
      throw new Error(
        `embedding provider returned ${vectors.length} vectors for ${missing.length} texts`,
      );
    }
    missing.forEach((m, i) => {
      notes[m.index] = { ...notes[m.index], embedding: vectors[i] };
    });
  }

  const candidates: MmrCandidate[] = notes.map((note, index) => {
    if (!note.embedding) throw new Error(`internal: missing embedding for "${note.id}"`);
    return { id: note.id, score: scored[index].item.score, vector: note.embedding };
  });

  return selectMMR(candidates, { lambda: MMR_LAMBDA, limit }).map((pick) => {
    const entry = byId.get(pick.id);
    if (!entry) throw new Error(`internal: MMR returned an unknown id "${pick.id}"`);
    return { item: entry.item, normalized: entry.normalized, maxSimilarity: pick.maxSimilarityToSelected };
  });
}

function noteFor(signals: SignalBundle, id: string): StoredNote {
  const entry = signals.vector.get(id) ?? signals.keyword.get(id);
  if (!entry) throw new Error(`internal: fused id "${id}" is absent from every signal`);
  return entry.note;
}

// ---------------------------------------------------------------------------
// Shaping the result
// ---------------------------------------------------------------------------

function toHit(entry: ScoredEntry, signals: SignalBundle, terms: readonly string[]): SearchHit {
  const id = entry.item.id;
  const note = noteFor(signals, id);
  const vector = signals.vector.get(id);
  const keyword = signals.keyword.get(id);

  // The penalty MMR applied to this note, exposed so a UI can explain "shown
  // below a similar note" instead of silently reordering. Absent for the first
  // pick (nothing selected yet) and for non-diversified searches.
  const mmrPenalty =
    entry.maxSimilarity === undefined
      ? undefined
      : (1 - MMR_LAMBDA) * Math.max(0, entry.maxSimilarity);

  const out: SearchHit['signals'] = { fusedScore: entry.item.score };
  if (vector) {
    out.vectorRank = vector.rank;
    out.vectorScore = vector.score;
  }
  if (keyword) {
    out.keywordRank = keyword.rank;
    out.keywordScore = keyword.score;
  }
  if (mmrPenalty !== undefined) out.mmrPenalty = mmrPenalty;

  return {
    note: toNote(note),
    score: entry.normalized,
    signals: out,
    reason: buildReason(note, vector, keyword, terms, mmrPenalty),
  };
}

/** Strip the embedding: it must never reach JSON, a log line or a client. */
function toNote(stored: StoredNote): Note {
  return {
    id: stored.id,
    authorId: stored.authorId,
    authorName: stored.authorName,
    title: stored.title,
    body: stored.body,
    tags: [...stored.tags],
    visibility: stored.visibility,
    createdAt: stored.createdAt,
    updatedAt: stored.updatedAt,
  };
}

/**
 * "Why this matched", assembled only from what actually happened. The similarity
 * is the vector cosine clamped to [0, 1] for display, and the keyword clause
 * lists query terms that literally occur in the note — computed here from the
 * note text, so it cannot claim a term the index never saw.
 */
function buildReason(
  note: StoredNote,
  vector: SignalEntry | undefined,
  keyword: SignalEntry | undefined,
  terms: readonly string[],
  mmrPenalty: number | undefined,
): string {
  const parts: string[] = [];

  if (vector) {
    parts.push(`语义相近 ${Math.max(0, Math.min(1, vector.score)).toFixed(2)}`);
  }

  if (keyword) {
    const hits = matchedTerms(note, terms);
    parts.push(hits.length > 0 ? `关键词命中 ${hits.join('/')}` : `关键词相关度 ${keyword.score.toFixed(2)}`);
  }

  if (mmrPenalty !== undefined && mmrPenalty > 0.01) {
    parts.push(`多样性降权 ${mmrPenalty.toFixed(2)}`);
  }

  return parts.length > 0 ? parts.join(' · ') : '未知匹配原因';
}

/**
 * Query terms occurring in the note. CJK has no whitespace, so the whole query
 * is tested as one phrase as well as split on whitespace — that is what lets
 * "向量数据库" report as a hit instead of vanishing into "the tokenizer said so".
 */
function matchedTerms(note: StoredNote, terms: readonly string[]): string[] {
  const haystack = `${note.title ?? ''} ${note.body} ${note.tags.join(' ')}`.toLowerCase();
  const hits: string[] = [];
  for (const term of terms) {
    if (term.length >= 2 && haystack.includes(term) && !hits.includes(term)) hits.push(term);
  }
  return hits.slice(0, 3);
}

/** Query tokens for the reason string: whitespace/punctuation split, plus the
 *  whole trimmed query so unsegmented CJK still matches as a phrase. */
function extractTerms(query: string): string[] {
  const lower = query.toLowerCase();
  const tokens = lower.split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 0);
  const unique = [...new Set([lower, ...tokens])];
  return unique.filter((t) => t.length > 0);
}

/** Cosine similarity clamped to its mathematical range, tolerating float drift. */
function clampSimilarity(value: number): number {
  return Math.max(-1, Math.min(1, value));
}

function compareIds(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
