import { prepareCalendarReschedule } from '../contracts/calendar-rescheduling';
import type { CalendarRescheduleInput, CalendarReschedulePreparation } from '../contracts/calendar-rescheduling';
import type { CalendarEvent, CalendarEventWrite, CalendarEventsClient } from '../contracts/calendar-events';
import type { CalendarQueryInput, CalendarSnapshot, ScheduleChangedEvent, ScheduleClient } from '../contracts/schedule';
import type { Result } from '../contracts/result';
import type { Task, TasksClient } from '../contracts/tasks';
import { createMockWorkspaceClient } from '../mocks/workspace';
import { createCalendarReschedulingFixtures, reschedulingExampleQuery } from '../mocks/calendar-rescheduling-fixtures';

export type CalendarReschedulingClients = { tasks: TasksClient; calendarEvents: CalendarEventsClient; schedule: ScheduleClient };
export type ReschedulingChoices = Pick<CalendarRescheduleInput,
  'taskRole' | 'taskScope' | 'eventScope' | 'recurrenceRule' | 'timeChoices' | 'timeOverrides'>;
type WriteResult = Result<Task | CalendarEventWrite>;
export interface CalendarReschedulingExampleState {
  phase: 'idle' | 'preparing' | 'draft' | 'submitting' | 'saved' | 'rejected' | 'invalidated' | 'reconciling' | 'conflict' | 'unknown';
  calendar: Result<CalendarSnapshot> | null;
  input: CalendarRescheduleInput | null;
  preparation: Result<CalendarReschedulePreparation> | null;
  write: WriteResult | null;
  readback: Result<Task | CalendarEvent> | null;
}

function sameQueryContext(left: CalendarQueryInput, right: CalendarQueryInput): boolean {
  const leftProject = left.project ?? { kind: 'all' }, rightProject = right.project ?? { kind: 'all' };
  const leftTypes = left.types ?? ['event', 'task', 'milestone', 'holiday', 'release'];
  const rightTypes = right.types ?? ['event', 'task', 'milestone', 'holiday', 'release'];
  return left.startDate === right.startDate && left.endDate === right.endDate && left.timeZone === right.timeZone
    && (left.includeArchived ?? false) === (right.includeArchived ?? false)
    && leftProject.kind === rightProject.kind
    && (leftProject.kind !== 'project' || (rightProject.kind === 'project' && leftProject.projectId === rightProject.projectId))
    && leftTypes.length === rightTypes.length && leftTypes.every(kind => rightTypes.includes(kind));
}

/** Example-owned UI state. Capture the full snapshot at drag start; pass it to begin at drop.
 * Await begin/choose for preparation, submit for the known outcome/readback, and whenIdle for query refreshes.
 * A cancelled or invalidated action must be explicitly begun again from a fresh snapshot.
 */
