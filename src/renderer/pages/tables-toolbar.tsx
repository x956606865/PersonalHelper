import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { boardRowScopes, columnTypes, newTableEntityId, numberFormats, tagColors } from '../../contracts/tables';
import type {
  BoardRowScope,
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
import { validateFormulaSyntax } from '../../core/tables-formula';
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
  openPanelPreview,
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
  openPanelPreview?: ActivePanel;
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
  const effectivePanel = openPanel ?? openPanelPreview ?? null;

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
      if (e.key === 'Escape') {
        e.preventDefault();
        setExportMenuOpen(false);
      }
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
            placeholder="搜索标题或字段…"
            aria-label="搜索表格内容"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
          />
        </label>

        <button
          type="button"
          className={`btn btn-sm tbl-tool-btn is-icon-only${view.filters.length > 0 ? ' is-active' : ''}`}
          aria-label="筛选条件"
          data-hint={view.filters.length > 0 ? `筛选条件（已启用 ${view.filters.length} 项）` : '筛选条件'}
          aria-expanded={effectivePanel === 'filter'}
          onClick={() => togglePanel('filter')}
        >
          <Icon name="filter" size={14} />
          {view.filters.length > 0 && <span className="tbl-pill-count num">{view.filters.length}</span>}
        </button>

        <button
          type="button"
          className={`btn btn-sm tbl-tool-btn is-icon-only${view.sorts.length > 0 ? ' is-active' : ''}`}
          aria-label="排序规则"
          data-hint={view.sorts.length > 0 ? `排序规则（已启用 ${view.sorts.length} 项）` : '排序规则'}
          aria-expanded={effectivePanel === 'sort'}
          onClick={() => togglePanel('sort')}
        >
          <Icon name="swap" size={14} />
          {view.sorts.length > 0 && <span className="tbl-pill-count num">{view.sorts.length}</span>}
        </button>

        {view.kind === 'table' ? (
          <button
            type="button"
            className={`btn btn-sm tbl-tool-btn is-icon-only${view.groupBy.length > 0 ? ' is-active' : ''}`}
            aria-label="多级分组"
            data-hint={view.groupBy.length > 0 ? `多级分组（${view.groupBy.length} 级）` : '多级分组'}
            aria-expanded={effectivePanel === 'group'}
            onClick={() => togglePanel('group')}
          >
            <Icon name="folderTree" size={14} />
            {view.groupBy.length > 0 && <span className="tbl-pill-count num">{view.groupBy.length}</span>}
          </button>
        ) : (
          <>
            <label className="tbl-inline-label">
              <span className="caption muted">分栏</span>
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

            <div className="segmented tbl-mini-seg" role="group" aria-label="看板卡片层级粒度">
              {boardRowScopes.map((scope: BoardRowScope) => {
                const active = (view.boardRowScope ?? 'root') === scope;
                return (
                  <button
                    key={scope}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onCommand({ kind: 'view.update', viewId: view.id, boardRowScope: scope })}
                  >
                    {scope === 'root' ? '仅顶层' : scope === 'leaf' ? '末级子项' : '平铺全部'}
                  </button>
                );
              })}
            </div>
          </>
        )}

        <button
          type="button"
          className={`btn btn-sm tbl-tool-btn${view.hiddenColumnIds.length > 0 ? ' is-active' : ''}`}
          onClick={() => togglePanel('columns')}
        >
          <Icon name="columns" size={14} />
          <span>字段与汇总</span>
        </button>

        <div className="tbl-toolbar-right">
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
      </div>

      {effectivePanel === 'filter' && (
        <FilterBarPanel
          doc={doc}
          view={view}
          onCommand={onCommand}
          onClose={() => setOpenPanel(null)}
        />
      )}

      {effectivePanel === 'sort' && (
        <SortBarPanel
          doc={doc}
          view={view}
          onCommand={onCommand}
          onClose={() => setOpenPanel(null)}
        />
      )}

      {effectivePanel === 'group' && view.kind === 'table' && (
        <GroupBarPanel
          doc={doc}
          view={view}
          onCommand={onCommand}
          onClose={() => setOpenPanel(null)}
        />
      )}

      {effectivePanel === 'columns' && (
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

const COLUMN_TYPE_BADGES: Record<ColumnType, string> = {
  text: 'Aa',
  number: '#',
  select: '单选',
  multiSelect: '多选',
  checkbox: '✓',
  date: '日期',
  url: '链接',
  rating: '★',
  formula: 'fx',
};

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
  const [selectedColId, setSelectedColId] = useState<string | null>(
    () => focusedOptionsColumnId ?? doc.columns[0]?.id ?? null,
  );
  const [newName, setNewName] = useState('');
  const [newType, setNewType] = useState<ColumnType>('text');

  useEffect(() => {
    if (focusedOptionsColumnId && doc.columns.some((c) => c.id === focusedOptionsColumnId)) {
      setSelectedColId(focusedOptionsColumnId);
    }
  }, [doc.columns, focusedOptionsColumnId]);

  const hiddenSet = new Set(view.hiddenColumnIds);
  const activeCol =
    doc.columns.find((c) => c.id === selectedColId) ?? doc.columns[0] ?? null;
  const activeColIdx = activeCol ? doc.columns.findIndex((c) => c.id === activeCol.id) : -1;

  const toggleHidden = (colId: string) => {
    const next = hiddenSet.has(colId)
      ? view.hiddenColumnIds.filter((id) => id !== colId)
      : [...view.hiddenColumnIds, colId];
    onCommand({ kind: 'view.update', viewId: view.id, hiddenColumnIds: next });
  };

  const handleAddColumn = () => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    const addedId = newTableEntityId();
    onCommand({
      kind: 'column.add',
      id: addedId,
      name: trimmed,
      type: newType,
    });
    setNewName('');
    setSelectedColId(addedId);
  };

  return (
    <Dialog
      title="字段与父行汇总管理"
      description="左侧选择或隐藏字段，右侧精细调整该字段的类型、格式、选项与父行汇总方式。"
      closeLabel="关闭字段管理"
      wide
      onClose={onClose}
      footer={<button type="button" className="btn btn-primary" onClick={onClose}>完成</button>}
    >
      <div className="tbl-col-mgr-split">
        <aside className="tbl-col-mgr-rail" aria-label="全部字段列表">
          <div className="tbl-col-rail-head">
            <span className="caption muted">自定义字段（{doc.columns.length}）</span>
            {view.hiddenColumnIds.length > 0 && (
              <button
                type="button"
                className="btn btn-ghost btn-xs subtle"
                onClick={() => onCommand({ kind: 'view.update', viewId: view.id, hiddenColumnIds: [] })}
              >
                全部显示
              </button>
            )}
          </div>

          <div className="tbl-col-rail-list">
            {doc.columns.map((col) => {
              const selected = activeCol?.id === col.id;
              const visible = !hiddenSet.has(col.id);
              const badge =
                col.type === 'number'
                  ? col.numberFormat === 'currency'
                    ? '¥'
                    : col.numberFormat === 'percent'
                      ? '%'
                      : col.numberFormat === 'progress'
                        ? '进度'
                        : '#'
                  : COLUMN_TYPE_BADGES[col.type];
              return (
                <div
                  key={col.id}
                  className={`tbl-col-rail-row${selected ? ' is-selected' : ''}${!visible ? ' is-hidden' : ''}`}
                >
                  <button
                    type="button"
                    className="tbl-col-rail-select"
                    aria-pressed={selected}
                    onClick={() => setSelectedColId(col.id)}
                  >
                    <span className="tbl-th-type">{badge}</span>
                    <span className="grow ellipsis">{col.name}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon btn-xs tbl-col-rail-eye"
                    aria-label={visible ? `隐藏 ${col.name}` : `显示 ${col.name}`}
                    data-hint={visible ? '在当前视图隐藏此列' : '在当前视图显示此列'}
                    onClick={() => toggleHidden(col.id)}
                  >
                    <Icon name={visible ? 'eye' : 'eyeOff'} size={14} />
                  </button>
                </div>
              );
            })}
          </div>

          <div className="tbl-col-rail-add">
            <input
              type="text"
              className="input full"
              aria-label="新字段名称"
              placeholder="输入名称新增字段…"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  handleAddColumn();
                }
              }}
            />
            <div className="tbl-col-rail-add-row">
              <select
                className="select compact-select grow"
                aria-label="新字段类型"
                value={newType}
                onChange={(e) => setNewType(e.target.value as ColumnType)}
              >
                {columnTypes.map((t) => (
                  <option key={t} value={t}>{COLUMN_SPECS[t].label}</option>
                ))}
              </select>
              <button
                type="button"
                className="btn btn-primary btn-xs"
                disabled={!newName.trim()}
                onClick={handleAddColumn}
              >
                <Icon name="plus" size={12} />新增字段
              </button>
            </div>
          </div>
        </aside>

        <section className="tbl-col-mgr-detail" aria-label="当前字段配置">
          {activeCol ? (
            <ColumnDetailInspector
              key={activeCol.id}
              column={activeCol}
              allColumns={doc.columns}
              isFirst={activeColIdx === 0}
              isLast={activeColIdx === doc.columns.length - 1}
              visible={!hiddenSet.has(activeCol.id)}
              onToggleVisible={() => toggleHidden(activeCol.id)}
              onCommand={onCommand}
            />
          ) : (
            <div className="tbl-col-mgr-empty muted">暂无自定义字段，可在左侧新建。</div>
          )}
        </section>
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

