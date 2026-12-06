/**
 * Server-Sent Events stream of garden changes.
 *
 * SSE over WebSockets because the traffic is one-directional, works through
 * every proxy, and needs no upgrade handshake. Terminated by `req.signal`
 * rather than a client "close" message: when the browser tab closes the socket
 * aborts, and the abort listener is the only reliable teardown signal. The
 * heartbeat comment keeps intermediaries from idling the connection out and
 * surfaces a dead client (a write to a closed stream throws, ending the pump).
 */
import { getEventBus } from '@/src/lib/event-bus';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const HEARTBEAT_MS = 25_000;

export async function GET(req: Request): Promise<Response> {
  const encoder = new TextEncoder();
  const bus = getEventBus();

  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let unsubscribe: (() => void) | undefined;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const send = (chunk: string): void => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          // Enqueue after cancel throws; treat it as closed and stop trying.
          closed = true;
        }
      };

      const cleanup = (): void => {
        closed = true;
        if (heartbeat) clearInterval(heartbeat);
        unsubscribe?.();
        try {
          controller.close();
        } catch {
          // Already closed/cancelled by the runtime.
        }
      };

      send(`event: hello\ndata: ${JSON.stringify({ ok: true })}\n\n`);

      unsubscribe = bus.subscribe((event) => {
        // Only the fields a listener needs to decide whether to refetch; never
        // note bodies or author ids, so the stream is not a data-exfiltration
        // channel on its own.
        if (event.type === 'note.created') {
          send(`event: note.created\ndata: ${JSON.stringify(event.payload)}\n\n`);
        } else {
          send(`event: note.deleted\ndata: ${JSON.stringify(event.payload)}\n\n`);
        }
      });

      heartbeat = setInterval(() => send(': heartbeat\n\n'), HEARTBEAT_MS);

      req.signal.addEventListener('abort', cleanup, { once: true });
    },
    cancel() {
      // The consumer cancelled (e.g. client navigated away) without an abort;
      // still release the subscriber and timer.
      if (heartbeat) clearInterval(heartbeat);
      unsubscribe?.();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      // Disable proxy buffering (nginx) so events arrive as they happen.
      'x-accel-buffering': 'no',
    },
  });
}
