'use client';

/**
 * The one piece of chrome shared by the feed and the graph.
 *
 * It is deliberately thin: a wordmark that links home, the two destinations, and
 * the session corner. The nav is real `<nav>` with `aria-current`, so the current
 * page is announced, not just styled.
 */
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { User } from '@/src/domain/types';
import type { SessionState } from './hooks';
import { initial } from './format';
import { button, cx, type as t } from './theme';
import { SITE_NAME } from './constants';

const NAV = [
  { href: '/', label: '信息流' },
  { href: '/graph', label: '知识图谱' },
] as const;

interface AppHeaderProps {
  user: User | null;
  sessionState: SessionState;
  onLogout: () => void;
}

export function AppHeader({ user, sessionState, onLogout }: AppHeaderProps) {
  const pathname = usePathname();

  return (
    <header className="sticky top-0 z-30 border-b border-line bg-canvas/85 backdrop-blur">
      <div className="mx-auto flex h-14 w-full max-w-6xl items-center gap-4 px-4 sm:px-6">
        <Link href="/" className="flex items-center gap-2 rounded-md py-1">
          <span
            aria-hidden="true"
            className="flex h-6 w-6 items-center justify-center rounded-md bg-accent text-[0.75rem] font-bold text-accent-ink"
          >
            花
          </span>
          <span className="text-[0.9375rem] font-semibold tracking-tight text-ink">{SITE_NAME}</span>
        </Link>

        <nav aria-label="主导航" className="ml-2">
          <ul className="flex items-center gap-1">
            {NAV.map((item) => {
              const current = pathname === item.href;
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={current ? 'page' : undefined}
                    className={cx(
                      'rounded-md px-3 py-1.5 text-[0.8125rem] font-medium transition-colors',
                      current
                        ? 'bg-surface-muted text-ink'
                        : 'text-ink-muted hover:bg-surface-muted hover:text-ink',
                    )}
                  >
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="ml-auto flex items-center gap-3">
          {sessionState === 'loading' ? (
            <span className={`${t.small} text-ink-subtle`} aria-live="polite">
              正在确认身份…
            </span>
          ) : user ? (
            <>
              <span className="flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className="flex h-6 w-6 items-center justify-center rounded-full bg-accent-soft text-[0.6875rem] font-semibold text-accent-strong"
                >
                  {initial(user.displayName)}
                </span>
                <span className="hidden text-[0.8125rem] text-ink-muted sm:inline">
                  {user.displayName}
                </span>
              </span>
              <button type="button" className={button.ghost} onClick={onLogout}>
                退出
              </button>
            </>
          ) : (
            <Link href="/login" className={button.secondary}>
              登录
            </Link>
          )}
        </div>
      </div>
    </header>
  );
}
