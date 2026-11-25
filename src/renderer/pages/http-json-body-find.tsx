import {useLayoutEffect,useMemo,useState,type RefObject} from 'react';
import {Icon} from '../components/icon';

interface FindProps {
  value:string;
  initialQuery:string;
  editor:RefObject<HTMLTextAreaElement|null>;
  overlay:RefObject<HTMLDivElement|null>;
  input:RefObject<HTMLInputElement|null>;
  close:()=>void;
}

// The syntax layer contains several text nodes per line. A DOM range can paint a
// match across tokens without changing the glyphs or the textarea's selection.
function textRange(layer:HTMLElement,start:number,end:number){
  const nodes=document.createTreeWalker(layer,NodeFilter.SHOW_TEXT);
  const range=document.createRange();
  let offset=0;
  for(let node=nodes.nextNode();node;node=nodes.nextNode()){
    const next=offset+(node as Text).length;
    if(start>=offset && start<next)range.setStart(node,start-offset);
    if(end<=next){range.setEnd(node,end-offset);return range;}
    offset=next;
  }
}

export function JsonBodyFind({value,initialQuery,editor,overlay,input,close}:FindProps){
  const [query,setQuery]=useState(initialQuery),[replacement,setReplacement]=useState('');
  const [anchor,setAnchor]=useState(()=>editor.current?.selectionStart??0);
  const offsets=useMemo(()=>{
    const matches:number[]=[];
    if(query)for(let i=value.indexOf(query);i!==-1;i=value.indexOf(query,i+query.length))matches.push(i);
    return matches;
  },[value,query]);
  const index=Math.max(0,offsets.findIndex(offset=>offset>=anchor));
  const start=offsets[index];

  useLayoutEffect(()=>{input.current?.focus();input.current?.select();},[input]);
  useLayoutEffect(()=>{
    const layer=overlay.current,field=editor.current;
    if(start===undefined || !layer || !field)return;
    const range=textRange(layer,start,start+query.length);
    if(!range)return;
    const name='http-json-body-match';
    const paint=CSS.highlights.get(name)??new Highlight();
    paint.add(range);
    CSS.highlights.set(name,paint);
    const box=range.getBoundingClientRect(),view=field.getBoundingClientRect();
    const margin=Math.min(42,view.height/4);
    if(box.top<view.top+margin)field.scrollTop+=box.top-view.top-margin;
    else if(box.bottom>view.bottom-margin)field.scrollTop+=box.bottom-view.bottom+margin;
    layer.scrollTop=field.scrollTop;
    return ()=>{paint.delete(range);if(!paint.size)CSS.highlights.delete(name);};
  },[editor,overlay,start,query,value]);

  function move(step:number){
    if(offsets.length)setAnchor(offsets[(index+step+offsets.length)%offsets.length]!);
  }
  function replace(all:boolean){
    const field=editor.current;
    if(!field || start===undefined)return;
    // One native edit per action also gives Replace All a single macOS undo step.
    const text=all?value.split(query).join(replacement):replacement;
    field.focus({preventScroll:true});
    field.setSelectionRange(all?0:start,all?value.length:start+query.length);
    document.execCommand(text?'insertText':'delete',false,text);
    setAnchor(all?0:start+replacement.length);
  }
  return <div className="http-body-find" role="search" aria-label="请求体查找与替换" onKeyDown={e=>{
    if(e.nativeEvent.isComposing)return;
    if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close();}
    if((e.metaKey || e.ctrlKey) && e.key.toLowerCase()==='f'){e.preventDefault();input.current?.focus();input.current?.select();}
  }}>
    <div className="http-body-find-row">
      <input ref={input} className="input" aria-label="查找请求体文本" placeholder="查找" value={query}
        onChange={e=>{setQuery(e.target.value);setAnchor(0);}} onKeyDown={e=>{
          if(e.key==='Enter' && !e.nativeEvent.isComposing){e.preventDefault();move(e.shiftKey?-1:1);}
        }}/>
      <div className="http-body-find-actions">
        <span role="status">{query?(offsets.length?(index+1)+' / '+offsets.length:'无匹配'):''}</span>
        <button className="btn btn-ghost btn-icon btn-sm" aria-label="上一处" disabled={!offsets.length} onClick={()=>move(-1)}><Icon name="chevronUp" size={14}/></button>
        <button className="btn btn-ghost btn-icon btn-sm" aria-label="下一处" disabled={!offsets.length} onClick={()=>move(1)}><Icon name="chevronDown" size={14}/></button>
        <button className="btn btn-ghost btn-icon btn-sm" aria-label="关闭查找与替换" onClick={close}><Icon name="x" size={14}/></button>
      </div>
    </div>
    <div className="http-body-find-row">
      <input className="input" aria-label="替换为" placeholder="替换为" value={replacement} onChange={e=>setReplacement(e.target.value)}
        onKeyDown={e=>{if(e.key==='Enter' && !e.nativeEvent.isComposing){e.preventDefault();replace(false);}}}/>
      <div className="http-body-find-actions">
        <button className="btn btn-secondary btn-sm" disabled={!offsets.length} onClick={()=>replace(false)}>替换</button>
        <button className="btn btn-secondary btn-sm" disabled={!offsets.length} onClick={()=>replace(true)}>全部替换</button>
      </div>
    </div>
  </div>;
}
