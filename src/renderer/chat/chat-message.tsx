import { useMemo, type ReactNode } from 'react';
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

export function ChatMessage({text, complete, renderCodeBlock}: {text: string; complete: boolean; renderCodeBlock?: RenderCodeBlock}) {
  const renderers = useMemo<Components>(() => !complete || !renderCodeBlock ? components : {
    ...components,
    pre: ({node, children}) => {
      const code = node?.children[0];
      if (code?.type === 'element' && code.tagName === 'code') {
        const classes = code.properties.className;
        const language = Array.isArray(classes) && classes.find(name => String(name).startsWith('language-'));
        const content = code.children[0];
        if (language && content?.type === 'text') {
          const rendered = renderCodeBlock(String(language).slice(9), content.value.replace(/\n$/, ''));
          if (rendered != null) return rendered;
        }
      }
      return <pre>{children}</pre>;
    },
  }, [complete, renderCodeBlock]);
  return <div className="chat-answer">
    <Streamdown mode={complete ? 'static' : 'streaming'} components={renderers} controls={false}
      skipHtml rehypePlugins={[]}>{text}</Streamdown>
  </div>;
}

export function ChatTurnMessage({turn, streaming, waitingForApproval, renderCodeBlock}: {
  turn: ChatTurn; streaming: boolean; waitingForApproval?: boolean; renderCodeBlock?: RenderCodeBlock;
}) {
  const searches = turn.searches?.map((search,i) => <details key={i} className="chat-search">
      <summary>{search.provider} · {search.query}</summary>
      {search.error ? <p>{search.error}</p> : search.sources.length ? <ul>{search.sources.map((source,j) =>
        <li key={j}><a href={source.url} title={source.url} onClick={event => {
          event.preventDefault(); void api.taskNotes.openLink({url:source.url});
        }}>{source.title}</a> <small>{new URL(source.url).hostname}</small></li>)}</ul> : <p>未找到结果</p>}
    </details>);
  return <section className="chat-turn">
    <p className="chat-user">{turn.question}</p>
    {turn.answer && <ChatMessage text={turn.answer} complete={turn.complete} renderCodeBlock={renderCodeBlock}/>}
    {!!turn.blockReads?.length && <details><summary>已查阅的命令块输出（{turn.blockReads.length}）</summary>
      {turn.blockReads.map((read,i) => <code key={i}>{read}</code>)}</details>}
    {turn.accessedPaths && turn.accessedPaths.length > 0 && <details><summary>已查阅的项目路径（{turn.accessedPaths.length}）</summary>
      {turn.accessedPaths.map(file => <code key={file}>{file}</code>)}</details>}
    {turn.searches && turn.searches.length > 1 ? <details className="chat-search-group">
      <summary>联网搜索（{turn.searches.length} 次）</summary>{searches}
    </details> : searches}
    {!!turn.repairLog?.length && <details open><summary>操作记录</summary>
      {turn.repairLog.map((entry,i) => typeof entry === 'string' || !entry.output
        ? <code key={i}>{typeof entry === 'string' ? entry : entry.summary}</code>
        : <details key={i} className="chat-command-result"><summary>{entry.summary}</summary><pre>{entry.output}</pre></details>)}</details>}
    {turn.error ? <small role="alert">{turn.error}</small>
      : !turn.complete && !waitingForApproval && <small role="status">{streaming ? '正在获取回答…' : '回答已中断'}</small>}
  </section>;
}
