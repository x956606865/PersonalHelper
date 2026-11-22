import { Fragment, useMemo } from 'react';

// Keep quotes and escapes intact even while the user is partway through typing them.
const parameter = /\$(?:\{[\w:.-]+\}?|[a-zA-Z_]\w*|[0-9@*?#$!])/;
const escape = /\\[\s\S]?/;
const variableOrEscape = new RegExp([escape.source, parameter.source].join('|'), 'g');
const pieces = new RegExp([
  /\$'(?:\\[\s\S]|[^'\\])*'?/, /'[^']*'?/, /"(?:\\[\s\S]|[^"\\])*"?/,
  escape, parameter, /[ \t]+/, /\n/, /&&|\|\||\|&|[<>]+|[;&|()]/,
  /[^\s'"\\$`;&|()<>]+/, /[\s\S]/,
].map(part => part.source).join('|'), 'g');

function quoted(text: string) {
  if (!text.startsWith('"')) return text;
  const parts = [];
  let start = 0;
  for (const match of text.matchAll(variableOrEscape)) {
    if (!match[0].startsWith('$')) continue;
    parts.push(text.slice(start, match.index), <span key={match.index} data-syntax="variable">{match[0]}</span>);
    start = match.index + match[0].length;
  }
  return [...parts, text.slice(start)];
}

function highlight(text: string) {
  let expectCommand = true, wordStart = true;
  return Array.from(text.matchAll(pieces), ({ 0: part, index }) => {
    let kind: string | undefined;
    if (part === '\\\n') return part;
    if (/^\s/.test(part)) {
      if (part === '\n') expectCommand = true;
      wordStart = true;
    } else if (/^[;&|()<>]/.test(part)) {
      kind = 'operator';
      expectCommand = !/^[<>]/.test(part);
      wordStart = true;
    } else {
      const assignment = wordStart && /^[a-zA-Z_]\w*=/.test(part);
      if (part.startsWith("'") || part.startsWith('"') || part.startsWith("$'")) kind = 'string';
      else if (part.startsWith('$') && part.length > 1) kind = 'variable';
      else if (expectCommand && wordStart && !assignment) kind = 'command';
      else if (wordStart && part.startsWith('-')) kind = 'option';
      if (wordStart && !assignment) expectCommand = false;
      wordStart = false;
    }
    return kind ? <span key={index} data-syntax={kind}>{kind === 'string' ? quoted(part) : part}</span>
      : <Fragment key={index}>{part}</Fragment>;
  });
}

export function TerminalDraftHighlight({ text }: { text: string }) {
  return useMemo(() => highlight(text), [text]);
}
