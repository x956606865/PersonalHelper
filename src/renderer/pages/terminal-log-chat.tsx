import {useEffect,useRef,useState} from 'react';
import {ChatComposer} from '../chat/chat-composer';
import {ChatTurnMessage} from '../chat/chat-message';
import {ChatModelFields,chatErrorText,useChatModels} from '../chat/chat-models';
import {ChatTranscript} from '../chat/chat-transcript';
import {useChatConversation,type ChatConversation} from '../chat/conversation';
import {Dialog} from '../components/ui';
import {api} from '../lib/bridge';

export interface LogSelection {
  revision:string;label:string;id:string;line:number;text:string;trusted:boolean;project?:string;
}

export function TerminalLogChat({pane,source,selection,conversation,close}:{pane:string;source:{kind:'docker';token:string}|{kind:'pm2'}|{kind:'systemd'};selection:LogSelection;conversation:ChatConversation;close:()=>void}) {
  const label=source.kind==='pm2' ? 'PM2 日志' : source.kind==='systemd' ? '系统服务日志' : selection.project ? '项目日志' : '容器日志';
  const {respond,streamingTurn}=useChatConversation(conversation);
  const [question,setQuestion]=useState(conversation.turns.length ? '' : selection.project ? '这次为什么失败？' : '为什么失败？');
  const [error,setError]=useState(''),[trusted,setTrusted]=useState(selection.trusted || conversation.turns.length>0);
  const [confirm,setConfirm]=useState(false), lock=useRef(false);
  const catalog=useChatModels(conversation,()=>setError(''));
  const field=useRef<HTMLTextAreaElement>(null);
  useEffect(()=>{if(!confirm) field.current?.focus();},[confirm]);
  async function send(grant=false) {
    if(lock.current || !question.trim() || !catalog.model) return;
    if(!trusted && !grant) {setConfirm(true);return;}
    lock.current=true;
    try {
      if(grant) {
        const request={kind:'trustLog' as const,revision:selection.revision};
        if(source.kind==='systemd') await api.terminal!.trustServiceJournal(pane,selection.revision);
        else if(source.kind==='pm2') await api.terminal!.pm2Request(pane,request);
        else await api.terminal!.dockerRequest(pane,source.token,request);
        setTrusted(true);setConfirm(false);
      }
      setError('');
      const sent=await respond(question.trim(),history=>({...(source.kind==='systemd' ? {kind:'askServiceJournal' as const} : source.kind==='pm2' ? {kind:'askPm2Log' as const} : {kind:'askDockerLog' as const,token:source.token}),pane,revision:selection.revision,history,
        question:question.trim(),clientId:catalog.service || undefined,model:catalog.model,effort:catalog.effort || undefined}));
      if(sent) setQuestion('');
    } catch(e){setError(chatErrorText(e));setConfirm(false);}
    finally {lock.current=false;}
  }
  if(confirm) return <Dialog title={'信任此'+label+'？'} onClose={()=>setConfirm(false)} footer={<>
    <button className="btn btn-secondary" onClick={()=>setConfirm(false)}>取消</button>
    <button className="btn btn-primary" onClick={()=>void send(true)}>信任并继续</button></>}>
    <strong>{selection.label}</strong><p>{selection.project ? '将向所选模型提供本次筛选的日志快照：'+selection.text : '所选模型将收到你的问题和选中行，并可按需查阅同一份日志快照。'}</p>
  </Dialog>;
  const replying=conversation.turns.length>0;
  return <Dialog title={'问'+label} wide closeLabel="返回日志" onClose={close}>
    <ChatTranscript className={'block-ai-content'+(replying?' block-ai-response':'')} turns={conversation.turns}>
      <div className="ai-source"><strong>{selection.label}</strong>{selection.project ? <span className="ai-source-directory">{selection.text}</span> : <><span className="ai-source-directory">{selection.id && selection.id+' · '}第 {selection.line} 行</span><code className="block-ai-command">{selection.text}</code></>}</div>
      {conversation.turns.map((turn,i)=><ChatTurnMessage key={i} turn={turn} streaming={streamingTurn===turn} waitingForApproval={false}/>)}
    </ChatTranscript>
    <div className="block-ai-content block-ai-followup">
      <details className="block-ai-settings" open={catalog.catalogError ? true : undefined}><summary>{catalog.summary}</summary><ChatModelFields catalog={catalog}/></details>
      <ChatComposer inputRef={field} label={replying?'追问':'问题'} value={question} onChange={setQuestion} placeholder={replying?'继续追问…':'输入问题…'}
        enabled={!streamingTurn && !!catalog.model} sendLabel="发送" onSend={()=>void send()}/>
      {error && <p role="alert" className="danger-text">{error}</p>}
    </div>
  </Dialog>;
}
