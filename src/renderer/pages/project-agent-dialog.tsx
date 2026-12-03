import { useCallback, useEffect, useRef, useState } from 'react';
import type { GitFileDiff } from '../../contracts/git';
import type { ProjectAgentClient, ProjectAgentOptions, ProjectAgentPreview, ProjectAgentStatus } from '../../contracts/project-agent';
import type { McpClientSetupInput } from '../../contracts/mcp-client-setup';
import { McpClientSetupDialog } from '../components/mcp-client-setup';
import { Dialog, Notice, Spinner, useToast } from '../components/ui';
import { GitDiffView, type DiffLayoutMode } from './git-diff-view';
import {api} from '../lib/bridge';
import './project-agent-dialog.css';

const messageOf = (reason: unknown) => reason instanceof Error ? reason.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : String(reason);

function PreviewDiff({ preview }: { preview: ProjectAgentPreview }) {
  const [mode, setMode] = useState<DiffLayoutMode>('inline');
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const diff: GitFileDiff = {
    kind: 'text', oldPath: 'AGENTS.md', newPath: 'AGENTS.md',
    oldText: preview.before, newText: preview.after, status: preview.exists ? 'M' : 'A',
    modeChanged: false, oldMode: null, newMode: null,
  };
  return <GitDiffView diff={diff} readOnly mode={mode} onModeChange={setMode} ignoreWhitespace={ignoreWhitespace}
    onIgnoreWhitespaceChange={setIgnoreWhitespace} identicalTextHint="当前项目规则已是最新。" identicalTone="synced" />;
}

