/**
 * Retrieval evaluation harness.
 *
 * The point of this file is to make a claim about the retriever *falsifiable*.
 * It stands up an in-memory corpus behind the real ports, runs the real
 * orchestrator through it, and reports recall / nDCG / MRR per mode against
 * externally-authored relevance judgements. Nothing here reaches a database, so
 * the same numbers reproduce in CI.
 *
 * The keyword baseline is a genuine BM25, not a substring check: a weak baseline
 * would flatter the hybrid and make the comparison worthless. The vector
 * baseline uses the same deterministic offline embedder the app falls back to,
 * with CJK split into character bigrams so Chinese text is not one opaque token.
 */
import type { Note, RetrievalMode, SearchHit, SearchRequest } from '../domain/types';
import { createRetriever, type Retriever } from './hybrid';
import { createInMemoryIndexes } from './in-memory-index';
import {
  binaryGrades,
  mean,
  mrr as meanReciprocalRank,
  ndcgAtK,
  precisionAtK,
  recallAtK,
  type QueryJudgement,
} from './metrics';

export interface EvalQuery {
  id: string;
  query: string;
  /** Ids that genuinely answer the query. Defensible, not "vaguely related". */
  relevant: readonly string[];
  /** Optional graded relevance (2 = canonical answer, 1 = useful). */
  grades?: Readonly<Record<string, number>>;
  /**
   * Which family the query belongs to. Aggregate numbers hide structure: a
   * hybrid can win on paraphrase and lose a hair on exact matches while the
   * mean looks flat. Grouping lets the gate assert the thing we actually claim.
   */
  category?: QueryCategory;
}

/**
 * Coarse buckets that correspond to what each signal is *for*:
 * - `exact`  a rare literal token decides it (keyword's home turf);
 * - `morph`  a word-form / morphological variant that exact-word BM25 misses
 *            but the subword vector catches (the complementarity we rely on);
 * - `zh`     Chinese, where character n-grams are the only usable terms;
 * - `concept` several notes are genuinely useful, graded relevance.
 */
export type QueryCategory = 'exact' | 'morph' | 'zh' | 'concept';

export const QUERY_CATEGORIES: readonly QueryCategory[] = ['exact', 'morph', 'zh', 'concept'];

/** Prefix convention so a fixture author gets a label for free: `morph-*`.
 *  Defaults to `concept` (no prefix => a general, multi-answer query). */
export function categoryOfQuery(id: string): QueryCategory {
  if (id.startsWith('exact')) return 'exact';
  if (id.startsWith('morph')) return 'morph';
  if (id.startsWith('zh')) return 'zh';
  return 'concept';
}

export interface QueryMetrics {
  queryId: string;
  category: QueryCategory;
  recall5: number;
  precision5: number;
  ndcg10: number;
  reciprocalRank: number;
  retrieved: string[];
}

/** Metrics per category for one mode. `count` is how many queries fell into it. */
export interface CategoryMetrics {
  category: QueryCategory;
  count: number;
  recall5: number;
  precision5: number;
  ndcg10: number;
  mrr: number;
}

export interface ModeMetrics {
  mode: RetrievalMode;
  recall5: number;
  precision5: number;
  ndcg10: number;
  mrr: number;
  /** Mean wall-clock per query, milliseconds. */
  latencyMs: number;
  perQuery: QueryMetrics[];
  /** The same metrics split by bucket; this is what the quality gate reads. */
  byCategory: CategoryMetrics[];
}

export interface BaselineDelta {
  /** Hybrid minus this mode. Positive means hybrid is better. */
  mode: RetrievalMode;
  recall5: number;
  precision5: number;
  ndcg10: number;
  mrr: number;
}

export interface EvalReport {
  corpusSize: number;
  queryCount: number;
  modes: ModeMetrics[];
  /** Hybrid compared against each other mode, one entry per baseline. */
  deltas: BaselineDelta[];
}

