import { useState } from 'react';
import { sshHostSchema, sshLabel, type SshHost } from '../../contracts/ssh';
import { Dialog } from '../components/ui';

const storageKey='reipanel.ssh.hosts';
function savedHosts():SshHost[] {
  try { return sshHostSchema.array().parse(JSON.parse(localStorage.getItem(storageKey) ?? '[]')); }
  catch { return []; }
}
export function SshHostsDialog({connect,close}:{connect:(host:SshHost)=>void;close:()=>void}) {
  const [hosts,setHosts]=useState(savedHosts);
  const [edit,setEdit]=useState<number | undefined>(hosts.length ? undefined : -1);
  const [target,setTarget]=useState(''), [port,setPort]=useState(''), [config,setConfig]=useState('');
  const [error,setError]=useState('');
  function begin(index:number) {
    setTarget(hosts[index]?.target ?? ''); setPort(String(hosts[index]?.port ?? '')); setConfig(hosts[index]?.config ?? '');
    setEdit(index); setError('');
  }
  function persist(next:SshHost[]) { localStorage.setItem(storageKey,JSON.stringify(next)); setHosts(next); setEdit(undefined); }
  function save() {
    const result=sshHostSchema.safeParse({target,port:port ? Number(port) : undefined,config:config.trim() || undefined});
    if (!result.success) { setError('请检查 SSH 地址、端口和配置文件的绝对路径。'); return; }
    const next=hosts.slice(); next[edit===-1 ? hosts.length : edit!]=result.data;
    persist(next);
  }
  return <Dialog title="SSH 主机" onClose={close} footer={edit===undefined ?
    <button className="btn btn-primary" onClick={() => begin(-1)}>添加主机</button> : <>
    <button className="btn btn-secondary" onClick={() => hosts.length ? setEdit(undefined) : close()}>取消</button>
    <button className="btn btn-primary" disabled={!target.trim()} onClick={save}>保存主机</button></>}>
    {edit===undefined ? <div className="ssh-host-list">{hosts.map((host,index) => <div key={index}>
      <strong>{sshLabel(host)}</strong><button className="btn btn-ghost" onClick={() => begin(index)}>编辑</button>
      <button className="btn btn-secondary" onClick={() => connect(host)}>连接</button>
    </div>)}</div> : <div className="ssh-host-fields">
      <label>主机地址或 SSH 别名<input autoFocus className="input" value={target} placeholder="dev 或 user@host" onChange={e=>setTarget(e.target.value)}/></label>
      <label>端口<input className="input" type="number" placeholder="使用 SSH 配置" value={port} onChange={e=>setPort(e.target.value)}/></label>
      <label>SSH 配置文件<input className="input" placeholder="默认使用 ~/.ssh/config" value={config} onChange={e=>setConfig(e.target.value)}/></label>
      {edit>=0 && <button className="btn btn-ghost" onClick={() => persist(hosts.filter((_,i)=>i!==edit))}>从列表移除</button>}
      {error && <p role="alert">{error}</p>}
    </div>}
  </Dialog>;
}
