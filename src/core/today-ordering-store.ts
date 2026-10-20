import type Database from 'better-sqlite3';
import { revisionSchema, success, validate } from '../contracts/result';
import type { Result } from '../contracts/result';
import { reorderTodayTasksSchema, todayTaskIdsSchema } from '../contracts/today-ordering';
import type { TodayOrderingContext, TodayOrderingResult } from '../contracts/today-ordering';
import type { ResourcePorts } from './project-resource-ports';
import type { ScheduleStore } from './schedule-store';
import { prepareTodayTaskOrder } from './today-ordering';
import type { TodayOrderingRecord } from './today-ordering';

/** Caller owns the read/write snapshot. Reads never create or prune preferences. */
export function readTodayTaskOrder(db: Database.Database, context: TodayOrderingContext): TodayOrderingRecord {
  const row = db.prepare('SELECT task_ids_json,revision FROM today_task_orders WHERE date=? AND time_zone=?')
    .get(context.date, context.timeZone) as { task_ids_json: string; revision: number } | undefined;
  return row ? { revision: revisionSchema.parse(row.revision), taskIds: todayTaskIdsSchema.parse(JSON.parse(row.task_ids_json)) }
    : { revision: 0, taskIds: [] };
}

export class TodayOrderingStore {
  constructor(private readonly ports: ResourcePorts, private readonly schedule: Pick<ScheduleStore, 'today'>) {}

  reorder(input: unknown): Result<TodayOrderingResult> {
    const parsed = validate(reorderTodayTasksSchema, input); if (!parsed.ok) return parsed;
    const value = parsed.value, context = { date: value.date, timeZone: value.timeZone };
    return this.ports.transaction((markWrite, events) => {
      const today = this.schedule.today(context); if (!today.ok) return today;
      const saved = readTodayTaskOrder(this.ports.db, context);
      const prepared = prepareTodayTaskOrder(value, today.value.todayTasks.map(entry => entry.task.id), saved);
      if (!prepared.ok) return prepared;
      const { changed, order } = prepared.value;
      if (changed) {
        markWrite();
        this.ports.db.prepare(`INSERT INTO today_task_orders(date,time_zone,task_ids_json,revision) VALUES(?,?,?,?)
          ON CONFLICT(date,time_zone) DO UPDATE SET task_ids_json=excluded.task_ids_json,revision=excluded.revision`)
          .run(value.date, value.timeZone, JSON.stringify(order.taskIds), order.revision);
        events.push({ type: 'today-ordering.changed', ...context, revision: order.revision });
      }
      return success({ ...context, revision: order.revision, taskIds: value.taskIds });
    });
  }
}
