# Integration record

This replaces the pre-integration checklist. Every item below was verified by
running a command, not by inspection. Commands and their real outcomes are given
so a reviewer can reproduce them.

## Gates (all green on the final tree)

| Gate | Command | Result |
|---|---|---|
| Typecheck | `npx tsc --noEmit` | 0 errors |
| Lint | `npx eslint .` | 0 errors, 0 warnings |
| Unit + integration | `npx vitest run` | 17 files, 198 tests passed |
| Coverage | `npx vitest run --coverage` | lines 79.6%, statements 77.9%, functions 74.7%, branches 69.1% (thresholds 70/70/70/65) |
| Retrieval eval | `npx tsx scripts/eval-retrieval.ts` | hybrid recall@5 0.889, nDCG@10 0.899, MRR 0.903; beats both baselines |
| Build | `npx next build` | compiles, 6/6 static pages, 15 routes |
| E2E | `npx playwright test` | 8/8 passed (Chromium) |
| Compose syntax | `docker compose config --quiet` | exit 0 (daemon not required) |
| Migration | `npx tsx scripts/migrate.ts` | portable, 0001_init.sql, 5 tables |
| Seed | `npx tsx scripts/seed.ts` | 60 notes / 5 clusters / 1 demo user |

## Contract seams — verified

- `createDataLayer()` returns `{ db, dialect, notes, vectors, keywords, graph, close }`;
  `src/server/container.ts` consumes exactly that shape.
- `NoteRepository.list` implements `ListNotesQuery` (cursor, q, tag, includePrivate);
  the notes route validates into the same shape.
- `GraphRepository.saveLayout(viewerKey, payload)` / `loadLayout(viewerKey)` — the
  key is passed per call. **Bug fixed during integration:** it was previously
  bound at construction, so a shared repository wrote every viewer's layout into
  one cache row. Locked by `tests/integration/db.graph.test.ts > layout cache scoping`.
- `SearchHit.signals` field names match `src/ui/schemas.ts`.
- `LayoutInfo.degraded` / `truncated` are produced by the graph service, parsed by
  the UI schema, and surfaced in the graph legend.

## Behavioural seams — verified by running

- Embedding dimension agrees end to end: `EMBEDDING_DIM` = migration type = provider output = 1024.
- Portable dialect is the default with an empty `DATABASE_URL`; verified by booting
  the server with no env and reading real notes over HTTP.
- A failing embedding provider persists the note and returns `related: []`
  (covered by server integration tests), never a 500.
- CSRF: the UI reads `dg_csrf` and sends `x-csrf-token`; the server compares the
  same names in constant time.
- SSE `note.created` / `note.deleted` shapes match `useNotes`.
- PGlite persistence: in development it writes to `.pglite-dev/`, so
  `scripts/seed.ts` produces data the dev server can read. Verified by seeding in
  one process and reading 60 notes in another.

## Defects found and fixed during integration

1. **Graph cache viewer bleed** — layout cache key bound at construction; fixed to
   per-call, with a regression test.
2. **CJK embedding had no signal** — the hashed embedder tokenised on whitespace,
   so a whole Chinese sentence was one token and every similarity was 0. Added
   character bigram/trigram tokens; CJK similarity now works.
3. **Vector noise displaced correct keyword hits** — `向量检索` returned bakery
   notes. Added relative + absolute similarity floors so the vector signal only
   participates when it is actually similar; documented in `docs/EVALUATION.md` §2b.
4. **Seeded users could not log in** — the seed script had its own scrypt
   implementation using hex encoding while the server used base64. Seed now calls
   `src/server/password.ts`; one format, one truth.
5. **`/graph` failed to prerender** — `sigma` touches `WebGL2RenderingContext` at
   module scope. Isolated behind `dynamic(..., { ssr: false })`.
6. **`next start` incompatible with `output: 'standalone'`** — E2E now runs
   `next dev`; the standalone artefact is exercised by the Docker image on Linux.

## Known environment limits (not code defects)

- **Windows + standalone**: Turbopack emits chunk names containing `:`, which NTFS
  rejects, so the standalone copy step fails when building on Windows. Docker
  builds need a Linux engine (WSL2 backend or CI). Running the app on Windows is
  unaffected. Documented in the README.
- **pgvector path unexercised locally**: no Docker daemon here, so the `pg` /
  pgvector branch was written correctly and reasoned about but only the portable
  dialect and PGlite were executed. CI's docker job builds the Linux image.
- **Offline embedder is not semantic**: the hashed embedder scores 0.0 on deep
  paraphrase for both signals; `morph-*` (morphological variants) is the
  defensible complementarity claim, and this is stated in the corpus and harness.
