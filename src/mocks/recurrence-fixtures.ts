import type { Task } from '../contracts/tasks';
import type { MockWorkspaceOptions } from './workspace';
import { sampleTasks } from './task-fixtures';

/** Includes an active month-end series with a working undo, an ended series and completion-relative scheduling. */
export function sampleRecurrenceWorkspace(): MockWorkspaceOptions {
  const base = sampleTasks()[0]!;
  const before: Task = { ...base, title: '月末核对', revision: 2,
    planned: { kind: 'date', date: '2027-01-31' }, due: { kind: 'date', date: '2027-02-02' },
    recurrence: { rule: { mode: 'fixed', anchor: 'planned', schedule: { unit: 'month', interval: 1 }, end: { kind: 'never' } },
      anchorDate: '2027-01-31', anchorTime: null, companion: { dayOffset: 2, time: null }, scheduledDate: '2027-01-31', completedCount: 0, ended: false } };
  const active: Task = { ...before, revision: 3, planned: { kind: 'date', date: '2027-02-28' }, due: { kind: 'date', date: '2027-03-02' },
    recurrence: { ...before.recurrence!, scheduledDate: '2027-02-28', completedCount: 1 }, canUndoRecurrence: true };
  const ended: Task = { ...before, id: '70000000-0000-4000-8000-000000000002', title: '已结束的重复', status: 'completed', completedAt: base.updatedAt,
    recurrence: { ...before.recurrence!, rule: { ...before.recurrence!.rule, end: { kind: 'count', count: 1 } }, completedCount: 1, ended: true } };
  const relative: Task = { ...before, id: '70000000-0000-4000-8000-000000000003', title: '完成一周后再处理',
    recurrence: { ...before.recurrence!, rule: { ...before.recurrence!.rule, mode: 'after_completion', schedule: { unit: 'week', interval: 1 } } } };
  return { initialTasks: [active, ended, relative], initialRecurrenceUndo: [before], now: () => '2027-01-01T10:00:00.000Z', timeZone: () => 'UTC' };
}
