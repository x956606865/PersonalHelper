import { useMemo, useState } from 'react';
import type { EnvTarget } from '../../contracts/env';
import { newTaskId, success } from '../../contracts/result';
import { filterBySubproject } from '../../core/project-workspace';
import type { ProjectScopedEntry, ResolvedWorkspace } from '../../core/project-workspace';
import { Icon } from '../components/icon';
import { LoadError, Skeleton, Spinner, useAction } from '../components/ui';
import { api, errorText } from '../lib/bridge';
import { useLive } from '../lib/live';
import { appliedState, targetStatus, TargetView, useEnvApplied } from '../pages/env';
import { SubprojectFilterChips, SubprojectTargetSelect } from './workspace-subproject-bar';

export function WorkspaceEnv({ workspace }: { workspace: ResolvedWorkspace }) {
  const isGroup = workspace.projects.length > 1;
  const projectIdsKey = workspace.projects.map((p) => p.id).join(',');
  const projectNameById = useMemo(
    () => new Map(workspace.projects.map((p) => [p.id, p.name])),
    [workspace.projects],
  );

  const [subprojectFilter, setSubprojectFilter] = useState<string | null>(null);
  const [registerTargetId, setRegisterTargetId] = useState(workspace.primaryProject.id);
  const [selectedTargetId, setSelectedTargetId] = useState<string>();
  const { run, pending } = useAction();

  const effectiveRegisterProjectId =
    subprojectFilter ??
    (workspace.projects.some((p) => p.id === registerTargetId) ? registerTargetId : workspace.primaryProject.id);

  const targetsState = useLive(
    async () => {
      const results = await Promise.all(
        workspace.projects.map(async (p) => {
          const r = await api.env.listTargets({ projectId: p.id });
          return { projectId: p.id, res: r };
        }),
      );
      const failed = results.find((x) => !x.res.ok);
      if (failed && !failed.res.ok) return failed.res;
      const entries: Array<ProjectScopedEntry<EnvTarget>> = [];
      for (const bucket of results) {
        if (bucket.res.ok) {
          for (const target of bucket.res.value) entries.push({ projectId: bucket.projectId, item: target });
        }
      }
      return success(entries);
    },
    [(l) => api.env.subscribe(l)],
    [projectIdsKey],
  );

  const visibleEntries = useMemo(
    () => filterBySubproject(targetsState.data ?? [], subprojectFilter),
    [targetsState.data, subprojectFilter],
  );
  const currentEntry =
    visibleEntries.find((entry) => entry.item.id === selectedTargetId) ?? visibleEntries[0];

  async function register(mode: 'existing' | 'new') {
    const projectId = effectiveRegisterProjectId;
    const choice = await run('choose', () => api.env.chooseTarget({ mode, projectId }));
    if (!choice || choice.canceled || !choice.selectionId) return;
    const target = await run(
      'register',
      () => api.env.registerTarget({ id: newTaskId(), projectId, selectionId: choice.selectionId! }),
      { success: '已接管，原始内容已备份', onFail: targetsState.reload },
    );
    if (target) setSelectedTargetId(target.id);
  }

  return (
    <main className="ws-page">
      <div className="ws-inner">
        <header className="ws-header">
          <div className="ws-header-main">
            <h1 className="page-title">{workspace.name} · env 配置</h1>
            {isGroup && (
              <SubprojectFilterChips
                projects={workspace.projects}
                primaryProjectId={workspace.primaryProject.id}
                value={subprojectFilter}
                onChange={setSubprojectFilter}
              />
            )}
          </div>
          <div className="head-actions">
            {isGroup && subprojectFilter === null && (
              <SubprojectTargetSelect
                projects={workspace.projects}
                primaryProjectId={workspace.primaryProject.id}
                value={effectiveRegisterProjectId}
                label="接管归属"
                onChange={setRegisterTargetId}
              />
            )}
            <button
              type="button"
              className="btn btn-secondary"
              disabled={pending.choose || pending.register}
              onClick={() => void register('new')}
            >
              选一个还没有 .env 的位置
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={pending.choose || pending.register}
              onClick={() => void register('existing')}
            >
              {pending.choose || pending.register ? <Spinner /> : <Icon name="plus" size={14} />}
              接管已有的 .env
            </button>
          </div>
        </header>

        <div className="ws-split">
          <aside className="ws-split-side" aria-label="env 目标文件列表">
            {targetsState.error && (
              <LoadError message={errorText(targetsState.error)} onRetry={targetsState.reload} />
            )}
            {visibleEntries.map(({ projectId, item: target }) => (
              <WorkspaceEnvTargetButton
                key={target.id}
                target={target}
                projectLabel={isGroup ? projectNameById.get(projectId) : undefined}
                current={currentEntry?.item.id === target.id}
                onSelect={() => setSelectedTargetId(target.id)}
              />
            ))}
            <p className="caption muted">
              第一次接管时会备份原始内容，随时可恢复；前后端的 .env 文件可在此集中切换与组合应用。
            </p>
          </aside>

          <div className="ws-split-main">
            {!targetsState.data && !targetsState.error && <Skeleton rows={3} />}
            {targetsState.data && !currentEntry && (
              <div className="empty card">
                <Icon name="key" size={40} />
                <p>{isGroup ? '当前项目组还没有接管 env 文件' : '这个项目还没有接管 env 文件'}</p>
              </div>
            )}
            {currentEntry && (
              <div key={currentEntry.item.id} className="swap-in stack-16">
                <TargetView target={currentEntry.item} />
              </div>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}

function WorkspaceEnvTargetButton({
  target,
  projectLabel,
  current,
  onSelect,
}: {
  target: EnvTarget;
  projectLabel?: string;
  current: boolean;
  onSelect: () => void;
}) {
  const configs = useLive(() => api.env.listConfigs({ targetId: target.id }), [(l) => api.env.subscribe(l)], [target.id]);
  const applied = useEnvApplied(target.id);
  const problem = targetStatus(target);
  const st =
    problem.tone === 'ok' && applied.data !== undefined
      ? appliedState(target, applied.data, configs.data)
      : problem;
  const short = target.displayPath.split('/').slice(-2).join('/');

  return (
    <button type="button" className="target-btn ws-target-btn" aria-current={current} onClick={onSelect}>
      <span className="ws-target-head">
        <span className="ws-target-name mono" title={target.displayPath}>
          {short}
        </span>
        {projectLabel && (
          <span className="badge ws-subproject-tag" title={projectLabel}>
            {projectLabel}
          </span>
        )}
      </span>
      <span className="ws-target-meta">
        <span className={`status-dot ${st.tone}`} />
        <span className="grow ellipsis" title={st.text}>
          {st.text}
        </span>
      </span>
    </button>
  );
}
