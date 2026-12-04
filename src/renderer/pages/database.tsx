import {DatabaseAccessDialog} from './database-access';
import {DatabaseSandboxDialog} from './database-sandbox';
import {useCallback,useEffect,useState,useRef} from 'react';
import {databaseProfile,databaseSessionPasswordRequired,dbPageSize,type DatabaseProfile,type DbReply,type SchemaSnapshot,type TableDefinition,type TableFilter,type TableSort} from '../../contracts/database';
import {parseDatabaseUrl} from '../../contracts/database-url';
import {sshLabel} from '../../contracts/ssh';
import {Dialog,Notice,useToast} from '../components/ui';
import {Icon} from '../components/icon';
import {api} from '../lib/bridge';
import {useLive} from '../lib/live';
import {listAllProjects} from '../lib/projects';
import type {Project} from '../../contracts/organization';
import {savedHosts} from './terminal-ssh-hosts';
import {SpacePanel} from './database-space';
import {StatementStatsPanel} from './database-statement-stats';
import {ActivityPanel} from './database-activity';
import {migrateSqlStorage} from './database-sql-storage';
import {SqlTabs} from './database-sql-tabs';
import {Definitions,OfflineDefinitions,fieldKey,fieldValue,readFieldModes,type FieldMode} from './database-definitions';
import {TableCompare} from './database-table-compare';
import {RelatedRecord,type RecordRequest} from './database-related-record';
import './database.css';

