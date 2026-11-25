import {useCallback,useId,useEffect,useLayoutEffect,useRef,useState,type RefObject} from 'react';
import {Icon} from '../components/icon';
import type {Terminal} from '@xterm/xterm';
import {promptKey,screenPrompt,type ProgramPrompt} from './terminal-program-prompt';

interface Props {
  replies?:Map<string,string>;term:Terminal; start:()=>number|undefined; focused:boolean; panel:RefObject<HTMLDivElement|null>;
}
export function TerminalProgramInput({term,start,focused,panel,replies}:Props) {
  const [prompt,setPrompt]=useState<ProgramPrompt>();
  const [raw,setRaw]=useState(false);
  const startRef=useRef(start);
  startRef.current=start;
  const read=useCallback(()=>{
    const first=startRef.current();
    return first===undefined || term.options.disableStdin ? undefined : screenPrompt(term,first,replies);
  },[term,replies]);
  const sent=useRef<{key:string;line:number}|undefined>(undefined);
  const cursorLine=()=>term.buffer.active.baseY+term.buffer.active.cursorY;
  useLayoutEffect(()=>{
    if (raw) return;
    const sync=()=>{
      const next=read();
      if (next && sent.current?.key===promptKey(next) && sent.current.line===cursorLine()) return;
      if(next?.replyTo && replies?.has(next.replyTo)){
        const value=replies.get(next.replyTo)!;
        replies.delete(next.replyTo);
        sent.current={key:promptKey(next),line:cursorLine()};
        setPrompt(undefined);
        term.input(value+'\r',true);
        return;
      }
      if (!next && panel.current?.contains(document.activeElement)) term.focus();
      sent.current=undefined;
      setPrompt(old=>JSON.stringify(old)===JSON.stringify(next)?old:next);
    };
    sync();
    const listener=term.onWriteParsed(sync);
    return ()=>listener.dispose();
  },[term,read,raw,panel,replies]);
  const leave=()=>{setRaw(true);term.focus();};
  if (raw || !prompt) return null;
  const key=promptKey(prompt);
  const send=(data:string,done=false)=>{
    const current=read();
    if (!current || promptKey(current)!==key || sent.current) return false;
    if (done) {
      sent.current={key,line:cursorLine()};
      setPrompt(undefined);
      term.focus();
    }
    term.input(data,true);
    return true;
  };
  return <PromptControls key={key} {...{prompt,panel,focused,send,leave}}/>;
}

