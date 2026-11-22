import { Fragment, useId, useLayoutEffect, useRef, useState } from 'react';
import { Dialog, useToast } from '../components/ui';
import { Icon } from '../components/icon';

const prefix = 'reipanel.terminal.savedCommand.';
export interface CommandParameter { label: string; start: number; end: number }
export interface SavedCommand { name: string; command: string; parameters: CommandParameter[] }

// Older entries are literal shell text. A NUL tag distinguishes a parameter record
// even when a previously saved command itself looks like JSON.
const parameterTag = '\0parameter:';
function readEntry(name: string, value: string): SavedCommand {
  if (!value.startsWith(parameterTag)) return { name, command: value, parameters: [] };
  const { command, parameter, parameters } = JSON.parse(value.slice(parameterTag.length));
  return { name, command, parameters: parameters ?? (parameter ? [parameter] : []) };
}

function CommandPreview({ command, parameters }: Pick<SavedCommand, 'command' | 'parameters'>) {
  let end = 0;
  return <>{parameters.map((p, index) => {
    const literal = command.slice(end, p.start);
    end = p.end;
    return <Fragment key={index}>{literal}<mark className="saved-parameter" title={p.label}>{command.slice(p.start, p.end)}</mark></Fragment>;
  })}{command.slice(end)}</>;
}

// Positions are UTF-16 offsets, matching textarea.selectionStart/End.
export function resizeParameter(parameters: CommandParameter[], index: number, delta: number) {
  return parameters.map((p, i) => i < index ? p : {
    ...p, start: i === index ? p.start : p.start + delta, end: p.end + delta,
  });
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

function parametersAfterEdit(previous: string, next: string, parameters: CommandParameter[], caret: number) {
  let start = 0, end = previous.length, nextEnd = next.length;
  while (start < caret && start < end && previous[start] === next[start]) start++;
  while (end > start && nextEnd > start && previous[end - 1] === next[nextEnd - 1]) { end--; nextEnd--; }
  const delta = next.length - previous.length;
  return parameters.flatMap(p => {
    if (p.end < start || (p.end === start && (start !== end || /^\s/.test(next.slice(start, nextEnd))))) return [p];
    if (p.start >= end && !(p.start === start && p.end === start)) return [{ ...p, start: p.start + delta, end: p.end + delta }];
    if (start >= p.start && end <= p.end) return [{ ...p, end: p.end + delta }];
    // An edit crossing a mark boundary removes just the affected mark.
    return [];
  });
}

export function SaveCommandDialog({ source, close }: { source: string | SavedCommand; close: () => void }) {
  const original = typeof source === 'string' ? undefined : source;
  const [name, setName] = useState(original?.name ?? '');
  const [command, setCommand] = useState(typeof source === 'string' ? source : source.command);
  const [error, setError] = useState('');
  const [selection, setSelection] = useState<[number, number]>([0, 0]);
  const [parameters, setParameters] = useState<CommandParameter[]>(original?.parameters ?? []);
  const names = useRef<(HTMLInputElement | null)[]>([]);
  const focusNew = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (focusNew.current !== undefined) names.current[focusNew.current]?.focus();
    focusNew.current = undefined;
  }, [parameters]);
  const canMark = selection[1] > selection[0] && selection[1] <= command.length &&
    parameters.every(p => selection[1] <= p.start || selection[0] >= p.end);
  const canSave = !!name.trim() && !!command.trim() && parameters.every(p => !!p.label.trim() && p.end > p.start);
  const toast = useToast();
  const id = useId();
  return <Dialog title={original ? '编辑常用命令' : '存为常用命令'} onClose={close} footer={<>
    <button type="button" className="btn btn-secondary" onClick={close}>取消</button>
    <button type="submit" form={id} className="btn btn-primary" disabled={!canSave}>保存</button>
  </>}>
    <form className="saved-command-form" id={id} onSubmit={e => {
      e.preventDefault();
      const label = name.trim();
      if (!canSave) return;
      try {
        const key = prefix + label;
        const existing = localStorage.getItem(key);
        if (original && localStorage.getItem(prefix + original.name) === null) {
          setError('这条命令已被移走，请重新打开常用命令'); return;
        }
        if (existing !== null && (original ? label !== original.name : readEntry(label, existing).command !== command)) { setError('名称已被其他命令使用'); return; }
        localStorage.setItem(key, parameters.length ? parameterTag + JSON.stringify({
          command, parameters: parameters.map(p => ({ ...p, label: p.label.trim() })),
        }) : command);
        if (original && original.name !== label) localStorage.removeItem(prefix + original.name);
      } catch { setError('无法保存到本机'); return; }
      toast('success', '已保存「' + label + '」');
      close();
    }}>
      <label className="mark-field">名称<input className="input" value={name} onChange={e => { setName(e.target.value); setError(''); }}/></label>
      {error && <div role="alert">{error}</div>}
      <label className="mark-field">命令原文
        <textarea aria-readonly={!original} className="saved-command-preview" value={command} rows={1}
          onBeforeInput={e => { if (!original) e.preventDefault(); }}
          onChange={e => {
            if (!original) return;
            const text = e.currentTarget.value;
            setParameters(parametersAfterEdit(command, text, parameters, e.currentTarget.selectionEnd));
            setCommand(text);
          }}
          onSelect={e => setSelection([e.currentTarget.selectionStart, e.currentTarget.selectionEnd])}/>
      </label>
      <button type="button" className="btn btn-secondary" disabled={!canMark} onClick={() => {
        const added = { start: selection[0], end: selection[1], label: '' };
        const sorted = [...parameters, added].sort((a, b) => a.start - b.start);
        focusNew.current = sorted.indexOf(added);
        setParameters(sorted);
      }}>将选中文字设为参数</button>
      {parameters.map((p, i) => <div key={i} className="saved-parameter-fields">
        <label className="mark-field">参数名称<input ref={el => { names.current[i] = el; }} className="input" value={p.label} placeholder="例如：端口"
          onChange={e => setParameters(parameters.map((item, j) => j === i ? { ...p, label: e.target.value } : item))}/></label>
        <label className="mark-field">默认值<textarea className="input saved-parameter-default" rows={1}
          value={command.slice(p.start, p.end)} onChange={e => {
            const value = e.target.value;
            setCommand(command.slice(0, p.start) + value + command.slice(p.end));
            setParameters(resizeParameter(parameters, i, value.length - (p.end - p.start)));
            setSelection([0, 0]);
          }}/></label>
        <button type="button" className="btn btn-secondary" onClick={() => {
          setParameters(parameters.filter((_, j) => j !== i));
          setSelection([0, 0]);
        }}>取消标记</button>
      </div>)}
    </form>
  </Dialog>;
}

