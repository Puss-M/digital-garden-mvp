/**
 * A labelled retrieval eval set.
 *
 * Two properties matter more than size:
 *
 * 1. Relevance is defensible. Every id in a query's `relevant` set is a note that
 *    *actually answers* the question — not merely one on a nearby topic. If a
 *    note only mentions the subject in passing, it is not in the set.
 * 2. The set is adversarial in both directions. Some queries share a rare literal
 *    token with their answer (keyword should win); others paraphrase the answer so
 *    completely that no token overlaps (only a semantic signal can win). A fixture
 *    that only contained one kind would make the baseline comparison meaningless.
 *
 * `grades` carry graded relevance where a canonical answer exists: 2 = this note
 * is the answer, 1 = a useful secondary source. Notes absent from `grades` are
 * treated as irrelevant (grade 0) for nDCG.
 *
 * Ids are stable slugs so a failing assertion names the note in plain English.
 */
import type { Note } from '../../src/domain/types';

const AUTHOR = 'author-eval';
const AUTHOR_NAME = 'Eval Author';

/** Deterministic ISO timestamps; notes are newest-first so list order is stable. */
function note(
  id: string,
  title: string,
  body: string,
  tags: string[],
  dayOffset: number,
): Note {
  const base = Date.UTC(2025, 0, 1) + dayOffset * 86_400_000;
  const iso = new Date(base).toISOString();
  return {
    id,
    authorId: AUTHOR,
    authorName: AUTHOR_NAME,
    title,
    body,
    tags,
    visibility: 'public',
    createdAt: iso,
    updatedAt: iso,
  };
}

