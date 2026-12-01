import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GitChanges, GitRepository, GitStatus } from '../../contracts/git';
import { newTaskId, success } from '../../contracts/result';
import type { ResolvedWorkspace } from '../../core/project-workspace';
import { Icon } from '../components/icon';
import { LoadError, Spinner, useAction, useToast } from '../components/ui';
import { api, errorText } from '../lib/bridge';
import { useLive } from '../lib/live';
import { GitLoadingRows, RepoWorkbench } from '../pages/git';
import type { GitStatusEntry } from '../pages/git';
import { SubprojectTargetSelect } from './workspace-subproject-bar';

export function WorkspaceGit({ workspace }: { workspace: ResolvedWorkspace }) {
  const toast = useToast();
  const { run, pending } = useAction();
  const isGroup = workspace.projects.length > 1;
  const projectIdsSet = useMemo(() => new Set(workspace.projects.map((p) => p.id)), [workspace.projects]);
  const projectIdsKey = workspace.projects.map((p) => p.id).join(',');
  const projectNameById = useMemo(
    () => new Map(workspace.projects.map((p) => [p.id, p.name])),
    [workspace.projects],
  );

  const [registerTargetId, setRegisterTargetId] = useState(workspace.primaryProject.id);
  const effectiveRegisterProjectId = workspace.projects.some((p) => p.id === registerTargetId)
    ? registerTargetId
    : workspace.primaryProject.id;

  const reposState = useLive(
    async () => {
      const results = await Promise.all(
        workspace.projects.map((p) => api.git.list({ projectId: p.id })),
      );
      const failed = results.find((r) => !r.ok);
      if (failed && !failed.ok) return failed;
      const all: GitRepository[] = [];
      for (const r of results) {
        if (r.ok) all.push(...r.value);
      }
      return success(all);
    },
    [
      (l) =>
        api.git.subscribe((e) => {
          if (projectIdsSet.has(e.projectId) && e.reason !== 'operation') l();
        }),
    ],
    [projectIdsKey],
  );

  const repos = reposState.data ?? [];
  const [selectedRepoId, setSelectedRepoId] = useState<string>();
  const currentRepo = repos.find((r) => r.id === selectedRepoId) ?? repos[0];

  const [statusMap, setStatusMap] = useState<Map<string, GitStatusEntry>>(() => new Map());
  const [changesMap, setChangesMap] = useState<Map<string, GitChanges>>(() => new Map());
  const [refreshTick, setRefreshTick] = useState(0);
  const generations = useRef(new Map<string, number>());

  const loadRepo = useCallback((repositoryId: string) => {
    const mine = (generations.current.get(repositoryId) ?? 0) + 1;
    generations.current.set(repositoryId, mine);
    void Promise.all([api.git.status({ repositoryId }), api.git.changes({ repositoryId })]).then(([st, chg]) => {
      if (generations.current.get(repositoryId) !== mine) return;
      setStatusMap((m) =>
        new Map(m).set(repositoryId, st.ok ? { status: st.value } : { failed: errorText(st.error) }),
      );
      if (chg.ok) setChangesMap((m) => new Map(m).set(repositoryId, chg.value));
      setRefreshTick((t) => t + 1);
    });
  }, []);

  const putStatus = useCallback((status: GitStatus) => {
    const mine = (generations.current.get(status.repositoryId) ?? 0) + 1;
    generations.current.set(status.repositoryId, mine);
    setStatusMap((m) => new Map(m).set(status.repositoryId, { status }));
    if (status.state === 'ready') {
      void api.git.changes({ repositoryId: status.repositoryId }).then((chg) => {
        if (generations.current.get(status.repositoryId) !== mine) return;
        if (chg.ok) setChangesMap((m) => new Map(m).set(status.repositoryId, chg.value));
        setRefreshTick((t) => t + 1);
      });
    }
  }, []);

  const repoIdsKey = repos.map((r) => r.id).join(',');
  useEffect(() => {
    for (const id of repoIdsKey.split(',').filter(Boolean)) loadRepo(id);
  }, [repoIdsKey, loadRepo]);

  useEffect(
    () =>
      api.git.subscribe((e) => {
        if (projectIdsSet.has(e.projectId) && e.reason === 'operation') loadRepo(e.repositoryId);
      }),
    [projectIdsSet, loadRepo],
  );

  const focusRefresh = useRef(() => {});
  focusRefresh.current = () => {
    reposState.reload();
    for (const r of repos) loadRepo(r.id);
  };
  useEffect(() => {
    const onFocus = () => focusRefresh.current();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  const repoProjectLabels = useMemo(() => {
    if (!isGroup) return undefined;
    const map = new Map<string, string>();
    for (const r of repos) {
      const label = projectNameById.get(r.projectId);
      if (label) map.set(r.id, label);
    }
    return map;
  }, [isGroup, repos, projectNameById]);

  async function registerRepo() {
    const projectId = effectiveRegisterProjectId;
    const selection = await run('choose', () => api.git.chooseRepository({ projectId }));
    if (!selection || selection.canceled || !selection.selectionId) return;
    const id = newTaskId();
    const r = await api.git.register({ id, projectId, selectionId: selection.selectionId });
    if (r.ok) {
      toast('success', `已登记 ${r.value.name}`);
      reposState.reload();
      setSelectedRepoId(r.value.id);
      return;
    }
    if (r.error.code === 'GIT_REPOSITORY_EXISTS') {
      const existing = r.error.repositoryId;
      if (repos.some((x) => x.id === existing)) {
        setSelectedRepoId(existing);
        toast('info', '该仓库已登记在当前项目组中');
      } else {
        toast('error', '该仓库已登记在其他项目中，同一仓库只能属于一个项目。');
      }
      return;
    }
    toast('error', r.error.code === 'SELECTION_EXPIRED' ? '目录选择已失效，请重新选择。' : errorText(r.error));
    reposState.reload();
  }

  return (
    <main className="ws-page flush">
      <div className="ws-git-host">
        {isGroup && (
          <div className="ws-git-topbar">
            <span className="caption muted">
              项目组共登记 {repos.length} 个代码仓库，点击仓库胶囊即可在前后端仓库间秒切
            </span>
            <SubprojectTargetSelect
              projects={workspace.projects}
              primaryProjectId={workspace.primaryProject.id}
              value={effectiveRegisterProjectId}
              label="新仓库归属"
              onChange={setRegisterTargetId}
            />
          </div>
        )}

        {!reposState.data && !reposState.error && <GitLoadingRows rows={3} />}
        {reposState.error && <LoadError message={errorText(reposState.error)} onRetry={reposState.reload} />}

        {reposState.data && !currentRepo && (
          <div className="empty card">
            <Icon name="branch" size={40} />
            <p>{isGroup ? '当前项目组还没有登记任何 Git 仓库' : '这个项目还没有登记 Git 仓库'}</p>
            <p className="caption muted">
              选择仓库里的任意目录即可登记仓库根目录；git 沿用你登录 shell 的环境、SSH key 和凭据助手。
            </p>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={pending.choose}
              onClick={() => void registerRepo()}
            >
              {pending.choose ? <Spinner /> : <Icon name="plus" size={14} />}
              登记仓库
            </button>
          </div>
        )}

        {currentRepo && (
          <div className="git-workbench">
            <RepoWorkbench
              key={currentRepo.id}
              repos={repos}
              repo={currentRepo}
              repoProjectLabels={repoProjectLabels}
              statuses={statusMap}
              entry={statusMap.get(currentRepo.id)}
              changes={changesMap.get(currentRepo.id)}
              refreshTick={refreshTick}
              registering={Boolean(pending.choose)}
              onSelectRepo={setSelectedRepoId}
              onRegisterRepo={() => void registerRepo()}
              onStatus={putStatus}
              onReloadStatus={() => loadRepo(currentRepo.id)}
              onReloadList={reposState.reload}
            />
          </div>
        )}
      </div>
    </main>
  );
}
