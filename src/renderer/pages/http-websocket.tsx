import {socketAddress,type SocketAction,type SocketDraft,type SocketMessage} from '../../contracts/http-websocket';
import {Notice} from '../components/ui';

export type SocketPhase='connecting'|'open'|'closing'|'closed';
const clock=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3,hourCycle:'h23'});

export function WebSocketPanel({id,draft,name,libraryReady,save,change,phase,messages,error,run}:{id:string;draft:SocketDraft;name?:string;libraryReady:boolean;save:(mode:'save'|'saveAs')=>void;change:(draft:SocketDraft)=>void;
  phase?:SocketPhase;messages:SocketMessage[];error?:string;run:(action:SocketAction)=>void}){
  const active=phase==='connecting' || phase==='open' || phase==='closing';
  const address=socketAddress(draft.url);
  let invalidJson=false;
  if(draft.format==='json' && draft.body){
    try{JSON.parse(draft.body);}catch{invalidJson=true;}
  }
  return <>
    <section className="http-card http-ws"><header><h2>{name??'WebSocket'}</h2><div className="http-card-actions">
      <span role="status">{phase?{connecting:'连接中',open:'已连接',closing:'正在断开',closed:'已断开'}[phase]:'未连接'}</span>
      {name && <button className="btn btn-ghost btn-sm" disabled={!address || !libraryReady} onClick={()=>save('saveAs')}>另存为</button>}
      <button className="btn btn-secondary btn-sm" disabled={!address || !libraryReady} onClick={()=>save('save')}>保存请求</button></div></header>
      <div className="http-ws-address"><input className="input" aria-label="WebSocket 地址" placeholder="ws:// 或 wss://" value={draft.url}
        disabled={active} spellCheck={false} onChange={e=>change({...draft,url:e.target.value})}/>
        {active?<button className="btn btn-secondary" disabled={phase==='closing'} onClick={()=>run({id,kind:'disconnect'})}>断开</button>:
          <button className="btn btn-primary" disabled={!address} onClick={()=>run({id,kind:'connect',url:address!})}>连接</button>}</div>
      {draft.url.trim() && !address && <p className="http-missing">请填写有效的 ws:// 或 wss:// 地址。</p>}
      {error && <Notice tone="error">{error}</Notice>}
      <div className="http-ws-compose"><label htmlFor={'ws-body-'+id}>消息</label>
        <select aria-label="消息格式" className="input" value={draft.format}
          onChange={e=>change({...draft,format:e.target.value==='json'?'json':'text'})}><option value="text">文本</option><option value="json">JSON</option></select></div>
      <textarea id={'ws-body-'+id} aria-label="消息正文" className="input http-code" rows={5} spellCheck={false} value={draft.body}
        placeholder={draft.format==='json'?'输入 JSON 消息':'输入文本消息'} onChange={e=>change({...draft,body:e.target.value})}/>
      <div className="http-ws-send">{invalidJson && <span role="status">JSON 格式有误</span>}
        <button className="btn btn-primary btn-sm" disabled={phase!=='open' || invalidJson || !draft.body}
          onClick={()=>run({id,kind:'send',body:draft.body})}>发送消息</button></div>
    </section>
    <section className="http-card http-stream"><header><h2>消息记录</h2><span>{messages.length} 条</span></header>
      {messages.length?<div className="http-stream-scroll"><table aria-label="WebSocket 消息记录"><thead><tr>
        <th scope="col">时间</th><th scope="col">方向</th><th scope="col">正文</th></tr></thead>
        <tbody>{messages.map((msg,i)=><tr key={i}><td><time dateTime={new Date(msg.time).toISOString()}>{clock.format(msg.time)}</time></td>
          <td>{msg.direction}</td><td>{msg.body}</td></tr>)}</tbody></table></div>:<p className="http-muted">暂无收发消息。</p>}
    </section>
  </>;
}
