'use client';

/**
 * `/graph` — the semantic map.
 *
 * Data flow: fetch payload → show loading / empty / error → hand the payload to
 * the canvas. The page owns selection, the focus target, and the WebGL-vs-fallback
 * decision, so `GraphCanvas` can stay a pure rendering surface.
 *
 * Scale notes:
 * - no layout math happens here (coordinates arrive projected);
 * - hovering only flips reducer state, which Sigma refreshes incrementally;
 * - at rest the graph is static unless the user asks for motion.
 */
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { GraphPayload, ProjectedNote } from '@/src/domain/types';
import { apiGet, type ApiFailure } from '../api-client';
import { graphPayloadSchema } from '../schemas';
import { AppHeader } from '../AppHeader';
import { useSession } from '../hooks';
import { ErrorBanner, EmptyState, Skeleton } from '../feedback';
import { GraphLegend } from './GraphLegend';
import { GraphSearch } from './GraphSearch';
import { GraphSidePanel } from './GraphSidePanel';
import { paletteFor, type Scheme } from './palette';
import { button, type as t } from '../theme';

/**
 * GraphCanvas imports `sigma`, which reads the browser global
 * `WebGL2RenderingContext` at module-evaluation time. `'use client'` does not
 * stop Next from evaluating a client module's import graph during prerender, so
 * a static import makes `/graph` fail to build. A dynamic import with
 * `ssr: false` is the correct boundary: the module is never loaded on the
 * server at all. A `typeof window` guard inside sigma's own import would be a
 * patch on a third-party package; the boundary belongs here.
 */
const GraphCanvas = dynamic(() => import('./GraphCanvas').then((m) => m.GraphCanvas), {
  ssr: false,
  loading: () => <Skeleton className="h-[28rem] w-full" />,
});

type Status = 'loading' | 'ready' | 'error' | 'empty';

const MIN_NODES = 3;

