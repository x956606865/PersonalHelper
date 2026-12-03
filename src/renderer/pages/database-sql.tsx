import {useEffect,useMemo,useRef,useState} from 'react';
import type {DatabaseProfile,DbReply,DbRequest,SchemaSnapshot} from '../../contracts/database';
import {api} from '../lib/bridge';
import {Notice,useToast} from '../components/ui';
import {Icon} from '../components/icon';

import {PlanParameters} from './database-statement-plan';
import {PlanTable} from './database-plan-table';
import {SqlDraftInput} from './database-sql-input';
import {queryAt,statementRanges} from './database-sql-statements';
import {SqlHistoryDialog} from './database-history';
import {SavedSqlActions} from './database-saved-sql';

type Limit=Extract<DbRequest,{kind:'sql'}>['limit'];
export interface EditorConnection {connect:()=>Promise<void>;session:string;profile:DatabaseProfile;schemas:string[];snapshot?:SchemaSnapshot}
export function SqlEditor({connect,session,profile,schemas,snapshot,target,formId,tabName,sql,start,end,updateDraft,onBusy}:EditorConnection & {
  target:string;formId:string;tabName:string;sql:string;start:number;end:number;updateDraft:(value:string,start:number,end:number)=>void;onBusy:(busy:boolean)=>void;
}){
  const request=api.database!.request;
  const [limit,setLimit]=useState<Limit>(10);
  const [result,setResult]=useState<Extract<DbReply,{kind:'sql'}> & {source:string}>(),[error,setError]=useState('');
  const [plan,setPlan]=useState<{source:string;data:Extract<DbReply,{kind:'plan'}>}>();
  const [parameters,setParameters]=useState<{source:string;types:string[]}>();
  const [status,setStatus]=useState<'idle'|'running'|'planning'|'fullExport'|'stopping'|'cancelled'>('idle');
  const [history,setHistory]=useState(false);
  const [exporting,setExporting]=useState(false);
  const toast=useToast();
  async function exportCsv(){
    if(!result || exporting)return;
    setExporting(true);
    try{
      const reply=await request({kind:'exportCsv',name:tabName,columns:result.columns,rows:result.rows});
      if(reply.kind==='csvExport' && reply.saved)toast('success','已导出 '+result.rows.length+' 行');
    }catch(e){toast('error','CSV 导出失败。'+String(e).replace(/^Error: (Error invoking remote method '[^']+': (Error: )?)?/,''));}
    finally{setExporting(false);}
  }
  const editor=useRef<HTMLTextAreaElement>(null);
  const ranges=useMemo(()=>statementRanges(sql),[sql]);
  const activeSql=queryAt(sql,ranges,start,end);
  function fillDraft(value:string){
    updateDraft(value,value.length,value.length);
    requestAnimationFrame(()=>{editor.current?.focus();editor.current?.setSelectionRange(value.length,value.length);});
  }
  const current=useRef<string|undefined>(undefined);
  const waitingForConnection=useRef(false);
  useEffect(()=>()=>{const run=current.current;current.current=undefined;
    if(run && !waitingForConnection.current)void request({kind:'cancelSql',session,run}).catch(()=>{});
  },[session,request]);

  async function execute(kind:'sql'|'explain'|'exportFullCsv'='sql',samples?:string[]){
    const source=kind==='exportFullCsv'?result?.source:queryAt(sql,ranges,editor.current?.selectionStart??start,editor.current?.selectionEnd??end);
    if(current.current || !source?.trim())return;
    const run=crypto.randomUUID();current.current=run;
    onBusy(true);
    setError('');
    if(!samples)setParameters(undefined);
    if(kind==='exportFullCsv')setStatus('fullExport');
    else {setStatus(kind==='explain'?'planning':'running');setResult(undefined);setPlan(undefined);}
    try{
      waitingForConnection.current=true;
      await connect();
      if(current.current!==run)return;
      waitingForConnection.current=false;
      const params={session,run,sql:source};
      const reply=await request(kind==='sql'?{kind,...params,limit}:kind==='exportFullCsv'?{kind,...params,name:tabName}:{kind,...params,values:samples??[]});
      if(current.current!==run)return;
      if(reply.kind==='sql')setResult({...reply,source});
      if('historyWarning' in reply && reply.historyWarning)setError(reply.historyWarning);
      if(reply.kind==='fullCsv')toast('success','已导出全部 '+reply.rows+' 行');
      if(kind==='exportFullCsv' && reply.kind==='cancelled')toast('info','全量导出已取消');
      if(reply.kind==='planParameters')setParameters({source,types:reply.types});
      if(reply.kind==='plan')setPlan({source,data:reply});
      setStatus(reply.kind==='cancelled'?'cancelled':'idle');
    }catch(e){
      if(current.current===run){setError(String(e).replace(/^Error: (Error invoking remote method '[^']+': (Error: )?)?/,''));setStatus('idle');}
    }finally{if(current.current===run){waitingForConnection.current=false;current.current=undefined;onBusy(false);}}
  }
  async function cancel(){
    const run=current.current;if(!run)return;
    if(waitingForConnection.current){
      current.current=undefined;waitingForConnection.current=false;setStatus('cancelled');onBusy(false);return;
    }
    const previous=status;
    setStatus('stopping');
    try{await request({kind:'cancelSql',session,run});}
    catch{if(current.current===run){setStatus(previous);setError('取消失败，请重试。');}}
  }
  const busy=status==='running' || status==='planning' || status==='fullExport' || status==='stopping';
  return <section className="db-sql" aria-label="SQL 编辑器">
    <form id={formId} onSubmit={e=>{e.preventDefault();void execute();}}>
      <SqlDraftInput editor={editor} value={sql} change={updateDraft} session={session} schemas={schemas} snapshot={snapshot}/>
    </form>
    <div className="db-sql-tools"><div className="db-saved-actions">
      <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>void connect().then(()=>setHistory(true),e=>setError(String(e)))}>执行历史</button>
      <SavedSqlActions target={target} location={profile.name+' · '+profile.database} sql={sql} fill={fillDraft}/>
    </div><label>最多返回 <select className="input" value={limit} disabled={busy}
      onChange={e=>setLimit(Number(e.target.value) as Limit)}>{[10,50,100,500].map(n=><option key={n} value={n}>{n} 行</option>)}</select></label>
      {busy?<button className="btn btn-secondary btn-sm" disabled={status==='stopping'} onClick={()=>void cancel()}>{result?'取消导出':'取消查询'}</button>:
        <><button className="btn btn-secondary btn-sm" disabled={!activeSql.trim()} onClick={()=>void execute('explain')}>查看计划</button>
        <button className="btn btn-primary btn-sm" disabled={!activeSql.trim()} type="submit" form={formId} title="按当前账号权限执行一条 SQL，成功后自动提交">
          {start!==end?'执行选区':ranges.length>1?'执行当前语句':'执行'} <kbd>⌘↵</kbd></button></>}</div>
    {history && <SqlHistoryDialog session={session} location={profile.name+' · '+profile.database} close={()=>setHistory(false)} fill={fillDraft}/>}
    {error && <Notice tone="error">{error}</Notice>}
    {result?<div className="db-sql-result-head"><span className="db-sql-status" role="status">{result.columns.length
      ? (result.more?'仅显示前 ':'返回 ')+result.rows.length+' 行'
      : (result.command??'语句')+' 已执行'+(result.rowCount!==undefined?' · 影响 '+result.rowCount+' 行':'')}{result.sizeLimited && ' · 达到预览大小上限'}</span>
      {result.columns.length>0 && <div className="db-csv-actions"><button className="btn btn-secondary btn-sm" disabled={exporting || busy} onClick={()=>void exportCsv()} title="导出为 CSV"><Icon name="download" size={14}/>导出这 {result.rows.length} 行</button>
        {(!result.command || result.command==='SELECT') && <button className="btn btn-secondary btn-sm" disabled={exporting || busy} onClick={()=>void execute('exportFullCsv')} title={result.source}>
          {status==='fullExport'?'正在导出全部…':status==='stopping'?'正在取消…':'重跑原查询并导出全部…'}</button>}</div>}
    </div>:status!=='idle' && <p className="db-sql-status" role="status">{status==='cancelled'?'查询已取消':status==='stopping'?'正在取消…':status==='planning'?'正在读取计划…':'正在查询…'}</p>}
    {parameters && parameters.source===activeSql && <div className="db-statement-plan">
      <PlanParameters key={parameters.source} types={parameters.types} busy={busy} submit={values=>void execute('explain',values)}
        onChange={()=>{setPlan(undefined);setError('');}}/>
    </div>}
    {plan && plan.source===activeSql && <section aria-label="预计执行计划" className="db-plan">
      <h3>预计执行计划</h3><PlanTable steps={plan.data.steps}/></section>}
    {result && result.columns.length>0 && <div className="db-scroll"><table aria-label="SQL 查询结果"><thead><tr>{result.columns.map((name,i)=><th scope="col" key={i}>{name}</th>)}</tr></thead>
      <tbody>{result.rows.map((row,i)=><tr key={i}>{row.map((v,j)=><td key={j} title={v??'NULL'}>{v===null?<em>NULL</em>:v}</td>)}</tr>)}</tbody></table></div>}
  </section>;
}
