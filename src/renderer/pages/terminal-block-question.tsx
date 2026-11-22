import { useEffect, useRef, useState } from 'react';
import type { AiBlock, AiSettings, BlockDirectory } from '../../contracts/ai';
import { Dialog } from '../components/ui';
import { api } from '../lib/bridge';

export interface BlockQuestion {
  block: AiBlock;
  fill: (command: string) => void;
  destination?: string;
}

function errorText(error: unknown) { return String(error).replace(/^Error: (?:Error invoking remote method '[^']+': Error: )?/, ''); }

export function BlockQuestionDialog({ target, close }: { target: BlockQuestion; close: () => void }) {
  const [directory, setDirectory] = useState<BlockDirectory>();
  const [settings, setSettings] = useState<AiSettings>();
  const [service, setService] = useState('');
  const [question, setQuestion] = useState(target.block.status ? '为什么这条命令失败了？' : '解释这条命令的结果。');
  const [answer, setAnswer] = useState('');
  const [phase, setPhase] = useState<'question' | 'loading' | 'done'>('question');
  const [error, setError] = useState('');
  const current = useRef<string | undefined>(undefined);
  useEffect(() => {
    let open = true;
    const unsubscribe = api.ai.onText(delta => {
      if (current.current === delta.requestId) setAnswer(old => old + delta.text);
    });
    api.ai.request({kind:'inspectBlockDirectory', cwd:target.block.cwd}).then(reply => {
      if (!open) return;
      setDirectory(reply.directory);
      setSettings(reply.settings);
      setService(reply.settings.activeClientId ?? reply.settings.accounts.find(a => a.connected)?.clientId ?? '');
    }, e => { if (open) setError(errorText(e)); });
    return () => {
      open = false;
      unsubscribe();
      if (current.current) void api.ai.request({kind:'cancelGeneration',requestId:current.current}).catch(() => {});
      current.current = undefined;
    };
  }, [target]);

  const ask = async () => {
    if (!directory || !question.trim() || current.current) return;
    const requestId = crypto.randomUUID();
    current.current = requestId;
    setError(''); setAnswer(''); setPhase('loading');
    try {
      if (!directory.trusted) {
        const reply = await api.ai.request({kind:'trustBlockDirectory',cwd:directory.cwd});
        if (current.current !== requestId) return;
        setDirectory(reply.directory);
      }
      await api.ai.request({kind:'askBlock',requestId,block:{...target.block,cwd:directory.cwd},question,clientId:service || undefined});
      if (current.current === requestId) setPhase('done');
    } catch (e) {
      if (current.current === requestId) { setPhase('question'); setError(errorText(e)); }
    } finally { if (current.current === requestId) current.current = undefined; }
  };
  // Only offer a complete shell snippet after generation finishes. Inserting it is a native draft edit.
  const snippet = phase === 'done' ? /(?:^|\n)```(?:zsh|bash|sh|shell)[ \t]*\n([\s\S]*?)\n```\s*$/i.exec(answer) : null;
  const suggestion = snippet && !snippet[1]!.includes('```') ? snippet[1] : undefined;
  const body = suggestion && snippet ? answer.slice(0,snippet.index) : answer;
  const services = (settings?.accounts ?? []).filter(a => a.connected).map(a => ({ id:a.clientId, label:'ChatGPT · ' + a.label }));
  if (settings?.provider) services.push({id:'',label:'自定义 API · ' + settings.provider.baseUrl});
  const available = services.length > 0;
  return <Dialog title="问这个命令块" onClose={close} wide footer={<>
    <button className="btn btn-secondary" onClick={close}>{phase === 'question' ? '取消' : phase === 'loading' ? '停止并关闭' : '关闭'}</button>
    {phase === 'question' && <button className="btn btn-primary" disabled={!available || !directory || !question.trim()} onClick={() => void ask()}>
      {directory && !directory.trusted ? '信任目录并发送' : '发送'}</button>}
    {suggestion && <button className="btn btn-primary" onClick={() => { target.fill(suggestion); close(); }}>填入草稿</button>}
  </>}>
    <div className="block-ai-content">
      <code className="block-ai-command">{target.block.command}</code>
      <div>运行目录 <code>{directory?.cwd ?? target.block.cwd}</code></div>
      {directory && !directory.trusted && <p>此目录的规则可能影响 AI 回答。信任后，会将适用规则、这条命令、输出和退出码发送给所选服务。</p>}
      {directory && <details><summary>上下文规则（{directory.rules.length}）</summary>
        {directory.rules.map(file => <code key={file}>{file}</code>)}</details>}
      {phase === 'question' && <>
        {services.length === 1 && <p>AI 服务 · {services[0]!.id ? 'ChatGPT 账号' : services[0]!.label}</p>}
        {services.length > 1 && <label>AI 服务<select className="input" value={service} onChange={e => setService(e.target.value)}>
          {services.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select></label>}
        {settings && !available && <p>请先在「设置 → AI 服务」连接账号或配置 API。</p>}
        <label>问题<textarea className="input" rows={2} value={question} onChange={e => setQuestion(e.target.value)}/></label>
      </>}
      {phase === 'loading' && !answer && <p role="status">正在获取回答…</p>}
      {body && <div className="block-ai-answer">{body.trimEnd().split(/(`[^`\n]+`)/g).map((part,i) =>
        part.startsWith('`') && part.endsWith('`') && part.length > 1 ? <code key={i}>{part.slice(1,-1)}</code> : part)}</div>}
      {suggestion && <div>建议命令 · 当前窗格 {target.destination}<pre>{suggestion}</pre></div>}
      {error && <p role="alert" className="danger-text">{error}</p>}
    </div>
  </Dialog>;
}
