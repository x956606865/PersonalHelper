import { createMockTasksClient } from '../mocks/tasks';
import { newTaskId } from '../contracts/result';
import { newSubtaskId } from '../contracts/tasks';
import type { TasksClient } from '../contracts/tasks';
import type { Result } from '../contracts/result';
const take = <T>(r: Result<T>): T => { if (!r.ok) throw new Error(JSON.stringify(r.error)); return r.value; };

/** Defaults to memory. Supplying window.reiPanel.tasks explicitly creates a real task. */
export async function runRecurrenceExample(client: TasksClient = createMockTasksClient({
  now: () => '2027-01-01T10:00:00.000Z', timeZone: () => 'UTC',
})): Promise<void> {
  let task = take(await client.create({ id: newTaskId(), title: '月末核对', planned: { kind: 'date', date: '2027-01-31' }, due: { kind: 'date', date: '2027-02-02' } }));
  const off = client.subscribe((event) => { if (event.taskId === task.id) console.log('重新读取任务及列表：', event.reason, event.revision); });
  try {
    task = take(await client.createSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: newSubtaskId(), title: '核对记录' }));
    task = take(await client.setRecurrence({ id: task.id, expectedRevision: task.revision, rule: {
      mode: 'fixed', anchor: 'planned', schedule: { unit: 'month', interval: 1 }, end: { kind: 'count', count: 3 },
    } }));
    task = take(await client.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true }));
    console.log('下一期，步骤已重置：', task.planned, task.due, task.subtasks, task.recurrence?.completedCount);
    if (task.canUndoRecurrence) task = take(await client.undoRecurrenceCompletion({ id: task.id, expectedRevision: task.revision }));
    console.log('恢复本期：', task.planned, task.recurrence?.completedCount);
    task = take(await client.update({ id: task.id, expectedRevision: task.revision, recurrenceScope: 'current', changes: { planned: { kind: 'date', date: '2027-01-30' } } }));
    task = take(await client.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true }));
    console.log('仅本期改期不改变月末模板：', task.planned, task.recurrence?.anchorDate);
    task = take(await client.setRecurrence({ id: task.id, expectedRevision: task.revision, rule: null }));
    console.log('取消重复后保留当前日期：', task.planned);
  } finally { off(); }
}
