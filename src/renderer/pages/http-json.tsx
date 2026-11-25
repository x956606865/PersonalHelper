import {useCallback,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {useToast} from '../components/ui';
import {useHttpProject} from './http-project-context';
import {recordArrays,JsonRecordFilter} from './http-json-filter';
import {RawResponse} from './http-raw-response';
import {ResponseTree} from './http-response-tree';
import {findJson,jsonLines,responseField,type JsonLine,type ResponseField} from './http-json-lines';

type SaveField=(field:ResponseField)=>void;

type FieldMenu={lines:JsonLine[];index:number;x:number;y:number;view:HTMLElement};

function JsonCopyMenu({menu,body,close}:{menu:FieldMenu;body:string;close:()=>void}){
  const ref=useRef<HTMLDivElement>(null);
  const {client}=useHttpProject(),toast=useToast();
  const {lines,index,x,y,view}=menu;
  const line=lines[index]!,field=responseField(body,lines,index);
  const label=line.token.startsWith('{')?'复制对象':line.token.startsWith('[')?'复制数组':'复制值';
  useLayoutEffect(()=>{
    const el=ref.current!;
    // An auto popover on macOS can dismiss on the pointer-up following contextmenu.
    el.showPopover();
    el.style.left=Math.max(4,Math.min(x,window.innerWidth-el.offsetWidth-4))+'px';
    el.style.top=Math.max(4,Math.min(y,window.innerHeight-el.offsetHeight-4))+'px';
    el.querySelector('button')?.focus({preventScroll:true});
    const outside=(event:PointerEvent)=>{if(!el.contains(event.target as Node))close();};
    document.addEventListener('pointerdown',outside,true);
    window.addEventListener('blur',close);
    return ()=>{
      document.removeEventListener('pointerdown',outside,true);
      window.removeEventListener('blur',close);
    };
  },[menu,close,x,y]);
  async function copy(text:string){
    close();view.focus({preventScroll:true});
    try{await client.copyResponseText(text);}
    catch{toast('error','未能写入剪贴板');}
  }
  return <div ref={ref} popover="manual" role="menu" aria-label="复制 JSON 字段" className="http-folder-menu http-json-copy-menu"
    onKeyDown={e=>{
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close();view.focus({preventScroll:true});}
      if(e.key==='Tab'){close();return;}
      if(e.key!=='ArrowDown' && e.key!=='ArrowUp')return;
      const buttons=Array.from(e.currentTarget.querySelectorAll('button'));
      const i=buttons.indexOf(document.activeElement as HTMLButtonElement);
      e.preventDefault();buttons[(i+buttons.length+(e.key==='ArrowDown'?1:-1))%buttons.length]?.focus();
    }}>
    <button role="menuitem" onClick={()=>void copy(field.value)}>{label}</button>
    <button role="menuitem" onClick={()=>void copy(field.path||'$')}>复制字段路径</button>
    {line.parent>=0 && lines[line.parent]!.token==='{' && <button role="menuitem"
      onClick={()=>void copy(responseField(body,lines,line.parent).value)}>复制所在对象</button>}
  </div>;
}

export function HttpResponseBody({body,truncated,saveField}:{body:string;truncated:boolean;saveField?:SaveField}){
  const lines=useMemo(()=>truncated?undefined:jsonLines(body),[body,truncated]);
  const arrays=useMemo(()=>lines?recordArrays(lines):[],[lines]);
  const [menu,setMenu]=useState<FieldMenu|null>(null);
  const closeMenu=useCallback(()=>setMenu(null),[]);
  if(!lines)return <>{truncated && <p>仅显示前 2 MiB 正文。</p>}{body?<RawResponse body={body} wrap/>:<pre>（空正文）</pre>}</>;
  return <><ResponseTree body={body} lines={lines} format="JSON" searchLabel="搜索字段名或值" find={findJson}
    onLineMenu={(index,event)=>{
      event.preventDefault();
      const row=event.currentTarget,rect=row.getBoundingClientRect();
      setMenu({lines,index:lines[index]!.opening??index,x:event.clientX||rect.left,y:event.clientY||rect.bottom,view:row.closest('pre')!});
    }}
    filterView={arrays.length?clear=><JsonRecordFilter body={body} lines={lines} arrays={arrays} clear={clear}/>:undefined}
    foldLabel={line=>(line.token==='['?'数组':'对象')+(line.key?' '+line.key:'')}
    renderLine={(line,i,closed,highlight)=>{
      const comma=closed?lines[line.end!]!.comma:line.comma;
      return <>
        {line.key!==undefined && <><span className="http-json-key">{highlight(line.key,i,'key')}</span>{': '}</>}
        <span className={line.token.startsWith('"')?'http-json-string':undefined}>{highlight(line.token,i,'token')}</span>
        {closed && <span className="http-json-ellipsis">{' … '+lines[line.end!]!.token}</span>}{comma?',':''}
        {saveField && line.parent>=0 && line.token!==']' && line.token!=='}' &&
          <button className="http-json-save" onClick={()=>saveField(responseField(body,lines,i))}>存为环境变量</button>}
      </>;
    }}/>
    {menu?.lines===lines && <JsonCopyMenu body={body} menu={menu} close={closeMenu}/>}
  </>;
}
