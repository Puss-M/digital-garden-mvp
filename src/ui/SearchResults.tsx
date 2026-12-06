'use client';

/**
 * Search results with explainability.
 *
 * Every hit can answer "为什么匹配": the reason string from the retriever plus
 * the score, and (when present) the per-signal breakdown. That detail is exposed
 * through a disclosure button rather than always-on, so results stay scannable
 * while the explanation is one keystroke away.
 */
import { useId, useState } from 'react';
import type { RetrievalMode, SearchHit } from '@/src/domain/types';
import type { ApiFailure } from './api-client';
import { ErrorBanner, SkeletonList, EmptyState } from './feedback';
import { explainSignals } from './search-explain';
import { absoluteTime, scorePercent } from './format';
import { pill, type as t } from './theme';

interface SearchResultsProps {
  hits: SearchHit[];
  state: 'idle' | 'loading' | 'ready' | 'error';
  error: ApiFailure | null;
  query: string;
  mode: RetrievalMode;
  onRetry?: () => void;
}

export function SearchResults({ hits, state, error, query, mode, onRetry }: SearchResultsProps) {
  if (state === 'idle') return null;

  if (state === 'loading') {
    return (
      <section aria-label="搜索结果" aria-busy="true">
        <SkeletonList rows={2} label="正在检索…" />
      </section>
    );
  }

  if (state === 'error' && error) {
    return (
      <section aria-label="搜索结果">
        <ErrorBanner
          message={error.message}
          hint="检查网络后重试，或换一个关键词。"
          onRetry={onRetry}
        />
      </section>
    );
  }

  return (
    <section aria-label="搜索结果" aria-live="polite" className="flex flex-col gap-3">
      <header className="flex items-baseline justify-between gap-3">
        <h2 className={t.subtitle}>
          「{query}」的{ilabel(mode)}结果
        </h2>
        <span className={`${t.small} text-ink-subtle`} aria-live="polite">
          {hits.length} 条
        </span>
      </header>

      {hits.length === 0 ? (
        <EmptyState
          title="没有找到相近的笔记"
          description="换一个说法，或把检索模式切到「语义」，让模型而不是字面来理解你的问题。"
        />
      ) : (
        <ol className="flex flex-col gap-3">
          {hits.map((hit, index) => (
            <li key={hit.note.id}>
              <HitCard hit={hit} rank={index + 1} />
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function ilabel(mode: RetrievalMode): string {
  return mode === 'vector' ? '语义检索' : mode === 'keyword' ? '关键词检索' : '混合检索';
}

function HitCard({ hit, rank }: { hit: SearchHit; rank: number }) {
  const detailId = useId();
  const [open, setOpen] = useState(false);
  const signals = explainSignals(hit);

  return (
    <article className="rounded-xl border border-line bg-surface p-4 shadow-panel">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          {hit.note.title ? (
            <h3 className="truncate text-[0.9375rem] font-semibold text-ink">{hit.note.title}</h3>
          ) : null}
          <p className="mt-1 line-clamp-3 text-[0.875rem] leading-relaxed text-ink-muted">
            {hit.note.body}
          </p>
        </div>
        <span
          aria-label={`排名第 ${rank}`}
          className="shrink-0 rounded-md border border-line bg-surface-muted px-1.5 py-0.5 font-mono text-[0.6875rem] text-ink-subtle"
        >
          #{rank}
        </span>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.75rem] text-ink-subtle">
        <span className="font-medium text-ink-muted">{hit.note.authorName}</span>
        <span aria-hidden="true">·</span>
        <time dateTime={hit.note.createdAt}>{absoluteTime(hit.note.createdAt)}</time>
        <span className={`${pill.base} ${pill.accent} ml-auto font-mono`}>
          {scorePercent(hit.score)}
        </span>
      </div>

      <div className="mt-3 border-t border-line pt-2.5">
        <button
          type="button"
          className="text-[0.75rem] font-medium text-accent-strong hover:underline"
          aria-expanded={open}
          aria-controls={detailId}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? '收起匹配依据' : '为什么匹配'}
        </button>
        <div id={detailId} hidden={!open} className="mt-2">
          <p className="text-[0.8125rem] leading-relaxed text-ink-muted">{hit.reason}</p>
          {signals.length > 0 ? (
            <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[0.75rem]">
              {signals.map((signal) => (
                <div key={signal.label} className="flex items-baseline justify-between gap-2">
                  <dt className="text-ink-subtle">{signal.label}</dt>
                  <dd className="font-mono text-ink">{signal.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </div>
      </div>
    </article>
  );
}
