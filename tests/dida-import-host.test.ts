import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { DidaImportHost } from '../src/main/dida-import-host';
import type { DidaImportHostPorts } from '../src/main/dida-import-host';
import { success } from '../src/contracts/result';

const LIST_ID = '5ed9c35822d424bad74ef764';
const tasks = [
  { id: 'b1', title: '生日 A', isAllDay: true, timeZone: 'Asia/Shanghai', startDate: '2027-10-18T16:00:00.000+0000',
    dueDate: '2027-10-18T16:00:00.000+0000', repeatFlag: 'RRULE:FREQ=YEARLY;INTERVAL=1', reminders: ['TRIGGER:P0DT9H0M0S'], etag: 'e1' },
  { id: 'b2', title: '生日 B', isAllDay: true, timeZone: 'Asia/Shanghai', startDate: '2027-09-29T00:00:00.000+0000',
    repeatFlag: 'LUNAR:FREQ=YEARLY;INTERVAL=1;BYMONTH=8;BYMONTHDAY=29' },
];

function setup(t: test.TestContext, responses: Record<string, () => Response>) {
  const root = path.resolve('.cache/dida-import'); mkdirSync(root, { recursive: true });
  const work = mkdtempSync(path.join(root, 'case-'));
  t.after(() => rmSync(work, { force: true, recursive: true }));
  const file = path.join(work, 'dida-import.json');
  const calls: { operation: string; input: Record<string, unknown> }[] = [];
  const requests: { url: string; init?: RequestInit }[] = [];
  const port = 18_000 + Math.floor(Math.random() * 2000);
  const ports: DidaImportHostPorts = {
    file, callbackPort: port, authTimeoutMs: 5000,
    fetch: (async (url: string, init?: RequestInit) => { requests.push({ url, init }); return (responses[url] ?? (() => new Response('', { status: 404 })))(); }) as typeof fetch,
    // Plays the browser: follows the authorize URL straight back to the local callback.
    openExternal: async (url) => {
      const state = new URL(url).searchParams.get('state')!;
      void fetch(`http://127.0.0.1:${port}/callback?code=the-code&state=${state}`);
    },
    core: async (operation, input) => {
      calls.push({ operation, input: input as Record<string, unknown> });
      return success({ revision: 1 });
    },
    now: () => new Date('2026-10-23T00:00:00.000Z'),
  };
  return { host: new DidaImportHost(ports), file, calls, requests };
}
const json = (body: unknown) => () => new Response(JSON.stringify(body), { status: 200 });

test('connect, choose a list, import once, and skip everything on the second run', async (t) => {
  const { host, file, calls, requests } = setup(t, {
    'https://dida365.com/oauth/token': json({ access_token: 'secret-token', expires_in: 15_552_000 }),
    'https://api.dida365.com/open/v1/project': json([{ id: LIST_ID, name: '生日提醒', kind: 'TASK' }, { id: 'n1', name: '笔记', kind: 'NOTE' }]),
    [`https://api.dida365.com/open/v1/project/${LIST_ID}/data`]: json({ project: {}, tasks, columns: [] }),
  });
  assert.equal((await host.request('didaImport.connect', {})).ok, false, 'needs credentials first');
  await host.request('didaImport.setCredentials', { clientId: 'client-abcdef', clientSecret: 'client-secret' });
  const connected = await host.request('didaImport.connect', {});
  assert.ok(connected.ok);
  assert.deepEqual(connected.value, { configured: true, maskedClientId: 'cli***def', connected: true,
    expiresAt: '2027-04-21T00:00:00.000Z', importedCount: 0, redirectUri: 'http://127.0.0.1:8522/callback' });
  // TODO-R70: secrets stay in an owner-only file and never in a reply.
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.doesNotMatch(JSON.stringify(connected), /secret/);
  assert.match(String(requests[0]!.init!.body), /code=the-code/);

  const lists = await host.request('didaImport.listRemoteLists', {});
  assert.deepEqual(lists.ok && lists.value, [{ id: LIST_ID, name: '生日提醒', closed: false, target: 'skip' }]);
  await host.request('didaImport.setListTarget', { listId: LIST_ID, target: 'calendar' });
  // A list later deleted in Dida stays in the targets file but must not abort the run.
  await host.request('didaImport.setListTarget', { listId: 'deleted-list', target: 'task' });

  const first = await host.request('didaImport.run', {});
  assert.ok(first.ok);
  assert.deepEqual({ ...first.value, skipped: undefined }, { created: { calendar: 2, task: 0 }, existing: 0, remindersDropped: 1, failures: [], failed: 0, skipped: undefined });
  assert.equal(calls.length, 2);
  assert.equal(calls[0]!.operation, 'calendarEvents.create');
  assert.deepEqual(calls[0]!.input.time, { kind: 'all-day', startDate: '2027-10-19', endDate: '2027-10-19' });
  assert.equal(requests.at(-1)!.init!.headers && (requests.at(-1)!.init!.headers as Record<string, string>).Authorization, 'Bearer secret-token');

  const second = await host.request('didaImport.run', {});
  assert.ok(second.ok);
  assert.equal((second.value as { existing: number }).existing, 2);
  assert.equal(calls.length, 2, 'TODO-R68: never created twice');
  assert.equal(Object.keys(JSON.parse(readFileSync(file, 'utf8')).imported).length, 2);
});

test('a rejected token is forgotten and reported as expired', async (t) => {
  const { host } = setup(t, {
    'https://dida365.com/oauth/token': json({ access_token: 'secret-token', expires_in: 3600 }),
    'https://api.dida365.com/open/v1/project': () => new Response('', { status: 401 }),
  });
  await host.request('didaImport.setCredentials', { clientId: 'client-abcdef', clientSecret: 'client-secret' });
  assert.ok((await host.request('didaImport.connect', {})).ok);
  const lists = await host.request('didaImport.listRemoteLists', {});
  assert.equal(!lists.ok && lists.error.code === 'DIDA_UNAVAILABLE' && lists.error.reason, 'expired');
  const status = await host.request('didaImport.getStatus', {});
  assert.equal(status.ok && (status.value as { connected: boolean }).connected, false);
});
