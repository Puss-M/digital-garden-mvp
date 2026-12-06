# Build contract (read before writing code)

Everyone works in the same repo on branch `feat/industrial-sota`. Node 24, Next 16
App Router, TypeScript strict, Tailwind v4. **Do not touch files you do not own.**
If you need a change in someone else's file, write the need in your final report
instead of editing it — the integrator (me) will apply it.

## Ground truth

- `src/domain/types.ts` — every type that crosses a boundary. **Read it, import
  from it, never redefine.** If something is genuinely missing, add it there in a
  way that does not break existing exports, and say so in your report.
- `src/domain/ports.ts` — the ports the application depends on.
- `src/db/dialect.ts` — the only file allowed to know the SQL dialect. Use
  `dialect.similarityExpr('embedding', '$1')`, never a hard-coded `<=>`.
- `db/migrations/0001_init.sql` — canonical schema, templated. Do not add new
  columns without telling me; add a **new** `0002_*.sql` if you must.

## Verified environment facts (do not re-litigate)

- pgvector is **not** available in PGlite. The portable dialect uses
  `real[]` + `cosine_distance()` plpgsql. This is proven by probe.
- PGlite supports: plpgsql, generated columns, GIN on tsvector, pg_trgm,
  `gen_random_uuid()`, transactions. KNN over 3 rows = ~1 ms.
- Docker daemon is **not running** on this machine. Anything that needs a live
  container must be validated by *writing it correctly* and by an offline test;
  do not claim you ran it.
- npm and PyPI (via mirror) work. No paid API keys are available. Any embedding
  provider must have a deterministic offline fallback used in tests and CI.

## File ownership

| Agent | Owns |
|---|---|
| **A (data)** | `src/db/**` (except `dialect.ts`), `db/migrations/0002+`, `tests/integration/db.*` |
| **B (retrieval)** | `src/retrieval/**`, `tests/unit/retrieval.*`, `tests/evals/**`, `scripts/eval-retrieval.mjs` |
| **C (server)** | `src/server/**`, `src/lib/**` (env, logger, errors, metrics, ratelimit cores you own), `app/api/**`, `tests/unit/server.*`, `tests/integration/api.*` |
| **D (frontend)** | `app/**` except `app/api/**`, `src/ui/**`, `app/graph/**`, `tests/e2e/**` |
| **E (infra)** | `Dockerfile`, `docker-compose.yml`, `.github/workflows/**`, `docs/**`, `README.md`, `scripts/**` except eval script |

Me: `package.json`, `tsconfig.json`, `vitest.config.ts`, `playwright.config.ts`,
`src/domain/**`, `src/db/dialect.ts`, final integration & cleanup.

## Non-negotiable standards

1. **No `any`.** No `as` casts to silence the compiler. `strict` is on.
2. **Every external input validated** with zod at the boundary.
3. **Every async path has an error path.** No bare `catch {}`.
4. **No secrets in client bundles.** `NEXT_PUBLIC_*` is for the URL only if truly
   needed; auth is cookie-based and server-side.
5. **No dead code.** If you replace a component, delete the old one.
6. Comments explain *why*, never *what*. No emoji in source. No "TODO: implement".
7. Tests must assert **behaviour with meaning** (ranking order, status codes,
   rollback semantics), not `expect(true).toBe(true)`.
8. Keep functions under ~50 lines; keep files under ~350 lines.

## Definition of done for each agent

- `npx tsc --noEmit` clean for your files.
- `npx eslint <your paths>` clean (warnings allowed only for the two pre-existing
  downgraded rules).
- Your tests pass with `npx vitest run <your tests>`.
- Final report: files created, exported signatures, what you verified by running
  vs. what you only reasoned about, and any contract change requests.
