import {useEffect,useState} from 'react';
import type {ListeningPort} from '../../contracts/listening-port';
import {Dialog} from '../components/ui';
import {Icon} from '../components/icon';
import {api} from '../lib/bridge';
import './terminal-listening-ports.css';

export function TerminalListeningPorts({pane,host,forward,close}:{pane:string;host:string;forward?:(row:ListeningPort)=>void;close:()=>void}) {
  const [rows,setRows]=useState<ListeningPort[]>(),[error,setError]=useState('');
  const [query,setQuery]=useState(''),[revision,setRevision]=useState(0);
  useEffect(()=>{
    let current=true;
    setRows(undefined);setError('');
    api.terminal!.listListeningPorts(pane).then(data=>{if(current)setRows(data);},reason=>{
      if(current)setError(String(reason instanceof Error ? reason.message : reason).replace(/^Error invoking remote method .*?: Error: /,''));
    });
    return ()=>{current=false;};
  },[pane,revision]);
  const needle=query.trim().toLowerCase();
  const matches=rows?.filter(row=>[row.address,row.port,row.process,row.pid].some(value=>String(value ?? '').toLowerCase().includes(needle)));
  return <Dialog wide title="监听端口" closeLabel="关闭" onClose={close}>
    <section className="terminal-listeners">
      <header><Icon name="server"/><strong>{host}</strong>
        <button type="button" className="btn btn-ghost btn-icon" aria-label="刷新监听端口" title="刷新监听端口" disabled={!rows && !error}
          onClick={()=>setRevision(n=>n+1)}><Icon name="refresh"/></button></header>
      <input className="input" type="search" aria-label="筛选监听端口" placeholder="搜索端口、地址、进程名或 PID" value={query} onChange={e=>setQuery(e.target.value)}/>
      {error?<p role="alert">{error}</p>:matches?.length?<div className="terminal-listener-table">
        <table aria-label="TCP 监听端口"><thead><tr><th>端口</th><th>监听地址</th><th>进程</th><th>PID</th>{forward && <th>操作</th>}</tr></thead>
        <tbody>{matches.map(row=><tr key={JSON.stringify([row.address,row.port,row.pid])}>
          <td>{row.port}</td><td>{row.address}</td><td>{row.process ?? '不可见'}</td><td>{row.pid ?? '—'}</td>
          {forward && <td><button type="button" className="btn btn-secondary btn-sm" onClick={()=>forward(row)}>转发到本机</button></td>}
        </tr>)}</tbody></table>
      </div>:<p role="status">{!rows?'正在读取监听端口…':!rows.length?'没有可见的 TCP 监听端口':'没有匹配的监听端口'}</p>}
    </section>
  </Dialog>;
}
