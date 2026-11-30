import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createTablesClient } from '../src/client/tables-client';
import { FileTablesStore } from '../src/main/tables-store';
import { TablesHost } from '../src/main/tables-host';
import { createMockTablesClient } from '../src/mocks/tables';

describe('FileTablesStore & TablesHost persistence and wire roundtrip', () => {
  it('seeds starter table once, persists commands across reloads, duplicates hierarchy cleanly, and never re-seeds after removing all tables', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'rei-tables-test-'));
    try {
      const store1 = new FileTablesStore(root);
      const initial = await store1.list();
      assert.equal(initial.length, 1);
      assert.equal(initial[0]!.name, '日常整理示例');

      const openedUrls: string[] = [];
      let changedCount = 0;
      const host = new TablesHost({
        store: store1,
        openExternal: async (url) => { openedUrls.push(url); },
        onChanged: () => { changedCount++; },
      });

      const client = createTablesClient({
        invoke: (op, input) => host.request(op, input),
        onChanged: () => () => {},
      });

      // Create a custom table, add a parent + child row, and duplicate it
      const created = await client.create({ name: '数码比价清单', group: '购物清单' });
      assert.ok(created.ok);
      assert.equal(changedCount, 1);

      const parentId = created.value.rows[0]!.id;
      const withChild = await client.apply(created.value.id, {
        kind: 'row.add',
        parentId,
        title: 'Mac mini M4 底座',
      });
      assert.ok(withChild.ok);
      assert.equal(withChild.value.rows.length, 2);

      const duplicated = await client.duplicate(created.value.id);
      assert.ok(duplicated.ok);
      assert.equal(duplicated.value.name, '数码比价清单 副本');
      assert.notEqual(duplicated.value.id, created.value.id);
      const dupChild = duplicated.value.rows.find((r) => r.parentId !== null);
      assert.ok(dupChild, 'duplicated table preserves parent-child relation');
      assert.ok(
        duplicated.value.rows.some((r) => r.id === dupChild.parentId),
        'duplicated child points to remapped parent id inside the copy',
      );

      // URL safety check on openLink
      const badLink = await client.openLink('javascript:alert(1)');
      assert.equal(badLink.ok, false);
      const goodLink = await client.openLink('https://example.com/spec');
      assert.equal(goodLink.ok, true);
      assert.deepEqual(openedUrls, ['https://example.com/spec']);

      // Re-open store from disk to verify durability
      const store2 = new FileTablesStore(root);
      const reloadedList = await store2.list();
      assert.equal(reloadedList.length, 3);

      // Delete all tables and ensure reload stays empty (no unwanted re-seeding)
      for (const item of reloadedList) {
        const res = await store2.remove(item.id);
        assert.ok(res.ok);
      }
      const store3 = new FileTablesStore(root);
      assert.equal((await store3.list()).length, 0);

      // Corrupted table file should not crash list()
      await writeFile(path.join(root, 'corrupt.json'), '{bad json');
      assert.equal((await store3.list()).length, 0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('provides an isomorphic in-memory mock client with identical behavior', async () => {
    const mock = createMockTablesClient();
    const list = await mock.list();
    assert.ok(list.ok && list.value.length === 1);
    const updated = await mock.updateMeta({ tableId: list.value[0]!.id, name: '我的主表' });
    assert.ok(updated.ok && updated.value.name === '我的主表');
  });

  it('M1 (TABLE-R15): persists undo and redo across FileTablesStore & TablesHost and updates summary rowCount', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'rei-tables-undo-'));
    try {
      const store = new FileTablesStore(root);
      const host = new TablesHost({
        store,
        openExternal: async () => {},
        onChanged: () => {},
      });
      const client = createTablesClient({
        invoke: (op, input) => host.request(op, input),
        onChanged: () => () => {},
      });

      const list0 = await client.list();
      assert.ok(list0.ok);
      const starterId = list0.value[0]!.id;
      const origCount = list0.value[0]!.rowCount;

      const hist0 = await client.history(starterId);
      assert.ok(hist0.ok);
      assert.deepEqual(hist0.value, { canUndo: false, canRedo: false });

      const doc0 = await client.get(starterId);
      assert.ok(doc0.ok);
      const parentRow = doc0.value.rows.find((r) => r.parentId === null)!;

      // Cascade delete parent row (1 parent + 3 children = 4 rows removed)
      const afterDel = await client.apply(starterId, { kind: 'row.delete', rowId: parentRow.id });
      assert.ok(afterDel.ok);
      assert.equal(afterDel.value.rows.length, origCount - 4);

      const histAfterDel = await client.history(starterId);
      assert.ok(histAfterDel.ok && histAfterDel.value.canUndo && !histAfterDel.value.canRedo);

      // Undo restores all 4 rows AND updates index summary rowCount
      const undone = await client.undo(starterId);
      assert.ok(undone.ok);
      assert.equal(undone.value.rows.length, origCount);
      const listAfterUndo = await client.list();
      assert.ok(listAfterUndo.ok && listAfterUndo.value[0]!.rowCount === origCount);

      // Redo re-applies the cascade delete
      const redone = await client.redo(starterId);
      assert.ok(redone.ok);
      assert.equal(redone.value.rows.length, origCount - 4);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
