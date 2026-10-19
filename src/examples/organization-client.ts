import { createMockWorkspaceClient } from '../mocks/workspace';
import { newProjectId, newTaskListId } from '../contracts/organization';
import { newTaskId } from '../contracts/result';
import type { Result } from '../contracts/result';

const take = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(JSON.stringify(result.error)); return result.value; };

/** Browser-compatible example. Replace the Mock object with window.reiPanel in Electron. */
export async function runOrganizationExample(): Promise<void> {
  const client = createMockWorkspaceClient();
  const { tasks, projects, taskLists } = client;
  const refresh = () => { console.log('任务、项目或清单变化后重新查询相应视图。'); };
  const off = [tasks.subscribe(refresh), projects.subscribe(refresh), taskLists.subscribe(refresh)];
  try {
    console.log('空 Inbox：', take(await tasks.list({ view: { kind: 'inbox', projectId: null } })).items);
    const a = take(await projects.create({ id: newProjectId(), name: '学习项目', category: 'study' }));
    const b = take(await projects.create({ id: newProjectId(), name: '旅行项目', category: 'travel' }));
    const global = take(await taskLists.create({ id: newTaskListId(), name: '等待回复' }));
    const local = take(await taskLists.create({ id: newTaskListId(), name: '行前准备', projectId: b.id }));
    let task = take(await tasks.create({ id: newTaskId(), title: '确认安排', projectId: a.id, listIds: [global.id] }));
    task = take(await tasks.setListMembership({ id: task.id, expectedRevision: task.revision, listId: local.id, member: true }));
    console.log('改归旅行项目，仍保留全局清单：', task.projectId, task.listIds);
    const stale = await tasks.setProject({ id: task.id, expectedRevision: 1, projectId: null });
    if (!stale.ok && stale.error.code === 'CONFLICT') console.log('保留草稿并读取当前版本：', take(await tasks.get({ id: task.id })));
    const archived = take(await projects.setArchived({ id: b.id, expectedRevision: b.revision, archived: true }));
    console.log('归档项目内的任务：', take(await tasks.list({ view: { kind: 'project', projectId: b.id }, includeArchived: true })).items);
    // Read fresh list revisions, since membership changes also increment a list revision.
    for (const listId of [local.id, global.id]) {
      const list = take(await taskLists.get({ id: listId }));
      take(await taskLists.delete({ id: list.id, expectedRevision: list.revision }));
    }
    take(await projects.setArchived({ id: b.id, expectedRevision: archived.revision, archived: false }));
    console.log('删除清单后回项目 Inbox：', take(await tasks.list({ view: { kind: 'inbox', projectId: b.id } })).items);
  } finally { for (const unsubscribe of off) unsubscribe(); }
}
