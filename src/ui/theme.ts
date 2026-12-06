/**
 * Design tokens and class presets.
 *
 * The palette itself lives in `app/globals.css` as CSS custom properties (it has
 * to, so the light/dark switch happens before paint and without JS). This module
 * holds the decisions that are easier to express in TypeScript: the type scale,
 * the spacing rhythm, and the class strings components share so a card cannot
 * drift from the other cards.
 *
 * Names are semantic (`surface`, `ink-muted`) rather than literal (`gray-100`),
 * which is what lets the same component render correctly in both schemes.
 */

export const color = {
  canvas: 'var(--dg-canvas)',
  surface: 'var(--dg-surface)',
  surfaceMuted: 'var(--dg-surface-muted)',
  surfaceSunken: 'var(--dg-surface-sunken)',
  ink: 'var(--dg-ink)',
  inkMuted: 'var(--dg-ink-muted)',
  inkSubtle: 'var(--dg-ink-subtle)',
  line: 'var(--dg-line)',
  lineStrong: 'var(--dg-line-strong)',
  accent: 'var(--dg-accent)',
  accentStrong: 'var(--dg-accent-strong)',
  accentSoft: 'var(--dg-accent-soft)',
  danger: 'var(--dg-danger)',
  dangerSoft: 'var(--dg-danger-soft)',
  warning: 'var(--dg-warning)',
} as const;

/** 4px base rhythm; `spacing[7]` etc. are 4 * index pixels. */
export const spacing = {
  xs: '0.25rem',
  sm: '0.5rem',
  md: '0.75rem',
  lg: '1rem',
  xl: '1.5rem',
  '2xl': '2rem',
  '3xl': '3rem',
} as const;

/**
 * A restrained five-step scale. Notes are prose, so the body sits at 15px and
 * line-height carries the reading comfort; display sizes stay close together on
 * purpose, so the page reads as one document rather than a stack of banners.
 */
export const type = {
  display: 'text-2xl font-semibold tracking-tight',
  title: 'text-lg font-semibold tracking-tight',
  subtitle: 'text-base font-medium',
  body: 'text-[0.9375rem] leading-relaxed',
  small: 'text-[0.8125rem] leading-snug',
  micro: 'text-[0.6875rem] font-medium uppercase tracking-[0.08em]',
} as const;

/** Truncation of a user-entered tag or author name without breaking the line box. */
export const cx = (...parts: (string | false | null | undefined)[]): string =>
  parts.filter(Boolean).join(' ');

export const surface = {
  panel: 'rounded-xl border border-line bg-surface shadow-panel',
  inset: 'rounded-lg border border-line bg-surface-sunken',
} as const;

const controlBase =
  'inline-flex items-center justify-center gap-2 rounded-lg border font-medium ' +
  'transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50';

export const button = {
  primary: cx(
    controlBase,
    'border-transparent bg-accent px-3.5 py-2 text-[0.8125rem] text-accent-ink',
    'hover:bg-accent-strong',
  ),
  secondary: cx(
    controlBase,
    'border-line bg-surface px-3.5 py-2 text-[0.8125rem] text-ink',
    'hover:border-line-strong hover:bg-surface-muted',
  ),
  ghost: cx(
    controlBase,
    'border-transparent bg-transparent px-2.5 py-1.5 text-[0.8125rem] text-ink-muted',
    'hover:bg-surface-muted hover:text-ink',
  ),
  danger:
    'inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[0.8125rem] text-danger ' +
    'transition-colors hover:bg-danger-soft disabled:opacity-50',
} as const;

export const input = {
  field:
    'w-full rounded-lg border border-line bg-surface px-3 py-2 text-[0.9375rem] text-ink ' +
    'placeholder:text-ink-subtle transition-colors ' +
    'hover:border-line-strong focus:border-accent focus:outline-none ' +
    'aria-[invalid=true]:border-danger',
  label: 'block text-[0.8125rem] font-medium text-ink-muted',
  help: 'mt-1.5 text-[0.75rem] text-ink-subtle',
  error: 'mt-1.5 text-[0.75rem] text-danger',
} as const;

/** Small pill used for tags, modes and counts. */
export const pill = {
  base: 'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[0.75rem]',
  neutral: 'border-line bg-surface-muted text-ink-muted',
  accent: 'border-transparent bg-accent-soft text-accent-strong',
  warn: 'border-transparent bg-danger-soft text-danger',
} as const;

export const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2';
