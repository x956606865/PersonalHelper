import { useEffect, useState } from 'react';
import type { ClipboardEntry, ClipboardPage, ClipKind, HistoryQuery } from '../../contracts/shared-clipboard';
import { Icon } from './icon';
import '../pages/shared-clipboard.css';

const timestamp = new Intl.DateTimeFormat('zh-CN', { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' });
const types = [['all','全部'], ['text','文字'], ['png','图片']] as const;

export function ClipboardHistory({ list, subscribe, copy, remove, clear, localLabel = '本机' }: {
  list: (query: HistoryQuery) => Promise<ClipboardPage>;
  subscribe: (listener: () => void) => () => void;
  copy: (entry: ClipboardEntry) => Promise<void>;
  remove?: (id: number) => Promise<void>;
  clear?: () => void;
  localLabel?: string;
}) {
  const [kind, setKind] = useState<ClipKind | 'all'>('all');
  const [search, setSearch] = useState('');
  const [cursors, setCursors] = useState<number[]>([]);
  const [page, setPage] = useState<ClipboardPage>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const before = cursors.at(-1);
  useEffect(() => {
    let active = true, version = 0;
    setPage(undefined);
    async function load() {
      const request = ++version;
      try {
        const result = await list({ limit: 24, kind: kind === 'all' ? undefined : kind, search, before });
        if (active && request === version) { setPage(result); setError(''); }
      } catch (e) {
        if (active && request === version) setError(e instanceof Error ? e.message : '读取失败');
      }
    }
    const debounce = setTimeout(load, search ? 150 : 0);
    const unsubscribe = subscribe(load);
    return () => { active = false; clearTimeout(debounce); unsubscribe(); };
  }, [list, subscribe, search, kind, before, retry]);
  return <section className="card tool-card clip-log">
    <div className="card-head"><div className="clip-heading"><h2 className="card-title">剪贴历史</h2><small>最近 30 天</small></div>
      {clear && <button className="btn btn-xs btn-ghost" onClick={clear}>清空历史</button>}</div>
    <div className="clip-filters">
      <div className="clip-types" role="group" aria-label="剪贴类型">{types.map(([id, name]) =>
        <button key={id} aria-pressed={kind === id} onClick={() => { setKind(id); setCursors([]); }}>{name}</button>)}</div>
      <label className="clip-search"><Icon name="search" size={16} /><input type="search" aria-label="搜索剪贴历史"
        placeholder="搜索文字或来源设备" maxLength={256} value={search}
        onChange={e => { setSearch(e.target.value); setCursors([]); }} /></label>
    </div>
    {error && <p role="alert">{error} <button className="btn btn-xs" onClick={() => setRetry(n => n+1)}>重试</button></p>}
    {page && !page.entries.length && <p className="empty-inline">{search || kind !== 'all' ? '没有匹配的记录' : '暂无剪贴记录'}</p>}
    <ul className="clipboard-history">{page?.entries.map(entry => <li key={entry.id}>
      <button className="clipboard-entry" title="复制这条记录" onClick={() => void copy(entry)}>
        {entry.kind === 'png' ? <img src={entry.preview} alt="图片剪贴" /> : <span className="clipboard-text">{entry.preview}</span>}
        <span className="caption muted">{entry.local ? localLabel : entry.device} · {timestamp.format(entry.created)}</span>
      </button>
      <button className="btn btn-xs btn-ghost clip-copy" aria-label="复制这条记录" onClick={() => void copy(entry)}><Icon name="copy" size={14} />复制</button>
      {remove && <button className="btn btn-xs btn-icon btn-ghost" aria-label="删除这条记录" onClick={() => void remove(entry.id)}><Icon name="trash" size={14} /></button>}
    </li>)}</ul>
    {(before || page?.more) && <div className="clip-pager">
      <button className="btn btn-xs btn-secondary" disabled={!before} onClick={() => setCursors(current => current.slice(0,-1))}>上一页</button>
      <span>第 {cursors.length + 1} 页</span>
      <button className="btn btn-xs btn-secondary" disabled={!page?.more} onClick={() => {
        const last = page?.entries.at(-1); if (last) setCursors(current => [...current,last.id]);
      }}>下一页</button>
    </div>}
  </section>;
}
