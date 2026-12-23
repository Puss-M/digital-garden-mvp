# Retrieval Evaluation

How we know search got better or worse, rather than just different.

The only number that counts is the one printed by:

```bash
npm run eval:retrieval
```

This document explains what that script measures, how the corpus and relevance
judgements are built, and how to read the output. **It deliberately contains no
copy of the current scores** — any figure here would silently rot. Run the
command; the table it prints is the truth for your checkout.

Related code: `src/retrieval/**` (the kernel), `tests/evals/**` (corpus and
judgements), `scripts/eval-retrieval.ts` (the runner).

---

## 1. What is being measured

Retrieval fuses two signals (dense vectors + lexical) into a ranked list
(`docs/ARCHITECTURE.md` §5). The eval asks a single question:

> For a fixed set of queries with known-good answers, does the ranked list put
> the known-good notes near the top?

It runs entirely offline: the deterministic embedding
(`src/domain/embedding.ts`) and either the embedded PGlite engine or in-memory
fixtures. So the result is reproducible on any machine and in CI, and a
regression is attributable to retrieval logic — not to a provider changing its
model.

---

## 2. Corpus construction

The eval corpus is a fixed, versioned set of notes that mirrors the real domain
mix (see `tests/evals/` — corpus and queries live together so they cannot drift
apart):

- **Clusters**: 向量检索 / 前端性能 / 数据库 / 烘焙 / 分布式系统 — the same
  themes as `scripts/seed.ts`, so tuning against the eval generalises to the demo
  data rather than to a synthetic toy set.
- **Mixed language**: Chinese and English notes in the same corpus, because the
  lexical side must work across scripts (this is exactly where `tsvector`'s
  `simple` dictionary fails and trigram similarity has to carry the load).
- **Near-duplicates**: a few notes that are paraphrases of each other, so that
  MMR's effect is measurable rather than assumed.
- **Distractors**: notes that share surface tokens but not meaning, so a
  purely-lexical ranker is penalised.

The corpus is embedded with the deterministic model at eval time. It is *not*
checked in as vectors — it is regenerated, which keeps it consistent with the
embedding code.

---

## 2b. Why the vector signal has a similarity floor

An ANN index always returns its k nearest neighbours, even when the nearest is
unrelated. With a weak embedder — or a query outside the corpus's domain — the
"nearest" note can sit at cosine 0.10, which is noise. RRF rewards *rank*, so
admitting that noise gives it a rank and lets it displace a correct keyword hit.
Observed concretely: the Chinese query 向量检索 returned bakery notes until the
floor was added.

Two floors apply (`MIN_VECTOR_SIMILARITY_RATIO` and
`MIN_VECTOR_SIMILARITY_ABSOLUTE` in `src/retrieval/hybrid.ts`):

- a **relative** floor (a hit must be at least half as similar as the query's own
  best hit) removes the long tail of one result set;
- an **absolute** floor removes the case the relative rule cannot — when the
  *whole* set is noise, every member is similar to the top one, so a relative
  rule alone admits all of it.

Neither floor can invent relevance. If nothing clears them, the vector signal
contributes nothing and keyword answers the query alone, which is the honest
outcome. The eval gate covers this: `hybrid` still has to beat both single
signals per bucket, so the floors cannot be "fixed" by making vector useless.

---

## 3. Relevance judgements

Each query carries an explicit grading of which notes are relevant:

| Grade | Meaning | Typical use |
|---|---|---|
| 2 | Highly relevant (the target note) | nDCG gain |
| 1 | Partially relevant (same idea, adjacent) | nDCG gain |
| 0 | Not relevant | — |

Judgements are hand-authored against the fixed corpus and committed beside it,
so the ground truth is versioned and reviewable in a diff. They are the part of
the eval a human owns; everything downstream is mechanical.

---

## 4. Metrics

All metrics are computed at a cutoff `k` (the runner uses a small set of `k`
values, e.g. 5 and 10, and reports each).

