import { sampleTasks } from './task-fixtures';
import type { MockWorkspaceOptions } from './workspace';

/** Fresh fixture data, including a dated Inbox task and an editable archived-project task. */
export function sampleOrganization(): MockWorkspaceOptions {
  const projectA = '50000000-0000-4000-8000-000000000001';
  const projectB = '50000000-0000-4000-8000-000000000002';
  const globalList = '50000000-0000-4000-8000-000000000011';
  const localList = '50000000-0000-4000-8000-000000000012';
  const common = { createdAt: '2026-10-19T00:00:00.000Z', updatedAt: '2026-10-19T00:00:00.000Z', revision: 1 };
  const tasks = sampleTasks();
  tasks[1] = { ...tasks[1]!, projectId: projectA, listIds: [globalList, localList] };
  tasks[2] = { ...tasks[2]!, projectId: projectB, listIds: [] };
  return {
    initialProjects: [
      { ...common, id: projectA, name: '阅读计划', category: 'study', status: 'active', archivedAt: null },
      { ...common, id: projectB, name: '过去的旅行', category: 'travel', status: 'archived', archivedAt: '2026-10-19T00:00:00.000Z' },
    ],
    initialLists: [
      { ...common, id: globalList, name: '等待回复', projectId: null },
      { ...common, id: localList, name: '准备事项', projectId: projectA },
    ],
    initialTasks: tasks,
  };
}
