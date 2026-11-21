import { useEffect, useState } from 'react';
import { ClipboardHistory } from '../components/clipboard-history';
import type { ClipboardEntry, ClipboardState, SendResult, SharedClipboardClient } from '../../contracts/shared-clipboard';
import { Dialog, useToast } from '../components/ui';
import { Icon } from '../components/icon';
import './shared-clipboard.css';

function message(error: unknown) {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '操作未完成，请重试';
}
function receipt(result: SendResult) {
  return result.total ? `已送达 ${result.delivered} / ${result.total} 台设备` : '没有在线设备';
}
export function SharedClipboardTool({ client, copy, hostLabel = '本机' }: {
  client: Omit<SharedClipboardClient, 'restore'>;
  copy: (entry: ClipboardEntry) => Promise<void | false>;
  hostLabel?: string;
}) {
  const [state,setState] = useState<ClipboardState>();
  const [retry,setRetry] = useState(0);
  const [error,setError] = useState('');
  const [sending,setSending] = useState(false);
  const [setting,setSetting] = useState(false);
  const [clearing,setClearing] = useState(false);
  const toast = useToast();

  useEffect(() => {
    let active = true, version = 0;
    async function load() {
      const request = ++version;
      try {
        const state = await client.state();
        if (active && request === version) { setState(state); setError(''); }
      } catch (e) { if (active && request === version) setError(message(e)); }
    }
    const unsubscribe = client.subscribe(load);
    void load();
    return () => { active = false; unsubscribe(); };
  },[client,retry]);

  async function send() {
    setSending(true);
    try {
      const result = await client.send();
      toast(result.total && result.delivered === result.total ? 'success' : 'info',receipt(result));
    } catch (e) { toast('error',message(e)); } finally { setSending(false); }
  }
  return <div className="clipboard-tool stack-16">
    <section className="card tool-card">
      <div className="card-head"><h2 className="card-title">共享剪贴板</h2>
        <button className="btn btn-primary" disabled={!state || sending} onClick={send}>
          <Icon name="refresh" size={14} />{sending ? '正在发送…' : '立即同步'}</button></div>
      <div className="clipboard-controls">
        <span className="clipboard-devices" title={state?.peers.join('、')}><i data-online={Boolean(state?.peers.length)} />
          {state ? `${state.peers.length} 台设备在线` : '正在读取…'}</span>
        <label className="clipboard-switch"><input role="switch" type="checkbox" checked={state?.auto ?? false} disabled={!state || setting}
          onChange={async e => { setSetting(true); try { await client.setAuto(e.target.checked); }
            catch (e) { toast('error',message(e)); } finally { setSetting(false); } }} />自动同步</label>
      </div>
      <p className="caption muted">立即同步会发送{hostLabel}当前的剪贴板。开启自动同步后，{hostLabel}新复制的文字和图片会发给在线设备。</p>
      {state?.lastSend && <div className="caption muted" role="status">上次发送 · {receipt(state.lastSend)}</div>}
      {state?.networkError && <p role="status" className="caption danger-text">{state.networkError}</p>}
      {state?.clipboardError && <p role="status" className="caption danger-text">{state.clipboardError}</p>}
      {error && <p role="alert">{error} <button className="btn btn-xs" onClick={() => setRetry(n => n+1)}>重试</button></p>}
    </section>
    <ClipboardHistory localLabel={hostLabel} list={client.list} subscribe={client.subscribe} clear={() => setClearing(true)}
      copy={async entry => {
        try { if (await copy(entry) !== false) toast('success','已复制到此设备'); } catch (e) { toast('error',message(e)); }
      }} remove={async id => {
        try { await client.remove(id); } catch (e) { toast('error',message(e)); }
      }} />
    {clearing && <Dialog title={'清空' + hostLabel + '剪贴历史？'} onClose={() => setClearing(false)} footer={<>
      <button className="btn btn-secondary" onClick={() => setClearing(false)}>取消</button>
      <button className="btn btn-danger" onClick={async () => { try { await client.clear(); setClearing(false); }
        catch (e) { toast('error',message(e)); } }}>清空</button></>} />}
  </div>;
}
