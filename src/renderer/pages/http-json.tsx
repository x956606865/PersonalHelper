import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {Icon} from '../components/icon';
import {findJson,jsonLines,responseField,type ResponseField,type JsonLine} from './http-json-lines';

type SaveField=(field:ResponseField)=>void;

export function HttpResponseBody({body,truncated,saveField}:{body:string;truncated:boolean;saveField?:SaveField}){
  const lines=useMemo(()=>truncated?undefined:jsonLines(body),[body,truncated]);
  if(!lines)return <>{truncated && <p>仅显示前 2 MiB 正文。</p>}<pre>{body || '（空正文）'}</pre></>;
  return <JsonViewer body={body} lines={lines} saveField={saveField}/>;
}

const lineHeight=22;
function JsonViewer({body,lines,saveField}:{body:string;lines:JsonLine[];saveField?:SaveField}){
  const [raw,setRaw]=useState(false),[search,setSearch]=useState(false);
  const [query,setQuery]=useState(''),[cursor,setCursor]=useState(0);
  const [folded,setFolded]=useState(()=>new Set<number>());
  const [scroll,setScroll]=useState(0);
  const view=useRef<HTMLPreElement>(null),input=useRef<HTMLInputElement>(null);
  const matches=useMemo(()=>findJson(lines,query),[lines,query]);
  const hit=search && !raw?matches[cursor]:undefined;
  const visible=useMemo(()=>{
    const indexes:number[]=[];
    for(let i=0;i<lines.length;i++){
      indexes.push(i);
      if(folded.has(i))i=lines[i]!.end!;
    }
    return indexes;
  },[lines,folded]);

  const openSearch=useCallback(()=>{
    setRaw(false);setSearch(true);
    input.current?.focus();input.current?.select();
  },[]);
  useEffect(()=>{
    function shortcut(event:KeyboardEvent){
      if((event.metaKey || event.ctrlKey) && event.key.toLowerCase()==='f' && !event.altKey && !event.shiftKey && !document.querySelector('[aria-modal="true"]')){
        event.preventDefault();openSearch();
      }
    }
    window.addEventListener('keydown',shortcut);
    return ()=>window.removeEventListener('keydown',shortcut);
  },[openSearch]);
  useLayoutEffect(()=>{if(search && !raw)input.current?.focus();},[search,raw]);

  useLayoutEffect(()=>{
    if(!hit)return;
    setFolded(previous=>{
      let next=previous;
      for(let i=lines[hit.line]!.parent;i!==-1;i=lines[i]!.parent){
        if(!previous.has(i))continue;
        if(next===previous)next=new Set(previous);
        next.delete(i);
      }
      return next;
    });
  },[hit,lines]);
  useLayoutEffect(()=>{
    if(!hit || !view.current)return;
    const row=visible.indexOf(hit.line);
    if(row<0)return;
    const panel=view.current;
    panel.scrollTop=Math.max(0,row*lineHeight-(panel.clientHeight-lineHeight)/2);
    setScroll(panel.scrollTop);
    // The matching row may be mounted only after scrolling the virtual window.
    const frame=requestAnimationFrame(()=>{
      const mark=panel.querySelector('mark')?.getBoundingClientRect();
      if(!mark)return;
      const left=panel.getBoundingClientRect().left;
      if(mark.left<left || mark.right>left+panel.clientWidth)panel.scrollLeft+=mark.left-left-24;
    });
    return ()=>cancelAnimationFrame(frame);
  },[hit,visible]);

  function move(direction:number){
    if(matches.length)setCursor(i=>(i+direction+matches.length)%matches.length);
  }
  function closeSearch(){setSearch(false);setQuery('');setCursor(0);view.current?.focus();}
  function toggle(line:number){
    setFolded(previous=>{
      const next=new Set(previous);
      if(!next.delete(line))next.add(line);
      return next;
    });
  }
  function highlight(value:string,line:number,field:'key'|'token'){
    if(hit?.line!==line || hit.field!==field)return value;
    return <>{value.slice(0,hit.start)}<mark>{value.slice(hit.start,hit.end)}</mark>{value.slice(hit.end)}</>;
  }
  // Render a window for large responses; search still covers every token.
  const first=visible.length>300?Math.min(Math.max(0,Math.floor(scroll/lineHeight)-12),visible.length-1):0;
  const last=visible.length>300?Math.min(visible.length,first+60):visible.length;
  return <div className="http-json">
    <div className="http-json-tools">
      <div className="http-json-modes">{['格式化','原文'].map((label,i)=><button key={label} aria-pressed={raw===!!i}
        onClick={()=>{setRaw(!!i);setScroll(0);if(i)setSearch(false);}}>{label}</button>)}</div>
      {search?<div className="http-json-find" role="search">
        <input className="input" ref={input} aria-label="搜索字段名或值" placeholder="搜索字段名或值" value={query}
          onChange={e=>{setQuery(e.target.value);setCursor(0);}} onKeyDown={e=>{
            if(e.nativeEvent.isComposing)return;
            if(e.key==='Enter'){e.preventDefault();move(e.shiftKey?-1:1);}
            if(e.key==='Escape'){e.stopPropagation();closeSearch();}
          }}/>
        <span role="status">{query?(matches.length?(cursor+1)+' / '+matches.length:'无匹配'):''}</span>
        <button className="btn btn-ghost btn-icon btn-sm" aria-label="上一处" disabled={!matches.length} onClick={()=>move(-1)}><Icon name="chevronUp" size={14}/></button>
        <button className="btn btn-ghost btn-icon btn-sm" aria-label="下一处" disabled={!matches.length} onClick={()=>move(1)}><Icon name="chevronDown" size={14}/></button>
        <button className="btn btn-ghost btn-icon btn-sm" aria-label="关闭搜索" onClick={closeSearch}><Icon name="x" size={14}/></button>
      </div>:<button className="btn btn-ghost btn-sm" title="搜索字段名或值 (⌘F)" onClick={openSearch}><Icon name="search" size={14}/>查找</button>}
    </div>
    {raw?<pre aria-label="响应原文" className="http-json-raw">{body}</pre>:
      <pre className="http-json-code" ref={view} tabIndex={0} aria-label="格式化 JSON" onScroll={e=>setScroll(e.currentTarget.scrollTop)}>
        {first>0 && <span key={'before-'+first} aria-hidden="true" className="http-json-spacer" style={{height:first*lineHeight}}/>}
        <span className="http-json-lines">
          {visible.slice(first,last).map(i=>{
            const line=lines[i]!,closed=folded.has(i);
            const comma=closed?lines[line.end!]!.comma:line.comma;
            const kind=line.token==='['?'数组':'对象';
            return <span className="http-json-line" key={i} data-active={hit?.line===i} style={{paddingLeft:line.depth*2+'ch'}}>
              {line.end!==undefined?<button className="http-json-fold" aria-expanded={!closed} aria-label={(closed?'展开':'折叠')+kind+(line.key?' '+line.key:'')}
                onClick={()=>toggle(i)}><Icon name={closed?'chevronRight':'chevronDown'} size={12}/></button>:<span className="http-json-gutter"/>}
              {line.key!==undefined && <><span className="http-json-key">{highlight(line.key,i,'key')}</span>{': '}</>}
              <span className={line.token.startsWith('"')?'http-json-string':undefined}>{highlight(line.token,i,'token')}</span>
              {closed && <span className="http-json-ellipsis">{' … '+lines[line.end!]!.token}</span>}{comma?',':''}
              {saveField && line.parent>=0 && line.token!==']' && line.token!=='}' &&
                <button className="http-json-save" onClick={()=>saveField(responseField(body,lines,i))}>存为环境变量</button>}
            </span>;
          })}
        </span>
        {last<visible.length && <span key={'after-'+(visible.length-last)} aria-hidden="true" className="http-json-spacer" style={{height:(visible.length-last)*lineHeight}}/>}
      </pre>}
  </div>;
}
