import {useEffect,useState} from 'react';
import {httpRequest,type HttpRequest,type SavedRequest,type HttpResponse} from '../../contracts/http-client';
import {importCurl} from '../../contracts/http-curl';
import {Icon} from '../components/icon';
import {Dialog,Notice,useToast} from '../components/ui';
import {api} from '../lib/bridge';
import './http.css';

const emptyRequest=():HttpRequest=>({method:'GET',url:'',headers:[],body:''});
const client=api.http!;
type Tab='查询参数'|'请求头'|'请求体';
const errorText=(e:unknown)=>String(e).replace(/^Error: (Error invoking remote method '[^']+': Error: )?/,'');
function pairsEditor(pairs:[string,string][],update:(pairs:[string,string][])=>void,label:string){
  return <div className="http-pairs">
    {pairs.map(([key,value],i)=><div key={i}>
      <input className="input" aria-label={label+'名称 '+(i+1)} placeholder="名称" value={key}
        onChange={e=>update(pairs.map((pair,n)=>n===i?[e.target.value,value]:pair))}/>
      <input className="input" aria-label={label+'值 '+(i+1)} placeholder="值" value={value}
        onChange={e=>update(pairs.map((pair,n)=>n===i?[key,e.target.value]:pair))}/>
      <button className="btn btn-ghost btn-icon" aria-label={'移除'+label+' '+(i+1)} onClick={()=>update(pairs.filter((_,n)=>i!==n))}><Icon name="x" size={14}/></button>
    </div>)}
    <button className="btn btn-secondary btn-sm" onClick={()=>update([...pairs,['','']])}><Icon name="plus" size={14}/>添加{label}</button>
  </div>;
}

export function HttpPage(){
  const toast=useToast();
  const [entries,setEntries]=useState<SavedRequest[]>([]);
  const [draft,setDraft]=useState<HttpRequest>(emptyRequest),[id,setId]=useState('');
  const [response,setResponse]=useState<HttpResponse>(),[error,setError]=useState('');
  const [tab,setTab]=useState<Tab>('查询参数'),[modal,setModal]=useState<'import'|'save'>(),[value,setValue]=useState(''),[feedback,setFeedback]=useState('');
  const [busy,setBusy]=useState(false);
  useEffect(()=>{
    let active=true;
    client.list().then(rows=>{if(active)setEntries(rows);},e=>{if(active)setError(errorText(e));});
    return ()=>{active=false;};
  },[]);
  const selected=entries.find(e=>e.id===id);
  function open(request:HttpRequest,id=''){
    setDraft(request);setId(id);setResponse(undefined);setError('');
    setTab(request.body?'请求体':'查询参数');
  }
  function dialog(which:'import'|'save'){
    setValue(which==='save'?selected?.name??'':'');setFeedback('');setModal(which);
  }
  function checked(){
    const result=httpRequest.safeParse({...draft,headers:draft.headers.filter(([k,v])=>k || v),body:draft.method==='GET'?'':draft.body});
    if(!result.success)throw new Error('请检查 HTTP 地址和请求头。');
    return result.data;
  }
  async function save(){
    if(!value.trim()){setFeedback('请填写请求名称。');return;}
    setBusy(true);
    try{
      const entry={id:id || crypto.randomUUID(),name:value.trim(),request:checked()};
      await client.save(entry);
      setEntries(rows=>[...rows.filter(e=>e.id!==entry.id),entry].sort((a,b)=>a.name.localeCompare(b.name)));
      setId(entry.id);setModal(undefined);toast('success','请求已保存');
    }catch(e){setFeedback(errorText(e));}finally{setBusy(false);}
  }
  async function send(){
    setBusy(true);setError('');setResponse(undefined);
    try{setResponse(await client.send(checked()));}
    catch(e){setError(errorText(e));}finally{setBusy(false);}
  }
  let url:URL|undefined;
  try{url=new URL(draft.url);}catch{/* Keep partial addresses editable. */}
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
        <button className="btn btn-secondary btn-sm" disabled={busy || !draft.url.trim()} onClick={()=>dialog('save')}>保存请求</button></header>
        <fieldset disabled={busy}>
          <div className="http-address"><select className="input" aria-label="请求方法" value={draft.method} onChange={e=>{
            const method=e.target.value as HttpRequest['method'];setDraft({...draft,method});if(method==='GET' && tab==='请求体')setTab('查询参数');
          }}><option>GET</option><option>POST</option></select>
          <input aria-label="请求 URL" type="url" className="input" placeholder="https://api.example.com" value={draft.url} onChange={e=>setDraft({...draft,url:e.target.value})}/>
          <button className="btn btn-primary" disabled={!draft.url.trim()} onClick={()=>void send()}><Icon name="play" size={14}/>{busy?'处理中…':'发送'}</button></div>
          <div className="http-tabs">{(['查询参数','请求头','请求体'] as const).map(name=><button key={name} aria-pressed={tab===name}
            disabled={name==='请求体' && draft.method==='GET'} onClick={()=>setTab(name)}>{name}</button>)}</div>
          {tab==='请求体' && <textarea className="input http-code" aria-label="请求体" placeholder="输入 JSON 或文本" spellCheck={false} value={draft.body} onChange={e=>setDraft({...draft,body:e.target.value})}/>}
          {tab==='请求头' && pairsEditor(draft.headers,headers=>setDraft({...draft,headers}),'请求头')}
          {tab==='查询参数' && (url?pairsEditor([...url.searchParams],pairs=>{
            url.search=new URLSearchParams(pairs).toString();setDraft({...draft,url:url.href});
          },'参数'):<p className="http-muted">填写 URL 后可编辑查询参数。</p>)}
        </fieldset>
      </section>
      <section className="http-card http-response" aria-label="响应"><header><h2>响应</h2>
        {response && <div className="http-summary"><strong data-ok={response.status>=200 && response.status<300}>{response.status} {response.statusText}</strong><span>{response.elapsed} ms</span></div>}</header>
        {error?<Notice tone="error">{error}</Notice>:response?<>{response.truncated && <p>仅显示前 2 MiB 正文。</p>}<pre>{response.body || '（空正文）'}</pre></>:
          <p className="http-muted">{busy?'正在处理…':'发送请求后在这里查看响应。'}</p>}
      </section>
    </div></div>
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
