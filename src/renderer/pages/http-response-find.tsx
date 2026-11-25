import {useEffect,useLayoutEffect,useRef} from 'react';
import {Icon} from '../components/icon';

interface FindProps {
  label:string;
  open:boolean;
  query:string;
  index:number;
  total:number;
  show:()=>void;
  close:()=>void;
  change:(query:string)=>void;
  move:(direction:number)=>void;
}

export function ResponseFind({label,open,query,index,total,show,close,change,move}:FindProps){
  const input=useRef<HTMLInputElement>(null);
  useEffect(()=>{
    function shortcut(event:KeyboardEvent){
      if(!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase()!=='f')return;
      if(event.defaultPrevented || document.querySelector('[aria-modal="true"]'))return;
      event.preventDefault();show();input.current?.focus();input.current?.select();
    }
    window.addEventListener('keydown',shortcut);
    return ()=>window.removeEventListener('keydown',shortcut);
  },[show]);
  useLayoutEffect(()=>{if(open)input.current?.focus();},[open]);
  if(!open)return <button className="btn btn-ghost btn-sm" title={label+' (⌘F)'} onClick={show}><Icon name="search" size={14}/>查找</button>;
  return <div className="http-json-find" role="search">
    <input className="input" ref={input} aria-label={label} placeholder={label} value={query}
      onChange={e=>change(e.target.value)} onKeyDown={e=>{
        if(e.nativeEvent.isComposing)return;
        if(e.key==='Enter'){e.preventDefault();move(e.shiftKey?-1:1);}
        if(e.key==='Escape'){e.stopPropagation();close();}
      }}/>
    <span role="status">{query?(total?(index+1)+' / '+total:'无匹配'):''}</span>
    <button className="btn btn-ghost btn-icon btn-sm" aria-label="上一处" disabled={!total} onClick={()=>move(-1)}><Icon name="chevronUp" size={14}/></button>
    <button className="btn btn-ghost btn-icon btn-sm" aria-label="下一处" disabled={!total} onClick={()=>move(1)}><Icon name="chevronDown" size={14}/></button>
    <button className="btn btn-ghost btn-icon btn-sm" aria-label="关闭搜索" onClick={close}><Icon name="x" size={14}/></button>
  </div>;
}
