import { useEffect, useId, useRef, useState } from 'react';
import { Icon, type IconName } from '../components/icon';

export interface TerminalTool {
  id:string;
  name:string;
  icon:IconName;
  disabled?:boolean;
  pressed?:boolean;
  title?:string;
  open:()=>void;
}
const preference='reipanel.terminal.pinnedTools';
function readPins():string[] {
  try {
    const value:unknown=JSON.parse(localStorage.getItem(preference) ?? '[]');
    return Array.isArray(value) ? [...new Set(value.filter((id):id is string=>typeof id==='string'))] : [];
  } catch { return []; }
}

export function TerminalToolPicker({tools}:{tools:TerminalTool[]}) {
  const [pins,setPins]=useState(readPins);
  const menu=useRef<HTMLDivElement>(null);
  const id=useId();
  useEffect(()=>{
    const sync=(event:StorageEvent)=>{if(event.key===preference || event.key===null)setPins(readPins());};
    window.addEventListener('storage',sync);
    return ()=>window.removeEventListener('storage',sync);
  },[]);

  function togglePin(tool:string) {
    const current=readPins();
    const next=current.includes(tool) ? current.filter(id=>id!==tool) : [...current,tool];
    localStorage.setItem(preference,JSON.stringify(next));
    setPins(next);
  }
  function launch(tool:TerminalTool) {
    menu.current?.hidePopover();
    tool.open();
  }
  return <>
    {pins.map(id=>{
      const tool=tools.find(item=>item.id===id);
      return tool && <button type="button" key={id} className="terminal-icon terminal-pinned-tool" title={tool.title ?? tool.name} aria-label={tool.name}
        aria-pressed={tool.pressed} disabled={tool.disabled} onClick={()=>launch(tool)}><Icon name={tool.icon}/></button>;
    })}
    <button type="button" className="terminal-icon terminal-labeled terminal-picker-trigger" popoverTarget={id}
      aria-haspopup="dialog" aria-label="终端工具" title="终端工具"><Icon name="grid"/>工具<Icon name="chevronDown" size={12}/></button>
    <div id={id} ref={menu} popover="auto" className="terminal-tool-menu" role="dialog" aria-label="终端工具">
      {tools.map(tool=>{
        const pinned=pins.includes(tool.id);
        const pinLabel=(pinned?'取消固定':'固定')+tool.name;
        return <div className="terminal-tool-row" key={tool.id}>
          <button type="button" className="terminal-tool-launch" title={tool.title} disabled={tool.disabled} aria-pressed={tool.pressed}
            onClick={()=>launch(tool)}><Icon name={tool.icon}/>{tool.name}</button>
          <button type="button" className="terminal-icon terminal-pin" aria-label={pinLabel} title={pinLabel} aria-pressed={pinned}
            onClick={()=>togglePin(tool.id)}><Icon name="pin" size={14}/></button>
        </div>;
      })}
    </div>
  </>;
}
