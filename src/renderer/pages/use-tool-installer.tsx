import {useEffect,useRef,useState} from 'react';
import {flushSync} from 'react-dom';
import {Terminal} from '@xterm/xterm';
import {FitAddon} from '@xterm/addon-fit';
import type {AgentToolId} from '../../contracts/terminal';
import type {NginxRequest} from '../../contracts/terminal-nginx';
import type {NginxCertificateOperation} from '../../contracts/terminal-nginx-certificate';
import {api} from '../lib/bridge';

type Operation=AgentToolId|'nginx'|'nginx-apply'|'nginx-certificate';
type Spawn=(id:string,cols:number,rows:number)=>Promise<void>;

function consoleTitle(operation:Operation) {
  if(operation==='nginx-apply')return 'Nginx 配置终端';
  if(operation==='nginx-certificate')return '证书操作终端';
  return operation+' 安装终端';
}

// Password prompts belong to the child process's terminal, including over SSH.
export function useToolInstaller(pane:string,finished:(tool:Operation,code:number)=>void) {
  const client=api.terminal!;
  const output=useRef<HTMLDivElement>(null);
  const active=useRef<string>(undefined);
  const dispose=useRef<()=>void>(undefined);
  const [name,setName]=useState<Operation>();
  const [exitCode,setExitCode]=useState<number>();
  const [running,setRunning]=useState(false);
  const [error,setError]=useState('');
  useEffect(()=>()=>{const id=active.current;active.current=undefined;
    if(id)void client.close(id).catch(()=>{});
    dispose.current?.();
  },[pane,client]);

  async function run(operation:Operation,spawn:Spawn) {
    if(active.current)return;
    const id=crypto.randomUUID();
    active.current=id;
    dispose.current?.();
    flushSync(()=>{setName(operation);setExitCode(undefined);setRunning(true);setError('');});
    const term=new Terminal({fontSize:12,scrollback:300,cursorBlink:true,theme:{background:'#201f23',foreground:'#eeeaf0'}});
    const fit=new FitAddon();
    term.loadAddon(fit);
    term.open(output.current!);
    fit.fit();
    term.textarea?.setAttribute('aria-label',operation==='nginx-certificate' || operation==='nginx-apply' ? consoleTitle(operation) : '工具安装终端');
    term.focus();
    output.current!.scrollIntoView({block:'nearest'});
    const resize=new ResizeObserver(()=>fit.fit());
    resize.observe(output.current!);
    const input=term.onData(data=>{if(active.current===id)void client.write(id,data).catch(()=>{});});
    const size=term.onResize(({cols,rows})=>{if(active.current===id)void client.resize(id,cols,rows).catch(()=>{});});
    const off=client.onEvent(event=>{
      if(event.id!==id || active.current!==id)return;
      if(event.type==='data'){term.write(event.data);return;}
      active.current=undefined;
      setRunning(false);
      setExitCode(event.code);
      finished(operation,event.code);
    });
    dispose.current=()=>{off();size.dispose();input.dispose();resize.disconnect();term.dispose();};
    try{
      await spawn(id,term.cols,term.rows);
      if(active.current!==id)await client.close(id).catch(()=>{});
    }catch(err){
      if(active.current!==id)return;
      active.current=undefined;setRunning(false);
      setError(String(err).replace(/^Error: Error invoking remote method '[^']+': Error: /,''));
    }
  }
  return {name,running,error,exitCode,
    start:(tool:AgentToolId|'nginx',command:string)=>run(tool,(id,cols,rows)=>client.installAgentTool(pane,id,tool,command,cols,rows)),
    apply:(request:Extract<NginxRequest,{kind:'apply'}>)=>run('nginx-apply',(id,cols,rows)=>client.nginxApplyInTerminal(pane,id,request,cols,rows)),
    certificate:(request:NginxCertificateOperation)=>run('nginx-certificate',(id,cols,rows)=>client.nginxCertificateInTerminal(pane,id,request,cols,rows)),
    console:name && <div className="agent-tool-console"><header><strong>{consoleTitle(name)}</strong>
      {running && <button className="btn btn-ghost btn-sm" onClick={()=>{if(active.current)void client.write(active.current,'\x03').catch(()=>{});}}>中断</button>}</header>
      <div ref={output} className="agent-tool-pty"/></div>};
}
