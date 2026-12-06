/**
 * Migration runner.
 *
 * Reads every `db/migrations/*.sql` in lexical order and applies it through
 * `applyMigrations`, which renders the `{{EMBEDDING_TYPE}}` / `{{EMBEDDING_INDEX}}`
 * placeholders for the active dialect. There is deliberately no migrations
 * ledger: every file is idempotent (`if not exists`, `create or replace`), so
 * re-running on boot is safe and keeps the test schema identical to production.
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { SqlClient } from '../domain/ports';
import { applyMigrations, resolveDialect } from './dialect';
import type { Dialect } from './dialect';

/** Directory is resolved from the project root so scripts and Next agree. */
export const MIGRATIONS_DIR = path.join(process.cwd(), 'db', 'migrations');

export async function listMigrationFiles(dir = MIGRATIONS_DIR): Promise<string[]> {
  const entries = await readdir(dir);
  return entries
    .filter((name) => name.endsWith('.sql'))
    // Lexical order is the migration order; the numeric prefix is the contract.
    .sort((a, b) => a.localeCompare(b));
}

export async function migrate(
  client: SqlClient,
  dialect: Dialect,
  dir = MIGRATIONS_DIR,
): Promise<string[]> {
  const files = await listMigrationFiles(dir);
  for (const file of files) {
    const sql = await readFile(path.join(dir, file), 'utf8');
    await applyMigrations(client, dialect, sql);
  }
  return files;
}

/** Resolves the dialect from `SQL_DIALECT` and migrates. */
export async function createSchema(
  client: SqlClient,
  dialectName = process.env.SQL_DIALECT,
): Promise<string[]> {
  return migrate(client, resolveDialect(dialectName));
}
