# ADR 0001 — Dual SQL dialect (portable `real[]` vs pgvector)

## Status
Accepted.

## Context
Production wants fast approximate nearest-neighbour search over 1024-dim
embeddings. The obvious tool is Postgres + pgvector (HNSW). But the test and
offline-dev environment is **PGlite**, an embedded WASM Postgres that does not
ship pgvector — verified by probe, not assumed. The naive options:

- Mock the database in tests. Rejected: mocks do not exercise real SQL,
  transactions, constraints or index behaviour, so integration tests pass against
  a fiction and miss exactly the bugs that matter (a broken constraint, a
  rollback that does not roll back).
- Run a real Postgres in CI for every test. Rejected: slow, heavier, and it still
  leaves local `npm run dev` needing a container, which breaks the zero-setup
  promise.
- Lower production to the weakest environment (no ANN anywhere). Rejected: throws
  away the scaling property we actually need in production.

## Decision
One migration file and one query text, parameterised over a tiny **dialect**
capability set (`src/db/dialect.ts`):

- `pgvector`: `embedding vector(1024)`, `<=>` operator, HNSW index.
- `portable`: `embedding real[]`, a `cosine_distance()` plpgsql function, no
  index (exact scan).

`dialect.similarityExpr()` / `distanceExpr()` are the only places that render the
operator. `applyMigrations()` does three literal string substitutions for the two
placeholders and the portable bootstrap function. Nothing else differs: same
tables, same indexes for tags/FTS/trigram, same transactions.

The dialect is chosen at startup from `SQL_DIALECT` (or inferred: `DATABASE_URL`
set → pgvector, empty → portable).

## Consequences
- Integration tests run real SQL, real transactions and real constraints against
  the same schema shape production uses. A test that passes is testing the
  production query, minus the index.
- `npm run dev` with no `DATABASE_URL` boots a working database in-process; no
  Docker, no keys.
- The portable path is an **exact O(n) scan** — correct but not a scale story.
  Acceptable to ~thousands of notes; beyond that you move to pgvector.
- Two code paths exist for the similarity expression. Mitigation: they are three
  lines each, colocated, and a comment forbids `<=>` anywhere else. The eval and
  the integration suite would both fail loudly if they diverged.
- Production recall is *approximate* (HNSW) while tests are exact. This is the
  intended asymmetry: tests assert deterministic order, production trades a
  little recall for sub-linear latency.

## Alternatives rejected
- **Separate migrations per dialect.** Guarantees drift; the whole point is one
  schema. Rejected.
- **A template engine (Handlebars/EJS) for the SQL.** A dependency and a new
  failure mode for three fixed tokens. Rejected.
- **`pgvector` compiled into PGlite.** Not available in the shipped bundle; would
  couple us to a fork. Rejected.
