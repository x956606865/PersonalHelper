import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Icon } from './icon';
import './model-field.css';

function matchesQuery(models:string[], search:string) {
  const words = search.trim().toLowerCase().split(/\s+/);
  return models.filter(id => words.every(word => id.toLowerCase().includes(word)));
}

export function ModelField({label = '模型', value, models, onChange, disabled, loading, filter, emptyText}: {
  label?:string; value:string; models:string[]; onChange:(id:string) => void; disabled?:boolean; loading?:boolean;
  filter?:ReactNode; emptyText?:string;
}) {
  const id = useId();
  const anchor = '--model-' + id.replace(/[^a-zA-Z0-9_-]/g,'');
  const listId = id + '-list';
  const [open,setOpen] = useState(false);
  const [query,setQuery] = useState<string>();
  const [active,setActive] = useState(-1);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const previous = useRef(value);
  const matches = matchesQuery(models,query ?? '');
  const typed = query?.trim() ?? '';
  const offerTyped = !!typed && !matches.includes(typed);
  const options = offerTyped ? [...matches,typed] : matches;
  const index = active >= 0 && active < options.length ? active : typed ? Math.max(0,matches.indexOf(typed)) : -1;

  const highlighted = index < 0 ? value : options[index];

  useEffect(() => {
    if (open && index >= 0) list.current?.children[index]?.scrollIntoView({block:'nearest'});
  },[open,index]);

  function close() { setOpen(false); setQuery(undefined); setActive(-1); }
  function choose(model:string) { onChange(model); close(); }

  return <div className="model-field">
    <label htmlFor={id}>{label}</label>
    <div className="model-field-row"><div className="model-input">
      <input id={id} ref={input} role="combobox" className="input mono" autoComplete="off" spellCheck={false}
        style={{anchorName:anchor} as CSSProperties} aria-expanded={open} aria-controls={open ? listId : undefined}
        aria-autocomplete="list" aria-activedescendant={open && options[index] ? id + '-' + index : undefined}
        placeholder="搜索模型或输入模型 ID" value={query ?? value} disabled={disabled}
        onFocus={e => { previous.current = value; setOpen(true); e.currentTarget.select(); }}
        onClick={() => { if (!open) { previous.current = value; setOpen(true); input.current?.select(); } }}
        onBlur={() => {
          if (query !== undefined && options[index] && options[index] !== value) onChange(options[index]!);
          close();
        }}
        onChange={e => {
          if (!open) previous.current = value;
          const text = e.target.value;
          setQuery(text); setOpen(true); setActive(-1);
          const results = text.trim() ? matchesQuery(models,text) : [];
          onChange(results.find(model => model === text.trim()) ?? results[0] ?? text.trim());
        }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault(); setOpen(true);
            setActive(e.key === 'ArrowDown' ? Math.min(index+1,options.length-1) : index < 0 ? options.length-1 : Math.max(0,index-1));
          } else if (open && e.key === 'Enter') {
            e.preventDefault();
            if (options[index]) choose(options[index]!); else close();
          } else if (open && e.key === 'Escape') {
            e.preventDefault(); e.stopPropagation();
            if (query !== undefined) onChange(previous.current);
            close();
          }
        }}/>
      <Icon name="chevronDown" size={14}/>
    </div>{filter}</div>
    {open && !disabled && <div role="listbox" id={listId} aria-label={label + '候选'} popover="manual"
      ref={node => { list.current = node; if (node && !node.matches(':popover-open')) node.showPopover(); }}
      style={{positionAnchor:anchor} as CSSProperties} className="model-options">
      {options.map((model,i) => <div key={model} id={id + '-' + i} role="option" aria-selected={model === highlighted} data-active={i === index || undefined}
        onMouseDown={e => e.preventDefault()} onClick={() => choose(model)}>
        {i === matches.length ? <><span className="muted">使用模型 ID</span><strong>{model}</strong></> : <span>{model}</span>}
        {model === highlighted && <Icon name="check" size={14}/>}
      </div>)}
      {!options.length && <div className="model-options-empty">{loading ? '正在拉取模型…' : emptyText ?? '可直接输入模型 ID'}</div>}
    </div>}
  </div>;
}
