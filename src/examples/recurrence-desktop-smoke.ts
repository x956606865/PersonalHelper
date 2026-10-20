import type { TasksClient } from '../contracts/tasks';
import type { TaskSmokeClient, TaskSmokeReport } from '../contracts/task-smoke';
import type { Result } from '../contracts/result';

const id = '30000000-0000-4000-8000-000000000003';
const a = '30000000-0000-4000-8000-000000000501';
const b = '30000000-0000-4000-8000-000000000502';
const take = <T>(r: Result<T>): T => { if (!r.ok) throw new Error(JSON.stringify(r.error)); return r.value; };

/** Separate recurring task keeps earlier smoke phases independent and retains undo across launches. */
export async function runRecurrenceDesktopSmoke(tasks: TasksClient, testing: TaskSmokeClient): Promise<TaskSmokeReport> {
  const checks: string[] = [];
  const check = (name: string, yes: boolean) => { if (!yes) throw new Error(name); checks.push(name); };
  let off = () => {}; let timer: ReturnType<typeof setTimeout> | undefined;
  const revisions: number[] = [];
  try {
    const expected = testing.role === 'observer' ? (testing.run === 1 ? 6 : 12) : (testing.run === 1 ? 9 : 14);
    let reached!: () => void;
    const arrived = new Promise<void>((resolve, reject) => {
      reached = resolve; timer = setTimeout(() => reject(new Error('Recurrence event timed out.')), 12_000);
    });
    void arrived.catch(() => {});
    off = tasks.subscribe((event) => {
      if (event.taskId !== id) return;
      revisions.push(event.revision);
      if (event.revision === expected && event.reason === 'recurrence') reached();
    });
    if (testing.role === 'observer') {
      await testing.observerReady('recurrence'); await arrived;
      let task = take(await tasks.get({ id }));
      check('observer sees dates, recurrence count and undo in one committed snapshot', task.revision === expected && task.canUndoRecurrence
        && task.recurrence?.completedCount === (testing.run === 1 ? 1 : 3));
      task = take(await tasks.undoRecurrenceCompletion({ id, expectedRevision: task.revision }));
      check('observer undo restores previous count and child progress', task.status === 'open' && !task.canUndoRecurrence
        && task.recurrence?.completedCount === (testing.run === 1 ? 0 : 2)
        && task.subtasks[0]!.status === (testing.run === 1 ? 'completed' : 'open') && task.subtasks[1]!.status === 'open');
      off(); const before = revisions.length;
      task = take(await tasks.setCompleted({ id, expectedRevision: task.revision, completed: true }));
      if (testing.run === 1) task = take(await tasks.setCompleted({ id, expectedRevision: task.revision, completed: true }));
      check('observer writes the next occurrence through the same fixed preload contract', task.revision === (testing.run === 1 ? 9 : 14) && task.canUndoRecurrence);
      take(await tasks.get({ id })); check('recurrence notifications stop after unsubscribe', revisions.length === before);
    } else {
      await testing.waitForObserver('recurrence');
      let task;
      if (testing.run === 1) {
        task = take(await tasks.create({ id, title: '每月核对', planned: { kind: 'date', date: '2030-01-31' }, due: { kind: 'date', date: '2030-02-02' } }));
        for (const subtaskId of [a, b]) task = take(await tasks.createSubtask({ id, expectedRevision: task.revision, subtaskId, title: '核对步骤' }));
        task = take(await tasks.setSubtaskCompleted({ id, expectedRevision: task.revision, subtaskId: a, completed: true }));
        task = take(await tasks.setRecurrence({ id, expectedRevision: task.revision, rule: {
          mode: 'fixed', anchor: 'planned', schedule: { unit: 'month', interval: 1 }, end: { kind: 'count', count: 3 },
        } }));
        check('enabling recurrence preserves current dates and partial checklist progress', task.planned?.kind === 'date' && task.planned.date === '2030-01-31'
          && task.subtasks[0]!.status === 'completed' && task.subtasks[1]!.status === 'open');
        task = take(await tasks.setSubtaskCompleted({ id, expectedRevision: task.revision, subtaskId: b, completed: true }));
        check('last child advances parent and resets steps atomically over IPC', task.status === 'open' && task.revision === 6
          && task.planned?.kind === 'date' && task.planned.date === '2030-02-28' && task.due?.kind === 'date' && task.due.date === '2030-03-02'
          && task.subtasks.every((item) => item.status === 'open'));
      } else {
        task = take(await tasks.get({ id }));
        check('recurrence, original anchor, count and undo survive full process restart', task.revision === 9 && task.canUndoRecurrence
          && task.recurrence?.anchorDate === '2030-01-31' && task.recurrence.completedCount === 2
          && task.planned?.kind === 'date' && task.planned.date === '2030-03-31');
        task = take(await tasks.undoRecurrenceCompletion({ id, expectedRevision: task.revision }));
        check('persisted undo works after restart', task.recurrence?.completedCount === 1 && task.planned?.kind === 'date' && task.planned.date === '2030-02-28');
        task = take(await tasks.setCompleted({ id, expectedRevision: task.revision, completed: true }));
        task = take(await tasks.setCompleted({ id, expectedRevision: task.revision, completed: true }));
        check('last configured occurrence stays completed with completed steps', task.revision === 12 && task.status === 'completed'
          && task.recurrence?.ended === true && task.subtasks.every((item) => item.status === 'completed'));
      }
      const stale = await tasks.setCompleted({ id, expectedRevision: task.revision - 1, completed: true });
      check('stale occurrence commands cannot advance again', !stale.ok && stale.error.code === 'CONFLICT');
      await arrived;
      const saved = take(await tasks.get({ id }));
      check('driver receives observer recurrence writes and reads the final snapshot', saved.revision === expected && saved.canUndoRecurrence);
      check('recurrence produces no duplicate top-level tasks', take(await tasks.list({ status: 'all', includeArchived: true })).items.length === (testing.run === 1 ? 3 : 12));
      check('recurrence events have monotonically increasing task revisions', revisions.every((value, index) => index === 0 || value > revisions[index - 1]!));
    }
    return { passed: true, checks };
  } catch (error) { return { passed: false, checks, error: error instanceof Error ? error.message : String(error) }; }
  finally { clearTimeout(timer); off(); }
}
