import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { DatabaseClient, DatabaseProfile, DatabaseRecordLink, DbReply, DbRequest, DbColumn, TableFilter } from '../../contracts/database';
import { Dialog, Notice } from '../components/ui';
import { Icon } from '../components/icon';
import { useLive } from '../lib/live';
import { RecordFields } from './database-related-record';

type CatalogTable = { schema: string; name: string };
type ChangeLink = (link: DatabaseRecordLink | null) => boolean;

function useDatabaseRead<K extends DbReply['kind']>(client: DatabaseClient, request: DbRequest, kind: K) {
  return useLive(async () => {
    const value = await client.request(request);
    if (value.kind !== kind) throw Error('数据库返回了意外结果。');
    return { ok: true, value: value as Extract<DbReply, { kind: K }> };
  }, [], [client, JSON.stringify(request)]);
}

function ReadStatus({ error }: { error?: { message: string } }) {
  return error ? <Notice tone="error">{error.message.replace(/^Error: (Error invoking remote method '[^']+': (Error: )?)?/, '')}</Notice>
    : <p role="status">正在读取…</p>;
}

export function TableDatabaseRecord({ client, link, onChange, projects }: {
  client: DatabaseClient; link?: DatabaseRecordLink; onChange: ChangeLink; projects?: ReadonlyArray<{ id: string }>;
}) {
  const [open, setOpen] = useState(false);
  const section = useRef<HTMLElement>(null);
  const title = link ? link.schema + '.' + link.table : '';
  return <section ref={section} className="tbl-drawer-section" aria-label="数据库记录">
    <div className="tbl-drawer-sec-head"><h3 className="tbl-drawer-section-title">数据库记录</h3>
      {link && <button className="btn btn-xs btn-ghost" onClick={() => onChange(null)}>解除关联</button>}</div>
    <button type="button" className="btn btn-secondary tbl-record-link" onClick={() => setOpen(true)}>
      <Icon name="database" size={14}/><span className="ellipsis">{link ? title : '关联数据库记录'}</span></button>
    {link && <div className="caption muted tbl-record-key">{link.keys.map(k => k.column + ' = ' + k.value).join(' · ')}</div>}
    {open && createPortal(<Dialog title={link ? '查看数据库记录' : '关联数据库记录'} closeLabel="关闭" onClose={() => setOpen(false)}>
      <ProfilePicker client={client} link={link} projects={projects} onBind={value => { if (onChange(value)) setOpen(false); }}/>
    </Dialog>, section.current?.closest('dialog:modal') ?? document.body)}
  </section>;
}

type BrowserProps = { client: DatabaseClient; link?: DatabaseRecordLink; onBind: (link: DatabaseRecordLink) => void };
function ProfilePicker({ client, link, projects, onBind }: BrowserProps & { projects?: ReadonlyArray<{ id: string }> }) {
  const profiles = useDatabaseRead(client, { kind: 'list' }, 'profiles');
  const [selected, setSelected] = useState('');
  if (!profiles.data || profiles.error) return <ReadStatus error={profiles.error}/>;
  const options = profiles.data.profiles.filter(p => link ? p.id === link.profileId : !projects || projects.some(project => project.id === p.projectId));
  const profile = options.find(p => p.id === selected) ?? options[0];
  if (!profile) return <p role="status">{link ? '原数据库连接已删除。' : '暂无可用连接，请先在数据库模块添加连接。'}</p>;
  return <>
    {link ? <p className="muted">{profile.name} · {link.schema}.{link.table}</p>
      : <label className="field"><span className="field-label">数据库连接</span>
        <select className="input" value={profile.id} onChange={e => setSelected(e.target.value)}>
          {options.map(p => <option value={p.id} key={p.id}>{p.name} · {p.database}</option>)}</select></label>}
    <RecordConnection key={profile.id} client={client} profile={profile} link={link} onBind={onBind}/>
  </>;
}

function RecordConnection({ client, profile, link, onBind }: BrowserProps & { profile: DatabaseProfile }) {
  const [session] = useState(() => crypto.randomUUID());
  const catalog = useDatabaseRead(client, { kind: 'open', id: profile.id, session }, 'catalog');
  useEffect(() => () => { void client.request({ kind: 'close', session }).catch(() => {}); }, [client, session]);
  const [tableIndex, setTableIndex] = useState(0);
  if (!catalog.data || catalog.error) return <ReadStatus error={catalog.error}/>;
  if (link) return <LinkedRecord client={client} profile={profile} session={session} link={link}/>;
  const tables = catalog.data.tables;
  const table = tables[tableIndex];
  if (!table) return <p role="status">当前连接没有可读取的表。</p>;
  return <>
    <label className="field"><span className="field-label">数据表</span>
      <select className="input" value={tableIndex} onChange={e => setTableIndex(Number(e.target.value))}>
        {tables.map((t, i) => <option key={i} value={i}>{t.schema}.{t.name}</option>)}</select></label>
    <RecordPicker key={tableIndex} client={client} profile={profile} session={session} table={table} onBind={onBind}/>
  </>;
}

type Connected = { client: DatabaseClient; session: string; profile: DatabaseProfile };
function LinkedRecord({ client, session, profile, link }: Connected & { link: DatabaseRecordLink }) {
  const { schema, table, keys } = link;
  const result = useDatabaseRead(client, { kind: 'record', session, schema, table, keys }, 'data');
  const row = result.data?.rows[0];
  return <>
    {!result.data || result.error ? <ReadStatus error={result.error}/>
      : row ? <RecordFields profile={profile} schema={schema} table={table} columns={result.data.columns} row={row}/>
      : <p role="status">未找到记录，可能已删除或当前账号无权读取。</p>}
    <div className="dialog-foot"><button className="btn btn-secondary" onClick={result.reload}>刷新记录</button></div>
  </>;
}

function RecordPicker(props: Connected & { table: CatalogTable; onBind: (link: DatabaseRecordLink) => void }) {
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState<TableFilter>();
  return <RecordPage key={JSON.stringify([page, filter])} {...props} page={page} setPage={setPage} filter={filter}
    search={next => { setPage(0); setFilter(next); }}/>;
}

function RecordSearch({ columns, filter, search }: { columns: DbColumn[]; filter?: TableFilter; search: (filter?: TableFilter) => void }) {
  const [column, setColumn] = useState(filter?.column ?? columns.find(c => c.primary)?.name ?? columns[0]?.name);
  const [term, setTerm] = useState(filter && 'value' in filter ? filter.value : '');
  return <form className="tbl-record-search" role="search" aria-label="查找数据库记录" onSubmit={e => {
    e.preventDefault();
    search(term && column ? { op: 'contains', column, value: term } : undefined);
  }}>
    <select className="input" aria-label="查找字段" value={column} onChange={e => setColumn(e.target.value)}>
      {columns.map(c => <option key={c.name}>{c.name}</option>)}</select>
    <input className="input" type="search" aria-label="字段包含" placeholder="输入字段值" value={term} onChange={e => setTerm(e.target.value)} />
    <button className="btn btn-secondary" type="submit">查找</button>
    {filter && <button className="btn btn-ghost" type="button" onClick={() => search()}>清除</button>}
  </form>;
}

function RecordPage({ client, session, profile, table, page, setPage, onBind, filter, search }: Connected & {
  filter?: TableFilter; search: (filter?: TableFilter) => void;
  table: CatalogTable; page: number; setPage: (page: number) => void; onBind: (link: DatabaseRecordLink) => void;
}) {
  const result = useDatabaseRead(client, { kind: 'table', session, schema: table.schema, table: table.name, page, filter }, 'data');
  const [index, setIndex] = useState(0);
  if (!result.data || result.error) return <ReadStatus error={result.error}/>;
  const { columns, rows, more } = result.data;
  const primary = columns.flatMap((c, i) => c.primary ? [i] : []);
  if (!primary.length) return <p role="status">此表没有主键，无法建立记录关联。</p>;
  const labelIndex = columns.findIndex(c => !c.primary && /text|character/.test(c.type));
  const row = rows[index];
  const keys = row && primary.map(i => ({ column: columns[i]!.name, value: row[i]! }));
  // The database browser clips text after 4096 characters. Never persist a clipped identity.
  const usable = keys?.every(k => k.value !== null && Array.from(k.value).length <= 4096);
  return <>
    <RecordSearch columns={columns} filter={filter} search={search}/>
    {row ? <>
      <label className="field"><span className="field-label">记录</span>
        <select className="input" value={index} onChange={e => setIndex(Number(e.target.value))}>
          {rows.map((r, i) => <option key={i} value={i}>{[...primary, ...(labelIndex < 0 ? [] : [labelIndex])]
            .map(n => r[n]?.slice(0, 100)).join(' · ')}</option>)}</select></label>
      <RecordFields profile={profile} schema={table.schema} table={table.name} columns={columns} row={row}/>
      {!usable && <p role="status">主键超出预览长度，无法关联此记录。</p>}
    </> : <p role="status">此页没有可读取的记录。</p>}
    <div className="dialog-foot">
      {(more || page > 0) && <><button className="btn btn-ghost btn-sm" disabled={!page} onClick={() => setPage(page - 1)}>上一页</button>
        <span className="caption muted">第 {page + 1} 页</span>
        <button className="btn btn-ghost btn-sm" disabled={!more} onClick={() => setPage(page + 1)}>下一页</button></>}
      <button className="btn btn-primary" disabled={!usable} onClick={() => {
        if (keys && usable) onBind({ profileId: profile.id, schema: table.schema, table: table.name,
          keys: keys.map(k => ({ column: k.column, value: k.value! })) });
      }}>关联此记录</button>
    </div>
  </>;
}
