'use client';

/**
 * The cookie session.
 *
 * There is no client-side token: the browser holds an httpOnly cookie and this
 * hook only asks the server who it is. `anonymous` and `error` are distinct states
 * because "you are signed out" and "we could not ask" require different UI.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { User } from '@/src/domain/types';
import { apiGet, apiSend, type ApiFailure } from '../api-client';
import { emptySchema, sessionResponseSchema } from '../schemas';

export type SessionState = 'loading' | 'authenticated' | 'anonymous' | 'error';

export interface UseSessionResult {
  user: User | null;
  state: SessionState;
  error: ApiFailure | null;
  login: (email: string, password: string) => Promise<ApiFailure | null>;
  register: (
    email: string,
    password: string,
    displayName: string,
  ) => Promise<ApiFailure | null>;
  logout: () => Promise<void>;
}

export function useSession(): UseSessionResult {
  const [user, setUser] = useState<User | null>(null);
  const [state, setState] = useState<SessionState>('loading');
  const [error, setError] = useState<ApiFailure | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    const controller = new AbortController();
    void apiGet('/api/auth/me', sessionResponseSchema, controller.signal).then((result) => {
      if (!alive.current || controller.signal.aborted) return;
      if (result.ok) {
        setUser(result.data.user);
        setState('authenticated');
        return;
      }
      if (result.error.code === 'unauthorized') {
        setUser(null);
        setState('anonymous');
        return;
      }
      if (result.error.requestId === 'abort') return;
      setError(result.error);
      setState('error');
    });
    return () => {
      alive.current = false;
      controller.abort();
    };
  }, []);

  const authenticate = useCallback(
    async (path: string, body: Record<string, unknown>): Promise<ApiFailure | null> => {
      const result = await apiSend(path, 'POST', sessionResponseSchema, body);
      if (!alive.current) return null;
      if (!result.ok) {
        setError(result.error);
        return result.error;
      }
      setUser(result.data.user);
      setState('authenticated');
      setError(null);
      return null;
    },
    [],
  );

  const login = useCallback(
    (email: string, password: string) => authenticate('/api/auth/login', { email, password }),
    [authenticate],
  );

  const register = useCallback(
    (email: string, password: string, displayName: string) =>
      authenticate('/api/auth/register', { email, password, displayName }),
    [authenticate],
  );

  const logout = useCallback(async () => {
    await apiSend('/api/auth/logout', 'POST', emptySchema);
    if (!alive.current) return;
    setUser(null);
    setState('anonymous');
  }, []);

  return { user, state, error, login, register, logout };
}
