import {useState} from 'react';
import type {RequestExample} from '../../contracts/http-client';
import {Icon} from '../components/icon';
import {Dialog,Notice} from '../components/ui';

interface Props {
  examples:RequestExample[];current?:RequestExample;disabled:boolean;
  persist:(examples:RequestExample[])=>Promise<void>;
  choose:(example?:RequestExample)=>void;create:(name:string)=>Promise<void>;
}
export function ExampleControls({examples,current,disabled,choose,create,persist}:Props){
  const [dialog,show]=useState<'name'|'response'|'manage'>();
  const response=current?.response;
  return <div className="http-examples">
    {examples.length>0 && <label>请求示例<select aria-label="请求示例" className="input" disabled={disabled} value={current?.id??''}
      onChange={e=>choose(examples.find(item=>item.id===e.target.value))}>
      <option value="">接口默认值</option>{examples.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
    {examples.length>0 && <button className="btn btn-ghost btn-sm" aria-label="管理示例" disabled={disabled} onClick={()=>show('manage')}>管理</button>}
    <button className="btn btn-ghost btn-sm" title="保存为新示例" aria-label="保存为新示例" disabled={disabled} onClick={()=>show('name')}><Icon name="book" size={14}/><span>存为示例</span></button>
    {response && <button className="btn btn-ghost btn-sm" onClick={()=>show('response')}>查看示例响应</button>}
    {dialog==='manage' && <ExampleManager examples={examples} persist={persist} close={()=>show(undefined)}/>}
    {dialog==='name' && <ExampleNameDialog examples={examples} close={()=>show(undefined)} save={create}/>}
    {dialog==='response' && response && <Dialog closeLabel="关闭" title={'示例响应 · '+current!.name} onClose={()=>show(undefined)}>
      <div className="http-example-response">
        {response.status!==undefined && <strong>{response.status} {response.statusText}</strong>}
        {response.headers.length>0 && <details><summary>响应头</summary><table className="http-header-table"><tbody>
          {response.headers.map(([key,value],i)=><tr key={i}><th scope="row">{key}</th><td>{value}</td></tr>)}</tbody></table></details>}
        <pre>{response.body}</pre>
      </div></Dialog>}
  </div>;
}

function ExampleManager({examples,persist,close}:Pick<Props,'examples'|'persist'>&{close:()=>void}){
  const [edit,setEdit]=useState<{kind:'rename'|'delete';example:RequestExample}>();
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  function back(){setEdit(undefined);setError('');}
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
