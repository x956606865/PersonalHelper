import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import type { AgentToolStatus } from '../../contracts/terminal';
import { Dialog } from '../components/ui';
import { Icon } from '../components/icon';
import { api } from '../lib/bridge';

export function AgentToolsDrawer({pane,host,close}:{pane:string;host?:string;close:()=>void}) {
  const client=api.terminal!;
  const [tools,setTools]=useState<AgentToolStatus[]>([]);
  const [checking,setChecking]=useState(true);
  const [error,setError]=useState('');
  const [install,setInstall]=useState<{name:string;running:boolean}>();
  const output=useRef<HTMLDivElement>(null);
  const active=useRef<string>(undefined);
  const disposeOutput=useRef<()=>void>(undefined);
  const mounted=useRef(false);
  async function refresh() {
    setChecking(true); setError('');
    try {
      const result=await client.agentTools(pane);
      if (mounted.current) setTools(result);
      return result;
    } catch (err) {
      if (mounted.current) setError(String(err));
    } finally {
      if (mounted.current) setChecking(false);
    }
  }
  useEffect(()=>{
    mounted.current=true;
    void refresh();
    return ()=>{
      mounted.current=false;
      if (active.current) void client.close(active.current).catch(()=>{});
      disposeOutput.current?.();
    };
  },[pane]);

  async function start(item:AgentToolStatus) {
    if (!item.command || active.current) return;
    const id=crypto.randomUUID();
    active.current=id;
    disposeOutput.current?.();
    flushSync(()=>{setError('');setInstall({name:item.id,running:true});});
    const term=new Terminal({fontSize:12,scrollback:300,cursorBlink:true,theme:{background:'#201f23',foreground:'#eeeaf0'}});
    const fit=new FitAddon();
    term.loadAddon(fit); term.open(output.current!); fit.fit(); term.textarea?.setAttribute('aria-label','工具安装终端'); term.focus();
    const resize=new ResizeObserver(()=>fit.fit());
    resize.observe(output.current!);
    const input=term.onData(data=>{if(active.current===id) void client.write(id,data).catch(()=>{});});
    const size=term.onResize(({cols,rows})=>{if(active.current===id) void client.resize(id,cols,rows).catch(()=>{});});
    const off=client.onEvent(event=>{
      if (event.id!==id) return;
      if (event.type==='data') {term.write(event.data);return;}
      active.current=undefined;
      setInstall({name:item.id,running:false});
      void refresh().then(result=>{
        if (!mounted.current || !result) return;
        if (event.code!==0) setError('安装已结束，退出码 '+event.code+'。');
        else if (!result.find(tool=>tool.id===item.id)?.location) setError('安装程序已退出，当前环境仍未检测到 '+item.id+'。');
      });
    });
    disposeOutput.current=()=>{off();size.dispose();input.dispose();resize.disconnect();term.dispose();};
    try {
      await client.installAgentTool(pane,id,item.id,item.command,term.cols,term.rows);
      if (!mounted.current) await client.close(id).catch(()=>{});
    } catch (err) {
      if (!mounted.current) return;
      active.current=undefined;
      setInstall({name:item.id,running:false});setError(String(err));
    }
  }
  const running=Boolean(install?.running);
  return <Dialog title="Agent 工具" closeLabel={running ? undefined : '关闭'} onClose={close}
    headerAction={running && <button className="dialog-close btn btn-ghost btn-sm" onClick={close}>停止并关闭</button>}
    onDismiss={()=>{if (!running) close();}}>
    <div className="agent-tools-drawer">
      <div className="agent-tools-environment"><Icon name={host?'server':'terminal'}/><strong>{host || '我的 Mac'}</strong>
        <button className="terminal-icon" title="重新检测" aria-label="重新检测" disabled={checking || running}
          onClick={()=>void refresh()}><Icon name="refresh" size={14}/></button></div>
      {checking && !tools.length && <p role="status">正在检测工具…</p>}
      {tools.map(tool=><section className="agent-tool-row" key={tool.id} aria-label={tool.id}>
        <header><strong>{tool.id==='rg'?'ripgrep':'Git'}</strong>{tool.id==='rg' && <code>rg</code>}
          <span className="agent-tool-status" data-ready={Boolean(tool.location)}>{tool.location?'已安装':'未安装'}</span></header>
        <p>{tool.id==='rg'?'按关键词搜索项目，定位文件和行号。':host?'未安装 rg 时，Agent 使用 Git 搜索项目。':'查看仓库状态、提交记录和差异。'}</p>
        {tool.location ? <div className="agent-tool-detail"><span>{tool.version}</span><code>{tool.location}</code></div> : <>
          {!host && tool.id==='rg' && <small>Agent 搜索可使用工作台内置版本。</small>}
          {tool.command ? <div className="agent-tool-install"><code>{tool.command}</code>
            <button className="btn btn-secondary btn-sm" disabled={running || checking} onClick={()=>void start(tool)}>
              <Icon name="download" size={14}/>{running && install?.name===tool.id?'安装中':'安装'}</button></div> : <small>{tool.reason}</small>}
        </>}
      </section>)}
      {error && <p className="agent-tool-error" role="alert">{error}</p>}
      {install && <div className="agent-tool-console"><header><strong>{install.name} 安装终端</strong>
        {running && <button className="btn btn-ghost btn-sm" onClick={()=>{if(active.current) void client.write(active.current,'\x03').catch(()=>{});}}>中断</button>}</header>
        <div ref={output} className="agent-tool-pty"/></div>}
    </div>
  </Dialog>;
}
