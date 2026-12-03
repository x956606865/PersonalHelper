import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';

export async function withCodexTools(cwd,env,run,executable='codex'){
  const child=spawn(executable,['app-server','--stdio'],{cwd,env,stdio:['pipe','pipe','pipe']});
  child.stderr.resume();
  let next=0;
  const pending=new Map();
  const input=createInterface({input:child.stdout});
  input.on('line',line=>{
    const message=JSON.parse(line), waiter=pending.get(message.id);
    if(waiter){pending.delete(message.id);waiter(message);}
  });
  const send=(method,params)=>new Promise((resolve,reject)=>{
    const id=++next;
    const timer=setTimeout(()=>{pending.delete(id);reject(Error('Codex app-server timeout: '+method));},35000);
    pending.set(id,r=>{clearTimeout(timer);r.error?reject(Error(method+': '+r.error.message)):resolve(r.result);});
    child.stdin.write(JSON.stringify({id,method,params})+'\n');
  });
  try{
    await send('initialize',{clientInfo:{name:'repo_acceptance',title:'ReiPanel',version:'1.0'},capabilities:{experimentalApi:true}});
    child.stdin.write(JSON.stringify({method:'initialized'})+'\n');
    async function openChat(){
      const {thread}=await send('thread/start',{cwd,ephemeral:true,approvalPolicy:'never'});
      return async (serverName,{allowUnavailable=false}={})=>{
        const status=await send('mcpServerStatus/list',{threadId:thread.id,serverName,detail:'toolsAndAuthOnly'});
        const server=status.data.find(item=>item.name===serverName);
        if(server?.toolsError && !allowUnavailable)throw Error(server.toolsError);
        return new Set(Object.keys(server?.tools??{}));
      };
    }
    return await run(openChat);
  }finally{input.close();child.kill();}
}
