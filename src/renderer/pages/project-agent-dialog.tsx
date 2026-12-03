import { useEffect, useState } from 'react';
import type { GitFileDiff } from '../../contracts/git';
import type { ProjectAgentClient, ProjectAgentOptions, ProjectAgentPreview, ProjectAgentStatus } from '../../contracts/project-agent';
import { Dialog, Notice, Spinner, useToast } from '../components/ui';
import { GitDiffView, type DiffLayoutMode } from './git-diff-view';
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
  const [status, setStatus] = useState<ProjectAgentStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [options, setOptions] = useState<ProjectAgentOptions>({ includeDatabase: false });
  const [reload, setReload] = useState(0);
  const [result, setResult] = useState<{ options: ProjectAgentOptions; preview: ProjectAgentPreview }>();
  const [previewError, setPreviewError] = useState('');
  const preview = result?.options === options ? result.preview : undefined;
  useEffect(() => {
    let live = true;
    client.status(projectId).then(value => { if (live) setStatus(value); }, reason => { if (live) setError(messageOf(reason)); });
    return () => { live = false; };
  }, [client, projectId, reload]);
  useEffect(() => {
    let live = true;
    setResult(undefined);
    setPreviewError('');
    if (!directory) return;
    client.preview(projectId, options).then(value => { if (live) setResult({ options, preview: value }); },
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
  return <Dialog wide title={directory ? "注入项目 Agent" : "项目 Agent"} description={preview?.filePath ?? directory ?? "绑定可用的项目目录后，即可预览并写入 AGENTS.md。"}
    onClose={close} footer={<>
      <button type="button" className="btn btn-secondary" data-close disabled={busy} onClick={close}>取消</button>
      <button type="button" className="btn btn-primary" disabled={busy || !preview || preview.before === preview.after}
        onClick={confirm}>确认写入</button>
    </>}>
    <div className="project-agent-body">
      <div className="project-agent-settings">
        <div className="project-agent-scope">
          <label className="field-label" htmlFor="agent-rules-scope">注入内容</label>
          <select id="agent-rules-scope" className="select" value={options.includeDatabase ? 'database' : 'project'}
            disabled={busy || !directory} onChange={e => {
              const includeDatabase = e.target.value === 'database';
              setError('');
              setOptions({ includeDatabase, ...(includeDatabase && status?.connections.length === 1 && { connectionId: status.connections[0]!.id }) });
            }}>
            <option value="project">项目文档与接口管理</option>
            <option value="database">项目文档、接口与数据库连接</option>
          </select>
        </div>
        {options.includeDatabase && <div className="project-agent-scope">
          <label className="field-label" htmlFor="agent-db-connection">本项目数据库连接</label>
          <select id="agent-db-connection" className="select" value={options.connectionId ?? ''} disabled={busy || !status}
            onChange={e => { setError(''); setOptions({ includeDatabase: true, connectionId: e.target.value || undefined }); }}>
            <option value="">按当前项目查找</option>
            {status?.connections.map(connection => <option key={connection.id} value={connection.id}>{connection.name}</option>)}
          </select>
        </div>}
        <div className="project-agent-mcp">
          <span className="field-label">项目 MCP</span>
          <div className="field-row">
            {status?.enabled && <button type="button" className="btn btn-sm btn-secondary" disabled={busy}
              onClick={() => void run(async () => { await client.copyConfig(projectId); toast('success', '已复制项目 MCP 配置'); })}>复制 MCP 配置</button>}
            <button type="button" className="btn btn-sm btn-secondary" disabled={busy || !status}
              onClick={() => void run(async () => {
                setStatus(await (status?.enabled ? client.disable(projectId) : client.enable(projectId)));
              })}>{status?.enabled ? '停用' : '启用项目 MCP'}</button>
          </div>
        </div>
      </div>
      {(error || previewError) && <Notice tone="error" actions={<button type="button" className="btn btn-secondary btn-sm" disabled={busy}
        onClick={() => { setError(''); setResult(undefined); setReload(value => value + 1); }}>刷新差异</button>}>{error || previewError}</Notice>}
      {preview ? <PreviewDiff preview={preview} /> : directory && !previewError && <div className="field-row muted" role="status"><Spinner />正在读取 AGENTS.md…</div>}
    </div>
  </Dialog>;
}
