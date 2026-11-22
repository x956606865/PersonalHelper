import { useEffect, useRef, useState } from 'react';
import type { RunningCommand } from '../../contracts/ai';
import { Icon } from '../components/icon';

export function RunningCommandCard({run, stop}: {run:RunningCommand; stop:() => void}) {
  const [now,setNow] = useState(Date.now);
  const output = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()),1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (output.current) output.current.scrollTop = output.current.scrollHeight;
  }, [run.output]);
  const seconds = Math.max(0,Math.floor((now - run.startedAt) / 1000));
  return <section className="chat-search-approval chat-running-command" aria-label="正在运行的命令">
    <header><h3><Icon name="terminal" size={16}/>正在运行</h3>
      <span>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2,'0')}</span>
      <button type="button" className="btn btn-sm btn-secondary" onClick={stop}>停止命令</button>
    </header>
    <span className="repair-location">{run.cwd}</span>
    <div className="chat-command-console"><code>{run.command}</code>
      {run.output && <pre aria-label="命令输出" ref={output}>{run.output}</pre>}
    </div>
  </section>;
}
