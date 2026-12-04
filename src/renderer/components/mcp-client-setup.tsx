import { useEffect, useState } from 'react';
import { mcpClients, mcpClientLabels as names, type McpClientName, type McpClientSetupInput, type McpClientSetupPreview } from '../../contracts/mcp-client-setup';
import { Dialog, Notice, Spinner } from './ui';
import './mcp-client-setup.css';

const messageOf = (error:unknown) => error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : String(error);

export function McpClientSetupDialog({scope, setup, close, projects}:{
  scope:string;
  projects?:readonly {id:string; name:string}[];
  setup:(input:McpClientSetupInput,projectId?:string)=>Promise<McpClientSetupPreview>;
  close:()=>void;
}) {
  const [client,setClient] = useState<McpClientName>('codex');
  const [projectId,setProjectId]=useState('');
  const target=projectId || (projects?.length===1 ? projects[0]!.id : '');
  const needsProject=projects!==undefined;
  const [preview,setPreview] = useState<McpClientSetupPreview>();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [refresh,setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    setPreview(undefined); setError('');
    if(needsProject && !target)return;
    setup({client,action:'inspect'},target).then(value=>{if(active)setPreview(value);},
      reason=>{if(active)setError(messageOf(reason));});
    return () => { active=false; };
  },[client,setup,refresh,target,needsProject]);
  async function install() {
    if (!preview || busy) return;
    setBusy(true); setError('');
    try { setPreview(await setup({client,action:'install',revision:preview.revision},target)); }
    catch (reason) { setError(messageOf(reason)); setPreview(undefined); }
    finally { setBusy(false); }
  }
  const configured = preview?.status === 'configured';
  const globalAntigravity = preview?.shared && client==='antigravity';
  const dismiss = () => { if (!busy) close(); };
  return <Dialog title="连接 AI 客户端" description={scope} onClose={dismiss} footer={<>
    <button type="button" data-close className="btn btn-secondary" disabled={busy} onClick={dismiss}>{configured?'完成':'返回'}</button>
    {!configured && <button type="button" className="btn btn-primary" disabled={busy || !preview} onClick={()=>void install()}>
      {busy?'正在写入…':globalAntigravity?'授权当前项目':preview?.shared && preview.status==='update'?'迁移到共享连接':preview?.globalServers.length?(preview.shared?'迁移到共享连接':'迁移并接入仓库'):(preview?.status==='update'?'更新 ':'添加到 ') + names[client]}</button>}
  </>}>
    <div className="mcp-client-setup">
      {projects && <label className="field-label">目标仓库<select className="select" value={target} disabled={busy}
        onChange={e=>{setPreview(undefined);setProjectId(e.target.value);}}>
        <option value="">选择项目</option>{projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
      </select></label>}
      <label className="field-label">AI 客户端<select className="select" value={client} disabled={busy} onChange={event=>{
        setPreview(undefined); setClient(event.target.value as McpClientName);
      }}>{mcpClients.map(id=><option key={id} value={id}>{names[id]}</option>)}</select></label>
      {error ? <Notice tone="error" actions={<button type="button" className="btn btn-secondary btn-sm"
        onClick={()=>setRefresh(n=>n+1)}>重新读取</button>}>{error}</Notice>
        : preview ? <><dl><dt>服务</dt><dd>{preview.server}</dd><dt>{preview.shared?'客户端配置':'仓库配置'}</dt><dd>{preview.file}</dd></dl>
        {preview.globalServers.length>0 && <p className="caption">{preview.shared?'将替换旧项目连接':'将从 '+preview.globalFile+' 移除以下全局连接'}：{preview.globalServers.join('、')}。</p>}
        <p role="status"  className="caption">{globalAntigravity
          ? (configured?'当前项目已授权。在 Antigravity 的 MCP Servers 中重新启动 rei-project 即可刷新工具。':'授权后，任意 Antigravity 会话都可按项目 ID 使用本项目已开启的工具。')
          : configured
          ? (preview.shared?'重新打开项目会话即可使用同一个连接。':client==='codex'?'在 Codex 中信任此仓库后，重新打开会话即可使用。':'重新打开此仓库的 '+names[client]+' 会话即可使用。')
          : preview.shared ? '每个客户端只需添加一次。已接入项目的旧连接将迁移到 rei-project。' : preview.status === 'update' ? '将更新本仓库的客户端连接。' : '访问凭据保存在工作台的本机用户目录。'}</p></>
        : needsProject && !target ? null : <span className="field-row muted" role="status"><Spinner/>正在读取配置…</span>}
    </div>
  </Dialog>;
}
