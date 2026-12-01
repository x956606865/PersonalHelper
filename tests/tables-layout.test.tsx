import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { renderToStaticMarkup } from 'react-dom/server';
import { newTableEntityId } from '../src/contracts/tables';
import { applyTableCommand, createStarterTable } from '../src/core/tables-commands';
import { projectTableView } from '../src/core/tables-projection';
import { applyRowCheckToggle, TablesGrid, TablesBatchBar } from '../src/renderer/pages/tables-grid';
import { TableViewContextMenu } from '../src/renderer/pages/tables-context-menu';
import { resolveBoardCardHoverTarget, TablesBoard } from '../src/renderer/pages/tables-board';
import { LongTextEditorDialog, TablesDrawer } from '../src/renderer/pages/tables-drawer';
import { TablesToolbar } from '../src/renderer/pages/tables-toolbar';

type ElementNode = DefaultTreeAdapterMap['element'];
type ChildNode = DefaultTreeAdapterMap['childNode'];

function isElement(node: ChildNode): node is ElementNode {
  return 'tagName' in node;
}

function walkElements(nodes: ChildNode[], visit: (el: ElementNode) => void): void {
  for (const node of nodes) {
    if (isElement(node)) {
      visit(node);
      walkElements(node.childNodes, visit);
    }
  }
}

