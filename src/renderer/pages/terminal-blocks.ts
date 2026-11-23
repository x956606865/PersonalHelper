import {historyLimit,matchHistory,type HistoryQuery,type HistoryRow} from '../../contracts/runtime-history';
import type { ChatConversation } from '../chat/conversation';
import { longCommandMs } from '../../contracts/terminal';
import type { IMarker, Terminal } from '@xterm/xterm';

// xterm 6's public API has row markers but no range splice. Keep this adapter
// local to the pinned version. Splicing the circular list updates xterm's own
// markers and preserves the original cells (colours, wide glyphs and wrapping).
interface Row {
  translateToString(trim: boolean): string;
  isWrapped: boolean;
}
interface NormalBuffer {
  x: number; y: number; ybase: number; ydisp: number; savedY: number;
  lines: {
    length: number; maxLength: number;
    get(index: number): Row;
    splice(start: number, remove: number, ...rows: Row[]): void;
    push(row: Row): void;
    trimStart(count: number): void;
  };
  getBlankLine(): Row;
}
function normalBuffer(term: Terminal): NormalBuffer {
  return (term as unknown as { _core: { buffers: { normal: NormalBuffer } } })._core.buffers.normal;
}
function replaceHistory(term: Terminal, start: number, remove: number, insert: Row[]) {
  const buffer = normalBuffer(term);
  const { lines } = buffer;
  const oldCursor = buffer.ybase + buffer.y;
  const atBottom = buffer.ydisp === buffer.ybase;
  const shift = (line: number) => line < start ? line : Math.max(start, line - remove) + insert.length;
  let tail = 0;
  while (tail < insert.length && lines.length - 1 - tail > oldCursor &&
    !lines.get(lines.length - 1 - tail).translateToString(true)) tail++;
  if (tail) lines.splice(lines.length - tail, tail);
  if (remove) lines.splice(start, remove);
  // Make room before inserting, so the circular list never overwrites the
  // live cursor or the end marker when expanding into a full scrollback.
  const excess = Math.max(0, lines.length + insert.length - lines.maxLength);
  const trim = Math.min(excess, start);
  if (trim) lines.trimStart(trim);
  const keepFrom = excess - trim;
  for (let i = keepFrom; i < insert.length; i += 4096) {
    lines.splice(start - trim + i - keepFrom, 0, ...insert.slice(i, i + 4096));
  }
  while (lines.length < term.rows) lines.push(buffer.getBlankLine());
  const display = buffer.ydisp;
  buffer.ybase = lines.length - term.rows;
  buffer.y = Math.max(0, Math.min(term.rows - 1, shift(oldCursor) - excess - buffer.ybase));
  buffer.savedY = Math.max(0, shift(buffer.savedY) - excess);
  buffer.ydisp = Math.max(0, Math.min(buffer.ybase, atBottom ? buffer.ybase : shift(display) - excess));
  term.clearSelection();
  term.refresh(0, term.rows - 1);
  // Refresh scrollbar geometry even when both viewport offsets remain zero.
  const core = (term as unknown as { _core: { _onScroll: { fire(event: {position: number}): void } } })._core;
  core._onScroll.fire({ position: buffer.ydisp });
}

function decodeFrame(base64: string) {
  try { return new TextDecoder().decode(Uint8Array.from(atob(base64), ch => ch.charCodeAt(0))); }
  catch { return undefined; }
}

export interface CommandBlock {
  endedAt?:number;
  id: number;
  command: string;
  cwd?: string;
  header: IMarker;
  prompt?: IMarker;
  end?: IMarker;
  status?: number;
  conversation?: ChatConversation;
  repairConversation?: ChatConversation;
  folded?: Row[];
  cleared?: boolean;
}

