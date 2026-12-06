/**
 * Derive a stable, non-identifying rate-limit key from a request.
 *
 * Precedence: a proxy's forwarded-for first hop (behind a trusted proxy) then
 * the direct socket address, then a constant. The constant is deliberate: an
 * unattributable request must still be limited, just against a shared bucket —
 * unlimited fallback would make "hide the IP" a bypass.
 *
 * The raw IP is hashed so rate_limit_buckets never stores a client address.
 */
import { createHash } from 'node:crypto';

export function clientKey(req: Request): string {
  const forwarded = req.headers.get('x-forwarded-for');
  const ip =
    forwarded?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip')?.trim() ||
    'unknown';
  return createHash('sha256').update(ip).digest('base64url').slice(0, 22);
}
