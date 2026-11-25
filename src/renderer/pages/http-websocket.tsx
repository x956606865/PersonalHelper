import {VariableField} from './http-variable-field';
import {useId,type ReactNode} from 'react';
import {socketTemplateUrl,type resolveSocketHandshake,type SocketAction,type SocketDraft,type SocketMessage} from '../../contracts/http-websocket';
import {Notice} from '../components/ui';

export type SocketPhase='connecting'|'open'|'closing'|'closed';
const clock=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3,hourCycle:'h23'});

interface WebSocketPanelProps {
  id:string;draft:SocketDraft;name?:string;libraryReady:boolean;
  handshake:ReturnType<typeof resolveSocketHandshake>;target?:string;proxyUrl?:string;previousSource?:string;environmentReady:boolean;
  environmentControls:ReactNode;authFields:ReactNode;validAuth:boolean;
  phase?:SocketPhase;messages:SocketMessage[];error?:string;
  save:(mode:'save'|'saveAs')=>void;change:(draft:SocketDraft)=>void;run:(action:SocketAction)=>void;
}

export function WebSocketPanel({id,draft,name,libraryReady,handshake,target,proxyUrl,previousSource,environmentControls,environmentReady,
  authFields,validAuth,save,change,phase,messages,error,run}:WebSocketPanelProps){
  const bodyId=useId();
  const active=phase==='connecting' || phase==='open' || phase==='closing';
  const {address,header,error:handshakeError}=handshake;
  const canSave=libraryReady && validAuth && socketTemplateUrl(draft.url);
  const canConnect=libraryReady && environmentReady && validAuth && address && !handshakeError;
  let invalidJson=false;
  if(draft.format==='json' && draft.body){
    try{JSON.parse(draft.body);}catch{invalidJson=true;}
  }
  return <>
    <section className="http-card http-ws"><header><h2>{name??'WebSocket'}</h2><div className="http-card-actions">
      <span role="status" className="http-ws-phase" data-phase={phase}>{phase?{connecting:'连接中',open:'已连接',closing:'正在断开',closed:'已断开'}[phase]:'未连接'}</span>
      {name && <button className="btn btn-ghost btn-sm" disabled={!canSave} onClick={()=>save('saveAs')}>另存为</button>}
      <button className="btn btn-secondary btn-sm" disabled={!canSave} onClick={()=>save('save')}>保存请求</button></div></header>
      <div className="http-env-bar">{environmentControls}</div>
      <div className="http-ws-address"><VariableField value={draft.url} change={url=>change({...draft,url})}>{props=><input {...props} className="input" aria-label="WebSocket 地址" placeholder="ws:// 或 wss://" disabled={active} spellCheck={false}/>}</VariableField>
        {active?<button className="btn btn-secondary" disabled={phase==='closing'} onClick={()=>run({id,kind:'disconnect'})}>断开</button>:
          <button className="btn btn-primary" disabled={!canConnect} onClick={()=>run({id,kind:'connect',url:address!,header,proxyUrl})}>连接</button>}</div>
      {target && <div className="http-ws-route">
        <span>目标 <code aria-label="目标主机">{target}</code></span>
        <span>{proxyUrl?<>经代理 <code>{proxyUrl}</code></>:'直连'}</span>
      </div>}
      <details className="http-ws-auth"><summary>鉴权</summary><fieldset disabled={active}>{authFields}</fieldset></details>
      {!active && !validAuth?<p className="http-missing">请填写有效的环境变量名和请求头名称。</p>:
        !active && handshakeError && <p className="http-missing">{handshakeError}</p>}
      {error && <Notice tone="error">{error}</Notice>}
      <div className="http-ws-compose"><label htmlFor={bodyId}>消息</label>
        <select aria-label="消息格式" className="input" value={draft.format}
          onChange={e=>change({...draft,format:e.target.value==='json'?'json':'text'})}><option value="text">文本</option><option value="json">JSON</option></select></div>
      <textarea id={bodyId} aria-label="消息正文" className="input http-code" rows={5} spellCheck={false} value={draft.body}
        placeholder={draft.format==='json'?'输入 JSON 消息':'输入文本消息'} onChange={e=>change({...draft,body:e.target.value})}/>
      <div className="http-ws-send">{invalidJson && <span role="status" className="http-ws-phase" data-phase={phase}>JSON 格式有误</span>}
        <button className="btn btn-primary btn-sm" disabled={phase!=='open' || invalidJson || !draft.body}
          onClick={()=>run({id,kind:'send',body:draft.body})}>发送消息</button></div>
    </section>
    <section className="http-card http-stream"><header><h2>消息记录</h2><span>{messages.length>0 && previousSource && previousSource+' · '}{messages.length} 条</span></header>
      {messages.length?<div className="http-stream-scroll"><table aria-label="WebSocket 消息记录"><thead><tr>
        <th scope="col">时间</th><th scope="col">方向</th><th scope="col">正文</th></tr></thead>
        <tbody>{messages.map((msg,i)=><tr key={i}><td><time dateTime={new Date(msg.time).toISOString()}>{clock.format(msg.time)}</time></td>
          <td>{msg.direction}</td><td>{msg.body}</td></tr>)}</tbody></table></div>:<p className="http-muted">暂无收发消息。</p>}
    </section>
  </>;
}
