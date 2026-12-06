/**
 * Reusable SQL fragments.
 *
 * The visibility predicate lives here and nowhere else on purpose: a query
 * that forgets it leaks private notes, and this is the one place it can be
 * fixed or audited. Every repository must compose its WHERE clause through
 * {@link scopePredicate}.
 *
 * Only identifiers we control (column names and aliases defined in this file)
 * are ever concatenated into SQL; every value is a bound placeholder.
 */

/** Collects bound values and hands back positional placeholders. */
export class ParamList {
  private readonly values: unknown[] = [];

  /** Bind a value and return its `$n` placeholder. */
  add(value: unknown): string {
    this.values.push(value);
    return `$${this.values.length}`;
  }

  get params(): readonly unknown[] {
    return this.values;
  }
}

export interface ScopeOptions {
  /** When set, the viewer may also see their own private notes. */
  viewerId?: string;
  /** Restrict to a single author. */
  authorId?: string;
  /**
   * When explicitly false, private notes are excluded even for their author
   * (a "public preview" feed). Undefined keeps the base rule, where a viewer
   * always sees their own private notes.
   */
  includePrivate?: boolean;
}

/**
 * `notes` columns joined with the author display name. Two variants so a feed
 * query does not pay for transferring embeddings.
 */
export const NOTE_COLUMNS = [
  'n.id',
  'n.author_id',
  'u.display_name as author_name',
  'n.title',
  'n.body',
  'n.tags',
  'n.visibility',
  'n.created_at',
  'n.updated_at',
].join(', ');

export const STORED_NOTE_COLUMNS = `${NOTE_COLUMNS}, n.embedding`;

/**
 * Microsecond-precise cursor timestamp. `Date` only carries milliseconds, so
 * deriving the cursor from `created_at` in JS would collide for notes written
 * in the same millisecond and break keyset pagination. Formatting in SQL keeps
 * the cursor exactly equal to the stored value.
 */
export const CURSOR_TS_EXPR =
  `to_char(n.created_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_ts`;

/**
 * The visibility rule: public notes, plus private notes owned by the viewer
 * when the caller asked for them. A private note can never be returned to a
 * viewer who is not its author, regardless of `includePrivate`.
 */
export function visibilityPredicate(p: ParamList, scope: ScopeOptions): string {
  const includePrivate = scope.includePrivate ?? true;
  if (!scope.viewerId || !includePrivate) {
    return `n.visibility = 'public'`;
  }
  const viewer = p.add(scope.viewerId);
  return `(n.visibility = 'public' or n.author_id = ${viewer})`;
}

/** Visibility plus optional author filter, always in that order. */
export function scopePredicate(p: ParamList, scope: ScopeOptions): string {
  const parts = [visibilityPredicate(p, scope)];
  if (scope.authorId) {
    parts.push(`n.author_id = ${p.add(scope.authorId)}`);
  }
  return parts.join(' and ');
}

/**
 * Encodes a list of values as a Postgres array literal. Values are never
 * interpolated as SQL text; the literal is bound as a parameter and cast by the
 * query (`$n::text[]`). Quoting is required because a tag may contain a comma,
 * brace or quote.
 */
export function toTextArrayLiteral(values: readonly string[]): string {
  const encoded = values.map(
    (value) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`,
  );
  return `{${encoded.join(',')}}`;
}

/** Clamp a caller-supplied limit to something the database should serve. */
export function clampLimit(limit: number, max = 100): number {
  if (!Number.isFinite(limit)) return Math.min(20, max);
  return Math.min(Math.max(Math.trunc(limit), 1), max);
}
