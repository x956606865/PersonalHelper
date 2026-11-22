import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Dialog, useToast } from '../components/ui';
import { Icon } from '../components/icon';

const prefix = 'reipanel.terminal.savedCommand.';
interface SavedCommand { name: string; command: string }

function readSavedCommands(): SavedCommand[] {
  const entries: SavedCommand[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(prefix)) continue;
    const command = localStorage.getItem(key);
    if (command !== null) entries.push({ name: key.slice(prefix.length), command });
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

export function SaveCommandDialog({ command, close }: { command: string; close: () => void }) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const toast = useToast();
  const id = useId();
  return <Dialog title="存为常用命令" onClose={close} footer={<>
    <button type="button" className="btn btn-secondary" onClick={close}>取消</button>
    <button type="submit" form={id} className="btn btn-primary" disabled={!name.trim()}>保存</button>
  </>}>
    <form id={id} onSubmit={e => {
      e.preventDefault();
      const label = name.trim();
      if (!label) return;
      try {
        const key = prefix + label;
        const existing = localStorage.getItem(key);
        if (existing !== null && existing !== command) { setError('名称已被其他命令使用'); return; }
        localStorage.setItem(key, command);
      } catch { setError('无法保存到本机'); return; }
      toast('success', '已保存「' + label + '」');
      close();
    }}>
      <label className="mark-field">名称<input className="input" value={name} onChange={e => { setName(e.target.value); setError(''); }}/></label>
      {error && <div role="alert">{error}</div>}
      <pre className="saved-command-preview">{command}</pre>
    </form>
  </Dialog>;
}

export function SavedCommandPicker({ disabled, fill, focusEditor, onOpen }: {
  disabled: boolean; fill: (command: string) => void; focusEditor: () => void; onOpen: () => void;
}) {
  const [items, setItems] = useState<SavedCommand[]>();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const row = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const needle = query.trim().toLowerCase();
  const matches = items?.filter(({ name, command }) => name.toLowerCase().includes(needle) || command.toLowerCase().includes(needle)) ?? [];
  useLayoutEffect(() => { row.current?.scrollIntoView({ block:'nearest' }); }, [index, query]);
  const close = () => { setItems(undefined); focusEditor(); };
  const choose = (entry: SavedCommand) => { setItems(undefined); fill(entry.command); };
  return <div className="saved-command-picker" onClick={e => e.stopPropagation()} onBlur={e => {
    if (!e.currentTarget.contains(e.relatedTarget)) setItems(undefined);
  }}>
    <button type="button" title="常用命令" aria-label="常用命令" aria-expanded={!!items} disabled={disabled} onClick={() => {
      if (items) { close(); return; }
      onOpen(); setQuery(''); setIndex(0); setItems(readSavedCommands());
    }}><Icon name="book" size={14}/>常用命令</button>
    {items && <div className="entry-history" role="search" aria-label="常用命令">
      <div className="entry-history-query"><Icon name="search" size={14}/>
        <input autoFocus role="combobox" aria-label="搜索常用命令" aria-expanded="true" aria-controls={listId}
          aria-activedescendant={matches[index] ? listId + '-' + index : undefined}
          value={query} placeholder="搜索名称或命令" onChange={e => { setQuery(e.target.value); setIndex(0); }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === 'Escape') { e.preventDefault(); close(); }
            else if (e.key === 'Enter') e.preventDefault();
            else if (e.key === 'ArrowRight' && matches[index]) { e.preventDefault(); choose(matches[index]); }
            else if (['ArrowUp', 'ArrowDown', 'Tab'].includes(e.key)) {
              e.preventDefault();
              const step = e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey) ? -1 : 1;
              if (matches.length) setIndex((index + step + matches.length) % matches.length);
            }
          }}/>
        <span>↑↓ 选择 · → 填入</span>
      </div>
      <div className="entry-history-list" role="listbox" id={listId} aria-label="常用命令结果">
        {matches.map((entry, i) => <button key={entry.name} type="button" role="option" tabIndex={-1}
          id={listId + '-' + i} aria-selected={index === i} ref={index === i ? row : undefined}
          onMouseDown={e => e.preventDefault()} onClick={() => choose(entry)}>
          <strong>{entry.name}</strong><code>{entry.command}</code>
        </button>)}
        {!matches.length && <span>{items.length ? '无匹配命令' : '还没有保存的命令'}</span>}
      </div>
    </div>}
  </div>;
}
