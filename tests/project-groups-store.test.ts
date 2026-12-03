import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createProjectGroupsClient } from '../src/client/project-groups-client';
import type { ProjectGroup } from '../src/contracts/project-groups';
import { PROJECT_GROUPS_CHANGED_CHANNEL } from '../src/contracts/project-groups-wire';
import { ProjectGroupsHost } from '../src/main/project-groups-host';
import { FileProjectGroupsStore } from '../src/main/project-groups-store';
import { createMockProjectGroups } from '../src/mocks/project-groups';

const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const P3 = '33333333-3333-4333-8333-333333333333';
const G1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const G2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

test('FileProjectGroupsStore handles CRUD, ordering, and corrupted file recovery', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'reipanel-project-groups-'));
  try {
    const file = path.join(dir, 'project-groups.json');
    const store = new FileProjectGroupsStore(file);

    assert.deepEqual(await store.list(), []);

    const created1 = await store.create({
      id: G1,
      name: '核心电商组',
      projectIds: [P1, P2],
      primaryProjectId: P1,
      hiddenTabs: ['tables'],
    });
    assert.equal(created1.ok, true);

    const created2 = await store.create({
      id: G2,
      name: '共享中台组',
      projectIds: [P2, P3],
      primaryProjectId: P2,
    });
    assert.equal(created2.ok, true);

    // Non-exclusive project membership: P2 can belong to both G1 and G2.
    const listed = await store.list();
    assert.deepEqual(listed.map((g) => g.id), [G1, G2]);

    const reordered = await store.reorder({ groupIds: [G2, G1] });
    assert.equal(reordered.ok, true);
    if (reordered.ok) assert.deepEqual(reordered.value.map((g) => g.id), [G2, G1]);

    const updated = await store.update({
      id: G1,
      name: '核心电商组（升级）',
      projectIds: [P2, P1],
      primaryProjectId: P2,
      hiddenTabs: [],
    });
    assert.equal(updated.ok, true);
    if (updated.ok) {
      assert.equal(updated.value.name, '核心电商组（升级）');
      assert.equal(updated.value.primaryProjectId, P2);
      assert.deepEqual(updated.value.hiddenTabs, []);
    }

    const deleted = await store.delete({ id: G2 });
    assert.equal(deleted.ok, true);
    assert.deepEqual((await store.list()).map((g) => g.id), [G1]);

    // Corrupted JSON falls back to an empty list on a fresh store instance.
    await writeFile(file, '{broken-json', 'utf8');
    const recoveredStore = new FileProjectGroupsStore(file);
    assert.deepEqual(await recoveredStore.list(), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('ProjectGroupsHost + Client wire roundtrip matches Mock behavior and broadcasts changes', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'reipanel-project-groups-host-'));
  try {
    const file = path.join(dir, 'project-groups.json');
    const listeners = new Set<(payload: unknown) => void>();
    const host = new ProjectGroupsHost({
      store: new FileProjectGroupsStore(file),
      broadcast: (channel, payload) => {
        if (channel === PROJECT_GROUPS_CHANGED_CHANNEL) {
          for (const listener of listeners) listener(payload);
        }
      },
    });
    const client = createProjectGroupsClient({
      invoke: (operation, input) => host.request(operation, input),
      onChanged: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    });

    const events: ProjectGroup[][] = [];
    const off = client.subscribe((groups) => events.push(groups));

    const res = await client.create({
      id: G1,
      name: '前后端联调组',
      projectIds: [P1, P2],
      primaryProjectId: P1,
    });
    assert.equal(res.ok, true);
    assert.equal(events.length, 1);
    assert.equal(events[0]?.[0]?.name, '前后端联调组');

    const mock = createMockProjectGroups();
    const mockRes = await mock.create({
      id: G1,
      name: '前后端联调组',
      projectIds: [P1, P2],
      primaryProjectId: P1,
    });
    assert.equal(mockRes.ok, true);
    const mockList = await mock.list();
    const realList = await client.list();
    assert.equal(mockList.ok && realList.ok, true);
    if (mockList.ok && realList.ok) {
      assert.equal(mockList.value[0]?.name, realList.value[0]?.name);
      assert.deepEqual(mockList.value[0]?.projectIds, realList.value[0]?.projectIds);
    }

    off();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('group shares survive legacy edits, validate direction and scope, and are revoked when a member leaves', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rei-group-shares-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const file = path.join(dir,'project-groups.json');
  const input = {id:G1, name:'交易项目组', projectIds:[P1,P2], primaryProjectId:P1};
  await writeFile(file, JSON.stringify({version:1,groups:[{...input,hiddenTabs:[],updatedAt:new Date().toISOString()}]}));
  const store = new FileProjectGroupsStore(file);
  assert.deepEqual((await store.list())[0]?.apiShares ?? [], []);
  const share = {sourceProjectId:P1, consumerProjectId:P2, folderIds:[P3]};
  const persisted = await store.update({...input, apiShares:[share]});
  assert.equal(persisted.ok, true);
  assert.deepEqual((await new FileProjectGroupsStore(file).list())[0]?.apiShares,[share]);
  for (const apiShares of [[{...share,consumerProjectId:P1}],[{...share,sourceProjectId:P3}],
    [{...share,folderIds:[]}],[share,share]]) {
    assert.equal((await store.update({...input,apiShares})).ok,false);
  }
  await store.update({...input, name:'交易服务'});
  assert.deepEqual((await store.list())[0]?.apiShares,[share]);
  await store.update({...input, projectIds:[P1]});
  await store.update(input);
  assert.deepEqual((await store.list())[0]?.apiShares,[]);
});
