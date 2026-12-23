/**
 * Prometheus scrape endpoint.
 *
 * Scrapes are frequent and cheap; the only live query is the note count gauge,
 * which is refreshed here (pull-time) rather than on every note mutation — a
 * gauge that is wrong for up to one scrape interval is fine, a write path that
 * pays for a `count(*)` on every insert is not. A failed count leaves the last
 * value in place and does not fail the scrape.
 */
import { getContainer } from '@/src/server/container';
import { withApi } from '@/src/server/http';
import { metrics, renderMetrics } from '@/src/lib/metrics';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = withApi('metrics', async () => {
  try {
    const container = await getContainer();
    metrics.notesTotal.set(await container.notes.countVisible());
  } catch {
    // Metrics must render even when the DB is down — that is exactly when an
    // operator is looking at this endpoint.
  }

  return new Response(renderMetrics(), {
    status: 200,
    headers: {
      'content-type': 'text/plain; version=0.0.4; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
});
