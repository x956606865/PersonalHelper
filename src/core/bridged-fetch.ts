import { randomUUID } from 'node:crypto';
import { netFetchReplySchema } from '../contracts/net-fetch-wire';
import type { NetFetchReply, NetFetchRequest } from '../contracts/net-fetch-wire';

interface Pending {
  head(reply: Extract<NetFetchReply, { kind: 'fetch-head' }>): void;
  chunk(bytes: Uint8Array): void;
  end(): void;
  error(): void;
}
type Outbound = NetFetchRequest | { kind: 'fetch-abort'; fetchId: string };
const NULL_BODY = new Set([101, 204, 205, 304]);

/**
 * A `fetch` for the task worker that is served by the main process (see net-fetch-wire). It returns a standard
 * Response whose body streams relayed chunks, so callers keep their own timeout, size and abort handling.
 */
export function createBridgedFetch(post: (message: Outbound) => void): { fetch: typeof fetch; handle(raw: unknown): boolean } {
  const pending = new Map<string, Pending>();

  const bridged = (input: Parameters<typeof fetch>[0], init: RequestInit = {}): Promise<Response> => new Promise((resolve, reject) => {
    const url = input instanceof Request ? input.url : String(input);
    const signal = init.signal ?? undefined;
    if (signal?.aborted) { reject(signal.reason); return; }
    const fetchId = randomUUID();
    let stream: ReadableStreamDefaultController<Uint8Array> | undefined, headed = false;
    const finish = () => { pending.delete(fetchId); signal?.removeEventListener('abort', onAbort); };
    const fail = (reason: unknown) => { if (headed) stream?.error(reason); else reject(reason); headed = true; finish(); };
    const onAbort = () => { post({ kind: 'fetch-abort', fetchId }); fail(signal!.reason); };
    signal?.addEventListener('abort', onAbort, { once: true });
    pending.set(fetchId, {
      head(reply) {
        headed = true;
        const body = NULL_BODY.has(reply.status) ? null : new ReadableStream<Uint8Array>({
          start(controller) { stream = controller; },
          cancel() { if (pending.has(fetchId)) { post({ kind: 'fetch-abort', fetchId }); finish(); } },
        });
        resolve(new Response(body, { status: reply.status, statusText: reply.statusText, headers: reply.headers }));
        if (!body) { post({ kind: 'fetch-abort', fetchId }); finish(); }
      },
      chunk(bytes) { stream?.enqueue(bytes); },
      end() { stream?.close(); finish(); },
      // Same shape as Node's fetch network failure; carries no URL.
      error() { fail(new TypeError('fetch failed')); },
    });
    post({ kind: 'fetch', fetchId, url, headers: Object.fromEntries(new Headers(init.headers)), redirect: init.redirect === 'error' ? 'error' : 'follow' });
  });

  return {
    fetch: bridged as typeof fetch,
    /** Returns true when the message belonged to the relay, whether or not its request is still pending. */
    handle(raw) {
      if (!raw || typeof raw !== 'object' || !('kind' in raw) || typeof raw.kind !== 'string' || !raw.kind.startsWith('fetch-')) return false;
      const reply = netFetchReplySchema.safeParse(raw);
      if (!reply.success) return true;
      const request = pending.get(reply.data.fetchId);
      if (!request) return true; // Late replies after abort are dropped.
      const message = reply.data;
      if (message.kind === 'fetch-head') request.head(message);
      else if (message.kind === 'fetch-chunk') request.chunk(message.chunk);
      else if (message.kind === 'fetch-end') request.end();
      else request.error();
      return true;
    },
  };
}
