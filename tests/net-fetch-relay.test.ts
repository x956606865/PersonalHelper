import assert from 'node:assert/strict';
import test from 'node:test';
import { createBridgedFetch } from '../src/core/bridged-fetch';
import { NetFetchRelay } from '../src/main/net-fetch-relay';
import { netFetchAbortSchema, netFetchRequestSchema } from '../src/contracts/net-fetch-wire';

// Wires worker and main sides together the way TaskCore does, with structured cloning standing in for postMessage.
function connect(fetchImpl: typeof fetch) {
  let bridge!: ReturnType<typeof createBridgedFetch>;
  const relay = new NetFetchRelay((reply) => queueMicrotask(() => bridge.handle(structuredClone(reply))), fetchImpl);
  bridge = createBridgedFetch((message) => queueMicrotask(() => {
    const raw = structuredClone(message);
    const request = netFetchRequestSchema.safeParse(raw);
    if (request.success) relay.start(request.data); else relay.abort(netFetchAbortSchema.parse(raw).fetchId);
  }));
  return bridge.fetch;
}

test('relayed responses keep status, headers and streamed body, so caller limits still apply', async () => {
  const seen: { url: string; init?: RequestInit }[] = [];
  const fetcher = connect(async (input, init) => {
    seen.push({ url: String(input), init });
    const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode('BEGIN:VCAL')); c.enqueue(new TextEncoder().encode('ENDAR\r\n')); c.close(); } });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/calendar', 'content-length': '17', 'set-cookie': 'x=1' } });
  });
  const response = await fetcher('https://calendar.google.com/calendar/ical/a/private-b/basic.ics', { headers: { accept: 'text/calendar' }, redirect: 'error' });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-length'), '17');
  assert.equal(response.headers.get('set-cookie'), null, 'Only the headers callers read are forwarded.');
  assert.equal(await response.text(), 'BEGIN:VCALENDAR\r\n');
  assert.equal(seen.length, 1);
  assert.equal(new Headers(seen[0]!.init?.headers).get('accept'), 'text/calendar');
  assert.equal(seen[0]!.init?.redirect, 'error');
});

test('network failures, non-HTTPS addresses and aborts surface as fetch failures without the URL', async () => {
  const failing = connect(async () => { throw new Error('net::ERR_PROXY_CONNECTION_FAILED https://secret'); });
  await assert.rejects(failing('https://calendar.google.com/x.ics'), (error: unknown) => error instanceof TypeError && !String(error).includes('secret'));

  let called = false;
  const guarded = connect(async () => { called = true; return new Response('x'); });
  await assert.rejects(guarded('file:///etc/hosts'), TypeError);
  assert.equal(called, false, 'net.fetch must never be asked to read non-HTTPS URLs.');

  let mainSignal: AbortSignal | undefined;
  const hanging = connect((_input, init) => { mainSignal = init?.signal ?? undefined; return new Promise(() => {}); });
  const controller = new AbortController();
  const pending = hanging('https://calendar.google.com/slow.ics', { signal: controller.signal });
  await new Promise((resolve) => setTimeout(resolve, 10));
  controller.abort(new Error('timeout'));
  await assert.rejects(pending, /timeout/);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(mainSignal?.aborted, true, 'Aborting in the worker cancels the main-process request.');
});
