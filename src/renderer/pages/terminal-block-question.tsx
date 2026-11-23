import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { AiBlock, BlockDirectory, SshRuleSource } from '../../contracts/ai';
import { commandBlocks, isShellLanguage } from './terminal-command-suggestions';
import { Icon } from '../components/icon';
import { ChatTurnMessage } from '../chat/chat-message';
import { ChatTranscript } from '../chat/chat-transcript';
import { RunningCommandCard } from '../chat/running-command';
import { ChatComposer } from '../chat/chat-composer';
import { useChatModels, ChatModelFields, chatErrorText } from '../chat/chat-models';
import { useChatConversation, type ChatConversation, type ChatTurn, type ChatSelection } from '../chat/conversation';
import { Dialog } from '../components/ui';
import { api } from '../lib/bridge';

export type TerminalAiTarget = {
  conversation: ChatConversation;
  destination?: string;
  remoteLabel?:string;
  container?:boolean;
  fill: (command: string) => void;
  remember: (selection: ChatSelection) => void;
} & ({kind:'block' | 'repair'; block:AiBlock} | {kind:'agent'; paneId:string; cwd:string; remotePane?:string});

function TerminalAnswer({turn, streaming, waitingForApproval, editable, target, close, onClarify}: {
  turn: ChatTurn; streaming: boolean; waitingForApproval: boolean; editable: boolean; target: TerminalAiTarget; close: () => void; onClarify?:(choice:string) => void;
}) {
  const blocks = useMemo(() => turn.complete ? commandBlocks(turn.answer) : undefined, [turn.complete, turn.answer]);
  const renderCodeBlock = useCallback((language: string, source: string) => {
    const commands = isShellLanguage(language) && blocks?.get(source);
    if (!commands || !commands.length) return null;
    return <div className="ai-command-choices">{commands.map((command, index) => <div key={index} className="ai-command-suggestion">
      <pre>{command}</pre>
      <div className="ai-command-toolbar">
        <span>建议命令{target.destination && ' · 当前窗格 ' + target.destination}</span>
        <button type="button" className="btn btn-sm ai-fill-command" disabled={!editable}
          onClick={() => { target.fill(command); close(); }}>
          <Icon name="pencil" size={14}/>填入草稿
        </button>
      </div>
    </div>)}</div>;
  }, [blocks, editable, target, close]);
  return <ChatTurnMessage turn={turn} streaming={streaming} waitingForApproval={waitingForApproval} renderCodeBlock={renderCodeBlock} onClarify={onClarify}/>;
}

export type TerminalAgentStatus = 'Agent 运行中' | '待确认' | '待回复' | 'Agent 已完成' | '查看 Agent 对话';

