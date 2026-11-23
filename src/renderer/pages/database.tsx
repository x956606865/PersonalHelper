import {useEffect,useState} from 'react';
import {databaseProfile,dbPageSize,type DatabaseProfile,type DbReply} from '../../contracts/database';
import {sshLabel} from '../../contracts/ssh';
import {Dialog,Notice} from '../components/ui';
import {Icon} from '../components/icon';
import {api} from '../lib/bridge';
import {savedHosts} from './terminal-ssh-hosts';
import './database.css';

const db=api.database;
const message=(e:unknown)=>String(e).replace(/^Error: (Error invoking remote method '[^']+': (Error: )?)?/,'');
type Catalog=Extract<DbReply,{kind:'catalog'}>;
type Data=Extract<DbReply,{kind:'data'}>;
const newProfile=():DatabaseProfile=>({id:crypto.randomUUID(),name:'',host:'127.0.0.1',port:5432,database:'postgres',user:'postgres',tls:false});

function ConnectionForm({initial,existing,close,saved}:{initial:DatabaseProfile;existing:boolean;close:()=>void;saved:(profiles:DatabaseProfile[])=>void}) {
  const [form,setForm]=useState(initial),[password,setPassword]=useState<string>(),[busy,setBusy]=useState(false);
  const [mode,setMode]=useState(initial.ssh?'ssh':'direct'),[error,setError]=useState(''),[tested,setTested]=useState(false);
  const [hosts]=useState(()=>{const options=savedHosts();if(initial.ssh && !options.some(h=>JSON.stringify(h)===JSON.stringify(initial.ssh)))options.push(initial.ssh);return options;});
  const [sshIndex,setIndex]=useState(initial.ssh?hosts.findIndex(h=>JSON.stringify(h)===JSON.stringify(initial.ssh)):0);
  function reset(){setTested(false);setError('');}
  async function submit(kind:'test'|'save'){
    if(busy)return;
    const candidate={...form,ssh:mode==='ssh'?hosts[sshIndex]:undefined};
    if(mode==='ssh' && !candidate.ssh){setError('请先在终端的 SSH 主机列表保存连接。');return;}
    if(!databaseProfile.safeParse(candidate).success){setError('请填写连接名、数据库地址、有效端口、库名和用户名。');return;}
    setBusy(true);reset();
    try {
      const result=await db!.request({kind,profile:candidate,password});
      if(result.kind==='profiles')saved(result.profiles);else setTested(true);
    } catch(e){setError(message(e));}finally{setBusy(false);}
  }
  const field=(label:string,key:'name'|'host'|'database'|'user')=><label>{label}<input className="input" value={form[key]} onChange={e=>{setForm({...form,[key]:e.target.value});reset();}}/></label>;
  return <Dialog title={existing?'编辑数据库连接':'新建数据库连接'} onClose={()=>{if(!busy)close();}} footer={<>
    <button className="btn btn-secondary db-test" disabled={busy} onClick={()=>void submit('test')}>测试连接</button>
    <button className="btn btn-secondary" disabled={busy} onClick={close}>取消</button>
    <button className="btn btn-primary" disabled={busy} onClick={()=>void submit('save')}>保存连接</button></>}>
    <fieldset className="db-form" disabled={busy}>{field('连接名','name')}
      <label>连接方式<select className="input" value={mode} onChange={e=>{setMode(e.target.value);reset();}}>
        <option value="direct">直连</option><option value="ssh">SSH 隧道</option></select></label>
      {mode==='ssh' && <label className="db-wide">SSH 主机<select className="input" value={sshIndex} onChange={e=>{setIndex(Number(e.target.value));reset();}}>
        {!hosts.length && <option>请先在终端中添加 SSH 主机</option>}
        {hosts.map((h,i)=><option key={i} value={i}>{h.name ? h.name+' · ' : ''}{sshLabel(h)}</option>)}</select></label>}
      {field(mode==='ssh'?'数据库地址（从 SSH 主机访问）':'数据库地址','host')}
      <label>端口<input className="input" type="number" min="1" max="65535" value={form.port||''} onChange={e=>{setForm({...form,port:Number(e.target.value)});reset();}}/></label>
      {field('库名','database')}{field('用户名','user')}
      <label className="db-wide">数据库密码<input className="input" type="password" autoComplete="new-password" value={password??''}
        placeholder={existing?'沿用已保存的密码':'可选'} onChange={e=>{setPassword(e.target.value);reset();}}/></label>
      <label className="db-check"><input type="checkbox" checked={form.tls} onChange={e=>{setForm({...form,tls:e.target.checked});reset();}}/>使用 TLS 验证数据库证书</label>
    </fieldset>
    {busy && <span role="status">正在处理…</span>}{tested && <span role="status">只读连接测试成功</span>}{error && <Notice tone="error">{error}</Notice>}
  </Dialog>;
}

function TableBrowser({session,schema,name}:{session:string;schema:string;name:string}) {
  const [page,setPage]=useState(0),[tab,setTab]=useState<'rows'|'columns'>('rows'),[refresh,setRefresh]=useState(0);
  const [loaded,setLoaded]=useState<{page:number;data:Data}>(),[error,setError]=useState('');
  const data=loaded?.page===page ? loaded.data : undefined;
  useEffect(()=>{let live=true;setLoaded(undefined);setError('');
    db!.request({kind:'table',session,schema,table:name,page}).then(r=>{if(live && r.kind==='data')setLoaded({page,data:r});},e=>{if(live)setError(message(e));});
    return ()=>{live=false;};
  },[session,schema,name,page,refresh]);
  return <section className="db-result" aria-label="表浏览">
    <header><div><span className="db-schema-name">{schema}</span><h2>{name}</h2></div>
      <button className="btn btn-ghost btn-icon" aria-label="刷新表" onClick={()=>setRefresh(n=>n+1)}><Icon name="refresh" size={16}/></button></header>
    <div className="db-tabs">{(['rows','columns'] as const).map(t=><button key={t} aria-pressed={tab===t} onClick={()=>setTab(t)}>{t==='rows'?'数据':'列结构'}</button>)}</div>
    {error ? <Notice tone="error">{error}</Notice> : !data ? <p role="status">正在读取…</p> : tab==='columns' ?
      <div className="db-scroll"><table aria-label="列结构"><thead><tr>{['列名','类型','允许空值','主键'].map(h=><th key={h}>{h}</th>)}</tr></thead>
        <tbody>{data.columns.map(c=><tr key={c.name}><td>{c.name}</td><td>{c.type}</td><td>{c.nullable?'是':'否'}</td><td>{c.primary?'是':'—'}</td></tr>)}</tbody></table></div> :
      <><div className="db-scroll"><table aria-label="数据预览"><thead><tr>{data.columns.map(c=><th key={c.name}>{c.name}</th>)}</tr></thead>
        <tbody>{data.rows.map((row,i)=><tr key={i}>{row.map((v,j)=><td key={j} title={v??'NULL'}>{v===null?<em>NULL</em>:v.length>4096?v.slice(0,4096)+'…':v}</td>)}</tr>)}</tbody></table>
        {!data.rows.length && <p>本页没有数据。</p>}</div>
      <footer><span>{data.rows.length?'第 '+(page*dbPageSize+1)+'–'+(page*dbPageSize+data.rows.length)+' 行':'0 行'}</span>
        <button className="btn btn-secondary btn-sm" disabled={!page} onClick={()=>setPage(n=>n-1)}>上一页</button>
        <button className="btn btn-secondary btn-sm" disabled={!data.more} onClick={()=>setPage(n=>n+1)}>下一页</button></footer></>}
  </section>;
}

function ConnectionBrowser({profile,edit}:{profile:DatabaseProfile;edit:()=>void}){
  const [attempt,setAttempt]=useState(0),[session,setSession]=useState(''),[catalog,setCatalog]=useState<Catalog>();
  const [schema,setSchema]=useState(''),[table,setTable]=useState(''),[error,setError]=useState('');
  useEffect(()=>{
    const token=crypto.randomUUID();let live=true,ended=false;
    setSession(token);setError('');setCatalog(undefined);setTable('');
    const off=db!.onDisconnect(id=>{if(id===token){ended=true;setCatalog(undefined);setError(profile.ssh?'SSH 隧道或远端数据库连接已断开。':'数据库连接已断开。');}});
    db!.request({kind:'open',id:profile.id,session:token}).then(r=>{
      if(!live || ended || r.kind!=='catalog')return;
      setCatalog(r);const first=r.tables.find(t=>t.schema==='public') ?? r.tables[0];
      setSchema(first?.schema ?? r.schemas[0] ?? '');setTable(first?.name ?? '');
    },e=>{if(live)setError(message(e));});
    return ()=>{live=false;off();void db!.request({kind:'close',session:token}).catch(()=>{});};
  },[attempt,profile]);
  async function disconnect(){
    try {await db!.request({kind:'close',session});setCatalog(undefined);setError(profile.ssh?'已断开此 SSH 隧道。':'已断开此数据库连接。');}
    catch(e){setError(message(e));setCatalog(undefined);}
  }
  return <section className="db-browser" aria-label="当前数据库连接">
    <div className="db-identity"><div><h2>{profile.name}</h2><code>{profile.database}</code></div>
      <span className="db-state" data-state={error?'off':catalog?'on':'wait'}>{error?'已断连':catalog?'只读连接':'连接中'}</span>
      {catalog && <button className="btn btn-ghost btn-sm" onClick={()=>void disconnect()}>断开连接</button>}
      <button className="btn btn-ghost btn-icon" aria-label="编辑连接" onClick={edit}><Icon name="pencil" size={16}/></button></div>
    <div className="db-endpoint">{profile.ssh?'SSH · '+sshLabel(profile.ssh)+' → ':'直连 · '}{profile.host}:{profile.port}</div>
    {error ? <div className="db-offline"><p role="alert">{error}</p><button className="btn btn-secondary" onClick={()=>setAttempt(n=>n+1)}>重新连接</button></div>
      : !catalog ? <p role="status">正在打开数据库…</p> : <div className="db-work">
      <aside className="db-objects"><label>Schema<select aria-label="Schema" className="input" value={schema} onChange={e=>{const next=e.target.value;setSchema(next);setTable(catalog.tables.find(t=>t.schema===next)?.name ?? '');}}>
        {catalog.schemas.map(name=><option key={name}>{name}</option>)}</select></label>
        <h3>表</h3>{catalog.tables.filter(t=>t.schema===schema).map(t=><button key={t.name} aria-pressed={t.name===table}
          onClick={()=>setTable(t.name)}><Icon name="grid" size={14}/>{t.name}</button>)}</aside>
      {table?<TableBrowser key={JSON.stringify([session,schema,table])} session={session} schema={schema} name={table}/>:<p>当前 Schema 没有可读表。</p>}</div>}
  </section>;
}

export function DatabasePage(){
  const [profiles,setProfiles]=useState<DatabaseProfile[]>([]),[selected,setSelected]=useState(''),[editing,setEditing]=useState<DatabaseProfile>();
  const [error,setError]=useState(''),[loaded,setLoaded]=useState(false);
  useEffect(()=>{let live=true;db!.request({kind:'list'}).then(r=>{if(live && r.kind==='profiles'){setProfiles(r.profiles);setSelected(r.profiles[0]?.id??'');setLoaded(true);}},
    e=>{if(live)setError(message(e));});return ()=>{live=false;};},[]);
  const profile=profiles.find(p=>p.id===selected);
  return <main className="page db-page"><div className="page-inner"><header className="page-head"><h1 className="page-title">数据库</h1>
    <button className="btn btn-primary" onClick={()=>setEditing(newProfile())}><Icon name="plus" size={16}/>新建连接</button></header>
    {error && <Notice tone="error">{error}</Notice>}
    {profiles.length>0 && <nav className="db-connections" aria-label="数据库连接">{profiles.map(p=><button key={p.id} aria-pressed={p.id===selected}
      onClick={()=>setSelected(p.id)}><Icon name="database" size={16}/>{p.name}</button>)}</nav>}
    {profile ? <ConnectionBrowser key={JSON.stringify(profile)} profile={profile} edit={()=>setEditing(profile)}/> : loaded && <div className="db-empty"><Icon name="database" size={40}/><h2>还没有数据库连接</h2><p>添加 PostgreSQL 连接以浏览表和数据。</p></div>}
    {editing && <ConnectionForm initial={editing} existing={profiles.some(p=>p.id===editing.id)} close={()=>setEditing(undefined)}
      saved={rows=>{setProfiles(rows);setSelected(editing.id);setEditing(undefined);}}/>}
  </div></main>;
}
