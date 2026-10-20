import type { Result } from '../contracts/result';
import type { ScheduleChangedEvent, ScheduleClient, TodaySnapshot } from '../contracts/schedule';
import { reorderTodayTasksSchema, todayOrderingContextSchema } from '../contracts/today-ordering';
import type { ReorderTodayTasksInput, TodayOrderingClient, TodayOrderingContext, TodayOrderingResult } from '../contracts/today-ordering';
import { createMockWorkspaceClient } from '../mocks/workspace';
import { createTodayOrderingFixtures, todayOrderingExampleContext } from '../mocks/today-ordering-fixtures';
import type { TasksClient } from '../contracts/tasks';

export interface TodayOrderingClients { schedule: ScheduleClient; todayOrdering: TodayOrderingClient }
export interface TodayOrderingExampleState {
  phase: 'idle' | 'draft' | 'submitting' | 'saved' | 'rejected' | 'invalidated' | 'reconciling' | 'conflict' | 'unknown';
  loading: boolean;
  snapshot: Result<TodaySnapshot> | null;
  captured: TodaySnapshot | null;
  input: ReorderTodayTasksInput | null;
  write: Result<TodayOrderingResult> | null;
  readback: Result<TodaySnapshot> | null;
}
const sameContext = (left: TodayOrderingContext, right: TodayOrderingContext) =>
  left.date === right.date && left.timeZone === right.timeZone;
const taskIds = (snapshot: TodaySnapshot) => snapshot.todayTasks.map(entry => entry.task.id);
function sameBaseline(left: TodaySnapshot, right: TodaySnapshot): boolean {
  if (!sameContext(left, right) || left.taskOrder.revision !== right.taskOrder.revision
    || left.todayTasks.length !== right.todayTasks.length) return false;
  const current = new Map(right.todayTasks.map(entry => [entry.task.id, entry]));
  return left.todayTasks.every(entry => {
    const next = current.get(entry.task.id);
    return next && next.task.revision === entry.task.revision
      && next.project?.id === entry.project?.id && next.project?.revision === entry.project?.revision;
  });
}

/** UI-owned state: begin captures a successful full snapshot; preview accepts its complete permutation.
 * submit sends at most one write; recovery only reads. A new action must explicitly call begin again.
 * write/readback belong to the captured context; snapshot always belongs to the current context.
 */