export function createCalendarReschedulingExample(clients: CalendarReschedulingClients, initialQuery: CalendarQueryInput,
  render: (state: CalendarReschedulingExampleState) => void = () => {}) {
  let query = structuredClone(initialQuery), generation = 0, queryGeneration = 0, disposed = false;
  let pendingRefresh = Promise.resolve(), pendingSave: Promise<WriteResult | undefined> | undefined;
  let invalidatedDuringSave = false;
  let state: CalendarReschedulingExampleState = { phase: 'idle', calendar: null, input: null, preparation: null, write: null, readback: null };
  const getState = () => structuredClone(state);
  const publish = (changes: Partial<CalendarReschedulingExampleState>) => {
    state = { ...state, ...changes }; if (!disposed) render(getState());
  };
  const editable = () => state.phase === 'draft' || state.phase === 'rejected';
  const inFlight = () => state.phase === 'submitting' || state.phase === 'reconciling' || pendingSave !== undefined;
  function invalidate(): void {
    if (!state.input) return;
    if (inFlight()) { invalidatedDuringSave = true; return; }
    if (!['preparing', 'draft', 'rejected'].includes(state.phase)) return;
    generation++; publish({ phase: 'invalidated' });
  }
  function refresh(): Promise<void> {
    if (disposed) return Promise.resolve();
    const request = ++queryGeneration, captured = structuredClone(query);
    pendingRefresh = (async () => {
      const calendar = await clients.schedule.calendar(captured);
      if (!disposed && request === queryGeneration) publish({ calendar });
    })();
    return pendingRefresh;
  }
  async function whenIdle(): Promise<void> {
    let pending: Promise<void>;
    do { pending = pendingRefresh; await pending; } while (pending !== pendingRefresh);
  }
  function affectsDraft(event: ScheduleChangedEvent): boolean {
    const input = state.input;
    if (!input) return false;
    const entry = input.snapshot.entries.find(item => item.key === input.entryKey);
    if (!entry) return true;
    switch (event.type) {
      case 'task.changed': return entry.kind === 'task' && event.taskId === entry.task.id;
      case 'calendar-event.changed': return entry.kind === 'event' && event.eventId === entry.event.id;
      case 'milestone.changed': return false;
      case 'releases.changed': return false;
      case 'today-ordering.changed': return false;
      case 'project.changed': return event.projectId === entry.project?.id || event.projectId === input.rootEvent?.projectId;
      case 'holidays.changed': return entry.kind === 'event' && entry.event.recurrence !== null;
    }
  }
  async function prepare(input: CalendarRescheduleInput): Promise<void> {
    const request = ++generation;
    publish({ phase: 'preparing', input, preparation: null, write: null, readback: null });
    let preparation = prepareCalendarReschedule(input);
    if (preparation.ok && preparation.value.kind === 'needs-root') {
      const root = await clients.calendarEvents.get({ id: preparation.value.eventId });
      if (disposed || request !== generation) return;
      if (root.ok) { input = { ...input, rootEvent: root.value }; preparation = prepareCalendarReschedule(input); }
      else preparation = root;
    }
    if (!disposed && request === generation) publish({ phase: 'draft', input, preparation });
  }
  async function begin(input: CalendarRescheduleInput): Promise<void> {
    if (disposed || inFlight()) return;
    const sameContext = sameQueryContext(input.snapshot, query) && input.timeZone === query.timeZone;
    if (!sameContext) { generation++; publish({ phase: 'invalidated', input: structuredClone(input), preparation: null, write: null, readback: null }); return; }
    await prepare(structuredClone(input));
  }
  async function choose(choices: ReschedulingChoices): Promise<void> {
    if (disposed || !editable() || !state.input || inFlight()) return;
    const input = structuredClone(state.input), next = structuredClone(choices);
    if ((next.eventScope !== undefined && next.eventScope !== input.eventScope)
      || (next.taskRole !== undefined && next.taskRole !== input.taskRole)) {
      delete input.timeChoices; delete input.timeOverrides;
    }
    if (next.eventScope === 'this') delete input.recurrenceRule;
    if (next.timeOverrides) {
      for (const field of Object.keys(next.timeOverrides) as (keyof NonNullable<typeof next.timeOverrides>)[])
        if (input.timeChoices) delete input.timeChoices[field];
      next.timeOverrides = { ...input.timeOverrides, ...next.timeOverrides };
    }
    if (next.timeChoices) next.timeChoices = { ...input.timeChoices, ...next.timeChoices };
    await prepare({ ...input, ...next });
  }
  async function readSource(input: CalendarRescheduleInput): Promise<Result<Task | CalendarEvent>> {
    const entry = input.snapshot.entries.find(item => item.key === input.entryKey)!;
    if (entry.kind === 'task') return clients.tasks.get({ id: entry.task.id });
    if (entry.kind !== 'event') throw new Error('Only prepared source writes may be reconciled.');
    return clients.calendarEvents.get({ id: entry.event.id,
      ...(input.eventScope === 'this' || input.eventScope === 'future' ? { occurrence: entry.event.recurrence!.occurrence! } : {}) });
  }
  function submit(): Promise<WriteResult | undefined> {
    if (pendingSave) return pendingSave;
    const preparation = state.preparation;
    if (disposed || !editable() || !state.input || !preparation?.ok || preparation.value.kind !== 'ready') return Promise.resolve(undefined);
    const captured = structuredClone(state.input), draft = structuredClone(preparation.value);
    invalidatedDuringSave = false;
    publish({ phase: 'submitting', write: null, readback: null });
    const operation = (async () => {
      const write: WriteResult = draft.source === 'task' ? await clients.tasks.update(draft.update) : await clients.calendarEvents.update(draft.update);
      if (write.ok) publish({ phase: 'saved', write });
      else if (write.error.code === 'OUTCOME_UNKNOWN' || write.error.code === 'CONFLICT' || write.error.code === 'CALENDAR_EVENT_CONFLICT')
        publish({ phase: 'reconciling', write });
      else { publish({ phase: invalidatedDuringSave ? 'invalidated' : 'rejected', write }); return write; }
      const readback = await readSource(captured);
      publish({ readback });
      await refresh(); await whenIdle();
      if (!write.ok) publish({ phase: write.error.code === 'OUTCOME_UNKNOWN' ? 'unknown' : 'conflict' });
      return write;
    })();
    pendingSave = operation;
    void operation.finally(() => { if (pendingSave === operation) pendingSave = undefined; });
    return operation;
  }
  const unsubscribe = clients.schedule.subscribe(event => {
    if (disposed) return;
    if (affectsDraft(event)) invalidate();
    void refresh();
  });
  return {
    getState, begin, choose, submit, refresh, whenIdle,
    ready: refresh().then(whenIdle),
    setContext(next: CalendarQueryInput): Promise<void> {
      if (!sameQueryContext(next, query)) invalidate();
      query = structuredClone(next); return refresh();
    },
    cancel(): boolean {
      if (disposed || inFlight()) return false;
      generation++; publish({ phase: 'idle', input: null, preparation: null, write: null, readback: null }); return true;
    },
    dispose(): void { if (!disposed) { disposed = true; generation++; queryGeneration++; unsubscribe(); } },
  };
}

