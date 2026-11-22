import { useEffect, useRef, useState } from 'react';
import type { AiBlock, AiSettings, BlockDirectory, AiModelChoice, ReasoningEffort } from '../../contracts/ai';
import { Dialog } from '../components/ui';
import { api } from '../lib/bridge';

export interface BlockQuestion {
  block: AiBlock;
  fill: (command: string) => void;
  destination?: string;
}

function errorText(error: unknown) { return String(error).replace(/^Error: (?:Error invoking remote method '[^']+': Error: )?/, ''); }

const effortNames: Record<ReasoningEffort, string> = {
  none:'关闭', minimal:'最低', low:'低', medium:'中', high:'高', xhigh:'很高', max:'最大', ultra:'超高',
};

export function BlockQuestionDialog({ target, close }: { target: BlockQuestion; close: () => void }) {
  const [directory, setDirectory] = useState<BlockDirectory>();
  const [settings, setSettings] = useState<AiSettings>();
  const [service, setService] = useState('');
  const [models, setModels] = useState<AiModelChoice[]>([]);
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState<ReasoningEffort | ''>('');
  const [catalogError, setCatalogError] = useState('');
  const [reload, setReload] = useState(0);
  const serviceKey = service || settings?.provider?.baseUrl;
  const preferenceKey = serviceKey && 'reipanel.block-ai.model.' + serviceKey;
  const selectedModel = models.find(item => item.id === model);
  useEffect(() => {
    let open = true;
    setModels([]); setModel(''); setEffort(''); setCatalogError('');
    if (!preferenceKey) return;
    api.ai.request(service ? {kind:'testChat', clientId:service} : {kind:'testProvider'}).then(reply => {
      if (!open) return;
      const choices = reply.modelChoices ?? [];
      let saved: { model?: string; effort?: ReasoningEffort } | null = null;
      try { saved = JSON.parse(localStorage.getItem(preferenceKey) ?? 'null'); } catch { /* Use the catalog default. */ }
      const initial = choices.find(item => item.id === saved?.model) ?? choices[0];
      setModels(choices); setModel(initial?.id ?? '');
      setEffort(saved?.model === initial?.id && saved?.effort && initial?.efforts.includes(saved.effort) ? saved.effort : '');
      if (!choices.length) setCatalogError('当前服务没有可用模型。');
    }, e => { if (open) setCatalogError(errorText(e)); });
    return () => { open = false; };
  }, [service, preferenceKey, reload]);
  function chooseModel(id: string, level: ReasoningEffort | '') {
    setModel(id); setEffort(level); setError('');
    if (preferenceKey) localStorage.setItem(preferenceKey, JSON.stringify({model:id, effort:level}));
  }
  const [question, setQuestion] = useState(target.block.status ? '为什么这条命令失败了？' : '解释这条命令的结果。');
  const [answer, setAnswer] = useState('');
  const [phase, setPhase] = useState<'question' | 'checking' | 'trust' | 'loading' | 'done'>('question');
  const [error, setError] = useState('');
  const current = useRef<string | undefined>(undefined);
  useEffect(() => {
    let open = true;
    const unsubscribe = api.ai.onText(delta => {
      if (current.current === delta.requestId) setAnswer(old => old + delta.text);
    });
    api.ai.request({kind:'status'}).then(reply => {
      if (!open) return;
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

  const ask = async (confirmTrust = false) => {
    if (!selectedModel || !question.trim() || current.current) return;
    const requestId = crypto.randomUUID();
    current.current = requestId;
    setError(''); setAnswer(''); setPhase('checking');
    try {
      const reply = confirmTrust && directory
        ? await api.ai.request({kind:'trustBlockDirectory',cwd:directory.cwd})
        : await api.ai.request({kind:'inspectBlockDirectory',cwd:target.block.cwd});
      if (current.current !== requestId) return;
      if (!reply.directory) throw new Error('无法确认命令的运行目录。');
      setDirectory(reply.directory);
      if (!reply.directory.trusted) { setPhase('trust'); return; }

      setPhase('loading');
      await api.ai.request({kind:'askBlock',requestId,model,effort:effort || undefined,block:{...target.block,cwd:reply.directory.cwd},question,clientId:service || undefined});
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
  const rules = directory && <details><summary>上下文规则（{directory.rules.length}）</summary>
    {directory.rules.map(file => <code key={file}>{file}</code>)}</details>;
  if (phase === 'trust' && directory) return <Dialog key="trust" title="信任此目录？" onClose={close} footer={<>
    <button className="btn btn-secondary" onClick={close}>取消</button>
    <button className="btn btn-primary" onClick={() => void ask(true)}>信任并继续</button>
  </>}>
    <div className="block-ai-content">
      <code className="block-ai-command">{directory.cwd}</code>
      <p>此目录的规则可能影响 AI 回答。继续后，工作台会记住你的选择，并将适用规则和选中的命令块发送给所选 AI 服务。</p>
      {rules}
    </div>
  </Dialog>;
  return <Dialog key="question" title="问这个命令块" onClose={close} wide footer={<>
    <button className="btn btn-secondary" onClick={close}>{phase === 'done' ? '关闭' : phase === 'loading' ? '停止并关闭' : '取消'}</button>
    {phase === 'question' && <button className="btn btn-primary" disabled={!selectedModel || !question.trim()} onClick={() => void ask()}>发送</button>}
    {suggestion && <button className="btn btn-primary" onClick={() => { target.fill(suggestion); close(); }}>填入草稿</button>}
  </>}>
    <div className={'block-ai-content' + (phase === 'loading' || phase === 'done' || answer ? ' block-ai-response' : '')}>
      <code className="block-ai-command">{target.block.command}</code>
      <div>运行目录 <code>{directory?.cwd ?? target.block.cwd}</code></div>
      {directory?.trusted && rules}
      {phase === 'question' && <>
        {services.length === 1 && <p>AI 服务 · {services[0]!.id ? 'ChatGPT 账号' : services[0]!.label}</p>}
        {services.length > 1 && <label>AI 服务<select className="input" value={service} disabled={!models.length && !catalogError} onChange={e => { setModels([]); setService(e.target.value); setError(''); }}>
          {services.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select></label>}
        {settings && !available && <p>请先在「设置 → AI 服务」连接账号或配置 API。</p>}
        {available && <div className="block-ai-options">
          <label>模型<select className="input" disabled={!models.length} value={model} onChange={e => chooseModel(e.target.value, '')}>
            {!models.length && <option value="">{catalogError ? '无可用模型' : '正在读取…'}</option>}
            {models.map(item => <option key={item.id}>{item.id}</option>)}
          </select></label>
          <label>思考强度<select className="input" disabled={!selectedModel?.efforts.length} value={effort}
            onChange={e => chooseModel(model, e.target.value as ReasoningEffort | '')}>
            <option value="">模型默认</option>
            {selectedModel?.efforts.map(level => <option key={level} value={level}>{effortNames[level]}</option>)}
          </select></label>
        </div>}
        {catalogError && <div role="alert">{catalogError} <button className="btn btn-secondary" onClick={() => setReload(i => i+1)}>重试</button></div>}
        <label className="block-ai-question">问题<textarea className="textarea" rows={1} value={question} onChange={e => setQuestion(e.target.value)}/></label>
      </>}
      {phase === 'loading' && !answer && <p role="status">正在获取回答…</p>}
      {body && <div className="block-ai-answer">{body.trimEnd().split(/(`[^`\n]+`)/g).map((part,i) =>
        part.startsWith('`') && part.endsWith('`') && part.length > 1 ? <code key={i}>{part.slice(1,-1)}</code> : part)}</div>}
      {suggestion && <div>建议命令 · 当前窗格 {target.destination}<pre>{suggestion}</pre></div>}
      {error && <p role="alert" className="danger-text">{error}</p>}
    </div>
  </Dialog>;
}
