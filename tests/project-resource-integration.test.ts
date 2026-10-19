import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TaskStore } from '../src/core/task-store';
import type { Result } from '../src/contracts/result';
import type { CoreChangeEvent } from '../src/core/project-resource-ports';

const id = (n: number) => `71000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function take<T>(result: Result<T>): T { assert.ok(result.ok, JSON.stringify(result)); return result.value; }
test('milestone task view pages parent tasks and both project move paths unlink with events', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'reipanel-resources-'));
  const events: CoreChangeEvent[] = [];
  const store = new TaskStore({ databasePath: path.join(root, 'db.sqlite'), now: () => '2026-10-19T07:00:00.000Z',
    onResourceChanged: (event) => events.push(event) });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  take(store.createProject({ id: id(1), name: '第一项目' }));
  take(store.createProject({ id: id(2), name: '第二项目' }));
  take(store.createList({ id: id(3), name: '第二项目清单', projectId: id(2) }));
  for (const n of [10, 11]) take(store.create({ id: id(n), title: `任务 ${n}`, projectId: id(1) }));
  take(store.milestones.create({ id: id(20), projectId: id(1), title: '里程碑', taskIds: [id(10), id(11)] }));
  const first = take(store.list({ view: { kind: 'milestone', milestoneId: id(20) }, limit: 1 }));
  const second = take(store.list({ view: { kind: 'milestone', milestoneId: id(20) }, cursor: first.nextCursor, limit: 1 }));
  assert.deepEqual([...first.items, ...second.items].map((task) => task.id), [id(11), id(10)]);
  take(store.setProject({ id: id(10), expectedRevision: 1, projectId: id(2) }));
  take(store.setListMembership({ id: id(11), expectedRevision: 1, listId: id(3), member: true }));
  assert.deepEqual(take(store.milestones.get({ id: id(20) })).taskIds, []);
  assert.deepEqual(events.filter((event) => event.type === 'milestone.changed').map((event) => event.revision), [1, 2, 3]);
  assert.deepEqual(take(store.getProjectOverview({ id: id(1) })), { projectId: id(1), tasks: { open: 0, completed: 0, total: 0 }, milestones: { open: 1, achieved: 0, total: 1 } });
  assert.deepEqual(take(store.getProjectOverview({ id: id(2) })).tasks, { open: 2, completed: 0, total: 2 });
});
