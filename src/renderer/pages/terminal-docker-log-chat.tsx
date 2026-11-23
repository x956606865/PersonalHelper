import {useEffect,useRef,useState} from 'react';
import {ChatComposer} from '../chat/chat-composer';
import {ChatTurnMessage} from '../chat/chat-message';
import {ChatModelFields,chatErrorText,useChatModels} from '../chat/chat-models';
import {ChatTranscript} from '../chat/chat-transcript';
import {useChatConversation,type ChatConversation} from '../chat/conversation';
import {Dialog} from '../components/ui';
import {api} from '../lib/bridge';

export interface DockerLogSelection {
  revision:string;label:string;id:string;line:number;text:string;trusted:boolean;
}

export function DockerLogChat({pane,token,selection,conversation,close}:{pane:string;token:string;selection:DockerLogSelection;conversation:ChatConversation;close:()=>void}) {
  const {respond,streamingTurn}=useChatConversation(conversation);
  const [question,setQuestion]=useState(conversation.turns.length ? '' : '为什么失败？');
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
        await api.terminal!.dockerRequest(pane,token,{kind:'trustLog',revision:selection.revision});
        setTrusted(true);setConfirm(false);
      }
      setError('');
      const sent=await respond(question.trim(),history=>({kind:'askDockerLog',pane,token,revision:selection.revision,history,
        question:question.trim(),clientId:catalog.service || undefined,model:catalog.model,effort:catalog.effort || undefined}));
      if(sent) setQuestion('');
    } catch(e){setError(chatErrorText(e));setConfirm(false);}
    finally {lock.current=false;}
  }
  if(confirm) return <Dialog title="信任此容器日志？" onClose={()=>setConfirm(false)} footer={<>
    <button className="btn btn-secondary" onClick={()=>setConfirm(false)}>取消</button>
    <button className="btn btn-primary" onClick={()=>void send(true)}>信任并继续</button></>}>
    <strong>{selection.label}</strong><p>所选模型将收到你的问题和选中行，并可按需查阅同一份日志快照。信任仅在本次容器工作区内对该容器有效。</p>
  </Dialog>;
  const replying=conversation.turns.length>0;
  return <Dialog title="问容器日志" wide closeLabel="返回日志" onClose={close}>
    <ChatTranscript className={'block-ai-content'+(replying?' block-ai-response':'')} turns={conversation.turns}>
      <div className="ai-source"><strong>{selection.label}</strong><span className="ai-source-directory">{selection.id} · 第 {selection.line} 行</span><code className="block-ai-command">{selection.text}</code></div>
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
