import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { tableDocumentSchema, newTableEntityId } from '../src/contracts/tables';
import { initialRanks, rankBetween } from '../src/core/tables-rank';
import { COLUMN_SPECS, computeColumnRollup, formatCellPlainText, normalizeCellValue } from '../src/core/tables-columns';
import {
  applyTableCommand,
  buildColumnSortList,
  buildTaskPayloadFromTableRow,
  countBatchDeleteImpact,
  countDescendantRows,
  createBlankTable,
  createStarterTable,
} from '../src/core/tables-commands';
import { evaluateFormulaForRow, rewriteFormulaColumnRename, validateFormulaSyntax } from '../src/core/tables-formula';
import { TableHistoryStack } from '../src/core/tables-history';
import {
  buildCsvAppendCommand,
  buildGridPasteCommand,
  createTableFromCsv,
  parseDelimitedGrid,
} from '../src/core/tables-import';
import {
  computeVirtualRowWindow,
  exportTableAsCsv,
  exportTableAsMarkdown,
  projectTableView,
} from '../src/core/tables-projection';
import {
  BUILTIN_TABLE_TEMPLATES,
  createTableFromBuiltinTemplate,
  extractCustomTemplate,
  formatSaveTemplateRowLabel,
  instantiateCustomTemplate,
} from '../src/core/tables-templates';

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

  it('M2 (TABLE-R20): parses RFC 4180 CSV/TSV, infers column types & hierarchy on CSV table creation, and supports atomic CSV append & 2D grid paste', () => {
    const rawCsv = [
      '\uFEFF标题,层级,品类,到手价,是否下单,下单日期,备注说明',
      '"人体工学椅选购, 2026",1,办公家具,,否,,总控行',
      '"  Aeron 二手翻新",2,办公家具,"¥3,299",是,2026-12-01,"含 ""腰托""\n成色 95 新"',
      '"  国产网布椅候选",2,办公家具,¥1299,否,2026/12/05,性价比备选',
    ].join('\r\n');

    const grid = parseDelimitedGrid(rawCsv, 'auto');
    assert.equal(grid.length, 4);
    assert.equal(grid[2]![0], '  Aeron 二手翻新');
    assert.equal(grid[2]![6], '含 "腰托"\n成色 95 新', 'preserves escaped quotes and multiline cell');

    const createdRes = createTableFromCsv({
      name: 'CSV 导入测试表',
      csvText: rawCsv,
      hasHeader: true,
      now: NOW,
    });
    assert.ok(createdRes.ok);
    const importedDoc = createdRes.value;
    assert.equal(importedDoc.rows.length, 3);
    const rootChair = importedDoc.rows.find((r) => r.title === '人体工学椅选购, 2026')!;
    const childAeron = importedDoc.rows.find((r) => r.title === 'Aeron 二手翻新')!;
    assert.equal(rootChair.parentId, null);
    assert.equal(childAeron.parentId, rootChair.id, 'restores parent-child hierarchy from 层级 column');
    const priceCol = importedDoc.columns.find((c) => c.name === '到手价')!;
    assert.equal(priceCol.type, 'number');
    assert.equal(priceCol.numberFormat, 'currency');
    assert.equal(childAeron.cells[priceCol.id], 3299);
    const orderedCol = importedDoc.columns.find((c) => c.name === '是否下单')!;
    assert.equal(orderedCol.type, 'checkbox');
    assert.equal(childAeron.cells[orderedCol.id], true);
    const dateCol = importedDoc.columns.find((c) => c.name === '下单日期')!;
    assert.equal(dateCol.type, 'date');
    assert.equal(importedDoc.rows.find((r) => r.title === '国产网布椅候选')!.cells[dateCol.id], '2026-12-05');

    // Append CSV to existing table in one atomic undoable command
    const appendPlan = buildCsvAppendCommand(
      importedDoc,
      '标题,品类,到手价,新渠道列\n升降桌架,数码外设,¥1899,官方自营',
      { hasHeader: true },
    );
    assert.ok(appendPlan.ok);
    assert.equal(appendPlan.value.addedRowCount, 1);
    assert.equal(appendPlan.value.addedColumnCount, 1);
    const afterAppend = applyTableCommand(importedDoc, appendPlan.value.command, NOW);
    assert.ok(afterAppend.ok);
    assert.equal(afterAppend.value.rows.length, 4);
    assert.ok(afterAppend.value.columns.some((c) => c.name === '新渠道列'));

    // 2D TSV paste starting on last row auto-appends overflow rows and auto-creates select options!
    const proj = projectTableView(afterAppend.value, afterAppend.value.views[0]!, '');
    const visibleRowIds = proj.flatRows.map((r) => r.row.id);
    const catCol = afterAppend.value.columns.find((c) => c.name === '品类')!;
    const fieldOrder = ['title' as const, catCol.id, priceCol.id];
    const lastRowId = visibleRowIds[visibleRowIds.length - 1]!;
    const pastePlan = buildGridPasteCommand(afterAppend.value, {
      visibleRowIds,
      fieldOrder,
      start: { rowId: lastRowId, columnId: 'title' },
      text: '升降桌双电机版\t全新分类标签\t2499\n理线槽配件\t全新分类标签\t129',
    });
    assert.ok(pastePlan.ok);
    assert.equal(pastePlan.value.addedRowCount, 1, 'overflow paste row auto-appends 1 new row');
    const afterPaste = applyTableCommand(afterAppend.value, pastePlan.value.command, NOW);
    assert.ok(afterPaste.ok);
    assert.equal(afterPaste.value.rows.length, 5);
    const trayRow = afterPaste.value.rows.find((r) => r.title === '理线槽配件')!;
    assert.equal(trayRow.cells[priceCol.id], 129);
  });

  it('M2 (TABLE-R21 & R22): supports multi-row batch update/indent/outdent/delete and built-in + custom templates', () => {
    assert.equal(BUILTIN_TABLE_TEMPLATES.length, 6);
    for (const tpl of BUILTIN_TABLE_TEMPLATES) {
      const built = createTableFromBuiltinTemplate({
        template: tpl.id,
        name: `测试-${tpl.label}`,
        now: NOW,
      });
      assert.ok(built.columns.length > 0 && built.views.length > 0);
    }

    let doc = createBlankTable({ name: '批量测试', now: NOW });
    const statusCol = doc.columns.find((c) => c.name === '状态')!;
    const doneOpt = statusCol.options!.find((o) => o.label === '已完成')!;
    const r1 = doc.rows[0]!;
    const add2 = applyTableCommand(doc, { kind: 'row.add', parentId: null, title: '第二项' }, NOW);
    assert.ok(add2.ok);
    doc = add2.value;
    const add3 = applyTableCommand(doc, { kind: 'row.add', parentId: null, title: '第三项' }, NOW);
    assert.ok(add3.ok);
    doc = add3.value;
    const r2 = doc.rows.find((r) => r.title === '第二项')!;
    const r3 = doc.rows.find((r) => r.title === '第三项')!;

    // Batch indent contiguous siblings [r2, r3] -> BOTH become direct children of r1 in [r2, r3] order!
    const indentRes = applyTableCommand(
      doc,
      { kind: 'row.batchHierarchy', rowIds: [r2.id, r3.id], direction: 'indent' },
      NOW,
    );
    assert.ok(indentRes.ok);
    doc = indentRes.value;
    assert.equal(doc.rows.find((r) => r.id === r2.id)!.parentId, r1.id);
    assert.equal(doc.rows.find((r) => r.id === r3.id)!.parentId, r1.id);

    // Batch update cell across [r2, r3]
    const batchUpd = applyTableCommand(
      doc,
      { kind: 'row.batchUpdateCells', rowIds: [r2.id, r3.id], columnId: statusCol.id, value: doneOpt.id },
      NOW,
    );
    assert.ok(batchUpd.ok);
    doc = batchUpd.value;
    assert.equal(doc.rows.find((r) => r.id === r2.id)!.cells[statusCol.id], doneOpt.id);
    assert.equal(doc.rows.find((r) => r.id === r3.id)!.cells[statusCol.id], doneOpt.id);

    // Impact calculation when selecting parent r1 alone (2 unselected descendants)
    const impact = countBatchDeleteImpact(doc.rows, [r1.id]);
    assert.deepEqual(impact, { totalRemoved: 3, extraDescendants: 2 });

    // Batch outdent [r2, r3] -> both return to root level after r1
    const outdentRes = applyTableCommand(
      doc,
      { kind: 'row.batchHierarchy', rowIds: [r2.id, r3.id], direction: 'outdent' },
      NOW,
    );
    assert.ok(outdentRes.ok);
    doc = outdentRes.value;
    assert.equal(doc.rows.find((r) => r.id === r2.id)!.parentId, null);
    assert.equal(doc.rows.find((r) => r.id === r3.id)!.parentId, null);

    // Batch delete [r2, r3]
    const batchDel = applyTableCommand(doc, { kind: 'row.batchDelete', rowIds: [r2.id, r3.id] }, NOW);
    assert.ok(batchDel.ok);
    assert.equal(batchDel.value.rows.length, 1);

    // Custom template extraction & instantiation remaps IDs cleanly
    const comparisonDoc = createTableFromBuiltinTemplate({
      template: 'comparison',
      name: '显示器比价',
      now: NOW,
    });
    const savedTpl = extractCustomTemplate(comparisonDoc, {
      name: '我的外设比价模板',
      description: '含最低价父行汇总',
      includeRows: true,
      now: NOW,
    });
    const inst = instantiateCustomTemplate(savedTpl, { name: '键盘比价表', now: NOW });
    assert.equal(inst.name, '键盘比价表');
    assert.equal(inst.columns.length, comparisonDoc.columns.length);
    assert.equal(inst.rows.length, comparisonDoc.rows.length);
    assert.notEqual(inst.rows[0]!.id, comparisonDoc.rows[0]!.id, 'remaps row IDs on template instantiation');

    // Regression: sorting by 'title' header generates a valid UUID sort.id (never 'title') and passes Zod validation
    const view0 = comparisonDoc.views[0]!;
    const ascSorts = buildColumnSortList(view0.sorts, 'title', 'cycle');
    assert.equal(ascSorts.length, 1);
    assert.equal(ascSorts[0]!.columnId, 'title');
    assert.equal(ascSorts[0]!.direction, 'asc');
    assert.notEqual(ascSorts[0]!.id, 'title');
    const sortedTitleRes = applyTableCommand(
      comparisonDoc,
      { kind: 'view.update', viewId: view0.id, sorts: ascSorts },
      NOW,
    );
    assert.ok(sortedTitleRes.ok, 'sorting by title column must pass UUID schema validation');
    const descSorts = buildColumnSortList(ascSorts, 'title', 'cycle');
    assert.equal(descSorts[0]!.direction, 'desc');
    assert.equal(descSorts[0]!.id, ascSorts[0]!.id, 'reuses existing UUID when cycling asc -> desc');
    assert.equal(buildColumnSortList(descSorts, 'title', 'cycle').length, 0, 'cycles desc -> clear');

    // View duplication via right-click view context menu
    const dupViewRes = applyTableCommand(
      sortedTitleRes.value,
      { kind: 'view.duplicate', viewId: view0.id },
      NOW,
    );
    assert.ok(dupViewRes.ok);
    assert.equal(dupViewRes.value.views.length, sortedTitleRes.value.views.length + 1);
    assert.equal(dupViewRes.value.views[1]!.name, `${view0.name} 副本`);
    assert.equal(dupViewRes.value.views[1]!.sorts.length, 1);
  });

  it('supports M3 boardRowScope (root/leaf/all), rating & progress columns, and zero-eval formulas with rollup & rename sync (TABLE-R23..R25)', () => {
    let doc = createStarterTable({ id: newTableEntityId(), now: NOW });
    const boardView = doc.views.find((v) => v.kind === 'board')!;
    const rootSubs = doc.rows.find((r) => r.title === '数字订阅与云服务总览')!;
    const icloud = doc.rows.find((r) => r.title === 'iCloud+ 2TB 家庭共享')!;
    const costCol = doc.columns.find((c) => c.name === '年度开销')!;
    const dateCol = doc.columns.find((c) => c.name === '下次续费 / 节点')!;

    // 1) TABLE-R23: Board scope 'root' vs 'leaf' vs 'all' (even when parent is collapsed in table view!)
    const collapsedRes = applyTableCommand(doc, { kind: 'row.toggleCollapsed', rowId: rootSubs.id }, NOW);
    assert.ok(collapsedRes.ok);
    doc = collapsedRes.value;

    const rootBoardProj = projectTableView(doc, boardView, '');
    const rootCardIds = rootBoardProj.boardLanes.flatMap((l) => l.rows.map((r) => r.row.id));
    assert.equal(rootCardIds.length, 3, 'default root scope shows only the 3 top-level rows');

    const leafScopeRes = applyTableCommand(
      doc,
      { kind: 'view.update', viewId: boardView.id, boardRowScope: 'leaf' },
      NOW,
    );
    assert.ok(leafScopeRes.ok);
    doc = leafScopeRes.value;
    const leafBoardView = doc.views.find((v) => v.id === boardView.id)!;
    const leafProj = projectTableView(doc, leafBoardView, '');
    const leafCards = leafProj.boardLanes.flatMap((l) => l.rows);
    // Starter table has 2 parent rows (3 + 2 children) + 1 standalone leaf book row = 6 leaf rows
    assert.equal(leafCards.length, 6, 'leaf scope shows all 6 leaf items even when parent is collapsed');
    const icloudCard = leafCards.find((c) => c.row.id === icloud.id)!;
    assert.deepEqual(icloudCard.ancestorPath, ['数字订阅与云服务总览'], 'leaf card carries parent ancestor path');
    const leafMd = exportTableAsMarkdown(doc, leafProj);
    assert.ok(leafMd.includes('iCloud+ 2TB 家庭共享') && !leafMd.includes('数字订阅与云服务总览'), 'board Markdown export matches leaf scope');
    const leafCsv = exportTableAsCsv(doc, leafProj);
    assert.ok(leafCsv.includes('1Password 个人版') && !leafCsv.includes('书桌人体工学升级清单'), 'board CSV export matches leaf scope');

    const allScopeRes = applyTableCommand(
      doc,
      { kind: 'view.update', viewId: boardView.id, boardRowScope: 'all' },
      NOW,
    );
    assert.ok(allScopeRes.ok);
    const allProj = projectTableView(allScopeRes.value, allScopeRes.value.views.find((v) => v.id === boardView.id)!, '');
    assert.equal(allProj.boardLanes.flatMap((l) => l.rows).length, doc.rows.length, 'all scope shows all 8 rows');

    // 2) TABLE-R24: Rating (1..5 stars) + Progress numberFormat
    const ratingId = newTableEntityId();
    const progressId = newTableEntityId();
    for (const cmd of [
      { kind: 'column.add' as const, id: ratingId, name: '推荐指数', type: 'rating' as const },
      { kind: 'column.add' as const, id: progressId, name: '归档进度', type: 'number' as const, numberFormat: 'progress' as const },
      { kind: 'row.updateCell' as const, rowId: icloud.id, columnId: ratingId, value: 5 },
      {
        kind: 'row.updateCell' as const,
        rowId: doc.rows.find((r) => r.title === '1Password 个人版')!.id,
        columnId: ratingId,
        value: 4,
      },
      { kind: 'row.updateCell' as const, rowId: icloud.id, columnId: progressId, value: 75 },
    ]) {
      const r = applyTableCommand(doc, cmd, NOW);
      assert.ok(r.ok);
      doc = r.value;
    }
    const badRating = applyTableCommand(doc, { kind: 'row.updateCell', rowId: icloud.id, columnId: ratingId, value: 9 }, NOW);
    assert.equal(badRating.ok, false, 'rejects out-of-range rating > 5');

    // 3) TABLE-R25: Zero-eval formula column (arithmetic, round, daysUntil, empty-parent rollup & rename sync)
    const monthlyColId = newTableEntityId();
    const daysColId = newTableEntityId();
    for (const cmd of [
      {
        kind: 'column.add' as const,
        id: monthlyColId,
        name: '折合月均',
        type: 'formula' as const,
        numberFormat: 'currency' as const,
        formula: 'round({年度开销} / 12, 2)',
      },
      {
        kind: 'column.add' as const,
        id: daysColId,
        name: '距续费天数',
        type: 'formula' as const,
        numberFormat: 'plain' as const,
        formula: 'daysUntil({下次续费 / 节点})',
      },
    ]) {
      const r = applyTableCommand(doc, cmd, NOW);
      assert.ok(r.ok);
      doc = r.value;
    }

    assert.equal(validateFormulaSyntax('round({年度开销} / 12, 2)', doc.columns).ok, true);
    assert.equal(validateFormulaSyntax('{年度开销} + ', doc.columns).ok, false, 'detects incomplete expression');

    const directEval = evaluateFormulaForRow('daysUntil({下次续费 / 节点})', icloud, doc.columns, {
      todayIso: '2026-12-01',
    });
    assert.deepEqual(directEval, { ok: true, value: 14 }, '2026-12-15 minus 2026-12-01 = 14 days');

    // Parent row has empty own 年度开销 -> formula returns null on parent so parent displays child rollup (¥1,272 / 12 = ¥106)!
    const parentEval = evaluateFormulaForRow('round({年度开销} / 12, 2)', rootSubs, doc.columns);
    assert.deepEqual(parentEval, { ok: true, value: null }, 'all-empty referenced cells yield null so parent rollup wins');

    // Uncollapse rootSubs and verify projection rollups for rating & formula!
    const uncolRes = applyTableCommand(doc, { kind: 'row.toggleCollapsed', rowId: rootSubs.id }, NOW);
    assert.ok(uncolRes.ok);
    doc = uncolRes.value;
    const mainProj = projectTableView(doc, doc.views[0]!, '', { todayIso: '2026-12-01' });
    const projRootSubs = mainProj.flatRows.find((r) => r.row.id === rootSubs.id)!;
    assert.equal(projRootSubs.rollups[ratingId], '★ 4.5', 'averages 5 and 4 stars as ★ 4.5');
    assert.equal(projRootSubs.rollups[monthlyColId], '¥106', 'sums child monthly formula values (68 + 21.5 + 16.5 = ¥106)');
    const projIcloud = mainProj.flatRows.find((r) => r.row.id === icloud.id)!;
    assert.equal(projIcloud.row.cells[monthlyColId], 68, '816 / 12 = 68');
    assert.equal(projIcloud.row.cells[daysColId], 14, 'daysUntil evaluated with deterministic todayIso');

    // Cycle protection between two formula columns
    const cycA = newTableEntityId();
    const cycB = newTableEntityId();
    const cycCols = [
      ...doc.columns,
      { id: cycA, name: '公式甲', type: 'formula' as const, width: 140, rollup: 'none' as const, formula: '{公式乙} + 1' },
      { id: cycB, name: '公式乙', type: 'formula' as const, width: 140, rollup: 'none' as const, formula: '{公式甲} + 1' },
    ];
    const cycRes = evaluateFormulaForRow('{公式乙} + 1', icloud, cycCols);
    assert.equal(cycRes.ok, false, 'detects cyclic formula references cleanly without stack overflow');

    // Renaming referenced column automatically updates formula references!
    assert.equal(
      rewriteFormulaColumnRename('round({年度开销} / 12, 2)', '年度开销', '年费总计'),
      'round({年费总计} / 12, 2)',
    );
    const renameRes = applyTableCommand(
      doc,
      { kind: 'column.update', columnId: costCol.id, name: '年费总计' },
      NOW,
    );
    assert.ok(renameRes.ok);
    assert.equal(
      renameRes.value.columns.find((c) => c.id === monthlyColId)!.formula,
      'round({年费总计} / 12, 2)',
      'column.update rename rewrites formula column references',
    );
    assert.ok(dateCol);
  });

  it('supports M4 row-to-Today task payload extraction and viewport virtual row window math (TABLE-R27..R28)', () => {
    const projectId = newTableEntityId();
    const base = createStarterTable({ id: newTableEntityId(), now: NOW });
    const doc = { ...base, projectId };
    const icloud = doc.rows.find((r) => r.title === 'iCloud+ 2TB 家庭共享')!;

    const taskPayload = buildTaskPayloadFromTableRow(doc, icloud, '2026-11-30');
    assert.equal(taskPayload.title, '数字订阅与云服务总览：iCloud+ 2TB 家庭共享');
    assert.equal(taskPayload.projectId, projectId, 'inherits table projectId');
    assert.deepEqual(taskPayload.planned, { kind: 'date', date: '2026-11-30' });
    assert.deepEqual(taskPayload.due, { kind: 'date', date: '2026-12-15' }, 'maps first valid date column to due');

    const smallWin = computeVirtualRowWindow({ totalRows: 24, scrollTop: 0, viewportHeight: 400 });
    assert.equal(smallWin.enabled, false, 'keeps small tables unvirtualized');

    const largeWin = computeVirtualRowWindow({
      totalRows: 500,
      scrollTop: 3800,
      viewportHeight: 420,
      rowHeight: 38,
      overscan: 12,
    });
    assert.equal(largeWin.enabled, true);
    assert.equal(largeWin.startIndex, 88);
    assert.equal(largeWin.endIndex, 124);
    assert.equal(
      largeWin.topSpacerPx + (largeWin.endIndex - largeWin.startIndex) * 38 + largeWin.bottomSpacerPx,
      500 * 38,
      'preserves exact total scroll height across top spacer + rendered slice + bottom spacer',
    );
  });

  it('Review c44b9c9 #6, #7, #8, #9, #10, #11 & #12: comma select labels, ifEmpty order independence, >5000 CSV guard, full-column type inference, rollup-free CSV roundtrip, invalid paste preservation, and template sample label', () => {
    // #6: Select options containing commas (`Portland, OR` / `Portland, ME`) survive select -> text -> select AND multiSelect -> select!
    let cityDoc = createBlankTable({ name: '门店城市', now: NOW });
    const statusCol = cityDoc.columns.find((c) => c.type === 'select')!;
    const r0 = cityDoc.rows[0]!;
    const addR1 = applyTableCommand(cityDoc, { kind: 'row.add', parentId: null, title: '缅因分店' }, NOW);
    assert.ok(addR1.ok);
    cityDoc = addR1.value;
    const r1 = cityDoc.rows.find((r) => r.title === '缅因分店')!;

    const optOr = newTableEntityId();
    const optMe = newTableEntityId();
    for (const cmd of [
      { kind: 'column.addOption' as const, columnId: statusCol.id, optionId: optOr, label: 'Portland, OR' },
      { kind: 'column.addOption' as const, columnId: statusCol.id, optionId: optMe, label: 'Portland, ME' },
      { kind: 'row.updateCell' as const, rowId: r0.id, columnId: statusCol.id, value: optOr },
      { kind: 'row.updateCell' as const, rowId: r1.id, columnId: statusCol.id, value: optMe },
      { kind: 'column.update' as const, columnId: statusCol.id, type: 'text' as const },
      { kind: 'column.update' as const, columnId: statusCol.id, type: 'select' as const },
    ]) {
      const res = applyTableCommand(cityDoc, cmd, NOW);
      assert.ok(res.ok);
      cityDoc = res.value;
    }
    const rebuiltSelectCol = cityDoc.columns.find((c) => c.id === statusCol.id)!;
    const optLabelsByRow = cityDoc.rows.map((row) => {
      const optId = row.cells[statusCol.id];
      return rebuiltSelectCol.options?.find((o) => o.id === optId)?.label;
    });
    assert.deepEqual(optLabelsByRow, ['Portland, OR', 'Portland, ME'], '#6: comma-bearing select labels must not truncate to Portland');

    // #7: `{单价} + ifEmpty({运费}, 5)` equals `ifEmpty({运费}, 5) + {单价}` when {单价}=120, {运费}=16 (136, NOT 125!)
    let orderDoc = createBlankTable({ name: '订单运费', now: NOW });
    const priceId = newTableEntityId();
    const shipId = newTableEntityId();
    const f1Id = newTableEntityId();
    const f2Id = newTableEntityId();
    const ordRowId = orderDoc.rows[0]!.id;
    for (const cmd of [
      { kind: 'column.add' as const, id: priceId, name: '单价', type: 'number' as const },
      { kind: 'column.add' as const, id: shipId, name: '运费', type: 'number' as const },
      { kind: 'column.add' as const, id: f1Id, name: '总价A', type: 'formula' as const, formula: '{单价}+ifEmpty({运费},5)' },
      { kind: 'column.add' as const, id: f2Id, name: '总价B', type: 'formula' as const, formula: 'ifEmpty({运费},5)+{单价}' },
      { kind: 'row.updateCell' as const, rowId: ordRowId, columnId: priceId, value: 120 },
      { kind: 'row.updateCell' as const, rowId: ordRowId, columnId: shipId, value: 16 },
    ]) {
      const res = applyTableCommand(orderDoc, cmd, NOW);
      assert.ok(res.ok);
      orderDoc = res.value;
    }
    const ordRow = orderDoc.rows[0]!;
    assert.deepEqual(evaluateFormulaForRow('{单价}+ifEmpty({运费},5)', ordRow, orderDoc.columns), { ok: true, value: 136 });
    assert.deepEqual(evaluateFormulaForRow('ifEmpty({运费},5)+{单价}', ordRow, orderDoc.columns), { ok: true, value: 136 });
    // Also verify fallback still works when {运费} is empty (null) -> 120 + 5 = 125
    const clearedShip = applyTableCommand(orderDoc, { kind: 'row.updateCell', rowId: ordRowId, columnId: shipId, value: null }, NOW);
    assert.ok(clearedShip.ok);
    assert.deepEqual(
      evaluateFormulaForRow('{单价}+ifEmpty({运费},5)', clearedShip.value.rows[0]!, clearedShip.value.columns),
      { ok: true, value: 125 },
    );

    // #8: CSV with 5,005 data rows (< 2 MB) must NOT silently import only 5,000 rows and report clean success!
    const csv5005 = ['标题,金额', ...Array.from({ length: 5005 }, (_, i) => `订单-${i + 1},${i + 10}`)].join('\n');
    const overRes = createTableFromCsv({ name: '超限订单', csvText: csv5005, hasHeader: true, now: NOW });
    assert.equal(overRes.ok, false, '#8: >5,000 data rows must reject rather than silently dropping 5 rows');
    if (!overRes.ok) {
      assert.match(overRes.error.message, /5,000|5000/);
      assert.match(overRes.error.message, /5/);
    }

    // #9: SKU column where first 120 rows are numeric ('1001'..'1120') and row 121 is 'A-315' must infer 'text' and preserve 'A-315'!
    const skuCsv = [
      '标题,库存编号',
      ...Array.from({ length: 120 }, (_, i) => `商品-${i + 1},${1001 + i}`),
      '商品-121,A-315',
    ].join('\n');
    const skuRes = createTableFromCsv({ name: '库存清单', csvText: skuCsv, hasHeader: true, now: NOW });
    assert.ok(skuRes.ok);
    const skuCol = skuRes.value.columns.find((c) => c.name === '库存编号')!;
    assert.equal(skuCol.type, 'text', '#9: mixed numeric + alphanumeric column must stay text');
    assert.equal(skuRes.value.rows[120]!.cells[skuCol.id], 'A-315', '#9: row 121 A-315 must survive intact');

    // #10: Parent row with empty self amount and two children (80, 20) exported to CSV and re-imported keeps parent rollup at 100 (NOT 200)!
    let rollupDoc = createBlankTable({ name: '预算汇总', now: NOW });
    const amtId = newTableEntityId();
    const pRowId = rollupDoc.rows[0]!.id;
    const c1Id = newTableEntityId();
    const c2Id = newTableEntityId();
    for (const cmd of [
      { kind: 'column.add' as const, id: amtId, name: '预算金额', type: 'number' as const, numberFormat: 'plain' as const },
      { kind: 'row.updateCell' as const, rowId: pRowId, columnId: 'title' as const, value: '总预算' },
      { kind: 'row.add' as const, id: c1Id, parentId: pRowId, title: '子项一' },
      { kind: 'row.add' as const, id: c2Id, parentId: pRowId, title: '子项二' },
      { kind: 'row.updateCell' as const, rowId: c1Id, columnId: amtId, value: 80 },
      { kind: 'row.updateCell' as const, rowId: c2Id, columnId: amtId, value: 20 },
    ]) {
      const res = applyTableCommand(rollupDoc, cmd, NOW);
      assert.ok(res.ok);
      rollupDoc = res.value;
    }
    const beforeProj = projectTableView(rollupDoc, rollupDoc.views[0]!, '');
    assert.equal(beforeProj.flatRows[0]!.rollups[amtId], '100');
    const collapsed = applyTableCommand(rollupDoc, { kind: 'row.toggleCollapsed', rowId: pRowId }, NOW);
    assert.ok(collapsed.ok);
    const collapsedView = projectTableView(collapsed.value, collapsed.value.views[0]!, '');
    const collapsedCsv = parseDelimitedGrid(exportTableAsCsv(collapsed.value, collapsedView));
    assert.equal(collapsedCsv.length, 2);
    assert.equal(collapsedCsv[1]![collapsedCsv[0]!.indexOf('预算金额')], '100');
    const exportedCsv = exportTableAsCsv(rollupDoc, beforeProj);
    const reimportedRes = createTableFromCsv({ name: '重导预算', csvText: exportedCsv, hasHeader: true, now: NOW });
    assert.ok(reimportedRes.ok);
    const reAmtCol = reimportedRes.value.columns.find((c) => c.name === '预算金额')!;
    assert.equal(reimportedRes.value.rows[0]!.cells[reAmtCol.id] ?? null, null, '#10: parent own cell must remain empty after roundtrip');
    const afterProj = projectTableView(reimportedRes.value, reimportedRes.value.views[0]!, '');
    assert.equal(afterProj.flatRows[0]!.rollups[reAmtCol.id], '100', '#10: parent rollup must stay 100, NOT double to 200');

    // #11: 2D paste of "816元" and "25" onto numeric cells [816, 20] must NOT wipe 816 to null; keeps 816, updates 20 -> 25, and flags skipped invalid cell!
    const pasteTargetDoc = rollupDoc;
    const set816 = applyTableCommand(pasteTargetDoc, { kind: 'row.updateCell', rowId: c1Id, columnId: amtId, value: 816 }, NOW);
    assert.ok(set816.ok);
    const pasteRes = buildGridPasteCommand(set816.value, {
      visibleRowIds: [pRowId, c1Id, c2Id],
      fieldOrder: ['title', amtId],
      start: { rowId: c1Id, columnId: amtId },
      text: '816元\n25',
    });
    assert.ok(pasteRes.ok);
    assert.equal(pasteRes.value.updatedCellCount, 1, '#11: only valid cell 25 counts as updated');
    assert.equal((pasteRes.value as { skippedInvalidCount?: number }).skippedInvalidCount, 1, '#11: reports 1 skipped invalid cell');
    const appliedPaste = applyTableCommand(set816.value, pasteRes.value.command, NOW);
    assert.ok(appliedPaste.ok);
    assert.equal(appliedPaste.value.rows.find((r) => r.id === c1Id)!.cells[amtId], 816, '#11: invalid "816元" must NOT wipe 816 to null');
    assert.equal(appliedPaste.value.rows.find((r) => r.id === c2Id)!.cells[amtId], 25, '#11: valid "25" updates second row');

    // Intentional empty cell in 2D paste STILL clears the cell!
    const clearPaste = buildGridPasteCommand(appliedPaste.value, {
      visibleRowIds: [pRowId, c1Id, c2Id],
      fieldOrder: ['title', amtId],
      start: { rowId: c2Id, columnId: amtId },
      text: '\t', // first cell empty on amtId
    });
    assert.ok(clearPaste.ok);
    const afterClearPaste = applyTableCommand(appliedPaste.value, clearPaste.value.command, NOW);
    assert.ok(afterClearPaste.ok);
    assert.equal(afterClearPaste.value.rows.find((r) => r.id === c2Id)!.cells[amtId] ?? null, null, '#11: empty paste still clears cell');

    // #12: SaveTemplateDialog row label honestly states 1,000-row sample cap when source table has > 1,000 rows
    assert.match(formatSaveTemplateRowLabel(5000), /1,000/);
    assert.match(formatSaveTemplateRowLabel(5000), /5,000/);
    assert.match(formatSaveTemplateRowLabel(42), /当前 42 行/);
  });

  it('rejects the entire grid paste when the clipboard exceeds either parser limit', () => {
    const doc = createBlankTable({ name: '粘贴行数', now: NOW });
    const anchor = doc.rows[0]!.id;
    const paste = (text: string) => buildGridPasteCommand(doc, {
      visibleRowIds: [anchor], fieldOrder: ['title'], start: { rowId: anchor, columnId: 'title' }, text,
    });
    const titles = Array.from({ length: 5000 }, (_, i) => `订单 ${i + 1}`).join('\n');
    const atLimit = paste(titles);
    assert.ok(atLimit.ok);
    assert.equal(atLimit.value.addedRowCount, 4999);
    for (const overflow of ['\n订单 5001', '\n\t']) {
      const overLimit = paste(titles + overflow);
      assert.ok(!overLimit.ok);
      assert.match(overLimit.error.message, /5,000/);
    }
    const tooLarge = paste('A'.repeat(2_000_001));
    assert.ok(!tooLarge.ok);
    assert.match(tooLarge.error.message, /2 MB/);
  });
});
