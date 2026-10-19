import type { Task, Subtask } from '../contracts/tasks';
import { sampleTasks } from './task-fixtures';

/** Empty, partly completed and fully completed ordinary tasks; fresh data on every call. */
export function sampleSubtaskTasks(): Task[] {
  const tasks = sampleTasks();
  const timestamp = '2026-10-19T00:30:00.000Z';
  const child = (id: string, title: string, completed: boolean): Subtask => ({ id, title,
    createdAt: timestamp, updatedAt: timestamp,
    ...(completed ? { status: 'completed', completedAt: timestamp } : { status: 'open', completedAt: null }) });
  tasks[1] = { ...tasks[1]!, subtasks: [
    child('60000000-0000-4000-8000-000000000001', '核对设备型号', true),
    child('60000000-0000-4000-8000-000000000002', '联系维修点', false),
  ] };
  tasks[2] = { ...tasks[2]!, subtasks: [child('60000000-0000-4000-8000-000000000003', '确认日程', true)] };
  return tasks;
}
