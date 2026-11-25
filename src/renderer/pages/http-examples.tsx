import {useState} from 'react';
import type {RequestExample} from '../../contracts/http-client';
import {Dialog,Notice} from '../components/ui';

export type ExampleAction='create'|'manage'|'response'|'rename'|'delete';

export function ExampleResponseDialog({example,close}:{example:RequestExample;close:()=>void}){
  const response=example.response!;
  return <Dialog closeLabel="关闭" title={'示例响应 · '+example.name} onClose={close}>
      <div className="http-example-response">
        {response.status!==undefined && <strong>{response.status} {response.statusText}</strong>}
        {response.headers.length>0 && <details><summary>响应头</summary><table className="http-header-table"><tbody>
          {response.headers.map(([key,value],i)=><tr key={i}><th scope="row">{key}</th><td>{value}</td></tr>)}</tbody></table></details>}
        <pre>{response.body}</pre>
      </div></Dialog>;
}

export function ExampleManager({examples,persist,close,initial}:{examples:RequestExample[];persist:(examples:RequestExample[])=>Promise<void>;
  close:()=>void;initial?:{kind:'rename'|'delete';example:RequestExample}}){
  const [edit,setEdit]=useState(initial);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  function back(){if(initial)close();else {setEdit(undefined);setError('');}}
  if(edit?.kind==='rename')return <ExampleNameDialog examples={examples} original={edit.example} close={back}
    save={name=>persist(examples.map(item=>item.id===edit.example.id?{...item,name}:item))}/>;
  if(edit){
    const target=edit.example;
    async function remove(){
      setBusy(true);setError('');
      try{
        await persist(examples.filter(item=>item.id!==target.id));
        if(examples.length===1)close();else back();
      }catch{setError('删除失败，请重试。');}finally{setBusy(false);}
    }
    return <Dialog key="delete" title={'删除示例「'+target.name+'」？'} onClose={()=>{if(!busy)back();}} footer={<>
      <button className="btn btn-secondary" disabled={busy} onClick={back}>取消</button>
      <button className="btn btn-danger" disabled={busy} onClick={()=>void remove()}>删除示例</button></>}>
      <p>{target.response?'此示例的请求参数和静态响应将一并删除。':'此示例的请求参数将被删除。'}编辑器中的草稿会保留。</p>
      {error && <Notice tone="error">{error}</Notice>}
    </Dialog>;
  }
  return <Dialog key="list" title="管理请求示例" closeLabel="关闭" onClose={close}>
    <ul className="http-manager-list">{examples.map(example=><li key={example.id}>
      <strong>{example.name}</strong>
      <button className="btn btn-ghost btn-sm" aria-label={'重命名 '+example.name} onClick={()=>setEdit({kind:'rename',example})}>重命名</button>
      <button className="btn btn-ghost btn-sm" aria-label={'删除 '+example.name} onClick={()=>setEdit({kind:'delete',example})}>删除</button>
    </li>)}</ul>
  </Dialog>;
}

export function ExampleNameDialog({examples,close,save,requestName,original}:{original?:RequestExample;examples:RequestExample[];close:()=>void;
  save:(name:string,requestName?:string)=>Promise<void>;requestName?:string}){
  const [name,setName]=useState(original?.name??''),[target,setTarget]=useState(requestName??''),[error,fail]=useState(''),[saving,setSaving]=useState(false);
  async function submit(){
    if(saving || !name.trim() || (requestName!==undefined && !target.trim()))return;
    if(examples.some(item=>item.id!==original?.id && item.name===name.trim())){fail('此接口中已有同名示例。');return;}
    setSaving(true);
    try{await save(name.trim(),target.trim());close();}catch(e){fail(e instanceof Error?e.message:String(e));}finally{setSaving(false);}
  }
  return <Dialog title={original?'重命名示例':'保存为示例'} onClose={()=>{if(!saving)close();}} footer={<>
    <button className="btn btn-secondary" disabled={saving} onClick={close}>取消</button>
    <button className="btn btn-primary" disabled={saving || !name.trim() || name.trim()===original?.name || (requestName!==undefined && !target.trim())} onClick={()=>void submit()}>{original?'保存名称':'保存示例'}</button></>}>
    <div className="http-folder-fields">{requestName!==undefined && <label className="http-label">请求名称<input className="input" maxLength={120} value={target} onChange={e=>setTarget(e.target.value)}/></label>}
      <label className="http-label">示例名称<input className="input" autoFocus onFocus={e=>{if(original)e.target.select();}} maxLength={120} value={name} onChange={e=>setName(e.target.value)}/></label></div>
    {error && <Notice tone="error">{error}</Notice>}
  </Dialog>;
}