export function TerminalAiDialog({ target, close, visible, collapse, openCommandPane, reportStatus, reportTicket }: {
  openCommandPane:(ticket:string, cwd:string) => void;
  target:TerminalAiTarget; visible:boolean; close:() => void; collapse:() => void; reportStatus:(status:TerminalAgentStatus) => void; reportTicket:(ticket:string | undefined) => void;
}) {
  const ruleGroup = useId();
  const repairing = target.kind === 'repair';
  const general = target.kind === 'agent';
  const remotePane = general ? target.remotePane : target.block.remotePane;
  const cwd = general ? target.cwd : target.block.cwd;
  const [directory, setDirectory] = useState<BlockDirectory>();
  const { conversation } = target;
  const { turns } = conversation;
  const [sshRuleSource,setSshRuleSource] = useState<SshRuleSource>(conversation.sshRuleSource ?? 'remote');
  const [observeHost,setObserveHost]=useState(general && conversation.observedPane===target.paneId);
  const [question, setQuestion] = useState(turns.length || general ? '' : repairing ? '定位失败原因，修复后重新构建验证。' : target.block.status ? '为什么这条命令失败了？' : '解释这条命令的结果。');
  const [phase, setPhase] = useState<'question' | 'checking' | 'trust' | 'loading' | 'done'>(turns.length ? 'done' : 'question');
  const {respond, streamingTurn, approval, answerApproval, runningCommand} = useChatConversation(conversation);
  const [redirect, setRedirect] = useState<{ticket:string; text:string}>();
  const focusDirection = useCallback((el:HTMLTextAreaElement | null) => el?.focus(),[]);
  const questionField = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (visible && (phase === 'done' || phase === 'question')) questionField.current?.focus({preventScroll:true});
  }, [phase,visible]);
  const [error, setError] = useState('');
  const catalog = useChatModels(conversation, () => setError(''));
  const {model, service, effort, catalogError} = catalog;
  const sending = useRef(false);
  useEffect(() => () => { sending.current = false; }, [target]);

  const ask = async (confirmTrust = false, text = question) => {
    if (!model.trim() || !text.trim() || sending.current) return;
    sending.current = true;
    setError(''); setPhase('checking');
    try {
      const reply = confirmTrust && directory
        ? await api.ai.request({kind:'trustBlockDirectory',remotePane,sshRuleSource:remotePane ? sshRuleSource : undefined,cwd:directory.cwd})
        : await api.ai.request({kind:'inspectBlockDirectory',remotePane,sshRuleSource:remotePane ? sshRuleSource : undefined,cwd});
      if (!sending.current) return;
      if (!reply.directory) throw new Error('无法确认命令的运行目录。');
      setDirectory(reply.directory);
      if (!reply.directory.trusted) { setPhase('trust'); return; }

      conversation.selection = {service, model, effort};
      target.remember(conversation.selection);
      setPhase('loading');
      const options = {model, effort:effort || undefined, question:text.trim(), clientId:service || undefined};
      const trustedCwd = reply.directory.cwd;
      const completed = await respond(options.question, history => general
        ? {kind:'draftCommand', paneId:target.paneId, observeHost, ...options, cwd:trustedCwd, remotePane, sshRuleSource:remotePane ? sshRuleSource : undefined, history}
        : {kind:repairing || (remotePane && target.block.status !== 0 && history.length > 0) ? 'repairBlock' : 'askBlock', ...options, sshRuleSource:remotePane ? sshRuleSource : undefined, block:{...target.block, cwd:trustedCwd}, history});
      if (!sending.current) return;
      if (!completed) { setPhase('question'); return; }
      setQuestion(''); setPhase('done');
    } catch (e) {
      if (sending.current) {
        setPhase('question'); setError(chatErrorText(e));
      }
    } finally {
      sending.current = false;
    }
  };
  const clarification = turns.at(-1)?.clarification;
  const status:TerminalAgentStatus = approval ? '待确认' : phase === 'loading' ? 'Agent 运行中' : clarification ? '待回复' : phase === 'done' ? 'Agent 已完成' : '查看 Agent 对话';
  useEffect(() => reportTicket(approval?.ticket),[approval?.ticket,reportTicket]);
  useEffect(() => reportStatus(status),[status,reportStatus]);
  if (!visible) return null;
  const rules = directory && <details><summary>上下文规则（{directory.rules.length + (directory.localRules?.length ?? 0)}）</summary>
    {directory.localRules?.map(file => <code key={'mac:'+file}>我的 Mac · {file}</code>)}
    {directory.rules.map(file => <code key={file}>{directory.remoteHost && '远端 · '}{file}</code>)}</details>;
  if (phase === 'trust' && directory) return <Dialog key="trust" title={directory.remoteKind==='container' ? '信任此容器目录？' : directory.remoteHost ? '信任此 SSH 目录？' : '信任此目录？'} onClose={close} footer={<>
    <button className="btn btn-secondary" onClick={close}>取消</button>
    <button className="btn btn-primary" onClick={() => void ask(true)}>信任并继续</button>
  </>}>
    <div className="block-ai-content">
      <code className="block-ai-command">{directory.remoteHost && directory.remoteHost+' · '}{directory.cwd}</code>
      {directory.remoteHost ? <p>信任仅对本次{target.container ? '容器会话' : ' SSH 连接'}中的此目录有效。工作台会将{general ? '你的问题' : '这条命令块'}、{sshRuleSource === 'mac' ? 'Mac 全局规则' : '远端全局规则'}、远端项目规则及 AI 查阅的源码发送给所选模型。</p> : <p>此目录的规则可能影响 AI 回答。继续后，工作台会记住你的选择，并将适用规则和{general ? '你的问题' : '选中的命令块'}发送给所选 AI 服务。AI 也可以搜索和读取此目录中的项目文件，将查到的内容用于回答。</p>}
      {rules}
    </div>
  </Dialog>;
  const replying = turns.length > 0;
  const editable = phase === 'question' || phase === 'done';
  const fieldLabel = clarification ? '你的回答' : replying ? '追问' : general ? '描述你想做什么' : '问题';
  const ruleControl = remotePane && <fieldset className="ssh-rule-source" disabled={!editable}
    title={general ? '项目规则取自远端工作目录' : '项目规则取自远端命令目录'}>
    <legend>全局规则来源</legend>
    <div>{(['remote','mac'] as const).map(source => <label key={source}>
      <input type="radio" name={ruleGroup} value={source} checked={sshRuleSource === source} onChange={() => {
        conversation.sshRuleSource = source;
        setSshRuleSource(source);
        setDirectory(undefined);
      }}/>
      {source === 'remote' ? (target.container ? '当前容器' : 'SSH 主机') : '我的 Mac'}
    </label>)}</div>
  </fieldset>;
  const controls = <><ChatModelFields catalog={catalog}>{ruleControl}</ChatModelFields>
    {general && !target.container && <label className="agent-host-observation"><input type="checkbox" checked={observeHost} disabled={!editable} onChange={event=>{
      const enabled=event.target.checked;
      conversation.observedPane=enabled ? target.paneId : undefined;
      setObserveHost(enabled);
    }}/>主机观察 · 允许模型读取{remotePane?'远端':'本机'}指标和进程排行</label>}</>;
  const field = <ChatComposer inputRef={questionField} label={fieldLabel} value={question} onChange={setQuestion}
    placeholder={clarification ? '也可以输入自己的回答…' : replying ? '继续追问…' : general ? '问当前窗格，或描述要完成的任务…' : '输入问题…'}
    enabled={editable && !!model.trim()} sendLabel={repairing && !replying ? '开始修复' : '发送'} onSend={() => void ask()}/>;
  return <Dialog key="question" title={general ? '终端 Agent' : repairing ? '修复此命令块' : '问这个命令块'} onClose={close} wide
    onDismiss={phase === 'loading' ? collapse : close}
    headerAction={(phase === 'loading' || phase === 'done') && <button type="button" data-close className="agent-collapse btn btn-ghost btn-sm" onClick={collapse}>
      <Icon name="chevronDown" size={14}/>收起</button>}
    closeLabel={phase === 'done' ? '关闭' : phase === 'loading' ? '停止并关闭' : '取消'}>
    <ChatTranscript turns={turns} className={'block-ai-content' + (replying ? ' block-ai-response' : '')}>
      <div className="ai-source">
        {!general && <div><Icon name="terminal" size={16}/><code className="block-ai-command">{target.block.command}</code></div>}
        <div className="ai-source-directory"><Icon name="folder" size={14}/><code title="运行目录">{target.remoteLabel && target.remoteLabel+' · '}{directory?.cwd ?? cwd}</code></div>
      </div>
      {directory?.trusted && rules}
      {!replying && <><p>{repairing ? 'Agent 会读取项目文件定位原因。修改源码前会展示差异，运行命令前会请你确认。' : general ? (target.container ? 'Agent 可查阅容器内的项目文件和命令输出。运行命令和修改文件前会请你确认。' : 'Agent 可查当前目录的窗格历史、对话命令输出和工作台服务记录。运行命令和修改文件前会请你确认。') : 'AI 可搜索和读取此目录中的项目文件，并将查阅的内容发给所选服务。'}</p>{controls}{field}</>}
      {turns.map((turn, i) => <TerminalAnswer key={i} turn={turn} streaming={streamingTurn === turn}
        waitingForApproval={!!(approval || runningCommand) && streamingTurn === turn} editable={editable} target={target} close={close}
        onClarify={i === turns.length - 1 && editable && model.trim() ? option => { setQuestion(option); void ask(false,option); } : undefined}/>)}
    </ChatTranscript>
    {approval && <section className="chat-search-approval" aria-label={approval.kind === 'search' ? '搜索授权' : approval.kind === 'command' && !approval.rerun ? '命令授权' : '修复授权'} key={approval.ticket}>
      {approval.kind === 'search' ? <>
        <h3><Icon name="search" size={16}/>允许将项目内容发给 {approval.provider} 搜索？</h3>
        <code dir="auto">{approval.query}</code>
      </> : <>
        <h3><Icon name={approval.kind === 'patch' ? 'pencil' : 'terminal'} size={16}/>
          {approval.kind === 'patch' ? '审阅文件改动' : approval.logScope ? '允许读取系统日志？' : approval.rerun ? '重新运行原命令' : '运行这条命令？'}</h3>
        {approval.kind==='command' && approval.logScope && <p>{approval.remoteHost??'本机 Mac'} · {approval.logScope}</p>}
        <span className="repair-location">{approval.remoteHost && <strong>{!target.container && 'SSH '}{approval.remoteHost} · </strong>}{approval.cwd}</span>
        {approval.kind === 'patch' ? <div className="repair-patch"><strong>{approval.path}</strong>
          <pre aria-label="补丁差异">{approval.diff.split('\n').map((line,i) =>
            <span key={i} className={line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : ''}>{line}{'\n'}</span>)}</pre>
        </div> : <code>{approval.command}</code>}
      </>}
      {redirect && approval.kind === 'command' && redirect.ticket === approval.ticket
        ? <ChatComposer inputRef={focusDirection} label="新的要求" placeholder="希望 Agent 怎么改？" value={redirect.text}
            onChange={text => setRedirect({...redirect,text})} onBack={() => setRedirect(undefined)} enabled
            sendLabel="拒绝并发送" onSend={() => void answerApproval({instruction:redirect.text.trim()}).catch(e => setError(chatErrorText(e)))}/>
        : <div className="approval-buttons">
        <button autoFocus type="button" className="btn btn-secondary" onClick={() => void answerApproval('deny').catch(e => setError(chatErrorText(e)))}>
          {approval.kind === 'search' ? '跳过搜索' : '拒绝'}</button>
        {approval.kind === 'command' && <button type="button" className="btn btn-secondary"
          onClick={() => setRedirect({ticket:approval.ticket,text:''})}>换个做法</button>}
        {approval.kind === 'command' && !approval.logScope && (!approval.remoteHost || approval.interactive) && <button type="button" className={approval.interactive ? 'btn btn-primary' : 'btn btn-secondary'}
          onClick={() => openCommandPane(approval.ticket, approval.cwd)}>在新窗格运行</button>}
        {!(approval.kind === 'command' && approval.interactive) && <button type="button" className="btn btn-primary" onClick={() => void answerApproval('allow').catch(e => setError(chatErrorText(e)))}>
          {approval.kind === 'patch' ? '应用补丁' : approval.kind === 'command' ? (approval.logScope?'读取这一次':'运行命令') : '允许这一次'}</button>}
      </div>}
    </section>}
    {runningCommand && <RunningCommandCard key={runningCommand.id} run={runningCommand}
      stop={() => void api.ai.request({kind:'stopCommand',runId:runningCommand.id}).catch(e => setError(chatErrorText(e)))}/>}
    {replying && editable && <div className="block-ai-content block-ai-followup">
      <details className="block-ai-settings" open={catalogError ? true : undefined}>
        <summary>{catalog.summary}{remotePane && (sshRuleSource === 'mac' ? ' · Mac 全局规则' : target.container ? ' · 容器全局规则' : ' · SSH 全局规则')}</summary>
        {controls}
      </details>
      {field}
    </div>}
    {error && <p role="alert" className="danger-text">{error}</p>}
  </Dialog>;
}
