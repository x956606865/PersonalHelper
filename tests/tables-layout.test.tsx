import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { renderToStaticMarkup } from 'react-dom/server';
import { newTableEntityId } from '../src/contracts/tables';
import { createStarterTable } from '../src/core/tables-commands';
import { projectTableView } from '../src/core/tables-projection';
import { TablesGrid } from '../src/renderer/pages/tables-grid';
import { TablesBoard } from '../src/renderer/pages/tables-board';
import { TablesDrawer } from '../src/renderer/pages/tables-drawer';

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
  });

  it('keeps tables.css free of single-side emphasis/selection/tree/drop color bars', () => {
    const css = readFileSync('src/renderer/pages/tables.css', 'utf8');
    assert.ok(!/border-(left|right|top|bottom)\s*:\s*[234]px/i.test(css), 'must not use thick single-side accent bars');
    assert.ok(
      !/inset\s+0\s+[+-]?[1-9]\d*px\s+0|inset\s+[+-]?[1-9]\d*px\s+0\s+0/i.test(css),
      'must not use single-side inset box-shadow bars for drop targets or focus',
    );
  });
});
