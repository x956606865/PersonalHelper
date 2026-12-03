import { useCallback, useEffect, useRef, useState } from 'react';
import type { GitFileDiff } from '../../contracts/git';
import type { ProjectAgentClient, ProjectAgentOptions, ProjectAgentPreview, ProjectAgentStatus } from '../../contracts/project-agent';
import type { McpClientSetupInput } from '../../contracts/mcp-client-setup';
import { McpClientSetupDialog } from '../components/mcp-client-setup';
import { Dialog, Notice, Spinner, useToast } from '../components/ui';
import { GitDiffView, type DiffLayoutMode } from './git-diff-view';
import { ProjectAgentCredentialScope } from './project-agent-credential-scope';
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
      void client.status(projectId).then(value => { if (current === generation) setStatus(value); },
        reason => { if (current === generation) { setStatus(undefined); setError(messageOf(reason)); } });
    };
    refresh();
    const unsubscribe = api.database?.onAccessChanged(refresh);
    return () => { generation++; unsubscribe?.(); };
  }, [client, projectId, reload]);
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
        if (value.savedDatabaseOptions) {
          setOptions(value.savedDatabaseOptions);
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

  function confirm() {
    if (!preview || busy) return;
    void run(async () => {
      try { await client.apply(projectId, options, preview.hash); }
      catch (reason) { setResult(undefined); setReload(value => value + 1); throw reason; }
      toast('success', '已更新项目 AGENTS.md');
      onClose();
    });
  }
  const close = () => { if (!busy) onClose(); };
  if (setupOpen) return <McpClientSetupDialog scope="项目 MCP" setup={setupClient} close={()=>setSetupOpen(false)}/>;
  return <Dialog wide title={directory ? "注入项目 Agent" : "项目 Agent"} description={preview?.filePath ?? directory ?? "绑定可用的项目目录后，即可预览并写入 AGENTS.md。"}
    onClose={close} footer={<>
      <button type="button" className="btn btn-secondary" data-close disabled={busy} onClick={close}>取消</button>
      <button type="button" className="btn btn-primary" disabled={busy || !preview || (preview.before === preview.after && status?.manageApis === (options.manageApis !== false))}
        onClick={confirm}>确认写入</button>
    </>}>
    <div className={directory ? "project-agent-body is-bound" : "project-agent-body"}>
      <div className="project-agent-settings">
        <div className="project-agent-scope">
          <label className="field-label" htmlFor="agent-rules-scope">注入内容</label>
          <select id="agent-rules-scope" className="select" value={options.includeDatabase ? 'database' : options.manageApis === false ? 'documents' : 'project'}
            disabled={busy || !directory || !status} onChange={e => {
              firstPreview.current = false;
              const includeDatabase = e.target.value === 'database';
              setError('');
              const available = status?.connections ?? [];
              const ids = available.length === 1 ? [available[0]!.id] : [];
              setOptions({ includeDatabase, ...(e.target.value === 'documents' && {manageApis:false}), ...(includeDatabase && available.length > 0 && { connectionIds: ids }) });
            }}>
            <option value="documents">本项目文档</option>
            <option value="project">项目文档与接口管理</option>
            <option value="database">项目文档、接口与数据库连接</option>
          </select>
        </div>
        <div className="project-agent-mcp">
          <span className="field-label">项目 MCP</span>
          <div className="field-row">
            {status?.enabled && <button type="button" className="btn btn-sm btn-secondary" disabled={busy} onClick={()=>setSetupOpen(true)}>连接 AI 客户端</button>}
            {status?.enabled && <button type="button" className="btn btn-sm btn-secondary" disabled={busy}
              onClick={() => void run(async () => { await client.copyConfig(projectId); toast('success', '已复制项目 MCP 配置'); })}>复制 MCP 配置</button>}
            <button type="button" className="btn btn-sm btn-secondary" disabled={busy || !status}
              onClick={() => void run(async () => {
                setStatus(await (status?.enabled ? client.disable(projectId) : client.enable(projectId)));
              })}>{status?.enabled ? '停用' : '启用项目 MCP'}</button>
          </div>
        </div>
      </div>
      {Boolean(status?.sharedSources.length) && <div className="project-agent-shared">
        <span className="field-label">可只读的共享接口</span>
        {status?.sharedSources.map(source => <span key={source.projectId}>{source.name} · {source.folders?.join('、') || (source.folders ? '暂无有效目录' : '全部接口')}</span>)}
      </div>}
      {options.includeDatabase && status && <fieldset className="project-agent-connections" disabled={busy}>
        <legend className="field-label">本项目数据库连接</legend>
        <div className="project-agent-choices">
          {status.connections.map(connection => {
            const selected = options.connectionIds ?? [];
            const checked = selected.includes(connection.id);
            return <label key={connection.id}>
              <input type="checkbox" checked={checked} onChange={() => {
                setError('');
                setOptions({includeDatabase:true, connectionIds:checked
                  ? selected.filter(id => id !== connection.id) : [...selected, connection.id]});
              }}/>
              <span>{connection.name}</span><small>{connection.database}</small>
              {status.connections.some(other => other.id !== connection.id && other.name === connection.name && other.database === connection.database)
                && <small>{connection.id}</small>}
            </label>;
          })}
          {options.connectionIds?.filter(id => !status.connections.some(c => c.id === id)).map(id =>
            <label key={id}><input type="checkbox" checked onChange={() => setOptions({includeDatabase:true,
              connectionIds:options.connectionIds?.filter(selected => selected !== id)})}/><span>已失效的连接</span><small>{id}</small></label>)}
          <label>
            <input type="checkbox" checked={options.connectionIds === undefined}
              onChange={e => { setError(''); setOptions({includeDatabase:true, connectionIds:e.target.checked ? undefined : []}); }}/>
            <span>按项目实时查找</span>
          </label>
        </div>
      </fieldset>}
      {options.includeDatabase && status && <ProjectAgentCredentialScope directory={status} selectedIds={options.connectionIds}/>}
      {(error || previewError) && <Notice tone="error" actions={<button type="button" className="btn btn-secondary btn-sm" disabled={busy}
        onClick={() => { setError(''); setResult(undefined); setReload(value => value + 1); }}>刷新差异</button>}>{error || previewError}</Notice>}
      {options.connectionIds?.length === 0 ? <p className="muted">选择要写入的连接，或选择按项目实时查找。</p>
        : preview ? <PreviewDiff preview={preview} /> : directory && !previewError && <div className="field-row muted" role="status"><Spinner />正在读取 AGENTS.md…</div>}
    </div>
  </Dialog>;
}
