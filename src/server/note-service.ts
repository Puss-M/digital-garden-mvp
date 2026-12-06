/**
 * Note application service.
 *
 * The only place that knows a note has two representations — text (what the
 * user wrote) and a vector (what retrieval sees) — and that they can disagree.
 * Centralising create/list/remove/search here means the routes stay a thin
 * mapping from HTTP to these calls, and visibility rules are enforced in one
 * place rather than duplicated per endpoint.
 */
import type {
  CreateNoteInput,
  CreateNoteResult,
  ListNotesQuery,
  Note,
  Paginated,
  SearchHit,
  SearchRequest,
  User,
} from '../domain/types';
import type { NoteRepository, VectorIndex, KeywordIndex } from '../domain/ports';
import type { EmbeddingProvider } from '../domain/embedding';
import { EmbeddingError } from '../domain/embedding';
import type { Retriever } from '../retrieval/hybrid';
import { RetrievalError } from '../retrieval/hybrid';
import { badRequest, forbidden, notFound } from '../lib/errors';
import { logger } from '../lib/logger';
import { getEventBus } from '../lib/event-bus';

export interface NoteServiceDeps {
  notes: NoteRepository;
  retriever: Retriever;
  embed: EmbeddingProvider;
  vectors: VectorIndex;
  keywords: KeywordIndex;
}

const RELATED_LIMIT = 3;

/**
 * Embedding input is `title + body`, not body alone: the title is the densest
 * summary the author provides, and embedding it with the body is what makes a
 * short note findable by its headline.
 */
function embeddingText(input: CreateNoteInput): string {
  const title = input.title?.trim();
  return title ? `${title}\n\n${input.body}` : input.body;
}

/** Domain notes never carry embeddings; this is the one conversion point. */
function toNote(stored: { embedding: Float32Array | null } & Note): Note {
  // Strip `embedding` structurally rather than by delete: the object we return
  // is then guaranteed not to reference the vector, so it cannot leak through
  // `JSON.stringify` even if a caller spreads it into a response.
  const { embedding: _embedding, ...note } = stored;
  return note;
}

export function createNoteService(deps: NoteServiceDeps) {
  return {
    /**
     * Create a note, then surface up to three nearby existing notes.
     *
     * Failure policy: if embedding fails, the note is still persisted, with a
     * NULL embedding. Losing the user's writing because a model endpoint had a
     * bad minute is the worse failure, and a NULL embedding is recoverable by a
     * later backfill. The contract has no field to report this, so we do not
     * invent one: we log a warning, increment the failure metric in the
     * provider, and return an empty `related` array. A client therefore sees a
     * successful create with no neighbours — which is indistinguishable from
     * "no related notes", and is the honest thing to show when we do not know.
     */
    async create(input: CreateNoteInput, user: User): Promise<CreateNoteResult> {
      const text = embeddingText(input);

      let embedding: Float32Array | null = null;
      try {
        embedding = await deps.embed.embed(text);
      } catch (err) {
        if (!(err instanceof EmbeddingError)) throw err;
        logger.warn(
          { userId: user.id, provider: deps.embed.id, reason: err.message },
          'embedding failed; persisting note without a vector',
        );
      }

      const stored = await deps.notes.create({
        authorId: user.id,
        authorName: user.displayName,
        title: input.title?.trim() ?? null,
        body: input.body,
        tags: input.tags ?? [],
        visibility: input.visibility ?? 'public',
        embedding,
      });

      const note = toNote(stored);
      getEventBus().publish({
        type: 'note.created',
        payload: { id: note.id, title: note.title, visibility: note.visibility },
      });

      // A note with no vector cannot be the anchor of a vector search, and a
      // hybrid query would still work lexically — but "related to nothing by
      // meaning" is a weaker claim than "no related notes", so we skip it.
      if (!embedding) return { note, related: [] };

      const related = await this.relatedFor(note, user);
      return { note, related };
    },

    /** Related notes: hybrid search seeded from the note's own text. */
    async relatedFor(note: Note, viewer: User): Promise<SearchHit[]> {
      try {
        const hits = await deps.retriever.search({
          query: note.title ? `${note.title} ${note.body}` : note.body,
          limit: RELATED_LIMIT + 1, // +1 so we can drop the note itself
          mode: 'hybrid',
          diversify: false,
          viewerId: viewer.id,
        });
        return hits.filter((hit) => hit.note.id !== note.id).slice(0, RELATED_LIMIT);
      } catch (err) {
        // Related notes are an enhancement; a retrieval error must not fail a
        // create that has already committed.
        if (err instanceof RetrievalError) {
          logger.warn({ noteId: note.id, reason: err.code }, 'related search rejected');
          return [];
        }
        logger.warn({ noteId: note.id, err: err instanceof Error ? err.message : String(err) }, 'related search failed');
        return [];
      }
    },

    async list(query: ListNotesQuery, viewer: User | null): Promise<Paginated<Note>> {
      return deps.notes.list({
        ...query,
        // includePrivate only has meaning for the authenticated viewer, and the
        // repository scopes private rows to viewerId. Passing the viewer here
        // is what makes "my private notes" visible and everyone else's not.
        includePrivate: Boolean(query.includePrivate && viewer),
        viewerId: viewer?.id,
      });
    },

    /** Returns the note or throws not_found / forbidden. */
    async getForViewer(id: string, viewer: User | null): Promise<Note> {
      const stored = await deps.notes.findById(id);
      if (!stored) throw notFound('Note not found.');
      if (stored.visibility === 'private' && stored.authorId !== viewer?.id) {
        // Deliberately 404-shaped from the caller's perspective? No: the note
        // exists, so 403 is the truthful answer and does not leak existence
        // beyond what an id-guess could already infer.
        throw forbidden('This note is private.');
      }
      return toNote(stored);
    },

    async remove(id: string, viewer: User): Promise<void> {
      const stored = await deps.notes.findById(id);
      if (!stored) throw notFound('Note not found.');
      if (stored.authorId !== viewer.id) throw forbidden('Only the author can delete this note.');

      const deleted = await deps.notes.delete(id, viewer.id);
      if (!deleted) throw notFound('Note not found.');
      getEventBus().publish({ type: 'note.deleted', payload: { id } });
    },

    async search(request: SearchRequest): Promise<SearchHit[]> {
      try {
        return await deps.retriever.search(request);
      } catch (err) {
        if (err instanceof RetrievalError) throw badRequest(err.message);
        throw err;
      }
    },

    /** Visible-note count for the metrics gauge; scoped to the viewer like any read. */
    async countVisible(viewerId?: string): Promise<number> {
      return deps.notes.countVisible(viewerId);
    },
  };
}

export type NoteService = ReturnType<typeof createNoteService>;

export function toNoteDto(stored: { embedding: Float32Array | null } & Note): Note {
  return toNote(stored);
}
