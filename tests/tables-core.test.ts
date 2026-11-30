import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { tableDocumentSchema, newTableEntityId } from '../src/contracts/tables';
import { initialRanks, rankBetween } from '../src/core/tables-rank';
import { COLUMN_SPECS, computeColumnRollup, formatCellPlainText, normalizeCellValue } from '../src/core/tables-columns';
import { applyTableCommand, countDescendantRows, createBlankTable, createStarterTable } from '../src/core/tables-commands';
import { TableHistoryStack } from '../src/core/tables-history';
import { exportTableAsCsv, exportTableAsMarkdown, projectTableView } from '../src/core/tables-projection';

const NOW = '2026-11-30T01:40:00.000Z';

describe('tables-rank fractional indexing', () => {
  it('generates strictly ascending ranks and inserts repeatedly between neighbors', () => {
    const seeds = initialRanks(4);
    assert.equal(seeds.length, 4);
    for (let i = 1; i < seeds.length; i++) {
      assert.ok(seeds[i - 1]! < seeds[i]!, `${seeds[i - 1]} should sort before ${seeds[i]}`);
    }

    let left = seeds[0]!;
    const right = seeds[1]!;
    for (let step = 0; step < 30; step++) {
      const mid = rankBetween(left, right);
      assert.ok(left < mid && mid < right, `step ${step}: ${left} < ${mid} < ${right}`);
      left = mid;
    }
    const beforeAll = rankBetween(null, seeds[0]!);
    assert.ok(beforeAll < seeds[0]!);
    const afterAll = rankBetween(seeds[3]!, null);
    assert.ok(seeds[3]! < afterAll);
  });

  it('Review #10: preserves strict ascending order across 1,200 sequential tail appends without key collision', () => {
    const keys: string[] = [];
    let prev: string | null = null;
    for (let i = 0; i < 1200; i++) {
      const next = rankBetween(prev, null);
      if (prev !== null) {
        assert.ok(prev < next, `append #${i}: expected ${prev} < ${next}`);
      }
      keys.push(next);
      prev = next;
    }
    assert.equal(new Set(keys).size, 1200, 'all 1,200 sequential keys must be unique');
  });
});

describe('tables-columns registry', () => {
  it('normalizes cell values, formats currency/percent, and computes rollups', () => {
    const priceCol = {
      id: newTableEntityId(),
      name: '预算',
      type: 'number' as const,
      width: 120,
      rollup: 'sum' as const,
      numberFormat: 'currency' as const,
    };
    assert.equal(normalizeCellValue(priceCol, ' 128.5 '), 128.5);
    assert.equal(normalizeCellValue(priceCol, 'not-a-number'), null);
    assert.equal(formatCellPlainText(priceCol, 1280), '¥1,280');
    assert.equal(computeColumnRollup(priceCol, [200, null, 350.5], 'sum'), '¥550.5');

    const doneCol = {
      id: newTableEntityId(),
      name: '完成',
      type: 'checkbox' as const,
      width: 100,
      rollup: 'checkedPercent' as const,
    };
    assert.equal(computeColumnRollup(doneCol, [true, false, true, true], 'checkedPercent'), '3/4 (75%)');
    assert.ok(COLUMN_SPECS.select.operators.includes('eq'));
  });
});