export interface EvalOptions {
  modes?: readonly RetrievalMode[];
  /** MMR diversification for every mode; off by default so modes compare clean. */
  diversify?: boolean;
  /** Hits requested per query. Must exceed the largest metric cut-off (10). */
  limit?: number;
}

const DEFAULT_MODES: readonly RetrievalMode[] = ['keyword', 'vector', 'hybrid'];
const DEFAULT_LIMIT = 20;

// Re-exported so callers and the CLI depend on one module for the eval API,
// while the test doubles themselves live in their own file (single responsibility).
export {
  createInMemoryIndexes,
  embedText,
  noteText,
  offlineEmbeddingProvider,
  type InMemoryIndexes,
} from './in-memory-index';

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

/** Run every query in every mode and aggregate. Pure aside from the wall-clock
 *  timing, which is reported, never asserted on. */
export async function evaluateRetrieval(
  notes: readonly Note[],
  queries: readonly EvalQuery[],
  opts: EvalOptions = {},
): Promise<EvalReport> {
  const modes = opts.modes ?? DEFAULT_MODES;
  const diversify = opts.diversify ?? false;
  const limit = Math.max(11, opts.limit ?? DEFAULT_LIMIT);

  const indexes = createInMemoryIndexes(notes);
  const retriever = createRetriever(indexes);

  const results: ModeMetrics[] = [];
  for (const mode of modes) {
    results.push(await runMode(retriever, mode, queries, limit, diversify));
  }

  const hybrid = results.find((r) => r.mode === 'hybrid');
  const deltas: BaselineDelta[] = hybrid
    ? results
        .filter((r) => r.mode !== 'hybrid')
        .map((baseline) => ({
          mode: baseline.mode,
          recall5: hybrid.recall5 - baseline.recall5,
          precision5: hybrid.precision5 - baseline.precision5,
          ndcg10: hybrid.ndcg10 - baseline.ndcg10,
          mrr: hybrid.mrr - baseline.mrr,
        }))
    : [];

  return { corpusSize: notes.length, queryCount: queries.length, modes: results, deltas };
}

async function runMode(
  retriever: Retriever,
  mode: RetrievalMode,
  queries: readonly EvalQuery[],
  limit: number,
  diversify: boolean,
): Promise<ModeMetrics> {
  const perQuery: QueryMetrics[] = [];
  let elapsed = 0;

  for (const evalQuery of queries) {
    const request: SearchRequest = {
      query: evalQuery.query,
      limit,
      mode,
      diversify,
    };

    const started = performance.now();
    const hits: SearchHit[] = await retriever.search(request);
    elapsed += performance.now() - started;

    perQuery.push(scoreQuery(evalQuery, hits));
  }

  const judgements: QueryJudgement[] = perQuery.map((row, index) => ({
    retrieved: row.retrieved,
    relevant: new Set(queries[index].relevant),
  }));

  return {
    mode,
    recall5: mean(perQuery.map((row) => row.recall5)),
    precision5: mean(perQuery.map((row) => row.precision5)),
    ndcg10: mean(perQuery.map((row) => row.ndcg10)),
    mrr: meanReciprocalRank(judgements),
    latencyMs: queries.length === 0 ? 0 : elapsed / queries.length,
    perQuery,
    byCategory: aggregateByCategory(perQuery, queries),
  };
}

/** Mean of each metric within each category that actually has queries. */
function aggregateByCategory(
  perQuery: readonly QueryMetrics[],
  queries: readonly EvalQuery[],
): CategoryMetrics[] {
  const out: CategoryMetrics[] = [];
  for (const category of QUERY_CATEGORIES) {
    const rows = perQuery.filter((row) => row.category === category);
    if (rows.length === 0) continue;
    const judgements: QueryJudgement[] = rows.map((row) => {
      const source = queries.find((q) => q.id === row.queryId);
      return { retrieved: row.retrieved, relevant: new Set(source?.relevant ?? []) };
    });
    out.push({
      category,
      count: rows.length,
      recall5: mean(rows.map((row) => row.recall5)),
      precision5: mean(rows.map((row) => row.precision5)),
      ndcg10: mean(rows.map((row) => row.ndcg10)),
      mrr: meanReciprocalRank(judgements),
    });
  }
  return out;
}

