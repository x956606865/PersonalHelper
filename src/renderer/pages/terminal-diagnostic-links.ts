import type { ILink, Terminal } from '@xterm/xterm';
import type { DiagnosticLocation } from '../../contracts/terminal';
import type { CommandBlocks } from './terminal-blocks';

import { diagnosticLocations } from '../../contracts/diagnostic-locations';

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
