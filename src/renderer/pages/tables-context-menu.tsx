import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import { columnTypes, numberFormats } from '../../contracts/tables';
import type {
  FieldTarget,
  NumberFormat,
  TableColumn,
  TableCommand,
  TableDocument,
  TableView,
} from '../../contracts/tables';
import {
  COLUMN_SPECS,
  ROLLUP_MODE_LABELS,
  formatCellPlainText,
  isCellEmpty,
} from '../../core/tables-columns';
import { buildColumnSortList } from '../../core/tables-commands';
import type { ProjectedRow } from '../../core/tables-projection';
import { Icon } from '../components/icon';
import type { IconName } from '../components/icon';
import type { GridCellCoord } from './tables-grid';

export interface CellContextMenuState {
  rowId: string;
  columnId: FieldTarget | null;
  x: number;
  y: number;
}

export type HeaderPickerKind = 'type' | 'numberFormat' | 'rollup' | 'unhide' | null;

export interface HeaderContextMenuState {
  target: FieldTarget;
  x: number;
  y: number;
  initialPicker?: HeaderPickerKind;
}

export interface ViewContextMenuState {
  viewId: string;
  x: number;
  y: number;
}

const NUMBER_FORMAT_LABELS: Record<NumberFormat, string> = {
  plain: '普通数值',
  currency: '金额 (¥)',
  percent: '百分比 (%)',
  progress: '进度条 (%)',
};

function localTodayIso(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function safeIdToken(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '');
}

interface MenuEntry {
  key: string;
  label: string;
  icon: IconName;
  shortcut?: string;
  current?: boolean;
  disabled?: boolean;
  danger?: boolean;
  onSelect: () => void;
}

function clampInitialPos(x: number, y: number) {
  if (typeof window === 'undefined') return { x: Math.round(x), y: Math.round(y) };
  const maxX = Math.max(8, window.innerWidth - 252);
  const maxY = Math.max(8, window.innerHeight - 320);
  return {
    x: Math.max(8, Math.min(Math.round(x), Math.round(maxX))),
    y: Math.max(8, Math.min(Math.round(y), Math.round(maxY))),
  };
}

function useFloatingContextMenu({
  x,
  y,
  depsKey,
  scrollerRef,
  onDismissOutside,
}: {
  x: number;
  y: number;
  depsKey: string;
  scrollerRef: RefObject<HTMLElement | null>;
  onDismissOutside: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(() => clampInitialPos(x, y));
  const dismissRef = useRef(onDismissOutside);
  dismissRef.current = onDismissOutside;

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el || typeof window === 'undefined') return;
    const rect = el.getBoundingClientRect();
    const maxX = Math.max(8, window.innerWidth - rect.width - 8);
    const maxY = Math.max(8, window.innerHeight - rect.height - 8);
    const nextX = Math.max(8, Math.min(Math.round(x), Math.round(maxX)));
    const nextY = Math.max(8, Math.min(Math.round(y), Math.round(maxY)));
    setPos((cur) => (cur.x === nextX && cur.y === nextY ? cur : { x: nextX, y: nextY }));
  }, [x, y, depsKey]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) return;
      dismissRef.current();
    };
    const onWindowBlur = () => dismissRef.current();
    const scroller = scrollerRef.current;
    const originLeft = scroller?.scrollLeft ?? 0;
    const originTop = scroller?.scrollTop ?? 0;
    const onScroll = () => {
      if (!scroller) return;
      if (
        Math.abs(scroller.scrollLeft - originLeft) > 12 ||
        Math.abs(scroller.scrollTop - originTop) > 12
      ) {
        dismissRef.current();
      }
    };

    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('blur', onWindowBlur);
    scroller?.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('blur', onWindowBlur);
      scroller?.removeEventListener('scroll', onScroll);
    };
  }, [depsKey, scrollerRef]);

  return { menuRef, pos };
}

function moveMenuFocus(container: HTMLElement, step: 1 | -1) {
  const buttons = Array.from(
    container.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]:not(:disabled)'),
  );
  if (buttons.length === 0) return;
  const curIdx = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const nextIdx = curIdx < 0 ? 0 : (curIdx + buttons.length + step) % buttons.length;
  buttons[nextIdx]?.focus({ preventScroll: true });
}

/**
 * TABLE-R18: CSP-safe right-click context menu for any cell in a table row.
 * Combines cell-specific actions with row & hierarchy operations.
 */
