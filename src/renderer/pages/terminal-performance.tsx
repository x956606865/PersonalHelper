import { useEffect, useState } from 'react';
import { defaultRefreshSeconds, refreshSeconds, type Capacity, type ProcessSample, type SystemSample } from '../../contracts/terminal-performance';
import { api } from '../lib/bridge';
import { Icon } from '../components/icon';

const intervalKey = 'reipanel.terminal.performanceSeconds';
function readSeconds() {
  return refreshSeconds.find(value => value === Number(localStorage.getItem(intervalKey))) ?? defaultRefreshSeconds;
}
function bytes(value: number) {
  const units = ['B','KiB','MiB','GiB','TiB'];
  let index=0;
  while (value>=1024 && index<units.length-1) { value/=1024; index++; }
  return value.toLocaleString('zh-CN',{maximumFractionDigits:index && value<100 ? 1 : 0})+' '+units[index];
}
function Gauge({label,percent,capacity,hint,toggle,expanded}:{label:string;percent:number|null;capacity?:Capacity|null;hint?:string;toggle?:()=>void;expanded?:boolean}) {
  const Tag=toggle ? 'button' : 'div';
  return <Tag className="performance-metric" title={hint} onClick={toggle} aria-expanded={expanded} aria-label={toggle ? label+'进程排行' : undefined}>
    <div><span>{label}{toggle && <Icon name={expanded?'chevronUp':'chevronDown'} size={12}/>}</span><strong>{percent===null?'—':Math.round(percent)+'%'}</strong></div>
    <div className="performance-track" aria-hidden="true"><i style={{width:(percent ?? 0)+'%'}}/></div>
    {capacity && <small>{bytes(capacity.used)} / {bytes(capacity.total)}</small>}
  </Tag>;
}
function percent(capacity?:Capacity|null) {
  return capacity?.total ? 100 * capacity.used / capacity.total : null;
}

export function TerminalPerformance({remotePane,host,available,visible,sort,setSort}:{
  sort?:'cpu'|'memory';setSort:(sort?:'cpu'|'memory')=>void;
  remotePane?:string;host?:string;available:boolean;visible:boolean;
}) {
  const [processes,setProcesses]=useState<ProcessSample>();
  const [processError,setProcessError]=useState(false);
  const [seconds,setSeconds]=useState(readSeconds);
  const [shown,setShown]=useState(!document.hidden);
  const [sample,setSample]=useState<SystemSample>();
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    const visibility=()=>setShown(!document.hidden);
    const storage=(e:StorageEvent)=>{ if (e.key===intervalKey || e.key===null) setSeconds(readSeconds()); };
    document.addEventListener('visibilitychange',visibility);
    window.addEventListener('storage',storage);
    return ()=>{
      document.removeEventListener('visibilitychange',visibility);
      window.removeEventListener('storage',storage);
    };
  },[]);
  useEffect(()=>{
    if (!visible || !shown || !available) return;
    let stopped=false, timer:number;
    const poll=async()=>{
      let delay=seconds*1000;
      try {
        const result=await api.terminal!.performanceSample(seconds,remotePane);
        if (stopped) return;
        setSample(result);setFailed(false);
        delay=Math.max(50,result.sampledAt + (result.warming ? 1000 : delay) - Date.now());
      } catch {
        if (stopped) return;
        setFailed(true);setSample(undefined);
      }
      timer=window.setTimeout(poll,delay);
    };
    void poll();
    return ()=>{stopped=true;window.clearTimeout(timer);};
  },[seconds,remotePane,visible,shown,available]);
  const expanded=!!sort;
  useEffect(()=>{
    if (!expanded || !visible || !shown || !available) return;
    let stopped=false,timer:number;
    const poll=async()=>{
      let delay=seconds*1000;
      try {
        const result=await api.terminal!.processSample(seconds,remotePane);
        if (stopped) return;
        setProcesses(result);setProcessError(false);
        delay=Math.max(50,result.sampledAt+(result.warming?1000:delay)-Date.now());
      } catch {
        if (stopped) return;
        setProcessError(true);setProcesses(undefined);
      }
      timer=window.setTimeout(poll,delay);
    };
    void poll();
    return ()=>{stopped=true;window.clearTimeout(timer);};
  },[expanded,visible,shown,available,seconds,remotePane]);
  const data=available ? sample : undefined;
  return <section className="terminal-performance" aria-label="系统性能" data-sampled-at={data?.sampledAt}>
    <div className="performance-source">
      <strong title={host}>{host ?? '本机 Mac'}</strong>
      <label><Icon name="refresh" size={12}/><select className="compact-select" aria-label="性能刷新间隔" value={seconds} onChange={e=>{
        localStorage.setItem(intervalKey,e.target.value);setSeconds(readSeconds());
      }}>{refreshSeconds.map(n=><option key={n} value={n}>{n} 秒</option>)}</select></label>
    </div>
    <Gauge label="CPU" toggle={()=>setSort(sort==='cpu'?undefined:'cpu')} expanded={sort==='cpu'} percent={data?.cpu ?? null} hint="所有核心的平均使用率"/>
    <Gauge label="内存" toggle={()=>setSort(sort==='memory'?undefined:'memory')} expanded={sort==='memory'} percent={percent(data?.memory)} capacity={data?.memory} hint="扣除可用内存的估算值，Mac 扣除空闲内存和文件缓存"/>
    <Gauge label="磁盘" percent={percent(data?.disk)} capacity={data?.disk} hint="Mac 启动磁盘或 Linux 根文件系统的空间占用"/>
    <div className="performance-network"><span>网络速率</span><div>
      <span title="下载"><Icon name="download" size={12}/>{data?.network ? bytes(data.network.down)+'/s':'—'}</span>
      <span title="上传"><Icon name="upload" size={12}/>{data?.network ? bytes(data.network.up)+'/s':'—'}</span>
    </div></div>
    {sort && available && <div className="performance-processes">
      {processes ? <table aria-label="进程排行"><thead><tr><th>进程</th><th>PID</th><th title="单个逻辑核心满载为 100%" aria-sort={sort==='cpu'?'descending':undefined}>CPU</th><th aria-sort={sort==='memory'?'descending':undefined}>内存</th></tr></thead>
        <tbody>{processes[sort].map(row=><tr key={row.pid}><td>{row.name}</td><td>{row.pid}</td><td>{row.cpu===null?'—':row.cpu.toFixed(1)+'%'}</td><td>{bytes(row.memory)}</td></tr>)}</tbody></table>
        : <small role="status">{processError?'无法读取进程':'正在读取进程…'}</small>}
    </div>}
    {(!available || failed) && <small role="status">{available?'暂时无法读取系统指标':'SSH 未连接'}</small>}
  </section>;
}