function ColumnDetailInspector({
  column,
  allColumns,
  isFirst,
  isLast,
  visible,
  onToggleVisible,
  onCommand,
}: {
  column: TableColumn;
  allColumns: readonly TableColumn[];
  isFirst: boolean;
  isLast: boolean;
  visible: boolean;
  onToggleVisible: () => void;
  onCommand: (cmd: TableCommand) => void;
}) {
  const [nameDraft, setNameDraft] = useState(column.name);
  const [formulaDraft, setFormulaDraft] = useState(column.formula ?? '');
  const [newOptLabel, setNewOptLabel] = useState('');
  const spec = COLUMN_SPECS[column.type];
  const hasOptions = column.type === 'select' || column.type === 'multiSelect';
  const options = column.options ?? [];

  useEffect(() => {
    setNameDraft(column.name);
  }, [column.name]);

  useEffect(() => {
    setFormulaDraft(column.formula ?? '');
  }, [column.formula]);

  const formulaCheck =
    column.type === 'formula' ? validateFormulaSyntax(formulaDraft, allColumns, column.id) : { ok: true as const };
  const commitFormula = (raw: string = formulaDraft) => {
    const trimmed = raw.trim();
    if (!validateFormulaSyntax(trimmed, allColumns, column.id).ok) return;
    if (trimmed !== (column.formula ?? '')) {
      onCommand({ kind: 'column.update', columnId: column.id, formula: trimmed });
    }
  };

  const commitName = () => {
    const trimmed = nameDraft.trim();
    if (trimmed && trimmed !== column.name) {
      onCommand({ kind: 'column.update', columnId: column.id, name: trimmed });
    } else {
      setNameDraft(column.name);
    }
  };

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
    <div className="tbl-col-inspector">
      <div className="tbl-col-inspector-head">
        <label className="field grow">
          <span className="field-label">字段名称</span>
          <input
            type="text"
            className="input full"
            aria-label="字段名称"
            value={nameDraft}
            onChange={(e) => setNameDraft(e.target.value)}
            onBlur={commitName}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                commitName();
                (e.currentTarget as HTMLInputElement).blur();
              }
            }}
          />
        </label>

        <div className="tbl-col-inspector-tools">
          <button
            type="button"
            className="btn btn-ghost btn-xs subtle"
            onClick={onToggleVisible}
          >
            <Icon name={visible ? 'eye' : 'eyeOff'} size={14} />
            <span>{visible ? '当前视图显示中' : '当前视图已隐藏'}</span>
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-xs"
            disabled={isFirst}
            aria-label="左移此列"
            data-hint="在表格中左移此列"
            onClick={() => onCommand({ kind: 'column.move', columnId: column.id, direction: 'left' })}
          >
            <Icon name="chevronLeft" size={14} />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-xs"
            disabled={isLast}
            aria-label="右移此列"
            data-hint="在表格中右移此列"
            onClick={() => onCommand({ kind: 'column.move', columnId: column.id, direction: 'right' })}
          >
            <Icon name="chevronRight" size={14} />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-xs danger-text"
            aria-label={`删除列 ${column.name}`}
            data-hint="永久删除此列"
            onClick={() => onCommand({ kind: 'column.delete', columnId: column.id })}
          >
            <Icon name="trash" size={14} />
          </button>
        </div>
      </div>

      <div className="tbl-col-inspector-grid">
        <label className="field">
          <span className="field-label">字段类型</span>
          <select
            className="select full"
            aria-label={`${column.name} 类型`}
            value={column.type}
            onChange={(e) =>
              onCommand({ kind: 'column.update', columnId: column.id, type: e.target.value as ColumnType })
            }
          >
            {columnTypes.map((t) => (
              <option key={t} value={t}>{COLUMN_SPECS[t].label}</option>
            ))}
          </select>
        </label>

        <label className="field">
          <span className="field-label">父行与表尾汇总</span>
          <select
            className="select full"
            aria-label={`${column.name} 汇总方式`}
            value={column.rollup}
            onChange={(e) =>
              onCommand({ kind: 'column.update', columnId: column.id, rollup: e.target.value as RollupMode })
            }
          >
            {spec.supportedRollups.map((mode) => (
              <option key={mode} value={mode}>{ROLLUP_MODE_LABELS[mode]}</option>
            ))}
          </select>
        </label>
      </div>

      {(column.type === 'number' || column.type === 'formula') && (
        <div className="field">
          <span className="field-label">数字显示格式</span>
          <div className="segmented" role="group" aria-label={`${column.name} 数字格式`}>
            {numberFormats.map((fmt: NumberFormat) => (
              <button
                key={fmt}
                type="button"
                aria-pressed={(column.numberFormat ?? 'plain') === fmt}
                onClick={() =>
                  onCommand({
                    kind: 'column.update',
                    columnId: column.id,
                    numberFormat: fmt,
                  })
                }
              >
                {fmt === 'currency'
                  ? '金额 (¥)'
                  : fmt === 'percent'
                    ? '百分比 (%)'
                    : fmt === 'progress'
                      ? '进度条 (%)'
                      : '普通数值'}
              </button>
            ))}
          </div>
        </div>
      )}

      {column.type === 'formula' && (
        <div className="tbl-col-options-card tbl-formula-card" role="region" aria-label={`${column.name} 公式配置`}>
          <div className="tbl-col-options-head">
            <span className="field-label">同行计算公式（零脚本安全表达式）</span>
            <button
              type="button"
              className="btn btn-primary btn-xs"
              disabled={!formulaCheck.ok || formulaDraft.trim() === (column.formula ?? '').trim()}
              onClick={() => commitFormula(formulaDraft)}
            >
              保存公式
            </button>
          </div>
          <input
            type="text"
            className="input full tbl-formula-input"
            aria-label={`${column.name} 公式表达式`}
            placeholder="例如：round({年度开销} / 12, 2) 或 daysUntil({下次续费 / 节点})"
            value={formulaDraft}
            onChange={(e) => setFormulaDraft(e.target.value)}
            onBlur={() => commitFormula(formulaDraft)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                commitFormula(formulaDraft);
              }
            }}
          />
          <div className="tbl-formula-chips">
            {allColumns
              .filter((c) => c.id !== column.id)
              .map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className="tbl-formula-chip"
                  onClick={() => setFormulaDraft((cur) => `${cur}{${c.name}}`)}
                >
                  +{`{${c.name}}`}
                </button>
              ))}
            <button
              type="button"
              className="tbl-formula-chip is-fn"
              onClick={() => setFormulaDraft((cur) => (cur ? `round(${cur}, 2)` : 'round(, 2)'))}
            >
              round(x, 2)
            </button>
            <button
              type="button"
              className="tbl-formula-chip is-fn"
              onClick={() => {
                const firstDate = allColumns.find((c) => c.type === 'date');
                setFormulaDraft(firstDate ? `daysUntil({${firstDate.name}})` : 'daysUntil({日期列})');
              }}
            >
              daysUntil()
            </button>
          </div>
          <p className={`caption ${formulaCheck.ok ? 'muted' : 'danger-text'}`}>
            {formulaCheck.ok
              ? '点击上方胶囊可插入同行字段；父行在自身字段为空时将自动展示子项汇总。'
              : formulaCheck.error}
          </p>
        </div>
      )}

      {hasOptions && (
        <div className="tbl-col-options-card" role="region" aria-label={`${column.name} 选项管理`}>
          <div className="tbl-col-options-head">
            <span className="field-label">预设选项与标签配色（{options.length}）</span>
          </div>

          {options.length === 0 ? (
            <p className="caption muted">暂无预设选项，可在下方输入名称添加，或在表格单元格内直接输入创建。</p>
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
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              disabled={!newOptLabel.trim()}
              onClick={handleAddOption}
            >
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
