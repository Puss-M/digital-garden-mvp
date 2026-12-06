'use client';

/**
 * The composer.
 *
 * Constraints are enforced here *and* announced here: the counter is tied to the
 * textarea with `aria-describedby`, goes into a warning tone near the limit and
 * an error tone past it, and the submit button explains via `aria-disabled`
 * semantics why it is inert. Cmd/Ctrl+Enter submits, because writing a note is
 * the one thing this page exists for.
 */
import { useId, useRef, useState } from 'react';
import type { CreateNoteInput, Visibility } from '@/src/domain/types';
import type { ApiFailure } from './api-client';
import { BODY_MAX, BODY_WARN, TITLE_MAX } from './constants';
import { parseTags } from './format';
import { button, cx, input, pill, type as t } from './theme';

interface ComposerProps {
  submitting: boolean;
  error: ApiFailure | null;
  /** Resolves to true only when the note was accepted, so the draft survives a
   *  failure and the user never has to retype what they wrote. */
  onSubmit: (input: CreateNoteInput) => Promise<boolean>;
  onDismissError: () => void;
  /** Disabled when signed out, with `reason` explaining what to do. */
  disabled?: boolean;
  disabledReason?: string;
}

export function Composer({
  submitting,
  error,
  onSubmit,
  onDismissError,
  disabled = false,
  disabledReason,
}: ComposerProps) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [tags, setTags] = useState('');
  const [pendingSubmit, setPendingSubmit] = useState(false);
  const [visibility, setVisibility] = useState<Visibility>('public');
  // Set only after a failed submit, so the field is not red before the user starts.
  const [showOverLimit, setShowOverLimit] = useState(false);
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);

  const ids = {
    title: useId(),
    body: useId(),
    bodyCount: useId(),
    bodyError: useId(),
    tags: useId(),
    tagsHelp: useId(),
    error: useId(),
  };

  const overLimit = body.length > BODY_MAX;
  const nearLimit = body.length >= BODY_WARN;
  const trimmedTags = parseTags(tags);
  const canSubmit =
    !disabled && !submitting && !pendingSubmit && body.trim().length > 0 && !overLimit;

  const reset = () => {
    setTitle('');
    setBody('');
    setTags('');
    setVisibility('public');
    setShowOverLimit(false);
  };

  const submit = () => {
    if (!canSubmit) {
      if (overLimit) setShowOverLimit(true);
      return;
    }
    if (error) onDismissError();
    setPendingSubmit(true);
    void onSubmit({
      title: title.trim() ? title.trim() : undefined,
      body,
      tags: trimmedTags,
      visibility,
    }).then((accepted) => {
      setPendingSubmit(false);
      if (accepted) reset();
    });
  };

  const describedBy = [
    ids.bodyCount,
    showOverLimit && overLimit ? ids.bodyError : null,
    error ? ids.error : null,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <form
      aria-label="写一条新笔记"
      className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-5 shadow-panel"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
          event.preventDefault();
          submit();
        }
      }}
    >
      <div>
        <label htmlFor={ids.title} className={input.label}>
          标题 <span className="font-normal text-ink-subtle">（可选）</span>
        </label>
        <input
          id={ids.title}
          value={title}
          maxLength={TITLE_MAX}
          disabled={disabled || submitting}
          onChange={(event) => setTitle(event.target.value)}
          className={cx(input.field, 'mt-1.5')}
          placeholder="给这条想法一个名字"
        />
      </div>

      <div>
        <label htmlFor={ids.body} className={input.label}>
          内容
        </label>
        <textarea
          id={ids.body}
          ref={bodyRef}
          value={body}
          rows={7}
          disabled={disabled || submitting}
          onChange={(event) => {
            setBody(event.target.value);
            if (event.target.value.length <= BODY_MAX) setShowOverLimit(false);
          }}
          aria-invalid={showOverLimit && overLimit}
          aria-describedby={describedBy || undefined}
          className={cx(input.field, 'mt-1.5 min-h-[9rem] resize-y leading-relaxed')}
          placeholder="写下此刻的想法。提交后它会自动寻找花园里相近的笔记。"
        />
        <div className="mt-1.5 flex items-start justify-between gap-3">
          <p
            id={ids.bodyCount}
            aria-live="polite"
            className={cx(
              'font-mono text-[0.75rem]',
              overLimit ? 'text-danger' : nearLimit ? 'text-warning' : 'text-ink-subtle',
            )}
          >
            {body.length} / {BODY_MAX}
          </p>
          <p className="text-[0.75rem] text-ink-subtle">
            <kbd className="rounded border border-line bg-surface-muted px-1 font-mono text-[0.6875rem]">
              Ctrl
            </kbd>
            {' / '}
            <kbd className="rounded border border-line bg-surface-muted px-1 font-mono text-[0.6875rem]">
              ⌘
            </kbd>{' '}
            + Enter 提交
          </p>
        </div>
        {showOverLimit && overLimit ? (
          <p id={ids.bodyError} className={input.error}>
            内容超出 {body.length - BODY_MAX} 个字符，请删减后再提交。
          </p>
        ) : null}
      </div>

      <div>
        <label htmlFor={ids.tags} className={input.label}>
          标签 <span className="font-normal text-ink-subtle">（可选）</span>
        </label>
        <input
          id={ids.tags}
          value={tags}
          disabled={disabled || submitting}
          onChange={(event) => setTags(event.target.value)}
          aria-describedby={ids.tagsHelp}
          className={cx(input.field, 'mt-1.5')}
          placeholder="以逗号或空格分隔，例如：向量检索 笔记"
        />
        <p id={ids.tagsHelp} className={input.help}>
          标签会成为图谱里可见的分组线索。
        </p>
        {trimmedTags.length > 0 ? (
          <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="将添加的标签">
            {trimmedTags.map((tag) => (
              <li key={tag} className={`${pill.base} ${pill.accent}`}>
                #{tag}
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <fieldset className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <legend className="sr-only">可见性</legend>
        <div className="flex items-center gap-1 rounded-lg border border-line bg-surface-muted p-0.5">
          {(['public', 'private'] as const).map((option) => (
            <label
              key={option}
              className={cx(
                'relative cursor-pointer rounded-md px-2.5 py-1 text-[0.75rem] font-medium transition-colors',
                'has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-1 has-[:focus-visible]:outline-accent',
                visibility === option
                  ? 'bg-surface text-ink shadow-sm'
                  : 'text-ink-muted hover:text-ink',
              )}
            >
              <input
                type="radio"
                name="visibility"
                value={option}
                checked={visibility === option}
                disabled={disabled || submitting}
                onChange={() => setVisibility(option)}
                className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              />
              {option === 'public' ? '公开' : '仅自己'}
            </label>
          ))}
        </div>

        <button
          type="submit"
          className={cx(button.primary, 'min-w-[7rem]')}
          disabled={disabled || submitting || !canSubmit}
          aria-describedby={describedBy || undefined}
        >
          {submitting || pendingSubmit ? (
            <>
              <Spinner />
              正在收录…
            </>
          ) : (
            '收录笔记'
          )}
        </button>
      </fieldset>

      {disabled && disabledReason ? (
        <p className={`${t.small} text-ink-muted`}>{disabledReason}</p>
      ) : null}

      {error ? (
        <div
          id={ids.error}
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-[0.8125rem] text-danger"
        >
          <span>{error.message}</span>
          <span className="flex items-center gap-1">
            <button
              type="button"
              onClick={submit}
              className="rounded-md border border-current/30 px-2 py-0.5 text-[0.75rem] font-medium hover:bg-surface/40"
            >
              重试
            </button>
            <button
              type="button"
              onClick={onDismissError}
              className="rounded-md px-2 py-0.5 text-[0.75rem] text-ink-muted hover:bg-surface-muted"
            >
              关闭
            </button>
          </span>
        </div>
      ) : null}
    </form>
  );
}

function Spinner() {
  return (
    <span
      aria-hidden="true"
      className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent"
    />
  );
}
