import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {McpClientSetupDialog} from '../components/mcp-client-setup';
import type {McpClientSetupInput} from '../../contracts/mcp-client-setup';
import {defaultMcpCredentialId,tableKey,type McpConnectionState,type AccessClientSession,type AccessSessionIdentity,type AccessAction,type ScriptRun,type ScriptRunCard,type ScriptRunAudit,type AccessAudit,type AccessGrant,type AccessExtension,type ApprovedTable,type RequestedTable,type AccessReply,type AccessResult,type UpdateProposal} from '../../contracts/database-access';
import type {DatabaseProfile} from '../../contracts/database';
import {quoteShellArgument} from '../../contracts/terminal-shell-argument';
import {api} from '../lib/bridge';
import {useLive} from '../lib/live';
import {listAllProjects} from '../lib/projects';
import {FileDiff} from '../components/file-diff';
import {Icon} from '../components/icon';
import {Dialog,Notice} from '../components/ui';

const call=(operation:AccessAction)=>api.database!.request({kind:'agentAccess',operation});
const label={pending:'待审批',active:'已授权',denied:'已拒绝',revoked:'已撤销',released:'已归还',expired:'已过期'};
const date=(n:number)=>new Date(n).toLocaleString();
type ColumnCatalog=Map<string,string[]>;
function ScopeApproval({requested,writable,catalog,busy,extension,issuing=false,valid=true,existing=[],approve,deny}:{requested:RequestedTable[];writable:Set<string>;catalog:ColumnCatalog;busy:boolean;extension?:boolean;issuing?:boolean;valid?:boolean;existing?:ApprovedTable[];
  approve:(tables:ApprovedTable[],minutes:15|60)=>void;deny:()=>void}){
  const [selected,setSelected]=useState<string[]>(()=>issuing?[]:requested.map(tableKey));
  const [readOnly,setReadOnly]=useState<string[]>(()=>issuing?requested.map(tableKey):[]);
  const [choices,setChoices]=useState<Record<string,string[]|undefined>>(()=>Object.fromEntries(requested.map(t=>[tableKey(t),t.columns])));
  const current=new Map(existing.map(t=>[tableKey(t),t]));
  const approved:ApprovedTable[]=[];
  let emptySelection=false;
  for(const t of requested){
    const key=tableKey(t),old=current.get(key),columns=choices[key];
    if(!selected.includes(key))continue;
    if(columns && !columns.length){emptySelection=true;continue;}
    const propose=!columns && t.mode==='propose_update' && writable.has(key) && !readOnly.includes(key);
    if(old && !(propose && old.mode!=='propose_update') && !(old.columns && (!columns || columns.some(c=>!old.columns!.includes(c)))))continue;
    approved.push({schema:t.schema,name:t.name,...(propose?{mode:'propose_update' as const}:{}),...(columns?{columns}:{})});
  }
  const [minutes,setMinutes]=useState<15|60>(15);
  return <>
      <fieldset className="db-task-scope"><legend>{issuing?'可读取的表和字段':extension?'本次追加范围':'本次任务权限'}</legend>{requested.map(t=>{
        const key=tableKey(t),name=t.schema+'.'+t.name,old=current.get(key);
        const upgrade=!!old && t.mode==='propose_update' && !old.columns,blocked=upgrade&&!writable.has(key);
        const columns=choices[key],available=t.columns??catalog.get(key)??[];
        const setColumns=(value:string[]|undefined)=>setChoices({...choices,[key]:value});
        return <div className="db-task-table" key={key}><label>
          <input type="checkbox" disabled={blocked} checked={!blocked&&selected.includes(key)} onChange={e=>setSelected(e.target.checked?[...selected,key]:selected.filter(k=>k!==key))}/>
          <code>{name}</code></label>
          {upgrade?<small>{blocked?'表禁止写入':'仅读取 → 可提议更新（逐条审批）'}</small>:!columns&&t.mode==='propose_update'&&writable.has(key)?<select className="input" aria-label={name+' 的任务权限'} disabled={!selected.includes(key)} value={readOnly.includes(key)?'read':'propose_update'}
            onChange={e=>setReadOnly(e.target.value==='read'?[...readOnly,key]:readOnly.filter(k=>k!==key))}>
            <option value="read">仅读取</option><option value="propose_update">读取、提议更新</option></select>:!issuing&&<small>{t.mode==='propose_update'&&!writable.has(key)?'仅读取 · 表禁止写入':'仅读取'}</small>}
          {!upgrade&&selected.includes(key)&&<div className="db-column-scope">
            {t.columns?<span>申请字段</span>:<label>读取范围<select className="input" aria-label={name+' 的读取范围'} value={columns?'columns':'whole'}
              onChange={e=>setColumns(e.target.value==='whole'?undefined:[])}><option value="whole">整张表</option><option value="columns">指定字段</option></select></label>}
            {columns&&<div role="group" aria-label={name+' 的字段'}>{available.map(c=><label key={c}><input type="checkbox" checked={columns.includes(c)}
              onChange={e=>setColumns(e.target.checked?[...columns,c]:columns.filter(v=>v!==c))}/><code>{c}</code></label>)}</div>}
          </div>}
          {t.reason&&<small className="db-task-reason">{t.reason}</small>}
        </div>;
      })}</fieldset>
      <div className="db-access-actions">{!extension&&<select className="input" aria-label="授权时长" value={minutes} onChange={e=>setMinutes(e.target.value==='60'?60:15)}>
        <option value={15}>15 分钟</option><option value={60}>1 小时</option></select>}
        <button className="btn btn-secondary btn-sm" disabled={busy} onClick={deny}>{issuing?'取消':extension?'拒绝追加':'拒绝'}</button>
        <button className="btn btn-primary btn-sm" disabled={busy||!valid||emptySelection||!approved.length||approved.length>32} onClick={()=>approve(approved,minutes)}>{issuing?(approved.some(t=>t.mode==='propose_update')?'签发审批更新连接':'签发只读连接'):extension?'批准追加权限':'批准任务权限'}</button></div>
  </>;
}
type IssueCatalog=Extract<AccessReply,{kind:'readonlyCatalog'}>;
function SavedAccountWrites({tables,busy,valid,issue,cancel,request=false,updateOnly=false}:{request?:boolean;updateOnly?:boolean;tables:IssueCatalog['accountUpdateTables'];busy:boolean;valid:boolean;
  issue:(tables:Extract<AccessAction,{action:'issueReviewedAccount'}>['tables'],minutes:15|60)=>void;cancel:()=>void}){
  const [selected,setSelected]=useState<Record<string,string[]>>(()=>request?Object.fromEntries(tables.map(t=>[t.oid,t.columnNames])):{}),[minutes,setMinutes]=useState<15|60>(15);
  const enabled=tables.filter(t=>t.reviewable);
  const scope=enabled.map(t=>({schema:t.schema,name:t.name,oid:t.oid,columns:t.columnNames.filter(c=>selected[t.oid]?.includes(c))})).filter(t=>t.columns.length);
  return <>
    <fieldset className="db-task-scope"><legend>允许申请更新的字段</legend>
      {enabled.length?enabled.map(t=><div key={t.oid} className="db-task-table"><code>{t.schema}.{t.name}</code>
        <div className="db-column-scope"><div role="group" aria-label={t.schema+'.'+t.name+' 的可更新字段'}>{t.columnNames.map(c=>
          <label key={c}><input type="checkbox" checked={selected[t.oid]?.includes(c)??false} onChange={e=>{
            const current=selected[t.oid]??[];
            setSelected({...selected,[t.oid]:e.target.checked?[...current,c]:current.filter(v=>v!==c)});
          }}/>{c}</label>)}</div></div></div>):<small>请先在表写入策略中选择「写入需确认」。</small>}
    </fieldset>
    <div className="db-access-actions">
      <select className="input" aria-label="授权时长" value={minutes} onChange={e=>setMinutes(e.target.value==='60'?60:15)}>
        <option value={15}>15 分钟</option><option value={60}>1 小时</option></select>
      <button className="btn btn-secondary btn-sm" disabled={busy} onClick={cancel}>{request?'拒绝':'取消'}</button>
      <button className="btn btn-primary btn-sm" disabled={busy||!valid||!scope.length||scope.length>32} onClick={()=>issue(scope,minutes)}>{updateOnly?'批准更新范围':request?'授权账号读取并批准更新范围':'签发审批更新连接'}</button>
    </div>
  </>;
}
function AccountGrantScope({grant}:{grant:AccessGrant}){
  const writes=grant.approved.filter(t=>t.updateColumns?.length);
  return <div>连接账号 <code>{grant.account}</code> · {grant.readGrantId ? '逐条审批更新' : '使用数据库已有读取权限'}
    {writes.map(t=><div key={tableKey(t)}>逐次审批更新 · <code>{t.schema}.{t.name}（{t.updateColumns!.join('、')}）</code></div>)}</div>;
}
const fieldText=(table:ApprovedTable)=>table.columns?' · '+table.columns.join('、'):'';
const scopeText=(tables:ApprovedTable[])=>tables.map(t=>t.schema+'.'+t.name+'（'+(t.mode==='propose_update'?'读取、提议更新':'读取')+fieldText(t)+'）').join('、');
const extensionLabels:Record<AccessExtension['status'],string>={approved:'已批准',denied:'已拒绝',closed:'已失效',pending:'待确认'};
const grantSource=(g:AccessGrant)=>g.source==='manual'?'手动签发':'MCP 申请';
const canClean=(g:AccessGrant)=>g.roleState==='cleanupPending' && ['revoked','released','denied','expired'].includes(g.status);
function roleStatus(g:AccessGrant){
  if(g.account)return '已有账号';
  if(!g.role)return '未签发';
  if(g.roleState==='removed')return '已清理';
  if(canClean(g))return '待清理';
  return g.status==='pending'?'待签发':'生效中';
}

