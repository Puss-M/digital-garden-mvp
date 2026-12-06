import type { ReactNode } from 'react';
import { cx } from './theme';

interface SkeletonProps {
  /** Tailwind sizing classes, e.g. `h-4 w-2/3`. */
  className?: string;
}

/** A shimmer-free placeholder: reduced-motion users get a static tone. */
export function Skeleton({ className }: SkeletonProps) {
  return (
    <div
      aria-hidden="true"
      className={cx('animate-pulse rounded-md bg-surface-muted', className)}
    />
  );
}

interface SkeletonListProps {
  rows?: number;
  label: string;
}

/** A stand-in for a feed page; announced once via `aria-label`, not per row. */
export function SkeletonList({ rows = 3, label }: SkeletonListProps) {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-4">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="rounded-xl border border-line bg-surface p-5">
          <Skeleton className="mb-3 h-4 w-1/3" />
          <Skeleton className="mb-2 h-3 w-full" />
          <Skeleton className="mb-2 h-3 w-11/12" />
          <Skeleton className="h-3 w-2/3" />
        </div>
      ))}
      <span className="sr-only">{label}</span>
    </div>
  );
}

interface EmptyStateProps {
  title: string;
  description: string;
  action?: ReactNode;
  icon?: ReactNode;
}

export function EmptyState({ title, description, action, icon }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center rounded-xl border border-dashed border-line-strong bg-surface px-6 py-14 text-center">
      {icon ? <div className="mb-4 text-ink-subtle">{icon}</div> : null}
      <p className="text-base font-medium text-ink">{title}</p>
      <p className="mt-1.5 max-w-sm text-[0.8125rem] leading-relaxed text-ink-muted">
        {description}
      </p>
      {action ? <div className="mt-5">{action}</div> : null}
    </div>
  );
}

interface ErrorBannerProps {
  message: string;
  /** Secondary line: what the user can do about it. */
  hint?: string;
  onRetry?: () => void;
  retryLabel?: string;
  tone?: 'error' | 'warning';
}

export function ErrorBanner({
  message,
  hint,
  onRetry,
  retryLabel = '重试',
  tone = 'error',
}: ErrorBannerProps) {
  const isError = tone === 'error';
  return (
    <div
      role="alert"
      className={cx(
        'flex flex-wrap items-start justify-between gap-3 rounded-lg border px-3.5 py-3',
        isError
          ? 'border-danger/30 bg-danger-soft text-danger'
          : 'border-line bg-surface-muted text-warning',
      )}
    >
      <div className="min-w-0">
        <p className="text-[0.8125rem] font-medium">{message}</p>
        {hint ? <p className="mt-0.5 text-[0.75rem] text-ink-muted">{hint}</p> : null}
      </div>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="shrink-0 rounded-md border border-current/30 px-2.5 py-1 text-[0.75rem] font-medium hover:bg-surface/40"
        >
          {retryLabel}
        </button>
      ) : null}
    </div>
  );
}
