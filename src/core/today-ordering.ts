import type { TodayTaskEntry } from '../contracts/schedule';
import { success } from '../contracts/result';
import type { Result } from '../contracts/result';
import type { ReorderTodayTasksInput } from '../contracts/today-ordering';

export interface TodayOrderingRecord { revision: number; taskIds: string[] }

/** The input entries already have the default Today order. Missing saved IDs stay hidden. */
export function orderTodayTasks(entries: TodayTaskEntry[], savedIds: readonly string[]): TodayTaskEntry[] {
  const remaining = new Map(entries.map(entry => [entry.task.id, entry]));
  const ordered: TodayTaskEntry[] = [];
  for (const id of savedIds) {
    const entry = remaining.get(id);
    if (entry) { ordered.push(entry); remaining.delete(id); }
  }
  return [...ordered, ...remaining.values()];
}

/** Validated complete visible permutation replaces only visible slots, retaining every hidden slot. */
export function mergeTodayTaskOrder(savedIds: readonly string[], taskIds: readonly string[]): string[] {
  const visible = new Set(taskIds), recorded = new Set(savedIds);
  const slots = [...savedIds, ...taskIds.filter(id => !recorded.has(id))];
  let index = 0;
  return slots.map(id => visible.has(id) ? taskIds[index++]! : id);
}

/** Both backends call this inside their transaction, after obtaining the current full Today list. */
export function prepareTodayTaskOrder(input: ReorderTodayTasksInput, currentIds: string[], saved: TodayOrderingRecord):
Result<{ changed: boolean; order: TodayOrderingRecord }> {
  const current = new Set(currentIds);
  const reason = input.expectedRevision !== saved.revision ? 'revision'
    : input.taskIds.length !== current.size || input.taskIds.some(id => !current.has(id)) ? 'membership' : null;
  if (reason) return { ok: false, error: { code: 'TODAY_ORDERING_CONFLICT', writeOutcome: 'not_committed',
    message: '今日任务或保存顺序已变化，请重新读取后排序。', date: input.date, timeZone: input.timeZone,
    expectedRevision: input.expectedRevision, currentRevision: saved.revision, reason } };
  if (input.taskIds.every((id, index) => id === currentIds[index]))
    return success({ changed: false, order: saved });
  if (saved.revision === Number.MAX_SAFE_INTEGER) throw new Error('REVISION_LIMIT');
  return success({ changed: true, order: { revision: saved.revision + 1,
    taskIds: mergeTodayTaskOrder(saved.taskIds, input.taskIds) } });
}