const take = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(JSON.stringify(result.error)); return result.value; };
/** Can run with the shared Mock or window.reiPanel's real public clients; creates its own sample records. */
export async function runCalendarReschedulingExample(clients: CalendarReschedulingClients = createMockWorkspaceClient({ timeZone: () => 'UTC' }),
  log: (message: string, value?: unknown) => void = console.log): Promise<void> {
  const fixture = await createCalendarReschedulingFixtures(clients);
  const view = createCalendarReschedulingExample(clients, reschedulingExampleQuery);
  const start = async (sourceId: string, grabbedDate: string, targetDate: string) => {
    const snapshot = take(await clients.schedule.calendar(reschedulingExampleQuery));
    const entry = snapshot.entries.find(item => item.date === grabbedDate && (item.kind === 'task' ? item.task.id === sourceId
      : item.kind === 'event' && item.event.id === sourceId));
    if (!entry) throw new Error('Example entry missing');
    await view.begin({ snapshot, entryKey: entry.key, grabbedDate, targetDate, timeZone: snapshot.timeZone });
  };
  try {
    await view.ready;
    await start(fixture.taskId, '2026-10-20', '2026-10-22');
    log('同日合并条目等待明确字段选择', view.getState().preparation);
    await view.choose({ taskRole: 'both' }); log('保留两种日期粒度与完整钟点', view.getState().preparation);
    take((await view.submit())!); log('一次保存并读回', view.getState().readback);
    await start(fixture.eventId, '2026-10-25', '2026-10-27');
    await view.choose({ eventScope: 'future' }); take((await view.submit())!);
    log('已移动例外按原身份再次改期', view.getState().readback);
    await start(fixture.weeklyId, '2026-10-19', '2026-10-20');
    await view.choose({ eventScope: 'future' }); await view.submit();
    log('规则不匹配时确认未保存并保留草稿', view.getState().write);
    await view.choose({ recurrenceRule: { schedule: { unit: 'week', interval: 1, weekdays: [2] }, end: { kind: 'count', count: 3 } } });
    take((await view.submit())!); log('显式修正规则和新段次数后保存', view.getState().readback);
  } finally { view.dispose(); }
}
