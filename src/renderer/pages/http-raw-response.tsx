import {useCallback,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {ResponseFind} from './http-response-find';

export function RawResponse({body,modes,wrap=false}:{body:string;modes?:ReactNode;wrap?:boolean}){
  const [open,setOpen]=useState(false),[query,setQuery]=useState(''),[cursor,setCursor]=useState(0);
  const view=useRef<HTMLPreElement>(null),mark=useRef<HTMLElement>(null);
  const show=useCallback(()=>setOpen(true),[]);
  const offsets=useMemo(()=>{
    const offsets:number[]=[];
    if(query){
      const pattern=new RegExp(query.replace(/[.*+?^$\{\}()|[\]\\]/g,'\\$&'),'giu');
      for(const match of body.matchAll(pattern))offsets.push(match.index);
    }
    return offsets;
  },[body,query]);
  const index=Math.min(cursor,Math.max(0,offsets.length-1)),start=offsets[index];
  useLayoutEffect(()=>{
    mark.current?.scrollIntoView({block:'nearest',inline:'nearest'});
  },[start,query]);
  function close(){
    setOpen(false);setQuery('');setCursor(0);view.current?.focus({preventScroll:true});
  }
  return <div>
    <div className="http-json-tools http-raw-tools">{modes}
      <ResponseFind label="搜索响应原文" open={open} show={show} close={close} query={query}
        index={index} total={offsets.length} change={value=>{setQuery(value);setCursor(0);}}
        move={step=>{if(offsets.length)setCursor((index+step+offsets.length)%offsets.length);}}/>
    </div>
    <pre aria-label="响应原文" tabIndex={0} ref={view} className={wrap?'http-text-raw':'http-html-raw'}>{start===undefined?body:
      <>{body.slice(0,start)}<mark ref={mark}>{body.slice(start,start+query.length)}</mark>{body.slice(start+query.length)}</>}</pre>
  </div>;
}
