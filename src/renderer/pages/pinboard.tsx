import { useCallback, useEffect, useState } from 'react';
import type { WallPin } from '../../contracts/pinboard';
import { Icon } from '../components/icon';
import { Dialog, Spinner, useToast } from '../components/ui';
import { api } from '../lib/bridge';
import './pinboard.css';

export function PinboardPage() {
  const toast = useToast();
  const [pins, setPins] = useState<WallPin[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [removing, setRemoving] = useState<WallPin | null>(null);
  const [saving, setSaving] = useState(false);
  const load = useCallback(async () => {
    setFailed(false);
    try { setPins(await api.pinboard.list()); setLoaded(true); }
    catch { setFailed(true); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const paste = useCallback(async () => {
    try {
      const pin = await api.pinboard.paste();
      if (pin) setPins(previous => [pin, ...previous]);
      else toast('info', '剪贴板里没有可钉上的文字或图片');
    } catch { toast('error', '粘贴失败，请再试一次'); }
  }, [toast]);

  useEffect(() => {
    if (!loaded) return;
    const onPaste = (event: ClipboardEvent) => {
      if (document.querySelector('.dialog-backdrop:not(.leaving) [role="dialog"]') || (event.target instanceof Element && event.target.closest('textarea,input,[contenteditable="true"]'))) return;
      event.preventDefault();
      void paste();
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [loaded, paste]);

  async function save() {
    if (!draft?.trim() || saving) return;
    setSaving(true);
    try {
      const pin = await api.pinboard.addText(draft);
      setPins(previous => [pin, ...previous]);
      setDraft(null);
    } catch { toast('error', '便利贴保存失败，请再试一次'); }
    finally { setSaving(false); }
  }

  async function remove() {
    if (!removing) return;
    try {
      await api.pinboard.remove(removing.id);
      setPins(previous => previous.filter(pin => pin.id !== removing.id));
      setRemoving(null);
    } catch { toast('error', '便利贴移除失败，请再试一次'); }
  }

  async function copy(pin: WallPin) {
    try { await api.pinboard.copy(pin.id); toast('success', pin.preview ? '图片已复制' : '文字已复制'); }
    catch { toast('error', '复制失败，请再试一次'); }
  }

  return <main className="page pin-wall"><div className="page-inner">
    <header className="page-head"><h1 className="page-title">便利贴墙</h1>
      <div className="head-actions">
        <button className="btn btn-secondary" disabled={!loaded} onClick={() => setDraft('')}><Icon name="pencil" />写便利贴</button>
        <button className="btn btn-primary" disabled={!loaded} onClick={paste}><Icon name="pin" />钉上剪贴板</button>
      </div>
    </header>
    <section className="pin-surface" aria-label="已钉上的便利贴">
      {failed ? <div className="wall-empty">读取便利贴失败<button className="btn btn-secondary" onClick={load}>重新读取</button></div>
        : !loaded ? <Spinner /> : !pins.length ? <div className="wall-empty"><Icon name="pin" size={40} /><p>写下第一张便利贴，或按 ⌘V 钉上文字和图片。</p></div> :
        <div className="pin-grid">{pins.map(pin => <article key={pin.id} className={'wall-note tint-' + (pin.id % 3)}>
          <span className="wall-tape" aria-hidden="true" />
          {pin.preview ? <img className="wall-image" src={pin.preview} alt="钉上的图片" /> : <p className="wall-text">{pin.text}</p>}
          <footer><time dateTime={new Date(pin.created).toISOString()}>{new Date(pin.created).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })}</time>
            <button className="btn btn-xs btn-ghost" onClick={() => copy(pin)}><Icon name="copy" size={14} />复制</button>
            <button className="btn btn-xs btn-icon btn-ghost" title="移除便利贴" aria-label="移除便利贴" onClick={() => setRemoving(pin)}><Icon name="trash" size={14} /></button>
          </footer>
        </article>)}</div>}
    </section>
  </div>
    {draft !== null && <Dialog title="写便利贴" onClose={() => { if (!saving) setDraft(null); }} footer={<>
      <button className="btn btn-secondary" disabled={saving} onClick={() => setDraft(null)}>取消</button>
      <button className="btn btn-primary" disabled={!draft.trim() || saving} onClick={save}>钉上</button>
    </>}><textarea className="textarea" aria-label="便利贴内容" placeholder="写点什么…" value={draft} disabled={saving} onChange={e => setDraft(e.target.value)} /></Dialog>}
    {removing && <Dialog title="移除这张便利贴？" onClose={() => setRemoving(null)} footer={<>
      <button className="btn btn-secondary" onClick={() => setRemoving(null)}>取消</button>
      <button className="btn btn-danger" onClick={remove}>移除</button>
    </>} />}
  </main>;
}