export function SavedCommandPicker({ disabled, fill, edit, focusEditor, onOpen }: {
  edit: (entry: SavedCommand) => void;
  disabled: boolean; fill: (command: string, parameters: CommandParameter[]) => void; focusEditor: () => void; onOpen: () => void;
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
  const choose = (entry: SavedCommand) => { setItems(undefined); fill(entry.command, entry.parameters); };
  const editEntry = (entry: SavedCommand) => { close(); edit(entry); };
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
            else if (e.key === 'F2' && matches[index]) { e.preventDefault(); editEntry(matches[index]); }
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
        {matches.map((entry, i) => <div key={entry.name} className="saved-command-row" role="presentation">
          <button type="button" role="option" tabIndex={-1}
          id={listId + '-' + i} aria-selected={index === i} ref={index === i ? row : undefined}
          onMouseDown={e => e.preventDefault()} onClick={() => choose(entry)}>
          <strong>{entry.name}</strong><code><CommandPreview {...entry}/></code>
          </button>
          <button type="button" className="saved-command-edit" aria-label={'编辑「' + entry.name + '」'} title="编辑（F2）"
            onMouseDown={e => e.preventDefault()} onClick={() => editEntry(entry)}><Icon name="pencil" size={14}/></button>
        </div>)}
        {!matches.length && <span>{items.length ? '无匹配命令' : '还没有保存的命令'}</span>}
      </div>
    </div>}
  </div>;
}
