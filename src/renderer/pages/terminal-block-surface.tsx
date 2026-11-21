import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type MouseEvent } from 'react';
import type { Terminal } from '@xterm/xterm';
import { CommandBlocks, type CommandBlock } from './terminal-blocks';
import { Icon } from '../components/icon';
import { useToast } from '../components/ui';

interface Props {
  term: Terminal | null;
  history: CommandBlocks | null;
  enabled: boolean;
  normal: boolean;
  scope?: number;
  onSearch: (block: CommandBlock) => void;
  closeSearch: () => void;
  searchBar: ReactNode;
  children: ReactNode;
}

export function TerminalBlockSurface({ term, history, enabled, normal, scope, onSearch, closeSearch, searchBar, children }: Props) {
  const surface = useRef<HTMLDivElement>(null);
  const menuElement = useRef<HTMLDivElement>(null);
  const [selected, select] = useState<CommandBlock>();
  const [hover, setHover] = useState<number>();
  const [menu, setMenu] = useState<{ block: CommandBlock; x: number; y: number }>();
  const [grid, setGrid] = useState({ top: 0, rows: 0, height: 0, cursor: 0 });
  const toast = useToast();

  useLayoutEffect(() => {
    if (!term || !enabled) return;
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
  }, [term, enabled]);

  useEffect(() => {
    if (!enabled) { setMenu(undefined); select(undefined); setHover(undefined); }
  }, [enabled]);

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
  const atPointer = (event: MouseEvent) => {
    if (!enabled || !term || !grid.height || term.modes.mouseTrackingMode !== 'none') return;
    const y = event.clientY - surface.current!.getBoundingClientRect().top;
    const line = grid.top + Math.floor(y / grid.height);
    return visible.find(({ start, end }) => start <= line && line < end)?.block;
  };
  const hasOutput = (b: CommandBlock) => !!b.end && !b.end.isDisposed && !b.cleared && (!!b.folded || b.end.line > b.header.line + 1);
  const closeMenu = () => { setMenu(undefined); term?.focus(); };
  const toggle = (block: CommandBlock) => {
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
  const scopedFrame = scope === undefined ? undefined : visible.find(f => f.block.id === scope);
  return <div className="terminal-surface" ref={surface} data-blocks={normal && !!history?.items.length || undefined}
    onMouseMove={event => {
      if (!menu && !event.buttons) setHover(atPointer(event)?.id);
    }}
    onMouseLeave={() => setHover(undefined)}
    onClick={event => {
      if ((event.target as Element).closest('button, [role="menu"], [role="search"]') || event.metaKey || term?.hasSelection()) return;
      if (scope !== undefined) closeSearch();
      select(atPointer(event));
      term?.focus();
    }}
    onContextMenuCapture={event => {
      if ((event.target as Element).closest('[role="menu"]') || (term?.hasSelection() && scope === undefined)) return;
      const b = atPointer(event);
      if (!b) return;
      event.preventDefault(); event.stopPropagation();
      openMenu(b, event.clientX, event.clientY);
    }}
    onKeyDownCapture={event => {
      if (!enabled || !term || !history || menu || term.modes.mouseTrackingMode !== 'none' || event.nativeEvent.isComposing) return;
      const { key, metaKey, altKey, ctrlKey, shiftKey } = event;
      if (metaKey && !altKey && !ctrlKey && !shiftKey && key === 'ArrowDown') {
        select(undefined);
        if (scope !== undefined) closeSearch();
        term.scrollToBottom(); term.focus();
        event.preventDefault(); event.stopPropagation();
        return;
      }
      if ((event.target as HTMLElement).closest('[role="search"]')) return;
      const plain = !metaKey && !altKey && !ctrlKey && !shiftKey;
      const items = history.items;
      let next: CommandBlock | undefined;
      if (metaKey && !altKey && !ctrlKey && !shiftKey && key === 'ArrowUp') next = items.at(-1);
      else if (selected && plain && (key === 'ArrowUp' || key === 'ArrowDown')) {
        const step = key === 'ArrowUp' ? -1 : 1;
        next = items[Math.max(0, Math.min(items.length - 1, items.indexOf(selected) + step))];
      } else if (selected && plain && key === 'Enter') {
        const rect = surface.current!.getBoundingClientRect();
        const top = Math.max(0, selected.header.line - grid.top) * grid.height;
        openMenu(selected, rect.right - 190, rect.top + top + grid.height);
      } else if (selected && plain && key === 'Escape') {
        select(undefined); term.scrollToBottom(); term.focus();
      } else {
        if (selected && (plain || ctrlKey || (metaKey && key === 'ArrowDown'))) select(undefined);
        return;
      }
      if (next) { select(next); term.scrollToLine(Math.max(0, next.header.line)); }
      event.preventDefault(); event.stopPropagation();
    }}>
    {children}
    {enabled && <div className="command-block-layer">
      {visible.map(({ block, start, end }) => {
        const active = selected === block || scope === block.id;
        const crowded = !!term?.buffer.normal.getLine(start)?.translateToString(true, Math.max(0, term.cols - 14)).trim();
        const status = block.status === undefined ? '运行中' : '退出 ' + block.status;
        return <div key={block.id} role="group" aria-label={block.command}
          className="command-frame" data-crowded={crowded || undefined} data-selected={active || undefined} data-hover={hover === block.id || undefined}
          style={{ top: (start - grid.top) * grid.height, height: (end - start) * grid.height }}>
          <div className="command-head" style={{height:grid.height}}>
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
            <button type="button" className="block-more terminal-icon" title="命令块操作" aria-label="命令块操作"
              aria-haspopup="menu" tabIndex={-1} onClick={event => {
                const rect = event.currentTarget.getBoundingClientRect();
                openMenu(block, rect.right - 188, rect.bottom);
              }}><Icon name="more" size={16}/></button>
          </div>
        </div>;
      })}
    </div>}
    {searchBar && <div className="block-search-anchor" style={{
      top: Math.min(Math.max(0, grid.rows * grid.height - 39),
        scopedFrame ? (scopedFrame.start - grid.top + 1) * grid.height : 0),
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
      <button role="menuitem" onClick={() => copy(actions.command)}><Icon name="terminal"/>复制命令</button>
      <button role="menuitem" disabled={!hasOutput(actions)} onClick={() => copy(history!.output(actions))}><Icon name="copy"/>复制输出</button>
      <hr/>
      <button role="menuitem" disabled={!hasOutput(actions)} onClick={() => toggle(actions)}>
        <Icon name={actions.folded ? 'chevronRight' : 'chevronDown'}/>{actions.folded ? '展开输出' : '折叠输出'}</button>
      <button role="menuitem" disabled={!hasOutput(actions)} onClick={() => { closeMenu(); onSearch(actions); }}>
        <Icon name="search"/>在块内搜索</button>
      <hr/>
      <button role="menuitem" className="block-clear" disabled={!hasOutput(actions)} onClick={() => {
        closeSearch(); history?.clear(actions); closeMenu();
      }}><Icon name="trash"/>清空此块输出</button>
    </div>}
  </div>;
}
