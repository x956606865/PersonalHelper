import type { TodayTaskEntry } from '../contracts/schedule';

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