export function ProjectAgentDialog({ client, projectId, directory, onClose }: {
  client: ProjectAgentClient; projectId: string; directory: string | null; onClose: () => void;
}) {
  const toast = useToast();
  const [setupOpen,setSetupOpen] = useState(false);
  const setupClient = useCallback((input:McpClientSetupInput)=>client.setupClient(projectId,input),[client,projectId]);
  const [status, setStatus] = useState<ProjectAgentStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [options, setOptions] = useState<ProjectAgentOptions>({ includeDatabase: false });
  const firstPreview = useRef(true);
  const [reload, setReload] = useState(0);
  const [result, setResult] = useState<{ options: ProjectAgentOptions; preview: ProjectAgentPreview }>();
  const [previewError, setPreviewError] = useState('');
  const preview = result?.options === options ? result.preview : undefined;
  useEffect(() => {
    let generation = 0;
    const refresh = () => {
      const current = ++generation;
      void client.status(projectId).then(value => { if (current === generation) {
        setStatus(value);
        if (!directory && firstPreview.current) {
          firstPreview.current = false;
          setOptions(value.savedServices ?? {includeDatabase:false, manageApis:value.manageApis});
        }
      } },
        reason => { if (current === generation) { setStatus(undefined); setError(messageOf(reason)); } });
    };
    refresh();
    const unsubscribe = api.database?.onAccessChanged(refresh);
    return () => { generation++; unsubscribe?.(); };
  }, [client, projectId, directory, reload]);
  useEffect(() => api.projectGroups?.subscribe(() => setReload(value => value + 1)), []);
  useEffect(() => {
    let live = true;
    setResult(undefined);
    setPreviewError('');
    if (!directory || options.connectionIds?.length === 0) return;
    client.preview(projectId, options).then(value => {
      if (!live) return;
      if (firstPreview.current) {
        firstPreview.current = false;
        if (value.savedOptions) {
          setOptions(value.savedOptions);
          return;
        }
      }
      setResult({ options, preview: value });
    },
      reason => { if (live) setPreviewError(messageOf(reason)); });
    return () => { live = false; };
  }, [client, projectId, directory, options, reload]);

  async function run(action: () => Promise<void>) {
    setBusy(true); setError('');
    try { await action(); }
    catch (reason) { setError(messageOf(reason)); }
    finally { setBusy(false); }
  }

  function selectServices(next: ProjectAgentOptions) {
    firstPreview.current = false;
    setError('');
    setOptions(next);
  }
  const anyService = options.documents !== false || options.manageApis !== false || options.includeDatabase;
  const saved = status?.savedServices;
  const sameServices = saved && (saved.documents !== false) === (options.documents !== false)
    && (saved.manageApis !== false) === (options.manageApis !== false) && saved.includeDatabase === options.includeDatabase
    && [...(saved.connectionIds ?? [])].sort().join() === [...(options.connectionIds ?? [])].sort().join();

  function confirm() {
    if ((directory && !preview) || !status || busy) return;
    void run(async () => {
      try { await client.apply(projectId, options, preview?.hash ?? null); }
      catch (reason) { setResult(undefined); setReload(value => value + 1); throw reason; }
      const toolsChanged = status.enabled && ((options.documents !== false) !== (saved?.documents ?? true)
        || (options.manageApis !== false) !== status.manageApis || options.includeDatabase !== (saved?.includeDatabase ?? false));
      toast('success', !anyService ? '已关闭项目 MCP 服务' : toolsChanged
        ? '已应用项目 MCP 服务。若会话仍显示旧工具，请重新连接 rei-project。' : '已应用项目 MCP 服务');
      onClose();
    });
  }
  const close = () => { if (!busy) onClose(); };
  if (setupOpen) return <McpClientSetupDialog scope="共享项目 MCP" setup={setupClient} close={()=>setSetupOpen(false)}/>;
  return <Dialog wide title={directory ? "注入项目 Agent" : "项目 Agent"} description={preview?.filePath ?? directory ?? "绑定可用的项目目录后，即可预览并写入 AGENTS.md。"}
    onClose={close} footer={<>
      <button type="button" className="btn btn-secondary" data-close disabled={busy} onClick={close}>取消</button>
      <button type="button" className="btn btn-primary" disabled={busy || !status || (!!directory && !preview) || options.connectionIds?.length === 0 || (preview?.before === preview?.after && sameServices && status.enabled === anyService)}
        onClick={confirm}>{directory ? '确认写入' : '保存设置'}</button>
    </>}>
    <div className={directory ? "project-agent-body is-bound" : "project-agent-body"}>
      <div className="project-agent-settings">
        <fieldset className="project-agent-connections" disabled={busy || !status}>
          <legend className="field-label">MCP 服务</legend>
          <div className="project-agent-choices">
            <label><input type="checkbox" checked={options.documents !== false}
              onChange={e => selectServices({...options, documents:e.target.checked})}/>文档</label>
            <label><input type="checkbox" checked={options.manageApis !== false}
              onChange={e => selectServices({...options, manageApis:e.target.checked})}/>接口</label>
            <label><input type="checkbox" checked={options.includeDatabase} onChange={e => {
              const available = status?.connections ?? [];
              const ids = available.length === 1 ? [available[0]!.id] : [];
              selectServices({...options, includeDatabase:e.target.checked, connectionIds:e.target.checked && available.length ? ids : undefined});
            }}/>数据库</label>
          </div>
        </fieldset>
        {status?.enabled && <div className="project-agent-mcp">
          <span className="field-label">项目访问</span>
          <div className="field-row">
            {directory && <button type="button" className="btn btn-sm btn-secondary" disabled={busy} onClick={()=>setSetupOpen(true)}>连接 AI 客户端</button>}
            <button type="button" className="btn btn-sm btn-secondary" disabled={busy}
              onClick={() => void run(async () => { await client.copyConfig(projectId); toast('success', '已复制项目 MCP 配置'); })}>复制单项目配置</button>
            <button type="button" className="btn btn-sm btn-secondary" disabled={busy || !status}
              onClick={() => void run(async () => {
                setStatus(await client.disable(projectId));
              })}>停用</button>
          </div>
        </div>}
      </div>
      {(options.documents !== false || options.manageApis !== false) && Boolean(status?.sharedSources.length) && <div className="project-agent-shared">
        <span className="field-label">可只读的共享接口</span>
        {status?.sharedSources.map(source => <span key={source.projectId}>{source.name} · {source.folders?.join('、') || (source.folders ? '暂无有效目录' : '全部接口')}</span>)}
      </div>}
      {options.includeDatabase && status && <fieldset className="project-agent-connections" disabled={busy}>
        <legend className="field-label">本项目数据库连接</legend>
        <small>已允许 AI 按账号范围读取的连接会自动签发 15 分钟只读授权。</small>
        <div className="project-agent-choices">
          {status.connections.map(connection => {
            const selected = options.connectionIds ?? [];
            const checked = selected.includes(connection.id);
            return <label key={connection.id}>
              <input type="checkbox" checked={checked} onChange={() => {
                setError('');
                setOptions({...options, includeDatabase:true, connectionIds:checked
                  ? selected.filter(id => id !== connection.id) : [...selected, connection.id]});
              }}/>
              <span>{connection.name}</span><small>{connection.database}</small>
              {status.connections.some(other => other.id !== connection.id && other.name === connection.name && other.database === connection.database)
                && <small>{connection.id}</small>}
            </label>;
          })}
          {options.connectionIds?.filter(id => !status.connections.some(c => c.id === id)).map(id =>
            <label key={id}><input type="checkbox" checked onChange={() => setOptions({...options, includeDatabase:true,
              connectionIds:options.connectionIds?.filter(selected => selected !== id)})}/><span>已失效的连接</span><small>{id}</small></label>)}
          <label>
            <input type="checkbox" checked={options.connectionIds === undefined}
              onChange={e => { setError(''); setOptions({...options, includeDatabase:true, connectionIds:e.target.checked ? undefined : []}); }}/>
            <span>按项目实时查找</span>
          </label>
        </div>
      </fieldset>}
      {(error || previewError) && <Notice tone="error" actions={<button type="button" className="btn btn-secondary btn-sm" disabled={busy}
        onClick={() => { setError(''); setResult(undefined); setReload(value => value + 1); }}>刷新差异</button>}>{error || previewError}</Notice>}
      {options.connectionIds?.length === 0 ? <p className="muted">选择要写入的连接，或选择按项目实时查找。</p>
        : preview ? <PreviewDiff preview={preview} /> : directory && !previewError && <div className="field-row muted" role="status"><Spinner />正在读取 AGENTS.md…</div>}
    </div>
  </Dialog>;
}
