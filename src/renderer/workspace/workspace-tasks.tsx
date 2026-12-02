import { useMemo, useState } from 'react';
import { newTaskId, success } from '../../contracts/result';
import type { Task, TaskPage } from '../../contracts/tasks';
import { filterBySubproject, mergeWorkspaceItems } from '../../core/project-workspace';
import type { ResolvedWorkspace } from '../../core/project-workspace';
import { useProjects } from '../components/forms';
import { Icon } from '../components/icon';
import { CheckButton, LoadError, Skeleton, Spinner, useAction, useToast } from '../components/ui';
import { api, errorText } from '../lib/bridge';
import { useLive } from '../lib/live';
import { displayTaskDate, taskDateLabel, taskRecurrenceLabel, todayIn } from '../lib/time';
import { releaseTaskFlags } from '../pages/releases';
import { TaskDetail } from '../pages/todo';
import { SubprojectFilterChips, SubprojectTargetSelect } from './workspace-subproject-bar';

export function WorkspaceTasks({
  workspace,
  zone,
}: {
  workspace: ResolvedWorkspace;
  zone: string;
}) {
  const today = todayIn(zone);
  const allProjects = useProjects();
  const lists = useLive(() => api.taskLists.list({ projectId: null, limit: 200 }), [(l) => api.taskLists.subscribe(l)], []);
  const [status, setStatus] = useState<'open' | 'completed'>('open');
  const [subprojectFilter, setSubprojectFilter] = useState<string | null>(null);
  const [createTargetId, setCreateTargetId] = useState<string>(workspace.primaryProject.id);
  const [query, setQuery] = useState('');
  const [title, setTitle] = useState('');
  const [selectedTask, setSelectedTask] = useState<string>();
  const { run, pending } = useAction();
  const toast = useToast();

  const isGroup = workspace.projects.length > 1;
  const projectIdsKey = workspace.projects.map((p) => p.id).join(',');
  const projectNameById = useMemo(
    () => new Map(workspace.projects.map((p) => [p.id, p.name])),
    [workspace.projects],
  );

  if (subprojectFilter && !projectNameById.has(subprojectFilter)) setSubprojectFilter(null);
  const effectiveTargetId =
    subprojectFilter ??
    (projectNameById.has(createTargetId) ? createTargetId : workspace.primaryProject.id);

  const tasksState = useLive(
    async () => {
      const results = await Promise.all(
        workspace.projects.map(async (p) => {
          const entries: Task[] = [];
          let cursor: TaskPage['nextCursor'] = null;
          do {
            const result = await api.tasks.list({
              status,
              view: { kind: 'project', projectId: p.id },
              includeArchived: true,
              limit: 200,
              cursor,
            });
            if (!result.ok) return result;
            entries.push(...result.value.items);
            cursor = result.value.nextCursor;
          } while (cursor);
          return success({ projectId: p.id, entries });
        }),
      );
      const buckets = [];
      for (const result of results) {
        if (!result.ok) return result;
        buckets.push(result.value);
      }
      return success(mergeWorkspaceItems(buckets));
    },
    [(l) => api.tasks.subscribe(l), (l) => api.projects.subscribe(l), (l) => api.taskLists.subscribe(l)],
    [projectIdsKey, status],
  );

  const visibleEntries = useMemo(() => {
    const members = (tasksState.data ?? []).filter((entry) => projectNameById.has(entry.projectId));
    const bySub = filterBySubproject(members, subprojectFilter);
    const normalized = query.trim().toLowerCase();
    if (!normalized) return bySub;
    return bySub.filter((entry) => entry.item.title.toLowerCase().includes(normalized));
  }, [tasksState.data, projectNameById, subprojectFilter, query]);

  async function addTask() {
    const text = title.trim();
    if (!text) return;
    const created = await run('create', () =>
      api.tasks.create({
        id: newTaskId(),
        title: text,
        projectId: effectiveTargetId,
        listIds: [],
      }),
    );
    if (created) {
      setTitle('');
      setSelectedTask(created.id);
    }
  }

  const toggle = (t: Task) =>
    void run(
      t.id,
      () => api.tasks.setCompleted({ id: t.id, expectedRevision: t.revision, completed: t.status === 'open' }),
      { onFail: tasksState.reload },
    );

  return (
    <div className="page flush">
      <main className="tasks-col">
        <header className="page-head">
          <div>
            <h1 className="page-title">{workspace.name} · 任务</h1>
            <p className="page-desc">
              {isGroup ? '聚合组内全部项目的待办事项，新建任务默认归属主项目' : '当前项目的待办事项'}
            </p>
          </div>
          <div className="head-actions">
            <div className="segmented" role="group" aria-label="任务状态">
              <button type="button" aria-pressed={status === 'open'} onClick={() => setStatus('open')}>
                未完成
              </button>
              <button type="button" aria-pressed={status === 'completed'} onClick={() => setStatus('completed')}>
                已完成
              </button>
            </div>
            <label className="search">
              <Icon name="search" />
              <input
                className="input"
                aria-label="搜索任务"
                placeholder="搜索任务"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
          </div>
        </header>

        {isGroup && (
          <div className="ws-filter-bar">
            <SubprojectFilterChips
              projects={workspace.projects}
              primaryProjectId={workspace.primaryProject.id}
              value={subprojectFilter}
              onChange={setSubprojectFilter}
            />
            {status === 'open' && subprojectFilter === null && (
              <SubprojectTargetSelect
                projects={workspace.projects}
                primaryProjectId={workspace.primaryProject.id}
                value={effectiveTargetId}
                label="新建归属"
                onChange={setCreateTargetId}
              />
            )}
          </div>
        )}

        {status === 'open' && (
          <form
            className="quick-add"
            onSubmit={(e) => {
              e.preventDefault();
              void addTask();
            }}
          >
            {pending.create ? <Spinner /> : <Icon name="plus" />}
            <input
              aria-label="添加任务"
              placeholder={`添加任务到「${projectNameById.get(effectiveTargetId) ?? workspace.primaryProject.name}」，回车保存`}
              value={title}
              maxLength={500}
              onChange={(e) => setTitle(e.target.value)}
            />
          </form>
        )}

        {tasksState.error && <LoadError message={errorText(tasksState.error)} onRetry={tasksState.reload} />}
        {tasksState.loading && !tasksState.data && <Skeleton rows={5} />}

        <ul className="plain-list">
          {visibleEntries.map(({ projectId, item: t }) => {
            const subDone = t.subtasks.filter((s) => s.status === 'completed').length;
            return (
              <li key={t.id} className={`row${selectedTask === t.id ? ' selected' : ''}`}>
                <CheckButton
                  done={t.status === 'completed'}
                  pending={pending[t.id]}
                  label={`${t.status === 'completed' ? '撤销完成' : '完成'} ${t.title}`}
                  onClick={() => toggle(t)}
                />
                <button
                  type="button"
                  className="row-button"
                  onClick={() => {
                    setSelectedTask(t.id);
                    if (t.status === 'completed' && t.recurrence) toast('info', '重复任务只保留当前一期。');
                  }}
                >
                  <span className="row-main">
                    <span className={`row-title${t.status === 'completed' ? ' done' : ''}`}>{t.title}</span>
                    <span className="row-meta num">
                      {isGroup && (
                        <span className="badge ws-subproject-tag">
                          {projectNameById.get(projectId) ?? '项目'}
                        </span>
                      )}
                      {releaseTaskFlags(t.source).map((f) => (
                        <span key={f} className={f === '已取消' ? 'danger-text' : 'em'}>
                          {f}
                        </span>
                      ))}
                      {t.planned && <span>计划 {taskDateLabel(t.planned, zone, today)}</span>}
                      {t.due && (
                        <span className={displayTaskDate(t.due, zone).date < today && t.status === 'open' ? 'danger-text' : 'em'}>
                          截止 {taskDateLabel(t.due, zone, today)}
                        </span>
                      )}
                      {t.subtasks.length > 0 && (
                        <span>
                          子任务 {subDone}/{t.subtasks.length}
                        </span>
                      )}
                      {t.recurrence && <span>重复 · {taskRecurrenceLabel(t.recurrence)}</span>}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>

        {tasksState.data && visibleEntries.length === 0 && (
          <div className="empty">
            <Icon name="inbox" size={40} />
            <p>{query ? '没有找到匹配的任务' : status === 'open' ? '没有未完成的任务' : '还没有已完成的任务'}</p>
          </div>
        )}
      </main>

      {selectedTask ? (
        <TaskDetail
          key={selectedTask}
          taskId={selectedTask}
          zone={zone}
          projects={allProjects.data?.items ?? [...workspace.projects]}
          lists={lists.data?.items ?? []}
          onGone={() => setSelectedTask(undefined)}
        />
      ) : (
        <aside className="detail-col" aria-label="任务详情">
          <div className="empty">
            <Icon name="listChecks" size={40} />
            <p>选一个任务查看和编辑详情</p>
          </div>
        </aside>
      )}
    </div>
  );
}
