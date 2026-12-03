import { useEffect, useState, type ReactNode } from 'react';
import type { ProjectDirectory } from '../../contracts/organization';
import { newTaskId } from '../../contracts/result';
import { api, errorText } from '../lib/bridge';
import { useLive } from '../lib/live';
import { ProjectAgentDialog } from './project-agent-dialog';
import { Icon } from '../components/icon';
import { Dialog, Spinner, useAction, useToast } from '../components/ui';

export type ChosenDirectory = { selectionId: string; displayPath: string };
export const directoryName = (displayPath: string) => displayPath.split('/').filter(Boolean).at(-1) ?? displayPath;

/** The directory row of the create-project dialog; the token is applied after the project exists. */
export function DirectoryPicker({ value, onChange, optional }: { value?: ChosenDirectory; onChange: (value?: ChosenDirectory) => void; optional: boolean }) {
  const { run, pending } = useAction();
  // Other categories start collapsed (PROJECT-R31) but stay open once a directory is chosen.
  const [open, setOpen] = useState(!optional);
  const choose = async () => {
    const r = await run('choose', () => api.projectDirectory.choose());
    if (r && !r.canceled && r.selectionId && r.displayPath) onChange({ selectionId: r.selectionId, displayPath: r.displayPath });
  };
  if (!open && !value) return <div><button type="button" className="btn btn-xs btn-ghost subtle" onClick={() => setOpen(true)}>
    <Icon name="folder" size={12} />添加项目目录（可选）</button></div>;
  return <div className="field">
    <span className="field-label">项目目录{optional && <span className="caption muted">（可选）</span>}</span>
    <div className="field-row">
      <span className="mono ellipsis grow" style={{ fontSize: 13, minWidth: 0 }} title={value?.displayPath}>{value?.displayPath ?? <span className="muted">还没有选择</span>}</span>
      {value && <button type="button" className="btn btn-sm btn-ghost" onClick={() => onChange(undefined)}>不设置</button>}
      <button type="button" className="btn btn-sm btn-secondary" disabled={pending.choose} onClick={() => void choose()}>
        {pending.choose ? <Spinner /> : <Icon name="folder" size={14} />}{value ? '更换' : '选择目录'}</button>
    </div>
    <span className="caption muted">之后选择 env 文件、服务目录和 Git 仓库时会从这里打开。目录在 Git 仓库里时会自动登记这个仓库。</span>
  </div>;
}

/**
 * Applies a chosen directory to a just-created project, then registers its repository (PROJECT-R33).
 * The project already exists, so every failure here is reported and nothing is retried.
 */
export async function applyNewProjectDirectory(projectId: string, chosen: ChosenDirectory, toast: ReturnType<typeof useToast>): Promise<void> {
  const saved = await api.projectDirectory.set({ id: projectId, expectedRevision: 1, selectionId: chosen.selectionId });
  if (!saved.ok) { toast('error', `项目已创建，但项目目录没有保存：${errorText(saved.error)}。可以在项目页重新设置。`); return; }
  const repo = await api.git.registerProjectDirectory({ id: newTaskId(), projectId });
  if (repo.ok) { toast('success', `已登记 Git 仓库 ${repo.value.name}`); return; }
  if (repo.error.code === 'GIT_NOT_A_REPOSITORY') return;
  toast(repo.error.code === 'GIT_REPOSITORY_EXISTS' ? 'info' : 'error', repo.error.code === 'GIT_REPOSITORY_EXISTS'
    ? '目录所在的 Git 仓库已经登记在其他项目里，没有重复登记。' : `Git 仓库没有登记：${errorText(repo.error)}`);
}

/** Home directory line under the project title: set, change, clear, and the missing state (PROJECT-R34). */
export function ProjectDirectoryBar({ projectId, revision, children, agentLabel }: { projectId: string; revision: number; agentLabel?: string; children?: (directory: ProjectDirectory) => ReactNode }) {
  const { run, pending } = useAction();
  const [clearing, setClearing] = useState(false);
  const [injecting, setInjecting] = useState(false);
  const dir = useLive(() => api.projectDirectory.get({ id: projectId }),
    [(l) => api.projects.subscribe((e) => { if (e.projectId === projectId) l(); })], [projectId]);
  // A directory moved in Finder produces no event, so it is re-checked when the window comes back.
  useEffect(() => {
    const onFocus = () => dir.reload();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [projectId]);
  const d = dir.data;
  const choose = async () => {
    const r = await run('choose', () => api.projectDirectory.choose({ projectId }));
    if (!r || r.canceled || !r.selectionId) return;
    await run('set', () => api.projectDirectory.set({ id: projectId, expectedRevision: revision, selectionId: r.selectionId! }),
      { success: '项目目录已更新', onFail: dir.reload });
  };
  if (!d) return null;
  const busy = pending.choose || pending.set;
  return <>
    {children?.(d)}
    <div className="project-dir">
      <Icon name="folder" size={14} />
      {d.directory ? <span className={`mono ellipsis${d.state === 'missing' ? ' strike' : ''}`} title={d.directory} data-selectable>{d.directory}</span>
        : <span className="muted">没有设置项目目录</span>}
      {d.state === 'missing' && <span className="badge badge-warning" title="可能被移动或删除了；选择文件时会从默认位置打开">目录不存在</span>}
      <button type="button" className="btn btn-xs btn-ghost subtle" disabled={busy} onClick={() => void choose()}>
        {busy && <Spinner />}{d.state === 'missing' ? '重新选择' : d.directory ? '更换' : '设置目录'}</button>
      {d.directory && <button type="button" className="btn btn-xs btn-ghost subtle" onClick={() => setClearing(true)}>清除</button>}
      {api.projectAgent && <button type="button" className="btn btn-xs btn-secondary project-agent-open"
        disabled={busy} title={d.state === 'ok' ? '预览项目 AGENTS.md 的修改' : '管理项目 MCP 连接'}
        onClick={() => setInjecting(true)}>{agentLabel ?? (d.state === 'ok' ? '注入项目 Agent' : '项目 Agent')}</button>}
    </div>
    {injecting && api.projectAgent && <ProjectAgentDialog key={projectId}
      client={api.projectAgent} projectId={projectId} directory={d.state === 'ok' ? d.directory : null} onClose={() => setInjecting(false)} />}
    {clearing && <Dialog title="清除项目目录？" description="只是不再记录这个目录，磁盘上的文件、已登记的 Git 仓库和 env 目标都不受影响。"
      onClose={() => setClearing(false)} footer={<>
        <button type="button" className="btn btn-sm btn-ghost" data-close onClick={() => setClearing(false)}>取消</button>
        <button type="button" className="btn btn-sm btn-strong" disabled={pending.clear} onClick={async () => {
          const ok = await run('clear', () => api.projectDirectory.set({ id: projectId, expectedRevision: revision, selectionId: null }),
            { success: '已清除项目目录', onFail: dir.reload });
          if (ok) setClearing(false);
        }}>{pending.clear && <Spinner />}清除</button>
      </>} />}
  </>;
}
