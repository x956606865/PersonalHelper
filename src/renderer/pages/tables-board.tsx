import type { TableCommand, TableDocument } from '../../contracts/tables';
import { formatCellPlainText, isCellEmpty } from '../../core/tables-columns';
import type { TableProjection } from '../../core/tables-projection';
import { Icon } from '../components/icon';
import { TagPill } from './tables-cell';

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

  return (
    <div className="tbl-board-scroll" role="region" aria-label={`${doc.name} 看板视图`}>
      <div className="tbl-board-lanes">
        {projection.boardLanes.map((lane) => (
          <section key={lane.optionId ?? '__none__'} className="tbl-board-lane" aria-label={lane.label}>
            <header className="tbl-board-lane-head">
              {lane.color ? (
                <TagPill label={lane.label} color={lane.color} />
              ) : (
                <span className="tbl-group-title">{lane.label}</span>
              )}
              <span className="tbl-subcount-badge num">{lane.rows.length}</span>
            </header>

            <div className="tbl-board-cards">
              {lane.rows.map((item) => {
                const { row, hasChildren, childCount, rollups } = item;
                const active = selectedRowId === row.id;
                return (
                  <article
                    key={row.id}
                    className={`tbl-board-card${active ? ' is-selected' : ''}`}
                    onClick={() => onOpenRow(row.id)}
                  >
                    <div className="tbl-board-card-top">
                      <h3 className={`tbl-board-card-title${!row.title ? ' is-untitled' : ''}`}>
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
              })}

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
        ))}
      </div>
    </div>
  );
}