function PromptControls({prompt:p,panel,focused,send,leave}:{
  prompt:ProgramPrompt;panel:Props['panel'];focused:boolean;
  send:(data:string,done?:boolean)=>boolean;leave:()=>void
}) {
  const listId=useId();
  const [index,setIndex]=useState(p.initial ?? -1);
  const [checked,setChecked]=useState<string[]>([]);
  const [value,setValue]=useState('');
  const current=p.native ? p.initial! : index;
  const multi=p.kind==='multiple';
  const [move,setMove]=useState<{target:number;key:string}>();
  const lastStep=useRef<number|undefined>(undefined);
  const moveTo=(target:number,key:string)=>{
    lastStep.current=undefined;
    setMove({target,key});
  };
  useEffect(()=>{
    if (!move) return;
    if (current===move.target) {
      setMove(undefined);
      send(move.key,move.key==='\r');
    } else if (lastStep.current!==current) {
      lastStep.current=current;
      if (!send(current<move.target?'\x1b[B':'\x1b[A')) setMove(undefined);
    }
  },[move,current,send]);
  const focusEntry=useCallback(()=>{
    panel.current?.querySelector<HTMLElement>('[data-prompt-entry]')?.focus({preventScroll:true});
  },[panel]);
  useLayoutEffect(()=>{
    if (focused) focusEntry();
  },[focused,focusEntry]);
  const answer=()=>{
    if (p.native) {send('\r',true);return;}
    const reply=p.kind==='text'?value:multi?p.options.filter(o=>checked.includes(o.value)).map(o=>o.value).join(p.separator):
      p.options[current]?.value;
    if (reply!==undefined && !/[\x00-\x1f\x7f]/.test(reply)) send(reply+'\r',true);
  };
  useEffect(()=>{
    if (current>=0 && focused) document.getElementById(listId+'-opt-'+current)?.scrollIntoView({block:'nearest'});
  },[current,focused,listId]);
  const toggle=(i:number)=>{
    const v=p.options[i]!.value;
    setChecked(old=>old.includes(v)?old.filter(item=>item!==v):[...old,v]);
  };
  const activate=(i:number)=>{
    focusEntry();
    if (p.native) moveTo(i,multi?' ':'\r');
    else if (multi) {setIndex(i);toggle(i);}
    else send(p.options[i]!.value+'\r',true);
  };
  const confirm=p.kind==='confirm';
  const title=multi ? p.title.replace(/[（(]可多选[，,]\s*以(?:逗号|空格)分隔[）)][:：]?$/, '').trim() || p.title : p.title;
  return <div ref={panel} className="terminal-program-input" role="group" aria-label="交互式输入"
    onKeyDown={e=>{
      if (e.nativeEvent.isComposing || e.metaKey || e.altKey) return;
      if (e.ctrlKey && e.key.toLowerCase()==='c' && !window.getSelection()?.toString()) {
        e.preventDefault();send('\x03',true);return;
      }
      if (e.ctrlKey) return;
      if (e.key==='Escape') {e.preventDefault();leave();return;}
      const onButton=(e.target as HTMLElement).closest('button');
      if (e.key==='Enter') {
        if (onButton) return;
        e.preventDefault();if (!e.repeat) answer();return;
      }
      if (p.kind==='text') return;
      if (['ArrowUp','ArrowDown'].includes(e.key) || (confirm && ['ArrowLeft','ArrowRight'].includes(e.key))) {
        e.preventDefault();focusEntry();setMove(undefined);
        const up=e.key==='ArrowUp'||e.key==='ArrowLeft';
        if (p.native) send(up?'\x1b[A':'\x1b[B');
        else setIndex(i=>i<0 ? (up?p.options.length-1:0) : (i+p.options.length+(up?-1:1))%p.options.length);
      } else if (e.key===' ' && !onButton && multi && current>=0) {
        e.preventDefault();if (!e.repeat) {if (p.native) send(' ');else toggle(current);}
      } else if (confirm && /^[yn]$/i.test(e.key)) {
        e.preventDefault();focusEntry();setIndex(e.key.toLowerCase()==='y'?0:1);
      }
    }}>
    <header><strong>{title}</strong><button type="button" className="program-native" onClick={leave}>原生输入 <kbd>Esc</kbd></button></header>
    {p.kind==='text'?<form onSubmit={e=>{e.preventDefault();answer();}}>
      <input data-prompt-entry aria-label={p.title} value={value} onChange={e=>setValue(e.target.value)} autoComplete="off"/>
      <button className="program-submit">提交 <kbd>↵</kbd></button>
    </form>:<>
      <div data-prompt-entry tabIndex={0} role="listbox" aria-label={title} aria-multiselectable={multi}
        aria-orientation={confirm?'horizontal':'vertical'} aria-describedby={listId+'-keys'}
        className={'program-options'+(confirm?' program-confirm':'')}
        aria-activedescendant={current<0?undefined:listId+'-opt-'+current}>
        {p.options.map((o,i)=>{
          const selected=multi?(p.native?o.checked:checked.includes(o.value)):current===i;
          return <div key={o.value} role="option" aria-selected={!!selected} aria-label={o.label} data-active={current===i} id={listId+'-opt-'+i}
            onMouseDown={e=>e.preventDefault()} onClick={()=>activate(i)}>
            {multi && <span aria-hidden="true" className="program-check">{selected && <Icon name="check" size={12}/>}</span>}
            {o.label}{confirm && <kbd aria-hidden="true">{o.value[0]!.toUpperCase()}</kbd>}
          </div>;
        })}
      </div>
      <footer>
        <div id={listId+'-keys'} className="program-keys">
          <span><kbd>{confirm?'← →':'↑ ↓'}</kbd> 选择</span>
          {multi && <span><kbd>空格</kbd> 勾选</span>}
          {!multi && <span><kbd>↵</kbd> 确认</span>}
        </div>
        {multi && <button type="button" className="program-submit" onClick={answer}>确认选择 <kbd>↵</kbd></button>}
      </footer>
    </>}
  </div>;
}
