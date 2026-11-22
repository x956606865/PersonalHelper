import { useLayoutEffect, useRef, useState } from 'react';
import type { Terminal } from '@xterm/xterm';
import type { CommandBlock, CommandBlocks } from './terminal-blocks';

import type { DiagnosticLocation } from '../../contracts/terminal';
import { diagnosticLocations } from '../../contracts/diagnostic-locations';

export function TerminalFilterOutput({ openDiagnostic, term, history, block, keyword, top, rowHeight }: {
  openDiagnostic: (cwd: string, location: DiagnosticLocation) => void;
  term: Terminal; history: CommandBlocks; block: CommandBlock; keyword: string; top: number; rowHeight: number;
}) {
  const [lines, setLines] = useState('');
  const output = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    const read = history.lineFilter(block, keyword);
    let frame = 0;
    const sync = () => { frame = 0; setLines(read()); };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(sync); };
    follow.current = true;
    sync();
    const resize = term.onResize(schedule);
    const writes = block.end ? undefined : term.onWriteParsed(schedule);
    return () => { cancelAnimationFrame(frame); resize.dispose(); writes?.dispose(); };
  }, [term, history, block, block.end, keyword]);
  useLayoutEffect(() => {
    if (follow.current && output.current) output.current.scrollTop = output.current.scrollHeight;
  }, [lines]);
  return <div className="block-filter-output" ref={output} role="region" aria-label="已过滤的输出"
    style={{top, fontFamily:term.options.fontFamily, fontSize:term.options.fontSize, lineHeight:rowHeight + 'px'}}
    onClick={event => {
      if (!block.cwd || !event.metaKey || event.button !== 0 || !window.getSelection()?.isCollapsed) return;
      const hit = document.caretPositionFromPoint(event.clientX, event.clientY);
      if (!hit || hit.offsetNode !== output.current?.firstChild || hit.offsetNode.nodeType !== Node.TEXT_NODE) return;
      const start = lines.lastIndexOf('\n', hit.offset - 1) + 1;
      const end = lines.indexOf('\n', hit.offset);
      for (const match of diagnosticLocations(lines.slice(start, end < 0 ? undefined : end))) {
        const offset = hit.offset - start - match.start;
        if (offset >= 0 && offset < match.token.length) { openDiagnostic(block.cwd, match.location); break; }
      }
    }}
    onScroll={e => { const el = e.currentTarget; follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < rowHeight; }}>
    {lines || <span>无匹配行</span>}
  </div>;
}