export class CommandBlocks {
  readonly items: CommandBlock[] = [];
  starting = false;
  prompt?: { marker: IMarker; directory: string; branch?: string; lastLine?: IMarker };
  private commandCwd?: string;
  private running?: CommandBlock;
  private number = 0;
  private started = 0;
  private readonly handler;
  private readonly pasteMode;
  private limit: number;
  constructor(private term: Terminal, private changed: () => void, private edited: () => void,
    private completed: (id: number, elapsedMs: number, status: number) => void) {
    this.limit = term.options.scrollback ?? 0;
    // ZLE enables bracketed paste after startup hooks and prompt rendering.
    // A shell prompt can only accept an editor draft once that handoff is ready.
    this.pasteMode = term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, params => {
      if (this.prompt && !this.prompt.lastLine && params.includes(2004)) {
        this.starting = false;
        this.prompt.lastLine = term.registerMarker();
        changed();
      }
      return false;
    });
    this.handler = term.parser.registerOscHandler(9271, data => {
      if (term.buffer.active.type !== 'normal') return true;
      if (data === 'S') {
        this.starting = true;
        changed();
      } else if (data.startsWith('P;')) {
        this.prompt?.marker.dispose();
        this.prompt?.lastLine?.dispose();
        const marker = term.registerMarker();
        this.prompt = marker ? { marker, directory: data.slice(2) } : undefined;
        changed();
      } else if (data.startsWith('G;') && this.prompt) {
        this.prompt.branch = data.slice(2);
        changed();
      } else if (data.startsWith('C;') || data.startsWith('C64;')) {
        this.commandCwd = data.startsWith('C;') ? data.slice(2) : decodeFrame(data.slice(4));
      } else if (data.startsWith('B;') || data.startsWith('B64;')) {
        let command = data.slice(2);
        if (data.startsWith('B64;')) {
          const decoded = decodeFrame(data.slice(4));
          if (decoded === undefined) return true;
          command = decoded;
        }
        const header = term.registerMarker(term.buffer.normal.baseY + term.buffer.normal.cursorY > 0 ? -1 : 0);
        if (header) {
          this.started = performance.now();
          this.running = { id: ++this.number, command, cwd: this.commandCwd, header, prompt: this.prompt?.marker };
          this.commandCwd = undefined;
          this.prompt?.lastLine?.dispose();
          this.prompt = undefined;
          this.items.push(this.running);
          changed();
        }
      } else {
        const end = /^D;(\d+)(?:;(\d+))?$/.exec(data);
        if (end) this.finish(Number(end[1]), end[2] === undefined ? undefined : Number(end[2]));
      }
      return true;
    });
  }
  finish(status: number, elapsedMs = Math.floor(performance.now() - this.started)) {
    const block = this.running;
    if (!block) return;
    this.running = undefined;
    block.status = status;
    block.endedAt=Date.now();
    if (elapsedMs >= longCommandMs) this.completed(block.id, elapsedMs, status);
    block.end = this.term.registerMarker();
    block.end?.onDispose(() => {
      const index = this.items.indexOf(block);
      if (index < 0) return;
      this.items.splice(index, 1);
      if (block.folded) queueMicrotask(() => this.budget());
      block.prompt?.dispose();
      block.header.dispose();
      this.changed();
    });
    this.changed();
  }
  clearShellPrompt() {
    this.prompt?.marker.dispose();
    this.prompt?.lastLine?.dispose();
    this.prompt=undefined;
    this.commandCwd=undefined;
    this.starting=false;
    this.changed();
  }
  setLimit(limit: number) {
    this.reflow(() => { this.limit = limit; this.budget(); });
  }
  private budget() {
    const saved = this.items.reduce((n, block) => n + (block.folded?.length ?? 0), 0);
    const available = Math.max(0, this.limit - saved);
    if (this.term.options.scrollback !== available) this.term.options.scrollback = available;
  }
  private first(block: CommandBlock) { return Math.max(0, block.header.line + 1); }
  // Only visit blocks intersecting this viewport, including a block whose header has scrolled away.
  visible(top: number, bottom: number) {
    let lo = 0, hi = this.items.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((this.items[mid]!.end?.line ?? Infinity) <= top) lo = mid + 1;
      else hi = mid;
    }
    const visible = [];
    const liveEnd = this.term.buffer.normal.baseY + this.term.buffer.normal.cursorY + 1;
    for (let i = lo; i < this.items.length; i++) {
      const block = this.items[i]!;
      const start = Math.max(0, block.prompt?.line ?? block.header.line);
      if (start >= bottom) break;
      const end = Math.min(bottom, block.end?.line ?? liveEnd);
      if (end > top && end > start) visible.push({ block, start: Math.max(top, start), end });
    }
    return visible;
  }
  output(block: CommandBlock) {
    if (block.cleared || !block.end) return '';
    const start = this.first(block);
    const rows = block.folded ?? Array.from({ length: block.end.line - start },
      (_, i) => normalBuffer(this.term).lines.get(start + i));
    return rows.map((row, i) => row.translateToString(!rows[i + 1]?.isWrapped)
      + (i + 1 < rows.length && !rows[i + 1]!.isWrapped ? '\n' : '')).join('');
  }
  history(cwd:string,q:HistoryQuery) {
    const rows:HistoryRow[]=[];
    for(let i=this.items.length-1;i>=0 && rows.length<=historyLimit;i--) {
      const block=this.items[i]!;
      if(block.cwd!==cwd || !block.endedAt || block.endedAt<q.from || block.endedAt>q.to) continue;
      const lines=this.output(block).split('\n');
      const base={source:'block' as const,run:String(block.id),title:block.command,at:block.endedAt};
      for(let j=lines.length-1;j>=0 && rows.length<=historyLimit;j--) {
        if(!lines[j]) continue;
        const row=matchHistory({...base,line:j+1,text:lines[j]!},q);
        if(row) rows.push(row);
      }
      const status=matchHistory({...base,line:0,text:'退出 '+block.status},q);
      if(status && rows.length<=historyLimit) rows.push(status);
    }
    return rows;
  }
  // Only rows above the live screen are immutable. Re-read the screen on each
  // update so partial writes, carriage returns and soft wraps stay accurate.
  lineFilter(block: CommandBlock, keyword: string) {
    const needle = keyword.toLowerCase();
    let firstRow: Row | undefined, columns = 0, scanned = 0, prefix = '';
    return () => {
      const buffer = normalBuffer(this.term);
      const start = this.first(block);
      const end = Math.min(buffer.lines.length, block.end?.line ?? buffer.ybase + buffer.y + 1);
      if (firstRow !== buffer.lines.get(start) || columns !== this.term.cols || start + scanned > end) {
        firstRow = buffer.lines.get(start);
        columns = this.term.cols;
        scanned = 0;
        prefix = '';
      }
      let tail = '';
      for (let y = start + scanned; y < end;) {
        let text = '';
        do {
          const row = buffer.lines.get(y++);
          const wraps = y < end && buffer.lines.get(y).isWrapped;
          text += row.translateToString(!wraps);
          if (!wraps) break;
        } while (y < end);
        const match = text.toLowerCase().includes(needle) ? text + '\n' : '';
        if (y <= buffer.ybase && y < end) {
          prefix += match;
          scanned = y - start;
        } else tail += match;
      }
      return (prefix + tail).slice(0, -1);
    };
  }
  collapse(block: CommandBlock) {
    if (!block.end || block.folded || block.cleared) return;
    const start = this.first(block), count = block.end.line - start;
    if (count <= 0) return;
    const buffer = normalBuffer(this.term);
    block.folded = Array.from({ length: count }, (_, i) => buffer.lines.get(start + i));
    replaceHistory(this.term, start, count, []);
    this.budget();
    this.edited();
    this.changed();
  }
  expand(block: CommandBlock) {
    if (!block.end || !block.folded) return;
    const rows = block.folded;
    block.folded = undefined;
    this.budget();
    replaceHistory(this.term, block.end.line, 0, rows);
    this.edited();
    this.changed();
  }
  clear(block: CommandBlock) {
    if (!block.end || block.cleared) return;
    if (!block.folded) {
      const start = this.first(block), count = block.end.line - start;
      if (count > 0) replaceHistory(this.term, start, count, []);
    }
    block.folded = undefined;
    block.cleared = true;
    this.budget();
    this.edited();
    this.changed();
  }
  // Put folded rows back during a real resize so xterm performs its usual reflow.
  reflow(resize: () => void) {
    const folded = this.items.filter(b => b.folded);
    for (const block of folded) this.expand(block);
    resize();
    for (const block of folded) if (!block.end?.isDisposed) this.collapse(block);
  }
  revealMatches(query: string) {
    const needle = query.toLowerCase();
    for (const block of [...this.items]) {
      if (block.folded && block.folded.map((row, i, rows) =>
        row.translateToString(!rows[i + 1]?.isWrapped) + (rows[i + 1]?.isWrapped ? '' : '\n')
      ).join('').toLowerCase().includes(needle)) this.expand(block);
    }
  }
  matches(block: CommandBlock, query: string) {
    const results: { x: number; y: number; length: number }[] = [];
    if (!query || !block.end || block.cleared) return results;
    const buf = this.term.buffer.normal, cols = this.term.cols;
    for (let y = this.first(block); y < block.end.line;) {
      const first = y;
      let text = '';
      do {
        const wraps = y + 1 < block.end.line && buf.getLine(y + 1)?.isWrapped;
        text += buf.getLine(y++)!.translateToString(!wraps);
      } while (y < block.end.line && buf.getLine(y)?.isWrapped);
      const haystack = text.toLowerCase(), needle = query.toLowerCase();
      if (!haystack.includes(needle)) continue;
      const cells: number[] = [];
      for (let r = first; r < y; r++) {
        const line = buf.getLine(r)!;
        for (let x = 0; x < cols; x++) {
          const cell = line.getCell(x);
          if (!cell?.getWidth()) continue;
          const offset = (r - first) * cols + x;
          for (let n = 0; n < (cell.getChars().length || 1); n++) cells.push(offset);
        }
      }
      for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + needle.length)) {
        const from = cells[at], last = cells[at + needle.length - 1];
        if (from === undefined || last === undefined) continue;
        const lastWidth = buf.getLine(first + Math.floor(last / cols))!.getCell(last % cols)!.getWidth();
        results.push({ x: from % cols, y: first + Math.floor(from / cols), length: last - from + lastWidth });
      }
    }
    return results;
  }
  dispose() {
    this.prompt?.lastLine?.dispose();
    this.handler.dispose();
    this.pasteMode.dispose();
    this.prompt?.marker.dispose();
    for (const item of this.items.splice(0)) { item.prompt?.dispose(); item.header.dispose(); item.end?.dispose(); }
  }
}
