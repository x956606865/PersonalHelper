import type { Task } from '../contracts/tasks';
import type { Milestone } from '../contracts/milestones';
import type { MockWorkspaceOptions } from './workspace';

export const sampleScheduleContext = { date: '2026-10-19', timeZone: 'Asia/Taipei' } as const;

/** Stable mixed-source data for Today and Calendar; query using sampleScheduleContext. */
export function sampleScheduleWorkspace(): MockWorkspaceOptions {
  const id = (n: number) => `96000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const date = sampleScheduleContext.date, timestamp = `${date}T05:00:00.000Z`, yesterday = '2026-10-18';
  const common = { createdAt: timestamp, updatedAt: timestamp, revision: 1 };
  const day = (date: string) => ({ kind: 'date' as const, date });
  const task = (n: number, title: string, changes: Partial<Task> = {}): Task => ({ ...common, id: id(n), title,
    projectId: id(1), listIds: [], subtasks: [], planned: null, due: null, recurrence: null,
    canUndoRecurrence: false, source: null, status: 'open', completedAt: null, ...changes } as Task);
  const milestone = (n: number, title: string, changes: Partial<Milestone> = {}): Milestone => ({ ...common, id: id(n), title,
    projectId: id(1), taskIds: [], targetDate: date, status: 'open', achievedAt: null, ...changes } as Milestone);
  const recurrence: NonNullable<Task['recurrence']> = {
    rule: { mode: 'fixed', anchor: 'planned', schedule: { unit: 'day', interval: 1 }, end: { kind: 'count', count: 2 } },
    anchorDate: date, anchorTime: null, companion: null, scheduledDate: date, completedCount: 0, ended: false,
  };
  return {
    now: () => timestamp, timeZone: () => sampleScheduleContext.timeZone,
    initialProjects: [
      { ...common, id: id(1), name: '今日发布', category: 'software', status: 'active', archivedAt: null },
      { ...common, id: id(2), name: '归档项目', category: 'software', status: 'archived', archivedAt: timestamp },
    ],
    initialTasks: [
      task(11, '计划与截止合并', { planned: { kind: 'datetime', instant: `${date}T01:00:00.000Z`, timeZone: 'Asia/Shanghai' }, due: day(date) }),
      task(12, '昨天计划今天截止', { planned: day(yesterday), due: day(date) }),
      task(13, '未完成旧任务', { due: day('2026-10-17') }),
      task(14, '今天完成的无日期任务', { status: 'completed', completedAt: timestamp }),
      task(15, '提前完成的未来任务', { planned: day('2026-10-25'), status: 'completed', completedAt: timestamp }),
      task(16, '重复任务当前记录', { planned: day(date), recurrence }),
      task(17, '已结束重复任务当前记录', { planned: day(date), status: 'completed', completedAt: timestamp,
        recurrence: { ...recurrence, rule: { ...recurrence.rule, end: { kind: 'count', count: 1 } }, completedCount: 1, ended: true } }),
      task(18, '归档项目任务', { projectId: id(2), due: day(date) }),
      task(19, '无项目任务', { projectId: null, due: day(date) }),
    ],
    initialCalendarEvents: [
      { ...common, recurrence: null, id: id(21), projectId: null, title: '跨日全天日程', markdown: '全天包含末日。', images: [],
        time: { kind: 'all-day', startDate: date, endDate: '2026-10-20' } },
      { ...common, recurrence: null, id: id(22), projectId: id(1), title: '午夜结束的日程', markdown: '终点不包含，因此只占 19 日。', images: [],
        time: { kind: 'timed', startInstant: `${date}T15:00:00.000Z`, endInstant: `${date}T16:00:00.000Z`, timeZone: 'Asia/Taipei' } },
      { ...common, recurrence: null, id: id(23), projectId: id(2), title: '归档项目日程', markdown: '', images: [],
        time: { kind: 'all-day', startDate: date, endDate: date } },
    ],
    initialMilestones: [
      milestone(31, '提前达成的今日目标', { status: 'achieved', achievedAt: `${yesterday}T05:00:00.000Z` }),
      milestone(32, '今天补达成的旧目标', { targetDate: yesterday, status: 'achieved', achievedAt: timestamp }),
      milestone(33, '未达成的旧目标', { targetDate: '2026-10-17' }),
      milestone(34, '无目标日期的达成记录', { targetDate: null, status: 'achieved', achievedAt: timestamp }),
      milestone(35, '提前达成的未来目标', { targetDate: '2026-10-21', status: 'achieved', achievedAt: timestamp }),
      milestone(36, '归档项目目标', { projectId: id(2) }),
    ],
  };
}
