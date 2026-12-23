'use client';

/**
 * "灵感碰撞" — the moment a new note lands near an existing one.
 *
 * This is the product's soul: the garden is supposed to *answer back*. It is a
 * modal because it interrupts on purpose, but it carries no imperative action —
 * both buttons dismiss, so the interruption can never trap the user into doing
 * something. Escape, the backdrop and the close button all dismiss.
 */
import { useCallback, useId } from 'react';
import type { SearchHit } from '@/src/domain/types';
import { absoluteTime, scorePercent } from './format';
import { button, pill, type as t } from './theme';
import { useFocusTrap, useScrollLock } from './use-focus-trap';

interface SparkAlertProps {
  hit: SearchHit | null;
  onDismiss: () => void;
  /** Optional: scroll the matching note into view in the feed behind. */
  onReveal?: (noteId: string) => void;
}

export function SparkAlert({ hit, onDismiss, onReveal }: SparkAlertProps) {
  const titleId = useId();
  const descriptionId = useId();
  const active = hit !== null;
  const close = useCallback(() => onDismiss(), [onDismiss]);
  const containerRef = useFocusTrap<HTMLDivElement>(active, close);
  useScrollLock(active);

  if (!hit) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4 backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        ref={containerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        tabIndex={-1}
        className="w-full max-w-lg rounded-2xl border border-line bg-surface p-6 shadow-panel"
      >
        <p className="text-[0.6875rem] font-medium uppercase tracking-[0.12em] text-accent-strong">
          语义碰撞
        </p>
        <h2 id={titleId} className={`mt-1.5 ${t.title} text-ink`}>
          花园里已有相近的想法
        </h2>
        <p id={descriptionId} className={`mt-2 ${t.small} text-ink-muted`}>
          你刚写下的内容与下面这条笔记在语义空间里靠得很近。相似度{' '}
          <span className="font-mono text-ink">{scorePercent(hit.score)}</span>。
        </p>

        <figure className="mt-5 rounded-lg border border-line bg-surface-sunken p-4">
          <blockquote className="line-clamp-5 text-[0.9375rem] leading-relaxed text-ink">
            {hit.note.title ? (
              <span className="mb-1 block font-medium">{hit.note.title}</span>
            ) : null}
            {hit.note.body}
          </blockquote>
          <figcaption className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.75rem] text-ink-subtle">
            <span className="font-medium text-ink-muted">{hit.note.authorName}</span>
            <span aria-hidden="true">·</span>
            <time dateTime={hit.note.createdAt}>{absoluteTime(hit.note.createdAt)}</time>
          </figcaption>
        </figure>

        <p className="mt-3 text-[0.75rem] leading-relaxed text-ink-subtle">{hit.reason}</p>

        <div className="mt-6 flex flex-wrap justify-end gap-2">
          {onReveal ? (
            <button
              type="button"
              className={button.secondary}
              onClick={() => {
                onReveal(hit.note.id);
                close();
              }}
            >
              在信息流中查看
            </button>
          ) : null}
          <span className={`${pill.base} ${pill.neutral} mr-auto self-center`}>
            按 Esc 关闭
          </span>
          <button type="button" autoFocus className={button.primary} onClick={close}>
            知道了
          </button>
        </div>
      </div>
    </div>
  );
}
