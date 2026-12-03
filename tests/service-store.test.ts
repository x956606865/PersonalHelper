import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { TaskStore } from '../src/core/task-store';
import type { CoreChangeEvent } from '../src/core/project-resource-ports';
import type { Result } from '../src/contracts/result';

const id = (n: number) => '5e100000-0000-4000-8000-' + String(n).padStart(12, '0');
const take = <T>(result: Result<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };
const error = (result: Result<unknown>) => { if (result.ok) assert.fail('Expected rejection'); return result.error; };
const started = '2026-10-21T02:00:00.000Z';
const session = id(900), previousSession = id(901);

function setup(t: TestContext) {
  const root = path.resolve('.cache/service-unit'); mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(path.join(root, 'database-'));
  t.after(() => rmSync(directory, { force: true, recursive: true }));
  const databasePath = path.join(directory, 'tasks.sqlite');
  const events: CoreChangeEvent[] = [];
  const open = () => new TaskStore({ databasePath, timeZone: () => 'UTC', onResourceChanged: event => events.push(event) });
  let store = open();
  t.after(() => store.close());
  take(store.createProject({ id: id(1), name: '项目 A' }));
  take(store.createProject({ id: id(2), name: '项目 B' }));
  return { get store() { return store; }, events, reopen: () => { store.close(); store = open(); } };
}
const service = (n: number, projectId = id(1), actions = [{ id: id(n + 50), name: '构建', command: 'npm run build' }]) => ({
  id: id(n), projectId, name: ` 服务 ${n} `, startCommand: 'npm run dev', stopCommand: null, directory: '/tmp/project',
  ports: [3000], actions,
});
const run = (runId: number, serviceId: number, sessionId = session, actionId: string | null = null) => ({
  runId: id(runId), serviceId: id(serviceId), actionId, sessionId, pid: 4242 + runId, pgid: 4242 + runId,
  startMarker: 'Tue Oct 21 10:00:00 2026', stopCommand: actionId ? null : 'docker compose down', startedAt: started,
});

test('service definitions are project scoped, ordered, revision guarded and announce committed changes', (t) => {
  const { store, events } = setup(t);
  const created = take(store.services.create(service(10)));
  assert.deepEqual(created, { id: id(10), projectId: id(1), name: '服务 10', autoStart: false, kind: 'foreground', startCommand: 'npm run dev', stopCommand: null,
    statusCommand: null, directory: '/tmp/project', ports: [3000], environment: { variables: [], path: [] }, actions: [{ id: id(60), name: '构建', command: 'npm run build' }], position: 0, revision: 1 });
  take(store.services.create(service(11)));
  take(store.services.create(service(12, id(2))));
  assert.equal(error(store.services.create(service(10))).code, 'SERVICE_ALREADY_EXISTS');
  assert.equal(error(store.services.create(service(13, id(99)))).code, 'PROJECT_NOT_FOUND');
  assert.deepEqual(take(store.services.list({ projectId: id(1) })).map(item => [item.id, item.position]), [[id(10), 0], [id(11), 1]]);

  // Two windows editing from revision 1: only the first wins; a no-op keeps the revision.
  const saved = take(store.services.update({ id: id(10), expectedRevision: 1, changes: { ports: [3000, 9229], stopCommand: 'kill-dev' } }));
  assert.deepEqual([saved.revision, saved.ports, saved.stopCommand], [2, [3000, 9229], 'kill-dev']);
  assert.equal(error(store.services.update({ id: id(10), expectedRevision: 1, changes: { name: '旧窗口' } })).code, 'SERVICE_CONFLICT');
  assert.equal(take(store.services.update({ id: id(10), expectedRevision: 2, changes: { ports: [3000, 9229] } })).revision, 2);

  const actions = [{ id: id(70), name: '清缓存', command: 'rm -rf .cache' }, { id: id(60), name: '构建产物', command: 'npm run build' }];
  assert.deepEqual(take(store.services.update({ id: id(10), expectedRevision: 2, changes: { actions } })).actions, actions);
  // An action ID that belongs to another service cannot be claimed.
  assert.equal(error(store.services.update({ id: id(11), expectedRevision: 1,
    changes: { actions: [{ id: id(70), name: '偷用', command: 'x' }] } })).code, 'VALIDATION_ERROR');

  const order = take(store.services.list({ projectId: id(1) })).map(item => ({ id: item.id, expectedRevision: item.revision }));
  assert.deepEqual(take(store.services.reorder({ projectId: id(1), services: [...order].reverse() })).map(item => item.id), [id(11), id(10)]);
  assert.equal(error(store.services.reorder({ projectId: id(1), services: order })).code, 'SERVICE_ORDER_CONFLICT');
  assert.equal(error(store.services.reorder({ projectId: id(1), services: [order[0]!] })).code, 'SERVICE_ORDER_CONFLICT');

  assert.deepEqual(events.map(event => event.type === 'services.changed' && [event.reason, event.serviceId]),
    [['created', id(10)], ['created', id(11)], ['created', id(12)], ['updated', id(10)], ['updated', id(10)], ['reordered', null]]);
});

