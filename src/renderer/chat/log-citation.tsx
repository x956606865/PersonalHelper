import { useId, useState } from 'react';
import type { LogCitation, LogContext } from '../../contracts/ai';
import { Icon } from '../components/icon';
import { api } from '../lib/bridge';
import type { ChatTurn } from './conversation';

export function LogReference({citation,scope}:{citation:LogCitation;scope:NonNullable<ChatTurn['logScope']>}) {
  const [open,setOpen] = useState(false);
  const [context,setContext] = useState<LogContext>();
  const [error,setError] = useState('');
  const id = useId();
  const {runId,line,command,source} = citation;
  async function toggle() {
    setOpen(!open);
    if (open || context) return;
    setError('');
    try {
      const reply = await api.ai.request({kind:'readLogCitation',...scope,runId,line});
      if (!reply.logContext) throw Error();
      setContext(reply.logContext);
    } catch { setError('无法读取这次运行的日志。'); }
  }
  return <span className="chat-log-ref">
    <button type="button" aria-expanded={open} aria-controls={id} title={command + ' · 运行 #' + runId}
      onClick={() => void toggle()}><Icon name="terminal" size={14}/>日志第 {line} 行<Icon name={open ? 'chevronUp' : 'chevronDown'} size={12}/></button>
    {open && <span id={id} role="region" aria-label="日志原文" className="chat-log-panel">
      <span className="chat-log-heading"><strong>{command}</strong><span>运行 #{runId}</span></span>
      {source && <span className="chat-log-source">源码　<code>{source.file}</code> · 第 {source.line} 行{source.column !== undefined && <>，第 {source.column} 列</>}</span>}
      {context ? <span className="chat-log-lines">{context.lines.map((text,i) => {
        const n = context.start+i;
        return <span key={n} className="chat-log-row" aria-current={n === line ? 'location' : undefined}>
          <span className="chat-log-number">{n}</span><span>{text}</span>
        </span>;
      })}</span> : <span role="status">{error || '正在读取…'}</span>}
    </span>}
  </span>;
}
