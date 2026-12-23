# Architecture

This document describes how a note becomes a point in a semantic graph, and why
the system is shaped the way it is. It is the design of record; where a constant
is configurable, the default and the reason for it are given.

Ground truth for types and interfaces:

- `src/domain/types.ts` — every type that crosses a boundary
- `src/domain/ports.ts` — the interfaces the application depends on
- `src/db/dialect.ts` — the only module that knows the SQL flavour
- `db/migrations/0001_init.sql` — canonical schema, templated per dialect

---

## 1. Shape of the system

```mermaid
flowchart LR
  subgraph Client[Browser]
    UI[Next.js App Router pages]
    G[Sigma WebGL graph]
  end

  subgraph App[Next.js server  ·  Node runtime]
    RH[Route handlers<br/>app/api/**]
    SVC[Services<br/>src/server/**]
    RET[Retrieval kernel<br/>src/retrieval/**]
    GRAPH[Graph service<br/>src/graph/**]
    EMB[Embedding port]
  end

  subgraph Ports[Ports  ·  src/domain/ports.ts]
    NREP[NoteRepository]
    VIX[VectorIndex]
    KIX[KeywordIndex]
    GREP[GraphRepository]
    SQLC[SqlClient]
  end

  subgraph Adapters
    PG[(pgvector repo<br/>Postgres 16 + HNSW)]
    PL[(PGlite repo<br/>WASM Postgres, real[])]
    OFF[Offline embedding<br/>deterministic hash]
    HTTP[HTTP embedding<br/>OpenAI-compatible]
  end

  UI -->|fetch / SSE| RH
  RH --> SVC
  SVC --> EMB
  SVC --> RET
  SVC --> NREP
  RET --> VIX
  RET --> KIX
  RET --> GREP
  EMB --> OFF
  EMB --> HTTP
  NREP --> SQLC
  VIX --> SQLC
  KIX --> SQLC
  GREP --> SQLC
  SQLC -->|DATABASE_URL set| PG
  SQLC -->|DATABASE_URL empty| PL
  SVC -->|GraphPayload| UI
  UI --> W
```

The runtime choice is made once, at startup, from two environment variables:

- `DATABASE_URL` empty → embedded **PGlite** in-process, dialect `portable`
- `DATABASE_URL` set → **Postgres** over `pg`, dialect `pgvector`

Everything above the `SqlClient` port is identical in both cases. That is the
whole point of the layering.

---

## 2. Layered model and why ports/adapters

```mermaid
flowchart TB
  L1[HTTP layer — route handlers<br/>parse, validate (zod), map errors]
  L2[Services — orchestration<br/>transactions, retrieval, graph, auth]
  L3[Domain — types + ports<br/>no imports from infra]
  L4[Adapters — pg / PGlite / embedding / cache]
  L1 --> L2 --> L3
  L4 -.implements.-> L3
```

Dependencies point inward. `src/domain` imports nothing from `src/db`,
`src/server` or `app`. Adapters depend on the ports, never the reverse.

Why this is not ceremony:

| Benefit | Concrete consequence in this repo |
|---|---|
| Testability | Unit tests of the retrieval kernel run with no database and no network — they use the deterministic offline embedding (`src/domain/embedding.ts`) and in-memory fixtures. |
| Dialect swap | The *same* migration and the *same* query text run against PGlite in tests and pgvector in production. Only two SQL fragments differ, isolated in `dialect.ts`. |
| No leaks | `StoredNote` carries the vector; the public `Note` does not, so an embedding cannot accidentally serialise into a response. |
| Replaceable embedding | `EmbeddingProvider` has one narrow method; swapping to a hosted model is a config change, not a rewrite. |

The invariant: **`src/db/dialect.ts` is the only file allowed to contain
`<=>` or `cosine_distance(`.** Query code calls
`dialect.similarityExpr(col, '$1')`, never a literal operator.

---

## 3. Data flow: create a note

```mermaid
sequenceDiagram
  participant C as Browser
  participant RH as POST /api/notes
  participant V as zod schema
  participant S as NoteService
  participant E as EmbeddingProvider
  participant R as NoteRepository
  participant Q as Retrieval kernel
  participant SSE as SSE hub

  C->>RH: {title?, body, tags?, visibility?} + cookie + CSRF token
  RH->>RH: auth: verify session cookie, load user
  RH->>V: parse body
  alt invalid
    V-->>RH: issues
    RH-->>C: 400 bad_request (+ details[])
  end
  RH->>S: createNote(user, input)
  S->>E: embed(body)
  alt embedding provider down
    E-->>S: EmbeddingError
    S->>S: degrade: embedding = null
  end
  S->>R: create({..., embedding})
  R-->>S: StoredNote
  S->>Q: related(note, limit)
  Q-->>S: SearchHit[] (may be empty if embedding null)
  S->>SSE: broadcast(noteCreated)
  S-->>RH: {note, related}
  RH-->>C: 201
```

