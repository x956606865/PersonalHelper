import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import { VIRTUALIZE_ROW_THRESHOLD } from '../../core/tables-projection';
import type { TableCommand, TableDocument } from '../../contracts/tables';
import { formatCellPlainText, isCellEmpty } from '../../core/tables-columns';
import type { TableProjection } from '../../core/tables-projection';
import { Icon } from '../components/icon';
import { TagPill } from './tables-cell';
import { useFlipElements, useSettleHighlight } from './tables-motion';

type BoardLaneItem = TableProjection['boardLanes'][number];

type LaneCardsProps = {
  rows: BoardLaneItem['rows'];
  dragId: string | null;
  children: (item: BoardLaneItem['rows'][number]) => ReactNode;
};

function AllLaneCards({ rows, children }: LaneCardsProps) {
  return rows.map(children);
}

function VirtualLaneCards({ rows, dragId, children }: LaneCardsProps) {
  const list = useRef<HTMLDivElement>(null);
  const scope = 'tbl-cards-' + useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [margin, setMargin] = useState(0);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const getScrollElement = useCallback(() => list.current?.closest<HTMLDivElement>('.tbl-board-scroll') ?? null, []);
  useLayoutEffect(() => {
    const scroller = getScrollElement();
    if (scroller && list.current) {
      setMargin(list.current.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop);
    }
  }, [getScrollElement]);
  const getItemKey = useCallback((index: number) => rows[index]!.row.id, [rows]);
  const pinned = useMemo(() => [dragId, focusedId].filter(Boolean).map(id => rows.findIndex(item => item.row.id === id)), [rows, dragId, focusedId]);
  const virtual = useVirtualizer({
    count: rows.length, getScrollElement, getItemKey,
    estimateSize: () => 148, gap: 8, overscan: 5, scrollMargin: margin,
    initialRect: { height: 640, width: 276 },
    rangeExtractor: range => {
      const indices = defaultRangeExtractor(range);
      for (const index of pinned) if (index >= 0 && !indices.includes(index)) indices.push(index);
      return indices.sort((a, b) => a - b);
    },
  });
  const items = virtual.getVirtualItems();
  // Position the measured wrappers, leaving each card's transform available for drag feedback.
  const rules = items.map(item => `#${scope} > [data-index="${item.index}"] { top: ${item.start - margin}px; }`).join('\n');
  return <div ref={list} id={scope} className="tbl-virtual-cards"
    onFocus={e => setFocusedId(e.target.closest<HTMLElement>('[data-card-id]')?.dataset.cardId ?? null)}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocusedId(null); }}>
    <style>{`#${scope} { height: ${virtual.getTotalSize()}px; }\n${rules}`}</style>
    {items.map(item => <div key={item.key} data-index={item.index} ref={virtual.measureElement}>
      {children(rows[item.index]!)}
    </div>)}
  </div>;
}

export function resolveBoardCardHoverTarget(opts: {
  draggedParentId: string | null;
  draggedOptionId: string | null;
  laneKey: string;
  laneOptionId: string | null;
  targetCardId: string;
  targetParentId: string | null;
  side: 'before' | 'after';
}): { laneKey: string; cardId: string | null; side: 'before' | 'after' | 'end' } | null {
  if (opts.draggedParentId === opts.targetParentId) {
    return { laneKey: opts.laneKey, cardId: opts.targetCardId, side: opts.side };
  }
  if (opts.draggedOptionId !== opts.laneOptionId) {
    return { laneKey: opts.laneKey, cardId: null, side: 'end' };
  }
  return null;
}