function GrantOverview({grants,busy,open}:{grants:AccessGrant[];busy:boolean;open:(grant:AccessGrant)=>void}){
  const [search,setSearch]=useState(''),[pendingOnly,setPendingOnly]=useState(false);
  const term=search.trim().toLocaleLowerCase();
  const rows=grants.filter(g=>(!pendingOnly || canClean(g)) && g.purpose.toLocaleLowerCase().includes(term));
  return <section className="db-grant-overview">
    <div className="db-grant-tools"><label><Icon name="search" size={16}/>
      <input type="search" aria-label="搜索用途" placeholder="搜索用途" value={search} onChange={e=>setSearch(e.target.value)}/></label>
      <button className="btn btn-secondary btn-sm" aria-pressed={pendingOnly} onClick={()=>setPendingOnly(!pendingOnly)}>
        <Icon name={pendingOnly?'check':'filter'} size={14}/>待清理</button></div>
    {rows.length?<div className="db-grant-table"><table aria-label="全部临时授权"><thead><tr>
      <th>用途 / 来源</th><th>连接 / 库名</th><th>授权状态</th><th>角色状态</th></tr></thead>
      <tbody>{rows.map(g=><tr key={g.id}><td><button className="db-grant-link" disabled={busy} onClick={()=>open(g)}>{g.purpose}</button><small>{grantSource(g)}</small></td>
        <td>{g.connection}<small>{g.database}</small></td><td>{label[g.status]}</td><td>{roleStatus(g)}</td></tr>)}</tbody>
    </table></div>:<p>{!grants.length?'尚无临时授权。':term?'没有符合条件的授权。':'没有待清理的角色。'}</p>}
  </section>;
}
const relationLabels={r:'表',p:'分区表',v:'视图',m:'物化视图',f:'外部表'};
function AccountScopePreview({target}:{target:Extract<AccessAction,{action:'previewAccountScope'}>['target']}){
  const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [scope,setScope]=useState<Extract<AccessReply,{kind:'accountScope'}>>();
  const request=useRef(0);
  async function load(){
    const version=++request.current;
    setBusy(true);setError('');setScope(undefined);
    try{
      const reply=await call({action:'previewAccountScope',target});
      if(request.current===version && reply.kind==='accountScope')setScope(reply);
    }catch(e){if(request.current===version)setError(e instanceof Error?e.message:String(e));}
    finally{if(request.current===version)setBusy(false);}
  }
  return <section className="db-account-preview" aria-label="账号读取范围">
    <div className="db-preview-controls">
      <button className="btn btn-ghost btn-sm" aria-expanded={open} onClick={()=>{
        if(open)request.current++;else void load();
        setOpen(!open);
      }}><Icon name={open?'chevronDown':'chevronRight'} size={14}/>{open?'收起读取范围':'查看读取范围'}</button>
      {open&&<button className="btn btn-ghost btn-sm" disabled={busy} aria-label="刷新读取范围" onClick={()=>void load()}><Icon name="refresh" size={14}/>刷新</button>}
    </div>
    {open&&(busy?<small role="status">正在读取权限…</small>:error?<Notice tone="error">{error}</Notice>:scope?.relations.length?
      <div className="db-preview-list"><table aria-label="可读取的对象和字段"><thead><tr><th>对象</th><th>类型</th><th>可读字段</th></tr></thead>
        <tbody>{scope.relations.map(r=><tr key={tableKey(r)}><td><code>{r.schema}.{r.name}</code></td><td>{relationLabels[r.kind]}</td>
          <td><code>{r.columnNames.join('、')}</code></td></tr>)}</tbody></table></div>:<small>当前账号没有可读取的表或视图。</small>)}
  </section>;
}
function GrantClient({grant}:{grant:AccessGrant}){
  if(!grant.credential)return null;
  if(grant.status==='released' && grant.ended)return <span>{grant.credential.name}主动归还 · <time dateTime={new Date(grant.ended).toISOString()}>{date(grant.ended)}</time></span>;
  return <span>MCP 客户端 · {grant.credential.name}</span>;
}
function GrantTarget({grant}:{grant:AccessGrant}){
  return <div className="db-grant-target">
    <dl>{[['项目',grant.projectName??'未关联项目'],['连接',grant.connection],['库名',grant.database]].map(([label,value])=>
      <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    <small>{grant.destination}</small>
    <GrantClient grant={grant}/>
  </div>;
}
function GrantCard({grant,writable,catalog,busy,act,history}:{grant:AccessGrant;writable:Set<string>;catalog:ColumnCatalog;busy:boolean;act:(a:AccessAction)=>void;history:()=>void}){
  const [minutes,setMinutes]=useState<15|60>(15);
  const hasTaskScopes=grant.requested.some(t=>t.mode!==undefined);
  return <article id={'db-approval-'+grant.id} tabIndex={-1} className="db-access-card">
    <header><strong>{grant.purpose}</strong><span className="db-access-status">{label[grant.status]}</span></header>
    <GrantTarget grant={grant}/>
    {grant.account&&<AccountGrantScope grant={grant}/>}
    {grant.status==='pending'&&grant.account&&!grant.readGrantId&&<AccountScopePreview target={{grant:grant.id}}/>}
    {grant.status==='pending'&&grant.requestedUpdates?<SavedAccountWrites request updateOnly={!!grant.readGrantId} busy={busy} valid
      tables={grant.requestedUpdates.map(t=>({...t,columnNames:t.columns,reviewable:true}))}
      cancel={()=>act({action:'deny',id:grant.id})} issue={(tables,minutes)=>act({action:'approveUpdateScope',id:grant.id,tables,minutes})}/>
      :grant.status==='pending'&&grant.account?<div className="db-access-actions">
      <select aria-label="授权时长" className="input" value={minutes} onChange={e=>setMinutes(Number(e.target.value) as 15|60)}>
        <option value={15}>15 分钟</option><option value={60}>1 小时</option></select>
      <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>act({action:'deny',id:grant.id})}>拒绝</button>
      <button className="btn btn-primary btn-sm" disabled={busy} onClick={()=>act({action:'approveAccount',id:grant.id,minutes})}>批准使用账号</button>
    </div>:grant.status==='pending'?<>
      <ScopeApproval requested={grant.requested} catalog={catalog} writable={writable} busy={busy} deny={()=>act({action:'deny',id:grant.id})}
        approve={(tables,minutes)=>act({action:'approve',id:grant.id,tables,minutes})}/>
    </>:<>
      {!grant.account&&<small>{grant.approved.length?'已授权':'申请'} · {(grant.approved.length?grant.approved:grant.requested).map(t=>t.schema+'.'+t.name+(hasTaskScopes?'（'+(t.mode==='propose_update'?'读取、提议更新':'读取')+fieldText(t)+'）':'')).join('、')}</small>}
      {grant.role && <small>PostgreSQL 角色 · {roleStatus(grant)} <code>{grant.role}</code></small>}
      {grant.roleError && <small>{grant.roleError}</small>}
      {canClean(grant) && <button className="btn btn-secondary btn-sm db-access-back" disabled={busy} onClick={()=>act({action:'cleanup',id:grant.id})}>{grant.roleError?'重试角色清理':'清理角色'}</button>}
      {grant.expires&&grant.status==='active'&&<small>有效至 {date(grant.expires)}</small>}
      <div className="db-access-actions"><button className="btn btn-secondary btn-sm" onClick={history}>查询记录</button>
        {grant.status==='active'&&!grant.readGrantId&&<button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>act({action:'copyReadonlyUri',id:grant.id})}>复制只读连接串</button>}
        {grant.status==='active'&&grant.approved.some(t=>t.mode==='propose_update')&&<button className="btn btn-secondary btn-sm" disabled={busy}
          onClick={()=>act({action:'copyReviewedUri',id:grant.id})}>复制审批更新连接串</button>}
        {grant.status==='active'&&<button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>act({action:'revoke',id:grant.id})}>撤销授权</button>}</div>
    </>}
  </article>;
}
const valueText=(value:unknown)=>value===null?'NULL':JSON.stringify(value);
function UpdateCard({u,grant,busy,act,manual}:{manual?:boolean;u:UpdateProposal;grant:AccessGrant;busy:boolean;act:(a:AccessAction)=>void}){
  const disabled=busy||u.status!=='pending';
  return <article id={(manual?'db-manual-update-':'db-approval-')+u.id} tabIndex={-1} className="db-access-card db-update-card">
    <header><strong>审批单行更新</strong><span className="db-access-status">{u.status==='pending'?'待确认':'提交中'}</span></header>
    <div>{grant.purpose}{u.client?.application && " · "+u.client.application}</div><GrantTarget grant={grant}/>
    <div><code>{u.table.schema}.{u.table.name}</code> · {u.key.map(k=>k.column+' = '+valueText(k.value)).join('，')}</div>
    {u.message&&<strong>{u.message}</strong>}
    <div className="db-scroll"><table aria-label="字段变更"><thead><tr><th>字段</th><th>原值</th><th>新值</th></tr></thead>
      <tbody>{u.changes.map((f,i)=><tr key={f.column}><td>{f.column}</td><td>{valueText(u.before[i])}</td><td>{valueText(f.value)}</td></tr>)}</tbody></table></div>
    <code>{u.clientSql??u.sql}</code><small>绑定参数 {JSON.stringify(u.clientParams??u.params)}</small>
    <div className="db-access-actions"><button className="btn btn-secondary btn-sm" disabled={disabled} onClick={()=>act({action:'denyUpdate',id:u.id,revision:u.revision})}>拒绝修改</button>
      <button className="btn btn-primary btn-sm" disabled={disabled} onClick={()=>act({action:'approveUpdate',id:u.id,revision:u.revision})}>批准此次更新</button></div>
  </article>;
}
const scriptLabels:Record<ScriptRun['status'],string>={pending:'待确认',running:'运行中',stopping:'正在停止',stopped:'用户已停止',finished:'已完成',failed:'失败',denied:'已拒绝',cancelled:'授权已结束'};
function scriptCommand(run:ScriptRunAudit){
  return ['node','--',run.script,...run.args].map(arg=>/^[a-zA-Z0-9_./-]+$/.test(arg)?arg:quoteShellArgument(arg)).join(' ');
}
function ScriptCard({run,grant,busy,act}:{run:ScriptRunCard;grant:AccessGrant;busy:boolean;act:(a:AccessAction)=>void}){
  const review=run.review;
  return <article id={'db-approval-'+run.id} tabIndex={-1} className="db-access-card db-script-card">
    <header><strong>运行仓库脚本</strong><span className="db-access-status">{scriptLabels[run.status]}</span></header>
    <GrantTarget grant={grant}/>
    <div>本机工作目录 <code>{run.cwd}</code></div>
    <pre>{scriptCommand(run)}</pre>
    {review&&<div className="db-script-review" key={review.revision}>
      {review.previousSource!==undefined&&<>
        <strong role="status">入口脚本已更改，请确认新版</strong>
        <FileDiff before={review.previousSource} after={review.source} beforeLabel="上一版" afterLabel="当前版本"/>
      </>}
      <small>脚本以本机用户身份运行，可加载其他文件。本次校验仅覆盖入口脚本。</small>
      <details><summary>查看入口脚本源码</summary><pre tabIndex={0} aria-label="入口脚本源码">{review.source}</pre></details>
    </div>}
    {run.status==='pending'&&review&&<div className="db-access-actions">
      <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>act({action:'denyScript',id:run.id})}>拒绝运行</button>
      <button className="btn btn-primary btn-sm" disabled={busy} onClick={()=>act({action:'approveScript',id:run.id,revision:review.revision})}>{review.revision>1?'运行新版脚本':'运行脚本'}</button>
    </div>}
    {run.status==='running'&&<div className="db-access-actions">
      <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>act({action:'stopScript',id:run.id})}>停止脚本</button>
    </div>}
    {(run.stdout||run.stderr||typeof run.exitCode==='number')&&<details><summary>查看输出{typeof run.exitCode==='number'?' · 退出码 '+run.exitCode:''}</summary>
      {run.stdout&&<section><small>标准输出</small><pre>{run.stdout}</pre></section>}
      {run.stderr&&<section><small>标准错误</small><pre>{run.stderr}</pre></section>}</details>}
  </article>;
}
const sessionLabel=(session:AccessSessionIdentity)=>(session.application.trim()||'未提供')+' · '+session.id.slice(0,8);
function ClientSessionRow({client,grantId}:{client:AccessClientSession;grantId:string}){
  const [requested,setRequested]=useState<string>();
  const [feedback,setFeedback]=useState('');
  useEffect(()=>{
    if(!feedback)return;
    const timer=setTimeout(()=>setFeedback(''),4000);
    return ()=>clearTimeout(timer);
  },[feedback]);
  async function cancel(executionId:string){
    setRequested(executionId);
    setFeedback('');
    try{
      const reply=await call({action:'cancelClientQuery',id:grantId,clientId:client.id,executionId});
      if(reply.kind==='clientQueryCancellation' && reply.status==='finished')setFeedback('查询已结束');
    }catch(e){
      setRequested(undefined);
      setFeedback(e instanceof Error?e.message:String(e));
    }
  }
  const executionId=client.executionId;
  return <li>
    <header><strong>{client.application.trim()||'未提供'}</strong>
      <div className="db-access-actions"><span className="db-access-status">{client.sql!==undefined?'查询中':'空闲'}</span>
        {executionId&&<button key={executionId} className="btn btn-secondary btn-sm" disabled={requested===executionId}
          onClick={()=>void cancel(executionId)}>{requested===executionId?'正在取消…':'取消查询'}</button>}
      </div>
    </header>
    <small>连接于 <time dateTime={new Date(client.connected).toISOString()}>{date(client.connected)}</time></small>
    {client.sql!==undefined&&<pre>{client.sql}</pre>}
    {feedback&&<small role="status">{feedback}</small>}
  </li>;
}
function GrantSessions({grant}:{grant:AccessGrant}){
  const [sessions,setSessions]=useState<AccessClientSession[]>();
  const [error,setError]=useState('');
  const active=grant.status==='active';
  useEffect(()=>{
    if(!active)return;
    let open=true,timer:ReturnType<typeof setTimeout>;
    async function refresh(){
      try{
        const reply=await call({action:'sessions',id:grant.id});
        if(open && reply.kind==='accessSessions'){setSessions(reply.sessions);setError('');}
      }catch(e){if(open)setError(String(e));}
      finally{if(open)timer=setTimeout(refresh,1000);}
    }
    void refresh();
    return ()=>{open=false;clearTimeout(timer);};
  },[grant.id,active]);
  const rows=active?sessions:[];
  return <section className="db-access-card db-client-sessions" aria-label="当前客户端">
    <header><strong>当前客户端</strong>{rows&&!error&&<small>{rows.length} 个连接</small>}</header>
    {active&&error?<Notice tone="error">{error}</Notice>:rows?.length?<ul>{rows.map(client=><ClientSessionRow key={client.id} grantId={grant.id} client={client}/>)}</ul>:<small>{rows?'当前没有已连接的客户端':'正在获取连接…'}</small>}
  </section>;
}
function DatabaseWritePolicy({profile,server,busy,act}:{profile:string;server?:McpConnectionState;busy:boolean;act:(a:AccessAction)=>void}){
  const [key,setKey]=useState('');
  const policy=server?.policies.find(p=>tableKey(p.table)===key)??server?.policies[0];
  return <details onToggle={e=>{if(e.currentTarget.open&&!server)act({action:'loadPolicies',profile});}}>
    <summary>表写入策略</summary>
    {server?.target&&policy?<div className="db-access-actions db-write-policy"><select aria-label="策略目标表" className="input" value={tableKey(policy.table)} onChange={e=>setKey(e.target.value)}>
        {server.policies.map(p=><option key={tableKey(p.table)} value={tableKey(p.table)}>{p.table.schema}.{p.table.name}</option>)}</select>
        <select aria-label="写入策略" className="input" disabled={busy} value={policy.confirm?'confirm':'deny'}
          onChange={e=>act({action:'writePolicy',target:server.target!,table:policy.table,confirm:e.target.value==='confirm'})}>
          <option value="deny">禁止写入</option><option value="confirm">写入需确认</option></select></div>:<small>{server?'没有可配置的表':busy?'正在读取…':'展开后读取表目录'}</small>}
  </details>;
}
type CredentialOptions={id:string;label:string}[];
function CredentialForm({credential,options,busy,submit,cancel}:{credential?:{id:string;profiles:string[]|null};options:CredentialOptions;busy:boolean;submit:(action:AccessAction)=>void;cancel:()=>void}){
  const [name,setName]=useState('');
  const [restricted,setRestricted]=useState(credential?.profiles!=null);
  const [selected,setSelected]=useState<string[]>(credential?.profiles??[]);
  return <form className="db-credential-form" onSubmit={e=>{
    e.preventDefault();if(busy)return;
    const profiles=restricted?options.filter(p=>selected.includes(p.id)).map(p=>p.id):null;
    if(credential)submit({action:'setCredentialProfiles',credentialId:credential.id,profiles});
    else if(name.trim())submit({action:'createCredential',name:name.trim(),profiles});
  }}>
    {!credential&&<label>客户端名称<input className="input" maxLength={80} autoFocus value={name} onChange={e=>setName(e.target.value)}/></label>}
    <label>可申请的数据库<select className="input" value={restricted?'selected':'shared'} onChange={e=>setRestricted(e.target.value==='selected')}>
      <option value="shared">沿用共享列表</option><option value="selected">仅指定数据库</option></select></label>
    {restricted&&<div className="db-credential-options">{options.length?options.map(p=>
      <label key={p.id}><input type="checkbox" checked={selected.includes(p.id)} onChange={e=>setSelected(e.target.checked?[...selected,p.id]:selected.filter(id=>id!==p.id))}/>{p.label}</label>
    ):<small>当前没有共享数据库</small>}</div>}
    {credential&&<small>范围用于新申请和追加申请。已有授权可在授权列表中撤销。</small>}
    <div className="db-access-actions"><button type="button" className="btn btn-ghost btn-sm" onClick={cancel}>取消</button>
      <button className="btn btn-primary btn-sm" disabled={busy||(!credential&&!name.trim())}>{credential?'保存范围':'新增'}</button></div>
  </form>;
}
export function DatabaseAccessDialog({initial,target,manualProfile,overview=false,close}:{initial:string;overview?:boolean;manualProfile?:DatabaseProfile;target?:{id:string};close:()=>void}){
  const projects=useLive(listAllProjects,[listener=>api.projects.subscribe(listener)],[]);
  const [profiles,setProfiles]=useState<DatabaseProfile[]>([]),[selection,setSelection]=useState<string[]>();
  const [state,setState]=useState<Extract<AccessReply,{kind:'accessState'}>>(),[busy,setBusy]=useState(false);
  const [error,setError]=useState(''),[copied,setCopied]=useState<string>();
  const [setupCredential,setSetupCredential]=useState<{id:string;name:string}>();
  const setupClient=useCallback(async(setup:McpClientSetupInput,projectId?:string)=>{
    if(!projectId)throw new Error('请选择目标项目。');
    if(!setupCredential)throw new Error('请选择客户端凭据。');
    const reply=await call({action:'setupClient',credentialId:setupCredential.id,projectId,setup});
    if(reply.kind!=='clientSetup')throw new Error('未能读取客户端配置。');
    return reply.preview;
  },[setupCredential]);
  const [editingCredential,setEditingCredential]=useState<string>(),[confirmDisable,setConfirmDisable]=useState<string>();
  const [history,setHistory]=useState<{grant:AccessGrant;entries:AccessAudit[];scripts:ScriptRunAudit[]}>(),[result,setResult]=useState<{id:number;data:AccessResult}>();
  const [notice,setNotice]=useState('');
  const [sessionFilter,setSessionFilter]=useState('');
  const [draft,setDraft]=useState<Extract<AccessReply,{kind:'readonlyCatalog'}>>();
  const [purpose,setPurpose]=useState('');
  const [useAccount,setUseAccount]=useState(false),[accountMinutes,setAccountMinutes]=useState<15|60>(15);
  const [reviewAccount,setReviewAccount]=useState(false);
  const grants=state?.grants.filter(g=>manualProfile?g.source==='manual'&&g.profileId===manualProfile.id:g.source!=='manual');
  const [policyKey,setPolicyKey]=useState('');
  const [changingShare,setChangingShare]=useState<{id:string;checked:boolean}>();
  const [changingRestore,setChangingRestore]=useState<boolean>();
  const sharing=state?.endpoint?state.shared:selection??(state?.rememberMcp?state.shared:initial?[initial]:[]);
  const credentialOptions=profiles.filter(p=>sharing.includes(p.id)).map(p=>({
    id:p.id,label:[projects.data?.find(project=>project.id===p.projectId)?.name,p.name,p.database].filter(Boolean).join(' · ')
  }));
  function approvalScope(profileId:string){
    const policies=state?.endpoints.find(server=>server.profile===profileId)?.policies??[];
    const catalog:ColumnCatalog=new Map(policies.map(p=>[tableKey(p.table),p.columns??[]]));
    return {catalog,writable:new Set(policies.filter(p=>p.confirm).map(p=>tableKey(p.table)))};
  }
  const draftPolicies=reviewAccount?draft?.accountUpdateTables??[]:draft?.tables.filter(t=>t.canUpdate)??[];
  const draftPolicy=draftPolicies.find(t=>tableKey(t)===policyKey)??draftPolicies[0];
  const resultView=useRef<HTMLDivElement>(null);
  const revealed=useRef<typeof target>(undefined);
  useLayoutEffect(()=>{
    if(!target || target===revealed.current || history)return;
    const card=document.getElementById('db-approval-'+target.id);
    if(card){card.focus({preventScroll:true});card.scrollIntoView({block:'nearest'});revealed.current=target;}
  },[target,state,history]);
  useLayoutEffect(()=>{if(result)resultView.current?.scrollIntoView({block:'nearest'});},[result]);
  useEffect(()=>{
    let live=true;
    async function load(){try{const r=await call({action:'state'});if(live && r.kind==='accessState')setState(r);}catch(e){if(live)setError(String(e));}}
    void load();const off=api.database!.onAccessChanged(newRequest=>{if(newRequest && !overview){setHistory(undefined);setResult(undefined);}void load();});
    if(!overview)api.database!.request({kind:'list'}).then(r=>{if(live && r.kind==='profiles'){setProfiles(r.profiles);}},e=>{if(live)setError(String(e));});
    return ()=>{live=false;off();};
  },[overview]);
  const historyId=history?.grant.id;
  useEffect(()=>{
    if(!historyId)return;
    let current=true,version=0;
    const off=api.database!.onAccessChanged(async()=>{
      const request=++version;
      try{
        const reply=await call({action:'history',id:historyId});
        if(current && request===version && reply.kind==='accessHistory'){
          setHistory(h=>h?.grant.id===historyId?{...h,entries:reply.entries,scripts:reply.scripts}:h);
        }
      }catch(e){if(current && request===version)setError(String(e));}
    });
    return ()=>{current=false;off();};
  },[historyId]);
  async function act(op:AccessAction,grant?:AccessGrant){
    setBusy(true);setError('');setNotice('');
    try{
      const r=await call(op);
      if(r.kind==='accessState'){setState(r);if(op.action==='stop')setSelection(undefined);if(r.updateNotice)(r.updateNotice.failed?setError:setNotice)(r.updateNotice.message);setCopied(op.action==='copyConfig'?(op.credentialId??defaultMcpCredentialId):op.action==='copyProjectRules'?'rules-'+op.credentialId:undefined);
        if(op.action==='createCredential'||op.action==='setCredentialProfiles'||op.action==='stop')setEditingCredential(undefined);
        if(op.action==='disableCredential')setConfirmDisable(undefined);
        if(op.action==='copyReadonlyUri')setNotice('已复制临时只读连接串');if(op.action==='copyReviewedUri')setNotice('已复制审批更新连接串');}
      if(r.kind==='readonlyCatalog'){if(op.action==='readonlyCatalog'){setPurpose('');setUseAccount(!!r.account);setReviewAccount(false);setAccountMinutes(15);setPolicyKey('');}setDraft(r);}
      if(r.kind==='accessState'&&(op.action==='issueReadonly'||op.action==='issueSavedAccount'||op.action==='issueReviewedAccount')){setDraft(undefined);setNotice(op.action==='issueReviewedAccount' || op.action==='issueReadonly' && op.tables.some(t=>t.mode==='propose_update')?'已签发审批更新连接':'已签发临时只读连接');}
      if(r.kind==='accessHistory'&&grant){setHistory({grant,entries:r.entries,scripts:r.scripts});setResult(undefined);setSessionFilter('');}
      if(r.kind==='accessResult'&&op.action==='result')setResult({id:op.id,data:r.result});
    }catch(e){setError(String(e).replace(/^Error: Error invoking remote method '[^']+': Error: /,''));}
    finally{setBusy(false);}
  }
  const selectedGrant=history && (state?.grants.find(g=>g.id===history.grant.id)??history.grant);
  const byRun=new Map<string,AccessAudit[]>();
  const otherEntries:AccessAudit[]=[];
  const archivedSessions=new Map<string,AccessSessionIdentity>();
  for(const entry of history?.entries??[]){
    if(entry.session)archivedSessions.set(entry.session.id,entry.session);
    if(sessionFilter && entry.session?.id!==sessionFilter)continue;
    if(!entry.scriptRunId){otherEntries.push(entry);continue;}
    const group=byRun.get(entry.scriptRunId);
    if(group)group.push(entry);else byRun.set(entry.scriptRunId,[entry]);
  }
  const scripts=history?.scripts.filter(run=>!sessionFilter || byRun.has(run.id))??[];
  const driverDescriptions=sessionFilter?otherEntries.filter(e=>e.operation==='describe'):[];
  const visibleEntries=sessionFilter?otherEntries.filter(e=>e.operation!=='describe'):otherEntries;
  function renderEntry(e:AccessAudit){
    return <article key={e.id} className="db-access-card">
          <header><strong>{e.decision??(e.outcome==='running'?'读取中':e.outcome==='cancelled'?(e.rows?'已取消 · '+e.rows+' 行':'已取消'):e.outcome==='blocked'?'未执行':e.error?'查询中断或失败':e.rows+' 行')}</strong><small>{!e.error&&!e.scriptRunId&&(e.operation==='query'||!e.operation)?'查询 #'+e.id+' · ':''}{date(e.started)} · {e.elapsed} ms</small></header>
          {e.session&&!sessionFilter&&<small title={e.session.id}>客户端 · {sessionLabel(e.session)}</small>}
          {e.operation==='describe'?<details><summary>查看表结构查询</summary><code>{e.sql}</code></details>:<code>{e.sql}</code>}
          {e.comparison&&<small>{e.comparison.map(f=>f.column+' · '+valueText(f.before)+' → '+valueText(f.after)).join('，')}</small>}{e.executedSql&&<details><summary>实际执行的 SQL</summary><code>{e.executedSql}</code></details>}{e.role&&<small>{e.operation==='update'?'授权角色':'执行角色'} <code>{e.role}</code></small>}<small>参数 {JSON.stringify(e.params)}</small>{e.error&&e.error!==e.decision&&<small>{e.error}</small>}{(!e.error || e.rows>0)&&e.operation!=='transaction'&&
            <button className="btn btn-secondary btn-sm db-access-back" disabled={busy} onClick={()=>void act({action:'result',id:e.id})}>查看留档结果</button>}
          {result?.id===e.id&&result.data.more&&<small>本次仅返回部分行</small>}
          {result?.id===e.id&&(result.data.total??0)>100&&<div className="db-access-pages">
            <button className="btn btn-ghost btn-sm" disabled={busy||!result.data.offset} onClick={()=>void act({action:'result',id:e.id,offset:Math.max(0,(result.data.offset??0)-100)})}>上一页</button>
            <span>{(result.data.offset??0)+1}–{(result.data.offset??0)+result.data.rows.length} / {result.data.total} 行</span>
            <button className="btn btn-ghost btn-sm" disabled={busy||(result.data.offset??0)+100>=result.data.total!} onClick={()=>void act({action:'result',id:e.id,offset:(result.data.offset??0)+100})}>下一页</button>
          </div>}
          {result?.id===e.id&&<div ref={resultView} className="db-scroll"><table aria-label="留档结果"><thead><tr>{result.data.columns.map(c=><th key={c}>{c}</th>)}</tr></thead>
            <tbody>{result.data.rows.map((r,i)=><tr key={i}>{r.map((v,j)=><td key={j}>{v??'NULL'}</td>)}</tr>)}</tbody></table></div>}
        </article>;
  }
  if(setupCredential)return <McpClientSetupDialog projects={projects.data??[]} scope={'数据库 MCP · '+setupCredential.name} setup={setupClient} close={()=>setSetupCredential(undefined)}/>;
  return <Dialog wide title={history?(overview?'授权详情':'查询记录'):overview?'临时授权总览':draft?(reviewAccount?'创建审批更新连接':'创建临时只读连接'):manualProfile?'临时只读连接':'AI 数据库访问'} closeLabel="关闭" onClose={()=>{if(!busy)close();}}>
    {selectedGrant&&<div className="db-access-heading"><button className="btn btn-ghost btn-sm db-access-back" onClick={()=>setHistory(undefined)}>← 返回授权列表</button>
        <strong>{selectedGrant.purpose}</strong>{selectedGrant.credential&&<small><GrantClient grant={selectedGrant}/></small>}<small>{selectedGrant.connection} · {selectedGrant.database} · {label[selectedGrant.status]}{selectedGrant.status!=='released'&&' · '+date(selectedGrant.created)}</small></div>}
    <div className="db-access-body">{notice&&<small role="status">{notice}</small>}{error&&<Notice tone="error">{error}</Notice>}
      {overview&&state&&<div hidden={!!history}><GrantOverview grants={state.grants} busy={busy} open={g=>void act({action:'history',id:g.id},g)}/></div>}
      {!history&&!overview&&state?.updates.filter(u=>!manualProfile || grants?.some(g=>g.id===u.grantId)).map(u=>
        <UpdateCard key={u.id} manual={!!manualProfile} u={u} grant={state.grants.find(g=>g.id===u.grantId)!} busy={busy} act={act}/>)}
      {history?<>
        {overview&&selectedGrant&&<section className="db-access-card">
          <header><strong>{grantSource(selectedGrant)}</strong><small>{selectedGrant.destination}</small></header>
          {selectedGrant.account?<AccountGrantScope grant={selectedGrant}/>:<><div>{selectedGrant.approved.length?'获准范围':'申请范围'} · {scopeText(selectedGrant.approved.length?selectedGrant.approved:selectedGrant.requested)}</div>
          <small>角色 · {roleStatus(selectedGrant)} {selectedGrant.role&&<code>{selectedGrant.role}</code>}</small></>}
          {selectedGrant.roleError&&<Notice tone="error">{selectedGrant.roleError}</Notice>}
          {selectedGrant.status==='active'&&<button className="btn btn-secondary btn-sm db-access-back" disabled={busy}
            onClick={()=>void act({action:'revoke',id:selectedGrant.id})}>撤销授权</button>}
          {canClean(selectedGrant)&&<button className="btn btn-secondary btn-sm db-access-back" disabled={busy}
            onClick={()=>void act({action:'cleanup',id:selectedGrant.id})}>{selectedGrant.roleError?'重试角色清理':'清理角色'}</button>}
        </section>}
        {selectedGrant?.source==='manual' && selectedGrant.expires && <section className="db-access-card" aria-label="连接有效期">
          <header><strong>连接有效期</strong>
            {selectedGrant.status==='active'&&<div className="db-access-actions">{([15,60] as const).map(minutes=><button key={minutes} className="btn btn-secondary btn-sm" disabled={busy}
              onClick={()=>void act({action:'renewReadonly',id:selectedGrant.id,minutes})}>延长 {minutes} 分钟</button>)}</div>}
          </header>
          <div>{date(selectedGrant.expires)}</div>
          {!!selectedGrant.renewals?.length&&<details className="db-extension-history"><summary>续期记录（{selectedGrant.renewals.length}）</summary>
            {selectedGrant.renewals.slice().reverse().map(r=><section className="db-extension-history" key={r.expires}>
              <small>{date(r.at)} 手动续期</small><div>{date(r.previousExpires)} → {date(r.expires)}</div>
            </section>)}
          </details>}
        </section>}
        {selectedGrant&&(selectedGrant.role||selectedGrant.account)&&<GrantSessions key={selectedGrant.id} grant={selectedGrant}/>}
        {!!history.grant.extensions?.length&&<article className="db-access-card">
          <header><strong>任务授权记录</strong></header>
          <div>首次授权 · {date(history.grant.decided??history.grant.created)}</div><small>{scopeText(history.grant.initialApproved??history.grant.approved)}</small>
          {history.grant.extensions.map(e=><section key={e.id} className="db-extension-history">
            <strong>追加权限 · {extensionLabels[e.status]}</strong><small>{date(e.decided??e.created)}</small>
            <div>{e.evidence}</div><small>申请 · {scopeText(e.requested)}</small>{e.approved.length>0&&<small>获准 · {scopeText(e.approved)}</small>}
          </section>)}</article>}
        {archivedSessions.size>0&&<label className="db-audit-session-filter"><strong>查询记录</strong>
          <select className="input" aria-label="按客户端会话筛选" value={sessionFilter} disabled={busy} onChange={e=>{setSessionFilter(e.target.value);setResult(undefined);}}>
            <option value="">全部会话</option>
            {[...archivedSessions.values()].sort((a,b)=>b.connected-a.connected).map(session=><option key={session.id} value={session.id}
              title={session.id}>{sessionLabel(session)}</option>)}
          </select></label>}
        {scripts.length>0&&<h3>脚本运行</h3>}
        {scripts.map(run=>{
          const entries=byRun.get(run.id)??[];
          const queries=entries.filter(e=>e.operation!=='describe'),descriptions=entries.filter(e=>e.operation==='describe');
          const decision=run.decision==='approved'?'已批准':run.decision==='denied'?'已拒绝':scriptLabels[run.status];
          return <details key={run.id} className="db-access-card db-run-history" data-run-id={run.id}>
            <summary><span><code>{scriptCommand(run)}</code><small>{date(run.created)}</small></span>
              <span className="db-run-outcome">{run.status==='stopped'?scriptLabels.stopped:decision} · 执行 {run.started?1:0} 次</span></summary>
            <div className="db-run-context"><small>本机工作目录 <code>{run.cwd}</code></small>
              {run.decision==='approved'&&<small>{run.status==='stopped'?'已批准 · 用户已停止':scriptLabels[run.status]}{typeof run.exitCode==='number'?' · 退出码 '+run.exitCode:''}</small>}
            </div>
            {queries.map(renderEntry)}
            {descriptions.length>0&&<details className="db-run-descriptions"><summary>驱动语句描述（{descriptions.length}）</summary>{descriptions.map(renderEntry)}</details>}
          </details>;
        })}
        {scripts.length>0&&otherEntries.length>0&&<h3>其他查询记录</h3>}
        {!history.entries.length&&!history.scripts.length&&<p>此授权尚无查询记录。</p>}
        {visibleEntries.map(renderEntry)}
        {driverDescriptions.length>0&&<details className="db-run-descriptions"><summary>驱动语句描述（{driverDescriptions.length}）</summary>{driverDescriptions.map(renderEntry)}</details>}
        </>:overview?null:manualProfile?<>
        {draft?<div className="db-manual-form">
          <div className="db-access-heading"><strong>{draft.connection} · {draft.database}</strong><small>{draft.destination}</small></div>
          <label>用途<input className="input" autoFocus maxLength={500} placeholder="例如：核对 QA 订单状态" value={purpose} onChange={e=>setPurpose(e.target.value)}/></label>
          {!draft.account&&draft.accountUpdateTables.length>0&&<label>执行身份<select className="input" aria-label="执行身份" value={reviewAccount?'saved':'managed'}
            onChange={e=>{setReviewAccount(e.target.value==='saved');setPolicyKey('');}}>
            <option value="managed">临时数据库角色</option><option value="saved">使用已有账号 · {manualProfile.user}</option>
          </select></label>}
          {reviewAccount&&<small>读取沿用 {manualProfile.user} 的数据库权限。更新需逐次确认。</small>}
          {!draft.account&&draftPolicy&&<details className="db-access-card"><summary>表写入策略</summary>
            <div className="db-access-actions db-write-policy"><select className="input" aria-label="策略目标表" value={tableKey(draftPolicy)} onChange={e=>setPolicyKey(e.target.value)}>
              {draftPolicies.map(t=><option key={tableKey(t)} value={tableKey(t)}>{t.schema}.{t.name}</option>)}</select>
              <select className="input" aria-label="写入策略" disabled={busy} value={draftPolicy.reviewable?'confirm':'deny'}
                onChange={e=>void act({action:'manualWritePolicy',profile:manualProfile.id,identity:draft.identity,
                  table:{schema:draftPolicy.schema,name:draftPolicy.name},oid:draftPolicy.oid,confirm:e.target.value==='confirm'})}>
                <option value="deny">禁止写入</option><option value="confirm">写入需确认</option></select></div></details>}
          {draft.account&&<label>读取范围<select aria-label="读取范围" className="input" value={useAccount?'account':'tables'}
            onChange={e=>setUseAccount(e.target.value==='account')}>
            <option value="account">按账号可读范围 · {draft.account}</option><option value="tables">指定表和字段</option>
          </select></label>}
          {useAccount&&<AccountScopePreview target={{profile:manualProfile.id,identity:draft.identity}}/>}
          {reviewAccount?<SavedAccountWrites tables={draft.accountUpdateTables} busy={busy} valid={!!purpose.trim()} cancel={()=>setDraft(undefined)}
            issue={(tables,minutes)=>void act({action:'issueReviewedAccount',profile:manualProfile.id,identity:draft.identity,purpose,tables,minutes})}/>:useAccount?<div className="db-access-actions">
            <select className="input" aria-label="授权时长" value={accountMinutes} onChange={e=>setAccountMinutes(e.target.value==='60'?60:15)}>
              <option value={15}>15 分钟</option><option value={60}>1 小时</option></select>
            <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>setDraft(undefined)}>取消</button>
            <button className="btn btn-primary btn-sm" disabled={busy||!purpose.trim()} onClick={()=>void act({action:'issueSavedAccount',
              profile:manualProfile.id,identity:draft.identity,purpose,minutes:accountMinutes})}>签发只读连接</button>
          </div>:<ScopeApproval issuing requested={draft.tables.map(({schema,name,reviewable})=>({schema,name,mode:reviewable?'propose_update':'read'}))} writable={new Set(draft.tables.filter(t=>t.reviewable).map(tableKey))}
            catalog={new Map(draft.tables.map(t=>[tableKey(t),t.columnNames]))} busy={busy} valid={!!purpose.trim()}
            deny={()=>setDraft(undefined)} approve={(tables,minutes)=>void act({action:'issueReadonly',profile:manualProfile.id,
              identity:draft.identity,purpose,minutes,tables:tables.map(({schema,name,columns,mode})=>({schema,name,columns,mode,
                oid:draft.tables.find(t=>t.schema===schema&&t.name===name)!.oid}))})}/>}
        </div>:<>
          <div className="db-manual-header"><strong>{manualProfile.name} · {manualProfile.database}</strong>
            <button className="btn btn-primary btn-sm" disabled={busy} onClick={()=>void act({action:'readonlyCatalog',profile:manualProfile.id})}>创建临时连接</button></div>
          {grants?.length?grants.map(g=><GrantCard key={g.id} grant={g} {...approvalScope(g.profileId)} busy={busy} act={act} history={()=>void act({action:'history',id:g.id},g)}/>)
            :state&&<p>此连接尚未签发临时只读连接。</p>}
        </>}
      </>:<>
        {state?.grants.flatMap(g=>(g.extensions??[]).filter(e=>e.status==='pending'&&g.status==='active').map(e=>
          <article key={e.id} id={'db-approval-'+e.id} tabIndex={-1} className="db-access-card">
            <header><strong>{e.requested.every(t=>t.columns && g.approved.some(a=>tableKey(a)===tableKey(t)))?'追加字段权限':'追加表权限'}</strong><span className="db-access-status">待审批</span></header>
            <GrantTarget grant={g}/><div>{g.purpose}</div>
            <small>已授权 · {scopeText(g.approved)}</small><div>{e.evidence}</div>
            <ScopeApproval extension {...approvalScope(g.profileId)} existing={g.approved} requested={e.requested} busy={busy}
              deny={()=>void act({action:'denyExtension',id:g.id,extension:e.id})}
              approve={tables=>void act({action:'approveExtension',id:g.id,extension:e.id,tables})}/>
          </article>))}
        {state?.scripts.slice().reverse().map(run=><ScriptCard key={run.id} run={run} grant={state.grants.find(g=>g.id===run.grantId)!} busy={busy} act={act}/>)}
        <section className="db-access-card" aria-label="本地 MCP">
          <header><strong>独立数据库 MCP</strong><span className="db-access-status">{state?.endpoint?'运行中':'未启用'}</span></header>
          {state?.endpoint&&<code>{state.endpoint}</code>}
          <label className="db-mcp-restore"><input type="checkbox" disabled={!state||busy} checked={changingRestore??!!state?.rememberMcp}
            onChange={e=>{
              const enabled=e.target.checked;setChangingRestore(enabled);
              void act({action:'rememberMcp',enabled,profiles:sharing}).finally(()=>setChangingRestore(undefined));
            }}/>下次打开工作台时恢复 MCP</label>
          {state?.restoreError&&<Notice tone="error">{state.restoreError}</Notice>}
          {state?.endpoint&&<section className="db-mcp-credentials" aria-label="客户端凭据">
            <header><strong>客户端凭据</strong><button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>{setConfirmDisable(undefined);setEditingCredential('new');}}>新增客户端</button></header>
            {editingCredential==='new'&&<CredentialForm options={credentialOptions} busy={busy} submit={act} cancel={()=>setEditingCredential(undefined)}/>}
            {state.credentials.map(c=><div className="db-mcp-credential" key={c.id} role="group" aria-label={c.name}>
              <div className="db-mcp-credential-row"><div className="db-credential-summary"><strong>{c.name}</strong>{c.enabled&&<small>{c.profiles===null?'沿用共享列表':'已指定 '+credentialOptions.filter(p=>c.profiles?.includes(p.id)).length+' 个数据库'}</small>}</div>{c.enabled?<div className="db-access-actions">
                <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>setSetupCredential(c)}>连接 AI 客户端</button>
                <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>void act({action:'copyConfig',credentialId:c.id})}>{copied===c.id?'已复制配置':c.id===defaultMcpCredentialId?'复制客户端配置':'复制配置'}</button>
                <button className="btn btn-secondary btn-sm" disabled={busy} title="复制可粘贴到 AGENTS.md 的 Markdown" onClick={()=>void act({action:'copyProjectRules',credentialId:c.id})}>{copied==='rules-'+c.id?'已复制规则':'复制项目规则'}</button>
                <button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>{setConfirmDisable(undefined);setEditingCredential(c.id);}}>设置范围</button>
                <button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>{setEditingCredential(undefined);setConfirmDisable(c.id);}}>停用</button></div>:<small>已停用</small>}</div>
              {c.enabled&&editingCredential===c.id&&<CredentialForm credential={c} options={credentialOptions} busy={busy} submit={act} cancel={()=>setEditingCredential(undefined)}/>}
              {c.enabled&&confirmDisable===c.id&&<div className="db-mcp-credential-confirm">
                <span>停用「{c.name}」并撤销它的全部临时连接？</span><div className="db-access-actions">
                <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>setConfirmDisable(undefined)}>取消</button>
                <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>void act({action:'disableCredential',credentialId:c.id})}>确认停用</button></div></div>}
            </div>)}</section>}
          <div className="db-access-actions">{state?.endpoint?<button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>act({action:'stop'})}>停止 MCP</button>:
            <button className="btn btn-primary btn-sm" disabled={!state||busy} onClick={()=>act({action:'start',profiles:sharing})}>启用 MCP</button>}</div>
        </section>
        <section className="db-access-card db-mcp-databases" aria-label="允许客户端申请的数据库">
          <header><strong>允许客户端申请的数据库</strong></header>
          {profiles.map(p=>{
            const project=p.projectId?(projects.data?.find(project=>project.id===p.projectId)?.name??'已关联项目'):undefined;
            return <div key={p.id} className="db-mcp-database"><label>
            <input type="checkbox" aria-label={[project,p.name,p.database].filter(Boolean).join(' · ')} checked={changingShare?.id===p.id?changingShare.checked:sharing.includes(p.id)} disabled={busy}
              onChange={e=>{const checked=e.target.checked;
                if(state?.endpoint){
                  setChangingShare({id:p.id,checked});
                  void act({action:checked?'shareDatabase':'unshareDatabase',profile:p.id}).finally(()=>setChangingShare(undefined));
                }
                else {
                  const profiles=checked?[...sharing,p.id]:sharing.filter(id=>id!==p.id);
                  if(state?.rememberMcp){setSelection(undefined);void act({action:'rememberMcp',enabled:true,profiles});}
                  else setSelection(profiles);
                }
              }}/><strong>{p.name}</strong>{project&&<small>{project}</small>}<code>{p.database}</code></label>
            {state && (state.shared.includes(p.id) || state.endpoints.some(ep=>ep.profile===p.id))&&<DatabaseWritePolicy profile={p.id} server={state.endpoints.find(s=>s.profile===p.id)} busy={busy} act={act}/>}
          </div>;})}
        </section>
        <h3>访问申请</h3>{grants?.length?grants.map(g=><GrantCard key={g.id} grant={g} {...approvalScope(g.profileId)} busy={busy} act={act} history={()=>void act({action:'history',id:g.id},g)}/>):<p>尚未收到访问申请。</p>}
      </>}
    </div>
  </Dialog>;
}