export function TableCellContextMenu({
  doc,
  item,
  menu,
  scrollerRef,
  onClose,
  onStartEdit,
  onCommand,
  onIndentRow,
  onOutdentRow,
  onOpenRow,
  onSendRowToToday,
  onOpenLink,
  onCopyText,
}: {
  doc: TableDocument;
  item: ProjectedRow;
  menu: CellContextMenuState;
  scrollerRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  onStartEdit: (coord: GridCellCoord) => void;
  onCommand: (cmd: TableCommand) => void;
  onIndentRow: (rowId: string) => void;
  onOutdentRow: (rowId: string) => void;
  onOpenRow: (rowId: string) => void;
  onSendRowToToday?: (rowId: string) => void;
  onOpenLink: (url: string) => void;
  onCopyText?: (text: string) => void;
}) {
  const depsKey = `${menu.rowId}:${menu.columnId ?? 'tail'}`;
  const { menuRef, pos } = useFloatingContextMenu({
    x: menu.x,
    y: menu.y,
    depsKey,
    scrollerRef,
    onDismissOutside: onClose,
  });
  const domId = `tbl-ctx-${safeIdToken(doc.id)}-${safeIdToken(item.row.id)}`;

  useEffect(() => {
    menuRef.current?.querySelector<HTMLButtonElement>('button[role^="menuitem"]:not(:disabled)')?.focus({
      preventScroll: true,
    });
  }, [depsKey, menuRef]);

  const { row } = item;
  const col = menu.columnId && menu.columnId !== 'title'
    ? doc.columns.find((c) => c.id === menu.columnId) ?? null
    : null;

  const cellEntries: MenuEntry[] = [];
  let cellSectionTitle: string | null = null;

  if (menu.columnId === 'title') {
    cellSectionTitle = '单元格 · 标题';
    const hasTitle = row.title.trim().length > 0;
    cellEntries.push(
      {
        key: 'edit-title',
        label: '编辑标题',
        icon: 'pencil',
        shortcut: '↵',
        onSelect: () => onStartEdit({ rowId: row.id, columnId: 'title' }),
      },
      {
        key: 'copy-title',
        label: '复制标题文本',
        icon: 'copy',
        disabled: !hasTitle,
        onSelect: () => onCopyText?.(row.title),
      },
      {
        key: 'clear-title',
        label: '清空标题',
        icon: 'x',
        disabled: !hasTitle,
        onSelect: () => onCommand({ kind: 'row.updateCell', rowId: row.id, columnId: 'title', value: '' }),
      },
    );
  } else if (col) {
    cellSectionTitle = `单元格 · ${col.name}`;
    const rawVal = row.cells[col.id];
    const empty = isCellEmpty(col.type, rawVal);
    const plain = empty ? '' : formatCellPlainText(col, rawVal);

    if (col.type === 'checkbox') {
      const checked = rawVal === true;
      cellEntries.push(
        {
          key: 'toggle-check',
          label: `${checked ? '取消勾选' : '勾选'}「${col.name}」`,
          icon: checked ? 'square' : 'check',
          shortcut: 'Space',
          onSelect: () => onCommand({ kind: 'row.updateCell', rowId: row.id, columnId: col.id, value: !checked }),
        },
        {
          key: 'copy-check',
          label: '复制单元格内容',
          icon: 'copy',
          onSelect: () => onCopyText?.(checked ? '是' : '否'),
        },
      );
    } else if (col.type === 'formula') {
      cellEntries.push(
        {
          key: 'edit-formula',
          label: `配置「${col.name}」计算公式…`,
          icon: 'sparkles',
          shortcut: '↵',
          onSelect: () => onStartEdit({ rowId: row.id, columnId: col.id }),
        },
        {
          key: 'copy-formula',
          label: '复制计算结果',
          icon: 'copy',
          disabled: empty,
          onSelect: () => onCopyText?.(plain),
        },
      );
    } else {
      if (col.type === 'url') {
        cellEntries.push({
          key: 'open-url',
          label: '在浏览器打开链接',
          icon: 'globe',
          disabled: empty,
          onSelect: () => {
            if (typeof rawVal === 'string' && rawVal.trim()) onOpenLink(rawVal.trim());
          },
        });
      }

      cellEntries.push({
        key: 'edit-cell',
        label:
          col.type === 'select' || col.type === 'multiSelect'
            ? `选择「${col.name}」标签…`
            : `编辑「${col.name}」`,
        icon: 'pencil',
        shortcut: '↵',
        onSelect: () => onStartEdit({ rowId: row.id, columnId: col.id }),
      });

      if (col.type === 'date') {
        cellEntries.push({
          key: 'today-date',
          label: '设为今天日期',
          icon: 'calendar',
          onSelect: () =>
            onCommand({ kind: 'row.updateCell', rowId: row.id, columnId: col.id, value: localTodayIso() }),
        });
      }

      cellEntries.push(
        {
          key: 'copy-cell',
          label: '复制单元格内容',
          icon: 'copy',
          disabled: empty,
          onSelect: () => onCopyText?.(plain),
        },
        {
          key: 'clear-cell',
          label: '清空单元格',
          icon: 'x',
          shortcut: '⌫',
          disabled: empty,
          onSelect: () => onCommand({ kind: 'row.updateCell', rowId: row.id, columnId: col.id, value: null }),
        },
      );
    }
  }

  const rowEntries: MenuEntry[] = [
    {
      key: 'open-drawer',
      label: '展开详情与备注',
      icon: 'panelRight',
      onSelect: () => onOpenRow(row.id),
    },
    {
      key: 'send-to-today',
      label: '转今日待办',
      icon: 'calendarPlus',
      onSelect: () => onSendRowToToday?.(row.id),
    },
    {
      key: 'add-sibling',
      label: '在下方新建同级行',
      icon: 'plus',
      shortcut: '⌘↵',
      onSelect: () => onCommand({ kind: 'row.add', parentId: row.parentId, afterRowId: row.id, title: '' }),
    },
    {
      key: 'add-child',
      label: '添加子行',
      icon: 'folderTree',
      shortcut: '⌥⌘↵',
      onSelect: () => onCommand({ kind: 'row.add', parentId: row.id, title: '' }),
    },
    ...(item.hasChildren
      ? [
          {
            key: 'toggle-collapse',
            label: row.collapsed ? `展开子行（${item.childCount}）` : '折叠子行',
            icon: (row.collapsed ? 'chevronRight' : 'chevronDown') as IconName,
            onSelect: () => onCommand({ kind: 'row.toggleCollapsed', rowId: row.id }),
          },
        ]
      : []),
    {
      key: 'indent-row',
      label: '缩进为上一行子项',
      icon: 'indent',
      shortcut: '⌘]',
      disabled: !item.canIndent,
      onSelect: () => onIndentRow(row.id),
    },
    {
      key: 'outdent-row',
      label: '提升至上一层级',
      icon: 'outdent',
      shortcut: '⌘[',
      disabled: !item.canOutdent,
      onSelect: () => onOutdentRow(row.id),
    },
  ];

  const deleteEntry: MenuEntry = {
    key: 'delete-row',
    label: item.hasChildren ? '删除此行及子项…' : '删除此行',
    icon: 'trash',
    shortcut: '⌘⌫',
    danger: true,
    onSelect: () => onCommand({ kind: 'row.delete', rowId: row.id }),
  };

  const handleMenuKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      moveMenuFocus(e.currentTarget, e.key === 'ArrowDown' ? 1 : -1);
    }
  };

  const renderItem = (entry: MenuEntry) => (
    <button
      key={entry.key}
      type="button"
      role="menuitem"
      disabled={entry.disabled}
      className={`tbl-ctx-item${entry.current ? ' is-current' : ''}${entry.danger ? ' is-danger' : ''}`}
      onClick={() => {
        onClose();
        entry.onSelect();
      }}
    >
      <Icon name={entry.icon} size={14} />
      <span className="grow ellipsis">{entry.label}</span>
      {entry.current && <Icon name="check" size={12} />}
      {entry.shortcut && <kbd className="tbl-ctx-kbd">{entry.shortcut}</kbd>}
    </button>
  );

  return (
    <>
      <style>{`#${domId} { left: ${pos.x}px; top: ${pos.y}px; }`}</style>
      <div
        id={domId}
        ref={menuRef}
        role="menu"
        aria-label={`${row.title || '未命名条目'} 右键菜单`}
        className="tbl-context-menu"
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onKeyDown={handleMenuKeyDown}
      >
        {cellEntries.length > 0 && cellSectionTitle && (
          <>
            <div className="tbl-ctx-heading ellipsis">{cellSectionTitle}</div>
            {cellEntries.map(renderItem)}
            <div role="separator" className="tbl-ctx-sep" />
          </>
        )}
        <div className="tbl-ctx-heading ellipsis">行操作 · {row.title || '未命名条目'}</div>
        {rowEntries.map(renderItem)}
        <div role="separator" className="tbl-ctx-sep" />
        {renderItem(deleteEntry)}
      </div>
    </>
  );
}

