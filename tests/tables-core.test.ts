import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { tableDocumentSchema, newTableEntityId } from '../src/contracts/tables';
import { initialRanks, rankBetween } from '../src/core/tables-rank';
import { COLUMN_SPECS, computeColumnRollup, formatCellPlainText, normalizeCellValue } from '../src/core/tables-columns';
import { applyTableCommand, createBlankTable, createStarterTable } from '../src/core/tables-commands';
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
});
