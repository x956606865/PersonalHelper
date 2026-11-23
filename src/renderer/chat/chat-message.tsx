import { useMemo, type ReactNode } from 'react';
import { fromMarkdown } from 'mdast-util-from-markdown';
import type { LogCitation } from '../../contracts/ai';
import { LogReference } from './log-citation';
import type { ChatTurn } from './conversation';
import { api } from '../lib/bridge';
import './chat.css';
import { Streamdown, type Components } from 'streamdown';

// Keep model output local to the conversation, including links and image descriptions.
const components: Components = {
  strong: ({children}) => <strong>{children}</strong>,
  a: ({children}) => <span>{children}</span>,
  img: ({alt}) => <span>{alt}</span>,
  pre: ({children}) => <pre>{children}</pre>,
  code: ({children}) => <code>{children}</code>,
};

type RenderCodeBlock = (language: string, source: string) => ReactNode;

// Some providers mention the diagnostic file without emitting a citation link. Attach an
// unambiguous observed location to that Markdown block without changing code samples.
function addMissingReferences(text:string,references:Map<string,LogCitation>) {
  const candidates = [...references].filter(([,c]) => c.source && text.includes(c.source.file));
  if (!candidates.length) return text;
  const blocks = fromMarkdown(text).children;
  const insertions = new Map<number,string>();
  for (const [href,citation] of candidates) {
    const file = citation.source!.file;
    if (text.includes('](' + href + ')') || candidates.some(([,other]) => other !== citation && other.source?.file === file)) continue;
    const block = blocks.find(b => b.position && text.slice(b.position.start.offset,b.position.end.offset).includes(file));
    const end = block?.position?.end.offset;
    if (end === undefined) continue;
    const separator = block?.type === 'paragraph' ? ' ' : '\n\n';
    insertions.set(end,(insertions.get(end) ?? '') + separator + '[日志原文](' + href + ')');
  }
  for (const [end,links] of [...insertions].sort(([a],[b]) => b-a)) text = text.slice(0,end) + links + text.slice(end);
  return text;
}

export function ChatMessage({text, complete, renderCodeBlock, citations, logScope}: {
  text:string; complete:boolean; renderCodeBlock?:RenderCodeBlock; citations?:ChatTurn['citations']; logScope?:ChatTurn['logScope'];
}) {
  const references = useMemo(() => new Map(citations?.map(c => [c.snapshot?'#log-L'+c.line:c.event?'#event-'+(-c.runId):'#run-' + c.runId + '-L' + c.line,c])),[citations]);
  const markdown = useMemo(() => complete && logScope ? addMissingReferences(text,references) : text,[complete,logScope,text,references]);
  const renderers = useMemo<Components>(() => !complete ? components : {
    ...components,
    a: ({href,children}) => {
      const citation = href && references.get(href);
      return citation && (logScope || citation.snapshot) ? <LogReference citation={citation} scope={logScope}/> : <span>{children}</span>;
    },
    pre: ({node, children}) => {
      const code = node?.children[0];
      if (code?.type === 'element' && code.tagName === 'code') {
        const classes = code.properties.className;
        const language = Array.isArray(classes) && classes.find(name => String(name).startsWith('language-'));
        const content = code.children[0];
        if (renderCodeBlock && language && content?.type === 'text') {
          const rendered = renderCodeBlock(String(language).slice(9), content.value.replace(/\n$/, ''));
          if (rendered != null) return rendered;
        }
      }
      return <pre>{children}</pre>;
    },
  }, [complete, renderCodeBlock, references, logScope]);
  return <div className="chat-answer">
    <Streamdown mode={complete ? 'static' : 'streaming'} components={renderers} controls={false}
      skipHtml rehypePlugins={[]}>{markdown}</Streamdown>
  </div>;
}

export function ChatTurnMessage({turn, streaming, waitingForApproval, renderCodeBlock, onClarify}: {
  turn: ChatTurn; streaming: boolean; waitingForApproval?: boolean; renderCodeBlock?: RenderCodeBlock; onClarify?:(choice:string) => void;
}) {
  const otherEvents=turn.citations?.filter(c=>c.event && !turn.answer.includes('](#event-'+(-c.runId)+')'));
  const searches = turn.searches?.map((search,i) => <details key={i} className="chat-search">
      <summary>{search.provider} · {search.query}</summary>
      {search.error ? <p>{search.error}</p> : search.sources.length ? <ul>{search.sources.map((source,j) =>
        <li key={j}><a href={source.url} title={source.url} onClick={event => {
          event.preventDefault(); void api.taskNotes.openLink({url:source.url});
        }}>{source.title}</a> <small>{new URL(source.url).hostname}</small></li>)}</ul> : <p>未找到结果</p>}
    </details>);
  return <section className="chat-turn">
    <p className="chat-user">{turn.question}</p>
    {turn.answer && <ChatMessage text={turn.answer} complete={turn.complete} citations={turn.citations} logScope={turn.logScope} renderCodeBlock={renderCodeBlock}/>}
    {turn.citations?.filter(c=>c.snapshot && !turn.answer.includes('](#log-L'+c.line+')')).map(c=><LogReference key={c.line} citation={c}/>)}
    {turn.logScope && !!otherEvents?.length && <details><summary>已查阅的运行记录（{otherEvents.length}）</summary>
      {otherEvents.map(c=><LogReference key={c.runId} citation={c} scope={turn.logScope!}/>)}</details>}
    {!!turn.blockReads?.length && <details><summary>已查阅的命令输出（{turn.blockReads.length}）</summary>
      {turn.blockReads.map((read,i) => <code key={i}>{read}</code>)}</details>}
    {turn.accessedPaths && turn.accessedPaths.length > 0 && <details><summary>已查阅的项目路径（{turn.accessedPaths.length}）</summary>
      {turn.accessedPaths.map(file => <code key={file}>{file}</code>)}</details>}
    {turn.searches && turn.searches.length > 1 ? <details className="chat-search-group">
      <summary>联网搜索（{turn.searches.length} 次）</summary>{searches}
    </details> : searches}
    {!!turn.repairLog?.length && <details open><summary>操作记录</summary>
      {turn.repairLog.map((entry,i) => {
        if (typeof entry === 'string') return <code key={i}>{entry}</code>;
        if ('instruction' in entry) return <code key={i}>用户要求：{entry.instruction}</code>;
        return entry.output ? <details key={i} className="chat-command-result"><summary>{entry.summary}</summary><pre>{entry.output}</pre></details>
          : <code key={i}>{entry.summary}</code>;
      })}</details>}
    {turn.clarification && <div className="chat-clarification" role="group" aria-label={turn.clarification.question}>
      <strong>{turn.clarification.question}</strong>
      {onClarify && <div className="chat-clarification-options">{turn.clarification.options.map(option =>
        <button key={option} className="btn btn-secondary" type="button" onClick={() => onClarify(option)}>{option}</button>)}</div>}
    </div>}
    {turn.error ? <small role="alert">{turn.error}</small>
      : !turn.complete && !waitingForApproval && <small role="status">{streaming ? '正在获取回答…' : '回答已中断'}</small>}
  </section>;
}
