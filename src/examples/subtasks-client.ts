import { createMockTasksClient } from '../mocks/tasks';
import { newTaskId } from '../contracts/result';
import { newSubtaskId } from '../contracts/tasks';
import type { TasksClient } from '../contracts/tasks';
import type { Result } from '../contracts/result';

const take = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(JSON.stringify(result.error)); return result.value; };

/** Accepts the real window.reiPanel.tasks too. Supplying it creates a real example task. */
export async function runSubtasksExample(client: TasksClient = createMockTasksClient()): Promise<void> {
  const taskId = newTaskId(); const a = newSubtaskId(); const b = newSubtaskId();
  const off = client.subscribe((event) => {
    if (event.taskId === taskId) console.log('父任务快照已过期，应重新读取：', event.revision, event.reason);
  });
  try {
    let task = take(await client.create({ id: taskId, title: '准备出行' }));
    console.log('初始空清单：', task.subtasks);
    task = take(await client.createSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: a, title: '确认交通' }));
    task = take(await client.createSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: b, title: '整理行李' }));
    task = take(await client.reorderSubtasks({ id: task.id, expectedRevision: task.revision, subtaskIds: [b, a] }));
    task = take(await client.setSubtaskCompleted({ id: task.id, expectedRevision: task.revision, subtaskId: b, completed: true }));
    const staleRevision = task.revision;
    task = take(await client.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true }));
    console.log('父任务与全部子任务完成：', task.status, task.subtasks.map((child) => child.status));
    const stale = await client.updateSubtask({ id: task.id, expectedRevision: staleRevision, subtaskId: a, title: '过期编辑' });
    if (!stale.ok && stale.error.code === 'CONFLICT') {
      task = take(await client.get({ id: task.id }));
      console.log('冲突后保留草稿，读取最新版本供用户选择：', task.revision);
    }
    task = take(await client.setCompleted({ id: task.id, expectedRevision: task.revision, completed: false }));
    console.log('撤销后全部未完成：', task.subtasks.map((child) => child.status));
    task = take(await client.deleteSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: b }));
    console.log('删除只影响指定步骤：', task.subtasks.map((child) => child.title));
  } finally { off(); }
}
