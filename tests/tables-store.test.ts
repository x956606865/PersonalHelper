import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createTablesClient } from '../src/client/tables-client';
import { newTableEntityId } from '../src/contracts/tables';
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

  it('M2 (TABLE-R20 & R22): persists custom templates across store reloads and creates tables from built-in templates, custom templates, and CSV text', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'rei-tables-m2-'));
    try {
      const store1 = new FileTablesStore(root);
      const host1 = new TablesHost({
        store: store1,
        openExternal: async () => {},
        onChanged: () => {},
      });
      const client1 = createTablesClient({
        invoke: (op, input) => host1.request(op, input),
        onChanged: () => () => {},
      });

      const compRes = await client1.create({
        name: '2026 数码比价',
        template: 'comparison',
      });
      assert.ok(compRes.ok);
      assert.ok(compRes.value.columns.some((c) => c.name === '到手价'));

      const savedTpl = await client1.saveTemplate({
        tableId: compRes.value.id,
        name: '自用比价模板',
        description: '保留列与视图配置',
        includeRows: false,
      });
      assert.ok(savedTpl.ok);
      assert.equal(savedTpl.value.name, '自用比价模板');

      // Reload store from disk and verify custom template persists and instantiates
      const store2 = new FileTablesStore(root);
      const host2 = new TablesHost({
        store: store2,
        openExternal: async () => {},
        onChanged: () => {},
      });
      const client2 = createTablesClient({
        invoke: (op, input) => host2.request(op, input),
        onChanged: () => () => {},
      });

      const tplList = await client2.listTemplates();
      assert.ok(tplList.ok && tplList.value.length === 1);

      const fromCustom = await client2.create({
        name: '耳机比价表',
        customTemplateId: savedTpl.value.id,
      });
      assert.ok(fromCustom.ok);
      assert.equal(fromCustom.value.columns.length, compRes.value.columns.length);
      assert.equal(fromCustom.value.rows.length, 1, 'includeRows=false creates 1 clean starter row');

      const fromCsv = await client2.create({
        name: '账单导入表',
        csvImport: {
          csvText: '标题,金额,已结清\n宽带年费,¥1200,是\n云盘会员,¥198,否',
          hasHeader: true,
        },
      });
      assert.ok(fromCsv.ok);
      assert.equal(fromCsv.value.rows.length, 2);

      const delTpl = await client2.deleteTemplate(savedTpl.value.id);
      assert.ok(delTpl.ok);
      const tplListAfter = await client2.listTemplates();
      assert.ok(tplListAfter.ok && tplListAfter.value.length === 0);

      // Review c44b9c9 #14: Editing a row, then updating table name & projectId via updateMeta, then undoing row edit
      // must NOT revert the table name or projectId (including after reloading from disk)!
      const boundProjId = newTableEntityId();
      const rowEdit = await client2.apply(fromCsv.value.id, {
        kind: 'row.add',
        parentId: null,
        title: '临时新增行',
      });
      assert.ok(rowEdit.ok);
      assert.equal(rowEdit.value.rows.length, 3);

      const metaRes = await client2.updateMeta({
        tableId: fromCsv.value.id,
        name: '2026 正式年度账单',
        projectId: boundProjId,
      });
      assert.ok(metaRes.ok);
      assert.equal(metaRes.value.name, '2026 正式年度账单');
      assert.equal(metaRes.value.projectId, boundProjId);

      const undoRes = await client2.undo(fromCsv.value.id);
      assert.ok(undoRes.ok);
      assert.equal(undoRes.value.rows.length, 2, 'row edit is undone');
      assert.equal(undoRes.value.name, '2026 正式年度账单', '#14: undo must preserve updated table name');
      assert.equal(undoRes.value.projectId, boundProjId, '#14: undo must preserve updated projectId');

      const store3 = new FileTablesStore(root);
      const reopenedDoc = await store3.get(fromCsv.value.id);
      assert.ok(reopenedDoc.ok);
      assert.equal(reopenedDoc.value.name, '2026 正式年度账单', '#14: persisted doc on disk keeps updated name');
      assert.equal(reopenedDoc.value.projectId, boundProjId, '#14: persisted doc on disk keeps updated projectId');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
