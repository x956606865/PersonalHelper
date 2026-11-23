import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import type { AgentToolId, AgentToolStatus } from '../../contracts/terminal';
import {environmentToolIds} from '../../contracts/terminal';
import { Dialog } from '../components/ui';
import { Icon } from '../components/icon';
import { api } from '../lib/bridge';

const descriptions:Record<AgentToolId,[string,string]> = {
  pm2:['PM2','管理 Node.js 后台进程。'],
  nvm:['nvm','安装并切换 Node.js 版本。'],
  uv:['uv','管理 Python 版本、依赖和虚拟环境。'],
  rg:['ripgrep','搜索项目文本，定位文件和行号。'],
  git:['Git','查看仓库状态、提交记录和差异。'],
  jq:['jq','从 JSON 配置和锁文件提取指定字段。'],
  lsof:['lsof','查看指定 TCP 端口的监听进程和 PID。'],
  yq:['yq','读取 YAML 配置中的字段和数组项。'],
  shellcheck:['ShellCheck','检查 sh 和 Bash 脚本，定位问题行。'],
  'ast-grep':['ast-grep','按代码结构查找调用和表达式。'],
  fd:['fd','按名称查找项目中的文件和目录。'],
};
function displayVersion(tool:AgentToolStatus) {
  if (tool.id==='yq' && tool.version?.includes('mikefarah')) return tool.version.split(' ').at(-1)+' · Go';
  return tool.version;
}
const primary=new Set<AgentToolId>(['rg','git','jq','lsof']);

export function AgentToolsDrawer({pane,host,cwd,environmentOpen,close}:{pane:string;host?:string;cwd?:string;environmentOpen?:boolean;close:()=>void}) {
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
      const result=await client.agentTools(pane,cwd);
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
    term.loadAddon(fit); term.open(output.current!); fit.fit(); term.textarea?.setAttribute('aria-label','工具安装终端'); term.focus(); output.current!.scrollIntoView({block:'nearest'});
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
  const recommended=tools.filter(tool=>!primary.has(tool.id) && tool.recommended);
  const more=tools.filter(tool=>!primary.has(tool.id) && !tool.recommended && !environmentToolIds.some(id=>id===tool.id));
  const row=(tool:AgentToolStatus)=><section className="agent-tool-row" key={tool.id} aria-label={tool.id}>
        <header><strong>{descriptions[tool.id][0]}</strong>{tool.id==='rg' && <code>rg</code>}
          <span className="agent-tool-status" data-ready={Boolean(tool.location)}>{tool.location?'已安装':'未安装'}</span></header>
        <p>{tool.id==='git' && host?'可在缺少 rg 时搜索项目。':descriptions[tool.id][1]}</p>
        {tool.location ? <div className="agent-tool-detail"><span>{displayVersion(tool)}</span><code>{tool.location}</code></div> : <>
          {!host && tool.id==='rg' && <small>Agent 搜索可使用工作台内置版本。</small>}
          {tool.command ? <div className="agent-tool-install"><code>{tool.command}</code>
            <button className="btn btn-secondary btn-sm" disabled={running || checking} onClick={()=>void start(tool)}>
              <Icon name="download" size={14}/>{running && install?.name===tool.id?'安装中':'安装'}</button></div> : <small>{tool.reason}</small>}
        </>}
      </section>;
  return <Dialog title="Agent 工具" closeLabel={running ? undefined : '关闭'} onClose={close}
    headerAction={running && <button className="dialog-close btn btn-ghost btn-sm" onClick={close}>停止并关闭</button>}
    onDismiss={()=>{if (!running) close();}}>
    <div className="agent-tools-drawer">
      <div className="agent-tools-environment"><Icon name={host?'server':'terminal'}/><strong>{host || '我的 Mac'}</strong>
        <button className="terminal-icon" title="重新检测" aria-label="重新检测" disabled={checking || running}
          onClick={()=>void refresh()}><Icon name="refresh" size={14}/></button></div>
      {checking && !tools.length && <p role="status">正在检测工具…</p>}
      {tools.length>0 && <details className="agent-tool-more" open={environmentOpen}><summary>运行环境</summary>{tools.filter(tool=>environmentToolIds.some(id=>id===tool.id)).map(row)}</details>}
      {tools.filter(tool=>primary.has(tool.id)).map(row)}
      {recommended.length>0 && <div className="agent-tool-group"><h3>项目推荐</h3>{recommended.map(row)}</div>}
      {more.length>0 && <details className="agent-tool-more"><summary>更多工具 <span>{more.length}</span></summary>{more.map(row)}</details>}
      {error && <p className="agent-tool-error" role="alert">{error}</p>}
      {install && <div className="agent-tool-console"><header><strong>{install.name} 安装终端</strong>
        {running && <button className="btn btn-ghost btn-sm" onClick={()=>{if(active.current) void client.write(active.current,'\x03').catch(()=>{});}}>中断</button>}</header>
        <div ref={output} className="agent-tool-pty"/></div>}
    </div>
  </Dialog>;
}