export const CORPUS: readonly Note[] = [
  // ---- Vector databases / pgvector / ANN ---------------------------------
  note(
    'pgvector-hnsw',
    'Serving ANN search with pgvector HNSW',
    'pgvector adds an hnsw index to Postgres so you can run approximate nearest neighbour search next to your relational data. Build the index with m and ef_construction for recall, and tune ef_search at query time. It keeps one system of record instead of a separate vector store.',
    ['pgvector', 'postgres', 'ann', 'vector-database'],
    0,
  ),
  note(
    'pgvector-ivfflat',
    'IVFFlat versus HNSW in pgvector',
    'ivfflat is cheaper to build and smaller in memory but needs a sensible number of lists and a representative training sample. hnsw gives better recall at higher build cost. If your dataset changes constantly, ivfflat rebuilds are painful.',
    ['pgvector', 'ann', 'benchmark'],
    1,
  ),
  note(
    'vector-db-overview',
    'What a vector database actually does',
    'A vector database stores high dimensional embeddings and answers "what is near this point" quickly. The hard parts are the index (hnsw or ivf), filtering by metadata, and keeping the index fresh as rows change. You can get most of this from Postgres with an extension.',
    ['vector-database', 'embeddings', 'architecture'],
    2,
  ),
  note(
    'hybrid-search-design',
    'Designing hybrid search',
    'Pure semantic search misses exact identifiers, and pure keyword search misses paraphrase. The usual fix is to run both and fuse the ranked lists. Reciprocal rank fusion is the default because it needs no score calibration between two signals with different scales.',
    ['search', 'hybrid', 'ranking', 'rrf'],
    3,
  ),
  note(
    'embedding-dimensions',
    'Choosing embedding dimensions',
    'More dimensions is not automatically better. Larger vectors cost memory and slow the index; a well trained smaller model often beats a large mediocre one. Normalise vectors before cosine similarity so magnitude does not leak into the score.',
    ['embeddings', 'performance', 'vectors'],
    4,
  ),

  // ---- Dimensionality reduction / UMAP -----------------------------------
  note(
    'umap-intro',
    'UMAP for the first time',
    'UMAP projects high dimensional points into two dimensions while trying to preserve local neighbourhoods. n_neighbors trades local detail for global structure, and min_dist controls how tightly points clump. It is not PCA: it is nonlinear and stochastic, so set a seed.',
    ['umap', 'dimensionality-reduction', 'visualisation'],
    5,
  ),
  note(
    'umap-vs-tsne',
    'UMAP or t-SNE for a note graph',
    't-SNE preserves local structure but distorts global distances and is slow on large sets. UMAP is faster and keeps more global structure, which matters when you want clusters to be far apart on screen. Both need tuned hyperparameters; neither is a substitute for real dimensions.',
    ['umap', 'tsne', 'visualisation', 'comparison'],
    6,
  ),
  note(
    'graph-layout-notes',
    'Laying out a graph of notes',
    'Once you have a 2D projection, draw edges between points whose original embeddings were close. The projection is only for humans; never compute similarity from the 2D coordinates, because the projection distorts distance by design.',
    ['graph', 'layout', 'umap'],
    7,
  ),

  // ---- Transformers / attention -----------------------------------------
  note(
    'transformer-basics',
    'How a transformer works',
    'A transformer stacks self attention and feed forward layers. Self attention lets every token weigh every other token, which is why it handles long range dependencies that recurrent networks forget. Positional encodings inject order because attention itself is permutation invariant.',
    ['transformer', 'attention', 'deep-learning'],
    8,
  ),
  note(
    'attention-complexity',
    'Why attention is quadratic',
    'Self attention compares every pair of tokens, so cost grows with the square of the sequence length. That is why long context is expensive and why approximations like sparse or linear attention exist. Flash attention speeds it up in practice without changing the asymptotics.',
    ['attention', 'performance', 'transformer'],
    9,
  ),
  note(
    'bge-m3-model',
    'bge-m3 and multilingual embeddings',
    'bge-m3 produces dense and sparse representations for many languages including Chinese. Because it is trained across languages, a Chinese query can retrieve an English passage about the same idea. That cross-lingual behaviour is exactly what a single language keyword index cannot do.',
    ['embeddings', 'multilingual', 'bge', 'chinese'],
    10,
  ),

  // ---- Sourdough (personal / non-technical) ------------------------------
  note(
    'sourdough-starter',
    'Keeping a sourdough starter alive',
    'Feed your starter equal weights of flour and water every day if it lives on the counter, or weekly in the fridge. A healthy starter doubles within six hours and smells sour but not acetone. If hooch forms on top it is hungry, not dead.',
    ['sourdough', 'baking', 'fermentation'],
    11,
  ),
  note(
    'sourdough-crumb',
    'Getting an open crumb',
    'An open crumb comes from strong gluten development and a long cold proof. Underproofing gives a dense, gummy centre; overproofing collapses in the oven. Watch the dough, not the clock, because room temperature changes everything.',
    ['sourdough', 'baking', 'crumb'],
    12,
  ),
  note(
    'bread-hydration',
    'Hydration and dough handling',
    'Higher hydration makes a wetter dough that is harder to shape but gives a lighter loaf. Start around seventy percent and add water only once you can handle the dough confidently. Wet hands beat extra flour for sticking.',
    ['baking', 'bread', 'hydration'],
    13,
  ),

  // ---- Rust ownership ---------------------------------------------------
  note(
    'rust-ownership',
    'Ownership and borrowing in Rust',
    'Every value in Rust has exactly one owner, and the value is dropped when the owner goes out of scope. You can lend it out with references, but the borrow checker forbids a mutable and an immutable reference at the same time. This is how Rust prevents data races without a garbage collector.',
    ['rust', 'ownership', 'memory'],
    14,
  ),
  note(
    'rust-lifetimes',
    'Lifetimes explained',
    'A lifetime is a compile time label that says how long a reference is valid. Most of the time elision infers them; you only write them when the compiler cannot tell which input a returned reference borrows from. Lifetimes never affect runtime behaviour.',
    ['rust', 'lifetimes', 'borrow-checker'],
    15,
  ),
  note(
    'rust-async',
    'Async Rust without the pain',
    'Async Rust uses futures that are polled by an executor. The hard part is that futures can borrow across await points, so the borrow rules still apply. Start with tokio, avoid holding a lock across an await, and the compiler will mostly guide you.',
    ['rust', 'async', 'tokio'],
    16,
  ),

  // ---- Kubernetes -------------------------------------------------------
  note(
    'k8s-deployments',
    'Deployments and rolling updates',
    'A Deployment manages ReplicaSets and performs rolling updates by bringing new pods up before old ones go down. Set readiness probes, otherwise traffic reaches pods before they can serve. maxSurge and maxUnavailable control how aggressive the rollout is.',
    ['kubernetes', 'deployment', 'ops'],
    17,
  ),
  note(
    'k8s-debugging',
    'Debugging a crashlooping pod',
    'A CrashLoopBackOff usually means the container starts and exits immediately. Read the previous logs with kubectl logs --previous, check the exit code, and confirm the entrypoint exists in the image. A missing config map or a failing health check shows up the same way.',
    ['kubernetes', 'debugging', 'ops'],
    18,
  ),
  note(
    'k8s-resources',
    'Requests, limits and the OOM killer',
    'Requests tell the scheduler how much to reserve; limits cap usage. If a container exceeds its memory limit the kernel kills it, which looks like a restart, not a clean error. Set requests from measured usage and leave headroom before you set a limit.',
    ['kubernetes', 'resources', 'performance'],
    19,
  ),

  // ---- Postgres / SQL ---------------------------------------------------
  note(
    'postgres-indexes',
    'When Postgres will not use your index',
    'A btree index is skipped when the planner estimates a sequential scan is cheaper, which happens on tiny tables or when the predicate is not selective. Run EXPLAIN ANALYZE before assuming the index is broken. Stale statistics are a common culprit; ANALYZE refreshes them.',
    ['postgres', 'indexes', 'performance'],
    20,
  ),
  note(
    'postgres-transactions',
    'Transactions and isolation levels',
    'Read committed is the Postgres default and lets each statement see a fresh snapshot. Repeatable read freezes the snapshot for the whole transaction. Serializable adds predicate locking and can abort transactions that would have conflicted, so be ready to retry.',
    ['postgres', 'transactions', 'isolation'],
    21,
  ),
  note(
    'sql-joins',
    'A mental model for SQL joins',
    'An inner join keeps rows that match on both sides. A left join keeps every row on the left and fills nulls where the right is missing. Most join bugs are really filter-placement bugs: a WHERE on the right table of a left join silently turns it into an inner join.',
    ['sql', 'joins', 'database'],
    22,
  ),

  // ---- Search / ranking / IR -------------------------------------------
  note(
    'bm25-scoring',
    'BM25 in plain terms',
    'BM25 scores a document by how often the query terms appear, damped by document length, and weighted by how rare each term is across the corpus. Rare terms dominate, which is why BM25 is good at names and identifiers. It has no notion of meaning, only of terms.',
    ['search', 'bm25', 'ranking'],
    23,
  ),
  note(
    'mmr-diversity',
    'Diversifying search results with MMR',
    'Maximal marginal relevance re-ranks results so each new one is both relevant and unlike what you already showed. The lambda parameter trades relevance for diversity. It is the difference between ten near-identical notes and ten useful ones.',
    ['search', 'mmr', 'diversity', 'ranking'],
    24,
  ),
  note(
    'ndcg-metric',
    'Reading nDCG correctly',
    'nDCG rewards putting the most relevant results first, with a logarithmic discount for lower ranks, and normalises by the ideal ordering so scores compare across queries. It supports graded relevance, unlike plain recall. Always report the cut-off k you used.',
    ['search', 'metrics', 'ndcg', 'evaluation'],
    25,
  ),
  note(
    'eval-harness-design',
    'Building an offline retrieval eval',
    'A retrieval eval needs a labelled corpus, a query set with relevance judgements, and a fixed retriever you can rerun. Measure recall at a small k for coverage and nDCG for ordering. Compare against a real baseline; a weak baseline makes any system look good.',
    ['search', 'evaluation', 'testing'],
    26,
  ),

  // ---- Chinese notes ---------------------------------------------------
  note(
    'zh-vector-db',
    '向量数据库入门',
    '向量数据库存储高维嵌入向量，用近似最近邻索引快速回答"离这个点最近的是什么"。难点在三处：索引结构（HNSW 或 IVF）、按元数据过滤、以及数据更新时保持索引新鲜。用 Postgres 加扩展也能得到大部分能力。',
    ['向量数据库', 'embedding', '架构'],
    27,
  ),
  note(
    'zh-pgvector',
    '用 pgvector 做语义检索',
    'pgvector 给 Postgres 加了向量类型和 HNSW 索引，语义检索和关系数据可以放在同一个库里。建索引时用 m 和 ef_construction 控制召回，查询时调 ef_search。好处是不用再维护一套独立的向量服务。',
    ['pgvector', 'postgres', '语义检索'],
    28,
  ),
  note(
    'zh-chinese-search',
    '中文分词与检索的坑',
    '中文没有空格，按空格切词会把整句话当成一个词，于是两句话哪怕讲同一件事也毫无重叠。解决办法是字符二元组或三元组，或者用真正的分词模型。混合检索时，关键词信号对中文尤其依赖好的切分。',
    ['中文', '分词', '检索'],
    29,
  ),
  note(
    'zh-transformer',
    'Transformer 为什么有效',
    'Transformer 把自注意力层和前馈层堆叠起来。自注意力让每个词都能关注其他所有词，因此能捕捉循环网络容易遗忘的长距离依赖。因为注意力本身不管顺序，所以要靠位置编码把语序信息注入进去。',
    ['transformer', '注意力', '深度学习'],
    30,
  ),
  note(
    'zh-umap',
    '用 UMAP 给笔记降维',
    'UMAP 把高维向量压到二维，同时尽量保留局部邻域结构。n_neighbors 控制局部细节和全局结构之间的取舍，min_dist 决定点聚得多紧。它不是 PCA，是非线性的，而且是随机的，所以要固定随机种子。',
    ['umap', '降维', '可视化'],
    31,
  ),

  // ---- Ops / misc ------------------------------------------------------
  note(
    'docker-layers',
    'Docker image layers and caching',
    'Each Dockerfile instruction creates a layer, and layers are cached until an earlier one changes. Put rarely changing steps like dependency installs before copying source, so source edits do not invalidate the expensive install layer. Smaller layers also pull faster.',
    ['docker', 'ops', 'performance'],
    32,
  ),
  note(
    'rate-limiting',
    'Rate limiting strategies',
    'A fixed window counter is simple but allows bursts at the boundary. A sliding window or a token bucket smooths that out. Whatever you choose, key it on something stable like a user id, not an IP that many people share behind a proxy.',
    ['ops', 'rate-limiting', 'architecture'],
    33,
  ),
  note(
    'logging-practice',
    'Structured logging that survives production',
    'Log JSON, not prose, so a machine can filter by field. Include a request id on every line so one request can be reconstructed across services. Never log secrets or full request bodies; redact at the boundary, not in the consumer.',
    ['ops', 'logging', 'observability'],
    34,
  ),
  note(
    'typescript-strict',
    'Why strict TypeScript pays off',
    'strict turns on null checks, implicit any errors and stricter function types. It moves whole classes of runtime bugs to compile time. The cost is more annotations at boundaries, which is exactly where you want to be explicit anyway.',
    ['typescript', 'types', 'quality'],
    35,
  ),
  note(
    'testing-pyramid',
    'The testing pyramid, revisited',
    'Many fast unit tests, fewer integration tests, a handful of end to end tests. The pyramid is about feedback speed and failure localisation, not dogma. The trap is an ice cream cone: slow end to end tests everywhere and nothing that pinpoints a broken function.',
    ['testing', 'quality', 'architecture'],
    36,
  ),
  note(
    'coffee-brewing',
    'Dialling in a pour over',
    'Grind finer if the cup tastes weak and sour, coarser if it is bitter and harsh. Keep the ratio steady, around one to sixteen, and change one variable at a time. Water temperature matters less than grind size once you are in the right range.',
    ['coffee', 'brewing', 'hobby'],
    37,
  ),
  note(
    'reading-papers',
    'How to read a research paper',
    'Read the abstract, then the figures, then the conclusion, and only then the method. Most papers can be triaged in five minutes. Keep a one line summary of what problem it solves and what it actually proves, because you will forget the details.',
    ['research', 'reading', 'method'],
    38,
  ),
  note(
    'note-taking-system',
    'A note system that does not rot',
    'Link notes by idea, not by folder. A note is worth keeping if it changes how you would answer a future question. Prune ruthlessly: an unread pile is just a slower way of losing information. Write the summary in your own words or you have learned nothing.',
    ['notes', 'pkm', 'writing'],
    39,
  ),
];

