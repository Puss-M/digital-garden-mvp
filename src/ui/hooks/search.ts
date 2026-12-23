'use client';

/**
 * Debounced, cancellable, order-insensitive search.
 *
 * Three separate defences keep stale results off screen: the debounce avoids
 * firing per keystroke, the AbortController cancels the superseded request, and
 * every response is checked against the newest request id before it is allowed to
 * touch state. The exposed `state` is *derived* from whether the current query has
 * settled, so a changed query shows loading instead of the previous answers.
 */
import { useEffect, useRef, useState } from 'react';
import type { RetrievalMode, SearchHit } from '@/src/domain/types';
import { apiGet, type ApiFailure } from '../api-client';
import { searchResponseSchema } from '../schemas';
import type { LoadState } from './notes';

const SEARCH_DEBOUNCE_MS = 300;

export interface UseSearchResult {
  hits: SearchHit[];
  state: LoadState | 'idle';
  error: ApiFailure | null;
  usedQuery: string;
}

export function useSearch(query: string, mode: RetrievalMode, diversify: boolean): UseSearchResult {
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [settled, setSettled] = useState<string>('');
  const [error, setError] = useState<ApiFailure | null>(null);
  const [pending, setPending] = useState(false);
  const requestId = useRef(0);
  const trimmed = query.trim();

  useEffect(() => {
    if (!trimmed) {
      requestId.current += 1;
      return;
    }

    const id = (requestId.current += 1);
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setPending(true);
      const params = new URLSearchParams({
        q: trimmed,
        mode,
        limit: '20',
        diversify: String(diversify),
      });
      void apiGet(`/api/search?${params.toString()}`, searchResponseSchema, controller.signal).then(
        (result) => {
          // Ignore anything that is not the newest request.
          if (id !== requestId.current || controller.signal.aborted) return;
          setPending(false);
          if (!result.ok) {
            if (result.error.requestId === 'abort') return;
            setError(result.error);
            setSettled(trimmed);
            return;
          }
          setError(null);
          setHits(result.data.hits);
          setSettled(trimmed);
        },
      );
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [trimmed, mode, diversify]);

  if (!trimmed) {
    return { hits: [], state: 'idle', error: null, usedQuery: '' };
  }
  // A changed query that has not answered yet reads as loading, so stale results
  // are never presented as if they belonged to the new query.
  const stale = trimmed !== settled;
  const state: LoadState = error && !stale ? 'error' : stale || pending ? 'loading' : 'ready';
  return { hits, state, error: stale ? null : error, usedQuery: settled || trimmed };
}

