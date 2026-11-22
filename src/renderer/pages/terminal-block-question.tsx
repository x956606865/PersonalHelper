import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AiBlock, BlockDirectory } from '../../contracts/ai';
import { commandBlocks, isShellLanguage } from './terminal-command-suggestions';
import { Icon } from '../components/icon';
import { ChatTurnMessage } from '../chat/chat-message';
import { ChatTranscript } from '../chat/chat-transcript';
import { ChatComposer } from '../chat/chat-composer';
import { useChatModels, ChatModelFields, chatErrorText } from '../chat/chat-models';
import { useChatConversation, type ChatConversation, type ChatTurn, type ChatSelection } from '../chat/conversation';
import { Dialog } from '../components/ui';
import { api } from '../lib/bridge';

export type TerminalAiTarget = {
  conversation: ChatConversation;
  destination?: string;
  fill: (command: string) => void;
  remember: (selection: ChatSelection) => void;
} & ({kind:'block'; block:AiBlock} | {kind:'draft'; cwd:string});

function TerminalAnswer({turn, streaming, editable, target, close}: {
  turn: ChatTurn; streaming: boolean; editable: boolean; target: TerminalAiTarget; close: () => void;
}) {
  const blocks = useMemo(() => turn.complete ? commandBlocks(turn.answer) : undefined, [turn.complete, turn.answer]);
  const renderCodeBlock = useCallback((language: string, source: string) => {
    const commands = isShellLanguage(language) && blocks?.get(source);
    if (!commands || !commands.length) return null;
    return <div className="ai-command-choices">{commands.map((command, index) => <div key={index} className="ai-command-suggestion">
      <pre>{command}</pre>
      <div className="ai-command-toolbar">
        <span>{target.kind === 'draft' ? '命令草稿' : '建议命令'}{target.destination && ' · 当前窗格 ' + target.destination}</span>
        <button type="button" className="btn btn-sm ai-fill-command" disabled={!editable}
          onClick={() => { target.fill(command); close(); }}>
          <Icon name="pencil" size={14}/>填入草稿
        </button>
      </div>
    </div>)}</div>;
  }, [blocks, editable, target, close]);
  return <ChatTurnMessage turn={turn} streaming={streaming} renderCodeBlock={renderCodeBlock}/>;
}

export function TerminalAiDialog({ target, close }: { target: TerminalAiTarget; close: () => void }) {
  const drafting = target.kind === 'draft';
  const cwd = drafting ? target.cwd : target.block.cwd;
  const [accessed, setAccessed] = useState<string[]>([]);
  const [directory, setDirectory] = useState<BlockDirectory>();
  const { conversation } = target;
  const { turns } = conversation;
  const [question, setQuestion] = useState(turns.length || drafting ? '' : target.block.status ? '为什么这条命令失败了？' : '解释这条命令的结果。');
  const [phase, setPhase] = useState<'question' | 'checking' | 'trust' | 'loading' | 'done'>(turns.length ? 'done' : 'question');
  const {respond, streamingTurn} = useChatConversation(conversation);
  const questionField = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (phase === 'done' || phase === 'question') questionField.current?.focus({preventScroll:true});
  }, [phase]);
  const [error, setError] = useState('');
  const catalog = useChatModels(conversation, () => setError(''));
  const {model, service, effort, selectedModel, catalogError} = catalog;
  const sending = useRef(false);
  useEffect(() => () => { sending.current = false; }, [target]);

  const ask = async (confirmTrust = false) => {
    if (!selectedModel || !question.trim() || sending.current) return;
    sending.current = true;
    setError(''); setPhase('checking');
    try {
      const reply = confirmTrust && directory
        ? await api.ai.request({kind:'trustBlockDirectory',cwd:directory.cwd})
        : await api.ai.request({kind:'inspectBlockDirectory',cwd});
      if (!sending.current) return;
      if (!reply.directory) throw new Error('无法确认命令的运行目录。');
      setDirectory(reply.directory);
      if (!reply.directory.trusted) { setPhase('trust'); return; }

      conversation.selection = {service, model, effort};
      target.remember(conversation.selection);
      setPhase('loading');
      const options = {model, effort:effort || undefined, question:question.trim(), clientId:service || undefined};
      const trustedCwd = reply.directory.cwd;
      const {turn, reply:generated} = await respond(options.question, history => drafting
        ? {kind:'draftCommand', ...options, cwd:trustedCwd}
        : {kind:'askBlock', ...options, block:{...target.block, cwd:trustedCwd}, history});
      if (!sending.current) return;
      setAccessed(generated.accessedPaths ?? []);
      if (drafting && !commandBlocks(turn.answer).size) throw new Error('模型没有返回可填入的命令，请调整描述后重试。');
      setQuestion(''); setPhase('done');
    } catch (e) {
      if (sending.current) {
        if (drafting) turns.length = 0;
        setPhase('question'); setError(chatErrorText(e));
      }
    } finally {
      sending.current = false;
    }
  };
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
  const replying = turns.length > 0;
  const editable = phase === 'question' || phase === 'done';
  const fieldLabel = drafting ? '描述你想做什么' : replying ? '追问' : '问题';
  const controls = <ChatModelFields catalog={catalog}/>;
  const field = <ChatComposer inputRef={questionField} label={fieldLabel} value={question} onChange={setQuestion}
    placeholder={drafting ? '描述要起草的命令…' : replying ? '继续追问…' : '输入问题…'}
    enabled={editable && !!selectedModel} sendLabel={drafting ? '生成草稿' : '发送'} onSend={() => void ask()}/>;
  return <Dialog key="question" title={drafting ? '起草命令' : '问这个命令块'} onClose={close} wide
    closeLabel={phase === 'done' ? '关闭' : phase === 'loading' ? '停止并关闭' : '取消'}>
    <ChatTranscript turns={turns} className={'block-ai-content' + (replying ? (drafting ? ' command-draft-preview' : ' block-ai-response') : '')}>
      <div className="ai-source">
        {target.kind === 'block' && <div><Icon name="terminal" size={16}/><code className="block-ai-command">{target.block.command}</code></div>}
        <div className="ai-source-directory"><Icon name="folder" size={14}/><code title="运行目录">{directory?.cwd ?? cwd}</code></div>
      </div>
      {directory?.trusted && rules}
      {drafting && !replying && <p>起草时，AI 可在当前目录列出文件，并将查阅的项目文本发送给所选服务。</p>}
      {accessed.length > 0 && <details><summary>已查阅的项目路径（{accessed.length}）</summary>
        {accessed.map(file => <code key={file}>{file}</code>)}</details>}
      {!replying && <>{controls}{field}</>}
      {turns.map((turn, i) => <TerminalAnswer key={i} turn={turn} streaming={streamingTurn === turn}
        editable={editable} target={target} close={close}/>)}
    </ChatTranscript>
    {!drafting && replying && editable && <div className="block-ai-content block-ai-followup">
      <details className="block-ai-settings" open={catalogError ? true : undefined}>
        <summary>{catalog.summary}</summary>
        {controls}
      </details>
      {field}
    </div>}
    {error && <p role="alert" className="danger-text">{error}</p>}
  </Dialog>;
}