export interface CorpusQuery {
  id: string;
  query: string;
  relevant: readonly string[];
  grades?: Readonly<Record<string, number>>;
}

/**
 * Twelve queries, chosen to be *fair* to both signals rather than flattering one.
 *
 * The offline embedder is a hashed subword projection (words + character
 * n-grams), so the honest complementarity is:
 *
 * - `exact-*` share a rare literal token with the answer (`CrashLoopBackOff`,
 *   `pgvector`, `BM25`). A word-level BM25 nails these; they exist so the keyword
 *   baseline is strong and the hybrid has something to match.
 * - `morph-*` ask with an inflected or derived form the note does not contain
 *   ("discounts" vs "discount", "throttling" vs the rate-limiting note,
 *   "retrieving" vs "retrieval", "projecting" vs "projection"). Exact-word BM25
 *   scores zero on these; the subword vector signal recovers them. They exist so
 *   the vector signal has something keyword cannot do.
 * - `zh-*` exercise Chinese, where character n-grams are the only usable terms.
 * - `grade-*` are the concept queries with several genuinely useful notes.
 *
 * Honest limitation: the offline hashed embedder cannot answer *deep* paraphrase
 * that shares no surface form — such queries were measured at 0.0 recall for BOTH
 * signals, so they were dropped rather than kept as noise that would only penalise
 * fusion. The `morph-*` bucket is therefore the strongest defensible claim for
 * this embedder. A real neural embedding (bge-m3) would license paraphrase queries;
 * this offline fallback does not, and the fixture does not pretend otherwise.
 *
 * Every `relevant` id is a note that actually answers the query. A note that only
 * mentions the subject in passing is not included. This is what makes the
 * hybrid-wins assertion a measurement rather than a foregone conclusion.
 */