describe('tables-commands pure reducer', () => {
  it('creates schema-valid starter and blank tables', () => {
    const starter = createStarterTable({ id: newTableEntityId(), now: NOW });
    assert.ok(tableDocumentSchema.safeParse(starter).success);
    assert.ok(starter.rows.some((row) => row.parentId !== null), 'starter table should demonstrate sub-rows');

    const blank = createBlankTable({ id: newTableEntityId(), name: '阅读书单', now: NOW });
    assert.ok(tableDocumentSchema.safeParse(blank).success);
    assert.equal(blank.name, '阅读书单');
  });

  it('supports indent, outdent, cycle-safe move, cascade delete, and clean column deletion', () => {
    let doc = createBlankTable({ id: newTableEntityId(), name: '年度采购', now: NOW });
    const r1 = doc.rows[0]!.id;
    const add2 = applyTableCommand(doc, { kind: 'row.add', afterRowId: r1, title: '电子设备' }, NOW);
    assert.ok(add2.ok);
    doc = add2.value;
    const r2 = doc.rows.find((r) => r.title === '电子设备')!.id;

    const add3 = applyTableCommand(doc, { kind: 'row.add', afterRowId: r2, title: '显示器支架' }, NOW);
    assert.ok(add3.ok);
    doc = add3.value;
    const r3 = doc.rows.find((r) => r.title === '显示器支架')!.id;

    // Indent r2 under r1, and r3 under r2 (3 levels: r1 -> r2 -> r3)
    const indent2 = applyTableCommand(doc, { kind: 'row.indent', rowId: r2 }, NOW);
    assert.ok(indent2.ok);
    doc = indent2.value;
    assert.equal(doc.rows.find((r) => r.id === r2)?.parentId, r1);

    const move3 = applyTableCommand(doc, { kind: 'row.move', rowId: r3, parentId: r2, beforeRowId: null }, NOW);
    assert.ok(move3.ok);
    doc = move3.value;
    assert.equal(doc.rows.find((r) => r.id === r3)?.parentId, r2);

    // Cycle check: moving r1 under its grandchild r3 must fail cleanly
    const cycleAttempt = applyTableCommand(doc, { kind: 'row.move', rowId: r1, parentId: r3, beforeRowId: null }, NOW);
    assert.equal(cycleAttempt.ok, false);

    // Outdent r3 promotes it from r2's child to r2's sibling (parent becomes r1)
    const outdent3 = applyTableCommand(doc, { kind: 'row.outdent', rowId: r3 }, NOW);
    assert.ok(outdent3.ok);
    doc = outdent3.value;
    assert.equal(doc.rows.find((r) => r.id === r3)?.parentId, r1);

    // Deleting a column removes cell entries and view references cleanly
    const colToRemove = doc.columns[0]!.id;
    const viewId = doc.views[0]!.id;
    const withGroup = applyTableCommand(doc, { kind: 'view.update', viewId, groupBy: [colToRemove] }, NOW);
    assert.ok(withGroup.ok);
    const afterColDelete = applyTableCommand(withGroup.value, { kind: 'column.delete', columnId: colToRemove }, NOW);
    assert.ok(afterColDelete.ok);
    assert.equal(afterColDelete.value.views[0]!.groupBy.length, 0);
    assert.ok(afterColDelete.value.rows.every((r) => !(colToRemove in r.cells)));

    // Cascade delete r1 removes r1, r2, and r3
    const deleted = applyTableCommand(afterColDelete.value, { kind: 'row.delete', rowId: r1 }, NOW);
    assert.ok(deleted.ok);
    assert.equal(deleted.value.rows.length, 0);
  });
});

