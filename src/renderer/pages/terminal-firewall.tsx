import {useEffect,useRef,useState} from 'react';
import {firewallRequestSchema,type FirewallChange,type FirewallRequest,type FirewallSnapshot} from '../../contracts/terminal-firewall';
import {Icon} from '../components/icon';
import {Dialog} from '../components/ui';
import {api} from '../lib/bridge';
import './terminal-firewall.css';

const sourceLabel=(source:string)=>source==='any'?'所有来源（已启用的 IP 协议族）':source;

export function TerminalFirewall({pane,host,close}:{pane:string;host:string;close:()=>void}) {
  const [view,setView]=useState<FirewallSnapshot>();
  const [editing,setEditing]=useState(false);
  const [port,setPort]=useState(''), [protocol,setProtocol]=useState<'tcp'|'udp'>('tcp'), [source,setSource]=useState('');
  const [pending,setPending]=useState<FirewallChange>();
  const [auth,setAuth]=useState<FirewallRequest>();
  const password=useRef<HTMLInputElement>(null);
  const [busy,setBusy]=useState(false), [error,setError]=useState(''), [message,setMessage]=useState('');
  const lock=useRef(false);
  async function request(operation:FirewallRequest,secret?:string) {
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');setMessage('');
    try {
      const next=await api.terminal!.firewallRequest(pane,operation,secret);
      if(next==='password' || next==='retryPassword'){
        setAuth(operation);
        if(next==='retryPassword'){setError('sudo 密码错误，请重新输入。');password.current?.focus();}
        return;
      }
      setView(next);setAuth(undefined);setPending(undefined);
      if(operation.action!=='status'){
        setEditing(false);setPort('');setSource('');
        setMessage(operation.action==='allow'?'已执行放行并重新读取规则':'已执行撤销并重新读取规则');
      }
    } catch(reason) {
      setError(String(reason).replace(/^(?:Error: )?Error invoking remote method '[^']+': (?:Error: )?/,''));
      setPending(undefined);setAuth(undefined);
    } finally {lock.current=false;setBusy(false);}
  }
  useEffect(()=>{void request({action:'status'});},[pane]);
  function cancel() {
    setPending(undefined);setAuth(undefined);setError('');setEditing(false);
  }
  function preview() {
    const result=firewallRequestSchema.safeParse({action:'allow',port:Number(port),protocol,source:source.trim() || 'any'});
    if(!result.success || result.data.action==='status'){setError('请输入有效端口和来源 IP 或 CIDR。');return;}
    setPending(result.data);setMessage('');setError('');
  }
  const review=pending || (auth && auth.action!=='status'?auth:undefined);
  return <Dialog wide title="防火墙" closeLabel="关闭" onClose={()=>{if(!busy)close();}} onDismiss={()=>{if(!busy && (review || auth || editing))cancel();else if(!busy)close();}}>
    <div className="firewall-panel" aria-busy={busy}>
      <header className="firewall-host"><Icon name="server"/><strong>{host}</strong>
        {view && view.backend!=='none' && <code>{view.backend}</code>}
        <button className="btn btn-sm btn-icon btn-ghost" title="刷新规则" aria-label="刷新规则" disabled={busy || !!review || !!auth} onClick={()=>void request({action:'status'})}><Icon name="refresh" size={14}/></button>
      </header>
      {view && !review && !auth && <>
        {view.backend==='none' && <p>{view.installed.length?'已检测的工具未报告生效规则':'未检测到支持的防火墙工具'}</p>}
        {view.installed.length>0 && <div className="firewall-meta">已安装 {view.installed.join(' · ')}</div>}
        {view.backend==='UFW' && <>
          <div className="firewall-heading"><h3>UFW 规则</h3>
            {view.editable && !editing && <button className="btn btn-secondary btn-sm" onClick={()=>{setEditing(true);setMessage('');}}><Icon name="plus" size={14}/>放行端口</button>}
          </div>
          {view.policy && <div className="firewall-meta">默认策略 <code>{view.policy}</code></div>}
          {view.rows.length>0 ? <div className="firewall-rules"><table><thead><tr><th>目标 / 协议</th><th>动作</th><th>来源</th><th aria-label="操作"/></tr></thead><tbody>
            {view.rows.map((row,i)=><tr key={i}><td>{row.destination}</td><td>{row.action}</td><td>{row.source}</td><td>{row.remove && <button className="btn btn-ghost btn-sm" onClick={()=>{setPending(row.remove);setEditing(false);setError('');setMessage('');}}>撤销</button>}</td></tr>)}
          </tbody></table></div> : <p>没有 UFW 用户规则</p>}
        </>}
        {view.details && <><h3>{view.backend==='nftables'?'nftables 生效规则':'firewalld 运行时配置'}</h3><pre className="firewall-output">{view.details}</pre></>}
        {editing && <form className="firewall-form" onSubmit={e=>{e.preventDefault();preview();}}>
          <div className="firewall-fields"><label>端口<input autoFocus className="input" type="number" required min="1" max="65535" value={port} onChange={e=>setPort(e.target.value)}/></label>
            <label>协议<select aria-label="协议" className="input" value={protocol} onChange={e=>setProtocol(e.target.value as 'tcp'|'udp')}><option value="tcp">TCP</option><option value="udp">UDP</option></select></label>
            <label>来源地址<input className="input" placeholder="所有来源，或 IP / CIDR" value={source} onChange={e=>setSource(e.target.value)}/></label></div>
          <div className="firewall-actions"><button type="button" className="btn btn-ghost" onClick={cancel}>取消</button><button className="btn btn-primary" type="submit">核对规则</button></div>
        </form>}
      </>}
      {review && <section className="firewall-review"><h3>{review.action==='allow'?'放行入站流量':'撤销入站放行规则'}</h3>
        <dl><dt>SSH 主机</dt><dd>{host}</dd><dt>目标端口</dt><dd>{review.port} / {review.protocol.toUpperCase()}</dd><dt>来源</dt><dd>{sourceLabel(review.source)}</dd></dl>
        {!auth && <div className="firewall-actions"><button autoFocus className="btn btn-secondary" disabled={busy} onClick={cancel}>取消</button><button className="btn btn-primary" disabled={busy} onClick={()=>void request(review)}>{review.action==='allow'?'确认放行':'确认撤销'}</button></div>}
      </section>}
      {auth && <form className="firewall-form" onSubmit={e=>{e.preventDefault();const field=password.current;if(field){const value=field.value;field.value='';void request(auth,value);}}}>
        <label>远端 sudo 密码<input autoFocus ref={password} required className="input" type="password" autoComplete="off"/></label>
        <div className="firewall-actions"><button type="button" className="btn btn-secondary" disabled={busy} onClick={cancel}>取消</button><button type="submit" className="btn btn-primary" disabled={busy}>{auth.action==='status'?'读取规则':'授权执行'}</button></div>
      </form>}
      {busy && <p role="status">正在读取主机响应…</p>}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert" className="firewall-error">{error}</p>}
    </div>
  </Dialog>;
}
