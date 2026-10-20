import type { ReiPanelBridge } from '../contracts/desktop';
import type { TaskSmokeClient, TaskSmokeReport } from '../contracts/task-smoke';
import type { Result } from '../contracts/result';

const pA = '30000000-0000-4000-8000-000000000101';
const pB = '30000000-0000-4000-8000-000000000102';
const globalId = '30000000-0000-4000-8000-000000000201';
const listA = '30000000-0000-4000-8000-000000000202';
const listB = '30000000-0000-4000-8000-000000000203';
const secondGlobal = '30000000-0000-4000-8000-000000000204';
const taskId = '30000000-0000-4000-8000-000000000002';
const take = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(JSON.stringify(result.error)); return result.value; };

export async function runOrganizationDesktopSmoke(bridge: Extract<ReiPanelBridge, { mode: 'tasks' }>, testing: TaskSmokeClient): Promise<TaskSmokeReport> {
  const { tasks, projects, taskLists } = bridge;
  const checks: string[] = [];
  const check = (name: string, passed: boolean) => { if (!passed) throw new Error(name); checks.push(name); };
  const wantedName = (testing.role === 'driver' ? 'observer-done-' : 'driver-done-') + testing.run;
  const off: (() => void)[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let eventCount = 0; let listEvents = 0;
  try {
    let reached!: () => void; let fail!: (error: unknown) => void;
    const arrived = new Promise<void>((resolve, reject) => {
      reached = resolve; fail = reject; timer = setTimeout(() => reject(new Error('Organization cross-window event timed out.')), 12_000);
    });
    void arrived.catch(() => {});
    off.push(projects.subscribe((event) => {
      eventCount++;
      if (event.projectId !== pB || event.reason !== 'updated') return;
      void projects.get({ id: pB }).then((result) => { if (take(result).name === wantedName) reached(); }).catch(fail);
    }));
    off.push(taskLists.subscribe(() => { eventCount++; listEvents++; }));
    if (testing.role === 'observer') {
      await testing.observerReady('organization');
      await arrived;
      const project = take(await projects.get({ id: pB }));
      const task = take(await tasks.get({ id: taskId }));
      check('observer sees committed project/task relationships after project notification',
        project.status === 'active' && task.projectId === pB && task.listIds.length === 0 && task.status === 'open');
      check('observer receives list creation, membership and deletion invalidations', listEvents > 0);
      check('observer can query the derived project Inbox',
        take(await tasks.list({ view: { kind: 'inbox', projectId: pB } })).items.some((item) => item.id === taskId));
      for (const unsubscribe of off) unsubscribe();
      const before = eventCount;
      take(await projects.update({ id: pB, expectedRevision: project.revision, changes: { name: 'observer-done-' + testing.run } }));
      take(await projects.get({ id: pB }));
      check('organization subscriptions can be removed before a local write', eventCount === before);
    } else {
      await testing.waitForObserver('organization');
      let task = take(await tasks.get({ id: taskId }));
      if (testing.run === 1) {
        check('initial active projects and task lists are empty', take(await projects.list()).items.length === 0 && take(await taskLists.list()).items.length === 0);
        const a = take(await projects.create({ id: pA, name: '  项目 A  ' }));
        take(await projects.create({ id: pB, name: '项目 B', category: 'software' }));
        check('project defaults and normalization cross the sandboxed bridge', a.category === 'other' && a.name === '项目 A');
        const duplicate = await projects.create({ id: pA, name: '不会覆盖' });
        check('project IDs are unique across IPC', !duplicate.ok && duplicate.error.code === 'PROJECT_ALREADY_EXISTS');
        take(await taskLists.create({ id: globalId, name: '全局清单' }));
        take(await taskLists.create({ id: listA, name: 'A 清单', projectId: pA }));
        take(await taskLists.create({ id: listB, name: 'B 清单', projectId: pB }));
        task = take(await tasks.update({ id: taskId, expectedRevision: task.revision, changes: { planned: { kind: 'date', date: '2026-10-21' } } }));
        check('a scheduled task remains in global Inbox', take(await tasks.list({ view: { kind: 'inbox', projectId: null } })).items.some((item) => item.id === taskId));
        task = take(await tasks.setProject({ id: taskId, expectedRevision: task.revision, projectId: pA }));
        for (const listId of [listA, globalId, listB]) task = take(await tasks.setListMembership({ id: taskId, expectedRevision: task.revision, listId, member: true }));
        check('joining another project list atomically changes project and retains global membership', task.projectId === pB
          && task.listIds.length === 2 && task.listIds.includes(globalId) && task.listIds.includes(listB));
        check('old project list no longer contains the moved task', take(await tasks.list({ view: { kind: 'list', listId: listA } })).items.length === 0);
        const unchanged = take(await tasks.setListMembership({ id: taskId, expectedRevision: task.revision, listId: listB, member: true }));
        check('repeated membership does not change revision', unchanged.revision === task.revision);
        const stale = await tasks.setProject({ id: taskId, expectedRevision: task.revision - 1, projectId: null });
        check('organization commands reject stale task revisions', !stale.ok && stale.error.code === 'CONFLICT');
        const archived = take(await projects.setArchived({ id: pB, expectedRevision: 1, archived: true }));
        check('archive filters project tasks out of a global list', take(await tasks.list({ view: { kind: 'list', listId: globalId } })).items.length === 0);
        check('archived task remains directly readable and explicitly queryable', take(await tasks.get({ id: taskId })).revision === task.revision
          && take(await tasks.list({ view: { kind: 'list', listId: globalId }, includeArchived: true })).items.length === 1);
        task = take(await tasks.setCompleted({ id: taskId, expectedRevision: task.revision, completed: true }));
        task = take(await tasks.setCompleted({ id: taskId, expectedRevision: task.revision, completed: false }));
        task = take(await tasks.setListMembership({ id: taskId, expectedRevision: task.revision, listId: listB, member: false }));
        check('archived tasks still support completion, reopening and list changes', task.status === 'open' && task.listIds.length === 1);
        const global = take(await taskLists.get({ id: globalId }));
        const deletion = take(await taskLists.delete({ id: globalId, expectedRevision: global.revision }));
        task = take(await tasks.get({ id: taskId }));
        check('deleting a nonempty list preserves the task and returns it to project Inbox', deletion.affectedTaskCount === 1 && task.listIds.length === 0
          && take(await tasks.list({ view: { kind: 'inbox', projectId: pB }, includeArchived: true })).items.some((item) => item.id === taskId));
        const bList = take(await taskLists.get({ id: listB }));
        check('list rename uses the revision after membership changes', take(await taskLists.update({ id: listB, expectedRevision: bList.revision, name: 'B 重命名清单' })).name === 'B 重命名清单');
        take(await projects.setArchived({ id: pB, expectedRevision: archived.revision, archived: false }));
      } else {
        const b = take(await projects.get({ id: pB }));
        check('projects and task relationships survive process restart', b.name === 'observer-done-1' && b.category === 'software'
          && task.projectId === pB && task.listIds.length === 0 && task.planned?.kind === 'date');
        const deleted = await taskLists.get({ id: globalId });
        check('deleted lists stay deleted while renamed lists persist', !deleted.ok && deleted.error.code === 'LIST_NOT_FOUND'
          && take(await taskLists.get({ id: listB })).name === 'B 重命名清单');
        take(await taskLists.create({ id: secondGlobal, name: '新的全局清单' }));
        task = take(await tasks.setListMembership({ id: taskId, expectedRevision: task.revision, listId: secondGlobal, member: true }));
        const archived = take(await projects.setArchived({ id: pB, expectedRevision: b.revision, archived: true }));
        task = take(await tasks.setProject({ id: taskId, expectedRevision: task.revision, projectId: null }));
        check('unlinking an archived project keeps global lists and restores daily visibility', task.projectId === null && task.listIds.includes(secondGlobal)
          && take(await tasks.list()).items.some((item) => item.id === taskId));
        task = take(await tasks.setListMembership({ id: taskId, expectedRevision: task.revision, listId: listB, member: true }));
        check('adding a project list can move an unassigned task into an archived project', task.projectId === pB && task.listIds.includes(secondGlobal));
        task = take(await tasks.setListMembership({ id: taskId, expectedRevision: task.revision, listId: secondGlobal, member: false }));
        task = take(await tasks.setProject({ id: taskId, expectedRevision: task.revision, projectId: null }));
        check('unlinking the project removes its lists and returns the task to global Inbox', task.listIds.length === 0
          && take(await tasks.list({ view: { kind: 'inbox', projectId: null } })).items.some((item) => item.id === taskId));
        const global = take(await taskLists.get({ id: secondGlobal }));
        check('empty list deletion preserves task count', take(await taskLists.delete({ id: secondGlobal, expectedRevision: global.revision })).affectedTaskCount === 0
          && take(await tasks.list({ status: 'all', includeArchived: true })).items.length === 12);
        take(await projects.setArchived({ id: pB, expectedRevision: archived.revision, archived: false }));
        task = take(await tasks.setProject({ id: taskId, expectedRevision: task.revision, projectId: pB }));
      }
      const project = take(await projects.get({ id: pB }));
      take(await projects.update({ id: pB, expectedRevision: project.revision, changes: { name: 'driver-done-' + testing.run } }));
      await arrived;
      check('driver receives and re-queries the observer project update', take(await projects.get({ id: pB })).name === wantedName);
      check('project restoration preserves original task date and open status', task.planned?.kind === 'date' && task.planned.date === '2026-10-21' && task.status === 'open');
    }
    return { passed: true, checks };
  } catch (error) { return { passed: false, checks, error: error instanceof Error ? error.message : String(error) }; }
  finally { clearTimeout(timer); for (const unsubscribe of off) unsubscribe(); }
}
