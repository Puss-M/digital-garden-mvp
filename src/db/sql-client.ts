/**
 * SqlClient implementations.
 *
 * Two drivers, one port:
 *   * `pg` Pool for managed Postgres in production
 *   * `@electric-sql/pglite` (WASM) for tests and offline development
 *
 * Both normalise results to `{ rows, rowCount }` and pass rows through
 * `normalizeRow`, so every consumer above this file sees identical values.
 *
 * Transactions always run on a dedicated connection (pg) or inside PGlite's
 * transaction context. Nesting is handled with SAVEPOINTs rather than a second
 * BEGIN: a nested BEGIN on the same connection is a no-op warning in Postgres,
 * and the inner call's ROLLBACK would then unwind the outer transaction too.
 */
import { Pool } from 'pg';
import type { PoolClient } from 'pg';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import type { SqlClient, SqlResult } from '../domain/ports';
import { normalizeRows } from './row-mapping';

interface ResultLike {
  rows: unknown[];
  rowCount?: number | null;
  affectedRows?: number;
}

/**
 * The only three operations that differ between drivers. Everything above this
 * seam is shared, so a fix to transaction semantics cannot diverge per driver.
 */
interface DriverConnection {
  query(text: string, params: readonly unknown[]): Promise<ResultLike>;
  /** Multi-statement script execution (migrations). Must reject on error. */
  execScript(text: string): Promise<void>;
}

interface Driver {
  /** Root connection; used when not inside a transaction. */
  root(): DriverConnection;
  /** Acquire a connection, run the callback as one transaction, release. */
  withTransaction<T>(fn: (conn: DriverConnection) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

let savepointCounter = 0;

function toResult<T>(res: ResultLike): SqlResult<T> {
  return {
    rows: normalizeRows<T>(res.rows),
    rowCount: res.rowCount ?? res.affectedRows ?? res.rows.length,
  };
}

function connectionClient(
  driver: Driver,
  conn: DriverConnection,
  depth: number,
): SqlClient {
  const query = async <T = Record<string, unknown>>(
    text: string,
    params: readonly unknown[] = [],
  ): Promise<SqlResult<T>> => toResult<T>(await conn.query(text, params));

  const exec = async (text: string): Promise<void> => {
    await conn.execScript(text);
  };

  const transaction = async <T>(fn: (tx: SqlClient) => Promise<T>): Promise<T> => {
    if (depth === 0) {
      return driver.withTransaction((txConn) =>
        fn(connectionClient(driver, txConn, 1)),
      );
    }
    const name = `sp_${++savepointCounter}`;
    await conn.execScript(`savepoint ${name}`);
    try {
      const value = await fn(connectionClient(driver, conn, depth + 1));
      await conn.execScript(`release savepoint ${name}`);
      return value;
    } catch (error) {
      // Roll back to the savepoint so the outer transaction can continue.
      await conn.execScript(`rollback to savepoint ${name}`);
      throw error;
    }
  };

  // A derived client never owns the connection; the driver does.
  const close = async (): Promise<void> => {};

  return { query, exec, transaction, close };
}

// ---------------------------------------------------------------------------
// pg
// ---------------------------------------------------------------------------

function pgConnection(client: PoolClient | Pool): DriverConnection {
  const query = async (
    text: string,
    params: readonly unknown[],
  ): Promise<ResultLike> => {
    // node-postgres uses the simple protocol for a params-less call, which is
    // what lets multi-statement scripts run; with params it is extended.
    const res =
      params.length === 0
        ? await client.query(text)
        : await client.query(text, params as unknown[]);
    return { rows: res.rows, rowCount: res.rowCount };
  };

  // `exec` must reject on error; node-postgres already does, and running
  // without params selects the simple protocol that accepts multiple statements.
  const execScript = async (text: string): Promise<void> => {
    await client.query(text);
  };

  return { query, execScript };
}

export function createPgClient(connectionString: string): SqlClient {
  const pool = new Pool({ connectionString });

  const driver: Driver = {
    root: () => pgConnection(pool),
    withTransaction: async <T>(fn: (conn: DriverConnection) => Promise<T>): Promise<T> => {
      const client: PoolClient = await pool.connect();
      try {
        await client.query('BEGIN');
        const value = await fn(pgConnection(client));
        await client.query('COMMIT');
        return value;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {
          // The original error is what matters. A failed rollback means the
          // connection is unhealthy, and release() below drops it.
        });
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };

  const client = connectionClient(driver, driver.root(), 0);
  return { ...client, close: () => driver.close() };
}

// ---------------------------------------------------------------------------
// PGlite
// ---------------------------------------------------------------------------

/**
 * Creates an embedded Postgres client.
 *
 * With no `dataDir` PGlite lives entirely in memory: fast, and the right
 * default for tests where isolation matters more than persistence. A `dataDir`
 * persists to disk, which is what a developer running `npm run dev` and then
 * `npx tsx scripts/seed.ts` needs — otherwise the seed writes to a database that
 * disappears when its process exits and the browser shows an empty garden.
 */
export async function createPgliteClient(options: { dataDir?: string } = {}): Promise<SqlClient> {
  const db = await PGlite.create({
    extensions: { pgcrypto, pg_trgm },
    ...(options.dataDir ? { dataDir: options.dataDir } : {}),
  });

  const pgliteConnection = (tx: {
    query: (text: string, params?: unknown[]) => Promise<ResultLike>;
    exec: (text: string) => Promise<unknown>;
  }): DriverConnection => ({
    query: async (text, params) =>
      params.length === 0 ? tx.query(text) : tx.query(text, params as unknown[]),
    // PGlite's `exec` is the multi-statement path and rejects on error.
    execScript: async (text) => {
      await tx.exec(text);
    },
  });

  const driver: Driver = {
    root: () => pgliteConnection(db),
    withTransaction: async <T>(fn: (conn: DriverConnection) => Promise<T>): Promise<T> =>
      db.transaction((tx) => fn(pgliteConnection(tx))),
    close: () => db.close(),
  };

  const client = connectionClient(driver, driver.root(), 0);
  return { ...client, close: () => driver.close() };
}
