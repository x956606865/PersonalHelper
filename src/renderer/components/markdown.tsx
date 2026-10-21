import type { ReactNode } from 'react';

/**
 * Small, React-element-only Markdown view (no HTML injection). Covers headings, lists, quotes,
 * fenced code, inline code, bold and links; `attachment:` links show as names, web links open externally.
 */
export function Markdown({ text, onOpenLink }: { text: string; onOpenLink: (url: string) => void }) {
  const blocks: ReactNode[] = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  const inline = (s: string, key: string) => renderInline(s, key, onOpenLink);
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) { i++; continue; }
    if (line.startsWith('```')) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.startsWith('```')) body.push(lines[i++]!);
      i++;
      blocks.push(<pre key={blocks.length} data-selectable>{body.join('\n')}</pre>);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      const content = inline(heading[2]!, `h${i}`);
      blocks.push(level === 1 ? <h1 key={blocks.length}>{content}</h1> : level === 2 ? <h2 key={blocks.length}>{content}</h2> : <h3 key={blocks.length}>{content}</h3>);
      i++; continue;
    }
    if (/^\s*[-*+]\s+/.test(line) || /^\s*\d+[.)]\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line);
      const items: ReactNode[] = [];
      while (i < lines.length && (ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*+]\s+/).test(lines[i]!)) {
        const item = lines[i]!.replace(ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*+]\s+/, '');
        const task = /^\[( |x|X)\]\s+(.*)$/.exec(item);
        items.push(<li key={i}>{task ? <>{task[1] === ' ' ? '☐ ' : '☑ '}{inline(task[2]!, `li${i}`)}</> : inline(item, `li${i}`)}</li>);
        i++;
      }
      blocks.push(ordered ? <ol key={blocks.length}>{items}</ol> : <ul key={blocks.length}>{items}</ul>);
      continue;
    }
    if (line.startsWith('>')) {
      const body: string[] = [];
      while (i < lines.length && lines[i]!.startsWith('>')) body.push(lines[i++]!.replace(/^>\s?/, ''));
      blocks.push(<blockquote key={blocks.length}>{inline(body.join(' '), `q${i}`)}</blockquote>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^(#{1,6}\s|```|>|\s*[-*+]\s|\s*\d+[.)]\s)/.test(lines[i]!)) para.push(lines[i++]!);
    blocks.push(<p key={blocks.length}>{para.flatMap((p, n) => n ? [<br key={`br${n}`} />, inline(p, `p${i}-${n}`)] : [inline(p, `p${i}-${n}`)])}</p>);
  }
  return <div className="markdown" data-selectable>{blocks}</div>;
}

function renderInline(text: string, key: string, onOpenLink: (url: string) => void): ReactNode {
  const out: ReactNode[] = [];
  const pattern = /(`[^`]+`)|(\*\*[^*]+\*\*)|(!?\[([^\]]*)\]\(([^)\s]+)\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let n = 0;
  while ((match = pattern.exec(text))) {
    if (match.index > last) out.push(text.slice(last, match.index));
    const k = `${key}-${n++}`;
    if (match[1]) out.push(<code key={k}>{match[1].slice(1, -1)}</code>);
    else if (match[2]) out.push(<strong key={k}>{match[2].slice(2, -2)}</strong>);
    else {
      const label = match[4] || match[5]!;
      const url = match[5]!;
      if (url.startsWith('attachment:')) out.push(<span key={k} className="badge badge-outline">{label}</span>);
      else if (/^https?:\/\//i.test(url) || url.startsWith('mailto:')) out.push(<a key={k} href={url} onClick={(e) => { e.preventDefault(); onOpenLink(url); }}>{label}</a>);
      else out.push(label);
    }
    last = pattern.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
