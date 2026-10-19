import { createMockTasksClient } from '../mocks/tasks';
import { newTaskId } from '../contracts/result';
import type { Result } from '../contracts/result';
import { resolveLocalTaskTime } from '../contracts/task-dates';

function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
}

export async function runTaskClientExample(): Promise<void> {
  const client = createMockTasksClient({ now: () => '2026-10-19T01:00:00.000Z' });
  const unsubscribe = client.subscribe((event) => console.log('刷新任务查询：', event));
  try {
    console.log('空列表：', unwrap(await client.list()).items);
    const resolution = unwrap(resolveLocalTaskTime({ localDateTime: '2026-10-20T15:00', timeZone: 'Asia/Taipei' }));
    if (resolution.kind !== 'resolved') throw new Error('此示例需要一个无歧义的时刻。');
    const task = unwrap(await client.create({ id: newTaskId(), title: '准备下一轮讨论', due: resolution.value }));
    const edited = unwrap(await client.update({ id: task.id, expectedRevision: task.revision,
      changes: { title: '准备普通任务接口讨论', planned: { kind: 'date', date: '2026-10-20' } } }));
    const conflict = await client.update({ id: task.id, expectedRevision: task.revision, changes: { title: '过期草稿' } });
    if (!conflict.ok && conflict.error.code === 'CONFLICT') {
      console.log('保留本地草稿，重新读取：', unwrap(await client.get({ id: task.id })).title);
    }
    const completed = unwrap(await client.setCompleted({ id: task.id, expectedRevision: edited.revision, completed: true }));
    console.log('已完成：', unwrap(await client.list({ status: 'completed' })).items.length);
    const reopened = unwrap(await client.setCompleted({ id: task.id, expectedRevision: completed.revision, completed: false }));
    console.log('撤销完成：', reopened.status, reopened.completedAt);
    const unavailable = createMockTasksClient({ failure: 'STORAGE_UNAVAILABLE' });
    console.log('存储失败场景：', await unavailable.list());
  } finally {
    unsubscribe();
  }
}
