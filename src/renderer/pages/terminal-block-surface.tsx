import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type MouseEvent, type CSSProperties } from 'react';
import type { Terminal } from '@xterm/xterm';
import { CommandBlocks, type CommandBlock } from './terminal-blocks';
import { TerminalFilterOutput } from './terminal-filter-output';
import { Icon } from '../components/icon';
import { useToast } from '../components/ui';

import type { ChatConversation } from '../chat/conversation';
import type { AiBlock } from '../../contracts/ai';
import type { DiagnosticLocation, TerminalBlockTarget } from '../../contracts/terminal';

interface Props {
  saveCommand: (command: string) => void;
  openDiagnostic: (cwd: string, location: DiagnosticLocation) => void;
  jump?: TerminalBlockTarget;
  term: Terminal | null;
  history: CommandBlocks | null;
  enabled: boolean;
  normal: boolean;
  scope?: number;
  onSearch: (block: CommandBlock) => void;
  onAsk?: (kind:'block' | 'repair', block: AiBlock, conversation: ChatConversation) => void;
  onReedit?: (command: string) => void;
  closeSearch: () => void;
  searchBar: ReactNode;
  composer: ReactNode;
  focusEntry: () => void;
  children: ReactNode;
}

export function TerminalBlockSurface({ saveCommand, openDiagnostic, jump, term, history, enabled, normal, scope, onSearch, onAsk, onReedit, closeSearch, searchBar, composer, focusEntry, children }: Props) {
  const surface = useRef<HTMLDivElement>(null);
  const menuElement = useRef<HTMLDivElement>(null);
  const [selected, select] = useState<CommandBlock>();
  const [hover, setHover] = useState<number>();
  const [filter, setFilter] = useState<CommandBlock>();
  const [keyword, setKeyword] = useState('');
  const filterInput = useRef<HTMLInputElement>(null);
  const [menu, setMenu] = useState<{ block: CommandBlock; x: number; y: number }>();
  const [grid, setGrid] = useState({ top: 0, rows: 0, height: 0, cursor: 0 });
  const toast = useToast();

  useLayoutEffect(() => {
    if (!term || !normal) return;
    const screen = term.element?.querySelector('.xterm-screen');
    if (!screen) return;
    const sync = () => {
      const buffer = term.buffer.normal;
      const top = buffer.viewportY, rows = term.rows, cursor = buffer.baseY + buffer.cursorY;
      const height = screen.getBoundingClientRect().height / rows;
      setGrid(old => old.top === top && old.rows === rows && old.height === height && old.cursor === cursor
        ? old : { top, rows, height, cursor });
    };
    sync();
    const listeners = [term.onRender(sync), term.onScroll(sync), term.onResize(sync)];
    return () => listeners.forEach(listener => listener.dispose());
  }, [term, normal]);

  useEffect(() => {
    if (!enabled) { setMenu(undefined); select(undefined); setHover(undefined); setFilter(undefined); }
  }, [enabled]);
  useLayoutEffect(() => { if (filter) filterInput.current?.focus(); }, [filter]);

  const appliedJump = useRef<TerminalBlockTarget>(undefined);
  const [arrived, setArrived] = useState<number>();
  useLayoutEffect(() => {
    if (!enabled || !term || !jump || jump === appliedJump.current) return;
    appliedJump.current = jump;
    setFilter(undefined);
    select(undefined);
    setMenu(undefined);
    const block = history?.items.find(item => item.id === jump.blockId);
    if (block) {
      term.scrollToLine(Math.max(0, block.header.line));
      setArrived(block.id);
    }
    focusEntry();
  }, [jump, enabled, term, history, focusEntry]);

  useLayoutEffect(() => {
    if (!menu || !enabled) return;
    const el = menuElement.current!;
    el.showPopover();
    const area = surface.current!.getBoundingClientRect();
    el.style.left = Math.max(area.left, Math.min(menu.x, area.right - el.offsetWidth)) + 'px';
    el.style.top = Math.max(area.top, Math.min(menu.y, area.bottom - el.offsetHeight)) + 'px';
    el.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true });
    // macOS dispatches contextmenu before pointerup. A native auto popover
    // would interpret that same right click as a light-dismiss.
    const dismiss = (event: PointerEvent) => {
      if (!el.contains(event.target as Node)) setMenu(undefined);
    };
    document.addEventListener('pointerdown', dismiss, true);
    return () => document.removeEventListener('pointerdown', dismiss, true);
  }, [menu, enabled]);

  const visible = enabled && history && grid.height ? history.visible(grid.top, grid.top + grid.rows) : [];
  // Short histories sit immediately above the editor. Move the actual screen as well as
  // its decorations so xterm retains native cell hit testing for links and text selection.
  const promptLine = history?.prompt?.marker.line ?? -1;
  const promptTail = !!composer && promptLine >= 0 && grid.cursor === history?.prompt?.lastLine?.line;
  // A background job may print below an idle prompt. Keep those rows visible.
  const contentEnd = promptTail ? promptLine : grid.cursor + 1;
  const offset = composer && term && grid.top === term.buffer.normal.baseY
    ? Math.min(grid.rows, Math.max(0, grid.rows - (contentEnd - grid.top))) * grid.height : 0;
  const atPointer = (event: MouseEvent) => {
    if (!enabled || !term || !grid.height || term.modes.mouseTrackingMode !== 'none') return;
    const y = event.clientY - surface.current!.getBoundingClientRect().top - offset;
    const line = grid.top + Math.floor(y / grid.height);
    return visible.find(({ start, end }) => start <= line && line < end)?.block;
  };
  const hasOutput = (b: CommandBlock) => !!b.end && !b.end.isDisposed && !b.cleared && (!!b.folded || b.end.line > b.header.line + 1);
  const closeMenu = () => { setMenu(undefined); focusEntry(); };
  const toggle = (block: CommandBlock) => {
    if (block === filter) setFilter(undefined);
    closeSearch();
    select(block);
    if (block.folded) history?.expand(block); else history?.collapse(block);
    closeMenu();
  };
  const openMenu = (block: CommandBlock, x: number, y: number) => {
    if (scope !== undefined) closeSearch();
    select(block);
    setMenu({ block, x, y });
  };
  const copy = (text: string) => {
    void navigator.clipboard.writeText(text).catch(() => toast('error', '未能复制到剪贴板'));
    closeMenu();
  };
  const actions = menu?.block;
  const ask = (kind: 'block' | 'repair') => {
    if (!actions?.cwd || actions.status === undefined || !history) return;
    const text = history.output(actions);
    const output = text.length > 16000 ? text.slice(0,8000) + '\n[…中间输出已截取…]\n' + text.slice(-8000) : text;
    const conversation = kind === 'repair' ? actions.repairConversation ??= {turns:[]} : actions.conversation ??= {turns:[]};
    closeMenu(); select(undefined);
    onAsk?.(kind,{command:actions.command, cwd:actions.cwd, status:actions.status, output:actions.cleared ? null : output},conversation);
  };
  const closeFilter = () => { setFilter(undefined); select(undefined); focusEntry(); };
  const openFilter = (block: CommandBlock) => {
    if (scope !== undefined) closeSearch();
    setMenu(undefined);
    if (block === filter) { closeFilter(); return; }
    term?.clearSelection();
    if (block.folded) history?.expand(block);
    if (!block.end) term?.scrollToBottom();
    select(block);
    setFilter(block);
    setKeyword('');
  };
  const searchBlock = (block: CommandBlock) => {
    setFilter(undefined);
    select(block);
    onSearch(block);
  };
  const reedit = (block: CommandBlock) => {
    setMenu(undefined);
    select(undefined);
    term?.clearSelection();
    onReedit?.(block.command);
  };
  const scopedFrame = scope === undefined ? undefined : visible.find(f => f.block.id === scope);
  return <div className="terminal-block-workbench"
    onPointerDownCapture={() => setArrived(undefined)}
    onCopy={event => {
      const field = event.target;
      if (composer && field instanceof HTMLTextAreaElement && field.selectionStart === field.selectionEnd && term?.hasSelection()) {
        event.clipboardData.setData('text/plain', term.getSelection());
        event.preventDefault();
      }
    }}
    onKeyDownCapture={event => {
      setArrived(undefined);
      if (!enabled || !term || !history || menu || term.modes.mouseTrackingMode !== 'none' || event.nativeEvent.isComposing) return;
      const { key, metaKey, altKey, ctrlKey, shiftKey } = event;
      if ((key === 'Escape' && filter) || (altKey && shiftKey && !metaKey && !ctrlKey && event.code === 'KeyF')) {
        const target = selected ?? history.items.at(-1);
        if (key === 'Escape') closeFilter();
        else if (target && !target.cleared) openFilter(target);
        else return;
        event.preventDefault(); event.stopPropagation();
        return;
      }
      if (metaKey && !altKey && !ctrlKey && !shiftKey && key === 'ArrowDown') {
        select(undefined);
        if (scope !== undefined) closeSearch();
        term.scrollToBottom(); focusEntry();
        event.preventDefault(); event.stopPropagation();
        return;
      }
      if ((event.target as HTMLElement).closest('[role="search"]')) return;
      const plain = !metaKey && !altKey && !ctrlKey && !shiftKey;
      const items = history.items;
      if (onReedit && metaKey && !altKey && !ctrlKey && !shiftKey && key.toLowerCase() === 'i') {
        const block = selected ?? items.find(item => item.id === arrived);
        if (block) {
          event.preventDefault(); event.stopPropagation();
          reedit(block);
        }
        return;
      }
      let next: CommandBlock | undefined;
      if (metaKey && !altKey && !ctrlKey && !shiftKey && key === 'ArrowUp') next = items.at(-1);
      else if (selected && plain && (key === 'ArrowUp' || key === 'ArrowDown')) {
        const step = key === 'ArrowUp' ? -1 : 1;
        next = items[Math.max(0, Math.min(items.length - 1, items.indexOf(selected) + step))];
      } else if (selected && plain && key === 'Enter') {
        const rect = surface.current!.getBoundingClientRect();
        const top = Math.max(0, selected.header.line - grid.top) * grid.height;
        openMenu(selected, rect.right - 190, rect.top + offset + top + grid.height);
      } else if (selected && plain && key === 'Escape') {
        select(undefined); term.scrollToBottom(); focusEntry();
      } else {
        if (selected && (plain || ctrlKey || (metaKey && key === 'ArrowDown'))) select(undefined);
        return;
      }
      if (next) { select(next); term.scrollToLine(Math.max(0, next.header.line)); }
      event.preventDefault(); event.stopPropagation();
    }}>
    {filter && enabled && <div className="block-filter-bar" role="search" aria-label="过滤命令块">
      <Icon name="filter" size={14}/>
      <span className="block-search-context" title={filter.command}>{filter.command}</span>
      <input ref={filterInput} aria-label="过滤输出关键词" placeholder="过滤输出" value={keyword}
        onChange={e => setKeyword(e.target.value)} />
      <button className="terminal-icon" title="关闭过滤（Esc）" aria-label="关闭过滤" onClick={closeFilter}><Icon name="x" size={14}/></button>
    </div>}
    <div className="terminal-surface" style={{'--history-offset': offset + 'px'} as CSSProperties} ref={surface}
    data-blocks={normal && (history?.starting || !!history?.prompt || !!history?.items.length) || undefined}
    onMouseMove={event => {
      if (!menu && !event.buttons) setHover(atPointer(event)?.id);
    }}
    onMouseLeave={() => setHover(undefined)}
    onMouseUp={event => {
      if (composer && event.button === 0 && term?.hasSelection()) focusEntry();
    }}
    onClick={event => {
      if ((event.target as Element).closest('button, [role="menu"], [role="search"], .block-filter-output') || event.metaKey || term?.hasSelection()) return;
      if (scope !== undefined) closeSearch();
      select(atPointer(event));
      // A login script may itself be waiting for an answer on the TTY.
      if (history?.starting) term?.focus(); else focusEntry();
    }}
    onContextMenuCapture={event => {
      if ((event.target as Element).closest('[role="menu"]') || (term?.hasSelection() && scope === undefined)) return;
      const b = atPointer(event);
      if (!b) return;
      event.preventDefault(); event.stopPropagation();
      openMenu(b, event.clientX, event.clientY);
    }}>
    {children}
      {promptTail && grid.top + grid.rows > promptLine && <div className="docked-prompt-mask"
        style={{ top: offset + Math.max(0, promptLine - grid.top) * grid.height,
          height: Math.max(0, grid.cursor - Math.max(grid.top, promptLine) + 1) * grid.height }} />}
    {enabled && <div className="command-block-layer">
      {visible.map(({ block, start, end }) => {
        const active = selected === block || scope === block.id || arrived === block.id;
        const crowded = !!term?.buffer.normal.getLine(start)?.translateToString(true, Math.max(0, term.cols - 14)).trim();
        const pinned = start === grid.top && block.header.line < start && grid.top < (term?.buffer.normal.baseY ?? 0);
        const status = block.status === undefined ? '运行中' : '退出 ' + block.status;
        return <div key={block.id} role="group" aria-label={block.command}
          className="command-frame" data-crowded={crowded || undefined} data-selected={active || undefined} data-hover={hover === block.id || undefined}
          style={{ top: (start - grid.top) * grid.height, height: (end - start) * grid.height,
            '--command-header-height': Math.max(1, Math.min(end, block.header.line + 1) - start) * grid.height + 'px' } as CSSProperties}>
          <div className="command-head" data-pinned={pinned || undefined} style={{height:grid.height}}>
            {pinned && <button className="block-sticky-title" title="返回命令" disabled={block.header.isDisposed}
              onClick={() => { select(block); term?.scrollToLine(Math.max(0, block.prompt?.line ?? block.header.line)); focusEntry(); }}>
              <Icon name="terminal" size={14}/>{block.command}</button>}
            {hasOutput(block) && <button type="button" className="block-fold" tabIndex={-1}
              aria-label={block.folded ? '展开输出' : '折叠输出'} aria-expanded={!block.folded}
              title={block.folded ? '展开 ' + block.folded.length + ' 行输出' : '折叠输出'}
              onClick={() => toggle(block)}><Icon name={block.folded ? 'chevronRight' : 'chevronDown'} size={14}/></button>}
            <span className="block-meta" title={status} aria-label={status} data-error={!!block.status}>
              {crowded ? <span>{block.status === undefined ? '●' : block.status === 0 ? '✓' : '!'}</span> : <>
                {block.folded ? block.folded.length + ' 行已折叠' : block.cleared ? '已清空' : null}
                <span>{block.status === undefined ? '运行中' : block.status === 0 ? '✓' : status}</span>
              </>}
            </span>
            {hasOutput(block) && (!crowded || pinned) && <div className="block-quick">
              <button title="在块内搜索" aria-label="在块内搜索" onClick={() => searchBlock(block)}><Icon name="search" size={14}/></button>
              <button title="复制输出" aria-label="复制输出" onClick={() => copy(history!.output(block))}><Icon name="copy" size={14}/></button>
            </div>}
            <button type="button" className="block-more terminal-icon" title="命令块操作" aria-label="命令块操作"
              aria-haspopup="menu" tabIndex={-1} onClick={event => {
                const rect = event.currentTarget.getBoundingClientRect();
                openMenu(block, rect.right - 188, rect.bottom);
              }}><Icon name="more" size={16}/></button>
          </div>
          {filter === block && keyword && history && term && <TerminalFilterOutput
            openDiagnostic={openDiagnostic} term={term} history={history} block={block} keyword={keyword} rowHeight={grid.height}
            top={Math.max(pinned ? 1 : 0, block.header.line + 1 - start) * grid.height}/>}
        </div>;
      })}
    </div>}
    {searchBar && <div className="block-search-anchor" style={{
      top: Math.min(Math.max(0, grid.rows * grid.height - 39), offset + (
        scopedFrame ? (scopedFrame.start - grid.top + 1) * grid.height : 0)),
    }}>{searchBar}</div>}
    {enabled && actions && <div ref={menuElement} role="menu" aria-label="命令块操作" popover="manual"
      className="command-menu"
      onKeyDown={e => {
        if (e.key === 'Escape') { e.preventDefault(); closeMenu(); }
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
        e.preventDefault();
        const list = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')];
        list[(list.indexOf(document.activeElement as HTMLButtonElement) + (e.key === 'ArrowUp' ? -1 : 1) + list.length) % list.length]?.focus();
      }}>
      <button role="menuitem" aria-keyshortcuts="Meta+I" disabled={!onReedit || !actions.command} onClick={() => reedit(actions)}>
        <Icon name="pencil"/>重新编辑<kbd aria-hidden="true">⌘I</kbd></button>
      <button role="menuitem" disabled={!onAsk || !actions.cwd || actions.status === undefined} onClick={() => ask('block')}>
        <Icon name="terminal"/>问这个命令块</button>
      {!!actions.status && <button role="menuitem" disabled={!onAsk || !actions.cwd} onClick={() => ask('repair')}>
        <Icon name="pencil"/>修复此命令块</button>}
      <button role="menuitem" onClick={() => { closeMenu(); saveCommand(actions.command); }}>
        <Icon name="book"/>存为常用命令</button>
      <button role="menuitem" onClick={() => copy(actions.command)}><Icon name="terminal"/>复制命令</button>
      <button role="menuitem" disabled={!hasOutput(actions)} onClick={() => copy(history!.output(actions))}><Icon name="copy"/>复制输出</button>
      <hr/>
      <button role="menuitem" disabled={!hasOutput(actions)} onClick={() => toggle(actions)}>
        <Icon name={actions.folded ? 'chevronRight' : 'chevronDown'}/>{actions.folded ? '展开输出' : '折叠输出'}</button>
      <button role="menuitem" disabled={!hasOutput(actions)} onClick={() => { closeMenu(); searchBlock(actions); }}>
        <Icon name="search"/>在块内搜索</button>
      <button role="menuitem" aria-keyshortcuts="Alt+Shift+F" disabled={actions.cleared} onClick={() => openFilter(actions)}>
        <Icon name="filter"/>{actions === filter ? '关闭过滤' : '过滤输出'}<kbd aria-hidden="true">⌥⇧F</kbd></button>
      <hr/>
      <button role="menuitem" className="block-clear" disabled={!hasOutput(actions)} onClick={() => {
        if (filter === actions) setFilter(undefined);
        closeSearch(); history?.clear(actions); closeMenu();
      }}><Icon name="trash"/>清空此块输出</button>
    </div>}
    </div>
    {composer && <div className="terminal-entry-slot" onPointerDown={() => {
      select(undefined);
      term?.clearSelection();
      if (scope !== undefined) closeSearch();
    }}>{composer}</div>}
  </div>;
}
