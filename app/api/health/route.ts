/**
 * Liveness/readiness probe.
 *
 * Two distinct questions live here:
 *   - liveness: is this process able to answer HTTP at all? (the fact that this
 *     handler ran answers it)
 *   - readiness: can it actually serve traffic — i.e. is the database reachable?
 *
 * The check runs `select 1` because a pool can be "open" while every connection
 * is dead; asking the server a question is the only honest probe. Status is 503
 * when the DB check fails so a load balancer stops routing, but the body still
 * renders so the operator sees *which* check failed and how slow it was.
 */
import type { HealthReport } from '@/src/domain/types';
import { getContainer } from '@/src/server/container';
import { json, withApi } from '@/src/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const startedAt = Date.now();

async function checkDatabase(): Promise<{ ok: boolean; latencyMs: number; detail?: string }> {
  const begin = Date.now();
  try {
    const container = await getContainer();
    await container.db.query('select 1');
    return { ok: true, latencyMs: Date.now() - begin };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - begin,
      // The message is a health-probe detail handed to operators, not users, and
      // must not include SQL. A driver's short error string is acceptable here.
      detail: err instanceof Error ? err.name : 'unknown error',
    };
  }
}

export const GET = withApi('health', async () => {
  const container = await getContainer();
  const db = await checkDatabase();
  const report: HealthReport = {
    status: db.ok ? 'ok' : 'degraded',
    version: container.env.APP_VERSION,
    uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
    checks: [{ name: 'database', ok: db.ok, detail: db.detail, latencyMs: db.latencyMs }],
  };
  return json(report, {
    status: db.ok ? 200 : 503,
    headers: { 'cache-control': 'no-store' },
  });
});
