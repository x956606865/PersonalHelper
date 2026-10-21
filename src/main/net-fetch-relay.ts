import type { NetFetchReply, NetFetchRequest } from '../contracts/net-fetch-wire';

/** Hard cap independent of each caller's own limit; the worker normally aborts far earlier. */
const MAX_RELAY_BYTES = 32 * 1024 * 1024;
const FORWARDED_HEADERS = ['content-length', 'content-type'];

/**
 * Main-process side of the worker fetch relay. `fetchImpl` is Electron's net.fetch in the app, so requests follow
 * the system proxy. Only HTTPS GETs are relayed: net.fetch could otherwise read file: and custom protocols.
 */
export class NetFetchRelay {
  private readonly active = new Map<string, AbortController>();

  constructor(private readonly post: (reply: NetFetchReply) => void, private readonly fetchImpl: typeof fetch) {}

  start(request: NetFetchRequest): void {
    const { fetchId } = request;
    let url: URL;
    try { url = new URL(request.url); } catch { this.post({ kind: 'fetch-error', fetchId }); return; }
    if (url.protocol !== 'https:' || url.username || url.password) { this.post({ kind: 'fetch-error', fetchId }); return; }
    const controller = new AbortController();
    this.active.set(fetchId, controller);
    const { signal } = controller;
    void (async () => {
      try {
        const response = await this.fetchImpl(url.href, { method: 'GET', signal, headers: request.headers, redirect: request.redirect, credentials: 'omit' });
        if (signal.aborted) return;
        this.post({ kind: 'fetch-head', fetchId, status: response.status, statusText: response.statusText,
          headers: FORWARDED_HEADERS.flatMap((name) => { const value = response.headers.get(name); return value === null ? [] : [[name, value] as [string, string]]; }) });
        let bytes = 0;
        if (response.body) {
          const reader = response.body.getReader();
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done || signal.aborted) break;
              bytes += value.byteLength;
              if (bytes > MAX_RELAY_BYTES) throw new Error('Relayed body too large.');
              this.post({ kind: 'fetch-chunk', fetchId, chunk: value });
            }
          } finally { if (signal.aborted || bytes > MAX_RELAY_BYTES) void reader.cancel().catch(() => {}); }
        }
        if (!signal.aborted) this.post({ kind: 'fetch-end', fetchId });
      } catch {
        // The URL may hold a credential: report only that the request failed.
        if (!signal.aborted) this.post({ kind: 'fetch-error', fetchId });
      } finally { this.active.delete(fetchId); }
    })();
  }

  abort(fetchId: string): void {
    this.active.get(fetchId)?.abort();
    this.active.delete(fetchId);
  }

  closeAll(): void {
    for (const controller of this.active.values()) controller.abort();
    this.active.clear();
  }
}
