import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { TableColumn, TableCommand, TableDocument, TableRow } from '../../contracts/tables';
import { evaluateFormulaForRow } from '../../core/tables-formula';
import { Icon } from '../components/icon';
import { Dialog } from '../components/ui';
import { RichMarkdownEditor, type MarkdownEditorHandle } from '../components/rich-markdown-editor';
import { MarkdownReadingField } from '../components/rich-markdown-view';
import { dismissTableSurface } from './tables-motion';
import { CellDisplay, CellInlineEditor } from './tables-cell';

export interface LongTextModalRequest {
  rowId: string;
  target: string | 'note' | 'title';
  fieldLabel: string;
  rowTitle: string;
  initialValue: string;
}

export function TablesDrawer({
  doc,
  row,
  databaseRecord,
  editingFieldId,
  onEditField,
  onClose,
  onSelectRow,
  onCommand,
  onOpenLink,
  onOpenLongText,
  onSendRowToToday,
}: {
  doc: TableDocument;
  row: TableRow;
  databaseRecord?: ReactNode;
  editingFieldId?: string;
  onEditField: (id?: string) => void;
  onClose: () => void;
  onSelectRow: (rowId: string) => void;
  onCommand: (cmd: TableCommand) => boolean;
  onOpenLink: (url: string) => void;
  onOpenLongText?: (req: LongTextModalRequest) => void;
  onSendRowToToday?: (rowId: string) => void;
}) {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!panel.current?.contains(document.activeElement)) panel.current?.focus({ preventScroll: true });
  }, []);
  const dismiss = () => dismissTableSurface(panel.current, onClose);
  const [titleDraft, setTitleDraft] = useState(row.title);
  const [noteDraft, setNoteDraft] = useState(row.note);
  const [noteMode, setNoteMode] = useState<'edit' | 'preview'>(() => (row.note.trim() ? 'preview' : 'edit'));
  const [newSubTitle, setNewSubTitle] = useState('');

  useEffect(() => {
    setTitleDraft(row.title);
    setNoteDraft(row.note);
  }, [row.id, row.title, row.note]);

  const parentRow = row.parentId ? doc.rows.find((r) => r.id === row.parentId) ?? null : null;
  const directChildren = doc.rows
    .filter((r) => r.parentId === row.id)
    .sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0));

  const commitTitle = () => {
    const normalized = titleDraft.replace(/\r?\n/g, ' ').trim();
    if (normalized !== row.title) {
      onCommand({ kind: 'row.updateCell', rowId: row.id, columnId: 'title', value: normalized });
    }
    if (normalized !== titleDraft) setTitleDraft(normalized);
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
    <aside ref={panel} tabIndex={-1} className="tbl-drawer" aria-label="行详情"
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing && !event.defaultPrevented &&
            !(event.target as Element).closest('input, textarea, select, [contenteditable=true]')) {
          event.preventDefault(); event.stopPropagation(); dismiss();
        }
      }}>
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
          {onSendRowToToday && (
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              title="将此条目派发为今日待办事项"
              onClick={() => onSendRowToToday(row.id)}
            >
              <Icon name="calendarPlus" size={12} />转今日待办
            </button>
          )}
          <button
            type="button"
            className="btn btn-danger btn-xs"
            title="删除当前行及其所有子行"
            onClick={() => onCommand({ kind: 'row.delete', rowId: row.id })}
          >
            <Icon name="trash" size={12} />删除
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm"
            aria-label="收起详情抽屉"
            title="收起详情抽屉"
            onClick={dismiss}
          >
            <Icon name="x" size={16} />
          </button>
        </div>
      </header>

      <div className="tbl-drawer-body">
        <div className="tbl-drawer-title-wrap">
          <textarea
            rows={Math.min(4, Math.max(1, Math.ceil((titleDraft.length || 1) / 20)))}
            className="tbl-drawer-title-input"
            aria-label="条目主标题"
            placeholder="输入条目标题…"
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                commitTitle();
                (e.currentTarget as HTMLTextAreaElement).blur();
              }
            }}
          />
        </div>

        {databaseRecord}

        <section className="tbl-drawer-section" aria-label="字段属性">
          <h3 className="tbl-drawer-section-title">字段属性</h3>
          <div className="tbl-drawer-fields">
            {doc.columns.map((col) => (
              <DrawerFieldRow
                key={col.id}
                row={row}
                column={col}
                allColumns={doc.columns}
                editing={editingFieldId === col.id}
                onStartEdit={() => onEditField(col.id)}
                onStopEdit={() => onEditField()}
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
            <div className="field-row">
              {onOpenLongText && (
                <button
                  type="button"
                  className="btn btn-ghost btn-xs subtle"
                  data-hint="展开宽屏阅读与撰写窗口"
                  onClick={() => {
                    commitNote(noteDraft);
                    onOpenLongText({
                      rowId: row.id,
                      target: 'note',
                      fieldLabel: '详细备注（Markdown）',
                      rowTitle: row.title,
                      initialValue: noteDraft,
                    });
                  }}
                >
                  <Icon name="resize" size={12} />
                  <span>沉浸编辑</span>
                </button>
              )}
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
  allColumns,
  editing,
  onStartEdit,
  onStopEdit,
  onCommand,
  onOpenLink,
}: {
  row: TableRow;
  column: TableColumn;
  allColumns: readonly TableColumn[];
  editing: boolean;
  onStartEdit: () => void;
  onStopEdit: () => void;
  onCommand: (cmd: TableCommand) => boolean;
  onOpenLink: (url: string) => void;
}) {
  if (column.type === 'text') {
    const value = row.cells[column.id];
    const markdown = typeof value === 'string' ? value : '';
    return (
      <div className="tbl-drawer-markdown" role="group" aria-label={column.name}>
        <span className="tbl-drawer-field-name">{column.name}</span>
        {editing ? (
          <TextFieldEditor markdown={markdown} label={column.name} onCancel={onStopEdit}
            onSave={next => {
              if (next === markdown || onCommand({ kind: 'row.updateCell', rowId: row.id, columnId: column.id, value: next || null })) {
                onStopEdit();
              }
            }} />
        ) : (
          <MarkdownReadingField markdown={markdown} placeholder="暂无内容" onEdit={onStartEdit} onOpenLink={onOpenLink} />
        )}
      </div>
    );
  }

  const displayValue =
    column.type === 'formula'
      ? (() => {
          const res = evaluateFormulaForRow(column.formula ?? '', row, allColumns, {
            visited: new Set([column.id]),
          });
          return res.ok ? res.value : null;
        })()
      : row.cells[column.id];

  return (
    <div className="tbl-drawer-field">
      <span className="tbl-drawer-field-name ellipsis" title={column.name}>{column.name}</span>
      <div
        className="tbl-drawer-field-val"
        onClick={() => {
          if (!editing && column.type !== 'checkbox' && column.type !== 'rating') onStartEdit();
        }}
      >
        {editing ? (
          <CellInlineEditor
            rowId={row.id}
            column={column}
            allColumns={allColumns}
            value={displayValue}
            onCommand={onCommand}
            onDone={onStopEdit}
          />
        ) : (
          <CellDisplay
            column={column}
            value={displayValue}
            onToggleCheckbox={(next) =>
              onCommand({ kind: 'row.updateCell', rowId: row.id, columnId: column.id, value: next })
            }
            onSetRating={(next) =>
              onCommand({ kind: 'row.updateCell', rowId: row.id, columnId: column.id, value: next })
            }
            onOpenLink={onOpenLink}
          />
        )}
      </div>
    </div>
  );
}

function TextFieldEditor({ markdown, label, onSave, onCancel }: {
  markdown: string;
  label: string;
  onSave: (next: string) => void;
  onCancel: () => void;
}) {
  const editor = useRef<MarkdownEditorHandle>(null);
  const [error, setError] = useState('');
  const save = () => {
    const source = editor.current?.getMarkdown() ?? markdown;
    // Lute terminates the document with a newline. A cell's character limit counts its content.
    const next = source === markdown ? markdown : source.replace(/\n$/, '');
    if (next.length > 4000) {
      setError(`当前 ${next.length.toLocaleString()} 字符，最多可保存 4,000 字符。`);
      return;
    }
    onSave(next);
  };
  return (
    <div className="tbl-text-field-editor" onKeyDownCapture={event => {
      if (!event.currentTarget.contains(event.target as Node) || event.nativeEvent.isComposing) return;
      if ((event.metaKey || event.ctrlKey) && (event.key === 'Enter' || event.key.toLowerCase() === 's')) {
        event.preventDefault();
        event.stopPropagation();
        save();
      }
    }} onInput={() => { if (error) setError(''); }}>
      <RichMarkdownEditor ref={editor} initialValue={markdown} label={`编辑 ${label}`} placeholder="输入内容…" />
      {error && <p role="alert" className="danger-text">{error}</p>}
      <div className="tbl-text-field-actions">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>取消</button>
        <button type="button" className="btn btn-primary btn-sm" onClick={save}>保存</button>
      </div>
    </div>
  );
}

export function LongTextEditorDialog({
  request,
  onSave,
  onClose,
}: {
  request: LongTextModalRequest;
  onSave: (nextValue: string) => boolean | void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(request.initialValue);
  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  const [saveError, setSaveError] = useState<string | null>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const maxLength = request.target === 'note' ? 24_000 : request.target === 'title' ? 300 : 4_000;
  const charCount = draft.length;
  const overLimitCount = Math.max(0, charCount - maxLength);
  const paragraphCount = draft.trim()
    ? draft.split(/\r?\n/).filter((line) => line.trim().length > 0).length
    : 0;

  const limitMessage =
    overLimitCount > 0
      ? `内容长度超出上限（当前 ${charCount.toLocaleString('en-US')} / 最多 ${maxLength.toLocaleString('en-US')} 字符，超出 ${overLimitCount.toLocaleString('en-US')} 字符），请精简后再保存。`
      : saveError;

  const attemptSave = () => {
    if (overLimitCount > 0) {
      setMode('edit');
      areaRef.current?.focus();
      return;
    }
    const ok = onSave(draft);
    if (ok === false) {
      setSaveError('保存未通过校验，请检查内容长度后重试。');
    }
  };

  return (
    <Dialog
      wide
      title={request.fieldLabel}
      description={request.rowTitle ? `所属条目：${request.rowTitle}` : '多段长文本与文章编辑'}
      closeLabel="关闭长文编辑"
      onClose={onClose}
      footer={
        <>
          <span className="caption muted tbl-dialog-foot-hint">支持换行与多段文章 · 按 ⌘Enter 快速保存</span>
          <button type="button" className="btn btn-ghost" onClick={onClose}>取消</button>
          <button type="button" className="btn btn-primary" onClick={attemptSave}>保存内容</button>
        </>
      }
    >
      <div className="tbl-longtext-dialog">
        <div className="tbl-longtext-bar">
          <span className={`caption num${overLimitCount > 0 ? ' danger-text' : ' muted'}`}>
            {charCount.toLocaleString('en-US')} / {maxLength.toLocaleString('en-US')} 字符 · {paragraphCount} 段落
          </span>
          <div className="segmented tbl-mini-seg" role="group" aria-label="长文显示模式">
            <button
              type="button"
              aria-pressed={mode === 'edit'}
              onClick={() => setMode('edit')}
            >
              编辑
            </button>
            <button
              type="button"
              aria-pressed={mode === 'preview'}
              onClick={() => setMode('preview')}
            >
              阅读预览
            </button>
          </div>
        </div>

        {limitMessage && (
          <p role="alert" className="danger-text">
            {limitMessage}
          </p>
        )}

        {mode === 'edit' ? (
          <textarea
            ref={areaRef}
            autoFocus
            className="textarea tbl-longtext-area"
            aria-label={`长文编辑 ${request.fieldLabel}`}
            rows={14}
            placeholder="在此舒适撰写多段文字、对比笔记或完整文章（支持 # 标题 与 - 列表排版预览）…"
            value={draft}
            onChange={(e) => {
              setSaveError(null);
              setDraft(e.target.value);
            }}
            onKeyDown={(e) => {
              if (!e.nativeEvent.isComposing && (e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                attemptSave();
              }
            }}
          />
        ) : (
          <div className="tbl-longtext-preview" onClick={() => setMode('edit')}>
            {draft.trim() ? (
              renderSimpleMarkdown(draft)
            ) : (
              <span className="muted">暂无内容，点击切换回编辑模式…</span>
            )}
          </div>
        )}
      </div>
    </Dialog>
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