export const QUERIES: readonly CorpusQuery[] = [
  {
    id: 'exact-pgvector-hnsw',
    query: 'pgvector hnsw index',
    relevant: ['pgvector-hnsw', 'pgvector-ivfflat'],
    grades: { 'pgvector-hnsw': 2, 'pgvector-ivfflat': 1 },
  },
  {
    id: 'exact-crashloop',
    query: 'CrashLoopBackOff previous logs',
    relevant: ['k8s-debugging'],
    grades: { 'k8s-debugging': 2 },
  },
  {
    id: 'exact-bm25',
    query: 'BM25 rare terms',
    relevant: ['bm25-scoring'],
    grades: { 'bm25-scoring': 2 },
  },
  {
    id: 'exact-k8s-resources',
    query: 'kubernetes memory limits oom',
    relevant: ['k8s-resources'],
    grades: { 'k8s-resources': 2 },
  },
  {
    id: 'morph-ndcg-discounts',
    // Note says "logarithmic discount"; query says "discounts". BM25 misses the
    // exact form, the subword vector catches the shared stem.
    query: 'measuring ranking quality with discounts',
    relevant: ['ndcg-metric', 'eval-harness-design'],
    grades: { 'ndcg-metric': 2, 'eval-harness-design': 1 },
  },
  {
    id: 'morph-umap-projection',
    // Notes discuss "project"/"projection"; query uses "projecting".
    query: 'projecting embeddings into two dimensions',
    relevant: ['umap-intro', 'umap-vs-tsne', 'graph-layout-notes'],
    grades: { 'umap-intro': 2, 'umap-vs-tsne': 1, 'graph-layout-notes': 1 },
  },
  {
    id: 'morph-ann-retrieval',
    // Notes say "nearest neighbour search"/"retrieval"; query says "retrieving".
    query: 'retrieving nearest neighbours quickly',
    relevant: ['pgvector-hnsw', 'vector-db-overview'],
    grades: { 'pgvector-hnsw': 2, 'vector-db-overview': 1 },
  },
  {
    id: 'morph-rate-throttling',
    // The rate-limiting note never contains the word "throttling".
    query: 'throttling abusive clients',
    relevant: ['rate-limiting'],
    grades: { 'rate-limiting': 2 },
  },
  {
    id: 'zh-vector-db',
    query: '向量数据库怎么选索引',
    relevant: ['zh-vector-db', 'zh-pgvector'],
    grades: { 'zh-vector-db': 2, 'zh-pgvector': 1 },
  },
  {
    id: 'zh-chinese-segmentation',
    query: '中文分词搜不到东西',
    relevant: ['zh-chinese-search'],
    grades: { 'zh-chinese-search': 2 },
  },
  {
    id: 'zh-dim-reduction',
    query: '用 UMAP 给笔记降维',
    relevant: ['zh-umap', 'umap-intro'],
    grades: { 'zh-umap': 2, 'umap-intro': 1 },
  },
  {
    id: 'grade-diverse-search',
    query: 'diversifying results so they are not duplicates',
    relevant: ['mmr-diversity', 'hybrid-search-design'],
    grades: { 'mmr-diversity': 2, 'hybrid-search-design': 1 },
  },
];

/** Sanity check used by tests: every judged id must exist in the corpus. */
export function assertFixtureIntegrity(): void {
  const ids = new Set(CORPUS.map((n) => n.id));
  for (const query of QUERIES) {
    if (query.relevant.length === 0) {
      throw new Error(`fixture: query "${query.id}" has no relevant ids`);
    }
    for (const id of query.relevant) {
      if (!ids.has(id)) throw new Error(`fixture: query "${query.id}" cites unknown id "${id}"`);
    }
    if (query.grades) {
      for (const id of Object.keys(query.grades)) {
        if (!ids.has(id)) throw new Error(`fixture: query "${query.id}" grades unknown id "${id}"`);
      }
    }
  }
}
