import {useEffect,useState} from 'react';
import type {Pm2Process,Pm2View} from '../../contracts/terminal-pm2';
import {api} from '../lib/bridge';
import {Icon} from '../components/icon';
import './terminal-pm2.css';

const states:Record<string,string>={online:'运行中',stopped:'已停止',errored:'出错',launching:'启动中',stopping:'停止中','waiting restart':'等待重启'};

export function TerminalPm2({pane,host,home,close,install}:{pane:string;host:string;home?:string;close:()=>void;install?:()=>void}) {
  const [selected,setSelected]=useState<Pm2Process>(),[view,setView]=useState<Pm2View>(),[error,setError]=useState('');
  const [refresh,setRefresh]=useState(0);
  useEffect(()=>{
    let active=true,timer:number;
    async function read() {
      try {
        const result=await api.terminal!.readPm2(pane,home,selected?.id);
        if(active) {setView(result);setError('');}
      } catch(e) {
        if(active){setView(undefined);setError(String(e).replace(/^Error: Error invoking remote method '[^']+': Error: /,''));}
      }
      if(active)timer=window.setTimeout(read,5000);
    }
    void read();
    return ()=>{active=false;window.clearTimeout(timer);};
  },[pane,home,selected,refresh]);
  function select(process?:Pm2Process) {setView(undefined);setError('');setSelected(process);}
  return <section className="terminal-pm2" aria-label="PM2 进程面板">
    <header>{selected && <button className="terminal-icon" aria-label="返回进程列表" onClick={()=>select()}><Icon name="arrowLeft" size={14}/></button>}
      <strong>{selected ? selected.name+' · 日志' : 'PM2 进程'}</strong><span title={home}>{host}</span>
      <button className="terminal-icon pm2-refresh" aria-label="刷新 PM2" onClick={()=>setRefresh(n=>n+1)}><Icon name="refresh" size={14}/></button>
      <button className="terminal-icon" aria-label="关闭 PM2 面板" onClick={close}><Icon name="x" size={14}/></button></header>
    <div className="pm2-content">
      {error ? <p role="alert">{error}</p> : !view ? <p role="status">正在读取…</p> : view.kind==='missing' ?
        <p>当前环境未安装 PM2。{install && <button className="btn btn-secondary btn-sm" onClick={install}>打开软件列表</button>}</p> :
        view.kind==='inactive' ? <p>PM2 守护进程未运行。</p> :
        view.kind==='logs' ? <pre aria-label="进程日志">{view.output || '暂无日志'}</pre> :
        view.kind==='list' && (view.processes.length ? <table><thead><tr><th>进程</th><th>状态</th><th>重启次数</th><th>CPU</th><th>内存</th></tr></thead>
          <tbody>{view.processes.map(proc=><tr key={proc.id} onClick={()=>select(proc)}>
            <td><button onClick={e=>{e.stopPropagation();select(proc);}} aria-label={'查看 '+proc.name+' 日志'}>{proc.name}</button><small>#{proc.id}</small></td>
            <td><i data-online={proc.status==='online'}/>{states[proc.status] ?? proc.status}</td><td>{proc.restarts}</td><td>{proc.cpu}%</td>
            <td>{(proc.memory/1048576).toLocaleString('zh-CN',{maximumFractionDigits:1})} MiB</td>
          </tr>)}</tbody></table> : <p>没有托管的进程。</p>)}
    </div>
  </section>;
}
