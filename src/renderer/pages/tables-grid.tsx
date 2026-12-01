import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent as ReactMouseEvent } from 'react';
import { newTableEntityId } from '../../contracts/tables';
import type {
  CellValue,
  FieldTarget,
  TableColumn,
  TableCommand,
  TableDocument,
  TableView,
} from '../../contracts/tables';
import { buildColumnSortList } from '../../core/tables-commands';
import { ROLLUP_MODE_LABELS } from '../../core/tables-columns';
import { computeVirtualRowWindow, VIRTUAL_ROW_HEIGHT_PX } from '../../core/tables-projection';
import type { ProjectedGroup, ProjectedRow, TableProjection } from '../../core/tables-projection';
import { Icon } from '../components/icon';
import { CellDisplay, CellInlineEditor, TagPill } from './tables-cell';
import { TableCellContextMenu, TableHeaderContextMenu } from './tables-context-menu';
import type { CellContextMenuState, HeaderContextMenuState } from './tables-context-menu';
import type { LongTextModalRequest } from './tables-drawer';
import { useFlipElements, useFlipTableColumns, useSettleHighlight } from './tables-motion';

export interface GridCellCoord {
  rowId: string;
  columnId: FieldTarget;
}

export function applyRowCheckToggle(
  prev: ReadonlySet<string>,
  visibleOrder: readonly string[],
  anchorId: string | null,
  rowId: string,
  checked: boolean,
  shiftKey: boolean,
): Set<string> {
  const next = new Set(prev);
  if (shiftKey && anchorId) {
    const a = visibleOrder.indexOf(anchorId);
    const b = visibleOrder.indexOf(rowId);
    if (a >= 0 && b >= 0) {
      const [start, end] = a <= b ? [a, b] : [b, a];
      for (let i = start; i <= end; i++) {
        const id = visibleOrder[i]!;
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    }
  }
  if (checked) next.add(rowId);
  else next.delete(rowId);
  return next;
}

export interface RowDragPreviewState {
  dragRowId: string;
  targetRowId: string;
  mode: 'before' | 'inside' | 'after';
}

export interface ColumnDragPreviewState {
  dragColId: string;
  targetColId: string;
  side: 'before' | 'after';
}

function safeCssToken(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '');
}

function nextNewColumnName(columns: readonly TableColumn[]): string {
  const existing = new Set(columns.map((c) => c.name.trim()));
  if (!existing.has('新字段')) return '新字段';
  let idx = 2;
  while (existing.has(`新字段 ${idx}`)) idx += 1;
  return `新字段 ${idx}`;
}