export function TablesBoard({
  doc,
  projection,
  selectedRowId,
  onCommand,
  onOpenRow,
}: {
  doc: TableDocument;
  projection: TableProjection;
  selectedRowId: string | null;
  onCommand: (cmd: TableCommand) => void;
  onOpenRow: (rowId: string) => void;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [dragCardId, setDragCardId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    laneKey: string;
    cardId: string | null;
    side: 'before' | 'after' | 'end';
  } | null>(null);
  const [justMovedCardId, flashMovedCard] = useSettleHighlight();

  const boardOrderKey = useMemo(
    () =>
      projection.boardLanes
        .map((l) => `${l.optionId ?? '_'}:${l.rows.map((r) => r.row.id).join(',')}`)
        .join('|'),
    [projection.boardLanes],
  );

  useFlipElements({
    scrollerRef,
    scopeKey: doc.id,
    orderKey: boardOrderKey,
    selector: 'article.tbl-board-card[data-card-id]',
    idAttr: 'data-card-id',
    axis: 'both',
  });

  const draggedRow = useMemo(
    () => (dragCardId ? doc.rows.find((r) => r.id === dragCardId) ?? null : null),
    [doc.rows, dragCardId],
  );

  const boardCol = projection.boardColumn;
  if (!boardCol || boardCol.type !== 'select') {
    return (
      <div className="tbl-board-empty">
        <p className="muted">看板视图需要一个「单选」类型的列来分栏展示。</p>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => onCommand({ kind: 'column.add', name: '状态', type: 'select' })}
        >
          <Icon name="plus" size={14} />新增「状态」单选列
        </button>
      </div>
    );
  }

  const previewCols = projection.visibleColumns.filter((c) => c.id !== boardCol.id).slice(0, 4);

  const commitCardDrop = (
    lane: BoardLaneItem,
    targetCardId: string | null,
    side: 'before' | 'after' | 'end',
  ) => {
    if (!dragCardId) return;
    const dragged = doc.rows.find((r) => r.id === dragCardId);
    if (!dragged) return;
    const currentLaneOpt = typeof dragged.cells[boardCol.id] === 'string' ? (dragged.cells[boardCol.id] as string) : null;
    const nextOptionId = lane.optionId;
    if (targetCardId === dragCardId && currentLaneOpt === nextOptionId) return;

    const targetRow = targetCardId ? doc.rows.find((r) => r.id === targetCardId) ?? null : null;
    const canReorderAgainstTarget =
      Boolean(targetRow && targetRow.id !== dragCardId && targetRow.parentId === dragged.parentId);
    if (!canReorderAgainstTarget && currentLaneOpt === nextOptionId) return;

    const sameParentLaneCards = lane.rows
      .map((item) => item.row)
      .filter((r) => r.id !== dragCardId && r.parentId === dragged.parentId);
    let beforeRowId: string | null = null;
    if (canReorderAgainstTarget && targetCardId) {
      if (side === 'before') {
        beforeRowId = targetCardId;
      } else {
        const idx = sameParentLaneCards.findIndex((r) => r.id === targetCardId);
        beforeRowId = idx >= 0 ? sameParentLaneCards[idx + 1]?.id ?? null : null;
      }
    }

    flashMovedCard(dragged.id);
    onCommand({
      kind: 'row.move',
      rowId: dragged.id,
      parentId: dragged.parentId,
      beforeRowId,
      cellsPatch: { [boardCol.id]: nextOptionId },
    });
  };

  return (
    <div ref={scrollerRef} className="tbl-board-scroll" role="region" aria-label={`${doc.name} 看板视图`}>
      <div className="tbl-board-lanes">
        {projection.boardLanes.map((lane) => {
          const Cards = projection.totalRowCount >= VIRTUALIZE_ROW_THRESHOLD && lane.rows.length > 12
            ? VirtualLaneCards : AllLaneCards;
          const laneKey = lane.optionId ?? '__none__';
          const isLaneTarget = Boolean(
            dragCardId && dropTarget?.laneKey === laneKey && dropTarget.cardId === null,
          );
          return (
            <section
              key={laneKey}
              className={`tbl-board-lane${isLaneTarget ? ' is-drop-target' : ''}`}
              aria-label={lane.label}
              onDragOver={(e) => {
                if (!dragCardId) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                setDropTarget((cur) =>
                  cur && cur.laneKey === laneKey && cur.cardId === null
                    ? cur
                    : { laneKey, cardId: null, side: 'end' },
                );
              }}
              onDrop={(e) => {
                if (!dragCardId) return;
                e.preventDefault();
                commitCardDrop(lane, null, 'end');
                setDragCardId(null);
                setDropTarget(null);
              }}
            >
              <header className="tbl-board-lane-head">
                {lane.color ? (
                  <TagPill label={lane.label} color={lane.color} />
                ) : (
                  <span className="tbl-group-title">{lane.label}</span>
                )}
                <span className="tbl-subcount-badge num">{lane.rows.length}</span>
              </header>

              <div className="tbl-board-cards">
                <Cards rows={lane.rows} dragId={dragCardId}>{(item) => {
                  const { row, ancestorPath, hasChildren, childCount, rollups } = item;
                  const active = selectedRowId === row.id;
                  const isDragging = dragCardId === row.id;
                  const cardDropSide =
                    dragCardId && dropTarget?.laneKey === laneKey && dropTarget.cardId === row.id
                      ? dropTarget.side
                      : null;
                  return (
                    <article
                      key={row.id}
                      data-card-id={row.id}
                      draggable={true}
                      className={`tbl-board-card${active ? ' is-selected' : ''}${isDragging ? ' is-dragging' : ''}${justMovedCardId === row.id ? ' is-just-moved' : ''}`}
                      tabIndex={-1}
                      onClick={event => {
                        event.currentTarget.focus({ preventScroll: true });
                        onOpenRow(row.id);
                      }}
                      onDragStart={(e) => {
                        const fromInteractive = (e.target as HTMLElement | null)?.closest('select, button');
                        if (fromInteractive) {
                          e.preventDefault();
                          return;
                        }
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', row.id);
                        setDragCardId(row.id);
                      }}
                      onDragOver={(e) => {
                        if (!dragCardId || !draggedRow) return;
                        e.preventDefault();
                        e.stopPropagation();
                        e.dataTransfer.dropEffect = 'move';
                        if (dragCardId === row.id) return;
                        const rect = e.currentTarget.getBoundingClientRect();
                        const side: 'before' | 'after' =
                          e.clientY - rect.top < rect.height / 2 ? 'before' : 'after';
                        const draggedOpt =
                          typeof draggedRow.cells[boardCol.id] === 'string'
                            ? (draggedRow.cells[boardCol.id] as string)
                            : null;
                        const resolved = resolveBoardCardHoverTarget({
                          draggedParentId: draggedRow.parentId,
                          draggedOptionId: draggedOpt,
                          laneKey,
                          laneOptionId: lane.optionId,
                          targetCardId: row.id,
                          targetParentId: row.parentId,
                          side,
                        });
                        setDropTarget((cur) => {
                          if (!resolved) return null;
                          return cur &&
                            cur.laneKey === resolved.laneKey &&
                            cur.cardId === resolved.cardId &&
                            cur.side === resolved.side
                            ? cur
                            : resolved;
                        });
                      }}
                      onDrop={(e) => {
                        if (!dragCardId) return;
                        e.preventDefault();
                        e.stopPropagation();
                        const rect = e.currentTarget.getBoundingClientRect();
                        const fallbackSide: 'before' | 'after' =
                          e.clientY - rect.top < rect.height / 2 ? 'before' : 'after';
                        commitCardDrop(lane, row.id, cardDropSide === 'before' || cardDropSide === 'after' ? cardDropSide : fallbackSide);
                        setDragCardId(null);
                        setDropTarget(null);
                      }}
                      onDragEnd={() => {
                        setDragCardId(null);
                        setDropTarget(null);
                      }}
                    >
                      {cardDropSide === 'before' && (
                        <span aria-hidden="true" className="tbl-board-drop-line is-before">
                          <span className="tbl-drop-seam-dot" />
                        </span>
                      )}
                      {cardDropSide === 'after' && (
                        <span aria-hidden="true" className="tbl-board-drop-line is-after">
                          <span className="tbl-drop-seam-dot" />
                        </span>
                      )}
                      {ancestorPath.length > 0 && (
                        <div className="tbl-board-crumb ellipsis" title={ancestorPath.join(' / ')}>
                          {ancestorPath.join(' / ')}
                        </div>
                      )}
                      <div className="tbl-board-card-top">
                        <span className="tbl-board-grip" aria-hidden="true">
                          <Icon name="grip" size={12} />
                        </span>
                        <h3 className={`tbl-board-card-title grow${!row.title ? ' is-untitled' : ''}`}>
                          {row.title || '未命名条目'}
                        </h3>
                        {hasChildren && (
                          <span className="tbl-subcount-badge num" title="包含子项">
                            {childCount} 子项
                          </span>
                        )}
                      </div>

                      <div className="tbl-board-card-props">
                        {previewCols.map((col) => {
                          const raw = row.cells[col.id];
                          const text = !isCellEmpty(col.type, raw)
                            ? formatCellPlainText(col, raw)
                            : (hasChildren ? rollups[col.id] : '');
                          if (!text) return null;
                          return (
                            <div key={col.id} className="tbl-board-prop">
                              <span className="muted">{col.name}</span>
                              <span className="ellipsis num">{text}</span>
                            </div>
                          );
                        })}
                      </div>

                      <div className="tbl-board-card-foot" onClick={(e) => e.stopPropagation()}>
                        <select
                          className="select compact-select tbl-lane-Move"
                          aria-label={`移动 ${row.title || '条目'} 到分栏`}
                          value={typeof row.cells[boardCol.id] === 'string' ? (row.cells[boardCol.id] as string) : ''}
                          onChange={(e) =>
                            onCommand({
                              kind: 'row.updateCell',
                              rowId: row.id,
                              columnId: boardCol.id,
                              value: e.target.value || null,
                            })
                          }
                        >
                          <option value="">未归类</option>
                          {(boardCol.options ?? []).map((opt) => (
                            <option key={opt.id} value={opt.id}>{opt.label}</option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="btn btn-ghost btn-xs"
                          onClick={() => onOpenRow(row.id)}
                        >
                          详情
                        </button>
                      </div>
                    </article>
                  );
                }}</Cards>

                <button
                  type="button"
                  className="tbl-board-add-btn"
                  onClick={() =>
                    onCommand({
                      kind: 'row.add',
                      parentId: null,
                      title: '新卡片',
                      cells: lane.optionId ? { [boardCol.id]: lane.optionId } : {},
                    })
                  }
                >
                  <Icon name="plus" size={14} />新建卡片
                </button>
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
