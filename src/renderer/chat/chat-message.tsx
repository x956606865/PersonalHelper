import { useMemo, type ReactNode } from 'react';
import type { ChatTurn } from './conversation';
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

export function ChatTurnMessage({turn, streaming, renderCodeBlock}: {
  turn: ChatTurn; streaming: boolean; renderCodeBlock?: RenderCodeBlock;
}) {
  return <section className="chat-turn">
    <p className="chat-user">{turn.question}</p>
    {turn.answer && <ChatMessage text={turn.answer} complete={turn.complete} renderCodeBlock={renderCodeBlock}/>}
    {turn.accessedPaths && turn.accessedPaths.length > 0 && <details><summary>已查阅的项目路径（{turn.accessedPaths.length}）</summary>
      {turn.accessedPaths.map(file => <code key={file}>{file}</code>)}</details>}
    {!turn.complete && <small role="status">{streaming ? '正在获取回答…' : '回答已中断'}</small>}
  </section>;
}
