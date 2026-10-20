import type { TasksClient, Task } from '../contracts/tasks';
import type { Result } from '../contracts/result';
import type { TaskSmokeClient, TaskSmokeReport } from '../contracts/task-smoke';

const targetId = '30000000-0000-4000-8000-000000000001';
const secondId = '30000000-0000-4000-8000-000000000002';
const take = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(JSON.stringify(result.error)); return result.value; };

/** Runs only with the explicit smoke capability; all calls cross the actual sandboxed preload. */
export async function runTaskDesktopSmoke(client: TasksClient, testing: TaskSmokeClient): Promise<TaskSmokeReport> {
  const checks: string[] = [];
  const check = (name: string, passed: boolean) => { if (!passed) throw new Error(name); checks.push(name); };
  let unsubscribe = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const driverRevision = testing.run === 1 ? 4 : 7;
    const observerRevision = driverRevision + 1;
    const received: number[] = [];
    const awaitedRevision = testing.role === 'driver' ? observerRevision : driverRevision;
    let reached!: () => void;
    const eventArrived = new Promise<void>((resolve, reject) => {
      reached = resolve; timer = setTimeout(() => reject(new Error('Cross-window event did not arrive.')), 12_000);
    });
    // Ensure an early test failure cannot leave an unhandled rejection behind.
    void eventArrived.catch(() => {});
    unsubscribe = client.subscribe((event) => {
      if (event.taskId !== targetId) return;
      received.push(event.revision);
      if (event.revision === awaitedRevision) reached();
    });
    if (testing.role === 'observer') {
      await testing.observerReady();
      await eventArrived;
      const task = take(await client.get({ id: targetId }));
      check('observer re-queries the committed task after cross-window notification', task.revision === driverRevision && task.status === 'open');
      unsubscribe();
      const eventCount = received.length;
      const saved = take(await client.update({ id: targetId, expectedRevision: task.revision,
        changes: { title: testing.run === 1 ? '观察窗口写回' : '观察窗口再次写回' } }));
      check('observer can write through the same preload contract', saved.revision === observerRevision);
      take(await client.get({ id: targetId }));
      check('unsubscribed renderer listener receives no later notifications', received.length === eventCount);
    } else {
      await testing.waitForObserver();
      let task: Task;
      if (testing.run === 1) {
        check('initial database has no task rows', take(await client.list({ status: 'all' })).items.length === 0);
        task = take(await client.create({ id: targetId, title: '  桌面真实任务  ',
          planned: { kind: 'date', date: '2026-10-21' }, due: { kind: 'datetime', instant: '2026-10-19T07:00:00.000Z', timeZone: 'Asia/Taipei' } }));
        check('create validates, trims and saves independent task dates', task.title === '桌面真实任务' && task.revision === 1);
        const duplicate = await client.create({ id: targetId, title: '不会覆盖' });
        check('same task ID cannot create a duplicate', !duplicate.ok && duplicate.error.code === 'ALREADY_EXISTS');
        take(await client.create({ id: secondId, title: '分页检查' }));
        const page = take(await client.list({ limit: 1 }));
        const next = take(await client.list({ limit: 1, cursor: page.nextCursor }));
        check('IPC pagination returns both rows once', page.items.length === 1 && next.items.length === 1 && page.items[0]!.id !== next.items[0]!.id && next.nextCursor === null);
        const invalid = await client.update({ id: targetId, expectedRevision: 1, changes: { priority: 'high' } } as never);
        check('unknown fields are rejected at the bridge', !invalid.ok && invalid.error.code === 'VALIDATION_ERROR');
        task = take(await client.update({ id: targetId, expectedRevision: 1, changes: { title: '已编辑' } }));
      } else {
        task = take(await client.get({ id: targetId }));
        check('task survives a separate Electron process restart', task.title === '观察窗口写回' && task.revision === 5 && task.status === 'open');
        check('restart preserves all twelve parent tasks and both date shapes', take(await client.list({ status: 'all' })).items.length === 12
          && task.planned?.kind === 'date' && task.due?.kind === 'datetime');
      }
      const oldRevision = task.revision;
      const completed = take(await client.setCompleted({ id: targetId, expectedRevision: task.revision, completed: true }));
      const repeated = take(await client.setCompleted({ id: targetId, expectedRevision: completed.revision, completed: true }));
      check('same-state completion preserves the first timestamp and revision', repeated.completedAt === completed.completedAt && repeated.revision === completed.revision);
      check('completed query returns the completed task', take(await client.list({ status: 'completed' })).items.some((item) => item.id === targetId));
      const stale = await client.update({ id: targetId, expectedRevision: oldRevision, changes: { title: '过期草稿' } });
      check('stale writes return CONFLICT', !stale.ok && stale.error.code === 'CONFLICT');
      const reopened = take(await client.setCompleted({ id: targetId, expectedRevision: completed.revision, completed: false }));
      check('reopening clears completion and preserves planned date', reopened.completedAt === null && reopened.planned?.kind === 'date' && reopened.planned.date === '2026-10-21');
      await eventArrived;
      const fromObserver = take(await client.get({ id: targetId }));
      check('driver observes and re-queries the other window write', fromObserver.revision === observerRevision);
      check('task notifications preserve revision order', received.every((revision, i) => i === 0 || revision > received[i - 1]!));
    }
    return { passed: true, checks };
  } catch (error) { return { passed: false, checks, error: error instanceof Error ? error.message : String(error) }; }
  finally { clearTimeout(timer); unsubscribe(); }
}
