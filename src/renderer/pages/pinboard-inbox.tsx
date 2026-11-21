import type { ShelfDragMode } from '../../contracts/shelf';
import { shelfDescription } from './shelf-size';
import { collectDrop } from './shelf-drop';
import { useEffect, useState, type DragEvent } from 'react';
import { inboxDestination, type InboxItem } from '../../contracts/pinboard';
import { ATTACHMENT_MAX_BYTES } from '../../contracts/task-notes';
import { Icon } from '../components/icon';
import { api } from '../lib/bridge';

export const inboxDragType = 'application/x-reipanel-inbox';

export function PinboardInbox({ place, close, revision = 0 }: {
  place?: (id: number) => Promise<void>; close?: () => void; revision?: number;
}) {
  const [mode, setMode] = useState<ShelfDragMode>('copy');
  const [items, setItems] = useState<InboxItem[]>([]);
  const [limit, setLimit] = useState(20);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  useEffect(() => {
    let latest = 0;
    const load = () => {
      const request = ++latest;
      void api.pinboard.inbox(limit + 1).then(rows => {
        if (request === latest) setItems(rows);
      }, () => { if (request === latest) setError('读取失败，请重试'); });
    };
    const off = api.pinboard.subscribe(load);
    load();
    return () => { latest++; off(); };
  }, [limit, reload, revision]);

  function dragOver(event: DragEvent) {
    const types = event.dataTransfer.types;
    if (!types.includes('Files') && !(api.shelf && types.includes('text/uri-list') && types.includes('text/html'))) return;
    event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'copy';
    setOver(true);
  }
  function leave(event: DragEvent) {
    if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setOver(false);
  }
  async function drop(event: DragEvent) {
    event.preventDefault(); event.stopPropagation();
    setOver(false); setBusy(true); setError('');
    try {
      await collectDrop(event.dataTransfer, async file => {
        if (api.shelf) return api.shelf.save(file);
        if (file.size > ATTACHMENT_MAX_BYTES) throw new Error('单个文件不能超过 100 MiB');
        await api.pinboard.addFile(inboxDestination, file.name, await file.arrayBuffer(), null);
      }, api.shelf?.collectImage);
    } catch (err) { setError(err instanceof Error ? err.message : '文件暂存失败'); }
    finally { setBusy(false); setReload(n => n + 1); }
  }
  async function discard(id: number) {
    try { await api.pinboard.discardInbox(id); setReload(n => n + 1); }
    catch { setError('移除失败，请重试'); }
  }
  const handlers = { onDragEnter: dragOver, onDragOver: dragOver, onDragLeave: leave,
    onDrop: (event: DragEvent) => void drop(event) };
  return <aside className="wall-inbox" data-over={over} aria-label="收集箱" {...handlers}>
      <header><h2><Icon name="inbox" size={16}/>收集箱</h2>
        <button type="button" className="btn btn-xs btn-ghost" onClick={close} aria-label="收起收集箱"><Icon name="x" size={16}/></button>
      </header>
      {api.shelf && <div className="inbox-drag-mode" role="group" aria-label="拖出方式">
        <button type="button" aria-pressed={mode === 'copy'} onClick={() => setMode('copy')}>复制拖出</button>
        <button type="button" aria-pressed={mode === 'move'} onClick={() => setMode('move')}>移动原件</button>
      </div>}
      {error && <p className="shelf-error" role="alert">{error}</p>}
      {items.length > 0 && <ul aria-label="暂存文件">{items.slice(0, limit).map(item => <li key={item.id} draggable={mode === 'copy' || item.hasOriginal} onDragStart={event => {
        if (api.shelf) {
          event.preventDefault();
          if (mode === 'move' && !item.hasOriginal) return;
          setMode('copy');
          setError('');
          void api.shelf.drag(item.id, mode).catch(err => setError(err instanceof Error ? err.message : '无法拖出文件，请重试'));
        } else {
          event.dataTransfer.setData(inboxDragType, String(item.id));
          event.dataTransfer.effectAllowed = 'move';
        }
      }}>
        <div className="shelf-thumb">{item.preview ? <img src={item.preview} alt="" draggable={false}/> : <Icon name="file" size={20}/>}</div>
        <div className="shelf-meta"><strong title={item.fileName || item.text || '图片'}>{item.fileName || item.text || '图片'}</strong>
          <small>{mode === 'move' && !item.hasOriginal ? '仅可复制拖出' : item.fileSize != null ? shelfDescription(item.fileSize) : item.preview ? '图片' : '文字'}</small></div>
        {place && <button type="button" className="btn btn-xs btn-ghost" onClick={() => void place(item.id)} title="钉上墙" aria-label="钉上墙"><Icon name="pin" size={12}/></button>}
        <button type="button" className="btn btn-xs btn-ghost shelf-remove" onClick={() => void discard(item.id)} aria-label="从收集箱移除"><Icon name="x" size={12}/></button>
      </li>)}{items.length > limit && <li><button className="btn btn-sm btn-ghost" onClick={() => setLimit(n => n + 20)}>更多文件</button></li>}</ul>}
      <div className="shelf-drop"><Icon name="inbox" size={20}/><span>{busy ? '正在暂存…' : over ? '松开即可暂存' : '拖入图片或文件'}</span></div>
  </aside>;
}
