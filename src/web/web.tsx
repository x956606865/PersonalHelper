import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ClipboardEntry } from '../contracts/shared-clipboard';
import '../renderer/app.css';
import { SharedClipboardTool } from '../renderer/pages/shared-clipboard';
import { Dialog, ToastHost } from '../renderer/components/ui';
import { Icon } from '../renderer/components/icon';
import { webClipboard, remember, request } from './api';
import { WebBoard } from './wall';
import './web.css';

function legacyCopy(text: string) {
  const area = document.createElement('textarea');
  area.value = text;
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.append(area);
  area.select();
  try { return document.execCommand('copy'); } finally { area.remove(); }
}

function WebClipboard() {
  const [fallback,setFallback] = useState<{ text?: string; image?: string }>();
  useEffect(() => () => { if (fallback?.image) URL.revokeObjectURL(fallback.image); },[fallback]);
  async function copy(entry: ClipboardEntry): Promise<void | false> {
    setFallback(undefined);
    const response = request('history/'+entry.id);
    if (entry.kind === 'text') {
      const text = await (await response).text();
      if (navigator.clipboard?.writeText) {
        try { await navigator.clipboard.writeText(text); return; } catch { /* Try copying the selection. */ }
      }
      if (legacyCopy(text)) return;
      setFallback({text});
    } else {
      const blob = response.then(r => r.blob());
      if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
        try { await navigator.clipboard.write([new ClipboardItem({'image/png':blob})]); return; }
        catch { /* The browser can still display the original image for copying. */ }
      }
      setFallback({image: URL.createObjectURL(await blob)});
    }
    return false;
  }
  return <><SharedClipboardTool client={webClipboard} copy={copy} hostLabel="工作台主机"/>
    {fallback && <Dialog title={fallback.image ? '长按或右键图片即可复制' : '选中文字后复制'}
      onClose={() => setFallback(undefined)} footer={<button className="btn btn-secondary" onClick={() => setFallback(undefined)}>关闭</button>}>
      {fallback.image ? <img className="web-copy-image" alt="原始剪贴图片" src={fallback.image} /> :
        <textarea readOnly value={fallback.text} onFocus={e => e.target.select()} autoFocus />}
    </Dialog>}
  </>;
}

function App() {
  const [connected,setConnected] = useState<boolean | null>(null);
  const [code,setCode] = useState(''), [error,setError] = useState(''), [busy,setBusy] = useState(false);
  const [view,setView] = useState<'history'|'wall'>('history');
  useEffect(() => {
    let active = true;
    const expired = () => { setConnected(false); setCode(''); setError('请输入当前工作台的访问码'); };
    window.addEventListener('rei-access-expired',expired);
    request('walls').then(() => { if (active) setConnected(true); }).catch(e => {
      if (active) { setConnected(false); setError(e.message); }
    });
    return () => { active = false; window.removeEventListener('rei-access-expired',expired); };
  },[]);
  return <><header className="web-header"><div className="web-nav"><strong><span className="web-symbol"><Icon name="logo" size={16}/></span>Rei 工作台</strong>
    {connected && <nav aria-label="工具"><button aria-pressed={view === 'history'} onClick={() => setView('history')}>共享剪贴板</button>
      <button aria-pressed={view === 'wall'} onClick={() => setView('wall')}>便利贴墙</button></nav>}</div></header>
    {connected === null ? null : !connected ? <main className="web-login"><form className="card" onSubmit={async e => {
      e.preventDefault(); if (busy) return;
      remember(code.trim().toLowerCase()); setBusy(true);
      try { await request('walls'); setConnected(true); setError(''); }
      catch (e) { setError((e as Error).message); } finally { setBusy(false); }
    }}><h1>连接工作台</h1><label htmlFor="access">访问码</label><input className="input" id="access" autoFocus autoComplete="off" spellCheck={false}
      value={code} required onChange={e => setCode(e.target.value)} /><p className="caption muted">在桌面端「设置 → 局域网网页版」中查看访问码。</p>
      {error && <p role="alert">{error}</p>}<button disabled={busy || !code.trim()} className="btn btn-primary">连接</button></form></main>
    : <main className="web-content">{view === 'history' ? <WebClipboard /> : <WebBoard />}</main>}</>;
}
createRoot(document.getElementById('root')!).render(<ToastHost><App /></ToastHost>);
