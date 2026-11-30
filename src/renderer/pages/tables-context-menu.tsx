import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import type { FieldTarget, TableCommand, TableDocument } from '../../contracts/tables';
import { formatCellPlainText, isCellEmpty } from '../../core/tables-columns';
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
  disabled?: boolean;
  danger?: boolean;
  onSelect: () => void;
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
  onOpenLink: (url: string) => void;
  onCopyText?: (text: string) => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: Math.round(menu.x), y: Math.round(menu.y) });
  const domId = `tbl-ctx-${safeIdToken(doc.id)}-${safeIdToken(item.row.id)}`;

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el || typeof window === 'undefined') return;
    const rect = el.getBoundingClientRect();
    const maxX = Math.max(8, window.innerWidth - rect.width - 8);
    const maxY = Math.max(8, window.innerHeight - rect.height - 8);
    const nextX = Math.max(8, Math.min(Math.round(menu.x), Math.round(maxX)));
    const nextY = Math.max(8, Math.min(Math.round(menu.y), Math.round(maxY)));
    setPos((cur) => (cur.x === nextX && cur.y === nextY ? cur : { x: nextX, y: nextY }));
  }, [menu.x, menu.y, menu.rowId, menu.columnId]);

  useEffect(() => {
    menuRef.current?.querySelector<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)')?.focus({
      preventScroll: true,
    });
  }, [menu.rowId, menu.columnId]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) return;
      onClose();
    };
    const onWindowBlur = () => onClose();
    const scroller = scrollerRef.current;
    const onScroll = () => onClose();

    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('blur', onWindowBlur);
    scroller?.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('blur', onWindowBlur);
      scroller?.removeEventListener('scroll', onScroll);
    };
  }, [onClose, scrollerRef]);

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
      const buttons = Array.from(
        e.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)'),
      );
      if (buttons.length === 0) return;
      const curIdx = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const step = e.key === 'ArrowDown' ? 1 : -1;
      const nextIdx = curIdx < 0 ? 0 : (curIdx + buttons.length + step) % buttons.length;
      buttons[nextIdx]?.focus({ preventScroll: true });
    }
  };

  const renderItem = (entry: MenuEntry) => (
    <button
      key={entry.key}
      type="button"
      role="menuitem"
      disabled={entry.disabled}
      className={`tbl-ctx-item${entry.danger ? ' is-danger' : ''}`}
      onClick={() => {
        onClose();
        entry.onSelect();
      }}
    >
      <Icon name={entry.icon} size={14} />
      <span className="grow ellipsis">{entry.label}</span>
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
