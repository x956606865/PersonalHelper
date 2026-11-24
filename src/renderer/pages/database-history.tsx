import {useEffect,useState} from 'react';
import type {DbReply,SqlHistoryEntry} from '../../contracts/database';
import {Dialog,Notice} from '../components/ui';
import {api} from '../lib/bridge';

const labels={success:'成功',failed:'失败',cancelled:'已取消'};
function localMinute(value:string,end=false){
  if(!value)return undefined;
  return new Date(value).getTime()+(end?60_000:0);
}

export function SqlHistoryDialog({session,location,close,fill}:{
  session:string;location:string;close:()=>void;fill:(sql:string)=>void;
}){
  const [query,setQuery]=useState({search:'',from:'',until:'',page:0});
  const [data,setData]=useState<Extract<DbReply,{kind:'sqlHistory'}>>(),[error,setError]=useState('');
  const [selected,setSelected]=useState<SqlHistoryEntry>();
  function change(patch:Partial<typeof query>){
    setSelected(undefined);setData(undefined);setError('');setQuery({...query,page:0,...patch});
  }
  useEffect(()=>{
    let live=true;
    if(query.from && query.until && query.from>query.until){setError('结束时间应等于或晚于开始时间。');return;}
    api.database!.request({kind:'sqlHistory',session,search:query.search,from:localMinute(query.from),until:localMinute(query.until,true),page:query.page})
      .then(reply=>{if(live && reply.kind==='sqlHistory')setData(reply);},e=>{if(live)setError(String(e));});
    return ()=>{live=false;};
  },[session,query]);

  return <Dialog title="SQL 执行历史" description={location} closeLabel="关闭历史" wide onClose={close}>
    <div className="db-history">
      <input className="input" type="search" aria-label="搜索 SQL 原文" placeholder="搜索 SQL 原文" maxLength={1024}
        value={query.search} onChange={e=>change({search:e.target.value})}/>
      <div className="db-history-dates">
        <label>起始时间<input className="input" type="datetime-local" value={query.from} onChange={e=>change({from:e.target.value})}/></label>
        <label>结束时间<input className="input" type="datetime-local" value={query.until} onChange={e=>change({until:e.target.value})}/></label>
        {(query.search || query.from || query.until) && <button className="btn btn-ghost btn-sm" onClick={()=>change({search:'',from:'',until:''})}>清除筛选</button>}
      </div>
      {error?<Notice tone="error">{error}</Notice>:!data?<p role="status">正在读取…</p>:!data.entries.length?
        <p role="status">{query.search || query.from || query.until?'没有符合条件的执行记录。':'当前连接和库还没有执行记录。'}</p>:
        <div className="db-scroll"><table aria-label="SQL 执行记录"><thead><tr>
          {['SQL 原文','开始时间','耗时','状态'].map(label=><th scope="col" key={label}>{label}</th>)}
        </tr></thead><tbody>{data.entries.map(row=><tr key={row.id} data-selected={selected?.id===row.id}>
          <td><button className="db-statement-text" aria-expanded={selected?.id===row.id} onClick={()=>setSelected(row)}>{row.sql}</button></td>
          <td><time dateTime={new Date(row.started).toISOString()}>{new Date(row.started).toLocaleString('zh-CN',{hour12:false})}</time></td>
          <td>{row.elapsed<1000?row.elapsed+' ms':(row.elapsed/1000).toFixed(2)+' s'}</td>
          <td data-status={row.status}>{labels[row.status]}</td>
        </tr>)}</tbody></table></div>}
      {data && (query.page>0 || data.more) && <div className="db-history-pages">
        <button className="btn btn-secondary btn-sm" disabled={!query.page} onClick={()=>change({page:query.page-1})}>上一页</button>
        <button className="btn btn-secondary btn-sm" disabled={!data.more} onClick={()=>change({page:query.page+1})}>下一页</button>
      </div>}
      {selected && <section aria-label="SQL 原文预览" className="db-saved-form">
        <pre>{selected.sql}</pre><button className="btn btn-primary btn-sm" onClick={()=>{close();fill(selected.sql);}}>填入草稿</button>
      </section>}
    </div>
  </Dialog>;
}
