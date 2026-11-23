import {useEffect,useRef,useState} from 'react';
import type {DatabaseProfile,DbReply,DbRequest} from '../../contracts/database';
import {sshEndpoint} from '../../contracts/ssh';
import {api} from '../lib/bridge';
import {Notice} from '../components/ui';

import {SavedSqlActions} from './database-saved-sql';

type Limit=Extract<DbRequest,{kind:'sql'}>['limit'];
const drafts=new Map<string,string>();

export function SqlEditor({session,profile}:{session:string;profile:DatabaseProfile}){
  const request=api.database!.request;
  const target=JSON.stringify([profile.id,profile.database,profile.host,profile.port,profile.user,profile.ssh && sshEndpoint(profile.ssh)]);
  const [sql,setSql]=useState(()=>drafts.get(target)??''),[limit,setLimit]=useState<Limit>(100);
  const [result,setResult]=useState<Extract<DbReply,{kind:'sql'}>>(),[error,setError]=useState('');
  const [status,setStatus]=useState<'idle'|'running'|'stopping'|'cancelled'>('idle');
  const editor=useRef<HTMLTextAreaElement>(null);
  function updateDraft(value:string){setSql(value);drafts.set(target,value);}
  const current=useRef<string|undefined>(undefined);
  useEffect(()=>()=>{const run=current.current;current.current=undefined;
    if(run)void request({kind:'cancelSql',session,run}).catch(()=>{});
  },[session,request]);

  async function execute(){
    if(current.current || !sql.trim())return;
    const run=crypto.randomUUID();current.current=run;
    setStatus('running');setResult(undefined);setError('');
    try{
      const reply=await request({kind:'sql',session,run,sql,limit});
      if(current.current!==run)return;
      if(reply.kind==='sql')setResult(reply);
      setStatus(reply.kind==='cancelled'?'cancelled':'idle');
    }catch(e){
      if(current.current===run){setError(String(e).replace(/^Error: (Error invoking remote method '[^']+': (Error: )?)?/,''));setStatus('idle');}
    }finally{if(current.current===run)current.current=undefined;}
  }
  async function cancel(){
    const run=current.current;if(!run)return;
    setStatus('stopping');
    try{await request({kind:'cancelSql',session,run});}
    catch{if(current.current===run){setStatus('running');setError('取消失败，请重试。');}}
  }
  const busy=status==='running' || status==='stopping';
  return <section className="db-sql" aria-label="只读 SQL 查询">
    <textarea ref={editor} className="db-sql-input" aria-label="SQL 草稿" spellCheck={false} maxLength={262144}
      placeholder="输入 SQL 查询…" value={sql} onChange={e=>updateDraft(e.target.value)}
      onKeyDown={e=>{if((e.metaKey || e.ctrlKey) && e.key==='Enter' && !e.nativeEvent.isComposing){
        e.preventDefault();if(!e.repeat)void execute();
      }}}/>
    <div className="db-sql-tools"><SavedSqlActions target={target} location={profile.name+' · '+profile.database} sql={sql} fill={value=>{
      updateDraft(value);
      requestAnimationFrame(()=>{editor.current?.focus();editor.current?.setSelectionRange(value.length,value.length);});
    }}/><label>最多返回 <select className="input" value={limit} disabled={busy}
      onChange={e=>setLimit(Number(e.target.value) as Limit)}>{[50,100,500].map(n=><option key={n} value={n}>{n} 行</option>)}</select></label>
      {busy?<button className="btn btn-secondary btn-sm" disabled={status==='stopping'} onClick={()=>void cancel()}>取消查询</button>:
        <button className="btn btn-primary btn-sm" disabled={!sql.trim()} onClick={()=>void execute()}>执行 <kbd>⌘↵</kbd></button>}</div>
    {error && <Notice tone="error">{error}</Notice>}
    {(result || status!=='idle') && <p className="db-sql-status" role="status">{result?(result.more?'仅显示前 '+result.rows.length+' 行':'返回 '+result.rows.length+' 行'):
      status==='cancelled'?'查询已取消':status==='stopping'?'正在取消…':'正在查询…'}</p>}
    {result && <div className="db-scroll"><table aria-label="SQL 查询结果"><thead><tr>{result.columns.map((name,i)=><th scope="col" key={i}>{name}</th>)}</tr></thead>
      <tbody>{result.rows.map((row,i)=><tr key={i}>{row.map((v,j)=><td key={j} title={v??'NULL'}>{v===null?<em>NULL</em>:v}</td>)}</tr>)}</tbody></table></div>}
  </section>;
}
