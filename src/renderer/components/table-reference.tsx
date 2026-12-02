import { createContext, useMemo, useState } from 'react';
import type { TableDocument, TablesClient } from '../../contracts/tables';
import { taskIdSchema } from '../../contracts/result';
import { tableTextSummary } from '../../core/table-text-summary';
import { formatCellPlainText } from '../../core/tables-columns';
import { projectTableView } from '../../core/tables-projection';
import { useLive } from '../lib/live';
import { Dialog } from './ui';
import { Icon } from './icon';
import './table-reference.css';

export interface TableReferenceTools {
  client: TablesClient;
  openTable: (id: string) => void;
}

export const TableReferenceContext = createContext<TableReferenceTools | undefined>(undefined);

export interface TableReference {
  tableId: string;
  viewId: string;
  pageSize: number;
}

export const referenceLanguage = 'rei-table';
const maxRows = 50;
const validSize = (n: number) => Number.isInteger(n) && n >= 1 && n <= maxRows;

export function parseTableReference(source: string): TableReference | undefined {
  const parts = source.trim().split('/');
  const [tableId, viewId, size] = parts;
  if (parts.length === 3 && taskIdSchema.safeParse(tableId).success && taskIdSchema.safeParse(viewId).success
    && /^\d+$/.test(size!) && validSize(Number(size))) {
    return { tableId: tableId!, viewId: viewId!, pageSize: Number(size) };
  }
}

function useTable(client: TablesClient, id: string) {
  return useLive(() => client.get(id), [client.subscribe], [client, id]);
}

export function TableReferencePicker({ client, onInsert, onClose }: {
  client: TablesClient; onInsert: (ref: TableReference) => void; onClose: () => void;
}) {
  const list = useLive(() => client.list(), [client.subscribe], [client]);
  const [selected, setSelected] = useState('');
  const id = list.data?.some(t => t.id === selected) ? selected : list.data?.[0]?.id;
  return <Dialog title="插入表格引用" onClose={onClose} closeLabel="关闭">
    <label className="field"><span className="field-label">表格</span>
      <select className="input" value={id ?? ''} onChange={e => setSelected(e.target.value)} disabled={!id}>
        {list.data?.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
      </select>
    </label>
    {id ? <ViewPicker key={id} client={client} id={id} onInsert={onInsert} onClose={onClose} />
      : <p role="status">{list.error ? '无法读取表格列表' : list.loading ? '正在读取表格…' : '还没有可引用的表格'}</p>}
  </Dialog>;
}

function ViewPicker({ client, id, onInsert, onClose }: {
  client: TablesClient; id: string; onInsert: (ref: TableReference) => void; onClose: () => void;
}) {
  const table = useTable(client, id);
  const [selected, setSelected] = useState('');
  const [size, setSize] = useState('5');
  const viewId = table.data?.views.find(v => v.id === selected)?.id ?? table.data?.views[0]?.id;
  return <form className="ref-picker" onSubmit={e => {
    e.preventDefault();
    if (viewId && validSize(Number(size))) onInsert({ tableId: id, viewId, pageSize: Number(size) });
  }}>
    <div className="ref-picker-fields">
      <label className="field"><span className="field-label">视图</span>
        <select className="input" value={viewId ?? ''} onChange={e => setSelected(e.target.value)} disabled={!viewId}>
          {table.data?.views.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
        </select>
      </label>
      <label className="field"><span className="field-label">每页行数</span>
        <input className="input" type="number" required min={1} max={maxRows} step={1} value={size} onChange={e => setSize(e.target.value)} />
      </label>
    </div>
    {table.error && <p role="alert">无法读取这张表的视图</p>}
    <div className="dialog-foot"><button className="btn btn-ghost" type="button" onClick={onClose}>取消</button>
      <button className="btn btn-primary" type="submit" disabled={!viewId || !validSize(Number(size))}>插入</button></div>
  </form>;
}

function rowsForView(doc: TableDocument, viewId: string) {
  const view = doc.views.find(v => v.id === viewId);
  if (!view) return;
  const projection = projectTableView(doc, view, '');
  const rows = view.kind === 'board' ? projection.boardLanes.flatMap(l => l.rows)
    : projection.groups.length ? projection.groups.flatMap(g => g.subgroups.length ? g.subgroups.flatMap(s => s.rows) : g.rows)
    : projection.flatRows;
  return { view, rows, columns: projection.visibleColumns };
}

export function TableReferenceCard({ reference, tools, onRemove }: {
  reference: TableReference; tools: TableReferenceTools; onRemove?: () => void;
}) {
  const { tableId, viewId, pageSize } = reference;
  const table = useTable(tools.client, tableId);
  const model = useMemo(() => table.data && rowsForView(table.data, viewId), [table.data, viewId]);
  const [requestedPage, setPage] = useState(0);
  const count = model?.rows.length ?? 0;
  const pages = Math.max(1, Math.ceil(count / pageSize));
  const page = Math.min(requestedPage, pages - 1);
  const rows = model?.rows.slice(page * pageSize, (page + 1) * pageSize) ?? [];
  return <section className="table-reference" aria-label="分页表格引用" contentEditable={false}
    onMouseDown={e => { e.stopPropagation(); if (e.target instanceof Element && e.target.closest('button')) e.preventDefault(); }}
    onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}
    onKeyDown={e => e.stopPropagation()} onKeyUp={e => e.stopPropagation()}>
    <header className="ref-head"><Icon name="table" size={14} />
      <button type="button" className="ref-title" disabled={!table.data || !!table.error}
        title="打开原表" onClick={() => tools.openTable(tableId)}>{table.data?.name ?? '表格引用'}</button>
      {model && <span className="ref-view">{model.view.name}</span>}
      {onRemove && <button type="button" className="ref-icon ref-remove" aria-label="移除引用" title="移除引用" onClick={onRemove}><Icon name="x" size={12} /></button>}
    </header>
    {table.error || !model ? <div className="ref-message" role="status">{table.error ? '原表已删除或无法读取' : table.loading ? '正在读取表格…' : '引用的视图已删除'}</div>
      : <>
        <div className="ref-scroll"><table className="ref-grid" aria-label={model.view.name}>
          <thead><tr><th scope="col"><span>标题</span></th>{model.columns.map(c => <th scope="col" key={c.id}><span>{c.name}</span></th>)}</tr></thead>
          <tbody>{Array.from({ length: pageSize }, (_, slot) => {
            const item = rows[slot];
            return <tr key={slot} aria-hidden={!item || undefined}><td><span>{item?.row.title || (item ? '未命名' : '')}</span></td>
              {model.columns.map(c => <td key={c.id}><span>{item && ((c.type === 'text' ? tableTextSummary(String(item.row.cells[c.id] ?? '')) : formatCellPlainText(c, item.row.cells[c.id])) || item.rollups[c.id] || '—')}</span></td>)}</tr>;
          })}</tbody>
        </table></div>
        <footer className="ref-footer"><span>{count ? `${page * pageSize + 1}–${page * pageSize + rows.length} / ${count} 行` : '暂无记录'}</span>
          <button type="button" className="ref-icon" disabled={!page} aria-label="上一页" onClick={() => setPage(page - 1)}><Icon name="chevronLeft" size={14} /></button>
          <span className="ref-page" aria-live="polite">{page + 1} / {pages}</span>
          <button type="button" className="ref-icon" disabled={page + 1 >= pages} aria-label="下一页" onClick={() => setPage(page + 1)}><Icon name="chevronRight" size={14} /></button>
        </footer>
      </>}
  </section>;
}
