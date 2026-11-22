import type { ILink, Terminal } from '@xterm/xterm';
import type { DiagnosticLocation } from '../../contracts/terminal';
import type { CommandBlocks } from './terminal-blocks';

// Compiler diagnostics and stack frames, including TypeScript's plain (line,column) form.
export function* diagnosticLocations(text: string) {
  // TypeScript prints unquoted paths (including spaces) at the start of a diagnostic.
  const tsc = /^\s*((.+?)(?::(\d+):(\d+)|\((\d+),\s*(\d+)\)))(?:\s+-|:)\s+(?:error|warning) TS\d+:/u.exec(text);
  let matchedEnd = 0;
  if (tsc) {
    const token = tsc[1]!, file = tsc[2]!;
    const line = Number(tsc[3] ?? tsc[5]), column = Number(tsc[4] ?? tsc[6]);
    const start = text.indexOf(token);
    yield { token, start, location: { file, line, column } };
    matchedEnd = start + token.length;
  }
  const diagnostic = /(?:^|[\s(\[>`])((?:"([^"\n]+)"|'([^'\n]+)'|([^\s"'():,<>\[\]`]+?))(?::(\d+)(?::(\d+))?|\((\d+),\s*(\d+)\)))(?=$|[\s:,)\]])/g;
  for (const match of text.matchAll(diagnostic)) {
    const token = match[1]!;
    const start = match.index + match[0].length - token.length;
    if (start < matchedEnd) continue;
    const file = match[2] ?? match[3] ?? match[4]!;
    const location = { file, line: Number(match[5] ?? match[7]), column: Number(match[6] ?? match[8] ?? 1) };
    yield { token, start, location };
  }
}

export function diagnosticLinks(term: Terminal, blocks: CommandBlocks, row: number,
  open: (cwd: string, location: DiagnosticLocation) => void): ILink[] {
  const buffer = term.buffer.active;
  if (buffer.type !== 'normal') return [];
  const y = row - 1;
  const block = blocks.visible(y, y + 1)[0]?.block;
  if (!block?.cwd || block.folded || block.cleared || y <= block.header.line) return [];
  const cwd = block.cwd;
  let first = y, last = y;
  // Include neighboring soft wraps without scanning an entire single-line dump.
  const around = Math.ceil(4096 / term.cols);
  while (first > block.header.line + 1 && y - first < around && buffer.getLine(first)?.isWrapped) first--;
  while (last + 1 < (block.end?.line ?? buffer.length) && last - y < around && buffer.getLine(last + 1)?.isWrapped) last++;

  let text = '';
  const positions: { x: number; y: number }[] = [];
  const cell = buffer.getNullCell();
  for (let i = first; i <= last; i++) {
    const line = buffer.getLine(i);
    if (!line) break;
    for (let x = 0; x < line.length; x++) {
      line.getCell(x, cell);
      if (!cell.getWidth()) continue;
      // A wide glyph at a soft wrap leaves an unused last cell.
      if (x === line.length - 1 && !cell.getChars() && buffer.getLine(i + 1)?.isWrapped &&
          buffer.getLine(i + 1)?.getCell(0)?.getWidth() === 2) continue;
      const chars = cell.getChars() || ' ';
      text += chars;
      for (let j = 0; j < chars.length; j++) positions.push({ x: x + 1, y: i + 1 });
    }
  }
  const links: ILink[] = [];
  for (const {token, start, location} of diagnosticLocations(text)) {
    const range = { start: positions[start]!, end: positions[start + token.length - 1]! };
    if (row < range.start.y || row > range.end.y) continue;
    links.push({ text: token, range, activate: event => {
      if (event.button === 0 && event.metaKey && !term.hasSelection()) open(cwd, location);
    } });
  }
  return links;
}
