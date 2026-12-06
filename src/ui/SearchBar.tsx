'use client';

/**
 * Search controls.
 *
 * The query is uncontrolled-ish (a local string) and the debounce lives in
 * `useSearch`, so this component only owns presentation state. The mode switch is
 * a segmented radio group (arrow keys work for free) and the diversify toggle is
 * a checkbox, because it is a boolean modifier of the current search rather than a
 * separate mode.
 */
import { useId } from 'react';
import type { RetrievalMode } from '@/src/domain/types';
import { cx, input, type as t } from './theme';

const MODES: { value: RetrievalMode; label: string; hint: string }[] = [
  { value: 'hybrid', label: '混合', hint: '向量与关键词融合排序' },
  { value: 'vector', label: '语义', hint: '只按向量相似度' },
  { value: 'keyword', label: '关键词', hint: '只按字面匹配' },
];

interface SearchBarProps {
  query: string;
  onQueryChange: (value: string) => void;
  mode: RetrievalMode;
  onModeChange: (mode: RetrievalMode) => void;
  diversify: boolean;
  onDiversifyChange: (value: boolean) => void;
  busy: boolean;
}

export function SearchBar({
  query,
  onQueryChange,
  mode,
  onModeChange,
  diversify,
  onDiversifyChange,
  busy,
}: SearchBarProps) {
  const inputId = useId();
  const modeLabelId = useId();
  const diversifyId = useId();

  return (
    <search className="flex flex-col gap-3">
      <div className="relative">
        <label htmlFor={inputId} className="sr-only">
          搜索笔记
        </label>
        <input
          id={inputId}
          type="search"
          role="searchbox"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder="搜索笔记，例如：向量检索 或 如何做实验"
          aria-busy={busy}
          className={cx(input.field, 'pl-9')}
          autoComplete="off"
        />
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-subtle"
        >
          <circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <path d="m12.8 12.8 4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
        {busy ? (
          <span
            aria-hidden="true"
            className="absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin rounded-full border-2 border-ink-subtle border-t-transparent"
          />
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <fieldset className="flex items-center gap-2">
          <legend id={modeLabelId} className="sr-only">
            检索模式
          </legend>
          <div
            role="radiogroup"
            aria-labelledby={modeLabelId}
            className="flex items-center gap-0.5 rounded-lg border border-line bg-surface-muted p-0.5"
          >
            {MODES.map((option) => (
              <label
                key={option.value}
                title={option.hint}
                className={cx(
                  'relative cursor-pointer rounded-md px-2.5 py-1 text-[0.75rem] font-medium transition-colors',
                  'has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-1 has-[:focus-visible]:outline-accent',
                  mode === option.value
                    ? 'bg-surface text-ink shadow-sm'
                    : 'text-ink-muted hover:text-ink',
                )}
              >
                <input
                  type="radio"
                  name="retrieval-mode"
                  value={option.value}
                  checked={mode === option.value}
                  onChange={() => onModeChange(option.value)}
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                />
                {option.label}
              </label>
            ))}
          </div>
        </fieldset>

        <label htmlFor={diversifyId} className="flex cursor-pointer items-center gap-2">
          <input
            id={diversifyId}
            type="checkbox"
            checked={diversify}
            onChange={(event) => onDiversifyChange(event.target.checked)}
            className="h-3.5 w-3.5 rounded border-line-strong accent-[var(--dg-accent)]"
          />
          <span className={cx(t.small, 'text-ink-muted')}>结果去重（MMR）</span>
        </label>
      </div>
    </search>
  );
}
