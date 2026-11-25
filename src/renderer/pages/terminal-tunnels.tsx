import { useEffect, useState } from 'react';
import { Dialog } from '../components/ui';
import { Icon } from '../components/icon';
import { api } from '../lib/bridge';
import type { ListeningPort } from '../../contracts/listening-port';
import type { SshTunnel, TunnelRequest } from '../../contracts/ssh-tunnel';

const failure=(error:unknown)=>String(error).replace(/^(?:Error: )?Error invoking remote method 'terminal:ssh-tunnels': (?:Error: )?/,'');
function tunnelDestination(address?:string) {
  if(!address || address==='0.0.0.0')return '127.0.0.1';
  if(address==='::')return '::1';
  return address==='*' ? 'localhost' : address;
}

export function TerminalTunnels({pane,host,listener,close}:{pane:string;host:string;listener?:ListeningPort;close:()=>void}) {
  const [items,setItems]=useState<SshTunnel[]>([]);
  const port=listener?.port.toString() ?? '';
  const [local,setLocal]=useState(port),[remote,setRemote]=useState(port);
  const [destination,setDestination]=useState(tunnelDestination(listener?.address));
  const [busy,setBusy]=useState(true),[error,setError]=useState('');
  useEffect(()=>{
    let mounted=true;
    api.terminal!.sshTunnels(pane,{action:'list'}).then(rows=>{if(mounted)setItems(rows);})
      .catch(e=>{if(mounted)setError(failure(e));}).finally(()=>{if(mounted)setBusy(false);});
    const off=api.terminal!.onEvent(e=>{if(e.type==='exit' && e.id===pane)close();});
    return ()=>{mounted=false;off();};
  },[pane]);
  async function act(request:TunnelRequest) {
    if(busy)return;
    setBusy(true);setError('');
    try {setItems(await api.terminal!.sshTunnels(pane,request));}
    catch(e){setError(failure(e));}
    finally {setBusy(false);}
  }
  return <Dialog title="SSH 隧道" closeLabel="关闭" onClose={close}>
    <div className="tunnel-panel">
      <div className="tunnel-host"><Icon name="server" size={16}/><strong>{host}</strong></div>
      <form onSubmit={e=>{e.preventDefault();void act({action:'start',rule:{localPort:Number(local),host:destination.trim(),remotePort:Number(remote)}});}}>
        <label>本机端口<input className="input" type="number" required min={1} max={65535} placeholder="15432" value={local} onChange={e=>setLocal(e.target.value)}/></label>
        <label>远端目标地址<input className="input" required value={destination} onChange={e=>setDestination(e.target.value)}/></label>
        <label>远端端口<input className="input" type="number" required min={1} max={65535} placeholder="5432" value={remote} onChange={e=>setRemote(e.target.value)}/></label>
        <button className="btn btn-primary btn-sm" disabled={busy}>开启转发</button>
      </form>
      {error && <p role="alert" className="docker-error">{error}</p>}
      {items.map(t=><article className="tunnel-row" key={t.localPort}>
        <div><code>127.0.0.1:{t.localPort} → {t.host.includes(':')?'['+t.host+']':t.host}:{t.remotePort}</code><small>{t.running?'监听中':'已停止'}</small></div>
        <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>void act(t.running ? {action:'stop',localPort:t.localPort} : {action:'start',rule:t})}>{t.running?'停止':'启动'}</button>
        {!t.running && <button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>void act({action:'remove',localPort:t.localPort})}>移除</button>}
      </article>)}
      {!busy && !items.length && <p className="muted">当前连接尚无端口转发。</p>}
    </div>
  </Dialog>;
}
