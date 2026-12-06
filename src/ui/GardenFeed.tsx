'use client';

/**
 * The garden feed.
 *
 * Composition only: session in the header, search + list in the main column,
 * composer in the aside. All the state lives in the hooks; this file wires them
 * together and decides which of loading / empty / error / ready is on screen.
 */
import { useCallback, useRef, useState } from 'react';
import type { CreateNoteInput, RetrievalMode, SearchHit } from '@/src/domain/types';
import { useNotes, useSearch, useSession } from './hooks';
import { AppHeader } from './AppHeader';
import { Composer } from './Composer';
import { NoteCard } from './NoteCard';
import { SearchBar } from './SearchBar';
import { SearchResults } from './SearchResults';
import { SparkAlert } from './SparkAlert';
import { EmptyState, ErrorBanner, SkeletonList } from './feedback';
import { button, type as t } from './theme';

export function GardenFeed() {
  const session = useSession();
  const notes = useNotes({ viewerName: session.user?.displayName });

  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<RetrievalMode>('hybrid');
  const [diversify, setDiversify] = useState(true);
  const search = useSearch(query, mode, diversify);

  const [spark, setSpark] = useState<SearchHit | null>(null);
  const [relatedByNote, setRelatedByNote] = useState<Record<string, SearchHit[]>>({});
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const feedRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const searching = query.trim().length > 0;

  const reveal = useCallback((noteId: string) => {
    const target = document.getElementById(`note-${noteId}`);
    setHighlighted(noteId);
    target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    window.setTimeout(() => setHighlighted(null), 2000);
  }, []);

  const handleCreate = useCallback(
    async (input: CreateNoteInput): Promise<boolean> => {
      const outcome = await notes.create(input);
      if (!outcome.ok || !outcome.note) return false;
      const created = outcome.note;
      const related = outcome.related ?? [];
      const top = related[0] ?? null;
      if (top) {
        setRelatedByNote((current) => ({ ...current, [created.id]: related }));
        setSpark(top);
      }
      feedRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      return true;
    },
    [notes],
  );

  const handleDelete = useCallback(
    async (id: string) => {
      setDeleteError(null);
      const result = await notes.remove(id);
      if (!result.ok) setDeleteError(result.error.message);
    },
    [notes],
  );

  return (
    <div className="min-h-dvh bg-canvas">
      <AppHeader
        user={session.user}
        sessionState={session.state}
        onLogout={() => {
          void session.logout();
        }}
      />

      <div className="mx-auto grid w-full max-w-6xl gap-6 px-4 py-6 sm:px-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start lg:py-8">
        <main id="main" className="flex flex-col gap-5">
          <SearchBar
            query={query}
            onQueryChange={setQuery}
            mode={mode}
            onModeChange={setMode}
            diversify={diversify}
            onDiversifyChange={setDiversify}
            busy={search.state === 'loading'}
          />

          {searching ? (
            <SearchResults
              hits={search.hits}
              state={search.state}
              error={search.error}
              query={search.usedQuery || query.trim()}
              mode={mode}
            />
          ) : (
            <>
              <div className="flex items-baseline justify-between gap-3">
                <h2 className={t.subtitle}>最近的笔记</h2>
                {notes.state === 'ready' ? (
                  <span className={`${t.small} text-ink-subtle`}>{notes.notes.length} 条</span>
                ) : null}
              </div>

              {deleteError ? (
                <ErrorBanner
                  message={deleteError}
                  hint="笔记已恢复，请稍后再试。"
                  onRetry={() => setDeleteError(null)}
                  retryLabel="知道了"
                  tone="warning"
                />
              ) : null}

              {notes.state === 'loading' ? (
                <SkeletonList rows={3} label="正在加载笔记…" />
              ) : notes.state === 'error' && notes.error ? (
                <ErrorBanner
                  message={notes.error.message}
                  hint="花园暂时无法读取，确认服务在线后再试。"
                  onRetry={notes.reload}
                />
              ) : notes.notes.length === 0 ? (
                <EmptyState
                  title="花园还是空的"
                  description="写下第一条笔记。它会立刻出现在这里，并与之后写下的想法自动建立语义连接。"
                  action={
                    <button
                      type="button"
                      className={button.primary}
                      onClick={() =>
                        composerRef.current?.querySelector<HTMLTextAreaElement>('textarea')?.focus()
                      }
                    >
                      写第一条笔记
                    </button>
                  }
                />
              ) : (
                <div ref={feedRef} className="flex flex-col gap-3">
                  {notes.notes.map((note) => (
                    <NoteCard
                      key={note.id}
                      note={note}
                      authorName={session.user?.displayName ?? null}
                      deleting={notes.pendingIds.has(note.id)}
                      highlighted={highlighted === note.id}
                      related={relatedByNote[note.id]}
                      onRevealRelated={reveal}
                      onDelete={handleDelete}
                    />
                  ))}
                  {notes.hasMore ? (
                    <button
                      type="button"
                      className={button.secondary}
                      onClick={notes.loadMore}
                      disabled={notes.loadingMore}
                      aria-busy={notes.loadingMore}
                    >
                      {notes.loadingMore ? '加载中…' : '加载更多'}
                    </button>
                  ) : null}
                </div>
              )}
            </>
          )}
        </main>

        <aside
          id="composer"
          ref={composerRef}
          aria-label="写笔记"
          className="flex flex-col gap-3 lg:sticky lg:top-20"
        >
          {session.state === 'anonymous' ? (
            <div className="rounded-xl border border-line bg-surface p-5 text-[0.8125rem] text-ink-muted">
              <p className="font-medium text-ink">登录后即可写下笔记</p>
              <p className="mt-1.5">笔记会以你的名字出现在花园里，并与已有想法建立连接。</p>
              <a href="/login" className={`${button.primary} mt-4`}>
                去登录
              </a>
            </div>
          ) : (
            <Composer
              submitting={notes.submitting}
              error={notes.submitError}
              onSubmit={handleCreate}
              onDismissError={notes.clearSubmitError}
              disabled={session.state !== 'authenticated'}
              disabledReason={
                session.state === 'error' ? '无法确认登录状态，请刷新页面重试。' : undefined
              }
            />
          )}
        </aside>
      </div>

      <SparkAlert hit={spark} onDismiss={() => setSpark(null)} onReveal={reveal} />
    </div>
  );
}
