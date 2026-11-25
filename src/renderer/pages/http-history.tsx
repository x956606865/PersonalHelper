import {useEffect,useState} from 'react';
import type {HttpHistoryDetail,HttpHistoryPage,SentRequest} from '../../contracts/http-history';
import {HttpSizeDetails} from './http-response-size';
import {HttpTimingDetails} from './http-timing';
import {SentRequestView} from './http-sent-request';
import {useHttpProject} from './http-project-context';
import {Dialog,Notice} from '../components/ui';
import {Icon} from '../components/icon';

type EditHistory=(request:SentRequest,needsCookie?:boolean)=>void;

function HistoryBody({id,edit}:{id:number;edit:EditHistory}){
  const {client}=useHttpProject();
  const [view,setView]=useState<'响应'|'实际请求'>('响应');
  const [entry,setEntry]=useState<HttpHistoryDetail>(),[error,setError]=useState('');
  useEffect(()=>{
    let active=true;
    client.historyDetail(id).then(row=>{if(active)setEntry(row);},()=>{if(active)setError('读取这次响应失败。');});
    return ()=>{active=false;};
  },[id]);
  if(error)return <Notice tone="error">{error}</Notice>;
  if(!entry)return <p role="status">正在读取响应…</p>;
  return <div className="http-history-body">
    {entry.sentRequest && <div className="http-history-actions"><div className="http-tabs">{(['响应','实际请求'] as const).map(name=>
      <button key={name} aria-pressed={name===view} onClick={()=>setView(name)}>{name}</button>)}</div>
      <button className="btn btn-secondary btn-sm" onClick={()=>edit(entry.sentRequest!,entry.needsCookie)}><Icon name="plus" size={14}/>在新标签编辑</button></div>}
    {view==='实际请求' && entry.sentRequest?<SentRequestView request={entry.sentRequest}/>:
      entry.status===null && entry.statusText==='已取消'?<p>请求已取消，未保存响应正文。</p>:
      <section aria-label="历史响应正文"><h3>{entry.status===null?'错误信息':'响应正文'}</h3>
        {entry.truncated && <small>仅保留前 2 MiB 正文</small>}
        <pre>{entry.body || '（空正文）'}</pre>
      </section>}
    {(entry.timing || entry.size) && <details className="http-history-transfer"><summary>传输详情</summary>
    {entry.timing && <HttpTimingDetails timing={entry.timing} elapsed={entry.elapsed}/>}
    {entry.size && <HttpSizeDetails size={entry.size} truncated={entry.truncated}/>}
    </details>}
  </div>;
}

export function HttpHistoryDialog({requestId,name,close,edit}:{requestId?:string;name?:string;close:()=>void;edit:EditHistory}){
  const {client}=useHttpProject();
  const [env,setEnv]=useState('all'),[page,setPage]=useState(0),[selected,setSelected]=useState<number>();
  const [data,setData]=useState<HttpHistoryPage>(),[error,setError]=useState('');
  useEffect(()=>{
    let active=true;
    setData(undefined);setError('');setSelected(undefined);
    client.history({requestId,environmentId:env==='all'?undefined:env==='none'?null:env,page}).then(
      rows=>{if(active)setData(rows);},()=>{if(active)setError('读取请求历史失败。');});
    return ()=>{active=false;};
  },[env,page,requestId]);
  return <Dialog wide title="请求历史" closeLabel="关闭" onClose={close}>
    <div className="http-history-tools"><strong>{name || '全部请求'}</strong>
      <label>环境<select className="input" aria-label="历史环境" value={env} onChange={e=>{setEnv(e.target.value);setPage(0);}}>
        <option value="all">全部环境</option>
        {data?.environments.map(item=><option key={item.id??'none'} value={item.id??'none'}>{item.name}</option>)}
      </select></label></div>
    {error?<Notice tone="error">{error}</Notice>:!data?<p role="status">正在读取…</p>:!data.items.length?<p>暂无请求历史。</p>:
      <div className="http-history-list">{data.items.map(item=><article key={item.id}>
        <button className="http-history-row" aria-expanded={selected===item.id} onClick={()=>setSelected(selected===item.id?undefined:item.id)}>
          <Icon name={selected===item.id?'chevronDown':'chevronRight'} size={14}/>
          <span className="http-history-destination"><strong>{item.environmentName}{!requestId && ' · '+(item.name || '未命名请求')}</strong>
            <code>{item.method} {item.host}</code></span>
          <span className="http-history-result"><b data-canceled={item.status===null && item.statusText==='已取消'} data-ok={item.status!==null && item.status>=200 && item.status<300}>{item.status??item.statusText}</b><span>{item.elapsed} ms</span></span>
          <time dateTime={new Date(item.started).toISOString()}>{new Date(item.started).toLocaleString()}</time>
        </button>
        {selected===item.id && <HistoryBody key={item.id} id={item.id} edit={edit}/>}
      </article>)}</div>}
    {(page>0 || data?.more) && <footer className="http-history-pages">
      <button className="btn btn-secondary btn-sm" disabled={page===0} onClick={()=>setPage(page-1)}>上一页</button>
      <button className="btn btn-secondary btn-sm" disabled={!data?.more} onClick={()=>setPage(page+1)}>下一页</button></footer>}
  </Dialog>;
}
