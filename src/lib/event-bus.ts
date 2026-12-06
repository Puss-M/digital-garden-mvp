/**
 * In-process pub/sub for live garden updates (SSE fan-out).
 *
 * Scope is deliberately explicit: this only reaches clients connected to the
 * *same* Node process. With more than one instance behind a load balancer an
 * event emitted on instance A will not reach a stream held open on instance B.
 * That is acceptable today because the stream is a progressive enhancement —
 * the client refetches on reconnect, and the graph endpoint is cacheable. If the
 * app is scaled horizontally, replace this bus with LISTEN/NOTIFY or Redis; the
 * `subscribe`/`publish` surface below is the seam where that swap happens.
 */

export type GardenEvent =
  | { type: 'note.created'; payload: { id: string; title: string | null; visibility: 'public' | 'private' } }
  | { type: 'note.deleted'; payload: { id: string } };

export type Listener = (event: GardenEvent) => void;

export interface EventBus {
  subscribe(listener: Listener): () => void;
  publish(event: GardenEvent): void;
  subscriberCount(): number;
}

function createBus(): EventBus {
  const listeners = new Set<Listener>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      // Returning the disposer instead of an unsubscribe(id) call removes the
      // classic leak where a closed stream forgets to deregister itself.
      return () => {
        listeners.delete(listener);
      };
    },
    publish(event) {
      for (const listener of listeners) {
        try {
          listener(event);
        } catch {
          // One broken subscriber (a socket that died mid-write) must not stop
          // delivery to the others, and must not throw back into the request
          // that just created a note.
        }
      }
    },
    subscriberCount: () => listeners.size,
  };
}

// Pinned to globalThis: Next bundles each route separately, so a module-level
// const would give the SSE route and the note service two different buses.
const BUS_KEY = Symbol.for('digital-garden.event-bus');

type GlobalWithBus = typeof globalThis & { [BUS_KEY]?: EventBus };

export function getEventBus(): EventBus {
  const scope = globalThis as GlobalWithBus;
  scope[BUS_KEY] ??= createBus();
  return scope[BUS_KEY];
}