export function TablesGrid({
  doc,
  view,
  projection,
  selectedRowId,
  checkedRowIds,
  activeCell,
  editingCell,
  dragPreview,
  colDragPreview,
  contextMenuPreview,
  headerContextMenuPreview,
  virtualViewportPreview,
  onFocusCell,
  onClearFocus,
  onStartEdit,
  onStopEdit,
  onCommand,
  onOpenRow,
  onSendRowToToday,
  onOpenLink,
  onCopyText,
  onOpenColumnManager,
  onOpenLongText,
  onToggleCheckRow,
  onToggleCheckAllVisible,
  onGridPasteText,
}: {
  doc: TableDocument;
  view: TableView;
  projection: TableProjection;
  selectedRowId: string | null;
  checkedRowIds?: ReadonlySet<string>;
  activeCell: GridCellCoord | null;
  editingCell: GridCellCoord | null;
  dragPreview?: RowDragPreviewState | null;
  colDragPreview?: ColumnDragPreviewState | null;
  contextMenuPreview?: CellContextMenuState | null;
  headerContextMenuPreview?: HeaderContextMenuState | null;
  virtualViewportPreview?: { scrollTop: number; viewportHeight: number } | null;
  onFocusCell: (coord: GridCellCoord) => void;
  onClearFocus?: () => void;
  onStartEdit: (coord: GridCellCoord) => void;
  onStopEdit: () => void;
  onCommand: (cmd: TableCommand) => void;
  onOpenRow: (rowId: string) => void;
  onSendRowToToday?: (rowId: string) => void;
  onOpenLink: (url: string) => void;
  onCopyText?: (text: string) => void;
  onOpenColumnManager?: (focusColumnId: string | null) => void;
  onOpenLongText?: (req: LongTextModalRequest) => void;
  onToggleCheckRow?: (
    rowId: string,
    checked: boolean,
    shiftKey: boolean,
    visibleRowIds?: readonly string[],
  ) => void;
  onToggleCheckAllVisible?: (visibleRowIds: readonly string[], checked: boolean) => void;
  onGridPasteText?: (
    visibleRowIds: readonly string[],
    fieldOrder: readonly FieldTarget[],
    start: GridCellCoord,
    text: string,
  ) => void;
}) {
  const [liveWidths, setLiveWidths] = useState<Record<string, number>>({});
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [contextMenu, setContextMenu] = useState<CellContextMenuState | null>(null);
  const [headerContextMenu, setHeaderContextMenu] = useState<HeaderContextMenuState | null>(null);
  const [dragRowId, setDragRowId] = useState<string | null>(null);
  const [rowDropTarget, setRowDropTarget] = useState<{
    rowId: string;
    mode: 'before' | 'inside' | 'after';
  } | null>(null);
  const [dragColId, setDragColId] = useState<string | null>(null);
  const [colDropTarget, setColDropTarget] = useState<{
    colId: string;
    side: 'before' | 'after';
  } | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const editingDraftsRef = useRef<Map<string, string>>(new Map());
  const editingKey = editingCell ? `${editingCell.rowId}:${editingCell.columnId}` : null;

  useEffect(() => {
    if (!editingKey) {
      editingDraftsRef.current.clear();
      return;
    }
    for (const k of editingDraftsRef.current.keys()) {
      if (k !== editingKey) editingDraftsRef.current.delete(k);
    }
  }, [editingKey]);

  const [justMovedRowId, flashMovedRow] = useSettleHighlight();
  const [justMovedColId, flashMovedCol] = useSettleHighlight();
  const [scrollMetrics, setScrollMetrics] = useState<{ scrollTop: number; viewportHeight: number }>({
    scrollTop: 0,
    viewportHeight: 560,
  });

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const sync = () => {
      const nextTop = scroller.scrollTop;
      const nextHeight = scroller.clientHeight || 560;
      setScrollMetrics((cur) =>
        cur.scrollTop === nextTop && cur.viewportHeight === nextHeight
          ? cur
          : { scrollTop: nextTop, viewportHeight: nextHeight },
      );
    };
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(sync);
    ro.observe(scroller);
    return () => ro.disconnect();
  }, [doc.id, view.id]);

  const effectiveMetrics = virtualViewportPreview ?? scrollMetrics;
  const virtualWindow = useMemo(
    () =>
      projection.groups.length > 0
        ? {
            enabled: false,
            startIndex: 0,
            endIndex: projection.flatRows.length,
            topSpacerPx: 0,
            bottomSpacerPx: 0,
          }
        : computeVirtualRowWindow({
            totalRows: projection.flatRows.length,
            scrollTop: effectiveMetrics.scrollTop,
            viewportHeight: effectiveMetrics.viewportHeight,
          }),
    [projection.groups.length, projection.flatRows.length, effectiveMetrics.scrollTop, effectiveMetrics.viewportHeight],
  );

  const scopeClass = `tbl-scope-${safeCssToken(doc.id)}`;
  const cols = projection.visibleColumns;
  const fieldOrder: FieldTarget[] = useMemo(() => ['title', ...cols.map((c) => c.id)], [cols]);
  const canDragRows = view.sorts.length === 0 && view.groupBy.length === 0;

  const effectiveDragRowId = dragRowId ?? dragPreview?.dragRowId ?? null;
  const effectiveDropTarget =
    rowDropTarget ?? (dragPreview ? { rowId: dragPreview.targetRowId, mode: dragPreview.mode } : null);

  const effectiveDragColId = dragColId ?? colDragPreview?.dragColId ?? null;
  const effectiveColDropTarget =
    colDropTarget ?? (colDragPreview ? { colId: colDragPreview.targetColId, side: colDragPreview.side } : null);
  const activeColSeam =
    effectiveDragColId && effectiveColDropTarget && effectiveDragColId !== effectiveColDropTarget.colId
      ? {
          colId: effectiveColDropTarget.colId,
          posCls: effectiveColDropTarget.side === 'before' ? ('is-left' as const) : ('is-right' as const),
        }
      : null;

  const draggedSubtreeIds = useMemo(() => {
    if (!effectiveDragRowId) return new Set<string>();
    const byParent = new Map<string, string[]>();
    for (const r of doc.rows) {
      if (!r.parentId) continue;
      const list = byParent.get(r.parentId) ?? [];
      list.push(r.id);
      byParent.set(r.parentId, list);
    }
    const visited = new Set<string>([effectiveDragRowId]);
    const queue = [effectiveDragRowId];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const childId of byParent.get(cur) ?? []) {
        if (!visited.has(childId)) {
          visited.add(childId);
          queue.push(childId);
        }
      }
    }
    return visited;
  }, [doc.rows, effectiveDragRowId]);

  const dropVisualPlan = useMemo(() => {
    if (!effectiveDragRowId || !effectiveDropTarget) return null;
    if (draggedSubtreeIds.has(effectiveDropTarget.rowId)) return null;
    const targetIdx = projection.flatRows.findIndex((r) => r.row.id === effectiveDropTarget.rowId);
    if (targetIdx < 0) return null;
    const targetItem = projection.flatRows[targetIdx]!;
    let lastSubtreeIdx = targetIdx;
    while (
      lastSubtreeIdx + 1 < projection.flatRows.length &&
      projection.flatRows[lastSubtreeIdx + 1]!.depth > targetItem.depth
    ) {
      lastSubtreeIdx += 1;
    }
    const lastSubtreeItem = projection.flatRows[lastSubtreeIdx]!;
    const draggedRow = doc.rows.find((r) => r.id === effectiveDragRowId);
    const draggedTitle = draggedRow?.title || '未命名条目';

    if (effectiveDropTarget.mode === 'before') {
      return {
        kind: 'seam' as const,
        seamRowId: targetItem.row.id,
        seamEdge: 'top' as const,
        isFirstRow: targetIdx === 0,
        seamDepth: Math.min(targetItem.depth, 8),
      };
    }
    if (effectiveDropTarget.mode === 'after') {
      return {
        kind: 'seam' as const,
        seamRowId: lastSubtreeItem.row.id,
        seamEdge: 'bottom' as const,
        isFirstRow: false,
        seamDepth: Math.min(targetItem.depth, 8),
      };
    }
    return {
      kind: 'child-slot' as const,
      parentRowId: targetItem.row.id,
      anchorRowId: lastSubtreeItem.row.id,
      childDepth: Math.min(targetItem.depth + 1, 8),
      draggedTitle,
    };
  }, [doc.rows, draggedSubtreeIds, effectiveDragRowId, effectiveDropTarget, projection.flatRows]);

  const commitRowDrop = (movedId: string, targetId: string, mode: 'before' | 'inside' | 'after') => {
    if (movedId === targetId) return;
    const targetRow = doc.rows.find((r) => r.id === targetId);
    if (!targetRow) return;
    flashMovedRow(movedId);
    if (mode === 'inside') {
      onCommand({ kind: 'row.move', rowId: movedId, parentId: targetRow.id, beforeRowId: null });
      return;
    }
    if (mode === 'before') {
      onCommand({ kind: 'row.move', rowId: movedId, parentId: targetRow.parentId, beforeRowId: targetRow.id });
      return;
    }
    const siblings = doc.rows
      .filter((r) => r.parentId === targetRow.parentId && r.id !== movedId)
      .sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.id.localeCompare(b.id)));
    const idx = siblings.findIndex((s) => s.id === targetRow.id);
    const nextSibling = idx >= 0 ? siblings[idx + 1] ?? null : null;
    onCommand({
      kind: 'row.move',
      rowId: movedId,
      parentId: targetRow.parentId,
      beforeRowId: nextSibling ? nextSibling.id : null,
    });
  };

  const commitColumnDrop = (movedColId: string, targetColId: string, side: 'before' | 'after') => {
    if (movedColId === targetColId) return;
    flashMovedCol(movedColId);
    if (side === 'before') {
      onCommand({ kind: 'column.move', columnId: movedColId, beforeColumnId: targetColId });
      return;
    }
    const rest = doc.columns.filter((c) => c.id !== movedColId);
    const idx = rest.findIndex((c) => c.id === targetColId);
    const nextCol = idx >= 0 ? rest[idx + 1] ?? null : null;
    onCommand({ kind: 'column.move', columnId: movedColId, beforeColumnId: nextCol ? nextCol.id : null });
  };

  // Keep the active cell scrolled into the visible viewport beyond the sticky title column, header, and footer (#15).
  useEffect(() => {
    if (!activeCell) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    const cell = scroller.querySelector<HTMLElement>(
      `td[data-cell-row="${activeCell.rowId}"][data-cell-col="${activeCell.columnId}"]`,
    );
    if (!cell) {
      if (virtualWindow.enabled) {
        const idx = projection.flatRows.findIndex((r) => r.row.id === activeCell.rowId);
        if (idx >= 0) {
          scroller.scrollTop = Math.max(0, idx * VIRTUAL_ROW_HEIGHT_PX - 76);
        }
      }
      return;
    }

    const scrollerRect = scroller.getBoundingClientRect();
    const cellRect = cell.getBoundingClientRect();

    if (activeCell.columnId !== 'title') {
      const stickyHead = scroller.querySelector<HTMLElement>('th.tbl-sticky-col');
      const stickyWidth = stickyHead ? stickyHead.getBoundingClientRect().width : view.titleWidth;
      const visibleLeft = scrollerRect.left + stickyWidth;
      const visibleRight = scrollerRect.right;
      if (cellRect.right > visibleRight) {
        scroller.scrollLeft += cellRect.right - visibleRight + 12;
      } else if (cellRect.left < visibleLeft) {
        scroller.scrollLeft = Math.max(0, scroller.scrollLeft - (visibleLeft - cellRect.left + 12));
      }
    }

    const headH = scroller.querySelector('thead')?.getBoundingClientRect().height ?? 36;
    const footH = scroller.querySelector('tfoot')?.getBoundingClientRect().height ?? 34;
    const visibleTop = scrollerRect.top + headH;
    const visibleBottom = scrollerRect.bottom - footH;
    if (cellRect.bottom > visibleBottom) {
      scroller.scrollTop += cellRect.bottom - visibleBottom + 8;
    } else if (cellRect.top < visibleTop) {
      scroller.scrollTop = Math.max(0, scroller.scrollTop - (visibleTop - cellRect.top + 8));
    }
  }, [activeCell, view.titleWidth]);

  // CSP-safe column sizing via <style> element (`style-src-elem` permits <style>, while inline `style` attributes are blocked).
  const widthRules = useMemo(() => {
    const titleW = liveWidths.title ?? view.titleWidth;
    const lines = [
      `.${scopeClass} .tbl-col-title { width: ${titleW}px; min-width: ${titleW}px; max-width: ${titleW}px; }`,
    ];
    for (const col of cols) {
      const w = liveWidths[col.id] ?? col.width;
      const cls = `tbl-col-${safeCssToken(col.id)}`;
      lines.push(`.${scopeClass} .${cls} { width: ${w}px; min-width: ${w}px; max-width: ${w}px; }`);
    }
    if (virtualWindow.enabled) {
      if (virtualWindow.topSpacerPx > 0) {
        lines.push(
          `.${scopeClass} tr.tbl-virtual-spacer.is-top .tbl-virtual-spacer-box { height: ${virtualWindow.topSpacerPx}px; }`,
        );
      }
      if (virtualWindow.bottomSpacerPx > 0) {
        lines.push(
          `.${scopeClass} tr.tbl-virtual-spacer.is-bottom .tbl-virtual-spacer-box { height: ${virtualWindow.bottomSpacerPx}px; }`,
        );
      }
    }
    return lines.join('\n');
  }, [
    scopeClass,
    cols,
    liveWidths,
    view.titleWidth,
    virtualWindow.enabled,
    virtualWindow.topSpacerPx,
    virtualWindow.bottomSpacerPx,
  ]);

  const startResize = (target: FieldTarget, startWidth: number, startX: number) => {
    const minW = target === 'title' ? 180 : 96;
    const maxW = target === 'title' ? 600 : 520;
    let latest = startWidth;
    const onMove = (ev: MouseEvent) => {
      latest = Math.min(maxW, Math.max(minW, Math.round(startWidth + (ev.clientX - startX))));
      setLiveWidths((prev) => ({ ...prev, [target]: latest }));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setLiveWidths((prev) => {
        const next = { ...prev };
        delete next[target];
        return next;
      });
      if (latest !== startWidth) {
        onCommand({ kind: 'column.resize', target, viewId: view.id, width: latest });
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const visibleRowsInOrder = useMemo(() => {
    if (projection.groups.length === 0) return projection.flatRows;
    const list: ProjectedRow[] = [];
    for (const group of projection.groups) {
      if (collapsedGroups[group.key]) continue;
      if (group.subgroups.length > 0) {
        for (const sub of group.subgroups) {
          if (collapsedGroups[sub.key]) continue;
          list.push(...sub.rows);
        }
      } else {
        list.push(...group.rows);
      }
    }
    return list;
  }, [projection.flatRows, projection.groups, collapsedGroups]);

  const visibleRowIds = useMemo(
    () => visibleRowsInOrder.map((r) => r.row.id),
    [visibleRowsInOrder],
  );

  const rowFlipOrderKey = useMemo(
    () => visibleRowsInOrder.map((r) => `${r.row.id}:${r.depth}`).join('|'),
    [visibleRowsInOrder],
  );
  const colFlipOrderKey = useMemo(() => cols.map((c) => c.id).join('|'), [cols]);
  const flipScopeKey = `${doc.id}:${view.id}`;

  useFlipElements({
    scrollerRef: scrollRef,
    scopeKey: flipScopeKey,
    orderKey: rowFlipOrderKey,
    selector: 'tr.tbl-row[data-row-id]',
    idAttr: 'data-row-id',
    axis: 'y',
  });
  useFlipTableColumns({
    scrollerRef: scrollRef,
    scopeKey: flipScopeKey,
    colOrderKey: colFlipOrderKey,
  });

  const stepCellHorizontally = (rowId: string, columnId: FieldTarget, delta: 1 | -1) => {
    const colIdx = fieldOrder.indexOf(columnId);
    if (colIdx < 0) return;
    const nextColIdx = colIdx + delta;
    if (nextColIdx >= 0 && nextColIdx < fieldOrder.length) {
      onFocusCell({ rowId, columnId: fieldOrder[nextColIdx]! });
      gridRef.current?.focus({ preventScroll: true });
      return;
    }
    const rowIdx = visibleRowsInOrder.findIndex((r) => r.row.id === rowId);
    if (delta === 1 && rowIdx >= 0 && rowIdx + 1 < visibleRowsInOrder.length) {
      onFocusCell({ rowId: visibleRowsInOrder[rowIdx + 1]!.row.id, columnId: fieldOrder[0]! });
    } else if (delta === -1 && rowIdx > 0) {
      onFocusCell({
        rowId: visibleRowsInOrder[rowIdx - 1]!.row.id,
        columnId: fieldOrder[fieldOrder.length - 1]!,
      });
    }
    gridRef.current?.focus({ preventScroll: true });
  };

  const handleGridKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (editingCell || contextMenu || headerContextMenu || e.nativeEvent.isComposing) return;
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable ||
        Boolean(target.closest('[role="menu"]')))
    ) {
      return;
    }
    if (!activeCell && visibleRowsInOrder[0]) {
      if (['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Enter'].includes(e.key)) {
        e.preventDefault();
        onFocusCell({ rowId: visibleRowsInOrder[0].row.id, columnId: 'title' });
      }
      return;
    }
    if (!activeCell) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      onClearFocus?.();
      return;
    }

    const rowIdx = visibleRowsInOrder.findIndex((r) => r.row.id === activeCell.rowId);
    const colIdx = fieldOrder.indexOf(activeCell.columnId);
    const currentItem = rowIdx >= 0 ? visibleRowsInOrder[rowIdx] : undefined;
    if (!currentItem || colIdx < 0) return;

    // ⌘Enter: add sibling row; ⌥⌘Enter: add sub-row
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      if (e.altKey) {
        onCommand({ kind: 'row.add', parentId: currentItem.row.id, title: '' });
      } else {
        onCommand({ kind: 'row.add', parentId: currentItem.row.parentId, afterRowId: currentItem.row.id, title: '' });
      }
      return;
    }

    // ⌘] indent / ⌘[ outdent
    if ((e.metaKey || e.ctrlKey) && e.key === ']') {
      e.preventDefault();
      if (currentItem.canIndent) {
        flashMovedRow(currentItem.row.id);
        onCommand({ kind: 'row.indent', rowId: currentItem.row.id });
      }
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key === '[') {
      e.preventDefault();
      if (currentItem.canOutdent) {
        flashMovedRow(currentItem.row.id);
        onCommand({ kind: 'row.outdent', rowId: currentItem.row.id });
      }
      return;
    }

    if (e.key === 'ArrowDown' && rowIdx + 1 < visibleRowsInOrder.length) {
      e.preventDefault();
      onFocusCell({ rowId: visibleRowsInOrder[rowIdx + 1]!.row.id, columnId: activeCell.columnId });
      return;
    }
    if (e.key === 'ArrowUp' && rowIdx > 0) {
      e.preventDefault();
      onFocusCell({ rowId: visibleRowsInOrder[rowIdx - 1]!.row.id, columnId: activeCell.columnId });
      return;
    }
    if ((e.key === 'ArrowRight' || (e.key === 'Tab' && !e.shiftKey)) && colIdx + 1 < fieldOrder.length) {
      e.preventDefault();
      onFocusCell({ rowId: activeCell.rowId, columnId: fieldOrder[colIdx + 1]! });
      return;
    }
    if ((e.key === 'ArrowLeft' || (e.key === 'Tab' && e.shiftKey)) && colIdx > 0) {
      e.preventDefault();
      onFocusCell({ rowId: activeCell.rowId, columnId: fieldOrder[colIdx - 1]! });
      return;
    }

    if (!e.metaKey && !e.ctrlKey && !e.altKey && activeCell.columnId !== 'title') {
      const col = cols.find((c) => c.id === activeCell.columnId);
      if (col?.type === 'rating' && ['0', '1', '2', '3', '4', '5'].includes(e.key)) {
        e.preventDefault();
        const num = Number(e.key);
        onCommand({
          kind: 'row.updateCell',
          rowId: currentItem.row.id,
          columnId: col.id,
          value: num === 0 ? null : num,
        });
        return;
      }
    }

    if (e.key === ' ' && activeCell.columnId !== 'title') {
      const col = cols.find((c) => c.id === activeCell.columnId);
      if (col?.type === 'checkbox') {
        e.preventDefault();
        const cur = currentItem.row.cells[col.id] === true;
        onCommand({ kind: 'row.updateCell', rowId: currentItem.row.id, columnId: col.id, value: !cur });
        return;
      }
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      const col = activeCell.columnId === 'title' ? null : cols.find((c) => c.id === activeCell.columnId);
      if (col?.type === 'checkbox') {
        const cur = currentItem.row.cells[col.id] === true;
        onCommand({ kind: 'row.updateCell', rowId: currentItem.row.id, columnId: col.id, value: !cur });
      } else {
        onStartEdit(activeCell);
      }
      return;
    }

    if ((e.metaKey || e.ctrlKey) && (e.key === 'Backspace' || e.key === 'Delete')) {
      e.preventDefault();
      onCommand({ kind: 'row.delete', rowId: currentItem.row.id });
      return;
    }

    if ((e.key === 'Backspace' || e.key === 'Delete') && activeCell.columnId !== 'title') {
      const col = cols.find((c) => c.id === activeCell.columnId);
      if (col && col.type !== 'checkbox') {
        e.preventDefault();
        onCommand({ kind: 'row.updateCell', rowId: currentItem.row.id, columnId: col.id, value: null });
      }
    }
  };

  const openCellContextMenu = (
    e: ReactMouseEvent<HTMLElement>,
    rowId: string,
    columnId: FieldTarget | null,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    onStopEdit();
    setHeaderContextMenu(null);
    if (columnId !== null) onFocusCell({ rowId, columnId });
    setContextMenu({ rowId, columnId, x: e.clientX, y: e.clientY });
  };

  const openHeaderContextMenu = (e: ReactMouseEvent<HTMLElement>, target: FieldTarget) => {
    e.preventDefault();
    e.stopPropagation();
    onStopEdit();
    setContextMenu(null);
    setHeaderContextMenu({ target, x: e.clientX, y: e.clientY });
  };

  const handleInsertColumn = (refColumnId: string | null, side: 'before' | 'after') => {
    let beforeColumnId: string | null = null;
    if (refColumnId === null) {
      beforeColumnId = doc.columns[0]?.id ?? null;
    } else if (side === 'before') {
      beforeColumnId = refColumnId;
    } else {
      const docIdx = doc.columns.findIndex((c) => c.id === refColumnId);
      beforeColumnId = docIdx >= 0 ? (doc.columns[docIdx + 1]?.id ?? null) : null;
    }
    const newId = newTableEntityId();
    flashMovedCol(newId);
    onCommand({
      kind: 'column.add',
      id: newId,
      name: nextNewColumnName(doc.columns),
      type: 'text',
      beforeColumnId,
    });
  };

  const handleMoveColumnByStep = (columnId: string, direction: 'left' | 'right') => {
    const visIdx = cols.findIndex((c) => c.id === columnId);
    if (visIdx < 0) return;
    if (direction === 'left' && visIdx > 0) {
      commitColumnDrop(columnId, cols[visIdx - 1]!.id, 'before');
    } else if (direction === 'right' && visIdx + 1 < cols.length) {
      commitColumnDrop(columnId, cols[visIdx + 1]!.id, 'after');
    }
  };

  const effectiveContextMenu = contextMenu ?? contextMenuPreview ?? null;
  const effectiveHeaderContextMenu = headerContextMenu ?? headerContextMenuPreview ?? null;
  const contextMenuItem = useMemo(() => {
    if (!effectiveContextMenu) return null;
    return projection.flatRows.find((r) => r.row.id === effectiveContextMenu.rowId) ?? null;
  }, [effectiveContextMenu, projection.flatRows]);

  const toggleGroup = (key: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const renderDataRow = (item: ProjectedRow) => {
    const { row, depth, hasChildren, childCount, rollups } = item;
    const isRowChecked = Boolean(checkedRowIds?.has(row.id));
    const isRowSelected = selectedRowId === row.id || activeCell?.rowId === row.id;
    const titleFocused = activeCell?.rowId === row.id && activeCell.columnId === 'title';
    const titleEditing = editingCell?.rowId === row.id && editingCell.columnId === 'title';
    const isDraggingRow = effectiveDragRowId === row.id;
    const isDropParent = dropVisualPlan?.kind === 'child-slot' && dropVisualPlan.parentRowId === row.id;
    const seamPlan =
      dropVisualPlan?.kind === 'seam' && dropVisualPlan.seamRowId === row.id ? dropVisualPlan : null;
    const seamPosCls = seamPlan
      ? seamPlan.seamEdge === 'top'
        ? seamPlan.isFirstRow
          ? 'is-top is-first'
          : 'is-top'
        : 'is-bottom'
      : '';
    const renderChildPreviewAfter =
      dropVisualPlan?.kind === 'child-slot' && dropVisualPlan.anchorRowId === row.id ? dropVisualPlan : null;

    return (
      <Fragment key={row.id}>
        <tr
          data-row-id={row.id}
          className={`tbl-row${isRowSelected ? ' is-selected' : ''}${isRowChecked ? ' is-checked' : ''}${hasChildren ? ' is-parent' : ''}${isDraggingRow ? ' is-dragging' : ''}${isDropParent ? ' is-drop-parent' : ''}${justMovedRowId === row.id ? ' is-just-moved' : ''}`}
          onDragOver={(e) => {
            if (!dragRowId || draggedSubtreeIds.has(row.id)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            const rect = e.currentTarget.getBoundingClientRect();
            const ratio = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5;
            const mode: 'before' | 'inside' | 'after' =
              ratio < 0.28 ? 'before' : ratio > 0.72 ? 'after' : 'inside';
            setRowDropTarget((cur) =>
              cur && cur.rowId === row.id && cur.mode === mode ? cur : { rowId: row.id, mode },
            );
          }}
          onDrop={(e) => {
            if (!dragRowId || draggedSubtreeIds.has(row.id)) return;
            e.preventDefault();
            const rect = e.currentTarget.getBoundingClientRect();
            const ratio = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5;
            const fallbackMode: 'before' | 'inside' | 'after' =
              ratio < 0.28 ? 'before' : ratio > 0.72 ? 'after' : 'inside';
            const mode = rowDropTarget?.rowId === row.id ? rowDropTarget.mode : fallbackMode;
            commitRowDrop(dragRowId, row.id, mode);
            setDragRowId(null);
            setRowDropTarget(null);
          }}
        >
          <td
            data-cell-row={row.id}
            data-cell-col="title"
            className={`tbl-td tbl-col-title tbl-sticky-col${titleFocused ? ' is-focused' : ''}`}
            onClick={() => {
              if (titleEditing) return;
              setContextMenu(null);
              gridRef.current?.focus({ preventScroll: true });
              onFocusCell({ rowId: row.id, columnId: 'title' });
            }}
            onDoubleClick={() => {
              if (!titleEditing) onStartEdit({ rowId: row.id, columnId: 'title' });
            }}
            onContextMenu={(e) => openCellContextMenu(e, row.id, 'title')}
          >
            {seamPlan && (
              <span
                aria-hidden="true"
                className={`tbl-drop-seam ${seamPosCls} tbl-seam-depth-${seamPlan.seamDepth}`}
              >
                <span className="tbl-drop-seam-dot" />
              </span>
            )}
            <div className={`tbl-title-cell tbl-depth-${Math.min(depth, 8)}`}>
            <button
              type="button"
              role="checkbox"
              className={`tbl-row-check${isRowChecked ? ' checked' : ''}`}
              aria-label={`选择 ${row.title || '未命名条目'}`}
              title="勾选此行（按住 Shift 点击可范围连选）"
              aria-checked={isRowChecked}
              onClick={(e) => {
                e.stopPropagation();
                onToggleCheckRow?.(row.id, !isRowChecked, e.shiftKey, visibleRowIds);
              }}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              {isRowChecked && <Icon name="check" size={12} />}
            </button>
            {canDragRows && (
              <span
                role="button"
                tabIndex={-1}
                draggable={true}
                className="tbl-row-drag-handle"
                aria-label="拖拽调整行顺序或层级"
                title="上下拖动调序，拖到目标行中部设为子项"
                onClick={(e) => e.stopPropagation()}
                onDragStart={(e) => {
                  e.stopPropagation();
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', row.id);
                  setDragRowId(row.id);
                }}
                onDragEnd={() => {
                  setDragRowId(null);
                  setRowDropTarget(null);
                }}
              >
                <Icon name="grip" size={12} />
              </span>
            )}

            {hasChildren ? (
              <button
                type="button"
                className="tbl-tree-toggle"
                aria-label={row.collapsed ? '展开子行' : '折叠子行'}
                title={row.collapsed ? `展开 ${childCount} 个子行` : '折叠子行'}
                onClick={(e) => {
                  e.stopPropagation();
                  onCommand({ kind: 'row.toggleCollapsed', rowId: row.id });
                }}
              >
                <Icon name={row.collapsed ? 'chevronRight' : 'chevronDown'} size={14} />
              </button>
            ) : (
              <span className="tbl-tree-leaf" aria-hidden="true" />
            )}

            {titleEditing ? (
              <TitleInlineInput
                initial={editingDraftsRef.current.get(`${row.id}:title`) ?? row.title}
                onDraftChange={(next) => {
                  editingDraftsRef.current.set(`${row.id}:title`, next);
                }}
                onCommit={(next) => {
                  editingDraftsRef.current.delete(`${row.id}:title`);
                  if (next !== row.title) {
                    onCommand({ kind: 'row.updateCell', rowId: row.id, columnId: 'title', value: next });
                  }
                  onStopEdit();
                  gridRef.current?.focus({ preventScroll: true });
                }}
                onStepTab={(delta) => stepCellHorizontally(row.id, 'title', delta)}
                onCancel={() => {
                  editingDraftsRef.current.delete(`${row.id}:title`);
                  onStopEdit();
                  gridRef.current?.focus({ preventScroll: true });
                }}
              />
            ) : (
              <span
                className={`tbl-row-title-text ellipsis${!row.title ? ' is-untitled' : ''}`}
                onClick={(e) => {
                  if (titleFocused) {
                    e.stopPropagation();
                    onStartEdit({ rowId: row.id, columnId: 'title' });
                  }
                }}
              >
                {row.title || '未命名条目'}
              </span>
            )}

            {hasChildren && (
              <span className="tbl-subcount-badge num" title={`直接子行 ${childCount} 项`}>
                {childCount}
              </span>
            )}
            {row.note.trim().length > 0 && (
              <span className="tbl-note-indicator" title="含详情备注">
                <Icon name="file" size={12} />
              </span>
            )}

            {isDropParent && <span className="tbl-drop-badge">↳ 新增子项</span>}

            <div className="tbl-row-quick" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                className="tbl-quick-btn tbl-peek-btn"
                title="展开右侧详情与备注"
                aria-label={`展开 ${row.title || '未命名条目'} 详情`}
                onClick={() => onOpenRow(row.id)}
              >
                <Icon name="panelRight" size={12} />
                <span>详情</span>
              </button>
            </div>
          </div>
        </td>

        {cols.map((col) => {
          const isFocused = activeCell?.rowId === row.id && activeCell.columnId === col.id;
          const isEditing = editingCell?.rowId === row.id && editingCell.columnId === col.id;
          const colCls = `tbl-col-${safeCssToken(col.id)}`;
          const colSeamCls = activeColSeam?.colId === col.id ? activeColSeam.posCls : null;
          return (
            <td
              key={col.id}
              data-cell-row={row.id}
              data-cell-col={col.id}
              data-col-track={col.id}
              className={`tbl-td ${colCls}${isFocused ? ' is-focused' : ''}${isEditing ? ' is-editing' : ''}${effectiveDragColId === col.id ? ' is-col-dragging' : ''}${justMovedColId === col.id ? ' is-col-just-moved' : ''}${colSeamCls ? ' has-col-seam' : ''}`}
              onClick={() => {
                if (isEditing) return;
                setContextMenu(null);
                gridRef.current?.focus({ preventScroll: true });
                if (isFocused && col.type !== 'checkbox' && col.type !== 'rating') {
                  onStartEdit({ rowId: row.id, columnId: col.id });
                } else {
                  onFocusCell({ rowId: row.id, columnId: col.id });
                  if (col.type === 'select' || col.type === 'multiSelect') {
                    onStartEdit({ rowId: row.id, columnId: col.id });
                  }
                }
              }}
              onDoubleClick={() => {
                if (!isEditing && col.type !== 'checkbox' && col.type !== 'rating') {
                  onStartEdit({ rowId: row.id, columnId: col.id });
                }
              }}
              onContextMenu={(e) => openCellContextMenu(e, row.id, col.id)}
            >
              {seamPlan && <span aria-hidden="true" className={`tbl-drop-seam-track ${seamPosCls}`} />}
              {colSeamCls && <span aria-hidden="true" className={`tbl-col-drop-seam-track ${colSeamCls}`} />}
              {isEditing ? (
                <CellInlineEditor
                  rowId={row.id}
                  column={col}
                  allColumns={doc.columns}
                  value={row.cells[col.id]}
                  initialDraft={editingDraftsRef.current.get(`${row.id}:${col.id}`)}
                  onDraftChange={(next) => {
                    editingDraftsRef.current.set(`${row.id}:${col.id}`, next);
                  }}
                  onCommand={onCommand}
                  onDone={() => {
                    editingDraftsRef.current.delete(`${row.id}:${col.id}`);
                    onStopEdit();
                    gridRef.current?.focus({ preventScroll: true });
                  }}
                  onStepTab={(delta) => stepCellHorizontally(row.id, col.id, delta)}
                  onOpenLongText={(draft) =>
                    onOpenLongText?.({
                      rowId: row.id,
                      target: col.id,
                      fieldLabel: col.name,
                      rowTitle: row.title,
                      initialValue: draft,
                    })
                  }
                />
              ) : (
                <CellDisplay
                  column={col}
                  value={row.cells[col.id]}
                  rollupText={hasChildren ? rollups[col.id] : undefined}
                  onToggleCheckbox={(next) => {
                    onFocusCell({ rowId: row.id, columnId: col.id });
                    gridRef.current?.focus({ preventScroll: true });
                    onCommand({ kind: 'row.updateCell', rowId: row.id, columnId: col.id, value: next });
                  }}
                  onSetRating={(next) => {
                    onFocusCell({ rowId: row.id, columnId: col.id });
                    gridRef.current?.focus({ preventScroll: true });
                    onCommand({ kind: 'row.updateCell', rowId: row.id, columnId: col.id, value: next });
                  }}
                  onOpenLink={onOpenLink}
                />
              )}
            </td>
          );
        })}
        <td
          className="tbl-td tbl-col-tail"
          onContextMenu={(e) => openCellContextMenu(e, row.id, null)}
        >
          {seamPlan && <span aria-hidden="true" className={`tbl-drop-seam-track ${seamPosCls}`} />}
        </td>
        </tr>

        {renderChildPreviewAfter && (
          <tr
            className="tbl-drop-child-slot"
            aria-label="子项落点预览"
            onDragOver={(e) => {
              if (!dragRowId) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
            }}
            onDrop={(e) => {
              if (!dragRowId) return;
              e.preventDefault();
              commitRowDrop(dragRowId, renderChildPreviewAfter.parentRowId, 'inside');
              setDragRowId(null);
              setRowDropTarget(null);
            }}
          >
            <td className="tbl-td tbl-col-title tbl-sticky-col tbl-drop-child-td">
              <div className={`tbl-title-cell tbl-depth-${renderChildPreviewAfter.childDepth}`}>
                <span className="tbl-drop-child-elbow" aria-hidden="true" />
                <div className="tbl-drop-child-box">
                  <Icon name="indent" size={12} />
                  <span className="ellipsis">将作为子项置于此处：{renderChildPreviewAfter.draggedTitle}</span>
                </div>
              </div>
            </td>
            {cols.map((col) => {
              const colCls = `tbl-col-${safeCssToken(col.id)}`;
              return (
                <td key={col.id} className={`tbl-td ${colCls} tbl-drop-child-track`}>
                  <span className="tbl-drop-child-dash" aria-hidden="true" />
                </td>
              );
            })}
            <td className="tbl-td tbl-col-tail tbl-drop-child-track" />
          </tr>
        )}
      </Fragment>
    );
  };

  const renderGroupSection = (group: ProjectedGroup) => {
    const isCollapsed = Boolean(collapsedGroups[group.key]);
    const colSpan = cols.length + 2;
    return (
      <Fragment key={group.key}>
        <tr className="tbl-group-row">
          <td colSpan={colSpan} className="tbl-group-td">
            <div className="tbl-group-bar">
              <button
                type="button"
                className="tbl-group-toggle"
                aria-expanded={!isCollapsed}
                onClick={() => toggleGroup(group.key)}
              >
                <Icon name={isCollapsed ? 'chevronRight' : 'chevronDown'} size={14} />
                {group.color ? (
                  <TagPill label={group.label} color={group.color} />
                ) : (
                  <span className="tbl-group-title">{group.label}</span>
                )}
                <span className="tbl-subcount-badge num">{group.itemCount}</span>
              </button>
              <div className="tbl-group-summaries">
                {cols.map((col) => {
                  const text = group.summaries[col.id];
                  if (!text) return null;
                  return (
                    <span key={col.id} className="tbl-group-summary-item num">
                      {col.name}：{text}
                    </span>
                  );
                })}
              </div>
            </div>
          </td>
        </tr>
        {!isCollapsed &&
          (group.subgroups.length > 0
            ? group.subgroups.map((sub) => {
                const subCollapsed = Boolean(collapsedGroups[sub.key]);
                return (
                  <Fragment key={sub.key}>
                    <tr className="tbl-group-row is-sub">
                      <td colSpan={colSpan} className="tbl-group-td">
                        <div className="tbl-group-bar is-sub">
                          <button
                            type="button"
                            className="tbl-group-toggle"
                            aria-expanded={!subCollapsed}
                            onClick={() => toggleGroup(sub.key)}
                          >
                            <Icon name={subCollapsed ? 'chevronRight' : 'chevronDown'} size={14} />
                            {sub.color ? (
                              <TagPill label={sub.label} color={sub.color} />
                            ) : (
                              <span className="tbl-group-title">{sub.label}</span>
                            )}
                            <span className="tbl-subcount-badge num">{sub.itemCount}</span>
                          </button>
                          <div className="tbl-group-summaries">
                            {cols.map((col) => {
                              const text = sub.summaries[col.id];
                              if (!text) return null;
                              return (
                                <span key={col.id} className="tbl-group-summary-item num">
                                  {col.name}：{text}
                                </span>
                              );
                            })}
                          </div>
                        </div>
                      </td>
                    </tr>
                    {!subCollapsed && sub.rows.map(renderDataRow)}
                  </Fragment>
                );
              })
            : group.rows.map(renderDataRow))}
      </Fragment>
    );
  };

  const checkedVisibleCount = useMemo(() => {
    if (!checkedRowIds || checkedRowIds.size === 0) return 0;
    return visibleRowIds.filter((id) => checkedRowIds.has(id)).length;
  }, [checkedRowIds, visibleRowIds]);
  const allVisibleChecked = visibleRowIds.length > 0 && checkedVisibleCount === visibleRowIds.length;
  const someVisibleChecked = checkedVisibleCount > 0 && !allVisibleChecked;
  const anyRowChecked = Boolean(checkedRowIds && checkedRowIds.size > 0);

  return (
    <div
      ref={gridRef}
      tabIndex={0}
      className={`tbl-grid-surface ${scopeClass}${anyRowChecked ? ' has-checked-rows' : ''}`}
      role="region"
      aria-label={`${doc.name} 数据表`}
      onKeyDown={handleGridKeyDown}
      onPaste={(e) => {
        if (editingCell) return;
        const target = e.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable)
        ) {
          return;
        }
        if (!activeCell || !onGridPasteText) return;
        const text = e.clipboardData.getData('text/plain');
        if (!text) return;
        e.preventDefault();
        onGridPasteText(visibleRowIds, fieldOrder, activeCell, text);
      }}
    >
      <style>{widthRules}</style>
      <div
        ref={scrollRef}
        className="tbl-scroll-area"
        onScroll={(e) => {
          const el = e.currentTarget;
          const nextTop = el.scrollTop;
          const nextHeight = el.clientHeight || 560;
          setScrollMetrics((cur) =>
            cur.scrollTop === nextTop && cur.viewportHeight === nextHeight
              ? cur
              : { scrollTop: nextTop, viewportHeight: nextHeight },
          );
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            setContextMenu(null);
            setHeaderContextMenu(null);
            onClearFocus?.();
          }
        }}
      >
        <table className="tbl-table">
          <thead>
            <tr>
              <th
                scope="col"
                className="tbl-th tbl-col-title tbl-sticky-col"
                aria-sort={
                  view.sorts.find((s) => s.columnId === 'title')?.direction === 'asc'
                    ? 'ascending'
                    : view.sorts.find((s) => s.columnId === 'title')?.direction === 'desc'
                      ? 'descending'
                      : 'none'
                }
                onContextMenu={(e) => openHeaderContextMenu(e, 'title')}
              >
                <div className="tbl-th-title-wrap">
                  <button
                    type="button"
                    role="checkbox"
                    className={`tbl-row-check is-head${allVisibleChecked ? ' checked' : someVisibleChecked ? ' mixed' : ''}`}
                    aria-label="全选当前可见行"
                    title="全选 / 取消全选当前可见行"
                    aria-checked={allVisibleChecked ? true : someVisibleChecked ? 'mixed' : false}
                    disabled={visibleRowIds.length === 0}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleCheckAllVisible?.(visibleRowIds, !allVisibleChecked);
                    }}
                  >
                    {allVisibleChecked ? (
                      <Icon name="check" size={12} />
                    ) : someVisibleChecked ? (
                      <Icon name="minus" size={12} />
                    ) : null}
                  </button>
                  <button
                    type="button"
                    className="tbl-th-btn"
                    title="点击按标题排序，右键打开标题列菜单"
                    onClick={() => {
                      setHeaderContextMenu(null);
                      const nextSorts = buildColumnSortList(view.sorts, 'title', 'cycle');
                      onCommand({ kind: 'view.update', viewId: view.id, sorts: nextSorts });
                    }}
                  >
                    <Icon name="type" size={14} className="muted" />
                    <span className="ellipsis">标题 / 层级</span>
                    {view.sorts.find((s) => s.columnId === 'title') && (
                      <span className="tbl-sort-pill">
                        {view.sorts.find((s) => s.columnId === 'title')?.direction === 'asc' ? '↑' : '↓'}
                      </span>
                    )}
                  </button>
                </div>
                <span
                  role="separator"
                  aria-orientation="vertical"
                  className="tbl-col-resizer"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    startResize('title', view.titleWidth, e.clientX);
                  }}
                />
              </th>
              {cols.map((col) => (
                <ColumnHeaderCell
                  key={col.id}
                  column={col}
                  sortDir={view.sorts.find((s) => s.columnId === col.id)?.direction ?? null}
                  isDragging={effectiveDragColId === col.id}
                  isJustMoved={justMovedColId === col.id}
                  seamPosCls={activeColSeam?.colId === col.id ? activeColSeam.posCls : null}
                  dropSide={effectiveColDropTarget?.colId === col.id ? effectiveColDropTarget.side : null}
                  onDragStart={() => {
                    setHeaderContextMenu(null);
                    setDragColId(col.id);
                  }}
                  onDragOver={(side) =>
                    setColDropTarget((cur) =>
                      cur && cur.colId === col.id && cur.side === side ? cur : { colId: col.id, side },
                    )
                  }
                  onDrop={(side) => {
                    if (dragColId) commitColumnDrop(dragColId, col.id, side);
                    setDragColId(null);
                    setColDropTarget(null);
                  }}
                  onDragEnd={() => {
                    setDragColId(null);
                    setColDropTarget(null);
                  }}
                  canAcceptDrop={Boolean(dragColId && dragColId !== col.id)}
                  onContextMenu={(e) => openHeaderContextMenu(e, col.id)}
                  onToggleSort={() => {
                    setHeaderContextMenu(null);
                    const nextSorts = buildColumnSortList(view.sorts, col.id, 'cycle');
                    onCommand({ kind: 'view.update', viewId: view.id, sorts: nextSorts });
                  }}
                  onStartResize={(startX) => startResize(col.id, col.width, startX)}
                />
              ))}
              <th scope="col" className="tbl-th tbl-col-tail" aria-label="末尾留白" />
            </tr>
          </thead>

          <tbody>
            {projection.flatRows.length === 0 ? (
              <tr>
                <td colSpan={cols.length + 2} className="tbl-empty-cell">
                  <div className="tbl-empty-inline">
                    <p className="muted">当前筛选或搜索条件下没有匹配的条目。</p>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => onCommand({ kind: 'row.add', parentId: null, title: '新建条目' })}
                    >
                      <Icon name="plus" size={14} />新建顶层行
                    </button>
                  </div>
                </td>
              </tr>
            ) : projection.groups.length > 0 ? (
              projection.groups.map(renderGroupSection)
            ) : virtualWindow.enabled ? (
              <>
                {virtualWindow.topSpacerPx > 0 && (
                  <tr aria-hidden="true" className="tbl-virtual-spacer is-top">
                    <td colSpan={cols.length + 2}>
                      <div className="tbl-virtual-spacer-box" />
                    </td>
                  </tr>
                )}
                {projection.flatRows
                  .slice(virtualWindow.startIndex, virtualWindow.endIndex)
                  .map(renderDataRow)}
                {virtualWindow.bottomSpacerPx > 0 && (
                  <tr aria-hidden="true" className="tbl-virtual-spacer is-bottom">
                    <td colSpan={cols.length + 2}>
                      <div className="tbl-virtual-spacer-box" />
                    </td>
                  </tr>
                )}
              </>
            ) : (
              projection.flatRows.map(renderDataRow)
            )}

            <tr className="tbl-add-row">
              <td colSpan={cols.length + 2} className="tbl-add-td">
                <button
                  type="button"
                  className="tbl-add-row-btn"
                  onClick={() => onCommand({ kind: 'row.add', parentId: null, title: '' })}
                >
                  <Icon name="plus" size={14} />
                  <span>新建行</span>
                  <span className="tbl-shortcut-hint">⌘Enter 同级 · ⌥⌘Enter 子行</span>
                </button>
              </td>
            </tr>
          </tbody>

          <tfoot>
            <tr className="tbl-summary-row">
              <td className="tbl-td tbl-col-title tbl-sticky-col tbl-summary-label num">
                共 {projection.matchedRowCount} 项
                {projection.matchedRowCount !== projection.totalRowCount ? `（全表 ${projection.totalRowCount}）` : ''}
              </td>
              {cols.map((col) => {
                const summary = projection.footerSummaries[col.id];
                const colCls = `tbl-col-${safeCssToken(col.id)}`;
                const colSeamCls = activeColSeam?.colId === col.id ? activeColSeam.posCls : null;
                return (
                  <td
                    key={col.id}
                    data-col-track={col.id}
                    className={`tbl-td ${colCls} tbl-summary-cell${(col.type === 'number' || col.type === 'formula') && col.numberFormat !== 'progress' ? ' is-num' : ''} num${effectiveDragColId === col.id ? ' is-col-dragging' : ''}${colSeamCls ? ' has-col-seam' : ''}`}
                  >
                    {colSeamCls && <span aria-hidden="true" className={`tbl-col-drop-seam-track ${colSeamCls}`} />}
                    {summary ? (
                      <span title={ROLLUP_MODE_LABELS[col.rollup]}>
                        <small className="muted">{ROLLUP_MODE_LABELS[col.rollup]} </small>
                        <strong>{summary}</strong>
                      </span>
                    ) : null}
                  </td>
                );
              })}
              <td className="tbl-td tbl-col-tail" />
            </tr>
          </tfoot>
        </table>
      </div>

      {effectiveContextMenu && contextMenuItem && (
        <TableCellContextMenu
          doc={doc}
          item={contextMenuItem}
          menu={effectiveContextMenu}
          scrollerRef={scrollRef}
          onClose={() => {
            setContextMenu(null);
            gridRef.current?.focus({ preventScroll: true });
          }}
          onStartEdit={onStartEdit}
          onCommand={onCommand}
          onIndentRow={(rowId) => {
            flashMovedRow(rowId);
            onCommand({ kind: 'row.indent', rowId });
          }}
          onOutdentRow={(rowId) => {
            flashMovedRow(rowId);
            onCommand({ kind: 'row.outdent', rowId });
          }}
          onOpenRow={onOpenRow}
          onSendRowToToday={onSendRowToToday}
          onOpenLink={onOpenLink}
          onCopyText={onCopyText}
        />
      )}
      {effectiveHeaderContextMenu && (
        <TableHeaderContextMenu
          doc={doc}
          view={view}
          visibleColumns={cols}
          menu={effectiveHeaderContextMenu}
          scrollerRef={scrollRef}
          onClose={() => {
            setHeaderContextMenu(null);
            gridRef.current?.focus({ preventScroll: true });
          }}
          onCommand={onCommand}
          onInsertColumn={handleInsertColumn}
          onMoveColumn={handleMoveColumnByStep}
          onOpenColumnManager={onOpenColumnManager}
        />
      )}
    </div>
  );
}

