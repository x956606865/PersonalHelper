import {useLayoutEffect,useRef,useState,type CSSProperties,type ReactNode} from 'react';

const initialRatio=52;
const dividerWidth=12;

export interface RequestScroll {
  pane?:number;
  body?:{top:number;left:number};
  page?:number;
}

export function HttpSplitLayout({panelId,tabId,labelledBy,http,scroll,editor,responses}:{
  panelId:string;tabId:string;labelledBy:string;http:boolean;scroll:RequestScroll;editor:ReactNode;responses:ReactNode;
}){
  const ratioKey='reipanel.http.requestWidthPercent.'+panelId;
  const panel=useRef<HTMLDivElement>(null);
  const [width,setWidth]=useState(0);
  const [preferred,setPreferred]=useState(()=>{
    const saved=Number(localStorage.getItem(ratioKey));
    return saved>0 && saved<100?saved:initialRatio;
  });
  useLayoutEffect(()=>{
    const node=panel.current!;
    const measure=()=>{if(node.clientWidth)setWidth(node.clientWidth);};
    measure();
    const observer=new ResizeObserver(measure);
    observer.observe(node);return ()=>observer.disconnect();
  },[]);
  // Reserve enough room for the address controls and response toolbar on either side.
  const split=http && width>=860;
  const usable=Math.max(width-dividerWidth,1);
  const min=Math.ceil(398/usable*100),max=Math.floor((1-336/usable)*100);
  const clamp=(n:number)=>Math.min(max,Math.max(min,Math.round(n)));
  const ratio=split?clamp(preferred):preferred;
  const position=(x:number)=>clamp(100*(x-panel.current!.getBoundingClientRect().left-dividerWidth/2)/usable);
  function commit(value:number){
    setPreferred(value);localStorage.setItem(ratioKey,String(value));
  }
  useLayoutEffect(()=>{
    const node=panel.current!,request=node.querySelector<HTMLElement>('.http-request-pane');
    if(!request)return;
    const body=request.querySelector<HTMLTextAreaElement>('textarea[aria-label="请求体"]');
    if(body && scroll.body){body.scrollTop=scroll.body.top;body.scrollLeft=scroll.body.left;}
    request.scrollTop=scroll.pane??0;
    const page=node.closest<HTMLElement>('main')!;
    page.scrollTop=scroll.page??0;
    const rememberPage=()=>{if(!node.dataset.split && page.clientHeight)scroll.page=page.scrollTop;};
    page.addEventListener('scroll',rememberPage);
    return ()=>page.removeEventListener('scroll',rememberPage);
  },[tabId,scroll]);
  return <div className="http-tab-panel" role="tabpanel" id={panelId} aria-labelledby={labelledBy}
    ref={panel} data-split={split || undefined} style={{'--http-request-track':ratio+'fr','--http-response-track':(100-ratio)+'fr'} as CSSProperties}
    onScrollCapture={event=>{
      const el=event.target;
      if(!(el instanceof HTMLElement) || !el.closest('.http-request-pane') || !el.clientHeight)return;
      if(el.matches('.http-request-pane'))scroll.pane=el.scrollTop;
      if(el.matches('textarea[aria-label="请求体"]'))scroll.body={top:el.scrollTop,left:el.scrollLeft};
    }}>
    {editor}
    {split && <div className="http-pane-divider" role="separator" tabIndex={0} aria-label="调整请求与响应宽度"
      aria-orientation="vertical" aria-controls={panelId+'-request'} aria-valuemin={min} aria-valuemax={max}
      aria-valuenow={ratio} aria-valuetext={'请求占 '+ratio+'%'} title="拖动调整宽度，双击恢复默认"
      onPointerDown={event=>{
        if(event.button!==0)return;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event=>{
        if(!event.currentTarget.hasPointerCapture(event.pointerId))return;
        setPreferred(position(event.clientX));
      }}
      onPointerUp={event=>{
        if(!event.currentTarget.hasPointerCapture(event.pointerId))return;
        commit(position(event.clientX));
        event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onDoubleClick={()=>commit(initialRatio)}
      onKeyDown={event=>{
        const next={ArrowLeft:ratio-2,ArrowRight:ratio+2,Home:min,End:max}[event.key];
        if(next!==undefined){event.preventDefault();commit(clamp(next));}
      }}/>}
    {responses}
  </div>;
}
