import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Dialog, useToast } from '../components/ui';
import { Icon } from '../components/icon';

const prefix = 'reipanel.terminal.savedCommand.';
export interface CommandParameter { label: string; start: number; end: number }
interface SavedCommand { name: string; command: string; parameter?: CommandParameter }

// Older entries are literal shell text. A NUL tag distinguishes a parameter record
// even when a previously saved command itself looks like JSON.
const parameterTag = '\0parameter:';
function readEntry(name: string, value: string): SavedCommand {
  if (!value.startsWith(parameterTag)) return { name, command: value };
  const { command, parameter } = JSON.parse(value.slice(parameterTag.length));
  return { name, command, parameter };
}

function CommandPreview({ command, parameter }: Pick<SavedCommand, 'command' | 'parameter'>) {
  if (!parameter) return command;
  return <>{command.slice(0, parameter.start)}<mark className="saved-parameter" title={parameter.label}>
    {command.slice(parameter.start, parameter.end)}</mark>{command.slice(parameter.end)}</>;
}

function readSavedCommands(): SavedCommand[] {
  const entries: SavedCommand[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(prefix)) continue;
    const command = localStorage.getItem(key);
    if (command !== null) entries.push(readEntry(key.slice(prefix.length), command));
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

export function SaveCommandDialog({ command, close }: { command: string; close: () => void }) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [selection, setSelection] = useState<[number, number]>([0, 0]);
  const [parameter, setParameter] = useState<CommandParameter>();
  const canSave = !!name.trim() && (!parameter || !!parameter.label.trim());
  const toast = useToast();
  const id = useId();
  return <Dialog title="存为常用命令" onClose={close} footer={<>
    <button type="button" className="btn btn-secondary" onClick={close}>取消</button>
    <button type="submit" form={id} className="btn btn-primary" disabled={!canSave}>保存</button>
  </>}>
    <form id={id} onSubmit={e => {
      e.preventDefault();
      const label = name.trim();
      if (!canSave) return;
      try {
        const key = prefix + label;
        const existing = localStorage.getItem(key);
        if (existing !== null && readEntry(label, existing).command !== command) { setError('名称已被其他命令使用'); return; }
        localStorage.setItem(key, parameter ? parameterTag + JSON.stringify({
          command, parameter: { ...parameter, label: parameter.label.trim() },
        }) : command);
      } catch { setError('无法保存到本机'); return; }
      toast('success', '已保存「' + label + '」');
      close();
    }}>
      <label className="mark-field">名称<input className="input" value={name} onChange={e => { setName(e.target.value); setError(''); }}/></label>
      {error && <div role="alert">{error}</div>}
      {parameter ? <>
        <pre className="saved-command-preview"><CommandPreview command={command} parameter={parameter}/></pre>
        <div className="saved-parameter-fields">
          <label className="mark-field">参数名称<input autoFocus className="input" value={parameter.label} placeholder="例如：端口"
            onChange={e => setParameter({ ...parameter, label: e.target.value })}/></label>
          <button type="button" className="btn btn-secondary" onClick={() => {
            setParameter(undefined); setSelection([0, 0]);
          }}>取消标记</button>
        </div>
      </> : <>
        {/* Native readonly fields on macOS skip arrow-key text navigation. Keep the original
            value fixed while allowing normal keyboard and pointer selection. */}
        <textarea aria-readonly="true" className="saved-command-preview" aria-label="命令原文" value={command} rows={1}
          onBeforeInput={e => e.preventDefault()} onChange={() => {}}
          onSelect={e => setSelection([e.currentTarget.selectionStart, e.currentTarget.selectionEnd])}/>
        <button type="button" className="btn btn-secondary" disabled={selection[0] === selection[1]}
          onClick={() => setParameter({ start: selection[0], end: selection[1], label: '' })}>将选中文字设为参数</button>
      </>}
    </form>
  </Dialog>;
}

export function SavedCommandPicker({ disabled, fill, focusEditor, onOpen }: {
  disabled: boolean; fill: (command: string, parameter?: CommandParameter) => void; focusEditor: () => void; onOpen: () => void;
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
  const choose = (entry: SavedCommand) => { setItems(undefined); fill(entry.command, entry.parameter); };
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
          <strong>{entry.name}</strong><code><CommandPreview {...entry}/></code>
        </button>)}
        {!matches.length && <span>{items.length ? '无匹配命令' : '还没有保存的命令'}</span>}
      </div>
    </div>}
  </div>;
}