/**
 * TABLE-R21: Floating bottom batch action bar shown when one or more rows are checked.
 */
export function TablesBatchBar({
  doc,
  checkedCount,
  onClearSelection,
  onBatchUpdateCells,
  onBatchHierarchy,
  onBatchDelete,
}: {
  doc: TableDocument;
  checkedCount: number;
  onClearSelection: () => void;
  onBatchUpdateCells: (columnId: FieldTarget, value: CellValue) => void;
  onBatchHierarchy: (direction: 'indent' | 'outdent') => void;
  onBatchDelete: () => void;
}) {
  const editableCols = doc.columns.filter((c) => c.type !== 'formula');
  const [selectedField, setSelectedField] = useState<FieldTarget>(() => editableCols[0]?.id ?? 'title');
  const [rawVal, setRawVal] = useState('');

  const resolvedField: FieldTarget =
    selectedField === 'title' || editableCols.some((c) => c.id === selectedField)
      ? selectedField
      : (editableCols[0]?.id ?? 'title');
  const col = resolvedField === 'title' ? null : editableCols.find((c) => c.id === resolvedField) ?? null;

  const applyBatchValue = () => {
    let val: CellValue;
    if (!col) {
      val = rawVal;
    } else if (col.type === 'checkbox') {
      val = (rawVal || 'true') === 'true';
    } else if (col.type === 'select') {
      val = rawVal || null;
    } else if (col.type === 'multiSelect') {
      val = rawVal ? [rawVal] : [];
    } else if (col.type === 'rating') {
      val = rawVal ? Number(rawVal) : null;
    } else {
      val = rawVal;
    }
    onBatchUpdateCells(resolvedField, val);
  };

  return (
    <div className="tbl-batch-bar" role="toolbar" aria-label="批量行操作">
      <span className="tbl-batch-count num">已选 {checkedCount} 行</span>
      <button type="button" className="btn btn-ghost btn-xs subtle" onClick={onClearSelection}>
        取消选择
      </button>

      <span className="tbl-batch-divider" aria-hidden="true" />

      <div className="tbl-batch-edit">
        <select
          className="select compact-select"
          aria-label="批量修改字段"
          value={resolvedField}
          onChange={(e) => {
            const nextField = e.target.value as FieldTarget;
            setSelectedField(nextField);
            const nextCol = editableCols.find((c) => c.id === nextField);
            setRawVal(nextCol?.type === 'checkbox' ? 'true' : '');
          }}
        >
          {editableCols.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
          <option value="title">标题</option>
        </select>

        {col?.type === 'checkbox' ? (
          <select
            className="select compact-select"
            aria-label="批量字段值"
            value={rawVal || 'true'}
            onChange={(e) => setRawVal(e.target.value)}
          >
            <option value="true">设为已勾选</option>
            <option value="false">设为未勾选</option>
          </select>
        ) : col?.type === 'rating' ? (
          <select
            className="select compact-select"
            aria-label="批量字段值"
            value={rawVal}
            onChange={(e) => setRawVal(e.target.value)}
          >
            <option value="">清空评分</option>
            {[5, 4, 3, 2, 1].map((n) => (
              <option key={n} value={String(n)}>
                {'★'.repeat(n)} ({n} 星)
              </option>
            ))}
          </select>
        ) : col?.type === 'select' || col?.type === 'multiSelect' ? (
          <select
            className="select compact-select"
            aria-label="批量字段值"
            value={rawVal}
            onChange={(e) => setRawVal(e.target.value)}
          >
            <option value="">清空标签</option>
            {(col.options ?? []).map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        ) : (
          <input
            type={col?.type === 'date' ? 'date' : 'text'}
            className="input tbl-batch-input"
            aria-label="批量字段值"
            placeholder={col?.type === 'number' ? '数值（留空清空）' : '新值（留空清空）'}
            value={rawVal}
            onChange={(e) => setRawVal(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                applyBatchValue();
              }
            }}
          />
        )}

        <button type="button" className="btn btn-secondary btn-xs" onClick={applyBatchValue}>
          批量应用
        </button>
      </div>

      <span className="tbl-batch-divider" aria-hidden="true" />

      <button
        type="button"
        className="btn btn-ghost btn-xs"
        onClick={() => onBatchHierarchy('indent')}
      >
        <Icon name="indent" size={14} />
        <span>缩进</span>
      </button>
      <button
        type="button"
        className="btn btn-ghost btn-xs"
        onClick={() => onBatchHierarchy('outdent')}
      >
        <Icon name="outdent" size={14} />
        <span>升级</span>
      </button>

      <button
        type="button"
        className="btn btn-ghost btn-xs danger-text"
        onClick={onBatchDelete}
      >
        <Icon name="trash" size={14} />
        <span>删除所选</span>
      </button>
    </div>
  );
}

function ColumnHeaderCell({
  column,
  sortDir,
  isDragging,
  isJustMoved,
  seamPosCls,
  dropSide,
  canAcceptDrop,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  onContextMenu,
  onToggleSort,
  onStartResize,
}: {
  column: TableColumn;
  sortDir: 'asc' | 'desc' | null;
  isDragging: boolean;
  isJustMoved: boolean;
  seamPosCls: 'is-left' | 'is-right' | null;
  dropSide: 'before' | 'after' | null;
  canAcceptDrop: boolean;
  onDragStart: () => void;
  onDragOver: (side: 'before' | 'after') => void;
  onDrop: (side: 'before' | 'after') => void;
  onDragEnd: () => void;
  onContextMenu: (e: ReactMouseEvent<HTMLElement>) => void;
  onToggleSort: () => void;
  onStartResize: (startX: number) => void;
}) {
  const colCls = `tbl-col-${safeCssToken(column.id)}`;
  const typeBadge: Record<TableColumn['type'], string> = {
    text: 'Aa',
    number:
      column.numberFormat === 'currency'
        ? '¥'
        : column.numberFormat === 'percent'
          ? '%'
          : column.numberFormat === 'progress'
            ? '进度'
            : '#',
    select: '单选',
    multiSelect: '多选',
    checkbox: '✓',
    date: '日期',
    url: '链接',
    rating: '★',
    formula: 'fx',
  };
  return (
    <th
      scope="col"
      data-col-id={column.id}
      draggable={true}
      className={`tbl-th ${colCls}${isDragging ? ' is-dragging' : ''}${isJustMoved ? ' is-col-just-moved' : ''}${seamPosCls ? ' has-col-seam' : ''}`}
      aria-sort={sortDir === 'asc' ? 'ascending' : sortDir === 'desc' ? 'descending' : 'none'}
      onContextMenu={onContextMenu}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', column.id);
        onDragStart();
      }}
      onDragOver={(e) => {
        if (!canAcceptDrop) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const rect = e.currentTarget.getBoundingClientRect();
        const side: 'before' | 'after' = e.clientX - rect.left < rect.width / 2 ? 'before' : 'after';
        onDragOver(side);
      }}
      onDrop={(e) => {
        if (!canAcceptDrop) return;
        e.preventDefault();
        const rect = e.currentTarget.getBoundingClientRect();
        const fallbackSide: 'before' | 'after' = e.clientX - rect.left < rect.width / 2 ? 'before' : 'after';
        onDrop(dropSide ?? fallbackSide);
      }}
      onDragEnd={onDragEnd}
    >
      {seamPosCls && (
        <span aria-hidden="true" className={`tbl-col-drop-seam ${seamPosCls}`}>
          <span className="tbl-col-drop-seam-dot" />
        </span>
      )}
      <button
        type="button"
        className="tbl-th-btn"
        title={`点击按「${column.name}」排序，右键配置列与汇总，按住左右拖动调整顺序`}
        onClick={onToggleSort}
      >
        <span className="tbl-th-type">{typeBadge[column.type]}</span>
        <span className="ellipsis">{column.name}</span>
        {sortDir && (
          <span className="tbl-sort-pill">{sortDir === 'asc' ? '↑' : '↓'}</span>
        )}
      </button>
      <span
        role="separator"
        aria-orientation="vertical"
        className="tbl-col-resizer"
        onMouseDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onStartResize(e.clientX);
        }}
      />
    </th>
  );
}

function TitleInlineInput({
  initial,
  onDraftChange,
  onCommit,
  onStepTab,
  onCancel,
}: {
  initial: string;
  onDraftChange?: (next: string) => void;
  onCommit: (next: string) => void;
  onStepTab?: (delta: 1 | -1) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const doneRef = useRef(false);
  return (
    <input
      autoFocus
      type="text"
      className="tbl-inline-input tbl-title-input"
      aria-label="编辑行标题"
      placeholder="输入标题…"
      value={draft}
      onChange={(e) => {
        setDraft(e.target.value);
        onDraftChange?.(e.target.value);
      }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      onBlur={(e) => {
        if (!e.currentTarget.isConnected || doneRef.current) return;
        doneRef.current = true;
        onCommit(draft);
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Tab') {
          e.preventDefault();
          e.stopPropagation();
          const delta: 1 | -1 = e.shiftKey ? -1 : 1;
          doneRef.current = true;
          onCommit(draft);
          onStepTab?.(delta);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          doneRef.current = true;
          onCommit(draft);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          doneRef.current = true;
          onCancel();
        }
      }}
    />
  );
}