Notes on the steps:

1. **Validate at the edge only.** One zod schema per route; services receive
   already-typed input. Trimming/length limits mirror the DB `check` constraints
   so a validation failure is a clean `400`, not a constraint-violation `500`.
2. **Embedding is best-effort.** A dead provider yields a note with
   `embedding = null` and an empty `related` list — the write succeeds, the
   experience degrades (see the failure-modes table). This is deliberate: losing
   a user's draft because a third party is down is unacceptable.
3. **Persist before search.** Related notes are computed from the stored row so
   the returned `note.id` is stable and the search sees exactly what a later
   reader will see.
4. **SSE broadcast is fire-and-forget.** Delivery failures never affect the
   response; the client reconciles on next fetch.

---

## 4. Dual-dialect decision (honest trade-off)

The production database is Postgres 16 + **pgvector**, using HNSW for
approximate nearest-neighbour search. The test/dev database is **PGlite**, an
embedded WASM Postgres that does **not** ship pgvector. Two dialects exist so the
test suite exercises real SQL and real transactions instead of mocks.

| | `portable` (PGlite) | `pgvector` (Postgres) |
|---|---|---|
| Column type | `real[]` | `vector(1024)` |
| Similarity | `cosine_distance()` plpgsql function | `1 - (embedding <=> $1::vector)` |
| Index | none — **exact scan** | **HNSW** (`m=16, ef_construction=64`) |
| Correctness | exact | approximate (recall < 100% by design) |
| Use | `npm run dev`, tests, CI | production, docker compose |

**The trade-off, stated plainly:** the portable path is an exact O(n) scan. It is
fine up to thousands of notes and is *not* a production scaling story. The
production path adds only the ANN index — the SQL, the schema and the tests are
otherwise identical, and the ANN result is a strict approximate of the exact
one. We accept approximate recall in production because it is what makes search
sub-linear; we refuse to accept it in tests because ranking assertions must be
deterministic.

Both dialects execute the same file. `applyMigrations` performs three literal
string replacements (`{{EMBEDDING_TYPE}}`, `{{EMBEDDING_INDEX}}`, and the
portable bootstrap). No template engine, no per-dialect migration forks — those
are how test and prod schemas drift apart.

See [ADR 0001](adr/0001-dual-dialect.md).

---

## 5. Retrieval design

Search is **hybrid**: a dense vector signal and a lexical signal, fused, then
optionally diversified.

```mermaid
flowchart LR
  Q[query text] --> QE[embed query]
  Q --> KW[keyword query]
  QE --> VS[vector search<br/>top Nv]
  KW --> KS[keyword search<br/>top Nk]
  VS --> RRF[Reciprocal Rank Fusion]
  KS --> RRF
  RRF --> MMR[MMR diversify<br/>if diversify=true]
  MMR --> OUT[SearchHit[] + signals]
```

### Why hybrid

Vector search captures paraphrase and cross-lingual meaning but is fuzzy on
rare tokens (product names, error codes, `pgvector` itself). Lexical search is
precise on those tokens but blind to synonymy. Their failure modes are
complementary, so fusing them beats either alone. The lexical side is not only
`ts_rank` (the `simple` dictionary cannot segment Chinese); it also uses trigram
`similarity()` — the `lexical_score()` function in the migration takes the max of
the two.

### Why RRF over score normalisation

Scores from the two sources live on different, uncalibrated scales (a cosine in
`[0,1]` versus a `ts_rank` that is unbounded-ish and corpus-dependent).
Normalising them (min-max, z-score) requires assumptions that break as the corpus
changes. **Reciprocal Rank Fusion** needs only the *rank*, is scale-free, and is
robust:

```
fused(d) = Σ_sources  1 / (k_rrf + rank_source(d))
```

`k_rrf = 60` (the value from the original RRF paper). It damps the top of each
list so a document ranked #1 by one source does not veto one ranked #1 and #2 by
the other. Ranks, not scores, are the currency — which is also why the fusion is
insensitive to the exact embedding model.

### Why MMR (and when not)

Plain top-k after fusion returns a cluster of near-duplicates when the corpus is
dense in one topic. Maximal Marginal Relevance re-ranks to trade relevance against
similarity-to-already-selected results:

```
score(d) = λ · relevance(d) − (1 − λ) · max_{s∈selected} sim(d, s)
```

`λ = 0.7` favours relevance while still removing near-duplicates. It is opt-in
(`diversify` on `SearchRequest`) because for "find the note that says exactly
this" the user wants the nearest neighbours, duplicates included.

### Parameters

