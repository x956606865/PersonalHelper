import {useEffect,useId,useMemo,useRef,useState,type RefObject} from 'react';
import type {SchemaSnapshot} from '../../contracts/database';
import {api} from '../lib/bridge';
import {completionAt,insertionFor} from './database-completion';

interface Props {
  editor:RefObject<HTMLTextAreaElement|null>;value:string;change:(sql:string,start:number,end:number)=>void;
  session:string;schemas:string[];snapshot?:SchemaSnapshot;
}
export function SqlDraftInput({editor,value,change,session,schemas,snapshot}:Props){
  const [caret,setCaret]=useState<number|null>(null),[selected,setSelected]=useState(0);
  const [cache,setCache]=useState<Map<string,SchemaSnapshot>>(()=>new Map(snapshot?[[snapshot.schema,snapshot]]:[]));
  const listId=useId(),list=useRef<HTMLDivElement>(null);
  const context=useMemo(()=>caret===null?undefined:completionAt(value,caret),[value,caret]);
  const schema=context?.schema,metadata=schema?cache.get(schema):undefined;
  useEffect(()=>{
    if(!schema || metadata || !schemas.includes(schema))return;
    let live=true;
    api.database!.request({kind:'schema',session,schema}).then(r=>{
      if(live && r.kind==='schema')setCache(previous=>new Map(previous).set(schema,r.snapshot));
    }).catch(()=>{/* Leave the draft editable if catalog lookup is unavailable. */});
    return ()=>{live=false;};
  },[schema,metadata,schemas,session]);
  const options=useMemo(()=>{
    if(!context || !metadata)return [];
    const items=context.table===undefined?metadata.tables.map(t=>({name:t.name,type:'表'})):
      metadata.tables.find(t=>t.name===context.table)?.columns ?? [];
    return items.filter(o=>(context.quoted?o.name:o.name.toLowerCase()).startsWith(context.prefix));
  },[context,metadata]);
  const active=Math.min(selected,options.length-1);
  useEffect(()=>{list.current?.children[active]?.scrollIntoView({block:'nearest'});},[active]);
  function close(){setCaret(null);setSelected(0);}
  function accept(index:number){
    const item=options[index],input=editor.current;
    if(!context || !item || !input)return;
    if(input.selectionStart!==caret || input.selectionEnd!==caret){close();return;}
    const insert=insertionFor(item.name,context.quoted);
    input.setRangeText(insert,context.start,context.end,'end');
    change(input.value,input.selectionStart,input.selectionEnd);close();
  }
  return <>
    <textarea ref={editor} className="db-sql-input" aria-label="SQL 草稿" spellCheck={false} maxLength={262144}
      aria-autocomplete="list" aria-controls={options.length?listId:undefined} aria-activedescendant={options.length?listId+'-'+active:undefined}
      placeholder="输入 SQL 查询…" value={value}
      onChange={e=>{const {value,selectionStart,selectionEnd}=e.currentTarget;
        change(value,selectionStart,selectionEnd);setSelected(0);setCaret(selectionStart===selectionEnd?selectionEnd:null);}}
      onClick={close} onBlur={close}
      onCompositionStart={close}
      onKeyDown={e=>{
        if(e.nativeEvent.isComposing || e.keyCode===229)return;
        if((e.metaKey || e.ctrlKey) && e.key==='Enter'){
          close();return;
        }
        if(!options.length)return;
        if(e.key==='Escape'){e.preventDefault();close();return;}
        if(!e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey){
          if(e.key==='ArrowUp' || e.key==='ArrowDown'){
            e.preventDefault();setSelected((active+(e.key==='ArrowDown'?1:-1)+options.length)%options.length);return;
          }
          if(e.key==='Tab'){e.preventDefault();accept(active);return;}
        }
        if(e.key.startsWith('Arrow') || ['Home','End','Tab'].includes(e.key) || e.metaKey || e.ctrlKey)close();
      }}
      onSelect={e=>{if(caret!==null && (caret!==e.currentTarget.selectionEnd || caret!==e.currentTarget.selectionStart))close();}}/>
    {options.length>0 && <div className="db-completion">
      <div className="db-completion-head"><span>{context?.table?'列':'表'} · {schema}{context?.table && '.'+context.table}</span><span>↑↓ 选择 · Tab 填入 · Esc 收起</span></div>
      <div id={listId} ref={list} role="listbox" aria-label="SQL 补全候选">
        {options.map((item,i)=><button type="button" tabIndex={-1} role="option" id={listId+'-'+i} key={item.name}
          aria-label={item.name} aria-selected={i===active} onMouseDown={e=>e.preventDefault()} onClick={()=>accept(i)}>
          <code>{item.name}</code>{context?.table && <span>{item.type}</span>}</button>)}
      </div></div>}
  </>;
}
