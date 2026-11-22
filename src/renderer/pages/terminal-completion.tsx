import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import type { useEditorRequest } from './terminal-editor-bridge';

interface Candidate { label: string; left: string; right: string }
interface Menu { rows: Candidate[]; total: number; offset: number; selected: number }

export function useTerminalCompletion(input: RefObject<HTMLTextAreaElement | null>, request: ReturnType<typeof useEditorRequest>, syncDraft: () => void) {
  const original = useRef<{ text: string; start: number; end: number; direction: HTMLTextAreaElement['selectionDirection'] } | null>(null);
  const [menu, setMenu] = useState<Menu>();
  const [updating, setUpdating] = useState(false);
  const [notice, setNotice] = useState('');
  const listId = useId();
  const selectedRow = useRef<HTMLButtonElement>(null);
  const acceptedReturnAt = useRef<number | undefined>(undefined);
  useLayoutEffect(() => { selectedRow.current?.scrollIntoView({ block: 'nearest' }); }, [menu]);

  const close = () => { original.current = null; setMenu(undefined); setUpdating(false); setNotice(''); };
  const accept = (candidate: Candidate) => {
    const field = input.current!;
    field.value = candidate.left + candidate.right;
    field.setSelectionRange(candidate.left.length, candidate.left.length);
    syncDraft();
    close();
  };
  const lookup = (opening: boolean, offset = 0, selected = 0) => {
    const field = input.current!;
    const text = field.value, start = field.selectionStart, end = field.selectionEnd;
    if (opening) original.current = { text, start, end, direction: field.selectionDirection };
    const session = original.current;
    if (!session) { setNotice(''); return; }
    setUpdating(true); setNotice('');
    request('c', text.slice(0, start) + text.slice(end), Array.from(text.slice(0, start)).length, reply => {
      if (original.current !== session || field.value !== text || field.selectionStart !== start || field.selectionEnd !== end) return;
      setUpdating(false);
      const rows: Candidate[] = [];
      for (let i = 0; i + 2 < reply.rows.length; i += 3) {
        const left = reply.rows[i + 1]!;
        rows.push({ label: reply.rows[i] || left, left, right: reply.rows[i + 2]! });
      }
      if (opening && rows.length === 1 && reply.count === 1) accept(rows[0]!);
      else if (opening && !rows.length) { close(); setNotice('无补全项'); }
      else setMenu({ rows, total: reply.count, offset, selected: Math.min(selected, Math.max(0, rows.length - 1)) });
    }, offset);
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const session = original.current;
    const plain = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
    const tab = e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey;
    // A held or bouncing Return that just filled a candidate must not submit it.
    if (plain && e.key === 'Enter' && acceptedReturnAt.current !== undefined &&
        (e.repeat || e.timeStamp - acceptedReturnAt.current < 300)) {
      e.preventDefault();
      return true;
    }
    acceptedReturnAt.current = undefined;
    if (tab && !session) {
      lookup(true);
    } else if (plain && session && e.key === 'Escape') {
      const field = input.current!;
      field.value = session.text;
      field.setSelectionRange(session.start, session.end, session.direction);
      syncDraft();
      close();
    } else if (session && (tab || (plain && ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'].includes(e.key)))) {
      if (menu?.rows.length && !updating) {
        const previous = (tab && e.shiftKey) || e.key === 'ArrowUp' || e.key === 'PageUp';
        const step = e.key.startsWith('Page') ? menu.rows.length : 1;
        const next = (menu.offset + menu.selected + (previous ? -step : step) + menu.total) % menu.total;
        if (next >= menu.offset && next < menu.offset + menu.rows.length) {
          setMenu({ ...menu, selected: next - menu.offset });
        } else {
          // A very large native menu is read one page at a time.
          const size = 200;
          lookup(false, Math.floor(next / size) * size, next % size);
        }
      }
    } else if (session && e.key === 'Enter' && !e.shiftKey) {
      if (plain && !updating && menu?.rows[menu.selected]) {
        accept(menu.rows[menu.selected]!);
        acceptedReturnAt.current = e.timeStamp;
      }
    } else if (plain && session && (e.key === 'ArrowRight' || (e.key === ' ' && menu?.rows.length))) {
      if (!updating && menu?.rows[menu.selected]) accept(menu.rows[menu.selected]!);
    } else {
      if (session && (['ArrowLeft','ArrowRight','Home','End'].includes(e.key) || (e.ctrlKey && ['r','c','d','z','l'].includes(e.key)))) close();
      return false;
    }
    e.preventDefault();
    return true;
  };
  const activeOption = menu?.rows.length ? listId + '-' + menu.selected : undefined;
  const popup = menu && <div className="entry-history entry-completion">
    <div className="entry-completion-heading"><span>补全{menu.total > menu.rows.length ? ` · ${menu.offset + 1}–${menu.offset + menu.rows.length} / ${menu.total}` : ''}</span>
      <span>Tab / ↑↓ 选择 · 空格 / → 填入 · Esc 返回</span></div>
    <div className="entry-history-list" role="listbox" id={listId} aria-busy={updating} aria-label="补全候选">
      {menu.rows.map((row, i) => <button type="button" role="option" tabIndex={-1} key={i} id={listId + '-' + i}
        aria-selected={menu.selected === i} ref={menu.selected === i ? selectedRow : undefined}
        onMouseDown={e => e.preventDefault()} onClick={() => { if (!updating) accept(row); }}>{row.label}</button>)}
      {!menu.rows.length && <span>无补全项</span>}
    </div>
  </div>;
  return { popup, notice, active: updating || !!menu, onKey, onInput: () => lookup(false), close, activeOption, listId: menu && listId };
}
