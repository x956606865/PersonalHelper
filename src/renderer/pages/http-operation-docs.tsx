import {useMemo,useState} from 'react';
import type {SavedRequest} from '../../contracts/http-client';
import {obj,str} from '../../contracts/http-import/common';
import {resolver,type Resolve} from '../../contracts/http-import/openapi-operation';
import {Dialog,Notice,useToast} from '../components/ui';
import {useHttpProject} from './http-project-context';
import {coloredDraft} from './http-json-colors';

type Entry=Exclude<SavedRequest,{kind:'websocket'}>;
function Data({value}:{value:unknown}){
  return <pre className="http-doc-code">{coloredDraft(JSON.stringify(value,null,2)??'')}</pre>;
}
function Schema({value,resolve}:{value:unknown;resolve:Resolve}){
  const [refs,setRefs]=useState<string[]>([]);
  let schema=value;
  for(const ref of refs)schema=resolve({$ref:ref});
  const links=new Set<string>();
  JSON.stringify(schema,(k,v)=>{if(k==='$ref' && typeof v==='string')links.add(v);return v;});
  const properties=Object.entries(obj(obj(schema).properties));
  const required=obj(schema).required;
  return <div className="http-doc-schema">{refs.length>0 && <button className="btn btn-secondary btn-sm" onClick={()=>setRefs(refs.slice(0,-1))}>返回上层定义</button>}
    {properties.length>0?<><table className="http-header-table" aria-label="响应字段"><thead><tr>
      <th>字段</th><th>类型</th><th>说明</th></tr></thead><tbody>{properties.map(([name,raw])=><tr key={name}>
      <th><code>{name}</code>{Array.isArray(required) && required.includes(name) && <small>必填</small>}</th>
      <td>{str(obj(raw).type)||str(obj(raw).$ref).split('/').pop()}</td><td>{str(obj(raw).description)||'—'}</td>
      </tr>)}</tbody></table><details><summary>查看结构原文</summary><Data value={schema}/></details></>:<Data value={schema}/>}
    {[...links].map(ref=>{
      try{resolve({$ref:ref});}catch{return <small key={ref}>无法解析 {ref}</small>;}
      return <button key={ref} className="btn btn-secondary btn-sm" onClick={()=>setRefs([...refs,ref])}>查看 {ref.split('/').pop()}</button>;
    })}
  </div>;
}

export function OperationDocs({entry,close,server,busy}:{entry:Entry;close:()=>void;server:(base:string,path:string)=>void;busy:boolean}){
  const reference=entry.reference!;
  const doc=useMemo(()=>JSON.parse(reference.document),[reference.document]);
  const resolve=resolver(doc);
  const path=Object.keys(doc.paths)[0]!,pathItem=obj(doc.paths[path]);
  const method=Object.keys(pathItem).find(k=>/^(get|put|post|delete|options|head|patch|trace)$/i.test(k))!;
  const op=obj(pathItem[method]),responses=obj(op.responses);
  const [tab,setTab]=useState('接口'),[code,setCode]=useState(Object.keys(responses)[0]??''),[error,fail]=useState('');
  const [exporting,setExporting]=useState(false);
  const {client}=useHttpProject(),toast=useToast();
  let response;
  try{response=resolve(responses[code]);}catch{response=obj(responses[code]);}
  const responseMedia=Object.entries(obj(response.content));
  const responseHeaders=Object.keys(obj(response.headers));
  const requestBody=obj(op.requestBody);
  let media:string[]=[];
  try{media=Object.keys(obj(resolve(requestBody).content));}catch{/* Raw view keeps unresolved references visible. */}
  async function save(){
    setExporting(true);fail('');
    try{const n=await client.exportOpenApi(entry.id);if(n)toast('success','已导出 '+n+' 条接口定义');}
    catch(e){fail(e instanceof Error?e.message:String(e));}finally{setExporting(false);}
  }
  return <Dialog wide title={entry.name+' · 接口文档'} closeLabel="关闭" onClose={close} footer={<button className="btn btn-secondary"
    disabled={exporting} onClick={()=>void save()}>导出已导入接口…</button>}>
    <div className="http-operation-docs">
      <div className="http-doc-route"><b>{method.toUpperCase()}</b><code>{path}</code></div>
      <div className="http-tabs">{['接口','响应定义','OpenAPI 原文'].map(t=><button key={t} aria-pressed={tab===t} onClick={()=>setTab(t)}>{t}</button>)}</div>
      <div className="http-doc-scroll">
      {tab==='接口' && <>
        {op.description && <p>{str(op.description)}</p>}
        <h3>服务器</h3>{reference.servers.map((url,i)=><div className="http-doc-server" key={i}><code>{url}</code>
          <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>server(url,path)}>用于草稿</button></div>)}
        {reference.security.length>0 && <><h3>鉴权方案</h3><p>{reference.security.map(s=>s.label).join(' 或 ')}</p></>}
        {!!entry.parameters?.length && <><h3>参数</h3><table className="http-header-table"><tbody>
          {entry.parameters.map(p=><tr key={JSON.stringify([p.location,p.name,p.mime])}><th>{p.name}</th><td>{p.location}</td><td>{p.required?'必填':'可选'}</td><td>{p.description||p.type}</td></tr>)}
        </tbody></table></>}
        {!!media.length && <><h3>请求体</h3><p>{media.join(' · ')}</p></>}
      </>}
      {tab==='响应定义' && (code?<><label className="http-label">响应状态<select className="input" value={code} onChange={e=>setCode(e.target.value)}>
        {Object.keys(responses).map(status=><option key={status}>{status}</option>)}</select></label>
        {response.description && <p>{str(response.description)}</p>}
        {responseHeaders.length>0 && <details><summary>响应头 · {responseHeaders.join('、')}</summary><Schema key={code} value={response.headers} resolve={resolve}/></details>}
        {responseMedia.map(([mime,m])=><section key={code+mime}><h3>{mime}</h3><Schema value={obj(m).schema??m} resolve={resolve}/></section>)}
        {response.schema && <Schema key={code} value={response.schema} resolve={resolve}/>}
      </>:<p>文档未声明响应。</p>)}
      {tab==='OpenAPI 原文' && <Data value={doc}/>}
      </div>
    </div>{error && <Notice tone="error">{error}</Notice>}
  </Dialog>;
}
