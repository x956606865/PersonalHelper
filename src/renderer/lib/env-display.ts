import { parseEnvText } from '../../core/env-text';

export const hiddenValue = '••••••••';

export interface EnvLine {
  raw: string; ending: string; key?: string; value?: string; prefix?: string; sep?: string;
}

/** Keep quoted multiline assignments together in both the table and the masked source. */
export function parseEnv(text: string): EnvLine[] {
  const doc = parseEnvText(text);
  const ends = new Map([...doc.assignments, ...doc.diagnostics].map(entry => [entry.start, entry.end]));
  const lines: EnvLine[] = [];
  let start = 0;
  while (start < text.length) {
    const offset = start === 0 && doc.bom ? 1 : start;
    const lf = text.indexOf('\n', offset);
    const end = ends.get(offset) ?? (lf < 0 ? text.length : lf + 1);
    const source = text.slice(start, end);
    const ending = source.match(/\r?\n$/)?.[0] ?? '';
    const raw = source.slice(0, source.length - ending.length);
    const m = /^([\uFEFF \t]*(?:export[ \t]+)?)([A-Za-z_][A-Za-z0-9_]*)([ \t]*=[ \t]*)([\s\S]*)$/.exec(raw);
    lines.push(m ? { raw, ending, prefix: m[1], key: m[2], sep: m[3], value: m[4] } : { raw, ending });
    start = end;
  }
  return lines;
}

export function serialize(lines: EnvLine[], hidden?: ReadonlySet<string>): string {
  return lines.map(l => (l.key === undefined ? l.raw
    : (l.prefix ?? '') + l.key + (l.sep ?? '=') + (hidden?.has(l.key) ? hiddenValue : l.value ?? '')) + l.ending).join('');
}

/** Replace only the changed source range. The editable projection never becomes the saved draft. */
export function editVisibleSource(draft: string, hidden: ReadonlySet<string>, next: string): string | null {
  if (!hidden.size) return next;
  // The textarea normalizes CRLF on input.
  const original = draft.replace(/\r\n/g, '\n');
  const lines = parseEnv(original);
  const shown = serialize(lines, hidden);
  let left = 0, right = shown.length, nextRight = next.length;
  while (left < right && left < nextRight && shown[left] === next[left]) left++;
  while (right > left && nextRight > left && shown[right - 1] === next[nextRight - 1]) { right--; nextRight--; }
  let offset = 0, start = left, end = right;
  for (const line of lines) {
    const masked = line.key !== undefined && hidden.has(line.key);
    const length = masked ? line.raw.length - line.value!.length + hiddenValue.length : line.raw.length;
    if (masked) {
      if (right > offset && left < offset + length) return null;
      const difference = line.raw.length - length;
      if (left >= offset + length) start += difference;
      if (right >= offset + length) end += difference;
    }
    offset += length + line.ending.length;
  }
  // Translate textarea offsets back to the exact file offsets, including hidden multiline values.
  for (const newline of draft.matchAll(/\r\n/g)) {
    if (newline.index < start) start++;
    if (newline.index < end) end++;
  }
  const inserted = next.slice(left, nextRight);
  const updated = draft.slice(0, start) + (draft.includes('\r\n') ? inserted.replace(/\n/g, '\r\n') : inserted) + draft.slice(end);
  // Joining lines can turn a masked assignment into a comment or part of another value.
  return serialize(parseEnv(updated), hidden).replace(/\r\n/g, '\n') === next ? updated : null;
}
