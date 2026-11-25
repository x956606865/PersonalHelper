import {useState,type ReactNode} from 'react';
import type {BodyDefinition} from '../../contracts/http-body-definition';
import {Dialog} from '../components/ui';
import {coloredDraft} from './http-json-colors';

const placeholders={string:'',integer:0,number:0,boolean:false,null:null};

export function BodyGenerator({definition,hasDraft,fill,close}:{
  definition:BodyDefinition;hasDraft:boolean;fill:(text:string)=>void;close:()=>void;
}){
  const [enabled,setEnabled]=useState(new Set<string>());
  const [choices,setChoices]=useState<Record<string,number>>({});
  const rows:ReactNode[]=[];

  function visit(node:BodyDefinition,path:string,label:string,depth:number,required:boolean,showRow=true):unknown {
    const included=required || enabled.has(path);
    const variants=node.variants;
    if(variants?.length && included){
      const variant=choices[path+'#variant']??0;
      rows.push(<label className="http-schema-variant" key={path+'#variant'}>{label} · 方案
        <select className="input" value={variant} onChange={e=>setChoices({...choices,[path+'#variant']:Number(e.target.value)})}>
          {variants.map((v,i)=><option key={i} value={i}>{v.name}</option>)}</select></label>);
      // Keep optional inclusion on the original row. Each branch has its own field choices.
      if(showRow && !required)rows.push(<label className="http-schema-row" key={path}><input type="checkbox" checked
        onChange={()=>{const next=new Set(enabled);next.delete(path);setEnabled(next);}}/>{label}</label>);
      return visit(variants[variant]!.schema,path+'/variant/'+variant,label,depth,true,showRow && variants[variant]!.schema.type!=='object');
    }
    const options=node.choices;
    const choice=choices[path]??Math.max(0,options?.indexOf(node.initial??null)??0);
    if(showRow){
      rows.push(<div key={path} className="http-schema-row" style={{paddingInlineStart:12+depth*14}}>
        <label>
          <input type="checkbox" checked={included} disabled={required} onChange={e=>{
            const next=new Set(enabled);
            if(e.target.checked)next.add(path);else next.delete(path);
            setEnabled(next);
          }}/>
          <code>{label}</code>
        </label>
        <span>{required?'必填 · ':''}{node.type}</span>
        {!!options?.length && included && <select className="input" aria-label={label+' 枚举值'} value={choice}
          onChange={e=>setChoices({...choices,[path]:Number(e.target.value)})}>
          {options.map((v,i)=><option key={i} value={i}>{typeof v==='string'?v:JSON.stringify(v)}</option>)}
        </select>}
      </div>);
    }
    if(!included)return;
    if(node.type==='object'){
      const fields=(node.fields??[]).flatMap(({name,required,schema},index)=>{
        const value=visit(schema,path+'/'+index,name,depth+1,required);
        return value===undefined?[]:[[name,value]];
      });
      return Object.fromEntries(fields);
    }
    if(node.type==='array'){
      if(!node.items)return [];
      return [visit(node.items,path+'/item','[0]',node.items.type==='object'?depth:depth+1,true,node.items.type!=='object')];
    }
    return options?.length?options[choice]:node.initial!==undefined?node.initial:placeholders[node.type];
  }

  const value=visit(definition,'$','正文',definition.type==='object'?-1:0,true,definition.type!=='object');
  const text=JSON.stringify(value,null,2);
  return <Dialog title="生成 JSON 草稿" closeLabel="关闭" wide onClose={close} footer={<>
    <button className="btn btn-secondary" onClick={close}>取消</button>
    <button className="btn btn-primary" onClick={()=>fill(text)}>{hasDraft?'替换当前正文':'填入请求体'}</button>
  </>}>
    <div className="http-schema-grid">
      <section><h3>请求字段</h3><div className="http-schema-fields">
        {rows.length?rows:<p className="http-muted">未声明字段</p>}
      </div></section>
      <section><h3>JSON 预览</h3><pre aria-label="JSON 预览">{coloredDraft(text)}</pre></section>
    </div>
  </Dialog>;
}
