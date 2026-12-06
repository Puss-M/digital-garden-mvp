'use client';

/**
 * Details for the node a user clicked.
 *
 * Rendered as an `<aside>` beside the canvas rather than a floating tooltip: the
 * content is real prose that must be selectable, scrollable and screen-reader
 * reachable, none of which a canvas overlay gives for free.
 */
import type { ProjectedNote } from '@/src/domain/types';
import { absoluteTime, relativeTime } from '../format';
import { pill, type as t } from '../theme';

interface GraphSidePanelProps {
  note: ProjectedNote | null;
  neighbourCount: number;
  onClose: () => void;
  onFocus: (id: string) => void;
}

export function GraphSidePanel({ note, neighbourCount, onClose, onFocus }: GraphSidePanelProps) {
  if (!note) {
    return (
      <aside
        aria-label="节点详情"
        className="flex h-full flex-col rounded-xl border border-line bg-surface p-5"
      >
        <h2 className={t.subtitle}>节点详情</h2>
        <p className={`mt-2 ${t.small} text-ink-muted`}>
          点击任意节点，查看这条笔记的全文与它在语义空间里的位置。
        </p>
        <dl className="mt-4 space-y-2 text-[0.8125rem]">
          <div className="flex justify-between gap-3">
            <dt className="text-ink-subtle">当前选择</dt>
            <dd className="text-ink-muted">无</dd>
          </div>
        </dl>
      </aside>
    );
  }

  return (
    <aside
      aria-label="节点详情"
      className="flex h-full flex-col rounded-xl border border-line bg-surface p-5"
    >
      <div className="flex items-start justify-between gap-3">
        <h2 className={t.title}>{note.title ?? '未命名笔记'}</h2>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md px-2 py-1 text-[0.75rem] text-ink-muted hover:bg-surface-muted hover:text-ink"
          aria-label="关闭节点详情"
        >
          关闭
        </button>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.75rem] text-ink-subtle">
        <span className="font-medium text-ink-muted">{note.authorName}</span>
        <span aria-hidden="true">·</span>
        <time dateTime={note.createdAt} title={absoluteTime(note.createdAt)}>
          {relativeTime(note.createdAt)}
        </time>
        <span className={`${pill.base} ${pill.accent}`}>簇 {note.cluster}</span>
      </div>

      <div className="mt-4 min-h-0 flex-1 overflow-y-auto">
        <p className={`${t.body} whitespace-pre-wrap text-ink`}>{note.body}</p>
        {note.tags.length > 0 ? (
          <ul className="mt-4 flex flex-wrap gap-1.5" aria-label="笔记标签">
            {note.tags.map((tag) => (
              <li key={tag} className={`${pill.base} ${pill.neutral}`}>
                #{tag}
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <div className="mt-4 flex items-center justify-between gap-3 border-t border-line pt-3 text-[0.75rem] text-ink-subtle">
        <span>{neighbourCount} 个语义邻居</span>
        <button
          type="button"
          onClick={() => onFocus(note.id)}
          className="rounded-md px-2 py-1 font-medium text-accent-strong hover:bg-surface-muted"
        >
          聚焦到中心
        </button>
      </div>
    </aside>
  );
}
