import {useEffect,useRef,useState} from 'react';
import type {DiskMountList,DiskScan} from '../../contracts/terminal-disk';
import {Dialog} from '../components/ui';
import {Icon} from '../components/icon';
import {api} from '../lib/bridge';
import {bytes} from '../lib/format-bytes';
import './terminal-disk.css';

const message=(error:unknown)=>String(error instanceof Error?error.message:error).replace(/^Error invoking remote method .*?: Error: /,'');
export function TerminalDisk({pane,host,remote,cwd,close}:{pane:string;host:string;remote:boolean;cwd?:string;close:()=>void}) {
  const [mounts,setMounts]=useState<DiskMountList>(),[mountError,setMountError]=useState('');
  const [path,setPath]=useState(cwd ?? ''),[error,setError]=useState('');
  const [result,setResult]=useState<{path:string;data:DiskScan}>();
  const [state,setState]=useState<'idle'|'running'|'stopping'|'cancelled'>('idle');
  const alive=useRef(false),scanning=useRef(false);
  const busy=state==='running' || state==='stopping';
  useEffect(()=>{
    alive.current=true;
    api.terminal!.diskMounts(pane).then(value=>{if(alive.current)setMounts(value);},reason=>{if(alive.current)setMountError(message(reason));});
    if(!remote && !cwd)api.terminal!.workingDirectory(pane).then(value=>{if(alive.current)setPath(old=>old || value || '/');}).catch(()=>{});
    return ()=>{
      alive.current=false;
      if(scanning.current)void api.terminal!.cancelDisk(pane).catch(()=>{});
    };
  },[pane]);
  async function scan(directory:string){
    if(scanning.current)return;
    scanning.current=true;setState('running');setPath(directory);setError('');setResult(undefined);
    try {
      const data=await api.terminal!.scanDisk(pane,directory);
      if(!alive.current)return;
      if(data)setResult({path:directory,data});
      setState(data?'idle':'cancelled');
    }catch(reason){
      if(alive.current){setError(message(reason));setState('idle');}
    }finally{scanning.current=false;}
  }
  function cancel(){
    setState('stopping');
    api.terminal!.cancelDisk(pane).catch(reason=>{if(alive.current){setError(message(reason));setState('running');}});
  }
  return <Dialog wide title="磁盘空间" closeLabel="关闭" onClose={close}>
    <div className="terminal-disk">
      <header><Icon name="server"/><strong>{host}</strong></header>
      <div className="disk-mounts">
        <table aria-label="挂载点"><thead><tr><th>挂载点</th><th>总容量</th><th>可用空间</th></tr></thead>
          <tbody>{mounts?.mounts.map(m=><tr key={m.path}><td><button type="button" disabled={busy} onClick={()=>setPath(m.path)}>{m.path}</button></td>
            <td>{bytes(m.total)}</td><td>{bytes(m.available)}</td></tr>)}</tbody></table>
      </div>
      {mounts?.partial && <p role="status">部分挂载点无法读取。</p>}
      {!mounts && <p role={mountError?'alert':'status'}>{mountError || '正在读取挂载点…'}</p>}
      <form onSubmit={e=>{e.preventDefault();if(!busy)void scan(path);}}>
        <label>扫描目录<input className="input" value={path} disabled={busy} placeholder="/var/log" onChange={e=>setPath(e.target.value)}/></label>
        {busy?<button key="cancel" type="button" className="btn btn-secondary" onClick={cancel} disabled={state==='stopping'}>取消扫描</button>
          :<button key="scan" type="submit" className="btn btn-primary" disabled={!path.startsWith('/')}>扫描</button>}
      </form>
      {busy && <p role="status">{state==='stopping'?'正在取消…':'正在计算目录占用…'}</p>}
      {state==='cancelled' && <p role="status">扫描已取消</p>}
      {error && <p role="alert">{error}</p>}
      {result && <section className="disk-ranking" aria-label="子目录占用">
        <header><strong>{result.path}</strong>
          {result.path!=='/' && <button className="btn btn-ghost btn-sm" type="button" onClick={()=>void scan(result.path.replace(/\/+$/,'').replace(/\/[^/]+$/,'') || '/')}>上一级</button>}</header>
        {result.data.partial && <p role="status">部分内容无法读取，以下为已统计的占用。</p>}
        {result.data.directories.length?<ul>{result.data.directories.map(d=><li key={d.name}>
          <button type="button" onClick={()=>void scan(result.path.replace(/\/+$/,'')+'/'+d.name)}>
            <Icon name="folder" size={14}/><span>{d.name}</span><strong title={d.bytes+' B'}>{bytes(d.bytes)}</strong><Icon name="chevronRight" size={12}/>
          </button></li>)}</ul>:<p>没有可显示的子目录</p>}
      </section>}
    </div>
  </Dialog>;
}
