/**
 * Dialect layer: the ONLY place that knows which Postgres flavour is running.
 *
 * Why this exists
 * ---------------
 * pgvector is not available in every embeddable Postgres build (the PGlite
 * WASM bundle notably ships without it). Rather than lower the production
 * design to the weakest environment, or fake the tests against a mock, the
 * schema and the query layer are parameterised on a small capability set:
 *
 *   dialect "pgvector"  -> embedding vector(1024), `<=>` operator, HNSW index
 *   dialect "portable"  -> embedding real[],        cosine_distance() plpgsql
 *
 * Both dialects execute the SAME migration file and the SAME query text; only
 * the two fragments below differ. Integration tests therefore exercise real
 * SQL, real transactions and real index behaviour, and the production path is a
 * strict superset (it adds the ANN index, nothing else).
 */
import type { SqlClient } from '../domain/ports';

export type DialectName = 'pgvector' | 'portable';

export interface Dialect {
  name: DialectName;
  /** Value substituted for {{EMBEDDING_TYPE}}. */
  embeddingType: string;
  /** Value substituted for {{EMBEDDING_INDEX}} (may be empty). */
  embeddingIndex: string;
  /** Index DDL/function that the portable dialect needs created up front. */
  bootstrapSql: string;
  /** SQL expression: similarity in [0,1] between the column and $1. */
  similarityExpr(column: string, placeholder: string): string;
  /** SQL expression: distance ordering key (ascending = most similar first). */
  distanceExpr(column: string, placeholder: string): string;
  /**
   * Formats a JS vector for binding. pgvector accepts the literal form,
   * real[] needs a Postgres array literal.
   */
  encodeVector(vector: Float32Array): string;
}

const PORTABLE_COSINE = `
create or replace function cosine_distance(a real[], b real[])
returns double precision
language plpgsql
immutable
strict
as $$
declare
  dot double precision := 0;
  na  double precision := 0;
  nb  double precision := 0;
  i   int;
  dim int;
begin
  dim := coalesce(array_length(a, 1), 0);
  if dim = 0 or dim <> coalesce(array_length(b, 1), 0) then
    return 1;
  end if;
  for i in 1..dim loop
    dot := dot + a[i]::double precision * b[i]::double precision;
    na  := na  + a[i]::double precision * a[i]::double precision;
    nb  := nb  + b[i]::double precision * b[i]::double precision;
  end loop;
  if na = 0 or nb = 0 then
    return 1;
  end if;
  return 1 - (dot / (sqrt(na) * sqrt(nb)));
end
$$;
`;

export const pgvectorDialect: Dialect = {
  name: 'pgvector',
  embeddingType: 'vector(1024)',
  embeddingIndex:
    'create index if not exists notes_embedding_hnsw_idx on notes using hnsw (embedding vector_cosine_ops) with (m = 16, ef_construction = 64);',
  // The migration declares EMBEDDING_TYPE as vector(1024), which aborts on a
  // clean database unless the extension exists first. bootstrapSql runs before
  // the migration, so this is the only place that fixes production without also
  // forcing the extension on the portable (PGlite) dialect, which maps the type
  // to real[] and does not need it.
  bootstrapSql: 'create extension if not exists vector;',
  similarityExpr: (col, p) => `(1 - (${col} <=> ${p}::vector))`,
  distanceExpr: (col, p) => `(${col} <=> ${p}::vector)`,
  encodeVector: (v) => `[${Array.from(v).join(',')}]`,
};

export const portableDialect: Dialect = {
  name: 'portable',
  embeddingType: 'real[]',
  embeddingIndex: '',
  bootstrapSql: PORTABLE_COSINE,
  similarityExpr: (col, p) => `(1 - cosine_distance(${col}, ${p}::real[]))`,
  distanceExpr: (col, p) => `cosine_distance(${col}, ${p}::real[])`,
  encodeVector: (v) => `{${Array.from(v).join(',')}}`,
};

export function resolveDialect(name: string | undefined): Dialect {
  return name === 'portable' ? portableDialect : pgvectorDialect;
}

/**
 * Applies the canonical migration for a dialect.
 *
 * Substitution is deliberately dumb string replacement rather than a template
 * engine: the placeholders are three fixed tokens, and a template engine here
 * would only add a dependency and a way to fail.
 */
export async function applyMigrations(
  db: SqlClient,
  dialect: Dialect,
  sql: string,
): Promise<void> {
  if (dialect.bootstrapSql) await db.exec(dialect.bootstrapSql);
  const rendered = sql
    .replaceAll('{{EMBEDDING_TYPE}}', dialect.embeddingType)
    .replaceAll('{{EMBEDDING_INDEX}}', dialect.embeddingIndex);
  await db.exec(rendered);
}
