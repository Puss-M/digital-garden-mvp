/**
 * Data-layer factory.
 *
 * One entry point wires a driver + dialect + repositories. The choice is
 * environment-driven and explicit:
 *   * `DATABASE_URL` set          -> managed Postgres (pgvector dialect)
 *   * `SQL_DIALECT=portable`      -> PGlite WASM, real[] + plpgsql cosine
 *   * neither                     -> PGlite in-memory + portable (dev / CI)
 *
 * The instance is cached on `globalThis` because Next dev re-evaluates modules
 * on every edit; without the guard each hot reload would open another pool or
 * boot another WASM Postgres and leak connections for the life of the process.
 */
import type {
  GraphRepository,
  KeywordIndex,
  NoteRepository,
  SqlClient,
  VectorIndex,
} from '../domain/ports';
import type { Dialect } from './dialect';
import { portableDialect, pgvectorDialect } from './dialect';
import { createPgClient, createPgliteClient } from './sql-client';
import { createNoteRepository } from './note-repository';
import { createVectorIndex } from './vector-index';
import { createKeywordIndex } from './keyword-index';
import { createGraphRepository } from './graph-repository';
import { createSchema } from './migrate';

export interface DataLayer {
  db: SqlClient;
  dialect: Dialect;
  notes: NoteRepository;
  vectors: VectorIndex;
  keywords: KeywordIndex;
  graph: GraphRepository;
  /** Closes the driver and clears the process cache. For CLIs and shutdown. */
  close(): Promise<void>;
}

interface DataLayerCache {
  __digitalGardenDataLayer?: Promise<DataLayer>;
}

const cache = globalThis as unknown as DataLayerCache;

function buildRepositories(db: SqlClient, dialect: Dialect): DataLayer {
  const close = async (): Promise<void> => {
    await resetDataLayer();
  };
  return {
    db,
    dialect,
    notes: createNoteRepository(db, dialect),
    vectors: createVectorIndex(db, dialect),
    keywords: createKeywordIndex(db, dialect),
    graph: createGraphRepository(db),
    close,
  };
}

async function createDataLayerUncached(
  options: { migrate?: boolean } = {},
): Promise<DataLayer> {
  const url = process.env.DATABASE_URL;
  const portable = process.env.SQL_DIALECT === 'portable';

  if (url && !portable) {
    const db = createPgClient(url);
    return buildRepositories(db, pgvectorDialect);
  }

  // Persistence policy for the embedded engine:
  //   * tests/CI  -> in-memory (NODE_ENV=test, or PGLITE_DATA_DIR empty): each
  //                  suite gets a pristine database.
  //   * local dev -> a directory under .pglite-dev, so a second command
  //                  (`scripts/seed.ts`) writes data the dev server can see.
  // Explicit PGLITE_DATA_DIR always wins, including the empty string.
  const dataDir =
    process.env.PGLITE_DATA_DIR !== undefined
      ? process.env.PGLITE_DATA_DIR || undefined
      : process.env.NODE_ENV === 'production' || process.env.NODE_ENV === 'test'
        ? undefined
        : '.pglite-dev';

  const db = await createPgliteClient({ dataDir });
  const dialect = portableDialect;
  // The schema is created idempotently on boot: it costs milliseconds and means
  // the dev path can never start against a half-migrated database.
  if (options.migrate !== false) {
    await createSchema(db, dialect.name);
  }
  return buildRepositories(db, dialect);
}

/** Cached accessor; subsequent calls share one pool / one WASM instance. */
export function getDataLayer(options: { migrate?: boolean } = {}): Promise<DataLayer> {
  cache.__digitalGardenDataLayer ??= createDataLayerUncached(options).catch(
    (error: unknown) => {
      // A failed boot must not poison the cache forever.
      cache.__digitalGardenDataLayer = undefined;
      throw error;
    },
  );
  return cache.__digitalGardenDataLayer;
}

/** Alias kept for call sites that read better as a verb. */
export const createDataLayer = getDataLayer;

/** Test/shutdown hook: closes the driver and clears the cache. */
export async function resetDataLayer(): Promise<void> {
  const pending = cache.__digitalGardenDataLayer;
  cache.__digitalGardenDataLayer = undefined;
  if (pending) {
    const layer = await pending.catch(() => null);
    if (layer) await layer.db.close();
  }
}
