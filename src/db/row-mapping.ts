/**
 * Row mapping: the single place that knows how a SQL row becomes a domain
 * object.
 *
 * Both drivers are normalised through here so the repositories never have to
 * care whether they are talking to `pg` or PGlite. The two behaviours that
 * genuinely differ at the wire level are:
 *
 *   * `real[]`      -> node-pg returns `number[]`, PGlite returns `number[]`
 *   * `vector(n)`   -> pgvector returns the text literal `[1,2,3]`
 *
 * Both are coerced into `Float32Array` so no layer above the database ever
 * handles a vector as an array or a string.
 */
import type { Note, Visibility } from '../domain/types';
import type { StoredNote } from '../domain/ports';

/** Raw shape of a `notes` row joined with `users.display_name`. */
export interface NoteRow {
  id: string;
  author_id: string;
  author_name: string;
  title: string | null;
  body: string;
  tags: unknown;
  visibility: string;
  created_at: unknown;
  updated_at: unknown;
  /** Present only when the query selected `n.embedding`. */
  embedding?: unknown;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

function parseNumber(value: unknown, context: string): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) {
    throw new TypeError(`invalid numeric value in ${context}: ${String(value)}`);
  }
  return n;
}

function parseEmbeddingLiteral(literal: string): Float32Array | null {
  const trimmed = literal.trim();
  if (trimmed === '') return null;
  const first = trimmed[0];
  const last = trimmed[trimmed.length - 1];
  const bracketed =
    (first === '[' && last === ']') || (first === '{' && last === '}');
  if (!bracketed) {
    throw new TypeError(`unrecognised embedding literal: ${literal.slice(0, 24)}...`);
  }
  const inner = trimmed.slice(1, -1).trim();
  if (inner === '') return new Float32Array(0);
  const parts = inner.split(',');
  const out = new Float32Array(parts.length);
  for (let i = 0; i < parts.length; i++) {
    out[i] = parseNumber(parts[i], 'embedding literal');
  }
  return out;
}

/**
 * Coerces any driver representation of the embedding column into a
 * `Float32Array` (or null when the column is null).
 */
export function coerceEmbedding(value: unknown): Float32Array | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Float32Array) return value;
  if (Array.isArray(value)) {
    const out = new Float32Array(value.length);
    for (let i = 0; i < value.length; i++) {
      out[i] = parseNumber(value[i], 'embedding array');
    }
    return out;
  }
  if (typeof value === 'string') return parseEmbeddingLiteral(value);
  throw new TypeError(`unexpected embedding value of type ${typeof value}`);
}

function normaliseTagList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((tag) => String(tag));
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '' || trimmed === '{}') return [];
    const inner =
      trimmed.startsWith('{') && trimmed.endsWith('}')
        ? trimmed.slice(1, -1)
        : trimmed;
    return inner
      .split(',')
      .map((tag) => tag.trim().replace(/^"|"$/g, ''))
      .filter((tag) => tag.length > 0);
  }
  return [];
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'number') return new Date(value).toISOString();
  if (typeof value === 'string') return new Date(value).toISOString();
  throw new TypeError(`unexpected timestamp value of type ${typeof value}`);
}

function toVisibility(value: string): Visibility {
  if (value === 'public' || value === 'private') return value;
  throw new TypeError(`unexpected visibility value: ${value}`);
}

/**
 * Normalises a single driver row. Embedding columns are coerced in place so
 * every consumer sees the same type regardless of driver.
 *
 * `unknown` in, `unknown` out: the driver is a trust boundary, so the caller
 * states its expected row type once (at the query site) instead of every
 * mapper repeating the same assertion.
 */
export function normalizeRow(row: unknown): unknown {
  if (row === null || typeof row !== 'object') return row;
  const record = row as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(record, 'embedding')) return record;
  return { ...record, embedding: coerceEmbedding(record.embedding) };
}

/** Normalises a result set; see {@link normalizeRow}. */
export function normalizeRows<T>(rows: readonly unknown[]): T[] {
  return rows.map(normalizeRow) as T[];
}

/** Domain note without the vector, safe to serialise. */
export function toNote(row: NoteRow): Note {
  return {
    id: row.id,
    authorId: row.author_id,
    authorName: row.author_name,
    title: row.title,
    body: row.body,
    tags: normaliseTagList(row.tags),
    visibility: toVisibility(row.visibility),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

/** Domain note with its vector, for repository internals. */
export function toStoredNote(row: NoteRow): StoredNote {
  return {
    ...toNote(row),
    embedding: coerceEmbedding(row.embedding),
  };
}
