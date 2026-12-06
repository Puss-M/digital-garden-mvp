/**
 * Ports (interfaces) for the data layer.
 *
 * The application depends on these ports, never on a concrete driver. That is
 * what lets the same SQL run against managed Postgres in production and an
 * embedded WASM Postgres in tests, and what makes the retrieval core testable
 * without a network or a database at all.
 */
import type {
  GraphPayload,
  Note,
  Paginated,
  ListNotesQuery,
  Visibility,
} from '../domain/types';

/** A row as stored: note + its vector. Vectors stay out of domain types so
 *  that a search result can never accidentally leak embeddings into JSON. */
export interface StoredNote extends Note {
  embedding: Float32Array | null;
}

export interface SqlResult<T> {
  rows: T[];
  rowCount: number;
}

export interface SqlClient {
  /** Run a parameterized statement. `$1..$n` placeholders in both dialects. */
  query<T = Record<string, unknown>>(
    text: string,
    params?: readonly unknown[],
  ): Promise<SqlResult<T>>;
  /** Execute a script (migrations, fixtures). No parameters. */
  exec(text: string): Promise<void>;
  /** Run inside a transaction; rolls back if `fn` throws. */
  transaction<T>(fn: (tx: SqlClient) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export interface NoteRepository {
  create(input: {
    authorId: string;
    authorName: string;
    title: string | null;
    body: string;
    tags: string[];
    visibility: Visibility;
    embedding: Float32Array | null;
  }): Promise<StoredNote>;

  findById(id: string): Promise<StoredNote | null>;

  /** Cursor paginated feed. Cursor is an opaque base64 `(createdAt,id)` pair. */
  list(query: ListNotesQuery & { viewerId?: string }): Promise<Paginated<Note>>;

  delete(id: string, authorId: string): Promise<boolean>;

  /** All notes eligible for graph projection for this viewer. */
  listForGraph(viewerId?: string, limit?: number): Promise<StoredNote[]>;

  countVisible(viewerId?: string): Promise<number>;
}

export interface VectorIndex {
  /** ANN / exact search; returns notes ordered by ascending cosine distance. */
  nearest(
    embedding: Float32Array,
    opts: { limit: number; viewerId?: string; authorId?: string },
  ): Promise<{ note: StoredNote; distance: number }[]>;
}

export interface KeywordIndex {
  search(
    query: string,
    opts: { limit: number; viewerId?: string; authorId?: string },
  ): Promise<{ note: StoredNote; score: number }[]>;
}

export interface GraphRepository {
  /** Build edges between notes whose cosine similarity clears `threshold`. */
  edges(
    notes: StoredNote[],
    opts: { threshold: number; maxNeighbors: number },
  ): Promise<{ sourceId: string; targetId: string; weight: number }[]>;
  /**
   * Persist a computed layout so subsequent loads are instant.
   *
   * `viewerKey` is passed per call rather than bound at construction: a single
   * repository instance is shared by anonymous and signed-in requests, and
   * binding the key at construction silently wrote every viewer's private graph
   * into the same cache row.
   */
  saveLayout(viewerKey: string, payload: GraphPayload): Promise<void>;
  loadLayout(viewerKey: string): Promise<GraphPayload | null>;
}