export function createTodayOrderingExample(clients: TodayOrderingClients, initialContext: TodayOrderingContext,
  render: (state: TodayOrderingExampleState) => void = () => {}) {
  let context = todayOrderingContextSchema.parse(initialContext), queryGeneration = 0, disposed = false;
  let pendingRefresh = Promise.resolve(), pendingSave: Promise<Result<TodayOrderingResult> | undefined> | undefined;
  let invalidatedDuringSave = false;
  let state: TodayOrderingExampleState = { phase: 'idle', loading: false, snapshot: null, captured: null, input: null, write: null, readback: null };
  const getState = () => structuredClone(state);
  const publish = (changes: Partial<TodayOrderingExampleState>) => {
    state = { ...state, ...changes }; if (!disposed) render(getState());
  };
  const editable = () => state.phase === 'draft' || state.phase === 'rejected';
  function invalidate(): void {
    if (!state.captured) return;
    if (editable()) publish({ phase: 'invalidated' });
    else if (pendingSave) invalidatedDuringSave = true;
  }
  async function read(captured: TodayOrderingContext): Promise<Result<TodaySnapshot>> {
    try { return await clients.schedule.today(captured); }
    catch { return { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: '无法读取今日状态，请重试查询。' } }; }
  }
  function refresh(): Promise<void> {
    if (disposed) return Promise.resolve();
    const request = ++queryGeneration, captured = { ...context };
    publish({ loading: true });
    pendingRefresh = (async () => {
      const snapshot = await read(captured);
      if (disposed || request !== queryGeneration) return;
      if (snapshot.ok && state.captured && !sameBaseline(state.captured, snapshot.value)) invalidate();
      publish({ snapshot, loading: false });
    })();
    return pendingRefresh;
  }
  async function whenIdle(): Promise<void> {
    let pending: Promise<void>;
    do { pending = pendingRefresh; await pending; } while (pending !== pendingRefresh);
  }
  function begin(): boolean {
    if (disposed || pendingSave || state.loading || !state.snapshot?.ok || !sameContext(context, state.snapshot.value)) return false;
    const captured = structuredClone(state.snapshot.value);
    publish({ phase: 'draft', captured,
      input: { date: captured.date, timeZone: captured.timeZone, expectedRevision: captured.taskOrder.revision, taskIds: taskIds(captured) },
      write: null, readback: null });
    return true;
  }
  function preview(ids: string[]): boolean {
    if (disposed || pendingSave || !editable() || !state.input || !state.captured) return false;
    const parsed = reorderTodayTasksSchema.safeParse({ ...state.input, taskIds: ids });
    const members = new Set(taskIds(state.captured));
    if (!parsed.success || ids.length !== members.size || ids.some(id => !members.has(id))) return false;
    publish({ input: parsed.data }); return true;
  }
  function submit(): Promise<Result<TodayOrderingResult> | undefined> {
    if (pendingSave) return pendingSave;
    if (disposed || state.loading || !editable() || !state.input || !state.captured) return Promise.resolve(undefined);
    const input = structuredClone(state.input), originalIds = taskIds(state.captured);
    if (input.taskIds.every((id, index) => id === originalIds[index])) {
      publish({ phase: 'idle', input: null, captured: null, write: null, readback: null });
      return Promise.resolve(undefined);
    }
    invalidatedDuringSave = false;
    const operation = Promise.resolve().then(async () => {
      let write: Result<TodayOrderingResult>;
      try { write = await clients.todayOrdering.reorder(input); }
      catch { write = { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: '无法确认排序结果，请重新读取，不要直接重发。' } }; }
      if (write.ok) publish({ phase: 'saved', write });
      else if (write.error.code === 'TODAY_ORDERING_CONFLICT' || write.error.code === 'OUTCOME_UNKNOWN')
        publish({ phase: 'reconciling', write });
      else { publish({ phase: invalidatedDuringSave ? 'invalidated' : 'rejected', write }); return write; }
      const readback = await read({ date: input.date, timeZone: input.timeZone });
      publish({ readback });
      await refresh(); await whenIdle();
      if (!write.ok) publish({ phase: write.error.code === 'OUTCOME_UNKNOWN' ? 'unknown' : 'conflict' });
      return write;
    });
    pendingSave = operation;
    publish({ phase: 'submitting', write: null, readback: null });
    void operation.then(() => { if (pendingSave === operation) pendingSave = undefined; },
      () => { if (pendingSave === operation) pendingSave = undefined; });
    return operation;
  }
  function affectsDraft(event: ScheduleChangedEvent): boolean {
    return event.type === 'task.changed' || event.type === 'project.changed'
      || (event.type === 'today-ordering.changed' && state.captured !== null && sameContext(event, state.captured));
  }
  const unsubscribe = clients.schedule.subscribe(event => {
    if (disposed) return;
    if (affectsDraft(event)) invalidate();
    void refresh();
  });
  return {
    getState, begin, preview, submit, refresh, whenIdle,
    ready: refresh().then(whenIdle),
    setContext(next: TodayOrderingContext): Promise<void> {
      if (disposed) return Promise.resolve();
      const parsed = todayOrderingContextSchema.parse(next);
      if (!sameContext(context, parsed)) invalidate();
      context = parsed; return refresh();
    },
    cancel(): boolean {
      if (disposed || pendingSave) return false;
      publish({ phase: 'idle', captured: null, input: null, write: null, readback: null }); return true;
    },
    dispose(): void { if (!disposed) { disposed = true; queryGeneration++; unsubscribe(); } },
  };
}

const take = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(JSON.stringify(result.error)); return result.value; };
/** Creates sample tasks through public clients; usable with the shared Mock or window.reiPanel. */
export async function runTodayOrderingExample(
  clients: TodayOrderingClients & { tasks: TasksClient } = createMockWorkspaceClient(),
  log: (message: string, value?: unknown) => void = console.log,
): Promise<void> {
  const fixture = await createTodayOrderingFixtures(clients);
  const view = createTodayOrderingExample(clients, todayOrderingExampleContext);
  try {
    await view.ready;
    const before = take(view.getState().snapshot!);
    view.begin(); view.preview(taskIds(before).reverse()); view.cancel();
    view.begin(); view.preview(taskIds(before).reverse());
    take((await view.submit())!);
    for (const task of fixture) {
      const current = take(await clients.tasks.get({ id: task.id }));
      if (JSON.stringify(current) !== JSON.stringify(task)) throw new Error('Ordering changed task source.');
    }
    log('排序已保存，任务来源未改变', view.getState().readback);
    const stale = await clients.todayOrdering.reorder({ ...todayOrderingExampleContext,
      expectedRevision: before.taskOrder.revision, taskIds: taskIds(before) });
    if (stale.ok || stale.error.code !== 'TODAY_ORDERING_CONFLICT') throw new Error('Expected stale ordering conflict.');
    await view.refresh();
    log('旧排序被拒绝，重新读取后开始新操作', view.getState().snapshot);
  } finally { view.dispose(); }
}
