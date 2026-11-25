import {WebSocket} from 'undici';
import {openHttpRoute} from './http-route';
import type {WebContents} from 'electron';
import type {HttpCookies} from './http-cookies';
import {socketAction,socketCookieTarget,type SocketMessage,type SocketUpdate} from '../contracts/http-websocket';

const previewBytes=64*1024;

function logMessage(direction:SocketMessage['direction'],body:string):SocketMessage {
  const size=Buffer.byteLength(body);
  const time=Date.now();
  if(size<=previewBytes)return {time,direction,body,displayBytes:size};
  const prefix=Buffer.from(body.slice(0,previewBytes+1));
  let end=previewBytes;
  // Preserve the final complete UTF-8 character in the IPC preview.
  while((prefix[end]! & 0xc0)===0x80)end--;
  return {time,direction,body:prefix.toString('utf8',0,end),displayBytes:end,originalBytes:size};
}

export class HttpWebSockets{
  constructor(private readonly projectId:string,private readonly cookies:HttpCookies){}
  private sockets=new Map<string,WebSocket>();

  usesRequests(ids:Set<string>){
    return [...this.sockets.keys()].some(key=>ids.has(key.slice(key.indexOf(':')+1)));
  }

  handle(owner:WebContents,input:unknown){
    const action=socketAction.parse(input);
    const key=owner.id+':'+action.id;
    const current=this.sockets.get(key);
    const publish=(event:SocketUpdate)=>{
      if(!owner.isDestroyed())owner.send('http:socket-update:'+this.projectId,event);
    };
    if(action.kind==='disconnect'){current?.close(1000);return;}
    if(action.kind==='send'){
      if(current?.readyState!==WebSocket.OPEN)throw new Error('连接尚未打开。');
      current.send(action.body);
      publish({id:action.id,kind:'message',message:logMessage('发送',action.body)});
      return;
    }
    if(current)throw new Error('此标签已有 WebSocket 连接。');
    const headers=action.headers??[];
    const cookie=this.cookies.header(action.environmentId??'',{url:socketCookieTarget(action.url),headers});
    if(cookie)headers.push(['Cookie',cookie]);
    const route=openHttpRoute(action.proxyUrl,{proxyTunnel:true});
    let socket:WebSocket;
    try{socket=new WebSocket(action.url,{dispatcher:route.dispatcher,headers,protocols:action.protocols});}
    catch{void route.dispose();throw new Error('无法建立 WebSocket 连接，请检查地址和鉴权设置。');}
    socket.binaryType='arraybuffer';
    this.sockets.set(key,socket);
    const cleanup=()=>{
      if(this.sockets.get(key)!==socket)return false;
      this.sockets.delete(key);
      void route.dispose();
      owner.off('destroyed',dispose);owner.off('did-navigate',dispose);owner.off('render-process-gone',dispose);
      socket.onopen=null;socket.onmessage=null;socket.onclose=null;socket.onerror=null;
      return true;
    };
    const finish=(error?:string)=>{if(cleanup())publish({id:action.id,kind:'closed',error});};
    const dispose=()=>{if(cleanup())socket.close();};
    owner.once('destroyed',dispose);owner.once('did-navigate',dispose);owner.once('render-process-gone',dispose);
    let opened=false;
    socket.onopen=()=>{opened=true;publish({id:action.id,kind:'opened',protocol:socket.protocol});};
    socket.onmessage=e=>publish({id:action.id,kind:'message',message:logMessage('接收',
      typeof e.data==='string'?e.data:'二进制消息 · '+e.data.byteLength+' 字节')});
    socket.onerror=()=>finish(action.proxyUrl && !opened
      ?'无法通过代理 '+action.proxyUrl+' 建立 WebSocket 连接，请检查代理和目标服务。'
      :'WebSocket 连接失败，请检查地址、鉴权、网络和 TLS 证书。');
    socket.onclose=e=>finish(e.wasClean?undefined:'连接异常关闭（'+e.code+'）');
  }
}
