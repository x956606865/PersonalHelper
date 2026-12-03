import { useMemo, useState } from 'react';
import type { Milestone, ProjectOverview } from '../../contracts/milestones';
import type { Project } from '../../contracts/organization';
import type { ContentOwner, ProjectDocumentSummary } from '../../contracts/project-content';
import type { ProjectGroup, WorkspaceTab } from '../../contracts/project-groups';
import { success } from '../../contracts/result';
import { mergeWorkspaceItems } from '../../core/project-workspace';
import type { ResolvedWorkspace } from '../../core/project-workspace';
import { Icon } from '../components/icon';
import { NotesEditor } from '../components/notes';
import { LoadError, Skeleton, useAction, useToast } from '../components/ui';
import { api, errorText } from '../lib/bridge';
import { useLive } from '../lib/live';
import { daysBetween, relativeDay, todayIn } from '../lib/time';
import { ProjectDirectoryBar } from '../pages/project-directory';
import { ProjectLinksSection } from '../pages/project-links';
import { importFiles, MilestoneDialog, ProjectStatus, updatedLabel, useProjectImagePreview } from '../pages/projects';
import { SubprojectTargetSelect } from './workspace-subproject-bar';

export function WorkspaceOverview({
  workspace,
  zone,
  onSelectTab,
  onOpenTerminalAtDirectory,
  onEditGroup, sharingGroups, onEditSharing,
}: {
  workspace: ResolvedWorkspace;
  zone: string;
  onSelectTab: (tab: WorkspaceTab) => void;
  onOpenTerminalAtDirectory?: (project: Project, directory: string) => void;
  onEditGroup?: () => void;
  sharingGroups: readonly ProjectGroup[];
  onEditSharing: (group: ProjectGroup) => void;
}) {
  const today = todayIn(zone);
  const toast = useToast();
  const { run, pending } = useAction();
  const projectIdsKey = workspace.projects.map((p) => p.id).join(',');
  const projectNameById = useMemo(
    () => new Map(workspace.projects.map((p) => [p.id, p.name])),
    [workspace.projects],
  );
  const isGroup = workspace.projects.length > 1;

  const [noteProjectId, setNoteProjectId] = useState(workspace.primaryProject.id);
  const effectiveNoteProject =
    workspace.projects.find((p) => p.id === noteProjectId) ?? workspace.primaryProject;
  const [milestoneTargetId, setMilestoneTargetId] = useState(workspace.primaryProject.id);
  const [addingMilestone, setAddingMilestone] = useState(false);

  const statsState = useLive(
    async () => {
      const results = await Promise.all(
        workspace.projects.map((p) => api.projects.getOverview({ id: p.id })),
      );
      const failed = results.find((r) => !r.ok);
      if (failed && !failed.ok) return failed;
      const totals: ProjectOverview = {
        projectId: workspace.primaryProject.id,
        tasks: { open: 0, completed: 0, total: 0 },
        milestones: { open: 0, achieved: 0, total: 0 },
      };
      for (const r of results) {
        if (!r.ok) continue;
        totals.tasks.open += r.value.tasks.open;
        totals.tasks.completed += r.value.tasks.completed;
        totals.tasks.total += r.value.tasks.total;
        totals.milestones.open += r.value.milestones.open;
        totals.milestones.achieved += r.value.milestones.achieved;
        totals.milestones.total += r.value.milestones.total;
      }
      return success(totals);
    },
    [(l) => api.tasks.subscribe(l), (l) => api.milestones.subscribe(l), (l) => api.projects.subscribe(l)],
    [projectIdsKey],
  );

  const milestonesState = useLive(
    async () => {
      const results = await Promise.all(
        workspace.projects.map(async (p) => {
          const r = await api.milestones.list({ projectId: p.id, limit: 200 });
          return { projectId: p.id, res: r };
        }),
      );
      const failed = results.find((x) => !x.res.ok);
      if (failed && !failed.res.ok) return failed.res;
      const merged: Array<{ projectId: string; item: Milestone }> = [];
      for (const entry of results) {
        if (entry.res.ok) {
          for (const m of entry.res.value.items) merged.push({ projectId: entry.projectId, item: m });
        }
      }
      merged.sort((a, b) => (a.item.targetDate ?? '9999').localeCompare(b.item.targetDate ?? '9999'));
      return success(merged);
    },
    [(l) => api.milestones.subscribe(l)],
    [projectIdsKey],
  );

  const docsState = useLive(
    async () => {
      const results = await Promise.all(
        workspace.projects.map(async (p) => {
          const r = await api.projectContent.listDocuments({ projectId: p.id, limit: 10 });
          return { projectId: p.id, res: r };
        }),
      );
      const failed = results.find((x) => !x.res.ok);
      if (failed && !failed.res.ok) return failed.res;
      const merged = mergeWorkspaceItems<ProjectDocumentSummary>(
        results.map((x) => ({ projectId: x.projectId, entries: x.res.ok ? x.res.value.items : [] })),
      ).slice(0, 8);
      return success(merged);
    },
    [(l) => api.projectContent.subscribe(l)],
    [projectIdsKey],
  );

  const noteState = useLive(
    () => api.projectContent.getNote({ projectId: effectiveNoteProject.id }),
    [(l) => api.projects.subscribe(l)],
    [effectiveNoteProject.id],
  );
  const previewImage = useProjectImagePreview('project', effectiveNoteProject.id);
  const noteOwner: ContentOwner = { kind: 'project', id: effectiveNoteProject.id };

  const totals = statsState.data;
  const milestones = milestonesState.data ?? [];
  const recentDocs = docsState.data ?? [];

  return (
    <main className="ws-page">
      <div className="ws-inner">
        <header className="ws-header">
          <div className="ws-header-main">
            <div className="ws-title-row">
              <h1 className="page-title" data-selectable>
                {workspace.name}
              </h1>
              <span className="badge badge-accent">
                {workspace.kind === 'group' ? `项目组 · ${workspace.projects.length} 个项目` : '单项目工作空间'}
              </span>
            </div>
            {isGroup && (
              <div className="ws-member-bar">
                {workspace.projects.map((p) => (
                  <span
                    key={p.id}
                    className={`badge${p.id === workspace.primaryProject.id ? ' badge-accent' : ''}`}
                  >
                    {p.id === workspace.primaryProject.id ? `主 · ${p.name}` : p.name}
                  </span>
                ))}
              </div>
            )}
          </div>
          <div className="head-actions">
            {sharingGroups.length === 1 && <button type="button" className="btn btn-secondary"
              onClick={() => onEditSharing(sharingGroups[0]!)}>接口共享</button>}
            {sharingGroups.length > 1 && <select className="select compact-select" aria-label="选择接口共享项目组"
              value="" onChange={e => {
                const group = sharingGroups.find(g => g.id === e.target.value);
                if (group) onEditSharing(group);
              }}>
              <option value="" disabled>接口共享…</option>
              {sharingGroups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
            </select>}
            {workspace.kind === 'group' && onEditGroup && (
              <button type="button" className="btn btn-secondary" onClick={onEditGroup}>
                <Icon name="pencil" size={14} />
                编辑项目组
              </button>
            )}
          </div>
        </header>

        <div className="stat-grid">
          <div className="card">
            <div className="caption muted">未完成任务</div>
            <div className="stat-value num">{totals?.tasks.open ?? '–'}</div>
          </div>
          <div className="card">
            <div className="caption muted">已完成任务</div>
            <div className="stat-value num">{totals?.tasks.completed ?? '–'}</div>
          </div>
          <div className="card">
            <div className="caption muted">已达成里程碑</div>
            <div className="stat-value num">
              {totals ? `${totals.milestones.achieved} / ${totals.milestones.total}` : '–'}
            </div>
          </div>
        </div>

        <section className="ws-groups-section" aria-label="成员目录与运行状态">
          <div className="ws-groups-head">
            <h2 className="ws-groups-title">
              <Icon name="folder" size={16} />
              {isGroup ? '成员项目目录与服务状态' : '项目目录与服务状态'}
            </h2>
          </div>
          <div className="ws-dir-grid">
            {workspace.projects.map(project => (
              <div key={project.id} className="ws-dir-card">
                <ProjectDirectoryBar projectId={project.id} revision={project.revision} agentLabel="项目 Agent 与 MCP">
                  {dir => <div className="ws-dir-head">
                    <span className="ws-dir-name">
                      <span className="ellipsis">{project.name}</span>
                      {isGroup && project.id === workspace.primaryProject.id && (
                        <span className="badge badge-accent ws-subproject-tag">主项目</span>
                      )}
                    </span>
                    <div className="ws-dir-actions">
                      {dir.state === 'ok' && dir.directory && (
                        <>
                          <button
                            type="button"
                            className="btn btn-xs btn-secondary"
                            onClick={() =>
                              void run(`finder-${project.id}`, () =>
                                api.dock.openDirectory({ kind: 'project', projectId: project.id }),
                              )
                            }
                          >
                            <Icon name="folder" size={12} />
                            Finder
                          </button>
                          {onOpenTerminalAtDirectory && api.terminal && (
                            <button
                              type="button"
                              className="btn btn-xs btn-primary"
                              onClick={() => onOpenTerminalAtDirectory(project, dir.directory!)}
                            >
                              <Icon name="terminal" size={12} />
                              打开终端
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>}
                </ProjectDirectoryBar>
                <ProjectStatus
                  projectId={project.id}
                  onOpen={(tab) => onSelectTab(tab)}
                />
              </div>
            ))}
          </div>
        </section>

        <div className="columns">
          <div className="col-main">
            <section className="card-soft" aria-labelledby="ws-h-ms">
              <div className="card-head">
                <h2 id="ws-h-ms" className="card-title">
                  里程碑
                </h2>
                <div className="field-row">
                  <SubprojectTargetSelect
                    projects={workspace.projects}
                    primaryProjectId={workspace.primaryProject.id}
                    value={
                      workspace.projects.some((p) => p.id === milestoneTargetId)
                        ? milestoneTargetId
                        : workspace.primaryProject.id
                    }
                    label="新建归属"
                    onChange={setMilestoneTargetId}
                  />
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost subtle"
                    onClick={() => setAddingMilestone(true)}
                  >
                    <Icon name="plus" size={14} />
                    添加里程碑
                  </button>
                </div>
              </div>
              {milestonesState.error && (
                <LoadError message={errorText(milestonesState.error)} onRetry={milestonesState.reload} />
              )}
              <ol className="plain-list">
                {milestones.map(({ projectId, item: m }) => {
                  const done = m.status === 'achieved';
                  const overdue = !done && m.targetDate !== null && m.targetDate < today;
                  return (
                    <li key={m.id} className="row">
                      <button
                        type="button"
                        className={`flag${done ? ' done' : ''}`}
                        aria-pressed={done}
                        aria-label={`${done ? '撤销达成' : '标为达成'} ${m.title}`}
                        disabled={pending[m.id]}
                        onClick={() =>
                          void run(
                            m.id,
                            () =>
                              api.milestones.setAchieved({
                                id: m.id,
                                expectedRevision: m.revision,
                                achieved: !done,
                              }),
                            { onFail: milestonesState.reload },
                          )
                        }
                      >
                        <Icon name="flag" size={14} />
                      </button>
                      <span className="row-main">
                        <span className={`row-title${done ? ' muted' : ''}`}>{m.title}</span>
                        <span className="row-meta num">
                          {isGroup && (
                            <span className="badge ws-subproject-tag">
                              {projectNameById.get(projectId) ?? '项目'}
                            </span>
                          )}
                          <span className={overdue ? 'danger-text' : 'muted'}>
                            {m.targetDate ? `目标 ${relativeDay(m.targetDate, today)}` : '未设目标日期'}
                            {done
                              ? ' · 已达成'
                              : overdue
                                ? ` · 已过 ${daysBetween(m.targetDate!, today)} 天`
                                : ''}
                          </span>
                        </span>
                      </span>
                    </li>
                  );
                })}
              </ol>
              {milestonesState.data && milestones.length === 0 && (
                <p className="empty-inline">还没有里程碑。可以记一个阶段目标，比如“联调提测”。</p>
              )}
            </section>

            <section className="card-soft" aria-labelledby="ws-h-note">
              <div className="card-head">
                <h2 id="ws-h-note" className="card-title">
                  项目说明
                </h2>
                <SubprojectTargetSelect
                  projects={workspace.projects}
                  primaryProjectId={workspace.primaryProject.id}
                  value={effectiveNoteProject.id}
                  label="查看项目"
                  onChange={setNoteProjectId}
                />
              </div>
              {noteState.data?.projectId === effectiveNoteProject.id ? (
                <NotesEditor
                  key={effectiveNoteProject.id}
                  label="项目备注"
                  previewImage={previewImage}
                  markdown={noteState.data.markdown}
                  attachments={noteState.data.attachments}
                  placeholder="记录这个项目的目标、架构约定和下一步安排"
                  onOpenLink={(url) => void api.projectContent.openLink({ url })}
                  onOpenAttachment={(attachmentId) =>
                    void api.projectContent.revealAttachment({ owner: noteOwner, attachmentId })
                  }
                  onSave={async (markdown, removeAttachmentIds) => {
                    const r = await api.projectContent.saveNote({
                      projectId: effectiveNoteProject.id,
                      expectedRevision: noteState.data!.revision,
                      markdown,
                      removeAttachmentIds,
                    });
                    if (!r.ok) {
                      toast('error', errorText(r.error));
                      noteState.reload();
                      return false;
                    }
                    return true;
                  }}
                  onAddFiles={() => importFiles(noteOwner, noteState.data!.revision, toast, noteState.reload)}
                />
              ) : noteState.error ? (
                <LoadError message={errorText(noteState.error)} onRetry={noteState.reload} />
              ) : (
                <Skeleton rows={2} />
              )}
            </section>
          </div>

          <div className="col-side">
            <section className="card-soft" aria-labelledby="ws-h-docs">
              <div className="card-head">
                <h2 id="ws-h-docs" className="card-title">
                  最近文档
                </h2>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost subtle"
                  onClick={() => onSelectTab('docs')}
                >
                  全部文档
                </button>
              </div>
              <ul className="plain-list">
                {recentDocs.map(({ projectId, item: d }) => (
                  <li key={d.id} className="row compact">
                    <button
                      type="button"
                      className="row-button"
                      onClick={() => onSelectTab('docs')}
                    >
                      <Icon name="file" size={16} />
                      <span className="grow ellipsis">{d.title}</span>
                      {isGroup && (
                        <span className="badge ws-subproject-tag">
                          {projectNameById.get(projectId) ?? '项目'}
                        </span>
                      )}
                      <span className="caption muted num">{updatedLabel(d, zone, today)}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {docsState.data && recentDocs.length === 0 && <p className="empty-inline">还没有文档</p>}
            </section>
          </div>
        </div>

        {workspace.projects.map((p) => (
          <ProjectLinksSection key={p.id} project={p} />
        ))}

        {addingMilestone && (
          <MilestoneDialog
            projectId={
              workspace.projects.some((p) => p.id === milestoneTargetId)
                ? milestoneTargetId
                : workspace.primaryProject.id
            }
            onClose={() => setAddingMilestone(false)}
          />
        )}
      </div>
    </main>
  );
}
