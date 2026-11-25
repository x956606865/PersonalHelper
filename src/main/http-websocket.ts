import type {WebContents} from 'electron';
import {socketAction,type SocketUpdate} from '../contracts/http-websocket';

export class HttpWebSockets{
  constructor(private readonly projectId:string){}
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
      publish({id:action.id,kind:'message',message:{direction:'发送',time:Date.now(),body:action.body}});
      return;
    }
    if(current)throw new Error('此标签已有 WebSocket 连接。');
    // The Node WebSocket in Electron's main process accepts handshake headers.
    const NodeWebSocket=WebSocket as new (url:string,options?:{headers?:Record<string,string>})=>WebSocket;
    let socket:WebSocket;
    try{socket=new NodeWebSocket(action.url,{headers:action.header?Object.fromEntries([action.header]):undefined});}
    catch{throw new Error('无法建立 WebSocket 连接，请检查地址和鉴权设置。');}
    socket.binaryType='arraybuffer';
    this.sockets.set(key,socket);
    const cleanup=()=>{
      if(this.sockets.get(key)!==socket)return false;
      this.sockets.delete(key);
      owner.off('destroyed',dispose);owner.off('did-navigate',dispose);owner.off('render-process-gone',dispose);
      socket.onopen=null;socket.onmessage=null;socket.onclose=null;socket.onerror=null;
      return true;
    };
    const finish=(error?:string)=>{if(cleanup())publish({id:action.id,kind:'closed',error});};
    const dispose=()=>{if(cleanup())socket.close();};
    owner.once('destroyed',dispose);owner.once('did-navigate',dispose);owner.once('render-process-gone',dispose);
    socket.onopen=()=>publish({id:action.id,kind:'opened'});
    socket.onmessage=e=>publish({id:action.id,kind:'message',message:{direction:'接收',time:Date.now(),
      body:typeof e.data==='string'?e.data:'二进制消息 · '+e.data.byteLength+' 字节'}});
    socket.onerror=()=>finish('WebSocket 连接失败，请检查地址、鉴权、网络和 TLS 证书。');
    socket.onclose=e=>finish(e.wasClean?undefined:'连接异常关闭（'+e.code+'）');
  }
}
