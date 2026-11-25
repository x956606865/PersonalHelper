import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {Icon} from '../components/icon';

export interface TreeLine {parent:number;depth:number;end?:number}
export interface TreeHit {line:number;field:string|number;start:number;end:number}
type Highlight=(value:string,line:number,field:string|number)=>ReactNode;
interface ViewerProps<T extends TreeLine> {
  body:string;
  lines:T[];
  format:'JSON'|'XML';
  filterView?:(clear:()=>void)=>ReactNode;
  searchLabel:string;
  find:(lines:T[],query:string)=>TreeHit[];
  foldLabel:(line:T)=>string;
  renderLine:(line:T,index:number,closed:boolean,highlight:Highlight)=>ReactNode;
}
const lineHeight=22;
export function ResponseTree<T extends TreeLine>({body,lines,format,searchLabel,find,foldLabel,renderLine,filterView}:ViewerProps<T>){
  const [mode,setMode]=useState<'formatted'|'raw'|'filter'>('formatted'),[search,setSearch]=useState(false);
  const raw=mode==='raw';
  const [query,setQuery]=useState(''),[cursor,setCursor]=useState(0);
  const [folded,setFolded]=useState(()=>new Set<number>());
  const [scroll,setScroll]=useState(0);
  const view=useRef<HTMLPreElement>(null),input=useRef<HTMLInputElement>(null);
  const matches=useMemo(()=>find(lines,query),[find,lines,query]);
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
    setMode('formatted');setSearch(true);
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
  function highlight(value:string,line:number,field:string|number){
    if(hit?.line!==line || hit.field!==field)return value;
    return <>{value.slice(0,hit.start)}<mark>{value.slice(hit.start,hit.end)}</mark>{value.slice(hit.end)}</>;
  }
  // Render a window for large responses; search still covers every token.
  const first=visible.length>300?Math.min(Math.max(0,Math.floor(scroll/lineHeight)-12),visible.length-1):0;
  const last=visible.length>300?Math.min(visible.length,first+60):visible.length;
  return <div className="http-json">
    <div className="http-json-tools">
      <div className="http-json-modes">{(['formatted','raw',...(filterView?['filter' as const]:[])] as const).map(choice=><button key={choice} aria-pressed={mode===choice}
        onClick={()=>{setMode(choice);setScroll(0);if(choice!=='formatted')setSearch(false);}}>{{formatted:'格式化',raw:'原文',filter:'筛选'}[choice]}</button>)}</div>
      {search?<div className="http-json-find" role="search">
        <input className="input" ref={input} aria-label={searchLabel} placeholder={searchLabel} value={query}
          onChange={e=>{setQuery(e.target.value);setCursor(0);}} onKeyDown={e=>{
            if(e.nativeEvent.isComposing)return;
            if(e.key==='Enter'){e.preventDefault();move(e.shiftKey?-1:1);}
            if(e.key==='Escape'){e.stopPropagation();closeSearch();}
          }}/>
        <span role="status">{query?(matches.length?(cursor+1)+' / '+matches.length:'无匹配'):''}</span>
        <button className="btn btn-ghost btn-icon btn-sm" aria-label="上一处" disabled={!matches.length} onClick={()=>move(-1)}><Icon name="chevronUp" size={14}/></button>
        <button className="btn btn-ghost btn-icon btn-sm" aria-label="下一处" disabled={!matches.length} onClick={()=>move(1)}><Icon name="chevronDown" size={14}/></button>
        <button className="btn btn-ghost btn-icon btn-sm" aria-label="关闭搜索" onClick={closeSearch}><Icon name="x" size={14}/></button>
      </div>:<button className="btn btn-ghost btn-sm" title={searchLabel+' (⌘F)'} onClick={openSearch}><Icon name="search" size={14}/>查找</button>}
    </div>
    {mode==='filter' && filterView?filterView(()=>setMode('formatted')):raw?<pre aria-label="响应原文" className="http-json-raw">{body}</pre>:
      <pre className="http-json-code" ref={view} tabIndex={0} aria-label={'格式化 '+format} onScroll={e=>setScroll(e.currentTarget.scrollTop)}>
        {first>0 && <span key={'before-'+first} aria-hidden="true" className="http-json-spacer" style={{height:first*lineHeight}}/>}
        <span className="http-json-lines">
          {visible.slice(first,last).map(i=>{
            const line=lines[i]!,closed=folded.has(i);
            return <span className="http-json-line" key={i} data-active={hit?.line===i} style={{paddingLeft:line.depth*2+'ch'}}>
              {line.end!==undefined?<button className="http-json-fold" aria-expanded={!closed} aria-label={(closed?'展开':'折叠')+foldLabel(line)}
                onClick={()=>toggle(i)}><Icon name={closed?'chevronRight':'chevronDown'} size={12}/></button>:<span className="http-json-gutter"/>}
              {renderLine(line,i,closed,highlight)}
            </span>;
          })}
        </span>
        {last<visible.length && <span key={'after-'+(visible.length-last)} aria-hidden="true" className="http-json-spacer" style={{height:(visible.length-last)*lineHeight}}/>}
      </pre>}
  </div>;
}
