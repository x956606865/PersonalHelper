import type { Task } from '../contracts/tasks';

/** Each call returns fresh data; all timestamps are fixed for reproducible UI states. */
export function sampleTasks(): Task[] {
  return [
    {
      id: '10000000-0000-4000-8000-000000000001', title: '整理本周的阅读计划',
      planned: { kind: 'date', date: '2026-10-19' }, due: null,
      projectId: null, listIds: [], subtasks: [], recurrence: null, canUndoRecurrence: false, source: null,
      status: 'open', completedAt: null, revision: 1,
      createdAt: '2026-10-18T01:00:00.000Z', updatedAt: '2026-10-18T01:00:00.000Z',
    },
    {
      id: '10000000-0000-4000-8000-000000000002', title: '预约设备维修',
      planned: null, due: { kind: 'datetime', instant: '2026-10-20T07:00:00.000Z', timeZone: 'Asia/Taipei' },
      projectId: null, listIds: [], subtasks: [], recurrence: null, canUndoRecurrence: false, source: null,
      status: 'open', completedAt: null, revision: 1,
      createdAt: '2026-10-18T02:00:00.000Z', updatedAt: '2026-10-18T02:00:00.000Z',
    },
    {
      id: '10000000-0000-4000-8000-000000000003', title: '确认本周安排',
      planned: null, due: null,
      projectId: null, listIds: [], subtasks: [], recurrence: null, canUndoRecurrence: false, source: null,
      status: 'completed', completedAt: '2026-10-19T00:30:00.000Z', revision: 2,
      createdAt: '2026-10-18T03:00:00.000Z', updatedAt: '2026-10-19T00:30:00.000Z',
    },
  ];
}
