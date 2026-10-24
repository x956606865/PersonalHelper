import Anser from 'anser';
import type { CSSProperties } from 'react';

export type LogLevel = 'error' | 'warn';
export interface LogLineInfo {
  /** Text with colour codes removed; used for search and JSON detection. */
  plain: string;
  level: LogLevel | null;
  /** Set when the whole line is a JSON object, e.g. pino or bunyan output. */
  json: Record<string, unknown> | null;
}

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
// Upper-case level words where loggers put them ("[ERROR]", "ERROR:", "npm ERR!"), "level=warn", or a leading "error:".
const LEVEL_WORD = /(?:^|[\s[(|])(FATAL|PANIC|CRITICAL|ERROR|ERR|WARNING|WARN)(?=[\]):!|\s]|$)/;
const LEVEL_KEY = /\blevel=["']?(\w+)/i;
const LEVEL_PREFIX = /^\s*(error|warning|warn)(?=[:[])/i;
const JSON_LIMIT = 64 * 1024;

const levelName = (value: string): LogLevel | null =>
  /^(fatal|panic|critical|error|err)$/i.test(value) ? 'error' : /^(warning|warn)$/i.test(value) ? 'warn' : null;

// pino/bunyan use numbers: 40 warn, 50 error, 60 fatal.
function jsonLevel(json: Record<string, unknown>): LogLevel | null {
  const value = json.level ?? json.severity ?? json.lvl;
  if (typeof value === 'number') return value >= 50 ? 'error' : value >= 40 ? 'warn' : null;
  return typeof value === 'string' ? levelName(value) : null;
}

function parseJson(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (trimmed.length > JSON_LIMIT || !trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;
  try {
    const value: unknown = JSON.parse(trimmed);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

// Entries are immutable once received, so each one is parsed once however often the filters change.
const cache = new WeakMap<object, LogLineInfo>();
export function lineInfo(entry: { text: string }): LogLineInfo {
  let info = cache.get(entry);
  if (info) return info;
  const plain = entry.text.replace(ANSI, '');
  const json = parseJson(plain);
  const level = json ? jsonLevel(json)
    : levelName(LEVEL_WORD.exec(plain)?.[1] ?? LEVEL_KEY.exec(plain)?.[1] ?? LEVEL_PREFIX.exec(plain)?.[1] ?? '');
  cache.set(entry, info = { plain, level, json });
  return info;
}

export interface AnsiSpan { text: string; className: string; style?: CSSProperties }

const BASE = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];
const cube = [0, 95, 135, 175, 215, 255];
// The 16 base slots follow the themed classes; the rest of the xterm 256 palette is fixed.
function palette(index: number): { name?: string; rgb?: string } {
  if (index < 8) return { name: BASE[index] };
  if (index < 16) return { name: `bright-${BASE[index - 8]}` };
  if (index < 232) { const n = index - 16; return { rgb: `${cube[Math.floor(n / 36)]}, ${cube[Math.floor(n / 6) % 6]}, ${cube[n % 6]}` }; }
  const gray = 8 + (index - 232) * 10;
  return { rgb: `${gray}, ${gray}, ${gray}` };
}

function colour(value: string | null, truecolor: string | null, layer: 'fg' | 'bg', classes: string[], style: CSSProperties): void {
  if (!value) return;
  const name = value.replace(/^ansi-/, '');
  const resolved = name === 'truecolor' ? { rgb: truecolor ?? undefined }
    : name.startsWith('palette-') ? palette(Number(name.slice(8))) : { name };
  if (resolved.name) classes.push(`ansi-${resolved.name}-${layer}`);
  else if (resolved.rgb) style[layer === 'fg' ? 'color' : 'backgroundColor'] = `rgb(${resolved.rgb})`;
}

/** Splits a line into styled spans. Colours are per line: a code left open does not carry into the next line. */
export function ansiSpans(text: string): AnsiSpan[] {
  if (!text.includes('\x1b')) return [{ text, className: '' }];
  return Anser.ansiToJson(text, { use_classes: true, remove_empty: true }).map((chunk) => {
    const classes: string[] = [], style: CSSProperties = {};
    // The typings declare these as strings, but they are null when no colour is active.
    colour(chunk.fg as string | null, chunk.fg_truecolor as string | null, 'fg', classes, style);
    colour(chunk.bg as string | null, chunk.bg_truecolor as string | null, 'bg', classes, style);
    for (const decoration of chunk.decorations) classes.push(`ansi-${decoration}`);
    return { text: chunk.content, className: classes.join(' '), style: Object.keys(style).length ? style : undefined };
  });
}
