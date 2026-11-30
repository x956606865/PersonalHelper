import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { columnTypes, newTableEntityId, numberFormats, tagColors } from '../../contracts/tables';
import type {
  ColumnType,
  FieldTarget,
  FilterOperator,
  NumberFormat,
  RollupMode,
  SelectOption,
  TableColumn,
  TableCommand,
  TableDocument,
  TableHistoryState,
  TableView,
  TagColor,
  ViewFilter,
  ViewSort,
} from '../../contracts/tables';
import {
  COLUMN_SPECS,
  FILTER_OPERATOR_LABELS,
  ROLLUP_MODE_LABELS,
  TITLE_FILTER_OPERATORS,
} from '../../core/tables-columns';
import { exportTableAsCsv, exportTableAsMarkdown } from '../../core/tables-projection';
import type { TableProjection } from '../../core/tables-projection';
import { Icon } from '../components/icon';
import { Dialog, useToast } from '../components/ui';
import { TagPill } from './tables-cell';

type ActivePanel = 'filter' | 'sort' | 'group' | 'columns' | null;

export interface ColumnDialogOpenRequest {
  focusColumnId: string | null;
  seq: number;
}

export function TablesToolbar({
  doc,
  view,
  projection,
  searchQuery,
  historyState,
  exportMenuOpenPreview,
  columnDialogRequest,
  onSearchChange,
  onCommand,
  onUndo,
  onRedo,
  onCopyText,
  onOpenImportCsv,
}: {
  doc: TableDocument;
  view: TableView;
  projection: TableProjection;
  searchQuery: string;
  historyState?: TableHistoryState;
  exportMenuOpenPreview?: boolean;
  columnDialogRequest?: ColumnDialogOpenRequest | null;
  onSearchChange: (q: string) => void;
  onCommand: (cmd: TableCommand) => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onCopyText?: (text: string, successMessage: string) => void;
  onOpenImportCsv?: () => void;
}) {
  const [openPanel, setOpenPanel] = useState<ActivePanel>(null);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [focusedOptionsColId, setFocusedOptionsColId] = useState<string | null>(null);
  const exportWrapRef = useRef<HTMLDivElement>(null);
  const toast = useToast();

  const isExportOpen = exportMenuOpen || Boolean(exportMenuOpenPreview);

  useEffect(() => {
    if (!columnDialogRequest || columnDialogRequest.seq <= 0) return;
    setFocusedOptionsColId(columnDialogRequest.focusColumnId);
    setOpenPanel('columns');
  }, [columnDialogRequest]);

  useEffect(() => {
    if (!exportMenuOpen || typeof window === 'undefined') return;
    const onPointerDown = (e: PointerEvent) => {
      if (exportWrapRef.current && e.target instanceof Node && exportWrapRef.current.contains(e.target)) {
        return;
      }
      setExportMenuOpen(false);
    };
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setExportMenuOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [exportMenuOpen]);

  const togglePanel = (panel: Exclude<ActivePanel, null>) => {
    if (panel !== 'columns') setFocusedOptionsColId(null);
    setOpenPanel((cur) => {
      const next = cur === panel ? null : panel;
      if (next === null) setFocusedOptionsColId(null);
      return next;
    });
  };

  const hasParentRows = doc.rows.some((r) => doc.rows.some((child) => child.parentId === r.id));
  const selectColumns = doc.columns.filter((c) => c.type === 'select');

  const copyMarkdown = () => {
    const md = exportTableAsMarkdown(doc, projection);
    onCopyText?.(md, '已复制 Markdown 表格到剪贴板');
  };

  const copyCsvText = () => {
    const csv = exportTableAsCsv(doc, projection);
    onCopyText?.(csv, '已复制 CSV 文本到剪贴板');
  };

  const downloadCsv = () => {
    const csv = '\uFEFF' + exportTableAsCsv(doc, projection);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${doc.name || '表格'}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('success', '已导出 CSV 文件');
  };

  const handleExportMenuKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setExportMenuOpen(false);
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'));
      if (items.length === 0) return;
      const curIdx = items.indexOf(document.activeElement as HTMLButtonElement);
      const step = e.key === 'ArrowDown' ? 1 : -1;
      const nextIdx = curIdx < 0 ? 0 : (curIdx + items.length + step) % items.length;
      items[nextIdx]?.focus();
    }
  };

  return (
    <div className="tbl-toolbar-wrap">
      <div className="tbl-toolbar">
        <label className="search tbl-search">
          <Icon name="search" size={16} />
          <input
            type="search"
            className="input"
            placeholder="搜索标题、字段或备注…"
            aria-label="搜索表格内容"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
          />
        </label>

        <button
          type="button"
          className={`btn btn-sm tbl-tool-btn${view.filters.length > 0 ? ' is-active' : ''}`}
          aria-expanded={openPanel === 'filter'}
          onClick={() => togglePanel('filter')}
        >
          <Icon name="filter" size={14} />
          <span>筛选</span>
          {view.filters.length > 0 && <span className="tbl-pill-count num">{view.filters.length}</span>}
        </button>

        <button
          type="button"
          className={`btn btn-sm tbl-tool-btn${view.sorts.length > 0 ? ' is-active' : ''}`}
          aria-expanded={openPanel === 'sort'}
          onClick={() => togglePanel('sort')}
        >
          <Icon name="swap" size={14} />
          <span>排序</span>
          {view.sorts.length > 0 && <span className="tbl-pill-count num">{view.sorts.length}</span>}
        </button>

        {view.kind === 'table' ? (
          <button
            type="button"
            className={`btn btn-sm tbl-tool-btn${view.groupBy.length > 0 ? ' is-active' : ''}`}
            aria-expanded={openPanel === 'group'}
            onClick={() => togglePanel('group')}
          >
            <Icon name="folderTree" size={14} />
            <span>多级分组</span>
            {view.groupBy.length > 0 && <span className="tbl-pill-count num">{view.groupBy.length}</span>}
          </button>
        ) : (
          <label className="tbl-inline-label">
            <span className="caption muted">分栏字段</span>
            <select
              className="select compact-select"
              aria-label="看板分栏字段"
              value={projection.boardColumn?.id ?? ''}
              onChange={(e) =>
                onCommand({ kind: 'view.update', viewId: view.id, boardColumnId: e.target.value || null })
              }
            >
              {selectColumns.length === 0 && <option value="">无单选列</option>}
              {selectColumns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
        )}

        <button
          type="button"
          className={`btn btn-sm tbl-tool-btn${view.hiddenColumnIds.length > 0 ? ' is-active' : ''}`}
          onClick={() => togglePanel('columns')}
        >
          <Icon name="columns" size={14} />
          <span>字段与汇总</span>
        </button>

        <div className="grow" />

        {view.kind === 'table' && hasParentRows && (
          <div className="tbl-tree-bulk">
            <button
              type="button"
              className="btn btn-ghost btn-xs subtle"
              onClick={() => onCommand({ kind: 'row.setAllCollapsed', collapsed: false })}
            >
              展开层级
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-xs subtle"
              onClick={() => onCommand({ kind: 'row.setAllCollapsed', collapsed: true })}
            >
              折叠层级
            </button>
          </div>
        )}

        {historyState && (
          <div className="tbl-history-btns" role="group" aria-label="撤销与重做">
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-xs subtle"
              aria-label="撤销上一步"
              title="撤销（⌘Z）"
              disabled={!historyState.canUndo}
              onClick={onUndo}
            >
              <Icon name="undo" size={14} />
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-xs subtle"
              aria-label="重做下一步"
              title="重做（⇧⌘Z）"
              disabled={!historyState.canRedo}
              onClick={onRedo}
            >
              <Icon name="redo" size={14} />
            </button>
          </div>
        )}

        <button
          type="button"
          className="btn btn-ghost btn-xs subtle"
          onClick={onOpenImportCsv}
        >
          <Icon name="upload" size={14} />
          <span>导入 CSV</span>
        </button>

        <div ref={exportWrapRef} className="tbl-export-wrap">
          <button
            type="button"
            className={`btn btn-ghost btn-xs subtle tbl-export-trigger${isExportOpen ? ' is-active' : ''}`}
            aria-haspopup="menu"
            aria-expanded={isExportOpen}
            onClick={() => setExportMenuOpen((open) => !open)}
          >
            <Icon name="download" size={14} />
            <span>导出</span>
            <Icon name={isExportOpen ? 'chevronUp' : 'chevronDown'} size={12} />
          </button>

          {isExportOpen && (
            <div
              role="menu"
              aria-label="导出当前视图"
              className="tbl-export-menu"
              onKeyDown={handleExportMenuKeyDown}
            >
              <div className="tbl-ctx-heading">导出当前视图</div>
              <button
                type="button"
                role="menuitem"
                className="tbl-ctx-item"
                onClick={() => {
                  setExportMenuOpen(false);
                  copyMarkdown();
                }}
              >
                <Icon name="copy" size={14} />
                <span className="grow">复制 Markdown 表格</span>
                <span className="tbl-ctx-kbd">.md</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="tbl-ctx-item"
                onClick={() => {
                  setExportMenuOpen(false);
                  downloadCsv();
                }}
              >
                <Icon name="download" size={14} />
                <span className="grow">导出 CSV 文件</span>
                <span className="tbl-ctx-kbd">.csv</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="tbl-ctx-item"
                onClick={() => {
                  setExportMenuOpen(false);
                  copyCsvText();
                }}
              >
                <Icon name="file" size={14} />
                <span className="grow">复制 CSV 文本</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {openPanel === 'filter' && (
        <FilterBarPanel
          doc={doc}
          view={view}
          onCommand={onCommand}
          onClose={() => setOpenPanel(null)}
        />
      )}

      {openPanel === 'sort' && (
        <SortBarPanel
          doc={doc}
          view={view}
          onCommand={onCommand}
          onClose={() => setOpenPanel(null)}
        />
      )}

      {openPanel === 'group' && view.kind === 'table' && (
        <GroupBarPanel
          doc={doc}
          view={view}
          onCommand={onCommand}
          onClose={() => setOpenPanel(null)}
        />
      )}

      {openPanel === 'columns' && (
        <ColumnsManagerDialog
          doc={doc}
          view={view}
          focusedOptionsColumnId={focusedOptionsColId}
          onCommand={onCommand}
          onClose={() => {
            setFocusedOptionsColId(null);
            setOpenPanel(null);
          }}
        />
      )}
    </div>
  );
}

function operatorsForField(doc: TableDocument, target: FieldTarget): readonly FilterOperator[] {
  if (target === 'title') return TITLE_FILTER_OPERATORS;
  const col = doc.columns.find((c) => c.id === target);
  return col ? COLUMN_SPECS[col.type].operators : TITLE_FILTER_OPERATORS;
}

function FilterBarPanel({
  doc,
  view,
  onCommand,
  onClose,
}: {
  doc: TableDocument;
  view: TableView;
  onCommand: (cmd: TableCommand) => void;
  onClose: () => void;
}) {
  const updateFilters = (filters: ViewFilter[]) => {
    onCommand({ kind: 'view.update', viewId: view.id, filters });
  };

  const addFilter = () => {
    const firstCol = doc.columns[0];
    const target: FieldTarget = firstCol ? firstCol.id : 'title';
    const ops = operatorsForField(doc, target);
    updateFilters([
      ...view.filters,
      { id: newTableEntityId(), columnId: target, operator: ops[0]!, value: '' },
    ]);
  };

  return (
    <div className="tbl-config-shelf" role="region" aria-label="筛选条件配置">
      <div className="tbl-shelf-head">
        <span className="caption muted">满足以下全部条件时显示（子项命中会自动保留父级路径）</span>
        <div className="field-row">
          <button type="button" className="btn btn-secondary btn-xs" onClick={addFilter}>
            <Icon name="plus" size={12} />添加条件
          </button>
          {view.filters.length > 0 && (
            <button type="button" className="btn btn-ghost btn-xs subtle" onClick={() => updateFilters([])}>
              清空筛选
            </button>
          )}
          <button type="button" className="btn btn-ghost btn-xs subtle" onClick={onClose}>收起</button>
        </div>
      </div>

      {view.filters.length > 0 && (
        <div className="tbl-rule-list">
          {view.filters.map((rule) => {
            const ops = operatorsForField(doc, rule.columnId);
            const col = rule.columnId === 'title' ? null : doc.columns.find((c) => c.id === rule.columnId) ?? null;
            const needsValue = !['isEmpty', 'isNotEmpty', 'isChecked', 'isUnchecked'].includes(rule.operator);
            return (
              <div key={rule.id} className="tbl-rule-row">
                <select
                  className="select compact-select"
                  aria-label="筛选字段"
                  value={rule.columnId}
                  onChange={(e) => {
                    const nextTarget = e.target.value as FieldTarget;
                    const nextOps = operatorsForField(doc, nextTarget);
                    const nextOp = nextOps.includes(rule.operator) ? rule.operator : nextOps[0]!;
                    updateFilters(
                      view.filters.map((f) =>
                        f.id === rule.id ? { ...f, columnId: nextTarget, operator: nextOp, value: '' } : f,
                      ),
                    );
                  }}
                >
                  <option value="title">标题</option>
                  {doc.columns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>

                <select
                  className="select compact-select"
                  aria-label="筛选操作符"
                  value={rule.operator}
                  onChange={(e) =>
                    updateFilters(
                      view.filters.map((f) =>
                        f.id === rule.id ? { ...f, operator: e.target.value as FilterOperator } : f,
                      ),
                    )
                  }
                >
                  {ops.map((op) => <option key={op} value={op}>{FILTER_OPERATOR_LABELS[op]}</option>)}
                </select>

                {needsValue && (
                  col?.type === 'select' && (col.options ?? []).length > 0 ? (
                    <select
                      className="select compact-select"
                      aria-label="筛选选项值"
                      value={rule.value}
                      onChange={(e) =>
                        updateFilters(
                          view.filters.map((f) => (f.id === rule.id ? { ...f, value: e.target.value } : f)),
                        )
                      }
                    >
                      <option value="">选择标签…</option>
                      {(col.options ?? []).map((opt) => (
                        <option key={opt.id} value={opt.id}>{opt.label}</option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type={col?.type === 'date' ? 'date' : 'text'}
                      className="input tbl-rule-input"
                      aria-label="筛选匹配值"
                      placeholder="输入筛选值…"
                      value={rule.value}
                      onChange={(e) =>
                        updateFilters(
                          view.filters.map((f) => (f.id === rule.id ? { ...f, value: e.target.value } : f)),
                        )
                      }
                    />
                  )
                )}

                <button
                  type="button"
                  className="btn btn-ghost btn-icon btn-xs"
                  aria-label="删除此筛选条件"
                  onClick={() => updateFilters(view.filters.filter((f) => f.id !== rule.id))}
                >
                  <Icon name="x" size={12} />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function SortBarPanel({
  doc,
  view,
  onCommand,
  onClose,
}: {
  doc: TableDocument;
  view: TableView;
  onCommand: (cmd: TableCommand) => void;
  onClose: () => void;
}) {
  const updateSorts = (sorts: ViewSort[]) => {
    onCommand({ kind: 'view.update', viewId: view.id, sorts });
  };

  const addSort = () => {
    const firstTarget: FieldTarget = doc.columns[0]?.id ?? 'title';
    updateSorts([...view.sorts, { id: newTableEntityId(), columnId: firstTarget, direction: 'asc' }]);
  };

  return (
    <div className="tbl-config-shelf" role="region" aria-label="排序规则配置">
      <div className="tbl-shelf-head">
        <span className="caption muted">同级条目内按以下顺序排列（清空后恢复自定义拖拽/插入顺序）</span>
        <div className="field-row">
          <button type="button" className="btn btn-secondary btn-xs" onClick={addSort}>
            <Icon name="plus" size={12} />添加排序
          </button>
          {view.sorts.length > 0 && (
            <button type="button" className="btn btn-ghost btn-xs subtle" onClick={() => updateSorts([])}>
              恢复手动顺序
            </button>
          )}
          <button type="button" className="btn btn-ghost btn-xs subtle" onClick={onClose}>收起</button>
        </div>
      </div>

      {view.sorts.length > 0 && (
        <div className="tbl-rule-list">
          {view.sorts.map((rule) => (
            <div key={rule.id} className="tbl-rule-row">
              <select
                className="select compact-select"
                aria-label="排序字段"
                value={rule.columnId}
                onChange={(e) =>
                  updateSorts(
                    view.sorts.map((s) => (s.id === rule.id ? { ...s, columnId: e.target.value as FieldTarget } : s)),
                  )
                }
              >
                <option value="title">标题</option>
                {doc.columns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>

              <select
                className="select compact-select"
                aria-label="排序方向"
                value={rule.direction}
                onChange={(e) =>
                  updateSorts(
                    view.sorts.map((s) =>
                      s.id === rule.id ? { ...s, direction: e.target.value as 'asc' | 'desc' } : s,
                    ),
                  )
                }
              >
                <option value="asc">升序（A → Z / 小 → 大）</option>
                <option value="desc">降序（Z → A / 大 → 小）</option>
              </select>

              <button
                type="button"
                className="btn btn-ghost btn-icon btn-xs"
                aria-label="删除排序规则"
                onClick={() => updateSorts(view.sorts.filter((s) => s.id !== rule.id))}
              >
                <Icon name="x" size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function GroupBarPanel({
  doc,
  view,
  onCommand,
  onClose,
}: {
  doc: TableDocument;
  view: TableView;
  onCommand: (cmd: TableCommand) => void;
  onClose: () => void;
}) {
  const first = view.groupBy[0] ?? '';
  const second = view.groupBy[1] ?? '';

  const setGroupLevels = (g1: string, g2: string) => {
    const next = [g1, g2].filter((id, idx, arr) => Boolean(id) && arr.indexOf(id) === idx);
    onCommand({ kind: 'view.update', viewId: view.id, groupBy: next });
  };

  return (
    <div className="tbl-config-shelf" role="region" aria-label="多级分组配置">
      <div className="tbl-shelf-head">
        <div className="field-row">
          <label className="tbl-inline-label">
            <span className="caption muted">一级分组</span>
            <select
              className="select compact-select"
              aria-label="一级分组列"
              value={first}
              onChange={(e) => setGroupLevels(e.target.value, e.target.value ? second : '')}
            >
              <option value="">不分组</option>
              {doc.columns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>

          {first && (
            <label className="tbl-inline-label">
              <span className="caption muted">二级分组</span>
              <select
                className="select compact-select"
                aria-label="二级分组列"
                value={second}
                onChange={(e) => setGroupLevels(first, e.target.value)}
              >
                <option value="">无二级分组</option>
                {doc.columns
                  .filter((c) => c.id !== first)
                  .map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
          )}
        </div>

        <div className="field-row">
          {view.groupBy.length > 0 && (
            <button
              type="button"
              className="btn btn-ghost btn-xs subtle"
              onClick={() => setGroupLevels('', '')}
            >
              取消分组
            </button>
          )}
          <button type="button" className="btn btn-ghost btn-xs subtle" onClick={onClose}>收起</button>
        </div>
      </div>
    </div>
  );
}

function ColumnsManagerDialog({
  doc,
  view,
  focusedOptionsColumnId,
  onCommand,
  onClose,
}: {
  doc: TableDocument;
  view: TableView;
  focusedOptionsColumnId?: string | null;
  onCommand: (cmd: TableCommand) => void;
  onClose: () => void;
}) {
  const [newName, setNewName] = useState('');
  const [newType, setNewType] = useState<ColumnType>('text');
  const [newNumFmt, setNewNumFmt] = useState<NumberFormat>('plain');

  const hiddenSet = new Set(view.hiddenColumnIds);

  const toggleHidden = (colId: string) => {
    const next = hiddenSet.has(colId)
      ? view.hiddenColumnIds.filter((id) => id !== colId)
      : [...view.hiddenColumnIds, colId];
    onCommand({ kind: 'view.update', viewId: view.id, hiddenColumnIds: next });
  };

  const handleAddColumn = () => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    onCommand({
      kind: 'column.add',
      name: trimmed,
      type: newType,
      ...(newType === 'number' ? { numberFormat: newNumFmt } : {}),
    });
    setNewName('');
  };

  return (
    <Dialog
      title="字段与父行汇总管理"
      description="配置列类型、显示顺序，以及父层级行与表底部的自动汇总规则。"
      closeLabel="关闭字段管理"
      wide
      onClose={onClose}
      footer={<button type="button" className="btn btn-primary" onClick={onClose}>完成</button>}
    >
      <div className="tbl-col-mgr">
        <div className="tbl-col-add-bar">
          <input
            type="text"
            className="input grow"
            aria-label="新字段名称"
            placeholder="输入新列名称，例如：优先级 / 单价 / 参考链接…"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                handleAddColumn();
              }
            }}
          />
          <select
            className="select compact-select"
            aria-label="新字段类型"
            value={newType}
            onChange={(e) => setNewType(e.target.value as ColumnType)}
          >
            {columnTypes.map((t) => (
              <option key={t} value={t}>{COLUMN_SPECS[t].label}</option>
            ))}
          </select>
          {newType === 'number' && (
            <select
              className="select compact-select"
              aria-label="数字显示格式"
              value={newNumFmt}
              onChange={(e) => setNewNumFmt(e.target.value as NumberFormat)}
            >
              <option value="plain">普通数值</option>
              <option value="currency">金额 (¥)</option>
              <option value="percent">百分比 (%)</option>
            </select>
          )}
          <button type="button" className="btn btn-primary btn-sm" onClick={handleAddColumn}>
            <Icon name="plus" size={14} />新增字段
          </button>
        </div>

        <div className="tbl-col-list">
          {doc.columns.map((col, idx) => (
            <ColumnConfigItem
              key={col.id}
              column={col}
              isFirst={idx === 0}
              isLast={idx === doc.columns.length - 1}
              visible={!hiddenSet.has(col.id)}
              autoExpandOptions={col.id === focusedOptionsColumnId}
              onToggleVisible={() => toggleHidden(col.id)}
              onCommand={onCommand}
            />
          ))}
        </div>
      </div>
    </Dialog>
  );
}

const TAG_COLOR_NAMES: Record<TagColor, string> = {
  sakura: '樱粉',
  amber: '琥珀',
  emerald: '翠绿',
  sky: '晴空',
  violet: '堇紫',
  slate: '岩石',
  coral: '珊瑚',
  teal: '青碧',
};

function ColumnConfigItem({
  column,
  isFirst,
  isLast,
  visible,
  autoExpandOptions,
  onToggleVisible,
  onCommand,
}: {
  column: TableColumn;
  isFirst: boolean;
  isLast: boolean;
  visible: boolean;
  autoExpandOptions?: boolean;
  onToggleVisible: () => void;
  onCommand: (cmd: TableCommand) => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [nameDraft, setNameDraft] = useState(column.name);
  const [optionsOpen, setOptionsOpen] = useState(Boolean(autoExpandOptions));
  const [newOptLabel, setNewOptLabel] = useState('');
  const spec = COLUMN_SPECS[column.type];
  const hasOptions = column.type === 'select' || column.type === 'multiSelect';
  const options = column.options ?? [];

  useEffect(() => {
    setNameDraft(column.name);
  }, [column.name]);

  useEffect(() => {
    if (!autoExpandOptions) return;
    setOptionsOpen(true);
    cardRef.current?.scrollIntoView({ block: 'nearest' });
  }, [autoExpandOptions]);

  const updateOptions = (nextOptions: SelectOption[]) => {
    onCommand({ kind: 'column.update', columnId: column.id, options: nextOptions });
  };

  const handleAddOption = () => {
    const trimmed = newOptLabel.trim();
    if (!trimmed) return;
    onCommand({ kind: 'column.addOption', columnId: column.id, label: trimmed });
    setNewOptLabel('');
  };

  return (
    <div ref={cardRef} className="tbl-col-item-card">
      <div className="tbl-col-item">
        <button
          type="button"
          className="btn btn-ghost btn-icon btn-xs"
          aria-label={visible ? `隐藏 ${column.name}` : `显示 ${column.name}`}
          title={visible ? '在当前视图隐藏此列' : '在当前视图显示此列'}
          onClick={onToggleVisible}
        >
          <Icon name={visible ? 'eye' : 'eyeOff'} size={14} />
        </button>

        <input
          type="text"
          className="input tbl-col-name-input"
          aria-label="字段名称"
          value={nameDraft}
          onChange={(e) => setNameDraft(e.target.value)}
          onBlur={() => {
            const trimmed = nameDraft.trim();
            if (trimmed && trimmed !== column.name) {
              onCommand({ kind: 'column.update', columnId: column.id, name: trimmed });
            } else {
              setNameDraft(column.name);
            }
          }}
        />

        <select
          className="select compact-select"
          aria-label={`${column.name} 类型`}
          value={column.type}
          onChange={(e) => onCommand({ kind: 'column.update', columnId: column.id, type: e.target.value as ColumnType })}
        >
          {columnTypes.map((t) => (
            <option key={t} value={t}>{COLUMN_SPECS[t].label}</option>
          ))}
        </select>

        {column.type === 'number' && (
          <select
            className="select compact-select"
            aria-label={`${column.name} 数字格式`}
            value={column.numberFormat ?? 'plain'}
            onChange={(e) =>
              onCommand({
                kind: 'column.update',
                columnId: column.id,
                numberFormat: e.target.value as NumberFormat,
              })
            }
          >
            {numberFormats.map((fmt) => (
              <option key={fmt} value={fmt}>
                {fmt === 'currency' ? '金额 ¥' : fmt === 'percent' ? '百分比 %' : '普通数字'}
              </option>
            ))}
          </select>
        )}

        <select
          className="select compact-select"
          aria-label={`${column.name} 汇总方式`}
          value={column.rollup}
          onChange={(e) =>
            onCommand({ kind: 'column.update', columnId: column.id, rollup: e.target.value as RollupMode })
          }
        >
          {spec.supportedRollups.map((mode) => (
            <option key={mode} value={mode}>汇总：{ROLLUP_MODE_LABELS[mode]}</option>
          ))}
        </select>

        {hasOptions && (
          <button
            type="button"
            className={`btn btn-secondary btn-xs${optionsOpen ? ' is-active' : ''}`}
            aria-expanded={optionsOpen}
            aria-label={`管理 ${column.name} 选项`}
            onClick={() => setOptionsOpen((open) => !open)}
          >
            <span>选项 ({options.length})</span>
            <Icon name={optionsOpen ? 'chevronUp' : 'chevronDown'} size={12} />
          </button>
        )}

        <div className="tbl-col-item-actions">
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-xs"
            disabled={isFirst}
            aria-label="左移此列"
            title="前移此列"
            onClick={() => onCommand({ kind: 'column.move', columnId: column.id, direction: 'left' })}
          >
            <Icon name="chevronLeft" size={14} />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-xs"
            disabled={isLast}
            aria-label="右移此列"
            title="后移此列"
            onClick={() => onCommand({ kind: 'column.move', columnId: column.id, direction: 'right' })}
          >
            <Icon name="chevronRight" size={14} />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-xs danger-text"
            aria-label={`删除列 ${column.name}`}
            title="删除此列"
            onClick={() => onCommand({ kind: 'column.delete', columnId: column.id })}
          >
            <Icon name="trash" size={14} />
          </button>
        </div>
      </div>

      {hasOptions && optionsOpen && (
        <div className="tbl-col-options-panel" role="region" aria-label={`${column.name} 选项管理`}>
          {options.length === 0 ? (
            <p className="caption muted">暂无预设选项，可在下方输入并添加。</p>
          ) : (
            <div className="tbl-col-opt-list">
              {options.map((opt, idx) => (
                <OptionConfigRow
                  key={opt.id}
                  option={opt}
                  isFirst={idx === 0}
                  isLast={idx === options.length - 1}
                  onRename={(nextLabel) => {
                    const dup = options.some(
                      (o) => o.id !== opt.id && o.label.toLowerCase() === nextLabel.toLowerCase(),
                    );
                    if (dup) return;
                    updateOptions(options.map((o) => (o.id === opt.id ? { ...o, label: nextLabel } : o)));
                  }}
                  onRecolor={(nextColor) =>
                    updateOptions(options.map((o) => (o.id === opt.id ? { ...o, color: nextColor } : o)))
                  }
                  onMove={(delta) => {
                    const swap = idx + delta;
                    if (swap < 0 || swap >= options.length) return;
                    const copy = [...options];
                    const [moved] = copy.splice(idx, 1);
                    copy.splice(swap, 0, moved!);
                    updateOptions(copy);
                  }}
                  onDelete={() => updateOptions(options.filter((o) => o.id !== opt.id))}
                />
              ))}
            </div>
          )}

          <div className="tbl-col-opt-add">
            <input
              type="text"
              className="input grow"
              aria-label={`新增 ${column.name} 选项`}
              placeholder="输入新选项名称回车添加…"
              value={newOptLabel}
              onChange={(e) => setNewOptLabel(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  handleAddOption();
                }
              }}
            />
            <button type="button" className="btn btn-secondary btn-xs" onClick={handleAddOption}>
              <Icon name="plus" size={12} />添加选项
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function OptionConfigRow({
  option,
  isFirst,
  isLast,
  onRename,
  onRecolor,
  onMove,
  onDelete,
}: {
  option: SelectOption;
  isFirst: boolean;
  isLast: boolean;
  onRename: (label: string) => void;
  onRecolor: (color: TagColor) => void;
  onMove: (delta: -1 | 1) => void;
  onDelete: () => void;
}) {
  const [draft, setDraft] = useState(option.label);

  const commit = () => {
    const trimmed = draft.trim();
    if (trimmed && trimmed !== option.label) {
      onRename(trimmed);
    } else {
      setDraft(option.label);
    }
  };

  return (
    <div className="tbl-col-opt-row">
      <TagPill label={option.label} color={option.color} />
      <input
        type="text"
        className="input tbl-opt-name-input"
        aria-label={`选项 ${option.label} 名称`}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            commit();
            (e.currentTarget as HTMLInputElement).blur();
          }
        }}
      />
      <div className="tbl-color-dots" role="group" aria-label={`选项 ${option.label} 配色`}>
        {tagColors.map((c) => (
          <button
            key={c}
            type="button"
            aria-label={`设为${TAG_COLOR_NAMES[c]}`}
            title={TAG_COLOR_NAMES[c]}
            aria-pressed={option.color === c}
            className={`tbl-color-dot tone-${c}${option.color === c ? ' active' : ''}`}
            onClick={() => onRecolor(c)}
          />
        ))}
      </div>
      <div className="tbl-col-item-actions">
        <button
          type="button"
          className="btn btn-ghost btn-icon btn-xs"
          disabled={isFirst}
          aria-label={`上移选项 ${option.label}`}
          title="上移选项"
          onClick={() => onMove(-1)}
        >
          <Icon name="chevronUp" size={12} />
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-icon btn-xs"
          disabled={isLast}
          aria-label={`下移选项 ${option.label}`}
          title="下移选项"
          onClick={() => onMove(1)}
        >
          <Icon name="chevronDown" size={12} />
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-icon btn-xs danger-text"
          aria-label={`删除选项 ${option.label}`}
          title="删除此选项"
          onClick={onDelete}
        >
          <Icon name="trash" size={12} />
        </button>
      </div>
    </div>
  );
}
