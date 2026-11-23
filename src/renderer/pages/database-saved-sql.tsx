import {useId,useState} from 'react';
import {Dialog,Notice,useToast} from '../components/ui';
import {Icon} from '../components/icon';

interface SavedSql {name:string;sql:string}

export function SavedSqlActions({target,location,sql,fill}:{
  target:string;location:string;sql:string;fill:(value:string)=>void;
}){
  const prefix='reipanel.database.savedSql.'+target+'.';
  const [mode,setMode]=useState<'save'|'search'>(),[text,setText]=useState(''),[error,setError]=useState('');
  const [items,setItems]=useState<SavedSql[]>([]);
  const formId=useId(),toast=useToast();
  function open(mode:'save'|'search'){
    setText('');setError('');setMode(mode);
    if(mode==='save')return;
    const entries:SavedSql[]=[];
    try{
      for(let i=0;i<localStorage.length;i++){
        const key=localStorage.key(i);
        if(!key?.startsWith(prefix))continue;
        const value=localStorage.getItem(key);
        if(value!==null)entries.push({name:key.slice(prefix.length),sql:value});
      }
    }catch{setError('无法读取本机保存的 SQL。');}
    setItems(entries.sort((a,b)=>a.name.localeCompare(b.name)));
  }
  function save(){
    const name=text.trim();
    if(!name || !sql.trim())return;
    try{
      const key=prefix+name,existing=localStorage.getItem(key);
      if(existing!==null && existing!==sql){setError('当前连接和库里已有同名 SQL，请换一个名称。');return;}
      localStorage.setItem(key,sql);
    }catch{setError('无法保存到本机。');return;}
    toast('success','已保存「'+name+'」');setMode(undefined);
  }
  const query=text.trim().toLowerCase();
  const matches=items.filter(item=>item.name.toLowerCase().includes(query) || item.sql.toLowerCase().includes(query));
  return <>
    <div className="db-saved-actions">
      <button className="btn btn-secondary btn-sm" onClick={()=>open('search')}><Icon name="book" size={14}/>常用 SQL</button>
      <button className="btn btn-ghost btn-sm" disabled={!sql.trim()} onClick={()=>open('save')}>存为常用 SQL</button>
    </div>
    {mode==='save' && <Dialog title="存为常用 SQL" description={location} onClose={()=>setMode(undefined)} footer={<>
      <button className="btn btn-secondary" onClick={()=>setMode(undefined)}>取消</button>
      <button type="submit" form={formId} className="btn btn-primary" disabled={!text.trim()}>保存</button></>}>
      <form id={formId} className="db-saved-form" onSubmit={e=>{e.preventDefault();save();}}>
        <label>名称<input className="input" maxLength={128} value={text} onChange={e=>{setText(e.target.value);setError('');}}/></label>
        <pre>{sql}</pre>
      </form>
      {error && <Notice tone="error">{error}</Notice>}
    </Dialog>}
    {mode==='search' && <Dialog title="常用 SQL" description={location} closeLabel="关闭" onClose={()=>setMode(undefined)}>
      <input className="input" type="search" aria-label="搜索常用 SQL" placeholder="按名称或 SQL 原文搜索" value={text} onChange={e=>setText(e.target.value)}/>
      <div className="db-saved-list">
        {matches.map(item=><button key={item.name} type="button" aria-label={'填入 '+item.name} onClick={()=>{setMode(undefined);fill(item.sql);}}>
          <span><strong>{item.name}</strong><code>{item.sql}</code></span><span className="db-saved-fill">填入草稿</span>
        </button>)}
        {error?<Notice tone="error">{error}</Notice>:!matches.length && <p>{items.length?'没有匹配的 SQL。':'当前连接和库还没有常用 SQL。'}</p>}
      </div>
    </Dialog>}
  </>;
}
