import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { Terminal } from '@xterm/xterm';
import { useEditorRequest } from './terminal-editor-bridge';
import { useTerminalCompletion } from './terminal-completion';
import { useHistorySuggestion } from './terminal-history-suggestion';
import { TerminalDraftHighlight } from './terminal-draft-highlight';
import { api } from '../lib/bridge';
import { Icon } from '../components/icon';
import { resizeParameter, SavedCommandPicker, type CommandParameter, type SavedCommand } from './terminal-saved-commands';
import { TerminalPromptContext } from './terminal-prompt-context';

export function TerminalCommandEditor({ remote, agentEntry, editSavedCommand, term, input, paneId, directory, branch, fontFamily, fontSize, submit, runContextCommand, transfer, ready }: {
  agentEntry?: ReactNode;
  editSavedCommand: (entry: SavedCommand) => void;
  term: Terminal;
  paneId: string;
  remote?:string;
  runContextCommand: (command: string) => void;
  input: RefObject<HTMLTextAreaElement | null>;
  directory: string;
  branch?: string;
  fontFamily: string;
  fontSize: number;
  submit: (text: string) => void;
  transfer: (text: string, afterCursor: number, key: string) => void;
  ready: boolean;
}) {
  const navigation = useRef<{ draft: string; cursor: number; index: number }>(undefined);
  const [queued, setQueued] = useState<string>();
  const request = useEditorRequest(term, ready);
  useLayoutEffect(() => {
    if (!ready) return;
    return api.terminal?.onReadJobs(paneId, () => new Promise(resolve => {
      const timeout = window.setTimeout(() => resolve(null), 4000);
      request('j', '', 0, reply => {
        window.clearTimeout(timeout);
        resolve(reply.rows.join('\n'));
      });
    }));
  }, [paneId, ready, request]);
  const [draft, setDraft] = useState('');
  const [slots, setSlots] = useState<{ text: string; parameters: CommandParameter[]; index: number }>();
  const activeSlot = slots?.parameters[slots.index];
  const [composing, setComposing] = useState(false);
  const overlay = useRef<HTMLDivElement>(null);
  const syncDraft = () => {
    const text = input.current?.value ?? '';
    setDraft(text);
    if (!slots || !activeSlot || text === slots.text) return;
    const end = activeSlot.end + text.length - slots.text.length;
    if (end < activeSlot.start || !text.startsWith(slots.text.slice(0, activeSlot.start)) ||
        !text.endsWith(slots.text.slice(activeSlot.end))) {
      setSlots(undefined);
      return;
    }
    setSlots({ ...slots, text, parameters: resizeParameter(slots.parameters, slots.index, text.length - slots.text.length) });
  };
  const syncScroll = () => {
    if (overlay.current && input.current) overlay.current.scrollTop = input.current.scrollTop;
  };
  const completion = useTerminalCompletion(input, request, syncDraft);
  const [query, setQuery] = useState<string>();
  const suggestion = useHistorySuggestion(input, request, !ready || !!slots || completion.active || query !== undefined || queued !== undefined);
  useLayoutEffect(syncScroll, [draft, suggestion.suffix]);
  const [matches, setMatches] = useState<string[]>([]);
  const [selected, setSelected] = useState(0);
  const [loading, setLoading] = useState(false);
  const selectedRow = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    selectedRow.current?.scrollIntoView({ block: 'nearest' });
  }, [matches, selected]);
  const returnSelection = useRef<[number, number, HTMLTextAreaElement['selectionDirection']]>([0, 0, 'none']);
  const findHistory = (text: string) => {
    setQuery(text); setSelected(0); setMatches([]); setLoading(true);
    request('h', text, 0, reply => { setLoading(false); setMatches(reply.rows); });
  };
  const fillDraft = (command: string, parameters: CommandParameter[] = []) => {
    const field = input.current!;
    field.focus();
    field.value = command;
    syncDraft();
    const first = parameters[0];
    field.setSelectionRange(first?.start ?? command.length, first?.end ?? command.length);
    setSlots(parameters.length > 1 ? { text: command, parameters, index: 0 } : undefined);
    navigation.current = undefined;
  };
  const closeHistory = (replacement?: string) => {
    setQuery(undefined);
    if (replacement !== undefined) fillDraft(replacement);
    else {
      input.current!.focus();
      input.current!.setSelectionRange(...returnSelection.current);
    }
  };
  const execute = () => {
    const text = input.current!.value;
    if (ready) submit(text);
    else setQueued(text);
  };
  useLayoutEffect(() => {
    if (ready && queued !== undefined) {
      setQueued(undefined);
      submit(queued);
    }
  }, [ready, queued, submit]);
  const moveHistory = (field: HTMLTextAreaElement, older: boolean) => {
    const previous = navigation.current;
    const index = Math.max(0, (previous?.index ?? 0) + (older ? 1 : -1));
    const draft = previous?.draft ?? field.value;
    const cursor = previous?.cursor ?? field.selectionStart;
    suggestion.dismiss();
    if (!index) {
      if (previous) {
        field.value = draft;
        syncDraft();
        field.setSelectionRange(cursor, cursor);
        suggestion.dismiss();
      }
      navigation.current = undefined;
      return;
    }
    const step = {draft, cursor, index};
    navigation.current = step;
    request('p', draft, 0, ({rows, count}) => {
      if (navigation.current !== step) return;
      if (!count || rows[0] === undefined) { navigation.current = undefined; return; }
      step.index = count;
      field.value = rows[0];
      syncDraft();
      field.setSelectionRange(field.value.length, field.value.length);
      suggestion.dismiss();
    }, index);
  };
  return <>
    {completion.popup}
    {query !== undefined && <div className="entry-history" role="search" aria-label="命令历史">
      <div className="entry-history-query">
        <Icon name="search" size={14}/>
        <input autoFocus value={query} aria-label="搜索命令历史" placeholder="搜索命令历史"
          onChange={e => findHistory(e.target.value)} onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            const tab = e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey;
            if (e.key === 'Escape') { e.preventDefault(); closeHistory(); }
            else if (e.key === 'Enter') e.preventDefault();
            else if (e.key === 'ArrowRight' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
              e.preventDefault();
              if (matches[selected] !== undefined) closeHistory(matches[selected]);
            } else if (tab || e.key === 'ArrowUp' || e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'r')) {
              e.preventDefault();
              const step = e.key === 'ArrowUp' || (tab && e.shiftKey) ? -1 : 1;
              if (matches.length) setSelected(i => (i + matches.length + step) % matches.length);
            }
          }}/>
        <span>Tab / ↑↓ 选择 · → 填入 · Esc 返回</span>
      </div>
      <div className="entry-history-list" role="listbox" aria-label="匹配的命令">
        {matches.map((command, i) => <button type="button" role="option" tabIndex={-1} key={command}
          aria-selected={selected === i} title={command} ref={i === selected ? selectedRow : undefined}
          onMouseDown={e => e.preventDefault()} onClick={() => closeHistory(command)}>{command}</button>)}
        {!matches.length && <span>{loading ? '正在搜索…' : '无匹配命令'}</span>}
      </div>
    </div>}
    <div className="terminal-command-editor" onClick={() => input.current?.focus()}>
      <div className="terminal-prompt-bar">
        <TerminalPromptContext remote={remote} paneId={paneId} directory={queued !== undefined ? '等待 zsh 就绪后执行…' : directory}
        branch={branch} ready={ready && queued === undefined} notice={completion.notice} request={request}
        run={runContextCommand} focusEditor={() => input.current?.focus()}/>
        {agentEntry}
        <SavedCommandPicker edit={editSavedCommand} disabled={!ready || queued !== undefined} onOpen={() => setQuery(undefined)}
          focusEditor={() => input.current?.focus()} fill={fillDraft}/>
      </div>
      {slots && activeSlot && <div className="entry-parameter-hint">
        <strong>{activeSlot.label}</strong><span>{slots.index + 1} / {slots.parameters.length}</span><span>Tab 下一项 · ⇧Tab 上一项 · Esc 结束</span>
      </div>}
      <div className="entry-line">
        <Icon name="chevronRight" size={16}/>
        <div className="entry-draft" style={{fontFamily, fontSize}} data-composing={composing || undefined}>
          <div className="entry-draft-colors" ref={overlay} aria-hidden="true">
            <TerminalDraftHighlight text={draft}/>{suggestion.suffix && <><wbr/><span className="entry-suggestion-suffix">{suggestion.suffix}</span></>}
          </div>
          <textarea ref={input} aria-label="命令编辑器" rows={1} readOnly={queued !== undefined} spellCheck={false}
            autoCapitalize="off" autoCorrect="off" placeholder="输入命令"
            aria-autocomplete="both" aria-controls={completion.listId} aria-activedescendant={completion.activeOption}
            onBlur={() => { setSlots(undefined); navigation.current = undefined; completion.close(); suggestion.blur(); }}
            onPointerDown={() => { setSlots(undefined); navigation.current = undefined; completion.close(); }}
            onInput={() => { syncDraft(); navigation.current = undefined; completion.onInput(); suggestion.refresh(); }}
            onSelect={suggestion.refresh} onScroll={syncScroll}
            onCompositionStart={() => { setComposing(true); suggestion.compose(true); }}
            onCompositionEnd={() => { setComposing(false); suggestion.compose(false); syncDraft(); }}
            onFocus={() => { if (query !== undefined) setQuery(undefined); suggestion.refresh(); }}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              const field = event.currentTarget;
              const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
              if (queued !== undefined) {
                if (event.key === 'Escape') setQueued(undefined);
                if (!event.metaKey) event.preventDefault();
                return;
              }
              if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') navigation.current = undefined;
              if (event.key === 'Tab' || event.key === 'Escape') suggestion.dismiss();
              if (slots && activeSlot) {
                if (event.key === 'Escape') {
                  event.preventDefault(); setSlots(undefined); return;
                }
                if (event.key === 'Tab' && !event.metaKey && !event.ctrlKey && !event.altKey &&
                    field.value === slots.text && field.selectionStart >= activeSlot.start && field.selectionEnd <= activeSlot.end) {
                  event.preventDefault();
                  const index = (slots.index + (event.shiftKey ? -1 : 1) + slots.parameters.length) % slots.parameters.length;
                  const next = slots.parameters[index]!;
                  setSlots({ ...slots, index });
                  field.setSelectionRange(next.start, next.end);
                  return;
                }
                if (event.key === 'Tab' || event.ctrlKey || ['ArrowUp', 'ArrowDown'].includes(event.key)) setSlots(undefined);
              }
              if (completion.onKey(event)) { navigation.current = undefined; return; }
              if (plain && event.key === 'ArrowRight' && suggestion.accept()) { event.preventDefault(); return; }
              if (event.ctrlKey && !event.metaKey && !event.altKey && event.key === 'r') {
                event.preventDefault();
                returnSelection.current = [field.selectionStart, field.selectionEnd, field.selectionDirection];
                findHistory(''); return;
              }
              if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.ctrlKey) {
                event.preventDefault(); execute(); return;
              }
              const backward = event.key === 'ArrowUp';
              if (!event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey &&
                  (backward || event.key === 'ArrowDown') && field.selectionStart === field.selectionEnd &&
                  !(backward ? field.value.slice(0, field.selectionStart) : field.value.slice(field.selectionEnd)).includes('\n')) {
                event.preventDefault();
                moveHistory(field, backward);
                return;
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
        </div>
        <div className="entry-actions">
          <span title="Shift + Return">⇧↵ 换行</span>
          <button type="button" disabled={completion.active || query !== undefined} aria-label="执行命令" title="执行命令（↵）" onClick={event => { event.stopPropagation(); execute(); }}>↵</button>
        </div>
      </div>
    </div>
  </>;
}
