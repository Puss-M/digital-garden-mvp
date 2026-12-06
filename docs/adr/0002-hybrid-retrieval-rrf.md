# ADR 0002 — Hybrid retrieval with Reciprocal Rank Fusion and MMR

## Status
Accepted.

## Context
A garden is searched both by meaning ("notes about making search faster") and by
exact token ("the note that mentions `hnsw.ef_search`"). A single retriever
serves one of these badly:

- **Dense vectors alone** understand paraphrase and cross-language meaning but
  blur rare tokens — a product name, an error code, a function name — into the
  general neighbourhood of their topic.
- **Lexical alone** (FTS/trigram) nails exact tokens but misses synonymy and is
  brittle across Chinese/English mixes.

Their blind spots are different, so combining them should beat either. The
question is *how* to combine, given the two scores are on incomparable scales: a
cosine in `[0,1]`, and a `ts_rank`/trigram score that is corpus-relative and
unbounded-ish.

Separately, dense top-k on a topically concentrated corpus returns a cluster of
near-duplicates, which is a poor reading experience for exploration.

## Decision
1. **Hybrid**: run a vector search (top `Nv = limit × 4`) and a lexical search
   (top `Nk = limit × 4`) and fuse them.
2. **Fuse by Reciprocal Rank Fusion**, `fused(d) = Σ 1 / (k_rrf + rank(d))` with
   `k_rrf = 60`. RRF uses only ranks, so it needs no score calibration and is
   insensitive to corpus size and to the embedding model's score distribution.
3. **Diversify with MMR** when requested:
   `score(d) = λ·relevance(d) − (1−λ)·max_{s∈selected} sim(d,s)`, `λ = 0.7`,
   applied over the fused top `limit × 3`. Opt-in via `SearchRequest.diversify`,
   because "find the exact note" wants nearest neighbours, duplicates included.

The lexical signal is `lexical_score()` in the migration: the max of
`ts_rank(fts, plainto_tsquery('simple', q))` and
`similarity(body, q) * 0.5`. The trigram term exists specifically because the
`simple` dictionary cannot segment Chinese, so `ts_rank` alone would return
nothing for a Chinese query.

## Consequences
- Two queries per search instead of one, plus over-fetch (`×4`). Bounded and
  cheap at this scale; the over-fetch is what gives fusion a usable candidate
  pool.
- Ranking quality becomes measurable and attributable: `SearchHit.signals`
  records each source's rank and score, so the eval and any debugging can see
  *why* a note ranked where it did.
- RRF discards score magnitude, only rank. In rare cases a document that is
  overwhelmingly the single best vector match is not ranked #1 because it was
  #1 by only one source. Accepted: robustness across corpus changes outweighs the
  occasional miss, and MMR/λ are tunable.
- MMR is O(pool²) in pairwise similarity over a small pool; negligible here.

## Alternatives rejected
- **Score normalisation then weighted sum** (min-max or z-score). Requires
  assumptions about each score's distribution that break as the corpus grows or
  the embedder changes. Rejected: fragile and needs re-tuning per corpus.
- **Learned re-ranker / cross-encoder.** Best quality per query, but adds a model,
  latency, and an offline-fallback problem for tests. Out of scope; the offline
  determinism constraint rules it out for now.
- **Vector-only.** Fails the exact-token case that users hit constantly. Rejected.
- **Fixed fusion weights instead of RRF.** Same calibration problem as
  normalisation, with less robustness. Rejected.