| Parameter | Default | Where | Rationale |
|---|---|---|---|
| `k_rrf` | 60 | retrieval kernel config | RRF paper default; scale-free. |
| vector candidates `Nv` | `limit × 4` | kernel | Over-fetch so fusion has signal to work with; bounded to keep the scan cheap. |
| keyword candidates `Nk` | `limit × 4` | kernel | Symmetric with `Nv`. |
| MMR `λ` | 0.7 | `SearchRequest`/config | Relevance-leaning; 0.5 over-diversifies. |
| MMR pool | fused top `limit × 3` | kernel | Diversify a slightly larger pool than the returned page. |
| graph edge threshold | 0.35 | graph service | Cosine below this is mostly noise for unrelated notes. |
| graph max neighbours | 8 | graph service | Keeps the rendered graph legible and the payload small. |
| HNSW `m` / `ef_construction` | 16 / 64 | migration | pgvector defaults; good recall/latency balance for this scale. |
| HNSW `ef_search` (runtime) | 40 | query `SET LOCAL` | Higher = better recall, slower; see scaling notes. |

Exact constants live with the kernel under `src/retrieval/**`; this table is the
design contract they implement.

See [ADR 0002](adr/0002-hybrid-retrieval-rrf.md).

---

## 6. Pagination and consistency

Feeds and lists use **keyset (cursor) pagination**, not `OFFSET`.

The cursor is opaque: base64 of the `(created_at, id)` tuple of the last row
returned, matching the index `notes(created_at desc, id desc)`.

Why not `OFFSET`:

- `OFFSET n` makes the database walk and discard `n` rows — cost grows with page
  depth.
- With concurrent inserts, `OFFSET` skips or repeats rows: a note inserted above
  the window shifts everything and the next page double-shows a row. Keyset asks
  "everything strictly older than this exact row", which is stable under
  insertion.

Because `created_at` is not unique, the cursor carries `id` as a tiebreaker so
the ordering is total and a page boundary can never straddle two rows with the
same timestamp.

---

## 7. Failure modes

| Failure | Detection | Behaviour | User sees |
|---|---|---|---|
| Embedding provider down / times out | `EmbeddingError` from the port | Note is persisted with `embedding = null`; `related = []`; retrieval simply omits it from vector results (it is still keyword-searchable). | Note saved; "related" panel empty. |
| Database unreachable | `SqlClient` throws on the first query | Route returns `503 unavailable`; health check reports `degraded`; no partial writes (transaction rollback). | Retry-able error page / toast. |
| Rate limit exceeded | Token bucket empty | `429 rate_limited` with `Retry-After` header. | "Slow down" message; client honours delay. |
| Unauthenticated write | No valid session cookie | `401 unauthorized`; CSRF mismatch is `403 forbidden`. | Redirect to login (401) / hard error (403). |
| Validation failure | zod parse fails | `400 bad_request` with `details[]` of `{path, message}`. | Field-level inline errors. |
| Invalid cursor | Cursor fails to decode / wrong shape | Treated as absent → first page (`400` only if the client sends a malformed *typed* cursor and the route opts to reject). | First page. |
| Graph layout too slow | Epoch budget exceeded on a very large garden | Serve the last cached layout and recompute with a reduced epoch count. | Slightly stale graph. |

All errors share the `ApiError` envelope from `src/domain/types.ts` with a
`requestId`, so a user-visible error maps to one grep-able server log line.

---

## 8. Scaling notes

- **HNSW `ef_search`.** Default 40 is a recall/latency knob, not a correctness
  one. Raise it (e.g. 100–200) for eval runs or high-recall queries; lower it for
  cost-sensitive autocomplete. `SET LOCAL hnsw.ef_search` per transaction keeps it
  scoped.
- **Connection pooling.** The `pg` adapter uses a single `Pool`. For many app
  instances, front the database with PgBouncer (transaction pooling) and size the
  app pool small (≈ `2 × cores`). PGlite has no pool — it is one in-process
  connection, which bounds dev/test concurrency by design.
- **SSE fan-out.** Each open `/api/events` stream holds a connection and a
  subscription. Beyond a few thousand concurrent streams, move broadcast to
  Postgres `LISTEN/NOTIFY` (one backend connection per process) rather than an
  in-memory hub, and cap streams per user.
- **Layout caching.** UMAP is O(n·d) per run and not something to do on every
  page load. Layouts are persisted in `graph_layouts` keyed by viewer
  (`'all'` or `'user:<uuid>'`), so a repeat load is a row read. Recomputation is
  triggered by note-count drift, not by every request. Incremental layout is out
  of scope for now (see README "limits").
- **Exact vs ANN.** On `portable`, search is an exact scan; beyond ~10⁴ notes,
  move to `pgvector` with HNSW. This is the single most important scaling
  decision and it is a config switch, not a code change.