- **Recall@k** — fraction of all grade≥1 notes for a query that appear in the top
  `k`.
  `Recall@k = |relevant ∩ top-k| / |relevant|`
- **nDCG@k** — Normalised Discounted Cumulative Gain: rewards putting the
  *highly* relevant notes above the partially relevant ones.
  `DCG@k = Σ_{i=1..k} (2^{rel_i} − 1) / log2(i + 1)`; `nDCG@k = DCG@k / IDCG@k`.
- **MRR** — Mean Reciprocal Rank of the first grade-2 note:
  `MRR = mean(1 / rank_of_first_highly_relevant)`.

Recall answers "did we find the right material at all"; nDCG answers "did we put
the best first"; MRR answers "how fast does the user hit the bullseye". Reporting
all three prevents gaming one at the expense of another (e.g. MMR raises recall
of diverse items but can tank MRR if over-applied — the eval would catch it).

---

## 5. The regression bar

The eval is a gate, not a report. `npm run eval:retrieval` exits non-zero when a
metric drops below its committed threshold, so CI fails on a quality regression
the same way it fails on a type error.

- Thresholds are stored with the eval config (in `tests/evals/`), not hard-coded
  in prose, so raising them is a reviewed change with a diff.
- The bar is set slightly below the current scores to absorb benign jitter, not
  to hide regressions: a real drop trips it.
- The runner prints every metric even when it passes, so the trend is visible in
  CI logs across commits.

> Do not read a pass as "search is good"; read *the numbers* and compare across
> commits. The threshold only catches cliffs.

---

## 6. How to run it

```bash
# from the repo root; no database, no network, no keys needed
npm run eval:retrieval
```

Environment it honours:

| Variable | Effect |
|---|---|
| `EMBEDDING_PROVIDER` | `offline` (default in CI) for determinism. |
| `SQL_DIALECT` | `portable` (default offline path) or `pgvector`; affects only which engine serves results, not the corpus. |

Exit code `0` = all metrics at or above the bar; non-zero = at least one below.

---

## 7. Reading the output

The runner prints a per-metric table. Its shape:

| Metric | Cutoff | Score | Bar | Status |
|---|---|---|---|---|
| Recall@5 | 5 | *see run* | *see config* | pass/fail |
| nDCG@5 | 5 | *see run* | *see config* | pass/fail |
| MRR | — | *see run* | *see config* | pass/fail |
| Recall@10 | 10 | *see run* | *see config* | pass/fail |
| nDCG@10 | 10 | *see run* | *see config* | pass/fail |

*The `Score` and `Bar` columns are intentionally blank in this document — they
are whatever `npm run eval:retrieval` prints for your commit. A number copied
here would be a lie the moment the kernel changes.*

How to interpret a run:

1. **All pass** — no regression. If you changed retrieval, note the delta in the
   PR description; a large positive jump is worth understanding, not just
   celebrating.
2. **One metric fails** — look at which. nDCG down but Recall flat usually means
   ordering, not recall (fusion weight or MMR λ). Recall down with nDCG flat
   usually means candidate generation (`Nv`/`Nk` too small, or a filter bug).
3. **Everything down** — suspect the corpus or embedding path, not the ranker;
   the deterministic embedder should make runs identical except for code changes.

Per-query breakdown (which query regressed and by how much) is printed under the
summary table; use it to localise before touching parameters.

---

## 8. What is *not* measured here

- **Latency / throughput** — the eval measures ranking quality only. ANN latency
  is a `pgvector`/HNSW concern (see ARCHITECTURE §8), measured separately if at
  all.
- **Human satisfaction** — these are authored judgements on a small corpus, not
  click-through data. They catch regressions, not whether users like the results.
- **The hosted embedding model's** behaviour — the eval uses the deterministic
  offline model so it is reproducible. Swapping in `EMBEDDING_PROVIDER=http`
  changes the vectors and therefore the scores; re-baseline the bar deliberately
  if you do that.
