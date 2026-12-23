'use client';

/**
 * Sign-in and sign-up.
 *
 * This is a page rather than a modal on the feed, for three reasons: the session
 * is a cookie, so a successful login should re-enter the app fresh (a modal would
 * have to invalidate every hook's state by hand); the two failure modes users hit
 * (wrong password, duplicate email) need room to be explained; and a URL can be
 * linked to from a stale tab or an email.
 */
import { useId, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ApiFailure } from '@/src/ui/api-client';
import { useSession } from '@/src/ui/hooks';
import { ErrorBanner } from '@/src/ui/feedback';
import { button, cx, input, type as t } from '@/src/ui/theme';
import { SITE_NAME } from '@/src/ui/constants';

type Mode = 'login' | 'register';

export function LoginForm() {
  const router = useRouter();
  const session = useSession();
  const [mode, setMode] = useState<Mode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiFailure | null>(null);

  const ids = {
    email: useId(),
    password: useId(),
    name: useId(),
    error: useId(),
    help: useId(),
  };

  const emailInvalid = failure?.code === 'bad_request' && Boolean(failure.details);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFailure(null);
    const error =
      mode === 'login'
        ? await session.login(email, password)
        : await session.register(email, password, displayName.trim() || email.split('@')[0]);
    if (error) {
      setFailure(error);
      setBusy(false);
      return;
    }
    router.push('/');
    router.refresh();
  };

  const switchMode = (next: Mode) => {
    setMode(next);
    setFailure(null);
  };

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center px-4 py-12">
      <Link href="/" className="mb-8 inline-flex items-center gap-2 self-start rounded-md">
        <span
          aria-hidden="true"
          className="flex h-7 w-7 items-center justify-center rounded-md bg-accent text-[0.8125rem] font-bold text-accent-ink"
        >
          花
        </span>
        <span className="text-base font-semibold tracking-tight text-ink">{SITE_NAME}</span>
      </Link>

      <div className="rounded-xl border border-line bg-surface p-6 shadow-panel">
        <div
          role="tablist"
          aria-label="登录或注册"
          className="mb-6 flex gap-1 rounded-lg border border-line bg-surface-muted p-0.5"
        >
          {(
            [
              ['login', '登录'],
              ['register', '注册'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              id={`tab-${value}`}
              aria-selected={mode === value}
              aria-controls="auth-panel"
              onClick={() => switchMode(value)}
              className={cx(
                'flex-1 rounded-md px-3 py-1.5 text-[0.8125rem] font-medium transition-colors',
                mode === value ? 'bg-surface text-ink shadow-sm' : 'text-ink-muted hover:text-ink',
              )}
            >
              {label}
            </button>
          ))}
        </div>

        <div
          id="auth-panel"
          role="tabpanel"
          aria-labelledby={`tab-${mode}`}
        >
          <h1 className={t.title}>{mode === 'login' ? '回到你的花园' : '创建一个花园'}</h1>
          <p className={`mt-1 ${t.small} text-ink-muted`}>
            {mode === 'login'
              ? '登录后可以写下笔记、查看图谱。'
              : '只需邮箱和密码，笔记会绑定到这个账号。'}
          </p>

          {failure ? (
            <div className="mt-4" id={ids.error}>
              <ErrorBanner
                message={describeFailure(failure, mode)}
                hint={hintFor(failure)}
                tone="error"
              />
            </div>
          ) : null}

          <form className="mt-5 flex flex-col gap-4" onSubmit={onSubmit} aria-describedby={ids.help}>
            <div>
              <label htmlFor={ids.email} className={input.label}>
                邮箱
              </label>
              <input
                id={ids.email}
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                aria-invalid={emailInvalid}
                aria-describedby={ids.error}
                className={cx(input.field, 'mt-1.5')}
              />
            </div>

            {mode === 'register' ? (
              <div>
                <label htmlFor={ids.name} className={input.label}>
                  显示名 <span className="font-normal text-ink-subtle">（可选）</span>
                </label>
                <input
                  id={ids.name}
                  type="text"
                  autoComplete="nickname"
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  placeholder="默认使用邮箱前缀"
                  className={cx(input.field, 'mt-1.5')}
                />
              </div>
            ) : null}

            <div>
              <label htmlFor={ids.password} className={input.label}>
                密码
              </label>
              <input
                id={ids.password}
                type="password"
                required
                minLength={8}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                className={cx(input.field, 'mt-1.5')}
              />
              <p id={ids.help} className={input.help}>
                至少 8 个字符。
              </p>
            </div>

            <button type="submit" className={cx(button.primary, 'mt-1 w-full')} disabled={busy}>
              {busy ? '请稍候…' : mode === 'login' ? '登录' : '创建账号'}
            </button>
          </form>
        </div>
      </div>

      <p className={`mt-6 text-center ${t.small} text-ink-subtle`}>
        <Link href="/" className="hover:text-ink">
          返回信息流
        </Link>
      </p>
    </div>
  );
}

function describeFailure(failure: ApiFailure, mode: Mode): string {
  switch (failure.code) {
    case 'unauthorized':
      return '邮箱或密码不正确。';
    case 'conflict':
      return mode === 'register' ? '这个邮箱已经注册过了。' : '账号状态异常，请联系管理员。';
    case 'bad_request': {
      const first = failure.details?.[0];
      return first ? `${first.path}：${first.message}` : '输入有误，请检查后重试。';
    }
    case 'rate_limited':
      return '尝试过于频繁，请稍后再试。';
    case 'unavailable':
      return '网络不可用，请检查连接。';
    default:
      return failure.message;
  }
}

function hintFor(failure: ApiFailure): string | undefined {
  if (failure.code === 'conflict') return '直接切到「登录」即可。';
  if (failure.code === 'unauthorized') return '忘记密码？目前需要重新注册一个账号。';
  return undefined;
}
