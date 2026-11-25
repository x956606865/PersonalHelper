import {VariableField} from './http-variable-field';
import {useId,useState,type ReactNode} from 'react';
import {useHttpCookiePreview} from './use-http-cookie-preview';
import {socketCookieTarget,socketTemplateUrl,type resolveSocketHandshake,type SocketAction,type SocketDraft,type SocketMessage} from '../../contracts/http-websocket';
import {Dialog,Notice} from '../components/ui';
import {bytes} from '../lib/format-bytes';

export interface SocketLog {messages:SocketMessage[];displayBytes:number;omitted:number}
const emptyLog:SocketLog={messages:[],displayBytes:0,omitted:0};

export function appendSocketMessage(log:SocketLog=emptyLog,message:SocketMessage):SocketLog {
  let displayBytes=log.displayBytes+message.displayBytes;
  let first=0;
  while(first<log.messages.length && (log.messages.length-first>=1000 || displayBytes>1024*1024)){
    displayBytes-=log.messages[first++]!.displayBytes;
  }
  const retained=first?log.messages.slice(first):log.messages;
  return {messages:retained.concat(message),displayBytes,omitted:log.omitted+first};
}

export type SocketPhase='connecting'|'open'|'closing'|'closed';
const clock=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3,hourCycle:'h23'});

interface WebSocketPanelProps {
  id:string;environmentId:string|null;environmentName?:string;draft:SocketDraft;name?:string;libraryReady:boolean;
  handshake:ReturnType<typeof resolveSocketHandshake>;target?:string;proxyUrl?:string;previousSource?:string;environmentReady:boolean;
  headerFields:ReactNode;protocol?:string;authFields:ReactNode;validAuth:boolean;
  phase?:SocketPhase;log?:SocketLog;error?:string;
  save:(mode:'save'|'saveAs')=>void;change:(draft:SocketDraft)=>void;run:(action:SocketAction)=>void;
}

export function WebSocketPanel({id,environmentId,environmentName,draft,name,libraryReady,handshake,target,proxyUrl,previousSource,headerFields,protocol,environmentReady,
  authFields,validAuth,save,change,phase,log=emptyLog,error,run}:WebSocketPanelProps){
  const {messages,omitted}=log;
  const bodyId=useId();
  const [preview,setPreview]=useState(false);
  const active=phase==='connecting' || phase==='open' || phase==='closing';
  const {address,headers,protocols,error:handshakeError}=handshake;
  const explicitCookie=headers.some(([key])=>key.toLowerCase()==='cookie');
  const cookie=useHttpCookiePreview(environmentId,preview && address && !explicitCookie?socketCookieTarget(address):undefined);
  const includeCookie=!explicitCookie && cookie==='present';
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
      <div className="http-ws-address"><VariableField value={draft.url} change={url=>change({...draft,url})}>{props=><input {...props} className="input" aria-label="WebSocket 地址" placeholder="ws:// 或 wss://" disabled={active} spellCheck={false}/>}</VariableField>
        {active?<button className="btn btn-secondary" disabled={phase==='closing'} onClick={()=>run({id,kind:'disconnect'})}>断开</button>:
          <button className="btn btn-primary" disabled={!canConnect} onClick={()=>run({id,kind:'connect',environmentId,url:address!,headers,protocols,proxyUrl})}>连接</button>}</div>
      {target && <div className="http-ws-route">
        <span>目标 <code aria-label="目标主机">{target}</code></span>
        <span>{proxyUrl?<>经代理 <code>{proxyUrl}</code></>:'直连'}</span>
        {phase==='open' && <span>协商子协议 <code>{protocol || '无'}</code></span>}
        {!active && <button className="btn btn-ghost btn-sm" disabled={!canConnect} onClick={()=>setPreview(true)}>预览握手</button>}
      </div>}
      <details className="http-ws-settings"><summary>握手设置</summary><fieldset disabled={active}>
        <label className="http-label">子协议<input className="input" spellCheck={false} value={draft.protocols??''} placeholder="events.v2, events.v1"
          onChange={e=>change({...draft,protocols:e.target.value || undefined})}/></label>
        {headerFields}
      </fieldset></details>
      {preview && <Dialog title="握手预览" onClose={()=>setPreview(false)} closeLabel="关闭"><div className="http-request-preview">
        <div className="http-preview-target"><div><strong>WebSocket</strong><span>{environmentName??'无环境'}</span></div><code>{target}</code><small>{proxyUrl?'经代理 '+proxyUrl:'直连'}</small></div>
        <section><h3>请求子协议</h3><code>{protocols.join(', ') || '无'}</code></section>
        <section><h3>握手头</h3>{handshake.preview.length || includeCookie?<table className="http-preview-table" aria-label="握手头预览"><thead><tr><th>名称</th><th>值</th></tr></thead><tbody>
          {handshake.preview.map(([key,value],i)=><tr key={i}><th scope="row">{key}{key.toLowerCase()==='cookie' && <small className="http-ws-cookie-source">显式请求头</small>}</th><td>{value}</td></tr>)}
          {includeCookie && <tr><th scope="row">Cookie<small className="http-ws-cookie-source">环境 Cookie</small></th><td>••••</td></tr>}
        </tbody></table>:<span className="http-muted">{explicitCookie || cookie==='absent'?'无':''}</span>}
        {!explicitCookie && (cookie==='loading' || cookie==='error') && <small role="status">{cookie==='error'?'无法读取当前环境的 Cookie':'正在检查环境 Cookie…'}</small>}</section>
      </div></Dialog>}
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
    <section className="http-card http-stream"><header><h2>消息记录</h2><span>{messages.length>0 && previousSource && previousSource+' · '}{omitted>0 && '已省略 '+omitted+' 条 · 最近 '}{messages.length} 条</span></header>
      {messages.length?<div className="http-stream-scroll"><table aria-label="WebSocket 消息记录"><thead><tr>
        <th scope="col">时间</th><th scope="col">方向</th><th scope="col">正文</th></tr></thead>
        <tbody>{messages.map((msg,i)=><tr key={omitted+i}><td><time dateTime={new Date(msg.time).toISOString()}>{clock.format(msg.time)}</time></td>
          <td>{msg.direction}</td><td>{msg.originalBytes!==undefined && <small className="http-ws-preview-size">显示前 {bytes(msg.displayBytes)}，共 {bytes(msg.originalBytes)}</small>}{msg.body}</td></tr>)}</tbody></table></div>:<p className="http-muted">暂无收发消息。</p>}
    </section>
  </>;
}