describe('Tables UI components: multi-level hierarchy, board, drawer, CSP, and no-single-side-bar rules', () => {
  it('renders multi-level tree rows, parent rollups, board lanes, and side-peek drawer with zero inline style attributes', () => {
    const doc = createStarterTable({ id: newTableEntityId(), now: '2026-11-30T01:45:00.000Z' });
    const mainView = doc.views[0]!;
    const projection = projectTableView(doc, mainView, '');

    const gridHtml = renderToStaticMarkup(
      <TablesGrid
        doc={doc}
        view={mainView}
        projection={projection}
        selectedRowId={doc.rows[0]!.id}
        activeCell={{ rowId: doc.rows[0]!.id, columnId: 'title' }}
        editingCell={null}
        onFocusCell={() => {}}
        onStartEdit={() => {}}
        onStopEdit={() => {}}
        onCommand={() => {}}
        onOpenRow={() => {}}
        onOpenLink={() => {}}
      />,
    );

    assert.ok(gridHtml.includes('tbl-depth-0'), 'renders root depth class');
    assert.ok(gridHtml.includes('tbl-depth-1'), 'renders nested child depth class');
    assert.ok(gridHtml.includes('¥1,272'), 'renders computed parent currency rollup');
    assert.ok(gridHtml.includes('拖拽调整行顺序或层级'), 'M1: renders row drag handle in free-rank table view');
    assert.ok(gridHtml.includes('展开 数字订阅与云服务总览 详情'), 'TABLE-R18: keeps inline 详情 button in title cell');
    assert.ok(!gridHtml.includes('aria-label="缩进为子行"'), 'TABLE-R18: removes cluttered inline indent icon button');
    assert.ok(!gridHtml.includes('aria-label="删除 数字订阅与云服务总览"'), 'TABLE-R18: removes cluttered inline delete icon button');

    const boardView = doc.views.find((v) => v.kind === 'board')!;
    const boardProjection = projectTableView(doc, boardView, '');
    const boardHtml = renderToStaticMarkup(
      <TablesBoard
        doc={doc}
        projection={boardProjection}
        selectedRowId={null}
        onCommand={() => {}}
        onOpenRow={() => {}}
      />,
    );
    assert.ok(boardHtml.includes('长期保留'), 'renders select option board lane');

    const drawerHtml = renderToStaticMarkup(
      <TablesDrawer
        doc={doc}
        row={doc.rows[0]!}
        onClose={() => {}}
        onSelectRow={() => {}}
        onCommand={() => {}}
        onOpenLink={() => {}}
      />,
    );
    assert.ok(drawerHtml.includes('iCloud+ 2TB 家庭共享'), 'drawer lists direct sub-items for quick jump');
    assert.ok(drawerHtml.includes('年度订阅整理说明'), 'drawer renders row markdown note');

    // Enforce strict CSP safety: zero `style` attributes on any rendered DOM element
    for (const html of [gridHtml, boardHtml, drawerHtml]) {
      const frag = parseFragment(html);
      walkElements(frag.childNodes, (el) => {
        const inlineStyle = el.attrs.find((a) => a.name === 'style');
        assert.equal(inlineStyle, undefined, `<${el.tagName}> must not emit inline style attribute under CSP`);
      });
    }

    // Review #12 & #18: Parent row with own date still renders child min-date rollup, and 2nd-level subgroup header renders sub.summaries
    const dateCol = doc.columns.find((c) => c.type === 'date')!;
    const selectCols = doc.columns.filter((c) => c.type === 'select');
    const docWithParentDate = {
      ...doc,
      rows: doc.rows.map((r, idx) =>
        idx === 0 ? { ...r, cells: { ...r.cells, [dateCol.id]: '2027-10-20' } } : r,
      ),
    };
    const twoLevelView = { ...mainView, groupBy: [selectCols[0]!.id, selectCols[1]!.id] };
    const twoLevelProj = projectTableView(docWithParentDate, twoLevelView, '');
    const twoLevelHtml = renderToStaticMarkup(
      <TablesGrid
        doc={docWithParentDate}
        view={twoLevelView}
        projection={twoLevelProj}
        selectedRowId={null}
        activeCell={null}
        editingCell={null}
        onFocusCell={() => {}}
        onStartEdit={() => {}}
        onStopEdit={() => {}}
        onCommand={() => {}}
        onOpenRow={() => {}}
        onOpenLink={() => {}}
      />,
    );
    assert.ok(twoLevelHtml.includes('2027-10-20'), '#12: renders parent own date');
    assert.ok(twoLevelHtml.includes('子项 2026-12-15'), '#12: still renders descendant rollup alongside parent own date');
    assert.match(
      twoLevelHtml,
      /tbl-group-bar is-sub[\s\S]*?年度开销：¥1,272/,
      '#18: secondary subgroup header renders computed summaries',
    );
    assert.ok(
      !twoLevelHtml.includes('拖拽调整行顺序或层级'),
      'M1: hides free-rank row drag handle when multi-level grouping overrides row order',
    );

    // M1 drag UX polish: 'before' renders bold seam line + dot; 'inside' renders indented child preview slot at exact landing row
    const readRow = doc.rows.find((r) => r.title.includes('Designing Data-Intensive'))!;
    const deskRow = doc.rows.find((r) => r.title === '书桌人体工学升级清单')!;

    const dragBeforeHtml = renderToStaticMarkup(
      <TablesGrid
        doc={doc}
        view={mainView}
        projection={projection}
        selectedRowId={null}
        activeCell={null}
        editingCell={null}
        dragPreview={{ dragRowId: readRow.id, targetRowId: deskRow.id, mode: 'before' }}
        onFocusCell={() => {}}
        onStartEdit={() => {}}
        onStopEdit={() => {}}
        onCommand={() => {}}
        onOpenRow={() => {}}
        onOpenLink={() => {}}
      />,
    );
    assert.ok(dragBeforeHtml.includes('tbl-drop-seam is-top tbl-seam-depth-0'), 'renders bold top insertion line at depth 0');
    assert.ok(dragBeforeHtml.includes('tbl-drop-seam-dot'), 'renders leading dot on insertion line');

    const dragInsideHtml = renderToStaticMarkup(
      <TablesGrid
        doc={doc}
        view={mainView}
        projection={projection}
        selectedRowId={null}
        activeCell={null}
        editingCell={null}
        dragPreview={{ dragRowId: readRow.id, targetRowId: deskRow.id, mode: 'inside' }}
        onFocusCell={() => {}}
        onStartEdit={() => {}}
        onStopEdit={() => {}}
        onCommand={() => {}}
        onOpenRow={() => {}}
        onOpenLink={() => {}}
      />,
    );
    assert.ok(dragInsideHtml.includes('tbl-drop-child-slot'), 'renders dedicated child landing preview row');
    assert.match(
      dragInsideHtml,
      /桌面屏幕挂灯[\s\S]*?tbl-drop-child-slot[\s\S]*?tbl-depth-1[\s\S]*?Designing Data-Intensive/,
      'child preview slot appears at the exact end of target parent subtree indented at depth 1',
    );

    const dragColumnHtml = renderToStaticMarkup(
      <TablesGrid
        doc={doc}
        view={mainView}
        projection={projection}
        selectedRowId={null}
        activeCell={null}
        editingCell={null}
        colDragPreview={{
          dragColId: doc.columns[3]!.id,
          targetColId: doc.columns[0]!.id,
          side: 'before',
        }}
        onFocusCell={() => {}}
        onStartEdit={() => {}}
        onStopEdit={() => {}}
        onCommand={() => {}}
        onOpenRow={() => {}}
        onOpenLink={() => {}}
      />,
    );
    assert.ok(dragColumnHtml.includes('tbl-col-drop-seam is-left'), 'renders header vertical drop seam with top dot');
    assert.ok(dragColumnHtml.includes('tbl-col-drop-seam-track is-left'), 'renders full-height vertical drop seam track across body and footer cells');

    const icloudRow = doc.rows.find((r) => r.title === 'iCloud+ 2TB 家庭共享')!;
    const contextMenuHtml = renderToStaticMarkup(
      <TablesGrid
        doc={doc}
        view={mainView}
        projection={projection}
        selectedRowId={null}
        activeCell={{ rowId: icloudRow.id, columnId: dateCol.id }}
        editingCell={null}
        contextMenuPreview={{ rowId: icloudRow.id, columnId: dateCol.id, x: 260, y: 190 }}
        onFocusCell={() => {}}
        onStartEdit={() => {}}
        onStopEdit={() => {}}
        onCommand={() => {}}
        onOpenRow={() => {}}
        onOpenLink={() => {}}
      />,
    );
    assert.ok(contextMenuHtml.includes('role="menu"'), 'TABLE-R18: renders cell & row context menu');
    assert.ok(contextMenuHtml.includes('编辑「下次续费 / 节点」'), 'TABLE-R18: includes cell-specific edit item');
    assert.ok(contextMenuHtml.includes('设为今天日期'), 'TABLE-R18: includes date cell quick-today item');
    assert.ok(contextMenuHtml.includes('复制单元格内容'), 'TABLE-R18: includes cell copy item');
    assert.ok(contextMenuHtml.includes('清空单元格'), 'TABLE-R18: includes cell clear item');
    assert.ok(contextMenuHtml.includes('展开详情与备注'), 'TABLE-R18: includes row details item in context menu as well');
    assert.ok(contextMenuHtml.includes('添加子行'), 'TABLE-R18: includes add child row item');
    assert.ok(contextMenuHtml.includes('缩进为上一行子项'), 'TABLE-R18: includes indent item');
    assert.ok(contextMenuHtml.includes('提升至上一层级'), 'TABLE-R18: includes outdent item');
    assert.ok(contextMenuHtml.includes('删除此行'), 'TABLE-R18: includes delete row item');

    for (const html of [dragBeforeHtml, dragInsideHtml, dragColumnHtml, contextMenuHtml]) {
      const frag = parseFragment(html);
      walkElements(frag.childNodes, (el) => {
        const inlineStyle = el.attrs.find((a) => a.name === 'style');
        assert.equal(inlineStyle, undefined, `<${el.tagName}> in drag preview must not emit inline style`);
      });
    }

    // TABLE-R12: Unified 导出 dropdown menu replaces standalone 复制 MD / CSV toolbar buttons
    const toolbarClosedHtml = renderToStaticMarkup(
      <TablesToolbar
        doc={doc}
        view={mainView}
        projection={projection}
        searchQuery=""
        onSearchChange={() => {}}
        onCommand={() => {}}
      />,
    );
    assert.ok(toolbarClosedHtml.includes('导出'), 'TABLE-R12: renders unified 导出 dropdown button');
    assert.ok(!toolbarClosedHtml.includes('复制 MD'), 'TABLE-R12: removes standalone 复制 MD button from top toolbar');
    assert.ok(toolbarClosedHtml.includes('data-hint="筛选条件"'), 'Toolbar filter uses icon + data-hint hover');
    assert.ok(toolbarClosedHtml.includes('data-hint="排序规则"'), 'Toolbar sort uses icon + data-hint hover');
    assert.ok(toolbarClosedHtml.includes('data-hint="多级分组"'), 'Toolbar group uses icon + data-hint hover');
    assert.ok(!toolbarClosedHtml.includes('<span>筛选</span>'), 'Toolbar filter omits text label');
    assert.ok(toolbarClosedHtml.includes('字段与汇总'), 'Toolbar keeps text label on 字段与汇总');

    const toolbarOpenHtml = renderToStaticMarkup(
      <TablesToolbar
        doc={doc}
        view={mainView}
        projection={projection}
        searchQuery=""
        exportMenuOpenPreview={true}
        onSearchChange={() => {}}
        onCommand={() => {}}
      />,
    );
    assert.ok(toolbarOpenHtml.includes('复制 Markdown 表格'), 'TABLE-R12: export menu includes Markdown copy option');
    assert.ok(toolbarOpenHtml.includes('导出 CSV 文件'), 'TABLE-R12: export menu includes CSV file download option');
    assert.ok(toolbarOpenHtml.includes('复制 CSV 文本'), 'TABLE-R12: export menu includes CSV text copy option');

    // TABLE-R19: Column header right-click context menu exposes column & rollup settings
    const costCol = doc.columns.find((c) => c.name === '年度开销')!;
    const statusCol = doc.columns.find((c) => c.name === '状态')!;
    const headerMenuHtml = renderToStaticMarkup(
      <TablesGrid
        doc={doc}
        view={{ ...mainView, hiddenColumnIds: [doc.columns[doc.columns.length - 1]!.id] }}
        projection={projection}
        selectedRowId={null}
        activeCell={null}
        editingCell={null}
        headerContextMenuPreview={{ target: costCol.id, x: 420, y: 110, initialPicker: 'rollup' }}
        onFocusCell={() => {}}
        onStartEdit={() => {}}
        onStopEdit={() => {}}
        onCommand={() => {}}
        onOpenRow={() => {}}
        onOpenLink={() => {}}
      />,
    );
    assert.ok(headerMenuHtml.includes('aria-label="重命名列"'), 'TABLE-R19: header menu includes inline rename input');
    assert.ok(headerMenuHtml.includes('字段类型'), 'TABLE-R19: header menu includes field type switcher');
    assert.ok(headerMenuHtml.includes('数字格式'), 'TABLE-R19: number column header menu includes number format switcher');
    assert.ok(headerMenuHtml.includes('汇总方式'), 'TABLE-R19: header menu includes rollup mode switcher');
    assert.ok(headerMenuHtml.includes('均值'), 'TABLE-R19: expanded rollup picker lists supported rollup modes');
    assert.ok(headerMenuHtml.includes('在左侧插入新列'), 'TABLE-R19: header menu includes insert column left');
    assert.ok(headerMenuHtml.includes('在右侧插入新列'), 'TABLE-R19: header menu includes insert column right');
    assert.ok(headerMenuHtml.includes('在当前视图隐藏此列'), 'TABLE-R19: header menu includes hide column');
    assert.ok(headerMenuHtml.includes('恢复已隐藏列'), 'TABLE-R19: header menu allows unhiding hidden columns');
    assert.ok(headerMenuHtml.includes('删除此列'), 'TABLE-R19: header menu includes delete column');

    const selectHeaderMenuHtml = renderToStaticMarkup(
      <TablesGrid
        doc={doc}
        view={mainView}
        projection={projection}
        selectedRowId={null}
        activeCell={null}
        editingCell={null}
        headerContextMenuPreview={{ target: statusCol.id, x: 300, y: 110 }}
        onFocusCell={() => {}}
        onStartEdit={() => {}}
        onStopEdit={() => {}}
        onCommand={() => {}}
        onOpenRow={() => {}}
        onOpenLink={() => {}}
      />,
    );
    assert.ok(selectHeaderMenuHtml.includes('管理选项与配色'), 'TABLE-R19: select column header menu includes option manager shortcut');
    assert.ok(toolbarClosedHtml.includes('导入 CSV'), 'TABLE-R20: toolbar includes 导入 CSV trigger');

    // TABLE-R21: Multi-row selection checkboxes & floating batch action bar with zero inline styles
    const checkedSet = new Set([doc.rows[0]!.id, doc.rows[1]!.id]);
    const multiCheckedGridHtml = renderToStaticMarkup(
      <TablesGrid
        doc={doc}
        view={mainView}
        projection={projection}
        selectedRowId={null}
        checkedRowIds={checkedSet}
        activeCell={null}
        editingCell={null}
        onFocusCell={() => {}}
        onStartEdit={() => {}}
        onStopEdit={() => {}}
        onCommand={() => {}}
        onOpenRow={() => {}}
        onOpenLink={() => {}}
      />,
    );
    assert.ok(multiCheckedGridHtml.includes('全选当前可见行'), 'TABLE-R21: renders header select-all checkbox');
    assert.ok(multiCheckedGridHtml.includes('is-checked'), 'TABLE-R21: marks checked rows with full-row tint class');

    const batchBarHtml = renderToStaticMarkup(
      <TablesBatchBar
        doc={doc}
        checkedCount={2}
        onClearSelection={() => {}}
        onBatchUpdateCells={() => {}}
        onBatchHierarchy={() => {}}
        onBatchDelete={() => {}}
      />,
    );
    assert.ok(batchBarHtml.includes('已选 2 行'), 'TABLE-R21: floating batch bar displays selected count');
    assert.ok(batchBarHtml.includes('批量修改字段'), 'TABLE-R21: floating batch bar includes field selector');
    assert.ok(batchBarHtml.includes('删除所选'), 'TABLE-R21: floating batch bar includes batch delete button');

    // View tab right-click context menu, clean two-pane ColumnsManagerDialog, multiline text cell editor & right-aligned number rollups
    assert.match(
      gridHtml,
      /tbl-cell-num is-rollup[\s\S]*?¥1,272/,
      'Parent number rollup uses right-aligned .tbl-cell-num container matching leaf numbers',
    );
    assert.ok(gridHtml.includes('tbl-summary-cell is-num'), 'Footer number summary cell aligns right');

    const viewMenuHtml = renderToStaticMarkup(
      <TableViewContextMenu
        doc={doc}
        view={mainView}
        menu={{ viewId: mainView.id, x: 220, y: 96 }}
        onClose={() => {}}
        onCommand={() => {}}
        onDuplicateView={() => {}}
      />,
    );
    assert.ok(viewMenuHtml.includes('aria-label="重命名视图"'), 'View context menu includes rename input');
    assert.ok(viewMenuHtml.includes('复制此视图'), 'View context menu includes duplicate view action');
    assert.ok(viewMenuHtml.includes('删除此视图'), 'View context menu includes delete view action');

    const colDialogHtml = renderToStaticMarkup(
      <TablesToolbar
        doc={doc}
        view={mainView}
        projection={projection}
        searchQuery=""
        openPanelPreview="columns"
        onSearchChange={() => {}}
        onCommand={() => {}}
      />,
    );
    assert.ok(colDialogHtml.includes('tbl-col-mgr-split'), 'Columns dialog uses clean master-detail split layout');

    const noteTextCol = doc.columns.find((c) => c.name === '简注')!;
    const textEditingGridHtml = renderToStaticMarkup(
      <TablesGrid
        doc={doc}
        view={mainView}
        projection={projection}
        selectedRowId={null}
        activeCell={{ rowId: icloudRow.id, columnId: noteTextCol.id }}
        editingCell={{ rowId: icloudRow.id, columnId: noteTextCol.id }}
        onFocusCell={() => {}}
        onStartEdit={() => {}}
        onStopEdit={() => {}}
        onCommand={() => {}}
        onOpenRow={() => {}}
        onOpenLink={() => {}}
      />,
    );
    assert.ok(textEditingGridHtml.includes('tbl-text-popover-area'), 'Text cell opens multiline textarea popover');
    assert.ok(textEditingGridHtml.includes('展开长文编辑'), 'Text cell popover offers full-size reader/writer dialog');

    // TABLE-R23..R25: Board scope switcher + parent breadcrumb, 5-star rating, zero-inline-style progress bar & formula column
    let m3Doc = doc;
    const ratingColId = newTableEntityId();
    const progColId = newTableEntityId();
    const fxColId = newTableEntityId();
    for (const cmd of [
      { kind: 'column.add' as const, id: ratingColId, name: '推荐度', type: 'rating' as const },
      { kind: 'column.add' as const, id: progColId, name: '完成度', type: 'number' as const, numberFormat: 'progress' as const },
      {
        kind: 'column.add' as const,
        id: fxColId,
        name: '月均成本',
        type: 'formula' as const,
        numberFormat: 'currency' as const,
        formula: 'round({年度开销} / 12, 2)',
      },
      { kind: 'row.updateCell' as const, rowId: icloudRow.id, columnId: ratingColId, value: 4 },
      { kind: 'row.updateCell' as const, rowId: icloudRow.id, columnId: progColId, value: 65 },
    ]) {
      const r = applyTableCommand(m3Doc, cmd, '2026-11-30T10:00:00.000Z');
      assert.ok(r.ok);
      m3Doc = r.value;
    }
    const m3GridProj = projectTableView(m3Doc, m3Doc.views[0]!, '');
    const m3GridHtml = renderToStaticMarkup(
      <TablesGrid
        doc={m3Doc}
        view={m3Doc.views[0]!}
        projection={m3GridProj}
        selectedRowId={null}
        activeCell={null}
        editingCell={null}
        onFocusCell={() => {}}
        onStartEdit={() => {}}
        onStopEdit={() => {}}
        onCommand={() => {}}
        onOpenRow={() => {}}
        onOpenLink={() => {}}
      />,
    );
    assert.ok(m3GridHtml.includes('tbl-rating-stars'), 'TABLE-R24: renders interactive 5-star rating group');
    assert.ok(m3GridHtml.includes('tbl-progress-track') && m3GridHtml.includes('tbl-prog-13'), 'TABLE-R24: renders quantized capsule progress bar (65% -> step 13)');
    assert.ok(m3GridHtml.includes('¥68'), 'TABLE-R25: renders evaluated formula result in grid');

    const m3BoardView = { ...m3Doc.views.find((v) => v.kind === 'board')!, boardRowScope: 'leaf' as const };
    const m3BoardProj = projectTableView(m3Doc, m3BoardView, '');
    const m3BoardToolbarHtml = renderToStaticMarkup(
      <TablesToolbar
        doc={m3Doc}
        view={m3BoardView}
        projection={m3BoardProj}
        searchQuery=""
        onSearchChange={() => {}}
        onCommand={() => {}}
      />,
    );
    assert.ok(m3BoardToolbarHtml.includes('看板卡片层级粒度'), 'TABLE-R23: board toolbar renders row scope segmented switcher');
    assert.ok(m3BoardToolbarHtml.includes('末级子项'), 'TABLE-R23: board toolbar includes leaf scope option');

    const m3BoardHtml = renderToStaticMarkup(
      <TablesBoard
        doc={m3Doc}
        projection={m3BoardProj}
        selectedRowId={null}
        onCommand={() => {}}
        onOpenRow={() => {}}
      />,
    );
    assert.ok(m3BoardHtml.includes('tbl-board-crumb'), 'TABLE-R23: leaf board cards display parent ancestor breadcrumb');

    // TABLE-R27..R28: Send-to-Today context menu action & 300-row virtualized grid with zero inline styles
    assert.ok(contextMenuHtml.includes('转今日待办'), 'TABLE-R27: cell/row context menu includes 转今日待办 action');

    const manyLines = ['标题,年度开销'];
    for (let i = 1; i <= 200; i++) {
      manyLines.push(`大规模性能验证行 ${i},${i * 10}`);
    }
    const bigCsvRes = applyTableCommand(
      doc,
      {
        kind: 'table.upserts',
        addedRows: Array.from({ length: 200 }, (_, i) => ({
          id: newTableEntityId(),
          parentId: null,
          title: `大规模虚拟滚动条目 ${i + 1}`,
          cells: {},
        })),
      },
      '2026-11-30T11:00:00.000Z',
    );
    assert.ok(bigCsvRes.ok);
    const bigDoc = bigCsvRes.value;
    const bigProj = projectTableView(bigDoc, bigDoc.views[0]!, '');
    const virtualGridHtml = renderToStaticMarkup(
      <TablesGrid
        doc={bigDoc}
        view={bigDoc.views[0]!}
        projection={bigProj}
        selectedRowId={null}
        activeCell={null}
        editingCell={null}
        virtualViewportPreview={{ scrollTop: 2280, viewportHeight: 380 }}
        onFocusCell={() => {}}
        onStartEdit={() => {}}
        onStopEdit={() => {}}
        onCommand={() => {}}
        onOpenRow={() => {}}
        onOpenLink={() => {}}
      />,
    );
    assert.ok(virtualGridHtml.includes('tbl-virtual-spacer is-top'), 'TABLE-R28: renders top virtual spacer row');
    assert.ok(virtualGridHtml.includes('tbl-virtual-spacer is-bottom'), 'TABLE-R28: renders bottom virtual spacer row');
    const renderedDataRows = (virtualGridHtml.match(/<tr\b[^>]*\bdata-row-id=/g) ?? []).length;
    assert.ok(renderedDataRows < 50, `TABLE-R28: renders windowed slice (${renderedDataRows} rows) instead of all ${bigProj.flatRows.length} rows`);
    assert.ok(manyLines.length > 0);

    for (const html of [
      toolbarClosedHtml,
      toolbarOpenHtml,
      headerMenuHtml,
      selectHeaderMenuHtml,
      multiCheckedGridHtml,
      batchBarHtml,
      viewMenuHtml,
      colDialogHtml,
      textEditingGridHtml,
      m3GridHtml,
      m3BoardToolbarHtml,
      m3BoardHtml,
      virtualGridHtml,
    ]) {
      const frag = parseFragment(html);
      walkElements(frag.childNodes, (el) => {
        const inlineStyle = el.attrs.find((a) => a.name === 'style');
        assert.equal(inlineStyle, undefined, `<${el.tagName}> in toolbar/header menu must not emit inline style`);
      });
    }
  });

  it('keeps tables.css free of single-side emphasis/selection/tree/drop color bars', () => {
    const css = readFileSync('src/renderer/pages/tables.css', 'utf8');
    assert.ok(!/border-(left|right|top|bottom)\s*:\s*[234]px/i.test(css), 'must not use thick single-side accent bars');
    assert.ok(
      !/inset\s+0\s+[+-]?[1-9]\d*px\s+0|inset\s+[+-]?[1-9]\d*px\s+0\s+0/i.test(css),
      'must not use single-side inset box-shadow bars for drop targets or focus',
    );
  });

  it('Review c44b9c9 #4, #18 & #21: LongTextEditorDialog inline limit alert, honest cross-parent leaf board drop target, and collapsed-group visible Shift range check', () => {
    const overText = '字'.repeat(4020);
    const html = renderToStaticMarkup(
      <LongTextEditorDialog
        request={{
          rowId: newTableEntityId(),
          target: newTableEntityId(),
          fieldLabel: '简注',
          rowTitle: 'iCloud+ 2TB',
          initialValue: overText,
        }}
        onSave={() => true}
        onClose={() => {}}
      />,
    );
    assert.match(html, /role="alert"/, '#4: over-limit draft must render inline alert inside LongTextEditorDialog');
    assert.match(html, /4,000/);
    walkElements(parseFragment(html).childNodes, (el) => {
      assert.equal(
        el.attrs.find((a) => a.name === 'style'),
        undefined,
        'LongTextEditorDialog must not use inline styles',
      );
    });

    // #18: Cross-parent hover inside the same status lane shows NO false intra-lane card drop seam;
    // cross-parent hover into a DIFFERENT status lane highlights the lane (`cardId: null`);
    // same-parent hover shows the exact `before`/`after` card seam!
    assert.equal(
      resolveBoardCardHoverTarget({
        draggedParentId: 'parent-b',
        draggedOptionId: 'opt-doing',
        laneKey: 'opt-doing',
        laneOptionId: 'opt-doing',
        targetCardId: 'card-a1',
        targetParentId: 'parent-a',
        side: 'before',
      }),
      null,
      '#18: cross-parent hover within same lane must not show false reorder seam',
    );
    assert.deepEqual(
      resolveBoardCardHoverTarget({
        draggedParentId: 'parent-b',
        draggedOptionId: 'opt-todo',
        laneKey: 'opt-doing',
        laneOptionId: 'opt-doing',
        targetCardId: 'card-a1',
        targetParentId: 'parent-a',
        side: 'before',
      }),
      { laneKey: 'opt-doing', cardId: null, side: 'end' },
      '#18: cross-parent hover into another lane highlights lane status drop',
    );
    assert.deepEqual(
      resolveBoardCardHoverTarget({
        draggedParentId: 'parent-a',
        draggedOptionId: 'opt-doing',
        laneKey: 'opt-doing',
        laneOptionId: 'opt-doing',
        targetCardId: 'card-a1',
        targetParentId: 'parent-a',
        side: 'before',
      }),
      { laneKey: 'opt-doing', cardId: 'card-a1', side: 'before' },
      '#18: same-parent hover preserves exact sibling reorder seam',
    );

    // #21: Shift-clicking across a collapsed middle group (where visibleRowIds excludes hidden rows g2-a, g2-b, g2-c)
    // selects ONLY the two visually adjacent rows!
    const visibleWithoutCollapsedGroup = ['g1-last', 'g3-first'];
    const checked = applyRowCheckToggle(
      new Set(['g1-last']),
      visibleWithoutCollapsedGroup,
      'g1-last',
      'g3-first',
      true,
      true,
    );
    assert.deepEqual([...checked], ['g1-last', 'g3-first'], '#21: hidden rows in collapsed group must not be selected');
  });
});