test('run records survive reopening, block deletion and mark earlier sessions as orphans', (t) => {
  const context = setup(t);
  take(context.store.services.create(service(20)));
  take(context.store.services.create(service(21)));
  const plan = take(context.store.services.prepareRun({ serviceId: id(20), actionId: null, sessionId: session }));
  assert.deepEqual(plan, { serviceId: id(20), projectId: id(1), actionId: null, kind: 'foreground', command: 'npm run dev', stopCommand: null,
    directory: '/tmp/project', environment: { variables: [], path: [] } });
  assert.equal(take(context.store.services.prepareRun({ serviceId: id(20), actionId: id(70), sessionId: session })).command, 'npm run build');
  assert.equal(error(context.store.services.prepareRun({ serviceId: id(20), actionId: id(99), sessionId: session })).code, 'SERVICE_ACTION_NOT_FOUND');

  take(context.store.services.recordRun(run(1, 20, previousSession)));
  take(context.store.services.recordRun(run(2, 21, session, id(71))));
  take(context.store.services.recordRun(run(2, 21, session, id(71))));
  assert.equal(error(context.store.services.recordRun({ ...run(3, 20), pgid: 1 })).code, 'VALIDATION_ERROR');
  context.reopen();
  assert.deepEqual(take(context.store.services.listRuns({})).map(item => [item.runId, item.sessionId, item.stopCommand]),
    [[id(1), previousSession, 'docker compose down'], [id(2), session, null]]);

  const orphaned = error(context.store.services.prepareRun({ serviceId: id(20), actionId: null, sessionId: session }));
  assert.deepEqual([orphaned.code, 'reason' in orphaned && orphaned.reason], ['SERVICE_BUSY', 'orphaned']);
  // The same session's own records are main's business, not orphans.
  assert.equal(take(context.store.services.prepareRun({ serviceId: id(21), actionId: null, sessionId: session })).serviceId, id(21));

  const deleting = error(context.store.services.delete({ id: id(20), expectedRevision: 1 }));
  assert.deepEqual([deleting.code, 'reason' in deleting && deleting.reason], ['SERVICE_BUSY', 'running']);
  const removing = error(context.store.services.update({ id: id(21), expectedRevision: 1, changes: { actions: [] } }));
  assert.deepEqual([removing.code, 'reason' in removing && removing.reason], ['SERVICE_BUSY', 'action_running']);
  // Editing the running action itself is allowed and takes effect next time (SERVICE-R20).
  assert.equal(take(context.store.services.update({ id: id(21), expectedRevision: 1,
    changes: { actions: [{ id: id(71), name: '新构建', command: 'npm run build:all' }] } })).revision, 2);

  take(context.store.services.deleteRun({ runId: id(1) }));
  take(context.store.services.deleteRun({ runId: id(1) }));
  take(context.store.services.prepareRun({ serviceId: id(20), actionId: null, sessionId: session }));
  assert.deepEqual(take(context.store.services.delete({ id: id(20), expectedRevision: 1 })), { id: id(20), projectId: id(1) });
  assert.equal(error(context.store.services.list({ projectId: id(99) })).code, 'PROJECT_NOT_FOUND');
});

test('archived projects keep services and their stop path but cannot start them', (t) => {
  const { store } = setup(t);
  take(store.services.create(service(30)));
  take(store.services.recordRun(run(4, 30)));
  const project = take(store.getProject({ id: id(1) }));
  take(store.setProjectArchived({ id: id(1), expectedRevision: project.revision, archived: true }));
  for (const actionId of [null, id(80)])
    assert.equal(error(store.services.prepareRun({ serviceId: id(30), actionId, sessionId: session })).code, 'SERVICE_PROJECT_ARCHIVED');
  assert.equal(take(store.services.list({ projectId: id(1) })).length, 1);
  take(store.services.deleteRun({ runId: id(4) }));
  assert.deepEqual(take(store.services.listRuns({})), []);
});
