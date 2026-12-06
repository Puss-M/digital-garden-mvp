/**
 * The only place the UI talks to the network.
 *
 * HTTP failures are values, not exceptions: callers get a discriminated result
 * and decide what to render, which is what keeps every async path from being
 * silently swallowed by a `catch {}`. A transport failure (offline, DNS, aborted
 * socket) is normalised to `code: 'unavailable'` for the same reason — the UI
 * still needs something to show.
 */
import type { ZodType } from 'zod';
import type { ApiError, Note } from '@/src/domain/types';
import {
  apiErrorSchema,
  noteCreatedEventSchema,
  noteDeletedEventSchema,
  noteSchema,
} from './schemas';

export type ApiFailure = ApiError['error'];
export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: ApiFailure };

const CSRF_COOKIE = 'dg_csrf';
const CSRF_HEADER = 'x-csrf-token';

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const entry = document.cookie
    .split('; ')
    .find((part) => part.startsWith(`${name}=`));
  return entry ? decodeURIComponent(entry.slice(name.length + 1)) : null;
}

function internalError(message: string): ApiFailure {
  return { code: 'internal', message, requestId: 'client' };
}

/**
 * A single in-flight bootstrap request, shared by concurrent callers.
 *
 * A first-time visitor has no `dg_csrf` cookie, so `readCookie` returns null and
 * every mutating request would go out without the header — a guaranteed 403.
 * Fetch the token once (GET /api/auth/csrf sets the cookie) and reuse the same
 * promise while it is in flight so ten parallel requests cause one round trip.
 */
let csrfBootstrap: Promise<string | null> | null = null;

async function ensureCsrfToken(): Promise<string | null> {
  const existing = readCookie(CSRF_COOKIE);
  if (existing) return existing;
  if (typeof document === 'undefined') return null;

  csrfBootstrap ??= (async () => {
    try {
      const res = await fetch('/api/auth/csrf', {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!res.ok) return null;
      // The cookie is authoritative (it is what the server compares against),
      // but the body value is the fallback if a cookie policy blocks it.
      const body = (await res.json()) as { csrfToken?: string };
      return readCookie(CSRF_COOKIE) ?? body.csrfToken ?? null;
    } catch {
      return null;
    } finally {
      // Allow a retry on the next call if this attempt failed.
      csrfBootstrap = null;
    }
  })();

  return csrfBootstrap;
}

/** Turn any non-conforming body into an error the UI can render. */
function toFailure(body: unknown, status: number): ApiFailure {
  const parsed = apiErrorSchema.safeParse(body);
  if (parsed.success) return parsed.data.error;
  return {
    code: status === 401 ? 'unauthorized' : status >= 500 ? 'internal' : 'bad_request',
    message: `请求失败（HTTP ${status}）`,
    requestId: 'client',
  };
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/**
 * Decode a success body. A schema failure is *our* bug or a contract drift; it
 * must not masquerade as a network error, so it is reported as `internal`.
 */
function decode<T>(schema: ZodType<T>, payload: unknown): ApiResult<T> {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    return { ok: false, error: internalError('服务端返回了无法识别的数据') };
  }
  return { ok: true, data: parsed.data };
}

interface RequestOptions<T> {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  schema: ZodType<T>;
  body?: unknown;
  signal?: AbortSignal;
}

async function request<T>(path: string, options: RequestOptions<T>): Promise<ApiResult<T>> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  const init: RequestInit = {
    method: options.method,
    credentials: 'same-origin',
    headers,
    signal: options.signal,
    cache: 'no-store',
  };

  if (options.body !== undefined && options.method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(options.body);
    const token = (await ensureCsrfToken()) ?? null;
    if (token) headers[CSRF_HEADER] = token;
  }

  let response: Response;
  try {
    response = await fetch(path, init);
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') {
      return {
        ok: false,
        error: { code: 'unavailable', message: '请求已取消', requestId: 'abort' },
      };
    }
    return {
      ok: false,
      error: {
        code: 'unavailable',
        message: '网络连接不可用，请稍后重试',
        requestId: 'network',
      },
    };
  }

  const payload = await readJson(response);
  if (!response.ok) return { ok: false, error: toFailure(payload, response.status) };
  return decode(options.schema, payload);
}

export function apiGet<T>(path: string, schema: ZodType<T>, signal?: AbortSignal) {
  return request<T>(path, { method: 'GET', schema, signal });
}

export function apiSend<T>(
  path: string,
  method: 'POST' | 'PATCH' | 'DELETE',
  schema: ZodType<T>,
  body?: unknown,
) {
  return request<T>(path, { method, schema, body });
}

// ---------------------------------------------------------------------------
// Server-sent events
// ---------------------------------------------------------------------------

export type GardenEvent =
  | { type: 'open' }
  | { type: 'note.created'; note: Note }
  | { type: 'note.deleted'; id: string };

const MAX_BACKOFF_MS = 15_000;

/**
 * Subscribe to `/api/events` with reconnect.
 *
 * The browser's own auto-reconnect gives up after a hard failure and never
 * reports *why*, so we close and reopen manually with exponential backoff and
 * jitter. `close()` is idempotent and cancels any pending retry, which is what
 * makes it safe to call from an effect cleanup.
 */
export function openEventStream(
  onEvent: (event: GardenEvent) => void,
  path = '/api/events',
): () => void {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') {
    return () => {};
  }

  let closed = false;
  let attempt = 0;
  let timer: number | null = null;
  let source: EventSource | null = null;

  const connect = () => {
    if (closed) return;
    source = new EventSource(path, { withCredentials: true });

    source.addEventListener('open', () => {
      attempt = 0;
      onEvent({ type: 'open' });
    });

    source.addEventListener('note.created', (event) => {
      const parsed = noteCreatedEventSchema.safeParse(parseData(event));
      if (!parsed.success) return;
      const note = 'note' in parsed.data ? parsed.data.note : parsed.data;
      onEvent({ type: 'note.created', note });
    });

    source.addEventListener('note.deleted', (event) => {
      const parsed = noteDeletedEventSchema.safeParse(parseData(event));
      if (!parsed.success) return;
      const value = parsed.data;
      const id = typeof value === 'string' ? value : 'id' in value ? value.id : value.noteId;
      onEvent({ type: 'note.deleted', id });
    });

    source.addEventListener('error', () => {
      source?.close();
      source = null;
      if (closed) return;
      const delay = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** attempt);
      attempt += 1;
      timer = window.setTimeout(connect, delay + Math.random() * 250);
    });
  };

  connect();

  return () => {
    closed = true;
    if (timer !== null) window.clearTimeout(timer);
    source?.close();
    source = null;
  };
}

/** Custom SSE event names are not in the DOM `EventSourceEventMap`, so the
 *  listener receives a plain `Event`; the payload is on `data` at runtime. */
function parseData(event: Event): unknown {
  const data = 'data' in event ? event.data : undefined;
  if (typeof data !== 'string') return undefined;
  try {
    return JSON.parse(data) as unknown;
  } catch {
    return undefined;
  }
}

/** Re-parsed so a note echoed by SSE is the same shape the feed already holds. */
export function parseNote(value: unknown): Note | null {
  const parsed = noteSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
