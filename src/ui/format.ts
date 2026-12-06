/**
 * Formatting helpers shared by note cards, the graph panel and the composer.
 *
 * Kept free of React so they can be unit-tested and reused on the server side of
 * a component boundary.
 */

const relative = new Intl.RelativeTimeFormat('zh-CN', { numeric: 'auto' });

const DIVISIONS: { limit: number; unit: Intl.RelativeTimeFormatUnit; ms: number }[] = [
  { limit: 60_000, unit: 'second', ms: 1_000 },
  { limit: 3_600_000, unit: 'minute', ms: 60_000 },
  { limit: 86_400_000, unit: 'hour', ms: 3_600_000 },
  { limit: 604_800_000, unit: 'day', ms: 86_400_000 },
  { limit: 2_592_000_000, unit: 'week', ms: 604_800_000 },
  { limit: 31_536_000_000, unit: 'month', ms: 2_592_000_000 },
  { limit: Number.POSITIVE_INFINITY, unit: 'year', ms: 31_536_000_000 },
];

/** "3 分钟前", "昨天", etc. Invalid timestamps fall back to the raw string. */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return iso;
  const delta = then - now;
  const magnitude = Math.abs(delta);
  const division = DIVISIONS.find((candidate) => magnitude < candidate.limit) ?? DIVISIONS[DIVISIONS.length - 1];
  return relative.format(Math.round(delta / division.ms), division.unit);
}

/** Full, locale-aware timestamp for the `title` attribute and the side panel. */
export function absoluteTime(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Intl.DateTimeFormat('zh-CN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(parsed);
}

/** First grapheme-ish character, used for avatar chips. */
export function initial(name: string): string {
  const trimmed = name.trim();
  return trimmed ? Array.from(trimmed)[0].toUpperCase() : '?';
}

/** Split a free-text tag input ("a, b #c") into unique, normalised tags. */
export function parseTags(raw: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of raw.split(/[,，\s]+/)) {
    const tag = part.replace(/^#+/, '').trim();
    if (tag && !seen.has(tag)) {
      seen.add(tag);
      tags.push(tag);
    }
  }
  return tags;
}

export function clampScore(score: number): number {
  if (!Number.isFinite(score)) return 0;
  return Math.min(1, Math.max(0, score));
}

/** Percentage string for score bars, rounded to whole points. */
export function scorePercent(score: number): string {
  return `${Math.round(clampScore(score) * 100)}%`;
}
