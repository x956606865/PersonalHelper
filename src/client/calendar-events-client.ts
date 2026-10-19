import type { Result } from '../contracts/result';
import { calendarEventChangedEventSchema } from '../contracts/calendar-events';
import type { CalendarEventsClient } from '../contracts/calendar-events';
import { parseCalendarEventsReply, validateCalendarEventsInput } from '../contracts/calendar-events-wire';
import type { CalendarEventsOperation } from '../contracts/calendar-events-wire';

export function createCalendarEventsClient(transport: {
  invoke(operation: CalendarEventsOperation, input: unknown): Promise<unknown>;
  onChanged(listener: (event: unknown) => void): () => void;
}): CalendarEventsClient {
  async function request<T>(operation: CalendarEventsOperation, input: unknown): Promise<Result<T>> {
    const parsed = validateCalendarEventsInput(operation, input); if (!parsed.ok) return parsed;
    const interrupted = (): Result<T> => ['create', 'update', 'delete', 'importImage', 'exportImage'].includes(operation)
      ? { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: '无法确认操作结果，请重新读取事件或检查另存目标，不要直接重发。' } }
      : { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: '日历事件能力暂不可用。' } };
    try {
      const result = parseCalendarEventsReply(operation, await transport.invoke(operation, structuredClone(parsed.value)), parsed.value);
      return result ? result as Result<T> : interrupted();
    } catch { return interrupted(); }
  }
  return {
    create: (input) => request('create', input), get: (input) => request('get', input), list: (input = {}) => request('list', input),
    update: (input) => request('update', input), delete: (input) => request('delete', input), chooseImages: () => request('chooseImages', {}),
    importImage: (input) => request('importImage', input), getPreview: (input) => request('getPreview', input),
    revealImage: (input) => request('revealImage', input), exportImage: (input) => request('exportImage', input),
    openLink: (input) => request('openLink', input),
    subscribe: (listener) => transport.onChanged((raw) => {
      const event = calendarEventChangedEventSchema.safeParse(raw); if (!event.success) return;
      try { listener(event.data); } catch (error) { console.error('Calendar event subscriber failed:', error); }
    }),
  };
}