function scoreQuery(evalQuery: EvalQuery, hits: readonly SearchHit[]): QueryMetrics {
  const retrieved = hits.map((hit) => hit.note.id);
  const relevant = new Set(evalQuery.relevant);
  const grades = evalQuery.grades
    ? new Map(Object.entries(evalQuery.grades))
    : binaryGrades(relevant);

  return {
    queryId: evalQuery.id,
    category: evalQuery.category ?? categoryOfQuery(evalQuery.id),
    recall5: recallAtK(retrieved, relevant, 5),
    precision5: precisionAtK(retrieved, relevant, 5),
    ndcg10: ndcgAtK(retrieved, grades, 10),
    reciprocalRank: firstRelevantRank(retrieved, relevant),
    retrieved,
  };
}

function firstRelevantRank(retrieved: readonly string[], relevant: ReadonlySet<string>): number {
  const seen = new Set<string>();
  for (let i = 0; i < retrieved.length; i++) {
    if (seen.has(retrieved[i])) continue;
    seen.add(retrieved[i]);
    if (relevant.has(retrieved[i])) return 1 / (i + 1);
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

/** A fixed-width table so the CLI output is readable in a terminal and stable
 *  enough to eyeball a regression in a diff. */
export function formatEvalTable(report: EvalReport): string {
  const header = ['mode', 'recall@5', 'ndcg@10', 'MRR', 'latency'].map((h, i) =>
    i === 0 ? h.padEnd(8) : h.padStart(10),
  );
  const rows = report.modes.map((mode) =>
    [
      mode.mode.padEnd(8),
      mode.recall5.toFixed(3).padStart(10),
      mode.ndcg10.toFixed(3).padStart(10),
      mode.mrr.toFixed(3).padStart(10),
      `${mode.latencyMs.toFixed(2)}ms`.padStart(10),
    ].join(''),
  );

  const deltaRows = report.deltas.map((delta) =>
    `hybrid vs ${delta.mode}: recall@5 ${signed(delta.recall5)}  ndcg@10 ${signed(delta.ndcg10)}  MRR ${signed(delta.mrr)}`,
  );

  return [
    `corpus=${report.corpusSize} notes, queries=${report.queryCount}`,
    header.join(''),
    ...rows,
    '',
    ...deltaRows,
    '',
    ...formatCategoryTable(report),
  ].join('\n');
}

/**
 * Per-bucket nDCG@10. A single blended mean cannot show *where* a signal wins,
 * and that split is the whole justification for fusion — so it is printed, not
 * just computed in the test.
 */
function formatCategoryTable(report: EvalReport): string[] {
  const categories = QUERY_CATEGORIES.filter((category) =>
    report.modes.some((mode) => mode.byCategory.some((bucket) => bucket.category === category)),
  );
  if (categories.length === 0) return [];

  const counts = new Map(categories.map((category) => {
    const row = report.modes.find((m) => m.byCategory.some((b) => b.category === category));
    const bucket = row?.byCategory.find((b) => b.category === category);
    return [category, bucket?.count ?? 0];
  }));

  const header = [
    'nDCG@10  '.padEnd(10),
    ...categories.map((c) => `${c}(${counts.get(c)})`.padStart(12)),
  ].join('');
  const lines = report.modes.map((mode) => {
    const cells = categories.map((category) => {
      const bucket = mode.byCategory.find((b) => b.category === category);
      return (bucket ? bucket.ndcg10.toFixed(3) : '-').padStart(12);
    });
    return [mode.mode.padEnd(10), ...cells].join('');
  });

  return [header, ...lines];
}

function signed(value: number): string {
  const text = value.toFixed(3);
  return value >= 0 ? `+${text}` : text;
}