const db=api.database;
const message=(e:unknown)=>String(e).replace(/^Error: (Error invoking remote method '[^']+': (Error: )?)?/,'');
type Catalog=Extract<DbReply,{kind:'catalog'}>;
type Data=Extract<DbReply,{kind:'data'}>;
const newProfile=():DatabaseProfile=>({id:crypto.randomUUID(),name:'',host:'127.0.0.1',port:5432,database:'postgres',user:'postgres',tls:false});

function ConnectionForm({initial,existing,projects,close,saved}:{initial:DatabaseProfile;existing:boolean;projects:Project[];close:()=>void;saved:(profiles:DatabaseProfile[],passwordChanged:boolean)=>void}) {
  const toast=useToast();
  const [form,setForm]=useState(initial),[password,setPassword]=useState<string>(),[busy,setBusy]=useState(false);
  const [mode,setMode]=useState(initial.ssh?'ssh':'direct'),[error,setError]=useState(''),[tested,setTested]=useState(false);
  const [url,setUrl]=useState(''),[importNote,setImportNote]=useState('');
  function importUrl(value:string){
    setUrl(value);setImportNote('');reset();
    try{
      const fields=parseDatabaseUrl(value);
      const defaultDatabase=!existing && form.database===initial.database ? fields.user : undefined;
      const database=fields.database??defaultDatabase??form.database;
      const next={...form,host:fields.host,port:fields.port,user:fields.user??form.user,database,
        name:form.name||database,tls:fields.tls??form.tls,schema:fields.schema??form.schema};
      const sameTarget=next.host===form.host && next.port===form.port && next.user===form.user && next.database===form.database && next.tls===form.tls;
      setForm(next);
      if(fields.password!==undefined || !sameTarget)setPassword(fields.password);
      setUrl('');setImportNote(fields.note);
    }catch(e){setError(message(e));}
  }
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
      if(result.kind==='profiles'){
        if(result.passwordForThisRun)toast('info','连接已保存，密码仅在本次运行中记住。下次启动时需要重新输入。');
        saved(result.profiles,password!==undefined);
      }else setTested(true);
    } catch(e){setError(message(e));}finally{setBusy(false);}
  }
  const field=(label:string,key:'name'|'host'|'database'|'user')=><label>{label}<input className="input" value={form[key]} onChange={e=>{setForm({...form,[key]:e.target.value});reset();}}/></label>;
  return <Dialog title={existing?'编辑数据库连接':'新建数据库连接'} onClose={()=>{if(!busy)close();}} footer={<>
    <button className="btn btn-secondary db-test" disabled={busy || !!url.trim()} onClick={()=>void submit('test')}>测试连接</button>
    <button className="btn btn-secondary" disabled={busy} onClick={close}>取消</button>
    <button className="btn btn-primary" disabled={busy || !!url.trim()} onClick={()=>void submit('save')}>保存连接</button></>}>
    <div className="db-connection-fields">
      <fieldset className="db-form" disabled={busy}>
        <div className="db-wide"><label>从连接串填入<input className="input" type="password" autoComplete="off"
          placeholder="粘贴 PostgreSQL 地址或 Prisma DATABASE_URL" value={url}
          onChange={e=>{setUrl(e.target.value);setImportNote('');reset();}}
          onPaste={e=>{e.preventDefault();importUrl(e.clipboardData.getData('text/plain'));}}
          onKeyDown={e=>{if(e.key==='Enter' && url.trim()){e.preventDefault();importUrl(url);}}}/>
          </label>{url.trim() && <button type="button" className="btn btn-secondary btn-sm" onClick={()=>importUrl(url)}>识别连接串</button>}
          {importNote && <small role="status">{importNote}</small>}</div>
        {field('连接名','name')}
        <label>连接方式<select className="input" value={mode} onChange={e=>{setMode(e.target.value);reset();}}>
          <option value="direct">直连</option><option value="ssh">SSH 隧道</option></select></label>
        {mode==='ssh' && <label className="db-wide">SSH 主机<select className="input" value={sshIndex} onChange={e=>{setIndex(Number(e.target.value));reset();}}>
          {!hosts.length && <option>请先在终端中添加 SSH 主机</option>}
          {hosts.map((h,i)=><option key={i} value={i}>{h.name ? h.name+' · ' : ''}{sshLabel(h)}</option>)}</select></label>}
        {field(mode==='ssh'?'数据库地址（从 SSH 主机访问）':'数据库地址','host')}
        <label>端口<input className="input" type="number" min="1" max="65535" value={form.port||''} onChange={e=>{setForm({...form,port:Number(e.target.value)});reset();}}/></label>
        {field('库名','database')}{field('用户名','user')}
        <label>默认 Schema<input className="input" placeholder="数据库默认值" value={form.schema??''} onChange={e=>{setForm({...form,schema:e.target.value || undefined});reset();}}/></label>
        <label>数据库密码<input className="input" type="password" autoComplete="new-password" value={password??''}
          placeholder={password===''?'保存时清除密码':existing?'同一连接沿用原密码':'可选'} onChange={e=>{setPassword(e.target.value);reset();}}/></label>
        <label>TLS 模式<select className="input" value={form.tls===true?'verify-full':form.tls===false?'disable':form.tls}
          onChange={e=>{const tls=databaseProfile.shape.tls.parse(e.target.value==='disable'?false:e.target.value==='verify-full'?true:e.target.value);setForm({...form,tls});reset();}}>
          <option value="disable">禁用 · disable</option><option value="allow">优先明文 · allow</option>
          <option value="prefer">优先 TLS · prefer</option><option value="require">仅加密 · require</option>
          <option value="verify-ca">验证 CA · verify-ca</option><option value="verify-full">验证 CA 与主机名 · verify-full</option>
        </select></label>
        <label>所属项目<select className="input" value={form.projectId??''} onChange={e=>setForm({...form,projectId:e.target.value||undefined})}>
          <option value="">不关联项目</option>
          {form.projectId && !projects.some(p=>p.id===form.projectId) && <option value={form.projectId}>已关联项目</option>}
          {projects.map(p=><option key={p.id} value={p.id}>{p.name}{p.status==='archived'?'（已归档）':''}</option>)}
        </select></label>
      </fieldset>
      <label className="db-ai-account-option"><input type="checkbox" checked={!!form.aiReadonlyAccount}
        onChange={e=>{setForm({...form,aiReadonlyAccount:e.target.checked});reset();}}/>允许 AI 按账号范围读取（项目 MCP 免审批）</label>
      {busy && <span role="status">正在处理…</span>}{tested && <span role="status">连接测试成功</span>}{error && <Notice tone="error">{error}</Notice>}
    </div>
  </Dialog>;
}

