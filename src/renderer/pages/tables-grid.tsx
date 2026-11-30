import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type {
  FieldTarget,
  TableColumn,
  TableCommand,
  TableDocument,
  TableView,
} from '../../contracts/tables';
import { ROLLUP_MODE_LABELS } from '../../core/tables-columns';
import type { ProjectedGroup, ProjectedRow, TableProjection } from '../../core/tables-projection';
import { Icon } from '../components/icon';
import { CellDisplay, CellInlineEditor, TagPill } from './tables-cell';

export interface GridCellCoord {
  rowId: string;
  columnId: FieldTarget;
}

function safeCssToken(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '');
}

export function TablesGrid({
  doc,
  view,
  projection,
  selectedRowId,
  activeCell,
  editingCell,
  onFocusCell,
  onStartEdit,
  onStopEdit,
  onCommand,
  onOpenRow,
  onOpenLink,
}: {
  doc: TableDocument;
  view: TableView;
  projection: TableProjection;
  selectedRowId: string | null;
  activeCell: GridCellCoord | null;
  editingCell: GridCellCoord | null;
  onFocusCell: (coord: GridCellCoord) => void;
  onStartEdit: (coord: GridCellCoord) => void;
  onStopEdit: () => void;
  onCommand: (cmd: TableCommand) => void;
  onOpenRow: (rowId: string) => void;
  onOpenLink: (url: string) => void;
}) {
  const [liveWidths, setLiveWidths] = useState<Record<string, number>>({});
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const gridRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const scopeClass = `tbl-scope-${safeCssToken(doc.id)}`;
  const cols = projection.visibleColumns;
  const fieldOrder: FieldTarget[] = useMemo(() => ['title', ...cols.map((c) => c.id)], [cols]);

  // Keep the active cell scrolled into the visible viewport beyond the sticky title column, header, and footer (#15).
  useEffect(() => {
    if (!activeCell) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    const cell = scroller.querySelector<HTMLElement>(
      `td[data-cell-row="${activeCell.rowId}"][data-cell-col="${activeCell.columnId}"]`,
    );
    if (!cell) return;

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
    return lines.join('\n');
  }, [scopeClass, cols, liveWidths, view.titleWidth]);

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
    if (editingCell || e.nativeEvent.isComposing) return;
    if (!activeCell && visibleRowsInOrder[0]) {
      if (['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Enter'].includes(e.key)) {
        e.preventDefault();
        onFocusCell({ rowId: visibleRowsInOrder[0].row.id, columnId: 'title' });
      }
      return;
    }
    if (!activeCell) return;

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
      if (currentItem.canIndent) onCommand({ kind: 'row.indent', rowId: currentItem.row.id });
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key === '[') {
      e.preventDefault();
      if (currentItem.canOutdent) onCommand({ kind: 'row.outdent', rowId: currentItem.row.id });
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

    if ((e.key === 'Backspace' || e.key === 'Delete') && activeCell.columnId !== 'title') {
      const col = cols.find((c) => c.id === activeCell.columnId);
      if (col && col.type !== 'checkbox') {
        e.preventDefault();
        onCommand({ kind: 'row.updateCell', rowId: currentItem.row.id, columnId: col.id, value: null });
      }
    }
  };

  const toggleGroup = (key: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const renderDataRow = (item: ProjectedRow) => {
    const { row, depth, hasChildren, childCount, rollups } = item;
    const isRowSelected = selectedRowId === row.id || activeCell?.rowId === row.id;
    const titleFocused = activeCell?.rowId === row.id && activeCell.columnId === 'title';
    const titleEditing = editingCell?.rowId === row.id && editingCell.columnId === 'title';

    return (
      <tr key={row.id} className={`tbl-row${isRowSelected ? ' is-selected' : ''}${hasChildren ? ' is-parent' : ''}`}>
        <td
          data-cell-row={row.id}
          data-cell-col="title"
          className={`tbl-td tbl-col-title tbl-sticky-col${titleFocused ? ' is-focused' : ''}`}
          onClick={() => {
            if (titleEditing) return;
            gridRef.current?.focus({ preventScroll: true });
            onFocusCell({ rowId: row.id, columnId: 'title' });
          }}
          onDoubleClick={() => {
            if (!titleEditing) onStartEdit({ rowId: row.id, columnId: 'title' });
          }}
        >
          <div className={`tbl-title-cell tbl-depth-${Math.min(depth, 8)}`}>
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
                initial={row.title}
                onCommit={(next) => {
                  if (next !== row.title) {
                    onCommand({ kind: 'row.updateCell', rowId: row.id, columnId: 'title', value: next });
                  }
                  onStopEdit();
                  gridRef.current?.focus({ preventScroll: true });
                }}
                onStepTab={(delta) => stepCellHorizontally(row.id, 'title', delta)}
                onCancel={() => {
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

            <div className="tbl-row-quick" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                className="tbl-quick-btn"
                title="添加子行（⌥⌘Enter）"
                aria-label="添加子行"
                onClick={() => onCommand({ kind: 'row.add', parentId: row.id, title: '' })}
              >
                <Icon name="plus" size={12} />
              </button>
              {item.canIndent && (
                <button
                  type="button"
                  className="tbl-quick-btn"
                  title="缩进为上一行子项（⌘]）"
                  aria-label="缩进为子行"
                  onClick={() => onCommand({ kind: 'row.indent', rowId: row.id })}
                >
                  <Icon name="indent" size={12} />
                </button>
              )}
              {item.canOutdent && (
                <button
                  type="button"
                  className="tbl-quick-btn"
                  title="提升层级（⌘[）"
                  aria-label="提升层级"
                  onClick={() => onCommand({ kind: 'row.outdent', rowId: row.id })}
                >
                  <Icon name="outdent" size={12} />
                </button>
              )}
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
          return (
            <td
              key={col.id}
              data-cell-row={row.id}
              data-cell-col={col.id}
              className={`tbl-td ${colCls}${isFocused ? ' is-focused' : ''}${isEditing ? ' is-editing' : ''}`}
              onClick={() => {
                if (isEditing) return;
                gridRef.current?.focus({ preventScroll: true });
                if (isFocused && col.type !== 'checkbox') {
                  onStartEdit({ rowId: row.id, columnId: col.id });
                } else {
                  onFocusCell({ rowId: row.id, columnId: col.id });
                  if (col.type === 'select' || col.type === 'multiSelect') {
                    onStartEdit({ rowId: row.id, columnId: col.id });
                  }
                }
              }}
              onDoubleClick={() => {
                if (!isEditing && col.type !== 'checkbox') onStartEdit({ rowId: row.id, columnId: col.id });
              }}
            >
              {isEditing ? (
                <CellInlineEditor
                  rowId={row.id}
                  column={col}
                  value={row.cells[col.id]}
                  onCommand={onCommand}
                  onDone={() => {
                    onStopEdit();
                    gridRef.current?.focus({ preventScroll: true });
                  }}
                  onStepTab={(delta) => stepCellHorizontally(row.id, col.id, delta)}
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
                  onOpenLink={onOpenLink}
                />
              )}
            </td>
          );
        })}
        <td className="tbl-td tbl-col-tail" />
      </tr>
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

  return (
    <div
      ref={gridRef}
      tabIndex={0}
      className={`tbl-grid-surface ${scopeClass}`}
      role="region"
      aria-label={`${doc.name} 数据表`}
      onKeyDown={handleGridKeyDown}
    >
      <style>{widthRules}</style>
      <div ref={scrollRef} className="tbl-scroll-area">
        <table className="tbl-table">
          <thead>
            <tr>
              <th scope="col" className="tbl-th tbl-col-title tbl-sticky-col">
                <div className="tbl-th-inner">
                  <Icon name="type" size={14} className="muted" />
                  <span className="ellipsis">标题 / 层级</span>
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
                  onToggleSort={() => {
                    const current = view.sorts.find((s) => s.columnId === col.id);
                    const nextSorts = !current
                      ? [{ id: col.id, columnId: col.id, direction: 'asc' as const }]
                      : current.direction === 'asc'
                        ? [{ id: col.id, columnId: col.id, direction: 'desc' as const }]
                        : [];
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
                return (
                  <td key={col.id} className={`tbl-td ${colCls} tbl-summary-cell num`}>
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
    </div>
  );
}

function ColumnHeaderCell({
  column,
  sortDir,
  onToggleSort,
  onStartResize,
}: {
  column: TableColumn;
  sortDir: 'asc' | 'desc' | null;
  onToggleSort: () => void;
  onStartResize: (startX: number) => void;
}) {
  const colCls = `tbl-col-${safeCssToken(column.id)}`;
  const typeBadge: Record<TableColumn['type'], string> = {
    text: 'Aa',
    number: column.numberFormat === 'currency' ? '¥' : column.numberFormat === 'percent' ? '%' : '#',
    select: '单选',
    multiSelect: '多选',
    checkbox: '✓',
    date: '日期',
    url: '链接',
  };
  return (
    <th
      scope="col"
      className={`tbl-th ${colCls}`}
      aria-sort={sortDir === 'asc' ? 'ascending' : sortDir === 'desc' ? 'descending' : 'none'}
    >
      <button
        type="button"
        className="tbl-th-btn"
        title={`点击按「${column.name}」排序`}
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
          onStartResize(e.clientX);
        }}
      />
    </th>
  );
}

function TitleInlineInput({
  initial,
  onCommit,
  onStepTab,
  onCancel,
}: {
  initial: string;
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
      onChange={(e) => setDraft(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={() => {
        if (doneRef.current) return;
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
