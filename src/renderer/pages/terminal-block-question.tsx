import { useEffect, useRef, useState } from 'react';
import type { AiBlock, AiTurn, AiSettings, BlockDirectory, AiModelChoice, ReasoningEffort } from '../../contracts/ai';
import { Dialog } from '../components/ui';
import { api } from '../lib/bridge';

interface DisplayTurn extends AiTurn { complete: boolean }
export interface BlockConversation {
  turns: DisplayTurn[];
  selection?: {service: string; model: string; effort: ReasoningEffort | ''};
}

export type TerminalAiTarget = {
  conversation: BlockConversation;
  destination?: string;
  fill: (command: string) => void;
  remember: (selection: NonNullable<BlockConversation['selection']>) => void;
} & ({kind:'block'; block:AiBlock} | {kind:'draft'; cwd:string});

function errorText(error: unknown) { return String(error).replace(/^Error: (?:Error invoking remote method '[^']+': Error: )?/, ''); }

const effortNames: Record<ReasoningEffort, string> = {
  none:'关闭', minimal:'最低', low:'低', medium:'中', high:'高', xhigh:'很高', max:'最大', ultra:'超高',
};

// Rapidly opening another block can reuse the same in-flight model list request.
const catalogRequests = new Map<string, Promise<AiModelChoice[]>>();
function loadChoices(key: string, service: string) {
  const existing = catalogRequests.get(key);
  if (existing) return existing;
  const request = api.ai.request(service ? {kind:'testChat', clientId:service} : {kind:'testProvider'})
    .then(reply => reply.modelChoices ?? []).finally(() => catalogRequests.delete(key));
  catalogRequests.set(key, request);
  return request;
}

function answerContent(turn: DisplayTurn) {
  const snippet = turn.complete && /(?:^|\n)```(?:zsh|bash|sh|shell)[ \t]*\n([\s\S]*?)\n```\s*$/i.exec(turn.answer);
  const suggestion = snippet && !snippet[1]!.includes('```') ? snippet[1] : undefined;
  return {body: snippet && suggestion ? turn.answer.slice(0,snippet.index) : turn.answer, suggestion};
}

export function TerminalAiDialog({ target, close }: { target: TerminalAiTarget; close: () => void }) {
  const drafting = target.kind === 'draft';
  const cwd = drafting ? target.cwd : target.block.cwd;
  const [accessed, setAccessed] = useState<string[]>([]);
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
    loadChoices(preferenceKey, service).then(choices => {
      if (!open) return;
      let saved: { model?: string; effort?: ReasoningEffort | '' } | null = null;
      try { saved = JSON.parse(localStorage.getItem(preferenceKey) ?? 'null'); } catch { /* Use the catalog default. */ }
      const previous = target.conversation.selection;
      if (previous?.service === service) saved = previous;
      const initial = choices.find(item => item.id === saved?.model) ?? choices[0];
      setModels(choices); setModel(initial?.id ?? '');
      setEffort(saved?.model === initial?.id && saved?.effort && initial?.efforts.includes(saved.effort) ? saved.effort : '');
      if (!choices.length) setCatalogError('当前服务没有可用模型。');
    }, e => { if (open) setCatalogError(errorText(e)); });
    return () => { open = false; };
  }, [service, preferenceKey, reload, target.conversation]);
  function chooseModel(id: string, level: ReasoningEffort | '') {
    setModel(id); setEffort(level); setError('');
    if (preferenceKey) localStorage.setItem(preferenceKey, JSON.stringify({model:id, effort:level}));
  }
  const { conversation } = target;
  const { turns } = conversation;
  const [question, setQuestion] = useState(turns.length || drafting ? '' : target.block.status ? '为什么这条命令失败了？' : '解释这条命令的结果。');
  const [phase, setPhase] = useState<'question' | 'checking' | 'trust' | 'loading' | 'done'>(turns.length ? 'done' : 'question');
  const [streamText, setStreamText] = useState('');
  const pending = useRef<DisplayTurn>(undefined);
  const transcript = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const questionField = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (phase === 'done' || (drafting && phase === 'question')) questionField.current?.focus({preventScroll:true});
  }, [phase, drafting]);
  useEffect(() => {
    const el = transcript.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [streamText, phase]);
  const [error, setError] = useState('');
  const current = useRef<string | undefined>(undefined);
  useEffect(() => {
    let open = true;
    const unsubscribe = api.ai.onText(delta => {
      if (current.current !== delta.requestId || !pending.current) return;
      pending.current.answer += delta.text;
      setStreamText(pending.current.answer);
    });
    api.ai.request({kind:'status'}).then(reply => {
      if (!open) return;
      setSettings(reply.settings);
      const prior = target.conversation.selection?.service;
      const accounts = reply.settings.accounts.filter(a => a.connected);
      setService(accounts.some(a => a.clientId === prior) || (prior === '' && reply.settings.provider)
        ? prior! : reply.settings.activeClientId ?? accounts[0]?.clientId ?? '');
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
    setError(''); setPhase('checking');
    try {
      const reply = confirmTrust && directory
        ? await api.ai.request({kind:'trustBlockDirectory',cwd:directory.cwd})
        : await api.ai.request({kind:'inspectBlockDirectory',cwd});
      if (current.current !== requestId) return;
      if (!reply.directory) throw new Error('无法确认命令的运行目录。');
      setDirectory(reply.directory);
      if (!reply.directory.trusted) { setPhase('trust'); return; }

      const history = turns.filter(turn => turn.complete).map(({question, answer}) => ({question, answer}));
      const turn = { question:question.trim(), answer:'', complete:false };
      turns.push(turn);
      pending.current = turn;
      conversation.selection = {service, model, effort};
      target.remember(conversation.selection);
      following.current = true;
      setStreamText(''); setPhase('loading');
      const options = {requestId, model, effort:effort || undefined, question:turn.question, clientId:service || undefined};
      const generated = await api.ai.request(drafting ? {kind:'draftCommand', ...options, cwd:reply.directory.cwd}
        : {kind:'askBlock', ...options, block:{...target.block,cwd:reply.directory.cwd}, history});
      if (current.current !== requestId) return;
      setAccessed(generated.accessedPaths ?? []);
      turn.complete = true;
      if (drafting && !answerContent(turn).suggestion?.trim()) throw new Error('模型没有返回可填入的命令，请调整描述后重试。');
      setQuestion(''); setPhase('done');
    } catch (e) {
      if (current.current === requestId) {
        if (drafting) turns.length = 0;
        setPhase('question'); setError(errorText(e));
      }
    } finally {
      if (current.current === requestId) { current.current = undefined; pending.current = undefined; }
    }
  };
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
      <p>此目录的规则可能影响 AI 回答。继续后，工作台会记住你的选择，并将适用规则和{drafting ? '命令描述' : '选中的命令块'}发送给所选 AI 服务。</p>
      {rules}
    </div>
  </Dialog>;
  const controls = <>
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
  </>;
  const replying = turns.length > 0;
  const editable = phase === 'question' || phase === 'done';
  const field = <label className="block-ai-question">{drafting ? '描述你想做什么' : replying ? '追问' : '问题'}
    <textarea ref={questionField} className="textarea" rows={1} value={question} onChange={e => setQuestion(e.target.value)}/></label>;
  const latestSuggestion = turns.length ? answerContent(turns[turns.length-1]!).suggestion : undefined;
  return <Dialog key="question" title={drafting ? '起草命令' : '问这个命令块'} onClose={close} wide footer={<>
    <button className="btn btn-secondary" onClick={close}>{phase === 'done' ? '关闭' : phase === 'loading' ? '停止并关闭' : '取消'}</button>
    {editable && latestSuggestion && <button className={drafting ? 'btn btn-primary' : 'btn btn-secondary'} onClick={() => { target.fill(latestSuggestion); close(); }}>填入草稿</button>}
    {editable && !(drafting && replying) && <button className="btn btn-primary" disabled={!selectedModel || !question.trim()} onClick={() => void ask()}>{drafting ? '生成草稿' : '发送'}</button>}
  </>}>
    <div ref={transcript} className={'block-ai-content' + (replying ? (drafting ? ' command-draft-preview' : ' block-ai-response') : '')}
      onScroll={e => { const el = e.currentTarget; following.current = el.scrollHeight - el.clientHeight - el.scrollTop < 4; }}>
      {target.kind === 'block' && <code className="block-ai-command">{target.block.command}</code>}
      <div>运行目录 <code>{directory?.cwd ?? cwd}</code></div>
      {directory?.trusted && rules}
      {drafting && !replying && <p>起草时，AI 可在当前目录列出文件，并将查阅的项目文本发送给所选服务。</p>}
      {accessed.length > 0 && <details><summary>已查阅的项目路径（{accessed.length}）</summary>
        {accessed.map(file => <code key={file}>{file}</code>)}</details>}
      {!replying && <>{controls}{field}</>}
      {turns.map((turn, i) => {
        const {body, suggestion} = answerContent(turn);
        return <section key={i} className="block-ai-turn">
          <p className="block-ai-user">{turn.question}</p>
          {body && <div className="block-ai-answer">{body.trimEnd().split(/(`[^`\n]+`)/g).map((part,j) =>
            part.startsWith('`') && part.endsWith('`') && part.length > 1 ? <code key={j}>{part.slice(1,-1)}</code> : part)}</div>}
          {suggestion && <div>{drafting ? '命令草稿' : '建议命令 · 当前窗格 ' + (target.destination ?? '')}<pre>{suggestion}</pre></div>}
          {!turn.complete && <small role="status">{pending.current === turn && phase === 'loading' ? '正在获取回答…' : '回答已中断'}</small>}
        </section>;
      })}
    </div>
    {!drafting && replying && editable && <div className="block-ai-content block-ai-followup">
      <details className="block-ai-settings" open={catalogError ? true : undefined}>
        <summary>{model || '模型'} · {effort ? effortNames[effort] : '模型默认'}</summary>
        {controls}
      </details>
      {field}
    </div>}
    {error && <p role="alert" className="danger-text">{error}</p>}
  </Dialog>;
}