/**
 * TABLE-R19: CSP-safe right-click context menu on column headers (`<th>`).
 * Exposes column rename, field type, number format, rollup mode, select option manager,
 * sort/group toggles, left/right column insertion, move, hide/unhide, and delete.
 */
export function TableHeaderContextMenu({
  doc,
  view,
  visibleColumns,
  menu,
  scrollerRef,
  onClose,
  onCommand,
  onInsertColumn,
  onMoveColumn,
  onOpenColumnManager,
}: {
  doc: TableDocument;
  view: TableView;
  visibleColumns: readonly TableColumn[];
  menu: HeaderContextMenuState;
  scrollerRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  onCommand: (cmd: TableCommand) => void;
  onInsertColumn: (refColumnId: string | null, side: 'before' | 'after') => void;
  onMoveColumn: (columnId: string, direction: 'left' | 'right') => void;
  onOpenColumnManager?: (focusColumnId: string | null) => void;
}) {
  const col = menu.target === 'title' ? null : doc.columns.find((c) => c.id === menu.target) ?? null;
  const [nameDraft, setNameDraft] = useState(col?.name ?? '');
  const [openPicker, setOpenPicker] = useState<HeaderPickerKind>(menu.initialPicker ?? null);
  const skipRenameCommitRef = useRef(false);

  useEffect(() => {
    setNameDraft(col?.name ?? '');
    setOpenPicker(menu.initialPicker ?? null);
    skipRenameCommitRef.current = false;
  }, [col?.id, col?.name, menu.target, menu.initialPicker]);

  const flushRenameIfNeeded = useCallback(() => {
    if (!col || skipRenameCommitRef.current) return;
    const trimmed = nameDraft.trim();
    if (trimmed && trimmed !== col.name) {
      skipRenameCommitRef.current = true;
      onCommand({ kind: 'column.update', columnId: col.id, name: trimmed });
    }
  }, [col, nameDraft, onCommand]);

  const flushAndClose = useCallback(() => {
    flushRenameIfNeeded();
    onClose();
  }, [flushRenameIfNeeded, onClose]);

  const depsKey = `${menu.target}:${openPicker ?? 'closed'}`;
  const { menuRef, pos } = useFloatingContextMenu({
    x: menu.x,
    y: menu.y,
    depsKey,
    scrollerRef,
    onDismissOutside: flushAndClose,
  });

  useEffect(() => {
    menuRef.current?.querySelector<HTMLButtonElement>('button[role^="menuitem"]:not(:disabled)')?.focus({
      preventScroll: true,
    });
  }, [menu.target, menuRef]);

  if (menu.target !== 'title' && !col) return null;

  const domId = `tbl-hdr-ctx-${safeIdToken(doc.id)}-${safeIdToken(menu.target)}`;
  const hiddenSet = new Set(view.hiddenColumnIds);
  const hiddenColumns = doc.columns.filter((c) => hiddenSet.has(c.id));
  const currentSort = view.sorts.find((s) => s.columnId === menu.target) ?? null;
  const hasParentRows = doc.rows.some((r) => doc.rows.some((child) => child.parentId === r.id));

  const applyColumnSort = (direction: 'asc' | 'desc' | null) => {
    const nextSorts = buildColumnSortList(view.sorts, menu.target, direction ?? 'clear');
    onCommand({ kind: 'view.update', viewId: view.id, sorts: nextSorts });
  };

  const togglePicker = (picker: Exclude<HeaderPickerKind, null>) => {
    setOpenPicker((cur) => (cur === picker ? null : picker));
  };

  const handleMenuKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      skipRenameCommitRef.current = true;
      onClose();
      return;
    }
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.tagName === 'INPUT') {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        moveMenuFocus(e.currentTarget, 1);
      }
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      moveMenuFocus(e.currentTarget, e.key === 'ArrowDown' ? 1 : -1);
    }
  };

  const renderUnhideSection = () => {
    if (hiddenColumns.length === 0) return null;
    const expanded = openPicker === 'unhide';
    return (
      <>
        <button
          type="button"
          role="menuitem"
          aria-expanded={expanded}
          className="tbl-ctx-item"
          onClick={() => togglePicker('unhide')}
        >
          <Icon name="eye" size={14} />
          <span className="grow ellipsis">恢复已隐藏列（{hiddenColumns.length}）</span>
          <Icon name={expanded ? 'chevronUp' : 'chevronDown'} size={12} />
        </button>
        {expanded && (
          <div className="tbl-ctx-sublist" role="group" aria-label="恢复已隐藏列">
            {hiddenColumns.map((hc) => (
              <button
                key={hc.id}
                type="button"
                role="menuitem"
                className="tbl-ctx-item is-sub"
                onClick={() => {
                  flushAndClose();
                  onCommand({
                    kind: 'view.update',
                    viewId: view.id,
                    hiddenColumnIds: view.hiddenColumnIds.filter((id) => id !== hc.id),
                  });
                }}
              >
                <Icon name="eye" size={12} />
                <span className="grow ellipsis">显示「{hc.name}」</span>
              </button>
            ))}
            {hiddenColumns.length > 1 && (
              <button
                type="button"
                role="menuitem"
                className="tbl-ctx-item is-sub"
                onClick={() => {
                  flushAndClose();
                  onCommand({ kind: 'view.update', viewId: view.id, hiddenColumnIds: [] });
                }}
              >
                <Icon name="check" size={12} />
                <span className="grow">显示全部已隐藏列</span>
              </button>
            )}
          </div>
        )}
      </>
    );
  };

  const renderActionItem = (entry: MenuEntry) => (
    <button
      key={entry.key}
      type="button"
      role="menuitem"
      disabled={entry.disabled}
      className={`tbl-ctx-item${entry.current ? ' is-current' : ''}${entry.danger ? ' is-danger' : ''}`}
      onClick={() => {
        if (entry.danger) {
          skipRenameCommitRef.current = true;
          onClose();
        } else {
          flushAndClose();
        }
        entry.onSelect();
      }}
    >
      <Icon name={entry.icon} size={14} />
      <span className="grow ellipsis">{entry.label}</span>
      {entry.current && <Icon name="check" size={12} />}
      {entry.shortcut && <kbd className="tbl-ctx-kbd">{entry.shortcut}</kbd>}
    </button>
  );

  if (!col) {
    const titleEntries: MenuEntry[] = [
      {
        key: 'sort-title-asc',
        label: '按标题升序排序',
        icon: 'swap',
        shortcut: '↑',
        current: currentSort?.direction === 'asc',
        onSelect: () => applyColumnSort('asc'),
      },
      {
        key: 'sort-title-desc',
        label: '按标题降序排序',
        icon: 'swap',
        shortcut: '↓',
        current: currentSort?.direction === 'desc',
        onSelect: () => applyColumnSort('desc'),
      },
      ...(currentSort
        ? [
            {
              key: 'sort-title-clear',
              label: '取消标题排序',
              icon: 'x' as IconName,
              onSelect: () => applyColumnSort(null),
            },
          ]
        : []),
      ...(hasParentRows
        ? [
            {
              key: 'expand-all-tree',
              label: '展开全部子层级',
              icon: 'chevronDown' as IconName,
              onSelect: () => onCommand({ kind: 'row.setAllCollapsed', collapsed: false }),
            },
            {
              key: 'collapse-all-tree',
              label: '折叠全部子层级',
              icon: 'chevronRight' as IconName,
              onSelect: () => onCommand({ kind: 'row.setAllCollapsed', collapsed: true }),
            },
          ]
        : []),
    ];

    return (
      <>
        <style>{`#${domId} { left: ${pos.x}px; top: ${pos.y}px; }`}</style>
        <div
          id={domId}
          ref={menuRef}
          role="menu"
          aria-label="标题 / 层级 列标题菜单"
          className="tbl-context-menu tbl-header-context-menu"
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onKeyDown={handleMenuKeyDown}
        >
          <div className="tbl-ctx-heading">首列 · 标题 / 层级</div>
          {titleEntries.map(renderActionItem)}
          <div role="separator" className="tbl-ctx-sep" />
          {renderActionItem({
            key: 'insert-after-title',
            label: '在右侧新增字段',
            icon: 'plus',
            onSelect: () => onInsertColumn(null, 'after'),
          })}
          {renderUnhideSection()}
          {renderActionItem({
            key: 'open-col-mgr',
            label: '打开字段与汇总管理…',
            icon: 'columns',
            onSelect: () => onOpenColumnManager?.(null),
          })}
        </div>
      </>
    );
  }

  const spec = COLUMN_SPECS[col.type];
  const hasOptions = col.type === 'select' || col.type === 'multiSelect';
  const visIdx = visibleColumns.findIndex((c) => c.id === col.id);
  const isGroupedByThis = view.groupBy.includes(col.id);

  const sortGroupEntries: MenuEntry[] = [
    {
      key: 'sort-asc',
      label: '按此列升序排序',
      icon: 'swap',
      shortcut: '↑',
      current: currentSort?.direction === 'asc',
      onSelect: () => applyColumnSort('asc'),
    },
    {
      key: 'sort-desc',
      label: '按此列降序排序',
      icon: 'swap',
      shortcut: '↓',
      current: currentSort?.direction === 'desc',
      onSelect: () => applyColumnSort('desc'),
    },
    ...(currentSort
      ? [
          {
            key: 'sort-clear',
            label: '取消此列排序',
            icon: 'x' as IconName,
            onSelect: () => applyColumnSort(null),
          },
        ]
      : []),
    ...(view.kind === 'table'
      ? isGroupedByThis
        ? [
            {
              key: 'ungroup-col',
              label: '取消按此列分组',
              icon: 'folderTree' as IconName,
              current: true,
              onSelect: () =>
                onCommand({
                  kind: 'view.update',
                  viewId: view.id,
                  groupBy: view.groupBy.filter((id) => id !== col.id),
                }),
            },
          ]
        : [
            {
              key: 'group-col',
              label: '按此列分组',
              icon: 'folderTree' as IconName,
              onSelect: () => onCommand({ kind: 'view.update', viewId: view.id, groupBy: [col.id] }),
            },
            ...(view.groupBy.length === 1
              ? [
                  {
                    key: 'group-col-second',
                    label: '追加为二级分组',
                    icon: 'folderTree' as IconName,
                    onSelect: () =>
                      onCommand({
                        kind: 'view.update',
                        viewId: view.id,
                        groupBy: [view.groupBy[0]!, col.id],
                      }),
                  },
                ]
              : []),
          ]
      : []),
  ];

  const layoutEntries: MenuEntry[] = [
    {
      key: 'insert-left',
      label: '在左侧插入新列',
      icon: 'plus',
      onSelect: () => onInsertColumn(col.id, 'before'),
    },
    {
      key: 'insert-right',
      label: '在右侧插入新列',
      icon: 'plus',
      onSelect: () => onInsertColumn(col.id, 'after'),
    },
    {
      key: 'move-left',
      label: '左移此列',
      icon: 'chevronLeft',
      disabled: visIdx <= 0,
      onSelect: () => onMoveColumn(col.id, 'left'),
    },
    {
      key: 'move-right',
      label: '右移此列',
      icon: 'chevronRight',
      disabled: visIdx < 0 || visIdx >= visibleColumns.length - 1,
      onSelect: () => onMoveColumn(col.id, 'right'),
    },
    {
      key: 'hide-col',
      label: '在当前视图隐藏此列',
      icon: 'eyeOff',
      onSelect: () =>
        onCommand({
          kind: 'view.update',
          viewId: view.id,
          hiddenColumnIds: [...view.hiddenColumnIds, col.id],
        }),
    },
  ];

  return (
    <>
      <style>{`#${domId} { left: ${pos.x}px; top: ${pos.y}px; }`}</style>
      <div
        id={domId}
        ref={menuRef}
        role="menu"
        aria-label={`${col.name} 列标题菜单`}
        className="tbl-context-menu tbl-header-context-menu"
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onKeyDown={handleMenuKeyDown}
      >
        <div className="tbl-ctx-heading ellipsis">字段与汇总 · {spec.label}</div>
        <div className="tbl-ctx-rename-row">
          <Icon name="pencil" size={12} className="muted" />
          <input
            type="text"
            className="tbl-ctx-rename-input"
            aria-label="重命名列"
            placeholder="输入列名称…"
            value={nameDraft}
            onChange={(e) => setNameDraft(e.target.value)}
            onBlur={() => {
              if (skipRenameCommitRef.current) return;
              const trimmed = nameDraft.trim();
              if (trimmed && trimmed !== col.name) {
                onCommand({ kind: 'column.update', columnId: col.id, name: trimmed });
              } else {
                setNameDraft(col.name);
              }
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                flushAndClose();
              }
            }}
          />
        </div>

        <button
          type="button"
          role="menuitem"
          aria-expanded={openPicker === 'type'}
          className="tbl-ctx-item"
          onClick={() => togglePicker('type')}
        >
          <Icon name="columns" size={14} />
          <span className="grow">字段类型</span>
          <span className="tbl-ctx-value">{spec.label}</span>
          <Icon name={openPicker === 'type' ? 'chevronUp' : 'chevronDown'} size={12} />
        </button>
        {openPicker === 'type' && (
          <div className="tbl-ctx-sublist" role="group" aria-label="选择字段类型">
            {columnTypes.map((t) => {
              const active = col.type === t;
              return (
                <button
                  key={t}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  className={`tbl-ctx-item is-sub${active ? ' is-current' : ''}`}
                  onClick={() => {
                    flushAndClose();
                    if (!active) onCommand({ kind: 'column.update', columnId: col.id, type: t });
                  }}
                >
                  <span className="grow">{COLUMN_SPECS[t].label}</span>
                  {active && <Icon name="check" size={12} />}
                </button>
              );
            })}
          </div>
        )}

        {(col.type === 'number' || col.type === 'formula') && (
          <>
            <button
              type="button"
              role="menuitem"
              aria-expanded={openPicker === 'numberFormat'}
              className="tbl-ctx-item"
              onClick={() => togglePicker('numberFormat')}
            >
              <Icon name="settings" size={14} />
              <span className="grow">数字格式</span>
              <span className="tbl-ctx-value">{NUMBER_FORMAT_LABELS[col.numberFormat ?? 'plain']}</span>
              <Icon name={openPicker === 'numberFormat' ? 'chevronUp' : 'chevronDown'} size={12} />
            </button>
            {openPicker === 'numberFormat' && (
              <div className="tbl-ctx-sublist" role="group" aria-label="选择数字格式">
                {numberFormats.map((fmt) => {
                  const active = (col.numberFormat ?? 'plain') === fmt;
                  return (
                    <button
                      key={fmt}
                      type="button"
                      role="menuitemradio"
                      aria-checked={active}
                      className={`tbl-ctx-item is-sub${active ? ' is-current' : ''}`}
                      onClick={() => {
                        flushAndClose();
                        if (!active) {
                          onCommand({ kind: 'column.update', columnId: col.id, numberFormat: fmt });
                        }
                      }}
                    >
                      <span className="grow">{NUMBER_FORMAT_LABELS[fmt]}</span>
                      {active && <Icon name="check" size={12} />}
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}

        {col.type === 'formula' && (
          <button
            type="button"
            role="menuitem"
            className="tbl-ctx-item"
            onClick={() => {
              flushAndClose();
              onOpenColumnManager?.(col.id);
            }}
          >
            <Icon name="sparkles" size={14} />
            <span className="grow">配置计算公式…</span>
          </button>
        )}

        <button
          type="button"
          role="menuitem"
          aria-expanded={openPicker === 'rollup'}
          className="tbl-ctx-item"
          onClick={() => togglePicker('rollup')}
        >
          <Icon name="activity" size={14} />
          <span className="grow">汇总方式</span>
          <span className="tbl-ctx-value">{ROLLUP_MODE_LABELS[col.rollup]}</span>
          <Icon name={openPicker === 'rollup' ? 'chevronUp' : 'chevronDown'} size={12} />
        </button>
        {openPicker === 'rollup' && (
          <div className="tbl-ctx-sublist" role="group" aria-label="选择汇总方式">
            {spec.supportedRollups.map((mode) => {
              const active = col.rollup === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  className={`tbl-ctx-item is-sub${active ? ' is-current' : ''}`}
                  onClick={() => {
                    flushAndClose();
                    if (!active) onCommand({ kind: 'column.update', columnId: col.id, rollup: mode });
                  }}
                >
                  <span className="grow">{ROLLUP_MODE_LABELS[mode]}</span>
                  {active && <Icon name="check" size={12} />}
                </button>
              );
            })}
          </div>
        )}

        {hasOptions && (
          <button
            type="button"
            role="menuitem"
            className="tbl-ctx-item"
            onClick={() => {
              flushAndClose();
              onOpenColumnManager?.(col.id);
            }}
          >
            <Icon name="palette" size={14} />
            <span className="grow ellipsis">管理选项与配色（{(col.options ?? []).length}）…</span>
          </button>
        )}

        <div role="separator" className="tbl-ctx-sep" />
        {sortGroupEntries.map(renderActionItem)}

        <div role="separator" className="tbl-ctx-sep" />
        {layoutEntries.map(renderActionItem)}
        {renderUnhideSection()}

        <div role="separator" className="tbl-ctx-sep" />
        {renderActionItem({
          key: 'delete-col',
          label: '删除此列',
          icon: 'trash',
          danger: true,
          onSelect: () => onCommand({ kind: 'column.delete', columnId: col.id }),
        })}
      </div>
    </>
  );
}

/**
 * TABLE-R7: CSP-safe right-click context menu on view tabs.
 * Replaces the standalone "删除此视图" button with inline rename, kind toggle, duplicate, and delete.
 */
export function TableViewContextMenu({
  doc,
  view,
  menu,
  onClose,
  onCommand,
  onDuplicateView,
}: {
  doc: TableDocument;
  view: TableView;
  menu: ViewContextMenuState;
  onClose: () => void;
  onCommand: (cmd: TableCommand) => void;
  onDuplicateView: (viewId: string) => void;
}) {
  const [nameDraft, setNameDraft] = useState(view.name);
  const skipRenameRef = useRef(false);
  const noScrollerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setNameDraft(view.name);
    skipRenameRef.current = false;
  }, [view.id, view.name]);

  const flushRename = useCallback(() => {
    if (skipRenameRef.current) return;
    const trimmed = nameDraft.trim();
    if (trimmed && trimmed !== view.name) {
      skipRenameRef.current = true;
      onCommand({ kind: 'view.update', viewId: view.id, name: trimmed });
    }
  }, [nameDraft, onCommand, view.id, view.name]);

  const flushAndClose = useCallback(() => {
    flushRename();
    onClose();
  }, [flushRename, onClose]);

  const { menuRef, pos } = useFloatingContextMenu({
    x: menu.x,
    y: menu.y,
    depsKey: view.id,
    scrollerRef: noScrollerRef,
    onDismissOutside: flushAndClose,
  });

  useEffect(() => {
    menuRef.current?.querySelector<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)')?.focus({
      preventScroll: true,
    });
  }, [view.id, menuRef]);

  const domId = `tbl-view-ctx-${safeIdToken(doc.id)}-${safeIdToken(view.id)}`;
  const nextKind = view.kind === 'board' ? 'table' : 'board';
  const canDelete = doc.views.length > 1;

  return (
    <>
      <style>{`#${domId} { left: ${pos.x}px; top: ${pos.y}px; }`}</style>
      <div
        id={domId}
        ref={menuRef}
        role="menu"
        aria-label={`${view.name} 视图菜单`}
        className="tbl-context-menu tbl-header-context-menu"
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            skipRenameRef.current = true;
            onClose();
            return;
          }
          const targetEl = e.target as HTMLElement | null;
          if (targetEl?.tagName === 'INPUT') {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              e.stopPropagation();
              moveMenuFocus(e.currentTarget, 1);
            }
            return;
          }
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            e.stopPropagation();
            moveMenuFocus(e.currentTarget, e.key === 'ArrowDown' ? 1 : -1);
          }
        }}
      >
        <div className="tbl-ctx-heading">视图设置 · {view.kind === 'board' ? '看板视图' : '表格视图'}</div>
        <div className="tbl-ctx-rename-row">
          <Icon name="pencil" size={12} className="muted" />
          <input
            type="text"
            className="tbl-ctx-rename-input"
            aria-label="重命名视图"
            placeholder="输入视图名称…"
            value={nameDraft}
            onChange={(e) => setNameDraft(e.target.value)}
            onBlur={() => {
              if (skipRenameRef.current) return;
              const trimmed = nameDraft.trim();
              if (trimmed && trimmed !== view.name) {
                onCommand({ kind: 'view.update', viewId: view.id, name: trimmed });
              } else {
                setNameDraft(view.name);
              }
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                flushAndClose();
              }
            }}
          />
        </div>

        <button
          type="button"
          role="menuitem"
          className="tbl-ctx-item"
          onClick={() => {
            flushAndClose();
            onCommand({ kind: 'view.update', viewId: view.id, viewKind: nextKind });
          }}
        >
          <Icon name={nextKind === 'board' ? 'grid' : 'table'} size={14} />
          <span className="grow">{nextKind === 'board' ? '切换为分栏看板视图' : '切换为多层级表格视图'}</span>
        </button>

        <button
          type="button"
          role="menuitem"
          className="tbl-ctx-item"
          disabled={doc.views.length >= 24}
          onClick={() => {
            flushAndClose();
            onDuplicateView(view.id);
          }}
        >
          <Icon name="copy" size={14} />
          <span className="grow">复制此视图</span>
        </button>

        <div role="separator" className="tbl-ctx-sep" />

        <button
          type="button"
          role="menuitem"
          disabled={!canDelete}
          className="tbl-ctx-item is-danger"
          onClick={() => {
            skipRenameRef.current = true;
            onClose();
            onCommand({ kind: 'view.delete', viewId: view.id });
          }}
        >
          <Icon name="trash" size={14} />
          <span className="grow">{canDelete ? '删除此视图' : '删除此视图（至少保留 1 个）'}</span>
        </button>
      </div>
    </>
  );
}
