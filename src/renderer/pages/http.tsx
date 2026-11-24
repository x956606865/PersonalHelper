import {useEffect,useState} from 'react';
import {httpTemplate,type HttpRequest,type SavedRequest,type HttpSendResult} from '../../contracts/http-client';
import {httpMethods,allowsHttpBody} from '../../contracts/http-method';
import {encodeHttpPairs,maskHttpText,queryParts,resolveHttpDraft,sensitiveKey,withQuery,type HttpEnvironment} from '../../contracts/http-environment';
import {HttpResponseBody} from './http-json';
import {HttpHistoryDialog} from './http-history';
import {EnvironmentDialog} from './http-environment';
import {importCurl} from '../../contracts/http-curl';
import {Icon} from '../components/icon';
import {Dialog,Notice,useToast} from '../components/ui';
import {api} from '../lib/bridge';
import './http.css';

import {MultipartEditor,type DraftPart} from './http-multipart';
import {multipartType} from '../../contracts/http-multipart';

type Draft=Omit<HttpRequest,'multipart'> & {multipart?:DraftPart[]};
const emptyRequest=():HttpRequest=>({method:'GET',url:'',headers:[],body:''});
const client=api.http!;
const bodyTypes:Record<string,string>={'':'原始正文','application/json':'JSON','application/x-www-form-urlencoded':'URL 编码表单','text/plain':'纯文本',[multipartType]:'文件表单 (multipart/form-data)'};
type Transfer={id:string;phase:'sending'|'receiving'|'canceling'};
type Tab='查询参数'|'请求头'|'请求体';
const errorText=(e:unknown)=>String(e).replace(/^Error: (Error invoking remote method '[^']+': Error: )?/,'');
function pairsEditor(pairs:[string,string][],update:(pairs:[string,string][])=>void,label:string){
  return <div className="http-pairs">
    {pairs.map(([key,value],i)=><div key={i}>
      <input className="input" aria-label={label+'名称 '+(i+1)} placeholder="名称" value={key}
        onChange={e=>update(pairs.map((pair,n)=>n===i?[e.target.value,value]:pair))}/>
      <input className="input" type={(sensitiveKey(key) || /^(authorization|proxy-authorization|cookie)$/i.test(key)) && !/^(?:(?:Bearer|Basic) )?\{\{\s*\w+\s*\}\}$/i.test(value)?'password':'text'} aria-label={label+'值 '+(i+1)} placeholder="值" value={value}
        onChange={e=>update(pairs.map((pair,n)=>n===i?[key,e.target.value]:pair))}/>
      <button className="btn btn-ghost btn-icon" aria-label={'移除'+label+' '+(i+1)} onClick={()=>update(pairs.filter((_,n)=>i!==n))}><Icon name="x" size={14}/></button>
    </div>)}
    <button className="btn btn-secondary btn-sm" onClick={()=>update([...pairs,['','']])}><Icon name="plus" size={14}/>添加{label}</button>
  </div>;
}

export function HttpPage(){
  const toast=useToast();
  const [entries,setEntries]=useState<SavedRequest[]>([]);
  const [draft,setDraft]=useState<Draft>(emptyRequest),[id,setId]=useState<string>(()=>crypto.randomUUID());
  const [showHistory,setShowHistory]=useState(false);
  const [environments,setEnvironments]=useState<HttpEnvironment[]>([]);
  const [envId,setEnvId]=useState(()=>localStorage.getItem('reipanel.http.environment')??'');
  const [envDialog,setEnvDialog]=useState<'new'|'edit'>();
  const environment=environments.find(e=>e.id===envId);
  const resolved=resolveHttpDraft(draft,environment);
  function selectEnvironment(id:string){
    setEnvId(id);localStorage.setItem('reipanel.http.environment',id);
    setResult(undefined);setError('');
  }
  const [responseTab,setResponseTab]=useState<'正文'|'响应头'>('正文');
  const rawType=draft.headers.find(([key])=>key.toLowerCase()==='content-type')?.[1].split(';')[0]?.trim().toLowerCase()??'';
  const contentType=draft.multipart?multipartType:rawType===multipartType?'raw-multipart':rawType;
  const parts=allowsHttpBody(draft.method)?draft.multipart:undefined;
  const incompleteForm=parts?.some(part=>!part.name || (part.kind==='file' && !part.file));
  function changeType(type:string){
    const headers=draft.headers.filter(([key])=>key.toLowerCase()!=='content-type');
    if(type && type!==multipartType)headers.push(['Content-Type',type]);
    setDraft({...draft,headers,multipart:type===multipartType?[]:undefined,body:type===multipartType?'':draft.body});
  }
  const [result,setResult]=useState<HttpSendResult>(),[error,setError]=useState('');
  const [tab,setTab]=useState<Tab>('查询参数'),[modal,setModal]=useState<'import'|'save'>(),[value,setValue]=useState(''),[feedback,setFeedback]=useState('');
  const response=result && !('canceled' in result)?result:undefined;
  const [saving,setSaving]=useState(false);
  const [transfer,setTransfer]=useState<Transfer>();
  const busy=saving || !!transfer;
  useEffect(()=>client.onReceiving(id=>setTransfer(current=>current?.id===id && current.phase==='sending'?{id,phase:'receiving'}:current)),[]);
  useEffect(()=>{
    let active=true;
    client.listEnvironments().then(rows=>{if(active)setEnvironments(rows);},e=>{if(active)setError(errorText(e));});
    client.list().then(rows=>{if(active)setEntries(rows);},e=>{if(active)setError(errorText(e));});
    return ()=>{active=false;};
  },[]);
  const selected=entries.find(e=>e.id===id);
  function open(request:HttpRequest,id=''){
    setDraft(request);setId(id || crypto.randomUUID());setResult(undefined);setError('');
    setTab(request.multipart || request.body?'请求体':'查询参数');
  }
  function dialog(which:'import'|'save'){
    setValue(which==='save'?selected?.name??'':'');setFeedback('');setModal(which);
  }
  function checked(){
    const result=httpTemplate.safeParse({...draft,headers:draft.headers.filter(([k,v])=>k || v),multipart:parts,body:allowsHttpBody(draft.method)?draft.body:''});
    if(!result.success)throw new Error('请检查 HTTP 地址、请求头和表单字段。');
    return result.data;
  }
  async function save(){
    if(!value.trim()){setFeedback('请填写请求名称。');return;}
    setSaving(true);
    try{
      const entry={id,name:value.trim(),request:checked()};
      await client.save(entry);
      setEntries(rows=>[...rows.filter(e=>e.id!==entry.id),entry].sort((a,b)=>a.name.localeCompare(b.name)));
      setId(entry.id);setModal(undefined);toast('success','请求已保存');
    }catch(e){setFeedback(errorText(e));}finally{setSaving(false);}
  }
  async function send(){
    const sendId=crypto.randomUUID();
    setTransfer({id:sendId,phase:'sending'});setError('');setResult(undefined);
    try{
      if(resolved.missing.length)throw new Error('缺少变量：'+resolved.missing.join('、'));
      const files=(parts??[]).flatMap(part=>part.file?[part.file]:[]);
      const reply=await client.send(resolved.request,{sendId,requestId:id,name:selected?.name??'',
        environment:environment?{id:environment.id,name:environment.name}:undefined,secrets:resolved.secrets},files);
      if(reply.historyWarning)toast('error',reply.historyWarning);
      if('canceled' in reply){setResult(reply);return;}
      setResponseTab(!reply.body?'响应头':'正文');
      setResult({...reply,body:maskHttpText(reply.body,resolved.secrets),statusText:maskHttpText(reply.statusText,resolved.secrets)});
    }
    catch(e){setError(maskHttpText(errorText(e),resolved.secrets));}finally{setTransfer(undefined);}
  }
  async function cancel(){
    if(!transfer || transfer.phase==='canceling')return;
    setTransfer({...transfer,phase:'canceling'});
    try{await client.cancel(transfer.id);}
    catch(e){
      setTransfer(current=>current?.id===transfer.id?transfer:current);
      toast('error',errorText(e));
    }
  }

  return <main className="page http-page"><div className="page-inner">
    <header className="page-head"><h1 className="page-title">接口管理</h1>
      <button className="btn btn-secondary" disabled={busy} onClick={()=>dialog('import')}><Icon name="download"/>导入 cURL</button></header>
    <div className="http-layout"><aside className="http-library">
      <header><h2>已保存请求</h2><button className="btn btn-ghost btn-icon" aria-label="新建请求" title="新建请求" disabled={busy} onClick={()=>open(emptyRequest())}><Icon name="plus"/></button></header>
      {entries.length===0 && <p>暂无已保存请求</p>}
      {entries.map(entry=><button key={entry.id} className="http-item" aria-pressed={entry.id===id} disabled={busy} onClick={()=>open(entry.request,entry.id)}>
        <span className="http-method" data-method={entry.request.method}>{entry.request.method}</span><span>{entry.name}</span></button>)}
    </aside><div className="http-work">
      <section className="http-card"><header><h2>{selected?.name??'新请求'}</h2>
        <div className="http-card-actions"><button className="btn btn-ghost btn-sm" onClick={()=>setShowHistory(true)}>历史</button>
        <button className="btn btn-secondary btn-sm" disabled={busy || !draft.url.trim()} onClick={()=>dialog('save')}>保存请求</button></div></header>
        <div className="http-controls">
          <div className="http-env-bar">
            <label>环境<select disabled={busy} aria-label="当前环境" className="input" value={environment?.id??''} onChange={e=>{
              if(e.target.value==='new')setEnvDialog('new');else selectEnvironment(e.target.value);
            }}><option value="">无环境</option>{environments.map(env=><option key={env.id} value={env.id}>{env.name}</option>)}<option value="new">＋ 新建环境…</option></select></label>
            {environment && <button className="btn btn-ghost btn-icon btn-sm" disabled={busy} title="编辑环境" aria-label="编辑环境" onClick={()=>setEnvDialog('edit')}><Icon name="settings" size={14}/></button>}
            {resolved.target && <span className="http-target">目标 <code aria-label="目标主机">{maskHttpText(resolved.target,resolved.secrets)}</code></span>}
          </div>
          <div className="http-address"><select className="input" disabled={busy} aria-label="请求方法" value={draft.method} onChange={e=>{
            const method=e.target.value as HttpRequest['method'];setDraft({...draft,method});if(!allowsHttpBody(method) && tab==='请求体')setTab('查询参数');
          }}>{httpMethods.map(method=><option key={method}>{method}</option>)}</select>
          <input disabled={busy} aria-label="请求 URL" type="url" className="input" placeholder="https://api.example.com 或 {{baseUrl}}/health" value={draft.url} onChange={e=>setDraft({...draft,url:e.target.value})}/>
          {transfer?<button className="btn btn-secondary" disabled={transfer.phase==='canceling'} onClick={()=>void cancel()}><Icon name="square" size={14}/>{transfer.phase==='canceling'?'正在取消…':'取消请求'}</button>:
          <button className="btn btn-primary" disabled={saving || !resolved.target || !!resolved.missing.length || incompleteForm} onClick={()=>void send()}><Icon name="play" size={14}/>发送</button>}</div>
          {resolved.missing.length>0 && <p role="status" className="http-missing">缺少变量：{resolved.missing.join('、')}</p>}
          {draft.url && !resolved.missing.length && !resolved.target && <p role="status" className="http-missing">请填写有效的 HTTP 或 HTTPS 地址。</p>}
          <fieldset disabled={busy}><div className="http-tabs">{(['查询参数','请求头','请求体'] as const).map(name=><button key={name} aria-pressed={tab===name}
            disabled={name==='请求体' && !allowsHttpBody(draft.method)} onClick={()=>setTab(name)}>{name}</button>)}</div>
          {tab==='请求体' && <><label className="http-body-type">正文格式<select className="input" value={contentType} onChange={e=>changeType(e.target.value)}>
            {Object.entries(bodyTypes).map(([value,label])=><option key={value} value={value}>{label}</option>)}
            {!(contentType in bodyTypes) && <option value={contentType}>{contentType==='raw-multipart'?'原始 multipart 正文':contentType}</option>}
          </select></label>
          {draft.multipart?<MultipartEditor parts={draft.multipart} update={multipart=>setDraft({...draft,multipart})}/>:contentType==='application/x-www-form-urlencoded'?pairsEditor([...new URLSearchParams(draft.body)],pairs=>setDraft({...draft,body:encodeHttpPairs(pairs)}),'表单字段'):
            <textarea className="input http-code" aria-label="请求体" placeholder="输入 JSON 或文本" spellCheck={false} value={draft.body} onChange={e=>setDraft({...draft,body:e.target.value})}/>}</>}
          {tab==='请求头' && pairsEditor(draft.headers,headers=>setDraft({...draft,headers}),'请求头')}
          {tab==='查询参数' && (draft.url.trim()?pairsEditor([...new URLSearchParams(queryParts(draft.url).query)],pairs=>{
            setDraft({...draft,url:withQuery(draft.url,pairs)});
          },'参数'):<p className="http-muted">填写 URL 后可编辑查询参数。</p>)}
          </fieldset>
        </div>
      </section>
      <section className="http-card http-response" aria-label="响应"><header><h2>响应</h2>
        {response && <div className="http-summary"><strong data-ok={response.status>=200 && response.status<300}>{response.status} {response.statusText}</strong><span>{response.elapsed} ms</span></div>}</header>
        {error?<Notice tone="error">{error}</Notice>:result && 'canceled' in result?<p className="http-muted" role="status">已取消</p>:response?<><div className="http-tabs">{(['正文','响应头'] as const).map(name=><button key={name} aria-pressed={responseTab===name} onClick={()=>setResponseTab(name)}>{name}</button>)}</div>
          {responseTab==='正文'?<HttpResponseBody body={response.body} truncated={response.truncated}/>:
            <table className="http-header-table" aria-label="响应头"><tbody>{response.headers.map(([key,value],i)=><tr key={i}><th scope="row">{key}</th><td>{value}</td></tr>)}</tbody></table>}</>:
          <p className="http-muted" role="status">{transfer?{sending:'正在发送请求…',receiving:'正在接收响应…',canceling:'正在取消…'}[transfer.phase]:'发送请求后在这里查看响应。'}</p>}
      </section>
    </div></div>
    {showHistory && <HttpHistoryDialog requestId={selected?.id} name={selected?.name} close={()=>setShowHistory(false)}/>}
    {envDialog && <EnvironmentDialog initial={envDialog==='edit'?environment:undefined} close={()=>setEnvDialog(undefined)} saved={env=>{
      setEnvironments(rows=>[...rows.filter(row=>row.id!==env.id),env].sort((a,b)=>a.name.localeCompare(b.name)));
      selectEnvironment(env.id);setEnvDialog(undefined);
    }}/>}
    {modal && <Dialog title={modal==='save'?'保存请求':'导入 cURL'} onClose={()=>{if(!busy)setModal(undefined);}} closeLabel="关闭" footer={<>
      <button className="btn btn-secondary" disabled={busy} onClick={()=>setModal(undefined)}>取消</button>
      <button className="btn btn-primary" disabled={busy || !value.trim()} onClick={()=>{
        if(modal==='save'){void save();return;}
        try{open(importCurl(value));setModal(undefined);setValue('');}catch(e){setFeedback(errorText(e));}
      }}>{modal==='save'?'保存':'填入请求'}</button></>}>
      {modal==='save'?<label className="http-label">请求名称<input className="input" maxLength={120} value={value} onChange={e=>setValue(e.target.value)}/></label>:
        <textarea aria-label="cURL 命令" className="input http-code" placeholder="curl 'https://api.example.com/…'" spellCheck={false} value={value} onChange={e=>{setValue(e.target.value);setFeedback('');}}/>}
      {feedback && <Notice tone="error">{feedback}</Notice>}
    </Dialog>}
  </div></main>;
}
