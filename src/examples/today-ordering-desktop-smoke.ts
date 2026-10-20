import type { ReiPanelBridge } from '../contracts/desktop';
import type { TaskSmokeClient, TaskSmokeReport } from '../contracts/task-smoke';
import type { Result } from '../contracts/result';
import type { TodaySnapshot } from '../contracts/schedule';
import { createTodayOrderingExample } from './today-ordering-client';

type Bridge = Pick<Extract<ReiPanelBridge, { mode: 'tasks' }>, 'tasks' | 'projects' | 'taskNotes' | 'schedule' | 'todayOrdering'>;
const id = (n: number) => `98300000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const context = { date: '2027-02-15', timeZone: 'UTC' }, day = { kind: 'date' as const, date: context.date };
const projectId = id(10), attachmentId = id(20), repeatId = id(4);
const take = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(JSON.stringify(result.error)); return result.value; };
const ids = (snapshot: TodaySnapshot) => snapshot.todayTasks.map(entry => entry.task.id);
const equal = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

export async function runTodayOrderingDesktopSmoke(c: Bridge, testing: TaskSmokeClient): Promise<TaskSmokeReport> {
  const checks: string[] = [], orders = new Set<number>(), sources = new Map<string, number>();
  const check = (name: string, yes: boolean) => { if (!yes) throw new Error(name); checks.push('today ordering: ' + name); };
  let wake = () => {}, timer: ReturnType<typeof setTimeout> | undefined;
  const wait = (predicate: () => boolean) => new Promise<void>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Today ordering notification timed out')), 12_000);
    wake = () => { if (predicate()) { clearTimeout(timer); resolve(); } }; wake();
  });
  const off = c.schedule.subscribe(event => {
    if (event.type === 'today-ordering.changed' && event.date === context.date && event.timeZone === context.timeZone) orders.add(event.revision);
    if (event.type === 'task.changed') sources.set(event.taskId, event.revision);
    if (event.type === 'project.changed') sources.set(event.projectId, event.revision);
    wake();
  });
  const read = async () => take(await c.schedule.today(context));
  const sourceRecords = async () => Promise.all([1, 2, 3, 4].map(async n => take(await c.tasks.get({ id: id(n) }))));
  const verifySources = async () => {
    const task = take(await c.tasks.get({ id: id(1) })), repeat = take(await c.tasks.get({ id: repeatId }));
    const note = take(await c.taskNotes.get({ taskId: repeatId }));
    check('dates, completion, recurrence and attachment references are preserved',
      task.revision === 3 && task.status === 'open' && equal(task.planned, day)
      && task.due?.kind === 'datetime' && task.due.instant === '2027-02-15T18:30:17.123Z'
      && task.due.timeZone === 'Asia/Taipei'
      && repeat.revision === 6 && repeat.status === 'open' && repeat.recurrence?.completedCount === 0
      && !repeat.canUndoRecurrence && note.attachments[0]?.id === attachmentId
      && note.markdown.includes(`attachment:${attachmentId}`));
    const preview = take(await c.taskNotes.getPreview({ taskId: repeatId, attachmentId }));
    check('managed attachment remains accessible', preview.url.startsWith('reipanel-asset:'));
  };
  try {
    if (testing.run === 2) {
      const snapshot = await read();
      check('saved order and hidden restoration survive full process restart',
        snapshot.taskOrder.revision === 2 && equal(ids(snapshot), [id(2), id(1), id(3), id(4)]));
      await verifySources();
    }
    if (testing.role === 'observer') {
      await testing.observerReady('today-ordering');
      if (testing.run === 1) await wait(() => sources.get(repeatId) === 5);
      const captured = await read();
      await testing.observerReady('today-ordering-captured');
      if (testing.run === 1) {
        await wait(() => orders.has(1));
        check('observer receives ordering event and reads the committed permutation',
          equal(ids(await read()), [id(3), id(1), id(2)]));
        const stale = await c.todayOrdering.reorder({ ...context, expectedRevision: captured.taskOrder.revision, taskIds: ids(captured) });
        check('observer stale revision is rejected', !stale.ok && stale.error.code === 'TODAY_ORDERING_CONFLICT' && stale.error.reason === 'revision');
        await testing.observerReady('today-ordering-saved');
        await wait(() => orders.has(2));
        check('hidden task keeps its slot while visible tasks are reordered', equal(ids(await read()), [id(2), id(3)]));
        await testing.observerReady('today-ordering-hidden');
        await wait(() => sources.get(id(1)) === 3);
        check('restored task returns to its retained position', equal(ids(await read()), [id(2), id(1), id(3)]));
        await testing.observerReady('today-ordering-restored');
        await wait(() => sources.get(repeatId) === 6);
        check('recurrence undo still works after actual ordering writes', equal(ids(await read()), [id(2), id(1), id(3), id(4)]));
        await verifySources();
        await testing.observerReady('today-ordering-final');
      } else {
        await wait(() => sources.get(id(5)) === 1);
        const stale = await c.todayOrdering.reorder({ ...context, expectedRevision: captured.taskOrder.revision, taskIds: ids(captured) });
        check('new membership rejects a stale complete permutation without changing the order',
          !stale.ok && stale.error.code === 'TODAY_ORDERING_CONFLICT' && stale.error.reason === 'membership'
          && (await read()).taskOrder.revision === 2);
        const beforeArchive = await read();
        await testing.observerReady('today-ordering-saved');
        await wait(() => sources.get(projectId) === 2);
        const archived = await c.todayOrdering.reorder({ ...context, expectedRevision: 2, taskIds: ids(beforeArchive) });
        check('archive membership conflict does not partially save',
          !archived.ok && archived.error.code === 'TODAY_ORDERING_CONFLICT' && archived.error.reason === 'membership'
          && ids(await read()).length === 0 && (await read()).taskOrder.revision === 2);
        await testing.observerReady('today-ordering-hidden');
        await wait(() => sources.get(projectId) === 3);
        check('restoration retains saved IDs and appends new tasks',
          equal(ids(await read()), [id(2), id(1), id(3), id(4), id(5)]));
        await testing.observerReady('today-ordering-restored');
      }
    } else {
      await testing.waitForObserver('today-ordering');
      if (testing.run === 1) {
        take(await c.projects.create({ id: projectId, name: '今日排序验证' }));
        for (let n = 1; n <= 4; n++) take(await c.tasks.create({ id: id(n), title: `排序 ${n}`, projectId, planned: day,
          ...(n === 1 ? { due: { kind: 'datetime' as const, instant: '2027-02-15T18:30:17.123Z', timeZone: 'Asia/Taipei' } } : {}) }));
        const chosen = take(await c.taskNotes.chooseFiles()).files[0]!;
        const imported = take(await c.taskNotes.importAttachment({ taskId: repeatId, expectedRevision: 1, attachmentId, selectionId: chosen.selectionId }));
        const note = take(await c.taskNotes.save({ taskId: repeatId, expectedRevision: imported.note.revision, markdown: `![保留](attachment:${attachmentId})` })).note;
        const repeat = take(await c.tasks.setRecurrence({ id: repeatId, expectedRevision: note.revision,
          rule: { mode: 'fixed', anchor: 'planned', schedule: { unit: 'day', interval: 1 }, end: { kind: 'count', count: 3 } } }));
        take(await c.tasks.setCompleted({ id: repeatId, expectedRevision: repeat.revision, completed: true }));
        await testing.waitForObserver('today-ordering-captured');
        const before = await sourceRecords(), beforeNote = take(await c.taskNotes.get({ taskId: repeatId }));
        const view = createTodayOrderingExample(c, context);
        try {
          await view.ready; view.begin(); view.preview([id(3), id(1), id(2)]); take((await view.submit())!);
          check('public client example saves through real preload', view.getState().phase === 'saved');
        } finally { view.dispose(); }
        check('ordering leaves every task and note byte-for-byte unchanged', equal(await sourceRecords(), before)
          && equal(take(await c.taskNotes.get({ taskId: repeatId })), beforeNote));
        await testing.waitForObserver('today-ordering-saved');
        take(await c.tasks.setCompleted({ id: id(1), expectedRevision: 1, completed: true }));
        const hiddenSources = await sourceRecords();
        take(await c.todayOrdering.reorder({ ...context, expectedRevision: 1, taskIds: [id(2), id(3)] }));
        check('hidden-task sorting preserves source and recurrence undo state', equal(await sourceRecords(), hiddenSources));
        await testing.waitForObserver('today-ordering-hidden');
        take(await c.tasks.setCompleted({ id: id(1), expectedRevision: 2, completed: false }));
        await testing.waitForObserver('today-ordering-restored');
        take(await c.tasks.undoRecurrenceCompletion({ id: repeatId, expectedRevision: 5 }));
        await testing.waitForObserver('today-ordering-final');
        await verifySources();
        check('driver reads the restored final order', equal(ids(await read()), [id(2), id(1), id(3), id(4)]));
        check('date and literal time-zone contexts remain independent',
          take(await c.schedule.today({ ...context, timeZone: 'Etc/UTC' })).taskOrder.revision === 0
          && take(await c.schedule.today({ ...context, date: '2027-02-16' })).taskOrder.revision === 0);
      } else {
        await testing.waitForObserver('today-ordering-captured');
        take(await c.tasks.create({ id: id(5), title: '新任务', planned: day, projectId }));
        await testing.waitForObserver('today-ordering-saved');
        take(await c.projects.setArchived({ id: projectId, expectedRevision: 1, archived: true }));
        await testing.waitForObserver('today-ordering-hidden');
        take(await c.projects.setArchived({ id: projectId, expectedRevision: 2, archived: false }));
        await testing.waitForObserver('today-ordering-restored');
        check('new task appends after persisted order without a sorting write',
          equal(ids(await read()), [id(2), id(1), id(3), id(4), id(5)]) && (await read()).taskOrder.revision === 2);
      }
    }
    return { passed: true, checks };
  } catch (error) { return { passed: false, checks, error: error instanceof Error ? error.message : String(error) }; }
  finally { clearTimeout(timer); off(); }
}
