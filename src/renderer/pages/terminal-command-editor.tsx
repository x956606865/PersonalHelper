import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { Terminal } from '@xterm/xterm';
import { useEditorRequest } from './terminal-editor-bridge';
import { Icon } from '../components/icon';

export function TerminalCommandEditor({ term, input, directory, fontFamily, fontSize, submit, transfer, recent }: {
  term: Terminal;
  input: RefObject<HTMLTextAreaElement | null>;
  directory: string;
  fontFamily: string;
  fontSize: number;
  submit: (text: string) => void;
  transfer: (text: string, afterCursor: number, key: string) => void;
  recent: readonly string[];
}) {
  const historyIndex = useRef<number | undefined>(undefined);
  const savedDraft = useRef('');
  const request = useEditorRequest(term);
  const cycle = useRef<{ original: string; cursor: number; result: string; end: number; choice: number; count: number } | undefined>(undefined);
  const [completion, setCompletion] = useState('');
  const [query, setQuery] = useState<string>();
  const [matches, setMatches] = useState<string[]>([]);
  const [selected, setSelected] = useState(0);
  const [loading, setLoading] = useState(false);
  const selectedRow = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    selectedRow.current?.scrollIntoView({ block: 'nearest' });
  }, [matches, selected]);
  const returnSelection = useRef([0, 0]);
  const clearCompletion = () => { cycle.current = undefined; setCompletion(''); };
  const complete = (back: boolean) => {
    const field = input.current!;
    const start = field.selectionStart, end = field.selectionEnd, draft = field.value;
    const last = cycle.current;
    const cycling = last && last.result === draft && last.end === end && start === end && last.count > 1;
    const choice = cycling ? (last.choice - 1 + last.count + (back ? -1 : 1)) % last.count + 1 : 1;
    const original = cycling ? last.original : draft.slice(0, start) + draft.slice(end);
    const cursor = cycling ? last.cursor : Array.from(draft.slice(0, start)).length;
    request('c', original, cursor, choice, reply => {
      if (input.current !== field || field.value !== draft || field.selectionStart !== start || field.selectionEnd !== end) return;
      const result = reply.rows[0];
      if (!reply.count || result === undefined) {
        cycle.current = undefined; setCompletion('无补全项'); return;
      }
      const caret = Array.from(result).slice(0, reply.cursor).join('').length;
      field.value = result;
      field.setSelectionRange(caret, caret);
      historyIndex.current = undefined;
      cycle.current = { original, cursor, result, end: caret, choice, count: reply.count };
      setCompletion(reply.count > 1 ? `补全 ${choice}/${reply.count} · Tab 切换` : '');
    });
  };
  const findHistory = (text: string) => {
    setQuery(text); setSelected(0); setMatches([]); setLoading(true);
    request('h', text, 0, 0, reply => { setLoading(false); setMatches(reply.rows); });
  };
  const closeHistory = (replacement?: string) => {
    const field = input.current!;
    setQuery(undefined);
    field.focus();
    if (replacement === undefined) field.setSelectionRange(returnSelection.current[0]!, returnSelection.current[1]!);
    else {
      field.value = replacement;
      field.setSelectionRange(replacement.length, replacement.length);
      historyIndex.current = undefined;
    }
  };
  const execute = () => submit(input.current!.value);
  return <>
    {query !== undefined && <div className="entry-history" role="search" aria-label="命令历史">
      <div className="entry-history-query">
        <Icon name="search" size={14}/>
        <input autoFocus value={query} aria-label="搜索命令历史" placeholder="搜索命令历史"
          onChange={e => findHistory(e.target.value)} onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === 'Escape') { e.preventDefault(); closeHistory(); }
            else if (e.key === 'Enter') {
              e.preventDefault();
              if (matches[selected] !== undefined) submit(matches[selected]!);
            } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'r')) {
              e.preventDefault();
              if (matches.length) setSelected(i => (i + matches.length + (e.key === 'ArrowUp' ? -1 : 1)) % matches.length);
            }
          }}/>
        <span>↵ 执行 · Esc 返回</span>
      </div>
      <div className="entry-history-list" role="listbox" aria-label="匹配的命令">
        {matches.map((command, i) => <button type="button" role="option" key={command}
          aria-selected={selected === i} title={command} ref={i === selected ? selectedRow : undefined}
          onMouseDown={e => e.preventDefault()} onClick={() => closeHistory(command)}>{command}</button>)}
        {!matches.length && <span>{loading ? '正在搜索…' : '无匹配命令'}</span>}
      </div>
    </div>}
    <div className="terminal-command-editor" onClick={() => input.current?.focus()}>
      <div className="entry-directory" title={directory}>
        <Icon name="folder" size={14}/><span>{directory}</span>{completion && <output>{completion}</output>}
      </div>
      <div className="entry-line">
        <Icon name="chevronRight" size={16}/>
        <textarea ref={input} aria-label="命令编辑器" rows={1} spellCheck={false}
          autoCapitalize="off" autoCorrect="off" placeholder="输入命令" style={{fontFamily, fontSize}}
          onInput={() => { historyIndex.current = undefined; clearCompletion(); }}
          onFocus={() => { if (query !== undefined) setQuery(undefined); }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            const field = event.currentTarget;
            if (event.key === 'Tab' && !event.metaKey && !event.ctrlKey && !event.altKey) {
              event.preventDefault(); complete(event.shiftKey); return;
            }
            if (event.key === 'Shift') return;
            clearCompletion();
            if (event.ctrlKey && !event.metaKey && !event.altKey && event.key === 'r') {
              event.preventDefault();
              returnSelection.current = [field.selectionStart, field.selectionEnd];
              findHistory(''); return;
            }
            if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.ctrlKey) {
              event.preventDefault(); execute(); return;
            }
            const backward = event.key === 'ArrowUp';
            if (!event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey &&
                (backward || event.key === 'ArrowDown') && field.selectionStart === field.selectionEnd &&
                !(backward ? field.value.slice(0, field.selectionStart) : field.value.slice(field.selectionEnd)).includes('\n')) {
              if (backward && !recent.length) {
                event.preventDefault();
                transfer(field.value, Array.from(field.value.slice(field.selectionEnd)).length, '\x1b[A');
                return;
              }
              const at = historyIndex.current ?? recent.length;
              const next = at + (backward ? -1 : 1);
              if (next >= 0 && next <= recent.length) {
                if (historyIndex.current === undefined) savedDraft.current = field.value;
                field.value = recent[next] ?? savedDraft.current;
                historyIndex.current = next;
                field.setSelectionRange(field.value.length, field.value.length);
                event.preventDefault(); return;
              }
            }
            let key: string | undefined;
            if (event.ctrlKey && !event.metaKey && ['c', 'd', 'z', 'l'].includes(event.key)) {
              key = String.fromCharCode(event.key.charCodeAt(0) - 96);
            }
            if (key !== undefined) {
              event.preventDefault();
              transfer(field.value, Array.from(field.value.slice(field.selectionEnd)).length, key);
            }
          }} />
        <div className="entry-actions">
          <span title="Shift + Return">⇧↵ 换行</span>
          <button type="button" aria-label="执行命令" title="执行命令（↵）" onClick={event => { event.stopPropagation(); execute(); }}>↵</button>
        </div>
      </div>
    </div>
  </>;
}
