import {createContext,useContext,useId,useLayoutEffect,useRef,useState,type AriaAttributes,type ChangeEventHandler,type KeyboardEventHandler,type ReactNode,type ReactEventHandler} from 'react';

type Field=HTMLInputElement|HTMLTextAreaElement;
type Option={key:string;preview?:string};
export const VariableOptions=createContext<()=>Option[]>(()=>[]);
type FieldProps=AriaAttributes & {
  value:string;onChange:ChangeEventHandler<Field>;onKeyDown:KeyboardEventHandler<Field>;
  onSelect:ReactEventHandler<Field>;onBlur:()=>void;onCompositionStart:()=>void;
};

function placeholderAt(field:Field){
  const caret=field.selectionStart;
  if(caret===null || caret!==field.selectionEnd)return;
  const left=field.value.slice(0,caret).match(/(?<!\{)\{\{[ \t]*(\$[a-z_0-9]*|[a-z_][a-z_0-9]*|)$/i);
  if(!left)return;
  // Editing in the middle of an existing placeholder also replaces its closing braces.
  const right=field.value.slice(caret).match(/^\$?[a-z_0-9]*[ \t]*\}{1,2}/i);
  const box=field.getBoundingClientRect();
  return {prefix:left[1]!,start:caret-left[0].length,end:caret+(right?.[0].length??0),
    above:window.innerHeight-box.bottom<190 && box.top>window.innerHeight-box.bottom};
}

export function VariableField({value,change,children}:{value:string;change:(value:string)=>void;children:(props:FieldProps)=>ReactNode}){
  const options=useContext(VariableOptions);
  const [match,setMatch]=useState<ReturnType<typeof placeholderAt>>();
  const [selected,setSelected]=useState(0);
  const field=useRef<Field>(null),nextCaret=useRef<number|null>(null),list=useRef<HTMLDivElement>(null);
  const id=useId();
  const items=match?options().filter(item=>item.key.toLowerCase().startsWith(match.prefix.toLowerCase())):[];
  const current=Math.min(selected,items.length-1);
  const open=current>=0;
  function inspect(target:Field){
    field.current=target;
    setMatch(placeholderAt(target));
    setSelected(0);
  }
  function accept(key:string){
    if(!match || !field.current)return;
    const token='{{'+key+'}}';
    nextCaret.current=match.start+token.length;
    setMatch(undefined);
    change(value.slice(0,match.start)+token+value.slice(match.end));
  }
  useLayoutEffect(()=>{
    const caret=nextCaret.current;
    if(caret!==null){
      nextCaret.current=null;
      field.current?.setSelectionRange(caret,caret);
    }
  });
  useLayoutEffect(()=>{
    const menu=list.current;
    const row=menu?.children[current] as HTMLElement|undefined;
    if(!menu || !row)return;
    if(row.offsetTop<menu.scrollTop)menu.scrollTop=row.offsetTop;
    else if(row.offsetTop+row.offsetHeight>menu.scrollTop+menu.clientHeight)menu.scrollTop=row.offsetTop+row.offsetHeight-menu.clientHeight;
  },[current,open]);
  return <div className="http-variable-field">{children({
    value,'aria-autocomplete':'list','aria-controls':open?id:undefined,'aria-activedescendant':open?id+'-'+current:undefined,
    onBlur:()=>setMatch(undefined),onCompositionStart:()=>setMatch(undefined),
    onChange:e=>{
      change(e.currentTarget.value);
      if(!(e.nativeEvent as InputEvent).isComposing)inspect(e.currentTarget);
    },
    onSelect:e=>{if(match && field.current===e.currentTarget){
      const next=placeholderAt(e.currentTarget);
      if(!next || next.start!==match.start || next.prefix!==match.prefix)inspect(e.currentTarget);
    }},
    onKeyDown:e=>{
      if(!open || e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)return;
      if(!['Tab','Escape','ArrowDown','ArrowUp'].includes(e.key))return;
      e.preventDefault();e.stopPropagation();
      if(e.key==='Tab')accept(items[current]!.key);
      else if(e.key==='Escape')setMatch(undefined);
      else setSelected((current+(e.key==='ArrowDown'?1:-1)+items.length)%items.length);
    },
  })}
    {open && <div role="listbox" aria-label="环境变量" id={id} className="http-variable-list" data-above={match?.above} ref={list}>
      {items.map((item,i)=><div key={item.key} role="option" id={id+'-'+i} aria-selected={i===current}
        onMouseDown={e=>e.preventDefault()} onClick={()=>accept(item.key)}>
        <code>{item.key}</code>{item.preview && <span>{item.preview}</span>}
      </div>)}
    </div>}
  </div>;
}
