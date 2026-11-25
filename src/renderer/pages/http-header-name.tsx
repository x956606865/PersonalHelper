import {useId,useLayoutEffect,useRef,useState} from 'react';

const headerNames=[
  'Accept','Accept-Encoding','Accept-Language','Authorization','Cache-Control',
  'Content-Disposition','Content-Encoding','Content-Language','Content-Type','Cookie',
  'If-Match','If-Modified-Since','If-None-Match','If-Range','If-Unmodified-Since',
  'Origin','Prefer','Range','Referer','User-Agent',
];

export function HeaderName({label,value,change,accept}:{
  label:string;value:string;change:(name:string)=>void;accept:(name:string)=>void;
}){
  const id=useId();
  const field=useRef<HTMLInputElement>(null),list=useRef<HTMLDivElement>(null);
  const [editing,setEditing]=useState(false),[index,setIndex]=useState(0);
  const matches=editing && value?headerNames.filter(name=>name.toLowerCase().startsWith(value.toLowerCase())):[];
  const open=matches.length>0;
  const current=Math.min(index,matches.length-1);
  useLayoutEffect(()=>{
    if(open && field.current)list.current?.showPopover({source:field.current});
  },[open]);
  useLayoutEffect(()=>{
    if(open)list.current?.children[current]?.scrollIntoView({block:'nearest'});
  },[open,current]);
  function choose(name:string){
    setEditing(false);
    accept(name);
  }
  return <>
    <input ref={field} className="input" role="combobox" aria-label={label} aria-autocomplete="list"
      aria-expanded={open} aria-controls={open?id:undefined} aria-activedescendant={open?id+'-'+current:undefined}
      placeholder="名称" value={value} autoComplete="off" spellCheck={false} onBlur={()=>setEditing(false)}
      onCompositionStart={()=>setEditing(false)} onChange={e=>{
        change(e.currentTarget.value);setIndex(0);setEditing(!(e.nativeEvent as InputEvent).isComposing);
      }} onKeyDown={e=>{
        if(!open || e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)return;
        if(!['Tab','Escape','ArrowDown','ArrowUp'].includes(e.key))return;
        e.preventDefault();e.stopPropagation();
        if(e.key==='Tab')choose(matches[current]!);
        else if(e.key==='Escape')setEditing(false);
        else setIndex((current+(e.key==='ArrowDown'?1:-1)+matches.length)%matches.length);
      }}/>
    {open && <div popover="manual" ref={list} role="listbox" aria-label="请求头名称建议" id={id} className="http-variable-list http-header-name-list">
      {matches.map((name,i)=><div key={name} id={id+'-'+i} role="option" aria-selected={i===current}
        onMouseDown={e=>e.preventDefault()} onClick={()=>choose(name)}><code>{name}</code></div>)}
    </div>}
  </>;
}
