'use client';

/**
 * The feed: initial page, cursor paging, live events, and optimistic writes.
 *
 * The single hard invariant here is that an optimistic row and its server echo
 * are never both visible. Two mechanisms enforce it: optimistic rows are tracked
 * by id and reconciled in place, and ids created by this client are remembered so
 * the SSE echo for them is dropped rather than inserted a second time.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CreateNoteInput, Note, SearchHit } from '@/src/domain/types';
import {
  apiGet,
  apiSend,
  openEventStream,
  type ApiFailure,
  type ApiResult,
} from '../api-client';
import { createNoteResultSchema, emptySchema, paginatedNotesSchema } from '../schemas';

const PAGE_SIZE = 20;

export type LoadState = 'loading' | 'ready' | 'error';

export interface CreateOutcome {
  ok: boolean;
  note?: Note;
  related?: SearchHit[];
  error?: ApiFailure;
}

export interface UseNotesResult {
  notes: Note[];
  state: LoadState;
  error: ApiFailure | null;
  hasMore: boolean;
  loadingMore: boolean;
  submitting: boolean;
  submitError: ApiFailure | null;
  clearSubmitError: () => void;
  reload: () => void;
  loadMore: () => void;
  create: (input: CreateNoteInput) => Promise<CreateOutcome>;
  remove: (id: string) => Promise<ApiResult<null>>;
  pendingIds: ReadonlySet<string>;
}

interface UseNotesOptions {
  /** Display name stamped on the optimistic row before the server replies. */
  viewerName?: string;
}

let optimisticSeq = 0;

export function useNotes({ viewerName = '你' }: UseNotesOptions = {}): UseNotesResult {
  const [notes, setNotes] = useState<Note[]>([]);
  const [state, setState] = useState<LoadState>('loading');
  const [error, setError] = useState<ApiFailure | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<ApiFailure | null>(null);
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(new Set());

  const alive = useRef(true);
  const ownIds = useRef<Set<string>>(new Set());
  const cursorRef = useRef<string | null>(null);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const mergeNote = useCallback((incoming: Note) => {
    setNotes((current) => {
      const index = current.findIndex((note) => note.id === incoming.id);
      if (index === -1) return [incoming, ...current];
      const next = current.slice();
      next[index] = incoming;
      return next;
    });
  }, []);

  const load = useCallback(async (signal?: AbortSignal) => {
    const result = await apiGet(`/api/notes?limit=${PAGE_SIZE}`, paginatedNotesSchema, signal);
    if (!alive.current || signal?.aborted) return;
    if (!result.ok) {
      setError(result.error);
      setState('error');
      return;
    }
    setNotes(result.data.items);
    cursorRef.current = result.data.nextCursor;
    setCursor(result.data.nextCursor);
    setState('ready');
  }, []);

  useEffect(() => {
    // Written as a promise callback rather than an async effect: the compiler's
    // `set-state-in-effect` rule cannot tell an awaited fetch from a synchronous
    // assignment, and the callback form makes the asynchrony explicit anyway.
    const controller = new AbortController();
    let cancelled = false;
    apiGet(`/api/notes?limit=${PAGE_SIZE}`, paginatedNotesSchema, controller.signal).then(
      (result) => {
        if (cancelled || controller.signal.aborted) return;
        if (!result.ok) {
          setError(result.error);
          setState('error');
          return;
        }
        setNotes(result.data.items);
        cursorRef.current = result.data.nextCursor;
        setCursor(result.data.nextCursor);
        setState('ready');
      },
    );
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, []);

  // The stream is the source of truth for other people's writes; our own writes
  // are applied optimistically and reconciled from the POST response.
  useEffect(() => {
    return openEventStream((event) => {
      if (event.type === 'note.created') {
        if (ownIds.current.has(event.note.id)) {
          ownIds.current.delete(event.note.id);
          return;
        }
        mergeNote(event.note);
        return;
      }
      if (event.type === 'note.deleted') {
        setNotes((current) => current.filter((note) => note.id !== event.id));
      }
    });
  }, [mergeNote]);

  const reload = useCallback(() => {
    setState('loading');
    setError(null);
    void load();
  }, [load]);

  const loadMore = useCallback(async () => {
    const next = cursorRef.current;
    if (!next || loadingMore) return;
    setLoadingMore(true);
    const result = await apiGet(
      `/api/notes?limit=${PAGE_SIZE}&cursor=${encodeURIComponent(next)}`,
      paginatedNotesSchema,
    );
    if (!alive.current) return;
    setLoadingMore(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setNotes((current) => {
      const seen = new Set(current.map((note) => note.id));
      return [...current, ...result.data.items.filter((note) => !seen.has(note.id))];
    });
    cursorRef.current = result.data.nextCursor;
    setCursor(result.data.nextCursor);
  }, [loadingMore]);

  const create = useCallback(
    async (input: CreateNoteInput): Promise<CreateOutcome> => {
      const tempId = `optimistic-${(optimisticSeq += 1)}`;
      const now = new Date().toISOString();
      const optimistic: Note = {
        id: tempId,
        authorId: 'self',
        authorName: viewerName,
        title: input.title?.trim() ? input.title.trim() : null,
        body: input.body,
        tags: input.tags ?? [],
        visibility: input.visibility ?? 'public',
        createdAt: now,
        updatedAt: now,
      };

      setSubmitError(null);
      setSubmitting(true);
      setNotes((current) => [optimistic, ...current]);
      setPendingIds((current) => new Set(current).add(tempId));

      const result = await apiSend('/api/notes', 'POST', createNoteResultSchema, input);
      if (!alive.current) return { ok: false };

      setPendingIds((current) => {
        const next = new Set(current);
        next.delete(tempId);
        return next;
      });
      setSubmitting(false);

      if (!result.ok) {
        // Roll back completely: the row disappears and the error stays visible.
        setNotes((current) => current.filter((note) => note.id !== tempId));
        setSubmitError(result.error);
        return { ok: false, error: result.error };
      }

      ownIds.current.add(result.data.note.id);
      setNotes((current) =>
        current.map((note) => (note.id === tempId ? result.data.note : note)),
      );
      return { ok: true, note: result.data.note, related: result.data.related };
    },
    [viewerName],
  );

  const remove = useCallback(
    async (id: string): Promise<ApiResult<null>> => {
      // The row the user is looking at is exactly the one in this render's
      // `notes`, so it is captured here rather than inside a state updater
      // (updaters can run later, which would capture an already-filtered list).
      const index = notes.findIndex((note) => note.id === id);
      const removed = index >= 0 ? notes[index] : null;

      setPendingIds((current) => new Set(current).add(id));
      setNotes((current) => current.filter((note) => note.id !== id));

      const result = await apiSend(`/api/notes/${id}`, 'DELETE', emptySchema);

      if (!alive.current) return { ok: true, data: null };
      setPendingIds((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });

      if (!result.ok) {
        // Re-insert only this note, at its old position, so a concurrent SSE
        // insert elsewhere in the list is not rolled back with it.
        if (removed) {
          const restored = removed;
          const at = index;
          setNotes((current) => {
            if (current.some((note) => note.id === id)) return current;
            const next = current.slice();
            next.splice(Math.min(at, next.length), 0, restored);
            return next;
          });
        }
        return result;
      }
      return { ok: true, data: null };
    },
    [notes],
  );

  const clearSubmitError = useCallback(() => setSubmitError(null), []);

  return {
    notes,
    state,
    error,
    hasMore: cursor !== null,
    loadingMore,
    submitting,
    submitError,
    clearSubmitError,
    reload,
    loadMore,
    create,
    remove,
    pendingIds,
  };
}

