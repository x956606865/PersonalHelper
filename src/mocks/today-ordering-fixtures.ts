import type { TasksClient, Task } from '../contracts/tasks';
import { newTaskId } from '../contracts/result';
export const todayOrderingExampleContext = { date: '2026-10-20', timeZone: 'Asia/Taipei' };
export async function createTodayOrderingFixtures(clients: { tasks: TasksClient }): Promise<Task[]> {
  const tasks: Task[] = [];
  for (const title of ['整理资料', '编写方案', '核对结果']) {
    const result = await clients.tasks.create({ id: newTaskId(), title,
      planned: { kind: 'date', date: todayOrderingExampleContext.date } });
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    tasks.push(result.value);
  }
  return tasks;
}
