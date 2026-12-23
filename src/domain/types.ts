/**
 * Domain types — the single source of truth for the whole application.
 *
 * Everything that crosses a boundary (HTTP, DB, worker, tests) is described
 * here, so a change in one module cannot silently drift from another.
 * Anything not exported from this file is an implementation detail.
 */

export const EMBEDDING_DIM = 1024;
export const EMBEDDING_MODEL = 'BAAI/bge-m3';

/** A note in the garden. `body` is the canonical text used for embedding. */
export interface Note {
  id: string;
  authorId: string;
  authorName: string;
  title: string | null;
  body: string;
  tags: string[];
  visibility: Visibility;
  createdAt: string; // ISO-8601
  updatedAt: string; // ISO-8601
}

export type Visibility = 'public' | 'private';

/** Note plus a transient 2-D projection, produced by the layout engine. */
export interface ProjectedNote extends Note {
  x: number;
  y: number;
  cluster: number;
}

/** A weighted edge between semantically related notes. */
export interface NoteEdge {
  sourceId: string;
  targetId: string;
  /** Cosine similarity in [0, 1] (1 = identical direction). */
  weight: number;
}

export interface GraphPayload {
  notes: ProjectedNote[];
  edges: NoteEdge[];
  /** Server-side layout metadata so the client can reproduce the projection. */
  layout: LayoutInfo;
}

export interface LayoutInfo {
  /** Number of notes that participated in the projection. */
  count: number;
  /** UMAP parameters actually used. */
  nNeighbors: number;
  minDist: number;
  /** Seed used for deterministic layouts. */
  seed: number;
  generatedAt: string;
  /**
   * True when the faithful projection was unavailable (too few points, or the
   * optimiser produced a degenerate result) and a linear projection was used
   * instead. Surfaced so the UI can say so rather than presenting a degraded
   * picture as if it were exact.
   */
  degraded: boolean;
  /** True when the garden exceeded the projection cap and was downsampled. */
  truncated: boolean;
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

export interface User {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
}

export interface Session {
  id: string;
  userId: string;
  expiresAt: string;
}

// ---------------------------------------------------------------------------
// Retrieval
// ---------------------------------------------------------------------------

export type RetrievalMode = 'hybrid' | 'vector' | 'keyword';

export interface SearchHit {
  note: Note;
  /** Final fused score in [0, 1]. */
  score: number;
  /** Per-signal breakdown, for explainability and evals. */
  signals: {
    vectorRank?: number;
    vectorScore?: number;
    keywordRank?: number;
    keywordScore?: number;
    fusedScore: number;
    mmrPenalty?: number;
  };
  /** Human-readable "why this matched", e.g. "shares tags: pgvector". */
  reason: string;
}

export interface SearchRequest {
  query: string;
  limit: number;
  mode: RetrievalMode;
  /** Diversify results with MMR. */
  diversify: boolean;
  /** Restrict to a single author (used for "only my notes"). */
  authorId?: string;
  /** Include notes with `visibility = 'private'` owned by this user. */
  viewerId?: string;
}

// ---------------------------------------------------------------------------
// API DTOs (request/response bodies). Validated with zod at the edge.
// ---------------------------------------------------------------------------

export interface CreateNoteInput {
  title?: string;
  body: string;
  tags?: string[];
  visibility?: Visibility;
}

export interface CreateNoteResult {
  note: Note;
  /** Notes that look semantically adjacent to the new one. */
  related: SearchHit[];
}

export interface ListNotesQuery {
  limit: number;
  cursor?: string;
  q?: string;
  tag?: string;
  includePrivate?: boolean;
}

export interface Paginated<T> {
  items: T[];
  nextCursor: string | null;
}

export interface ApiError {
  error: {
    code: ApiErrorCode;
    message: string;
    /** Field-level detail for validation failures. */
    details?: { path: string; message: string }[];
    requestId: string;
  };
}

export type ApiErrorCode =
  | 'bad_request'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'rate_limited'
  | 'unavailable'
  | 'internal';

export interface HealthReport {
  status: 'ok' | 'degraded';
  version: string;
  uptimeSeconds: number;
  checks: { name: string; ok: boolean; detail?: string; latencyMs?: number }[];
}