export function GraphView() {
  const session = useSession();
  const [payload, setPayload] = useState<GraphPayload | null>(null);
  const [status, setStatus] = useState<Status>('loading');
  const [error, setError] = useState<ApiFailure | null>(null);
  const [webglAvailable, setWebglAvailable] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [stats, setStats] = useState({ nodes: 0, edges: 0 });
  const scheme = useScheme();
  const reduceMotion = usePrefersReducedMotion();
  const palette = useMemo(() => paletteFor(scheme), [scheme]);

  const load = useCallback(async () => {
    const result = await apiGet('/api/graph', graphPayloadSchema);
    if (!result.ok) {
      setError(result.error);
      setStatus('error');
      return;
    }
    setPayload(result.data);
    setStatus(result.data.notes.length < MIN_NODES ? 'empty' : 'ready');
  }, []);

  useEffect(() => {
    // Same promise-callback shape as the feed: the projection is expensive, so
    // the request is issued once and its state settles asynchronously.
    let cancelled = false;
    apiGet('/api/graph', graphPayloadSchema).then((result) => {
      if (cancelled) return;
      if (!result.ok) {
        setError(result.error);
        setStatus('error');
        return;
      }
      setPayload(result.data);
      setStatus(result.data.notes.length < MIN_NODES ? 'empty' : 'ready');
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const notes = useMemo(() => payload?.notes ?? [], [payload]);
  const selected = useMemo(
    () => notes.find((note) => note.id === selectedId) ?? null,
    [notes, selectedId],
  );

  const neighbourCount = useMemo(() => {
    if (!payload || !selectedId) return 0;
    return payload.edges.filter(
      (edge) => edge.sourceId === selectedId || edge.targetId === selectedId,
    ).length;
  }, [payload, selectedId]);

  const handleSelect = useCallback((id: string | null) => setSelectedId(id), []);
  const handleUnavailable = useCallback(() => setWebglAvailable(false), []);
  const handleReady = useCallback((next: { nodes: number; edges: number }) => setStats(next), []);

  return (
    <div className="flex min-h-dvh flex-col bg-canvas">
      <AppHeader
        user={session.user}
        sessionState={session.state}
        onLogout={() => {
          void session.logout();
        }}
      />

      <main id="main" className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 px-4 py-6 sm:px-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-ink">知识图谱</h1>
            <p id="graph-help" className={`mt-1 ${t.small} text-ink-muted`}>
              节点是笔记，连线的粗细代表语义相近程度。悬停高亮邻居，点击查看全文。
            </p>
          </div>
          <div className="w-full max-w-xs">
            <GraphSearch notes={notes} onFocus={setFocusId} />
          </div>
        </div>

        {status === 'loading' ? <GraphSkeleton /> : null}

        {status === 'error' && error ? (
          <ErrorBanner
            message={error.message}
            hint="图谱需要服务端完成一次投影。确认服务在线后重试。"
            onRetry={() => {
              setStatus('loading');
              setError(null);
              void load();
            }}
          />
        ) : null}

        {status === 'empty' ? (
          <EmptyState
            title="还没有足够的笔记来绘制图谱"
            description={`至少需要 ${MIN_NODES} 条笔记才能看出群组与连接。${
              notes.length === 0 ? '先去写下几条想法吧。' : `目前只有 ${notes.length} 条，再写几条即可。`
            }`}
            action={
              <Link href="/" className={button.primary}>
                去信息流写笔记
              </Link>
            }
          />
        ) : null}

        {status === 'ready' && payload ? (
          <>
            <GraphLegend
              notes={notes}
              palette={palette}
              nodes={stats.nodes}
              edges={stats.edges}
              layout={payload.layout}
            />
            <div className="grid min-h-[32rem] flex-1 gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
              <div className="relative min-h-[28rem] overflow-hidden rounded-xl border border-line bg-surface">
                {webglAvailable ? (
                  <GraphCanvas
                    payload={payload}
                    palette={palette}
                    reduceMotion={reduceMotion}
                    focusId={focusId}
                    selectedId={selectedId}
                    onSelect={handleSelect}
                    onUnavailable={handleUnavailable}
                    onReady={handleReady}
                  />
                ) : (
                  <WebGLFallback notes={notes} onSelect={handleSelect} />
                )}
              </div>
              <div className="min-h-0">
                <GraphSidePanel
                  note={selected}
                  neighbourCount={neighbourCount}
                  onClose={() => setSelectedId(null)}
                  onFocus={setFocusId}
                />
              </div>
            </div>
          </>
        ) : null}
      </main>
    </div>
  );
}

function GraphSkeleton() {
  return (
    <div role="status" aria-label="正在加载图谱" className="flex flex-col gap-4">
      <Skeleton className="h-12 w-full" />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Skeleton className="h-[28rem] w-full" />
        <Skeleton className="hidden h-[28rem] w-full lg:block" />
      </div>
      <span className="sr-only">正在加载图谱…</span>
    </div>
  );
}

/**
 * No WebGL2 means sigma cannot draw. Rather than an empty box, offer the notes as
 * a plain, keyboard-navigable list — the information is still there, just not
 * spatially arranged.
 */
function WebGLFallback({
  notes,
  onSelect,
}: {
  notes: ProjectedNote[];
  onSelect: (id: string) => void;
}) {
  return (
    <div className="flex h-full flex-col p-5">
      <p className={t.subtitle}>当前浏览器无法使用 WebGL 渲染</p>
      <p className={`mt-1 ${t.small} text-ink-muted`}>
        图谱视图需要 WebGL 2。你仍然可以从下面的列表查看每条笔记。
      </p>
      <ul className="mt-4 min-h-0 flex-1 overflow-y-auto">
        {notes.map((note) => (
          <li key={note.id}>
            <button
              type="button"
              onClick={() => onSelect(note.id)}
              className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-[0.8125rem] text-ink-muted hover:bg-surface-muted hover:text-ink"
            >
              <span className="truncate">{note.title ?? note.body.slice(0, 50)}</span>
              <span className="shrink-0 font-mono text-[0.6875rem] text-ink-subtle">
                簇 {note.cluster}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

// Hooks that read the OS settings the design system is built around.

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener('change', update);
    return () => list.removeEventListener('change', update);
  }, [query]);
  return matches;
}

function usePrefersReducedMotion(): boolean {
  return useMediaQuery('(prefers-reduced-motion: reduce)');
}

function useScheme(): Scheme {
  return useMediaQuery('(prefers-color-scheme: dark)') ? 'dark' : 'light';
}