describe('tables-projection tree, rollups, multi-level grouping, board, and exports', () => {
  it('computes bottom-up parent rollups, preserves ancestors on child search, and projects 2-level groups & board', () => {
    const starter = createStarterTable({ id: newTableEntityId(), now: NOW });
    const view = starter.views[0]!;
    const projected = projectTableView(starter, view, '');

    assert.ok(projected.flatRows.length >= 5);
    const parentNode = projected.flatRows.find((item) => item.depth === 0 && item.childCount > 0);
    assert.ok(parentNode, 'expected at least one root parent with sub-rows');
    const amountCol = starter.columns.find((c) => c.type === 'number')!;
    assert.ok(parentNode.rollups[amountCol.id]?.startsWith('¥'), 'parent row should compute currency sum rollup');

    // Tree-aware search: searching a nested child title keeps its root parent visible
    const childNode = projected.flatRows.find((item) => item.depth > 0)!;
    const searched = projectTableView(starter, view, childNode.row.title);
    assert.ok(searched.flatRows.some((item) => item.row.id === childNode.row.id));
    assert.ok(searched.flatRows.some((item) => item.row.id === childNode.row.parentId));

    // 2-level grouping
    const selectCols = starter.columns.filter((c) => c.type === 'select');
    assert.ok(selectCols.length >= 2);
    const groupedView = { ...view, groupBy: [selectCols[0]!.id, selectCols[1]!.id] };
    const grouped = projectTableView(starter, groupedView, '');
    assert.ok(grouped.groups.length >= 1);
    assert.ok(grouped.groups[0]!.subgroups.length >= 1);

    // Board view projection
    const boardView = { ...view, kind: 'board' as const, boardColumnId: selectCols[0]!.id };
    const board = projectTableView(starter, boardView, '');
    assert.ok(board.boardLanes.length >= 2);

    // CSV & Markdown exports
    const csv = exportTableAsCsv(starter, projected);
    const md = exportTableAsMarkdown(starter, projected);
    assert.ok(csv.includes(starter.columns[0]!.name));
    assert.ok(md.includes('|'));
  });

  it('Review #2, #6, #7, #8, #9 & #10: preserves labels across select<->text conversions, rejects invalid numbers without erasing, sums 3-level intermediate amounts, keeps collapsed group totals, and exports board cards only', () => {
    let doc = createStarterTable({ id: newTableEntityId(), now: NOW });
    const statusCol = doc.columns.find((c) => c.name === '状态')!;
    const costCol = doc.columns.find((c) => c.name === '年度开销')!;
    const catCol = doc.columns.find((c) => c.name === '分类')!;

    // #2: select -> text preserves human-readable label ("长期保留", never UUID), and text -> select restores selectable options!
    const toText = applyTableCommand(doc, { kind: 'column.update', columnId: statusCol.id, type: 'text' }, NOW);
    assert.ok(toText.ok);
    const icloudRowText = toText.value.rows.find((r) => r.title.includes('iCloud+'))!;
    assert.equal(icloudRowText.cells[statusCol.id], '长期保留', '#2a: select->text must save option label, not UUID');

    const backToSelect = applyTableCommand(toText.value, { kind: 'column.update', columnId: statusCol.id, type: 'select' }, NOW);
    assert.ok(backToSelect.ok);
    const restoredCol = backToSelect.value.columns.find((c) => c.id === statusCol.id)!;
    const restoredRow = backToSelect.value.rows.find((r) => r.title.includes('iCloud+'))!;
    const restoredOpt = restoredCol.options?.find((o) => o.id === restoredRow.cells[statusCol.id]);
    assert.equal(restoredOpt?.label, '长期保留', '#2b: text->select must restore matching option so cell is not empty');

    // #6: invalid number ("816元") must reject and keep original 816, while empty string ("") clears the cell
    const icloudOrig = doc.rows.find((r) => r.title.includes('iCloud+'))!;
    const badNum = applyTableCommand(
      doc,
      { kind: 'row.updateCell', rowId: icloudOrig.id, columnId: costCol.id, value: '816元' },
      NOW,
    );
    assert.equal(badNum.ok, false, '#6: invalid number input must fail validation instead of erasing value');

    // #7: 3-level hierarchy where middle row has 80 and child has 20 -> root & footer both include 80 + 20 = 100!
    let threeDoc = createBlankTable({ id: newTableEntityId(), name: '三级预算', now: NOW });
    const budgetCol = threeDoc.columns.find((c) => c.type === 'number')!;
    const rootId = threeDoc.rows[0]!.id;
    const midRes = applyTableCommand(
      threeDoc,
      { kind: 'row.add', parentId: rootId, title: '中间项', cells: { [budgetCol.id]: 80 } },
      NOW,
    );
    assert.ok(midRes.ok);
    threeDoc = midRes.value;
    const midId = threeDoc.rows.find((r) => r.title === '中间项')!.id;
    const leafRes = applyTableCommand(
      threeDoc,
      { kind: 'row.add', parentId: midId, title: '叶子项', cells: { [budgetCol.id]: 20 } },
      NOW,
    );
    assert.ok(leafRes.ok);
    threeDoc = leafRes.value;
    const threeProj = projectTableView(threeDoc, threeDoc.views[0]!, '');
    const rootProj = threeProj.flatRows.find((r) => r.row.id === rootId)!;
    assert.equal(rootProj.rollups[budgetCol.id], '¥100', '#7a: ancestor rollup must include intermediate row amount');
    assert.equal(threeProj.footerSummaries[budgetCol.id], '¥100', '#7b: footer rollup must include intermediate row amount');

    // #8: collapsing parent row in grouped view must NOT clear group summary amount!
    const groupedView = { ...doc.views[0]!, groupBy: [catCol.id] };
    const rootSubs = doc.rows.find((r) => r.title === '数字订阅与云服务总览')!;
    const collapsedRes = applyTableCommand(doc, { kind: 'row.toggleCollapsed', rowId: rootSubs.id }, NOW);
    assert.ok(collapsedRes.ok);
    const collapsedGrouped = projectTableView(collapsedRes.value, groupedView, '');
    const lifeGroup = collapsedGrouped.groups.find((g) => g.label === '居家与订阅')!;
    assert.equal(lifeGroup.summaries[costCol.id], '¥1,272', '#8: collapsing parent must keep group summary ¥1,272');

    // #9: board export (CSV & Markdown) exports only the 3 cards shown on the board, not hidden sub-rows!
    const boardView = doc.views.find((v) => v.kind === 'board')!;
    const boardProj = projectTableView(doc, boardView, '');
    const boardCsvLines = exportTableAsCsv(doc, boardProj).trim().split('\n');
    assert.equal(boardCsvLines.length, 1 + 3, '#9a: board CSV must have 1 header + 3 visible cards');
    const boardMd = exportTableAsMarkdown(doc, boardProj);
    assert.ok(!boardMd.includes('iCloud+ 2TB 家庭共享'), '#9b: board Markdown must not include unshown child rows');
  });

  it('M1 (TABLE-R15..R17): supports bounded undo/redo stack, direct column drag move, atomic board card move+patch, descendant count, and option deletion cleanup', () => {
    let doc = createStarterTable({ id: newTableEntityId(), now: NOW });
    const history = new TableHistoryStack(5);
    assert.deepEqual(history.state(doc.id), { canUndo: false, canRedo: false });

    // Count descendants of parent row ("数字订阅与云服务总览" has 3 child rows)
    const rootSubs = doc.rows.find((r) => r.title === '数字订阅与云服务总览')!;
    assert.equal(countDescendantRows(doc.rows, rootSubs.id), 3);

    // Column drag move via beforeColumnId
    const colIdsBefore = doc.columns.map((c) => c.id);
    const moveColRes = applyTableCommand(
      doc,
      { kind: 'column.move', columnId: colIdsBefore[3]!, beforeColumnId: colIdsBefore[0]! },
      NOW,
    );
    assert.ok(moveColRes.ok);
    history.record(doc.id, doc, moveColRes.value);
    doc = moveColRes.value;
    assert.equal(doc.columns[0]!.id, colIdsBefore[3]!);
    assert.deepEqual(history.state(doc.id), { canUndo: true, canRedo: false });

    // Option rename, recolor, reorder & deletion cleans up cell references and stale filter values
    const statusCol = doc.columns.find((c) => c.name === '状态')!;
    const keepOpt = statusCol.options!.find((o) => o.label === '长期保留')!;
    const planOpt = statusCol.options!.find((o) => o.label === '待评估')!;
    const nextOptions = [
      { ...keepOpt, label: '核心长留', color: 'teal' as const },
      // Notice `planOpt` is intentionally deleted!
    ];
    const optUpdateRes = applyTableCommand(
      doc,
      { kind: 'column.update', columnId: statusCol.id, options: nextOptions },
      NOW,
    );
    assert.ok(optUpdateRes.ok);
    history.record(doc.id, doc, optUpdateRes.value);
    doc = optUpdateRes.value;

    const icloudRow = doc.rows.find((r) => r.title === 'iCloud+ 2TB 家庭共享')!;
    const streamRow = doc.rows.find((r) => r.title === '流媒体会员续订复盘')!;
    assert.equal(icloudRow.cells[statusCol.id], keepOpt.id, 'kept option id remains intact after rename/recolor');
    assert.equal(streamRow.cells[statusCol.id] ?? null, null, 'deleted option id is stripped from select cells');
    assert.ok(!JSON.stringify(doc.rows).includes(planOpt.id), 'deleted option UUID never lingers in any row');

    // Atomic Kanban card move + cellsPatch in one command (undoes in one step)
    const readRow = doc.rows.find((r) => r.title.includes('Designing Data-Intensive'))!;
    const boardMoveRes = applyTableCommand(
      doc,
      {
        kind: 'row.move',
        rowId: readRow.id,
        parentId: null,
        beforeRowId: rootSubs.id,
        cellsPatch: { [statusCol.id]: null },
      },
      NOW,
    );
    assert.ok(boardMoveRes.ok);
    history.record(doc.id, doc, boardMoveRes.value);
    doc = boardMoveRes.value;
    const movedRead = doc.rows.find((r) => r.id === readRow.id)!;
    assert.equal(movedRead.cells[statusCol.id] ?? null, null);
    assert.ok(movedRead.rank < rootSubs.rank, 'moved card ranks before target card');

    // Undo restores previous state before atomic board move; redo re-applies it
    const undone1 = history.undo(doc.id, doc);
    assert.ok(undone1);
    doc = undone1;
    assert.equal(doc.rows.find((r) => r.id === readRow.id)!.cells[statusCol.id], keepOpt.id);
    assert.deepEqual(history.state(doc.id), { canUndo: true, canRedo: true });

    const redone1 = history.redo(doc.id, doc);
    assert.ok(redone1);
    doc = redone1;
    assert.equal(doc.rows.find((r) => r.id === readRow.id)!.cells[statusCol.id] ?? null, null);

    // TABLE-R19: column.add with beforeColumnId inserts directly before target column (left/right insert from header context menu)
    const insertedId = newTableEntityId();
    const insertColRes = applyTableCommand(
      doc,
      {
        kind: 'column.add',
        id: insertedId,
        name: '优先级',
        type: 'select',
        beforeColumnId: statusCol.id,
      },
      NOW,
    );
    assert.ok(insertColRes.ok);
    const nextCols = insertColRes.value.columns;
    const insertedIdx = nextCols.findIndex((c) => c.id === insertedId);
    const statusIdx = nextCols.findIndex((c) => c.id === statusCol.id);
    assert.ok(insertedIdx >= 0 && statusIdx === insertedIdx + 1, 'TABLE-R19: inserts new column directly before target column');
  });
});
