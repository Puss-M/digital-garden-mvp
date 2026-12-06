'use client';

/**
 * A single note in the feed.
 *
 * Long bodies clamp and expand rather than truncating permanently: the full text
 * is always available, and the toggle is a real `<button>` with `aria-expanded`
 * so the state is announced. Deletion is two-step inline (no browser `confirm`,
 * which is unstyleable and blocks the thread) and only offered to the author.
 */
import { useId, useState } from 'react';
import type { Note, SearchHit } from '@/src/domain/types';
import { absoluteTime, initial, relativeTime, scorePercent } from './format';
import { button, cx, pill, type as t } from './theme';

const CLAMP_CHARS = 420;

interface NoteCardProps {
  note: Note;
  authorName: string | null;
  deleting: boolean;
  highlighted?: boolean;
  /** Semantically adjacent notes returned with the creation response. */
  related?: SearchHit[];
  onRevealRelated?: (noteId: string) => void;
  onDelete?: (id: string) => void;
}

export function NoteCard({
  note,
  authorName,
  deleting,
  highlighted = false,
  related,
  onRevealRelated,
  onDelete,
}: NoteCardProps) {
  const bodyId = useId();
  const [expanded, setExpanded] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const isLong = note.body.length > CLAMP_CHARS;
  const isOwn = authorName !== null && note.authorName === authorName;

  return (
    <article
      id={`note-${note.id}`}
      className={cx(
        'group relative min-w-0 scroll-mt-24 overflow-hidden rounded-xl border bg-surface p-5 shadow-panel transition-colors',
        highlighted ? 'border-accent ring-1 ring-accent/30' : 'border-line',
      )}
      aria-label={note.title ?? '未命名笔记'}
    >
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          {note.title ? <h3 className={`${t.title} text-ink`}>{note.title}</h3> : null}
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.75rem] text-ink-subtle">
            <span
              aria-hidden="true"
              className="flex h-5 w-5 items-center justify-center rounded-full bg-accent-soft text-[0.625rem] font-semibold text-accent-strong"
            >
              {initial(note.authorName)}
            </span>
            <span className="font-medium text-ink-muted">{note.authorName}</span>
            <span aria-hidden="true">·</span>
            <time dateTime={note.createdAt} title={absoluteTime(note.createdAt)}>
              {relativeTime(note.createdAt)}
            </time>
            {note.visibility === 'private' ? (
              <span className={`${pill.base} ${pill.neutral}`}>仅自己可见</span>
            ) : null}
          </div>
        </div>
        {isOwn && onDelete ? (
          <div className="flex shrink-0 items-center gap-1">
            {confirming ? (
              <>
                <button
                  type="button"
                  autoFocus
                  className={button.danger}
                  disabled={deleting}
                  onClick={() => {
                    onDelete(note.id);
                    setConfirming(false);
                  }}
                >
                  {deleting ? '删除中…' : '确认删除'}
                </button>
                <button
                  type="button"
                  className={button.ghost}
                  disabled={deleting}
                  onClick={() => setConfirming(false)}
                >
                  取消
                </button>
              </>
            ) : (
              <button
                type="button"
                className={button.danger}
                onClick={() => setConfirming(true)}
                aria-label={`删除笔记：${note.title ?? note.body.slice(0, 20)}`}
              >
                删除
              </button>
            )}
          </div>
        ) : null}
      </header>

      <div className={`mt-3 ${t.body} break-words whitespace-pre-wrap text-ink`}>
        <p id={bodyId}>
          {isLong && !expanded ? `${note.body.slice(0, CLAMP_CHARS).trimEnd()}…` : note.body}
        </p>
        {isLong ? (
          <button
            type="button"
            className="mt-2 text-[0.8125rem] font-medium text-accent-strong hover:underline"
            aria-expanded={expanded}
            aria-controls={bodyId}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? '收起' : '展开全文'}
          </button>
        ) : null}
      </div>

      {note.tags.length > 0 ? (
        <ul className="mt-4 flex flex-wrap gap-1.5" aria-label="笔记标签">
          {note.tags.map((tag) => (
            <li key={tag} className={`${pill.base} ${pill.neutral}`}>
              #{tag}
            </li>
          ))}
        </ul>
      ) : null}

      {related && related.length > 0 ? (
        <section className="mt-4 border-t border-line pt-3" aria-label="相关笔记">
          <h4 className={`${t.micro} text-ink-subtle`}>相关</h4>
          <ul className="mt-2 flex flex-col gap-1">
            {related.map((hit) => {
              const label = hit.note.title ?? hit.note.body.slice(0, 40);
              const content = (
                <>
                  <span className="truncate">{label}</span>
                  <span className="ml-auto shrink-0 font-mono text-[0.6875rem] text-ink-subtle">
                    {scorePercent(hit.score)}
                  </span>
                </>
              );
              return (
                <li key={hit.note.id}>
                  {onRevealRelated ? (
                    <button
                      type="button"
                      onClick={() => onRevealRelated(hit.note.id)}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[0.8125rem] text-ink-muted transition-colors hover:bg-surface-muted hover:text-ink"
                      title={hit.reason}
                    >
                      {content}
                    </button>
                  ) : (
                    <span className="flex items-center gap-2 px-2 py-1 text-[0.8125rem] text-ink-muted">
                      {content}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </article>
  );
}
