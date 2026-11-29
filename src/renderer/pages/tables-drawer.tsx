import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { TableColumn, TableCommand, TableDocument, TableRow } from '../../contracts/tables';
import { Icon } from '../components/icon';
import { CellDisplay, CellInlineEditor } from './tables-cell';

export function TablesDrawer({
  doc,
  row,
  onClose,
  onSelectRow,
  onCommand,
  onOpenLink,
}: {
  doc: TableDocument;
  row: TableRow;
  onClose: () => void;
  onSelectRow: (rowId: string) => void;
  onCommand: (cmd: TableCommand) => void;
  onOpenLink: (url: string) => void;
}) {
  const [titleDraft, setTitleDraft] = useState(row.title);
  const [noteDraft, setNoteDraft] = useState(row.note);
  const [noteMode, setNoteMode] = useState<'edit' | 'preview'>(() => (row.note.trim() ? 'preview' : 'edit'));
  const [editingColId, setEditingColId] = useState<string | null>(null);
  const [newSubTitle, setNewSubTitle] = useState('');

  useEffect(() => {
    setTitleDraft(row.title);
    setNoteDraft(row.note);
    setEditingColId(null);
  }, [row.id, row.title, row.note]);

  const parentRow = row.parentId ? doc.rows.find((r) => r.id === row.parentId) ?? null : null;
  const directChildren = doc.rows
    .filter((r) => r.parentId === row.id)
    .sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0));

  const commitTitle = () => {
    if (titleDraft !== row.title) {
      onCommand({ kind: 'row.updateCell', rowId: row.id, columnId: 'title', value: titleDraft });
    }
  };

  const commitNote = (next: string) => {
    if (next !== row.note) {
      onCommand({ kind: 'row.updateNote', rowId: row.id, note: next });
    }
  };

  const submitSubRow = () => {
    const trimmed = newSubTitle.trim();
    if (!trimmed) return;
    onCommand({ kind: 'row.add', parentId: row.id, title: trimmed });
    setNewSubTitle('');
  };

  return (
    <aside className="tbl-drawer" aria-label="行详情">
      <header className="tbl-drawer-head">
        <div className="tbl-drawer-crumb">
          {parentRow ? (
            <button
              type="button"
              className="tbl-crumb-btn ellipsis"
              title={`跳转到父级：${parentRow.title || '未命名'}`}
              onClick={() => onSelectRow(parentRow.id)}
            >
              <Icon name="arrowLeft" size={12} />
              <span className="ellipsis">上级：{parentRow.title || '未命名'}</span>
            </button>
          ) : (
            <span className="caption muted">顶层条目详情</span>
          )}
        </div>
        <div className="tbl-drawer-actions">
          <button
            type="button"
            className="btn btn-danger btn-xs"
            title="删除当前行及其所有子行"
            onClick={() => {
              onCommand({ kind: 'row.delete', rowId: row.id });
              onClose();
            }}
          >
            <Icon name="trash" size={12} />删除
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm"
            aria-label="收起详情抽屉"
            title="收起详情抽屉"
            onClick={onClose}
          >
            <Icon name="x" size={16} />
          </button>
        </div>
      </header>

      <div className="tbl-drawer-body">
        <div className="tbl-drawer-title-wrap">
          <input
            type="text"
            className="tbl-drawer-title-input"
            aria-label="条目主标题"
            placeholder="输入条目标题…"
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                commitTitle();
                (e.currentTarget as HTMLInputElement).blur();
              }
            }}
          />
        </div>

        <section className="tbl-drawer-section" aria-label="字段属性">
          <h3 className="tbl-drawer-section-title">字段属性</h3>
          <div className="tbl-drawer-fields">
            {doc.columns.map((col) => (
              <DrawerFieldRow
                key={col.id}
                row={row}
                column={col}
                editing={editingColId === col.id}
                onStartEdit={() => setEditingColId(col.id)}
                onStopEdit={() => setEditingColId(null)}
                onCommand={onCommand}
                onOpenLink={onOpenLink}
              />
            ))}
          </div>
        </section>

        <section className="tbl-drawer-section" aria-label="子层级条目">
          <div className="tbl-drawer-sec-head">
            <h3 className="tbl-drawer-section-title">子层级条目（{directChildren.length}）</h3>
          </div>
          {directChildren.length > 0 && (
            <ul className="tbl-drawer-sublist">
              {directChildren.map((child) => (
                <li key={child.id} className="tbl-drawer-subitem">
                  <button
                    type="button"
                    className="tbl-drawer-subbtn"
                    onClick={() => onSelectRow(child.id)}
                  >
                    <Icon name="chevronRight" size={12} className="muted" />
                    <span className="ellipsis">{child.title || '未命名子项'}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="tbl-drawer-subadd">
            <input
              type="text"
              className="input full"
              placeholder="输入子项标题并回车添加…"
              aria-label="新增子项标题"
              value={newSubTitle}
              onChange={(e) => setNewSubTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submitSubRow();
                }
              }}
            />
            <button type="button" className="btn btn-secondary btn-sm" onClick={submitSubRow}>
              <Icon name="plus" size={14} />添加
            </button>
          </div>
        </section>

        <section className="tbl-drawer-section" aria-label="备注笔记">
          <div className="tbl-drawer-sec-head">
            <h3 className="tbl-drawer-section-title">详细备注（Markdown）</h3>
            <div className="segmented tbl-mini-seg" role="group" aria-label="备注显示模式">
              <button
                type="button"
                aria-pressed={noteMode === 'edit'}
                onClick={() => setNoteMode('edit')}
              >
                编辑
              </button>
              <button
                type="button"
                aria-pressed={noteMode === 'preview'}
                onClick={() => {
                  commitNote(noteDraft);
                  setNoteMode('preview');
                }}
              >
                预览
              </button>
            </div>
          </div>

          {noteMode === 'edit' ? (
            <textarea
              className="textarea tbl-note-textarea"
              aria-label="行备注编辑"
              placeholder="补充参数对比、选型理由或记录摘要（支持标题、列表等 Markdown 语法）…"
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              onBlur={() => commitNote(noteDraft)}
            />
          ) : noteDraft.trim() ? (
            <div className="tbl-note-preview" onClick={() => setNoteMode('edit')}>
              {renderSimpleMarkdown(noteDraft)}
            </div>
          ) : (
            <button type="button" className="tbl-note-empty" onClick={() => setNoteMode('edit')}>
              点击添加备注说明…
            </button>
          )}
        </section>
      </div>
    </aside>
  );
}

function DrawerFieldRow({
  row,
  column,
  editing,
  onStartEdit,
  onStopEdit,
  onCommand,
  onOpenLink,
}: {
  row: TableRow;
  column: TableColumn;
  editing: boolean;
  onStartEdit: () => void;
  onStopEdit: () => void;
  onCommand: (cmd: TableCommand) => void;
  onOpenLink: (url: string) => void;
}) {
  return (
    <div className="tbl-drawer-field">
      <span className="tbl-drawer-field-name ellipsis" title={column.name}>{column.name}</span>
      <div
        className="tbl-drawer-field-val"
        onClick={() => {
          if (!editing && column.type !== 'checkbox') onStartEdit();
        }}
      >
        {editing ? (
          <CellInlineEditor
            rowId={row.id}
            column={column}
            value={row.cells[column.id]}
            onCommand={onCommand}
            onDone={onStopEdit}
          />
        ) : (
          <CellDisplay
            column={column}
            value={row.cells[column.id]}
            onToggleCheckbox={(next) =>
              onCommand({ kind: 'row.updateCell', rowId: row.id, columnId: column.id, value: next })
            }
            onOpenLink={onOpenLink}
          />
        )}
      </div>
    </div>
  );
}

function renderSimpleMarkdown(md: string): ReactNode[] {
  const lines = md.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let listItems: string[] = [];

  const flushList = (keyPrefix: number) => {
    if (listItems.length === 0) return;
    blocks.push(
      <ul key={`ul-${keyPrefix}`} className="tbl-md-list">
        {listItems.map((item, idx) => <li key={idx}>{item}</li>)}
      </ul>,
    );
    listItems = [];
  };

  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (!trimmed) {
      flushList(idx);
      return;
    }
    if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
      listItems.push(trimmed.slice(2));
      return;
    }
    flushList(idx);
    if (trimmed.startsWith('### ')) {
      blocks.push(<h5 key={idx} className="tbl-md-h">{trimmed.slice(4)}</h5>);
    } else if (trimmed.startsWith('## ')) {
      blocks.push(<h4 key={idx} className="tbl-md-h">{trimmed.slice(3)}</h4>);
    } else if (trimmed.startsWith('# ')) {
      blocks.push(<h4 key={idx} className="tbl-md-h">{trimmed.slice(2)}</h4>);
    } else {
      blocks.push(<p key={idx} className="tbl-md-p">{trimmed}</p>);
    }
  });
  flushList(lines.length);
  return blocks;
}