const filterLabels={equals:'等于',contains:'包含',isNull:'为空'};
interface TableQuery {page:number;filter?:TableFilter;sort?:TableSort}

function TableBrowser({session,schema,definition,profile,compare}:{session:string;schema:string;definition:TableDefinition;profile:DatabaseProfile;compare?:()=>void}) {
  const name=definition.name;
  const settingsKey=fieldKey(profile,schema,name);
  const [modes,setModes]=useState(()=>readFieldModes(settingsKey));
  const [related,setRelated]=useState<RecordRequest>();
  function changeMode(column:string,mode:FieldMode){
    const next={...modes,[column]:mode};localStorage.setItem(settingsKey,JSON.stringify(next));setModes(next);
  }
  const [query,setQuery]=useState<TableQuery>({page:0}),[tab,setTab]=useState<'rows'|'columns'|'ddl'>('rows');
  const [loaded,setLoaded]=useState<{query:TableQuery;definition:TableDefinition;data:Data}>(),[error,setError]=useState('');
  const [editing,setEditing]=useState(false),[column,setColumn]=useState(''),[op,setOp]=useState<TableFilter['op']>('equals'),[value,setValue]=useState('');
  const {page,filter,sort}=query;
  const data=loaded?.query===query && loaded.definition===definition ? loaded.data : undefined;
  const columns=definition.columns;
  useEffect(()=>{
    if(tab!=='rows')return;
    let live=true;setError('');
    db!.request({kind:'table',session,schema,table:name,...query}).then(r=>{
      if(live && r.kind==='data')setLoaded({query,definition,data:r});
    },e=>{if(live)setError(message(e));});
    return ()=>{live=false;};
  },[session,schema,name,definition,query,tab]);
  const links=columns.map(c=>definition.foreignKeys.filter(fk=>fk.columns.some(k=>k.source===c.name)).map(fk=>({
    fk,parts:fk.columns.map(k=>({index:columns.findIndex(col=>col.name===k.source),target:k.target})),
  })));
  function editFilter(){
    setColumn(filter?.column ?? columns[0]?.name ?? '');
    setOp(filter?.op ?? 'equals');setValue(filter && filter.op!=='isNull'?filter.value:'');setEditing(true);
  }
  function applyFilter(next?:TableFilter){
    setEditing(false);setQuery({...query,page:0,filter:next});
  }
  function sortBy(column:string){
    const direction=sort?.column===column && sort.direction==='asc'?'desc':'asc';
    setQuery({...query,page:0,sort:{column,direction}});
  }
  return <section className="db-result" aria-label="表浏览">
    <header><div><span className="db-schema-name">{schema}</span><h2>{name}</h2></div>
      {tab==='ddl' && <button className="btn btn-secondary btn-sm" disabled={!compare} onClick={compare}><Icon name="swap" size={14}/>对比表结构</button>}
      {tab==='rows' && <button className="btn btn-ghost btn-icon" aria-label="刷新表" onClick={()=>setQuery({...query})}><Icon name="refresh" size={16}/></button>}</header>
    <div className="db-tabs">{(['rows','columns','ddl'] as const).map(t=><button key={t} aria-pressed={tab===t} onClick={()=>setTab(t)}>{t==='rows'?'数据':t==='columns'?'列结构':'DDL 与索引'}</button>)}
      {tab==='rows' && !filter && <button className="db-filter-toggle" aria-expanded={editing} disabled={!columns.length}
        onClick={()=>editing?setEditing(false):editFilter()}><Icon name="filter" size={14}/>筛选</button>}</div>
    {tab==='rows' && filter && <div className="db-active-filter"><button type="button" onClick={editFilter}><Icon name="filter" size={14}/>
      {filter.column} {filterLabels[filter.op]}{filter.op!=='isNull' && ' '+JSON.stringify(filter.value)}</button>
      <button aria-label="清除筛选" title="清除筛选" onClick={()=>applyFilter()}><Icon name="x" size={14}/></button></div>}
    {tab==='rows' && editing && <form className="db-filter-form" aria-label="按列筛选" onSubmit={e=>{
      e.preventDefault();applyFilter(op==='isNull'?{op,column}:{op,column,value});
    }}>
      <select className="input" aria-label="筛选列" value={column} onChange={e=>setColumn(e.target.value)}>
        {columns.map(c=><option key={c.name}>{c.name}</option>)}</select>
      <select className="input" aria-label="筛选方式" value={op} onChange={e=>setOp(e.target.value as TableFilter['op'])}>
        {Object.entries(filterLabels).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select>
      {op!=='isNull' && <input className="input" aria-label="筛选值" placeholder="筛选值" value={value} maxLength={65536} onChange={e=>setValue(e.target.value)}/>}
      <button className="btn btn-primary btn-sm" disabled={!column}>应用</button>
      <button type="button" className="btn btn-ghost btn-sm" onClick={()=>setEditing(false)}>取消</button>
    </form>}
    {tab==='ddl'?<Definitions table={definition}/>:tab==='columns' ?
      <div className="db-scroll"><table aria-label="列结构"><thead><tr>{['列名','类型','允许空值','主键','数据显示'].map(h=><th key={h}>{h}</th>)}</tr></thead>
        <tbody>{columns.map(c=><tr key={c.name}><td>{c.name}</td><td>{c.type}</td><td>{c.nullable?'是':'否'}</td><td>{c.primary?'是':'—'}</td><td><select className="input db-field-mode" aria-label={c.name+' 显示方式'} value={modes[c.name] ?? 'auto'}
          onChange={e=>changeMode(c.name,e.target.value as FieldMode)}><option value="auto">跟随类型</option><option value="text">原文</option><option value="json">可展开 JSON</option><option value="boolean">是 / 否</option></select></td></tr>)}</tbody></table></div> :
      <><div className="db-scroll"><table aria-label="数据预览"><thead><tr>{columns.map(c=>{
        const active=sort?.column===c.name;
        return <th scope="col" key={c.name} aria-sort={active?(sort.direction==='asc'?'ascending':'descending'):'none'}>
          <button onClick={()=>sortBy(c.name)} aria-label={'按 '+c.name+' 排序'}>{c.name}<span aria-hidden="true">{active?(sort.direction==='asc'?'↑':'↓'):'↕'}</span></button></th>;
      })}</tr></thead><tbody>{data?.rows.map((row,i)=><tr key={i}>{row.map((v,j)=>{
        const column=data.columns[j]!;
        const display=fieldValue(v,column.type,modes[column.name]);
        return <td key={j} title={v??'NULL'}>{display}{links[j]?.map(({fk,parts})=>{
          const keys:RecordRequest['keys']=[];
          for(const part of parts){
            const value=row[part.index];
            if(value==null || value.length>4096)return null;
            keys.push({column:part.target,value});
          }
          const label='查看关联记录 '+fk.schema+'.'+fk.table+' ('+keys.map(k=>k.column).join(', ')+')';
          return <button key={fk.name} className="db-related-link" type="button" title={label} aria-label={label}
            onClick={()=>setRelated({kind:'record',session,schema:fk.schema,table:fk.table,keys})}><Icon name="link" size={14}/></button>;
        })}</td>;
      })}</tr>)}</tbody></table>
        {error ? <Notice tone="error">{error}</Notice> : !data ? <p role="status">正在读取…</p> :
          !data.rows.length && <p>{filter?'没有符合条件的记录。':'本页没有数据。'}</p>}</div>
      <footer><span>{data && (data.rows.length?'第 '+(page*dbPageSize+1)+'–'+(page*dbPageSize+data.rows.length)+' 行':'0 行')}</span>
        <button className="btn btn-secondary btn-sm" disabled={!page || !data} onClick={()=>setQuery({...query,page:page-1})}>上一页</button>
        <button className="btn btn-secondary btn-sm" disabled={!data?.more} onClick={()=>setQuery({...query,page:page+1})}>下一页</button></footer></>}
    {related && <RelatedRecord profile={profile} request={related} source={name} close={()=>setRelated(undefined)}/>}
  </section>;
}

type DatabaseView='tables'|'sql'|'activity'|'stats'|'space';
function ConnectionBrowser({profile,profiles,project,edit,view,setView}:{profile:DatabaseProfile;profiles:DatabaseProfile[];project?:Project;edit:()=>void;view:DatabaseView;setView:(value:DatabaseView)=>void}){
  const [session]=useState(()=>crypto.randomUUID()),[catalog,setCatalog]=useState<Catalog>();
  const opening=useRef<Promise<void> | undefined>(undefined);
  const [connecting,setConnecting]=useState(false);
  const [schema,setSchema]=useState(''),[table,setTable]=useState(''),[error,setError]=useState('');
  const [comparison,setComparison]=useState<{table:TableDefinition;updated:number}>();
  const [snapshot,setSnapshot]=useState<SchemaSnapshot>(),[schemaError,setSchemaError]=useState('');
  const [reload,setReload]=useState(0),manualRefresh=useRef(false);
  const schemaKey='reipanel.database.lastSchema.'+fieldKey(profile,'','');
  const {id,schema:defaultSchema}=profile,usesSsh=!!profile.ssh;
  const connect=useCallback(()=>{
    if(opening.current)return opening.current;
    setConnecting(true);setError('');
    const pending=db!.request({kind:'open',id,session}).then(r=>{
      if(opening.current!==pending || r.kind!=='catalog')throw new Error('连接已关闭。');
      const previous=localStorage.getItem(schemaKey);
      const first=r.tables.find(t=>t.schema==='public') ?? r.tables[0];
      setSchema(previous && r.schemas.includes(previous)?previous:defaultSchema && r.schemas.includes(defaultSchema)?defaultSchema:first?.schema ?? r.schemas[0] ?? '');
      setCatalog(r);setConnecting(false);
    }).catch(e=>{
      if(opening.current===pending){opening.current=undefined;setConnecting(false);setError(message(e));}
      throw e;
    });
    opening.current=pending;
    return pending;
  },[session,id,schemaKey,defaultSchema]);
  useEffect(()=>{
    const off=db!.onDisconnect(disconnected=>{
      if(disconnected!==session)return;
      opening.current=undefined;setConnecting(false);setCatalog(undefined);setSnapshot(undefined);setTable('');
      setError(usesSsh?'SSH 隧道或远端数据库连接已断开。':'数据库连接已断开。');
    });
    return ()=>{off();if(opening.current){opening.current=undefined;void db!.request({kind:'close',session}).catch(()=>{});}};
  },[session,usesSsh]);
  useEffect(()=>{
    if(view!=='sql')void connect().catch(()=>{});
    setTable('');
  },[view,connect]);
  const online=!!catalog;
  useEffect(()=>{
    if(!online || !schema || view!=='tables' || comparison)return;
    let live=true,version:string|undefined,timer:ReturnType<typeof setTimeout>|undefined;
    async function read(force:boolean){
      try{
        const r=await db!.request({kind:'schema',session,schema,known:version,force});
        if(!live)return;
        if(r.kind==='schema'){
          version=r.snapshot.version;setSnapshot(r.snapshot);
          setTable(old=>r.snapshot.tables.some(t=>t.name===old)?old:'');
        }
        setSchemaError('');
      }catch(e){if(live)setSchemaError(message(e));}
      if(live)timer=setTimeout(poll,12000);
    }
    function poll(){if(document.hidden)timer=setTimeout(poll,12000);else void read(false);}
    void read(manualRefresh.current);manualRefresh.current=false;
    return ()=>{live=false;clearTimeout(timer);};
  },[session,online,schema,view,reload,comparison]);
  const current=snapshot?.schema===schema?snapshot:undefined;
  const definition=current?.tables.find(t=>t.name===table);
  async function disconnect(){
    try {await db!.request({kind:'close',session});opening.current=undefined;setSnapshot(undefined);setTable('');setCatalog(undefined);setError(profile.ssh?'已断开此 SSH 隧道。':'已断开此数据库连接。');}
    catch(e){setError(message(e));setCatalog(undefined);}
  }
  return <section className="db-browser" aria-label="当前数据库连接">
    <div className="db-identity"><div><h2>{profile.name}</h2><code>{profile.database}</code>{project && <span className="db-project"><Icon name="folder" size={14}/>{project.name}</span>}</div>
      <span className="db-state" data-state={error?'off':catalog?'on':connecting?'wait':'idle'}>{error?'已断连':catalog?'已连接':connecting?'连接中':'未连接'}</span>
      {!catalog&&!connecting&&!error&&<button className="btn btn-ghost btn-sm" onClick={()=>void connect().catch(()=>{})}>连接数据库</button>}
      {catalog && <button className="btn btn-ghost btn-sm" onClick={()=>void disconnect()}>断开连接</button>}
      <button className="btn btn-ghost btn-icon" aria-label="编辑连接" onClick={edit}><Icon name="pencil" size={16}/></button></div>
    <div className="db-endpoint">{profile.ssh?'SSH · '+sshLabel(profile.ssh)+' → ':'直连 · '}{profile.host}:{profile.port}</div>
    <div className="db-tabs" aria-label="数据库视图">
      <button aria-pressed={view==='tables'} onClick={()=>setView('tables')}>表浏览</button>
      <button aria-pressed={view==='sql'} onClick={()=>setView('sql')}>SQL 查询</button>
      <button aria-pressed={view==='activity'} onClick={()=>setView('activity')}>活动与锁等待</button>
      <button aria-pressed={view==='stats'} onClick={()=>setView('stats')}>SQL 耗时排行</button>
      <button aria-pressed={view==='space'} onClick={()=>setView('space')}>空间占用</button></div>
    {error && <><div className="db-offline"><p role="alert">{error}</p>{error===databaseSessionPasswordRequired
      ? <button className="btn btn-secondary" onClick={edit}>输入密码</button>
      : <button className="btn btn-secondary" onClick={()=>void connect().catch(()=>{})}>重新连接</button>}</div><OfflineDefinitions profile={profile}/></>}
      {view==='sql'?<SqlTabs session={session} connect={connect} profile={profile} schemas={catalog?.schemas??[]} snapshot={current}/>:!catalog?(connecting && <p role="status">正在打开数据库…</p>):view==='space'?<SpacePanel key={session} session={session}/>:view==='stats'?<StatementStatsPanel key={session} session={session} profile={profile}/>:view==='activity'?<ActivityPanel key={session} session={session}/>:<div className="db-work">
      <aside className="db-objects"><label>Schema<select aria-label="Schema" className="input" value={schema} onChange={e=>{const next=e.target.value;localStorage.setItem(schemaKey,next);setSchemaError('');setSchema(next);setSnapshot(undefined);setTable('');setReload(0);}}>
        {catalog.schemas.map(name=><option key={name}>{name}</option>)}</select></label>
        <div className="db-table-list-head"><h3>表</h3><button aria-label="刷新 Schema 结构" title="刷新 Schema 结构" onClick={()=>{manualRefresh.current=true;setReload(n=>n+1);}}><Icon name="refresh" size={14}/></button></div>
        {current?.tables.map(t=><button key={t.name} aria-pressed={t.name===table}
          title={'双击打开 '+t.name} onDoubleClick={()=>setTable(t.name)} onClick={event=>{if(event.detail===0)setTable(t.name);}}><Icon name="grid" size={14}/>{t.name}</button>)}</aside>
      {schemaError?<Notice tone="error">{schemaError}</Notice>:definition?<TableBrowser key={JSON.stringify([session,schema,table])} session={session} schema={schema} definition={definition} profile={profile} compare={profiles.length>1 && current?()=>setComparison({table:definition,updated:current.updated}):undefined}/>:<p>{current?.tables.length?'双击左侧表名查看数据。':current || !schema?'当前 Schema 没有可读表。':'正在读取结构…'}</p>}</div>}
    {online && comparison && <TableCompare profile={profile} profiles={profiles} session={session} schema={schema}
      table={comparison.table} updated={comparison.updated} close={()=>setComparison(undefined)}/>}
  </section>;
}

export interface DatabaseWorkspaceScope {
  key: string;
  name: string;
  projects: readonly Project[];
  primaryProjectId: string;
}

export function DatabasePage({openAccess,workspaceScope}:{openAccess:(profile:string)=>void;workspaceScope?:DatabaseWorkspaceScope}){
  const projects=useLive(listAllProjects,[listener=>api.projects.subscribe(listener)],[]);
  const lastSqlConnection='reipanel.database.lastSqlConnection';
  const [view,setView]=useState<DatabaseView>('sql');
  const [credentialRevision,setCredentialRevision]=useState(0);
  const [manual,setManual]=useState<DatabaseProfile|'overview'>();
  const [sandboxOpen,setSandboxOpen]=useState(false);
  const [profiles,setProfiles]=useState<DatabaseProfile[]>([]),[selected,setSelected]=useState(''),[editing,setEditing]=useState<DatabaseProfile>();
  const [error,setError]=useState(''),[loaded,setLoaded]=useState(false);
  useEffect(()=>{let live=true;db!.request({kind:'list'}).then(r=>{if(live && r.kind==='profiles'){
    try{for(const saved of r.profiles)migrateSqlStorage(saved,localStorage);}
    catch{setError('旧版 SQL 草稿或常用 SQL 未全部迁移，本机仍保留原记录。');}
    const previous=localStorage.getItem(lastSqlConnection);
    const restored=r.profiles.find(p=>p.id===previous);
    setProfiles(r.profiles);setSelected(restored?.id??r.profiles[0]?.id??'');setLoaded(true);}},
    e=>{if(live)setError(message(e));});return ()=>{live=false;};},[]);
  const scopedMemberIds = workspaceScope ? new Set(workspaceScope.projects.map(p => p.id)) : null;
  const visibleProfiles = scopedMemberIds ? profiles.filter(p => Boolean(p.projectId && scopedMemberIds.has(p.projectId))) : profiles;
  const bindableProfiles = scopedMemberIds ? profiles.filter(p => !p.projectId) : [];
  const profile = visibleProfiles.find(p=>p.id===selected) ?? visibleProfiles[0];
  useEffect(()=>{
    if(!loaded || workspaceScope)return;
    if(profile && view==='sql')localStorage.setItem(lastSqlConnection,profile.id);
    else localStorage.removeItem(lastSqlConnection);
  },[loaded,profile,view,workspaceScope]);
  async function bindToPrimary(candidate: DatabaseProfile) {
    if (!workspaceScope) return;
    try {
      const result = await db!.request({ kind: 'save', profile: { ...candidate, projectId: workspaceScope.primaryProjectId } });
      if (result.kind === 'profiles') {
        setProfiles(result.profiles);
        setSelected(candidate.id);
      }
    } catch (e) {
      setError(message(e));
    }
  }
  const createSeed = () => workspaceScope ? { ...newProfile(), projectId: workspaceScope.primaryProjectId } : newProfile();
  const hasMultipleProjects = new Set(visibleProfiles.map(p => p.projectId ?? '')).size > 1;
  return <main className="page db-page"><div className="page-inner"><header className="page-head"><h1 className="page-title">{workspaceScope ? `${workspaceScope.name} · 数据库` : '数据库'}</h1>
    <div className="db-access-actions"><button className="btn btn-secondary" onClick={()=>setSandboxOpen(true)}>本地 DB 库</button><button className="btn btn-secondary" onClick={()=>setManual('overview')}>临时授权总览</button>{profile&&<button className="btn btn-secondary" onClick={()=>setManual(profile)}>临时只读连接</button>}<button className="btn btn-secondary" onClick={()=>openAccess(profile?.id ?? '')}>AI 访问</button>
    <button className="btn btn-primary" onClick={()=>setEditing(createSeed())}><Icon name="plus" size={16}/>新建连接</button></div></header>
    {error && <Notice tone="error">{error}</Notice>}
    {visibleProfiles.length>0 && <nav className="db-connections" aria-label="数据库连接">{visibleProfiles.map(p=>{
      const projectLabel = p.projectId ? (projects.data?.find(project=>project.id===p.projectId)?.name ?? '已关联项目') : '未关联项目';
      const showProject = hasMultipleProjects || visibleProfiles.some(other=>other.id!==p.id && other.name===p.name);
      return <button key={p.id} aria-pressed={p.id===profile?.id} title={p.projectId ? `${p.name} · ${projectLabel}` : p.name}
        onClick={()=>setSelected(p.id)}><Icon name="database" size={16}/>{p.name}{p.managedSandboxId && <span className="db-sandbox-badge">本地 DB</span>}{showProject &&
          <small>{projectLabel}</small>}</button>;
    })}</nav>}
    {profile ? <ConnectionBrowser key={JSON.stringify({...profile,projectId:undefined,credentialRevision})} profile={profile} profiles={visibleProfiles} project={projects.data?.find(p=>p.id===profile.projectId)} view={view} setView={setView} edit={()=>setEditing(profile)}/> : loaded && <div className="db-empty"><Icon name="database" size={40}/><h2>{workspaceScope ? '当前项目还没有关联数据库连接' : '还没有数据库连接'}</h2><p>{workspaceScope ? '可以为本项目组新建 PostgreSQL 连接，或将已有的未关联连接一键绑定到主项目。' : '添加 PostgreSQL 连接以浏览表和数据。'}</p>
      {workspaceScope && (
        <div className="field-row">
          <button type="button" className="btn btn-primary btn-sm" onClick={()=>setEditing(createSeed())}><Icon name="plus" size={14}/>新建本项目连接</button>
          {bindableProfiles.map(item => (
            <button key={item.id} type="button" className="btn btn-secondary btn-sm" onClick={()=>void bindToPrimary(item)}>
              <Icon name="link" size={14}/>绑定「{item.name}」
            </button>
          ))}
        </div>
      )}
    </div>}
    {sandboxOpen && <DatabaseSandboxDialog profiles={profiles} defaultSourceId={profile?.managedSandboxId ? undefined : profile?.id}
      onProfilesChanged={rows=>setProfiles(rows)} onSelectProfile={id=>setSelected(id)} close={()=>setSandboxOpen(false)}/>}
    {manual && <DatabaseAccessDialog initial={manual==='overview'?'':manual.id} overview={manual==='overview'} manualProfile={manual==='overview'?undefined:manual} close={()=>setManual(undefined)}/>}
    {editing && <ConnectionForm initial={editing} existing={profiles.some(p=>p.id===editing.id)} projects={projects.data??[]} close={()=>setEditing(undefined)}
      saved={(rows,passwordChanged)=>{
        if(passwordChanged && editing.id===profile?.id)setCredentialRevision(value=>value+1);
        setProfiles(rows);setSelected(editing.id);setEditing(undefined);
      }}/>}
  </div></main>;
}
