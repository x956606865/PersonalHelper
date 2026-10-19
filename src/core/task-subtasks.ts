import { success } from '../contracts/result';
import type { Result } from '../contracts/result';
import type { Subtask, Task } from '../contracts/tasks';

export type SubtaskAction =
  | { kind: 'create'; subtaskId: string; title: string }
  | { kind: 'update'; subtaskId: string; title: string }
  | { kind: 'complete'; subtaskId: string; completed: boolean }
  | { kind: 'delete'; subtaskId: string }
  | { kind: 'reorder'; subtaskIds: string[] };

export function subtaskError(code: 'SUBTASK_NOT_FOUND' | 'SUBTASK_ALREADY_EXISTS', taskId: string, subtaskId: string): Result<never> {
  return { ok: false, error: { code, taskId, subtaskId, writeOutcome: 'not_committed',
    message: code === 'SUBTASK_NOT_FOUND' ? '此父任务下没有该子任务。' : '此子任务 ID 已存在，请重新读取父任务。' } };
}

function completeSubtask(item: Subtask, completed: boolean, timestamp: string): Subtask {
  if ((item.status === 'completed') === completed) return item;
  return { ...item, updatedAt: timestamp, ...(completed
    ? { status: 'completed', completedAt: timestamp } : { status: 'open', completedAt: null }) };
}

function withCompletion(task: Task, completed: boolean, timestamp: string): Task {
  if ((task.status === 'completed') === completed) return task;
  return { ...task, ...(completed ? { status: 'completed', completedAt: timestamp } : { status: 'open', completedAt: null }) };
}

/** Parent commands change all children only when the parent's state changes. */
export function changeTaskCompletion(task: Task, completed: boolean, timestamp: string): Task {
  if ((task.status === 'completed') === completed) return task;
  return withCompletion({ ...task, subtasks: task.subtasks.map((item) => completeSubtask(item, completed, timestamp)) }, completed, timestamp);
}

/** Pure ordinary-task rules, shared by SQLite and the browser Mock. Revisions are saved by the caller. */
export function changeSubtasks(task: Task, action: SubtaskAction, timestamp: string): Result<Task> {
  let items = task.subtasks;
  if (action.kind === 'reorder') {
    const byId = new Map(items.map((item) => [item.id, item]));
    if (action.subtaskIds.length !== items.length || new Set(action.subtaskIds).size !== items.length
      || action.subtaskIds.some((id) => !byId.has(id))) return { ok: false, error: {
      code: 'VALIDATION_ERROR', writeOutcome: 'not_committed', message: '请提交当前父任务下全部子任务的完整顺序。',
      issues: [{ field: 'subtaskIds', message: '顺序必须包含全部现有子任务且每个 ID 只出现一次。' }],
    } };
    items = action.subtaskIds.map((id) => byId.get(id)!);
  } else if (action.kind === 'create') {
    if (items.some((item) => item.id === action.subtaskId)) return subtaskError('SUBTASK_ALREADY_EXISTS', task.id, action.subtaskId);
    items = [...items, { id: action.subtaskId, title: action.title, status: 'open', completedAt: null,
      createdAt: timestamp, updatedAt: timestamp }];
  } else {
    const index = items.findIndex((item) => item.id === action.subtaskId);
    if (index === -1) return subtaskError('SUBTASK_NOT_FOUND', task.id, action.subtaskId);
    const item = items[index]!;
    if (action.kind === 'delete') items = items.filter((_, position) => position !== index);
    else {
      const next: Subtask = action.kind === 'complete' ? completeSubtask(item, action.completed, timestamp)
        : item.title === action.title ? item : { ...item, title: action.title, updatedAt: timestamp };
      items = items.map((value, position) => position === index ? next : value);
    }
  }
  const next = { ...task, subtasks: items };
  // Removing the last child preserves state; an empty checklist never completes an open task.
  return success(items.length ? withCompletion(next, items.every((item) => item.status === 'completed'), timestamp) : next);
}
