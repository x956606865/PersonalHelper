import { useEffect, useState, type FormEvent } from 'react';
import { sshEndpoint, sshHostSchema, sshLabel, type SshHost,type SshFileKind } from '../../contracts/ssh';
import { Icon } from '../components/icon';
import { Dialog } from '../components/ui';
import { useLive } from '../lib/live';
import { listAllProjects } from '../lib/projects';
import { api } from '../lib/bridge';

const storageKey = 'reipanel.ssh.hosts';
const hostsChanged = 'rei:ssh-hosts-changed';
export function subscribeSavedHosts(listener: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === storageKey || event.key === null) listener();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener(hostsChanged, listener);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(hostsChanged, listener);
  };
}
const methods = {password:'账号密码',key:'密钥 / 证书',config:'SSH 配置'} as const;
type Method = keyof typeof methods;
export function savedHosts():SshHost[] {
  try {
    const rows:unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    if (Array.isArray(rows)) return rows.flatMap(row => {
      const parsed = sshHostSchema.safeParse(row);
      return parsed.success ? [parsed.data] : [];
    });
  } catch { /* Older profiles may have an incomplete local storage entry. */ }
  return [];
}
export const actionHostKey=(host:SshHost)=>host.id ?? sshEndpoint(host);
export function findActionHost(key:string,hosts=savedHosts()) {
  return hosts.find(host=>actionHostKey(host)===key) ?? hosts.find(host=>sshEndpoint(host)===key);
}
function initialForm(host?:SshHost,hosts:SshHost[]=[]) {
  const [first='',second] = (host?.target ?? '').split('@');
  const method:Method = host?.auth?.method ?? (host ? 'config' : 'password');
  const key = host?.auth?.method === 'key' ? host.auth : undefined;
  return {jumpIndex:host?.jump?String(hosts.findIndex(h=>h.id===host.jump?.id)):'',name:host?.name ?? '',address:second ?? first,user:second ? first : '',port:host?.port?.toString() ?? '',
    method,password:'',projectId:host?.projectId ?? '',environment:host?.environment ?? '',
    identity:key?.identity ?? '',certificate:key?.certificate ?? '',config:host?.config ?? ''};
}
function FileField({kind,label,value,change,optional}:{kind:SshFileKind;label:string;value:string;change:(path:string)=>void;optional?:boolean}) {
  const [error,setError] = useState('');
  return <label className="ssh-field">{label}<span className="ssh-file">
    <input className="input" aria-label={label} placeholder={optional ? '可选' : '选择文件或输入绝对路径'} value={value} onChange={e=>change(e.target.value)}/>
    <button className="btn btn-secondary btn-sm" type="button" aria-label={'选择'+label} onClick={async () => {
      try { const selected=await api.terminal!.chooseSshFile(kind); if (selected) change(selected); setError(''); }
      catch { setError('无法打开文件选择器。'); }
    }}><Icon name="folder" size={14}/>选择</button>
  </span>{error && <span role="alert">{error}</span>}</label>;
}
export function SshHostsDialog({connect,close}:{connect:(host:SshHost)=>void;close:()=>void}) {
  const projects=useLive(listAllProjects,[listener=>api.projects.subscribe(listener)],[]);
  const [environmentFilter,setEnvironmentFilter]=useState('');
  const [hosts,setHosts]=useState(savedHosts);
  const [edit,setEdit]=useState<number>();
  const [removing,setRemoving]=useState<number>();
  const [form,setForm]=useState(()=>initialForm());
  const [query,setQuery]=useState(''), [error,setError]=useState(''), [busy,setBusy]=useState(false);
  const previous = edit === undefined ? undefined : hosts[edit];
  const oldCredential = previous?.auth?.method === 'password' ? previous.auth.credential : undefined;
  const update = (field:keyof typeof form,value:string) => setForm(current=>({...current,[field]:value}));
  useEffect(() => {
    const refresh=(event:StorageEvent)=>{ if (event.key===storageKey && edit===undefined) { setHosts(savedHosts()); setRemoving(undefined); } };
    window.addEventListener('storage',refresh); return () => window.removeEventListener('storage',refresh);
  },[edit]);
  function begin(index:number) {
    setForm(initialForm(hosts[index],hosts)); setEdit(index); setRemoving(undefined); setError('');
  }
  function persist(next:SshHost[]) {
    if (JSON.stringify(savedHosts())!==JSON.stringify(hosts)) throw new Error('连接列表已在其他窗口更新，请返回列表后重试。');
    localStorage.setItem(storageKey,JSON.stringify(next));
    window.dispatchEvent(new Event(hostsChanged));
    setHosts(next); setEdit(undefined); setRemoving(undefined); setForm(initialForm()); setQuery(''); setEnvironmentFilter('');
  }
  async function save(event:FormEvent) {
    event.preventDefault();
    if (busy || edit===undefined) return;
    setBusy(true); setError('');
    let created:string | undefined;
    try {
      const address = form.address.trim(), user = form.user.trim();
      if (form.method==='password' && !user) throw new Error('请输入登录账号。');
      if (form.method==='key' && !form.identity.trim()) throw new Error('请选择 SSH 私钥。');
      const next=hosts.slice();
      const jumpIndex=form.jumpIndex==='' ? -1 : Number(form.jumpIndex);
      let jump=next[jumpIndex];
      if(form.jumpIndex!=='' && (!jump || jump.jump || jumpIndex===edit))throw new Error('请选择有效的单跳主机。');
      if(jump && !jump.id){jump={...jump,id:crypto.randomUUID()};next[jumpIndex]=jump;}
      const result=sshHostSchema.safeParse({id:previous?.id ?? crypto.randomUUID(),jump,name:form.name.trim() || undefined,target:user ? user+'@'+address : address,
        projectId:form.projectId || undefined,environment:form.environment.trim() || undefined,
        port:form.port ? Number(form.port) : undefined,config:form.config.trim() || undefined,
        auth:form.method==='key' ? {method:'key',identity:form.identity.trim(),certificate:form.certificate.trim() || undefined} : undefined});
      if (!result.success) throw new Error('请检查主机地址、端口（1–65535）和文件的绝对路径。');
      const host=form.method==='key'?await api.terminal!.storeSshKeys(result.data):result.data;
      if (form.method==='password') {
        let credential = previous && sshEndpoint(previous)===sshEndpoint(host) ? oldCredential : undefined;
        if (credential) host.auth={method:'password',credential};
        if (form.password) {
          const saved=await api.terminal!.saveSshPassword(host,form.password);
          if (saved!==credential) created=saved;
          credential=saved;
        }
        if (!credential) throw new Error('请输入此主机的登录密码。');
        host.auth={method:'password',credential};
      }
      if(previous?.id){
        for(const [i,item] of next.entries())if(item.jump?.id===previous.id){
          if(host.jump)throw new Error('被其他连接使用的跳板机必须直连。');
          next[i]={...item,jump:{...host,jump:undefined}};
        }
      }
      next[edit<0 ? hosts.length : edit]=host;
      persist(next); created=undefined;
      if (oldCredential && !(host.auth?.method==='password' && host.auth.credential===oldCredential)) await api.terminal!.forgetSshPassword(oldCredential);
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败。');
      if (created) await api.terminal!.forgetSshPassword(created);
    } finally { setBusy(false); }
  }
  async function remove(index:number) {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const removed=hosts[index]!;
      const dependent=removed.id && hosts.find(h=>h.jump?.id===removed.id);
      if(dependent)throw new Error('请先更改「'+(dependent.name || sshLabel(dependent))+'」的跳板机。');
      const auth=removed.auth;
      persist(hosts.filter((_,i)=>i!==index));
      if (auth?.method==='password') await api.terminal!.forgetSshPassword(auth.credential);
    } catch (e) { setError(e instanceof Error ? e.message : '移除失败。'); }
    finally { setBusy(false); }
  }
  function back() { if (!busy) {setHosts(savedHosts()); setEdit(undefined); setForm(initialForm()); setError('');} }
  const projectNames=new Map(projects.data?.map(project=>[project.id,project.name]));
  const environments=[...new Set(hosts.flatMap(host=>host.environment ? [host.environment] : []))].sort();
  const matches=hosts.map((host,index)=>({host,index})).filter(({host})=>
    (!environmentFilter || host.environment===environmentFilter) &&
    [host.name,sshLabel(host),host.environment,projectNames.get(host.projectId ?? ''),methods[host.auth?.method ?? 'config']]
      .join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const groups=new Map<string,typeof matches>();
  for(const row of matches){
    const id=row.host.projectId && projectNames.has(row.host.projectId) ? row.host.projectId : '';
    if(!groups.has(id))groups.set(id,[]);
    groups.get(id)!.push(row);
  }
  return <Dialog title={edit===undefined ? 'SSH 主机' : edit<0 ? '新增 SSH 连接' : '编辑 SSH 连接'} closeLabel="关闭"
    onClose={()=>{if(!busy) close();}} onDismiss={edit===undefined ? close : back} footer={edit!==undefined && <>
      <button className="btn btn-secondary" disabled={busy} onClick={back}>取消</button>
      <button className="btn btn-primary" type="submit" form="ssh-profile" disabled={busy}>保存连接</button></>}>
    {edit===undefined ? <div className="ssh-manager">
      <div className="ssh-list-tools"><label className="ssh-search"><Icon name="search"/>
        <input autoFocus type="search" aria-label="搜索 SSH 主机" placeholder="搜索主机、项目或环境" value={query} onChange={e=>setQuery(e.target.value)}/>
      </label>{environments.length>0 && <select aria-label="筛选环境" className="select ssh-env-filter" value={environmentFilter} onChange={e=>setEnvironmentFilter(e.target.value)}>
        <option value="">全部环境</option>{environments.map(env=><option key={env}>{env}</option>)}</select>}
        <button className="btn btn-primary" onClick={()=>begin(-1)}><Icon name="plus" size={14}/>新增连接</button></div>
      {matches.length ? <div className="ssh-groups">{[...groups].sort(([a],[b])=>Number(!a)-Number(!b)).map(([id,rows])=>{
        const list=<ul className="ssh-host-list">{rows.map(({host,index})=><li key={index}>
        <button className="ssh-connect" aria-label={'连接 '+(host.name || sshLabel(host))} onClick={()=>connect(host)}>
          <span className="ssh-server"><Icon name="server" size={20}/></span>
          <span className="ssh-details"><strong>{host.name || sshLabel(host)}</strong>
            <small>{host.name && <>{sshLabel(host)} · </>}{host.environment && <>{host.environment} · </>}{methods[host.auth?.method ?? 'config']}{host.jump && ' · 经由 '+(host.jump.name || sshLabel(host.jump))}</small></span>
          <Icon name="chevronRight" size={14}/></button>
        {removing===index ? <span className="ssh-row-actions"><button className="btn btn-secondary btn-sm" onClick={()=>setRemoving(undefined)}>取消</button>
          <button className="btn btn-sm danger-text" disabled={busy} onClick={()=>void remove(index)}>确认移除</button></span> :
          <span className="ssh-row-actions"><button className="btn btn-ghost btn-icon btn-sm" aria-label={'编辑 '+(host.name || sshLabel(host))} title="编辑" onClick={()=>begin(index)}><Icon name="pencil" size={14}/></button>
          <button className="btn btn-ghost btn-icon btn-sm" aria-label={'移除 '+(host.name || sshLabel(host))} title="移除" onClick={()=>setRemoving(index)}><Icon name="trash" size={14}/></button></span>}
      </li>)}</ul>;
        return id ? <details className="ssh-project-group" key={id+(query.trim() || environmentFilter ? '/search' : '')} open><summary>{projectNames.get(id)} <small>{rows.length}</small></summary>{list}</details>
          : <div key="">{groups.size>1 && <div className="ssh-group-label">未关联项目</div>}{list}</div>;
      })}</div> : <p className="ssh-empty">{hosts.length ? '没有匹配的连接' : '还没有保存的 SSH 连接'}</p>}
    </div> : <form className="ssh-host-fields" id="ssh-profile" onSubmit={save}>
      <label className="ssh-field">连接名称<input className="input" autoFocus maxLength={100} placeholder="例如：开发服务器（可选）" value={form.name} onChange={e=>update('name',e.target.value)}/></label>
      <div className="ssh-classification">
        <label className="ssh-field">项目（可选）<select aria-label="项目（可选）" className="select" value={form.projectId} onChange={e=>update('projectId',e.target.value)}>
          <option value="">不关联项目</option>
          {form.projectId && !projectNames.has(form.projectId) && <option value={form.projectId}>原关联项目</option>}
          {projects.data?.map(project=><option key={project.id} value={project.id}>{project.name}{project.status==='archived'?'（已归档）':''}</option>)}
        </select></label>
        <label className="ssh-field">环境（可选）<input className="input" list="ssh-environments" maxLength={40} placeholder="例如 QA、生产" value={form.environment} onChange={e=>update('environment',e.target.value)}/></label>
        <datalist id="ssh-environments">{[...new Set(['开发','QA','生产',...environments])].map(env=><option key={env} value={env}/>)}</datalist>
      </div>
      <div className="ssh-address"><label className="ssh-field">主机地址或 SSH 别名<input className="input" required placeholder="dev.example.com" value={form.address} onChange={e=>update('address',e.target.value)}/></label>
        <label className="ssh-field">端口<input className="input" type="number" min="1" max="65535" placeholder="默认" value={form.port} onChange={e=>update('port',e.target.value)}/></label></div>
      <label className="ssh-field">账号<input className="input" autoComplete="off" required={form.method==='password'} value={form.user} placeholder="登录用户名" onChange={e=>update('user',e.target.value)}/></label>
      {hosts.some((h,i)=>i!==edit && !h.jump) && <label className="ssh-field">经由跳板机
        <select className="select" aria-label="经由跳板机" value={form.jumpIndex} disabled={!!previous?.id && hosts.some(h=>h.jump?.id===previous.id)} onChange={e=>update('jumpIndex',e.target.value)}>
          <option value="">直连</option>{hosts.map((h,i)=>i!==edit && !h.jump && <option key={i} value={i}>{h.name ? h.name+' · '+sshLabel(h) : sshLabel(h)}</option>)}
        </select></label>}
      <fieldset className="ssh-auth"><legend>认证方式</legend><div>{(Object.keys(methods) as Method[]).map(method=><label key={method}>
        <input type="radio" name="ssh-auth" checked={form.method===method} onChange={()=>setForm(current=>({...current,method,password:''}))}/>{methods[method]}</label>)}</div></fieldset>
      {form.method==='password' && <label className="ssh-field">密码<input className="input" type="password" autoComplete="new-password" value={form.password}
        placeholder={oldCredential ? '保留已保存的密码' : '保存后用于登录'} onChange={e=>update('password',e.target.value)}/></label>}
      {form.method==='key' && <><FileField kind="identity" label="私钥文件" value={form.identity} change={v=>update('identity',v)}/>
        <FileField kind="certificate" label="OpenSSH 证书" optional value={form.certificate} change={v=>update('certificate',v)}/><small>保存时会将私钥和证书复制到工作台的凭据目录。</small></>}
      <details className="ssh-advanced" open={form.method==='config' || undefined} key={form.method}><summary>SSH 配置文件</summary>
        <FileField kind="config" label="配置文件路径" optional value={form.config} change={v=>update('config',v)}/></details>
    </form>}
    {error && <p role="alert" className="danger-text">{error}</p>}
  </Dialog>;
}
