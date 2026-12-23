/**
 * Composition root.
 *
 * Routes read services off the container; nothing else constructs a provider, a
 * retriever or a data layer. That gives tests a single seam —
 * `setContainerForTests` — to swap the whole backend for a PGlite one without
 * module mocking, and gives production a single place that knows the dependency
 * graph.
 *
 * Production construction is lazy and memoised on `globalThis`, because Next
 * evaluates each route in its own module instance: a module-level singleton
 * would open one connection pool per route.
 */
import type { KeywordIndex, NoteRepository, SqlClient, VectorIndex, GraphRepository } from '../domain/ports';
import { createRetriever } from '../retrieval/hybrid';
import { createGraphService } from '../graph/graph-service';
import type { Env } from '../lib/env';
import type { EmbeddingProvider } from '../domain/embedding';
import { createSqlRateLimiter, type RateLimiter } from '../lib/rate-limit';
import { createEmbeddingProvider } from './embedding-providers';
import { createAuthService } from './auth-service';
import { createNoteService } from './note-service';

export interface Container {
  db: SqlClient;
  auth: ReturnType<typeof createAuthService>;
  notes: ReturnType<typeof createNoteService>;
  graph: ReturnType<typeof createGraphService>;
  embed: EmbeddingProvider;
  env: Env;
  /** Buckets live in the DB in production so they survive restarts and span processes. */
  limiters: { read: RateLimiter; write: RateLimiter; auth: RateLimiter };
}

/** The shape `createDataLayer` resolves to; pinned here so wiring is typed. */
export interface DataLayerBundle {
  db: SqlClient;
  notes: NoteRepository;
  vectors: VectorIndex;
  keywords: KeywordIndex;
  graph: GraphRepository;
}

/**
 * Wires every service against an already-constructed data layer.
 *
 * Shared by production and tests so there is exactly one wiring path; the only
 * difference is which `SqlClient` and repositories the caller supplies.
 */
export function createContainer(bundle: DataLayerBundle, embed: EmbeddingProvider, config: Env): Container {
  const retriever = createRetriever({ vectors: bundle.vectors, keywords: bundle.keywords, embed });

  return {
    db: bundle.db,
    embed,
    env: config,
    auth: createAuthService({ db: bundle.db, sessionTtlHours: config.SESSION_TTL_HOURS }),
    notes: createNoteService({
      notes: bundle.notes,
      retriever,
      embed,
      vectors: bundle.vectors,
      keywords: bundle.keywords,
    }),
    graph: createGraphService({ notes: bundle.notes, graph: bundle.graph }),
    limiters: {
      read: createSqlRateLimiter(bundle.db, {
        capacity: config.RATE_LIMIT_CAPACITY,
        refillPerSec: config.RATE_LIMIT_REFILL_PER_SEC,
      }),
      write: createSqlRateLimiter(bundle.db, {
        capacity: config.RATE_LIMIT_WRITE_CAPACITY,
        refillPerSec: config.RATE_LIMIT_WRITE_REFILL_PER_SEC,
      }),
      // Login/register get a tighter bucket: credential stuffing is the threat
      // model, and a successful login is worth far more per attempt than a read.
      auth: createSqlRateLimiter(bundle.db, { capacity: 10, refillPerSec: 10 / 60 }),
    },
  };
}

const CONTAINER_KEY = Symbol.for('digital-garden.container');
const OVERRIDE_KEY = Symbol.for('digital-garden.container.override');

type GlobalScope = typeof globalThis & {
  [CONTAINER_KEY]?: Container;
  [OVERRIDE_KEY]?: Container;
  [key: symbol]: unknown;
};

export function setContainerForTests(input: Container): void {
  (globalThis as GlobalScope)[OVERRIDE_KEY] = input;
}

export function resetContainer(): void {
  const scope = globalThis as GlobalScope;
  delete scope[OVERRIDE_KEY];
  delete scope[CONTAINER_KEY];
}

/** Store an already-built container as the production singleton (used after init). */
export function primeContainer(container: Container): void {
  (globalThis as GlobalScope)[CONTAINER_KEY] = container;
}

/**
 * Resolve the active container, building the production one on first use.
 *
 * Async because the data-layer factory and the `@/src/db` import are lazy: this
 * keeps a cold start from loading pg/PGlite for a request that only touched,
 * say, the health route's static parts, and lets the PGlite dev mode boot on
 * demand.
 */
export async function getContainer(): Promise<Container> {
  const scope = globalThis as GlobalScope;
  if (scope[OVERRIDE_KEY]) return scope[OVERRIDE_KEY];
  if (scope[CONTAINER_KEY]) return scope[CONTAINER_KEY];

  // Imported lazily so a route module that never needs a database does not pull
  // the driver into its bundle, and so tests that inject a container never load
  // the production factory at all.
  const [{ createDataLayer }, { env }] = await Promise.all([
    import('@/src/db'),
    import('../lib/env'),
  ]);

  // The data layer reads DATABASE_URL / SQL_DIALECT from the process itself;
  // passing `env` here would be a second, divergent source of truth.
  const bundle = await createDataLayer();
  const container = createContainer(bundle, createEmbeddingProvider(env), env);
  scope[CONTAINER_KEY] = container;
  return container;
}
