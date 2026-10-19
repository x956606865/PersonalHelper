import type { TasksClient } from '../contracts/tasks';
import type { TaskSmokeClient, TaskSmokeReport } from '../contracts/task-smoke';
import type { Result } from '../contracts/result';

const taskId = '30000000-0000-4000-8000-000000000002';
const childA = '30000000-0000-4000-8000-000000000301';
const childB = '30000000-0000-4000-8000-000000000302';
const temporary = (run: number) => '30000000-0000-4000-8000-00000000040' + run;
const take = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(JSON.stringify(result.error)); return result.value; };

/** Executed only on the two isolated smoke-test windows, through the actual preload. */
export async function runSubtasksDesktopSmoke(tasks: TasksClient, testing: TaskSmokeClient): Promise<TaskSmokeReport> {
  const checks: string[] = [];
  const check = (name: string, passed: boolean) => { if (!passed) throw new Error(name); checks.push(name); };
  let off = () => {}; let timer: ReturnType<typeof setTimeout> | undefined;
  const revisions: number[] = [];
  const wantedTitle = (testing.role === 'observer' ? 'driver-children-' : 'observer-children-') + testing.run;
  try {
    let reached!: () => void; let fail!: (error: unknown) => void;
    const arrived = new Promise<void>((resolve, reject) => {
      reached = resolve; fail = reject; timer = setTimeout(() => reject(new Error('Subtask cross-window event timed out.')), 12_000);
    });
    void arrived.catch(() => {});
    off = tasks.subscribe((event) => {
      if (event.taskId !== taskId) return;
      revisions.push(event.revision);
      if (event.reason !== 'subtasks') return;
      void tasks.get({ id: taskId }).then((result) => {
        if (take(result).subtasks.some((item) => item.id === childA && item.title === wantedTitle)) reached();
      }).catch(fail);
    });
    if (testing.role === 'observer') {
      await testing.observerReady('subtasks'); await arrived;
      const task = take(await tasks.get({ id: taskId }));
      check('observer reads a coherent parent and ordered child snapshot after notification', task.status === 'open'
        && task.subtasks.length === 2 && task.subtasks[0]!.id === childB && task.subtasks[0]!.status === 'completed'
        && task.subtasks[1]!.id === childA && task.subtasks[1]!.status === 'open');
      check('child changes refresh the parent in project Inbox', take(await tasks.list({ view: { kind: 'inbox', projectId: task.projectId } })).items
        .some((item) => item.id === task.id && item.revision === task.revision && item.subtasks.length === 2));
      off(); const count = revisions.length;
      const saved = take(await tasks.updateSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: childA,
        title: 'observer-children-' + testing.run }));
      check('observer edits a child using the parent revision', saved.revision === task.revision + 1);
      take(await tasks.get({ id: taskId })); check('child notifications stop after unsubscribe', revisions.length === count);
    } else {
      await testing.waitForObserver('subtasks');
      let task = take(await tasks.get({ id: taskId }));
      if (testing.run === 1) {
        check('existing task starts with an empty checklist', task.subtasks.length === 0);
        task = take(await tasks.createSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: childA, title: '  步骤 A  ' }));
        task = take(await tasks.createSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: childB, title: '步骤 B' }));
        check('child creation appends normalized steps without duplicating top-level tasks', task.subtasks[0]!.title === '步骤 A'
          && take(await tasks.list({ status: 'all', includeArchived: true })).items.length === 2);
        task = take(await tasks.reorderSubtasks({ id: task.id, expectedRevision: task.revision, subtaskIds: [childB, childA] }));
      } else check('child order, completion and observer edit survive a complete process restart', task.subtasks[0]!.id === childB
        && task.subtasks[0]!.status === 'completed' && task.subtasks[1]!.id === childA
        && task.subtasks[1]!.title === 'observer-children-1' && task.subtasks[1]!.status === 'open');
      const staleRevision = task.revision;
      task = take(await tasks.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true }));
      check('parent completion commits all child states together', task.status === 'completed' && task.subtasks.every((item) => item.status === 'completed'));
      const stale = await tasks.deleteSubtask({ id: task.id, expectedRevision: staleRevision, subtaskId: childA });
      check('stale child deletion is rejected over IPC', !stale.ok && stale.error.code === 'CONFLICT');
      task = take(await tasks.setCompleted({ id: task.id, expectedRevision: task.revision, completed: false }));
      check('parent undo resets all children', task.status === 'open' && task.subtasks.every((item) => item.status === 'open' && item.completedAt === null));
      for (const subtaskId of [childA, childB]) task = take(await tasks.setSubtaskCompleted({ id: task.id, expectedRevision: task.revision, subtaskId, completed: true }));
      check('last child completion completes the parent over IPC', task.status === 'completed');
      task = take(await tasks.createSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: temporary(testing.run), title: '追加步骤' }));
      check('adding an unfinished child reopens the parent', task.status === 'open');
      task = take(await tasks.deleteSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: temporary(testing.run) }));
      check('deleting the only unfinished child completes the parent', task.status === 'completed' && task.subtasks.length === 2);
      task = take(await tasks.setSubtaskCompleted({ id: task.id, expectedRevision: task.revision, subtaskId: childA, completed: false }));
      const invalid = await tasks.reorderSubtasks({ id: task.id, expectedRevision: task.revision, subtaskIds: [childA] });
      check('partial child order cannot discard a step', !invalid.ok && invalid.error.code === 'VALIDATION_ERROR');
      task = take(await tasks.updateSubtask({ id: task.id, expectedRevision: task.revision, subtaskId: childA, title: 'driver-children-' + testing.run }));
      await arrived;
      check('driver receives the observer child edit', take(await tasks.get({ id: task.id })).subtasks.some((item) => item.id === childA && item.title === wantedTitle));
      check('child operations preserve monotonic parent event revisions', revisions.every((revision, index) => index === 0 || revision > revisions[index - 1]!));
    }
    return { passed: true, checks };
  } catch (error) { return { passed: false, checks, error: error instanceof Error ? error.message : String(error) }; }
  finally { clearTimeout(timer); off(); }
}
