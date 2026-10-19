import type { Result } from '../contracts/result';
import { scheduleChangedEventSchema } from '../contracts/schedule';
import type { ScheduleClient } from '../contracts/schedule';
import { parseScheduleReply, validateScheduleInput } from '../contracts/schedule-wire';
import type { ScheduleOperation } from '../contracts/schedule-wire';

export function createScheduleClient(transport: {
  invoke(operation: ScheduleOperation, input: unknown): Promise<unknown>;
  onChanged(listener: (event: unknown) => void): () => void;
}): ScheduleClient {
  async function request<T>(operation: ScheduleOperation, input: unknown): Promise<Result<T>> {
    const parsed = validateScheduleInput(operation, input); if (!parsed.ok) return parsed;
    const unavailable = (): Result<T> => ({ ok: false, error: { code: 'CORE_UNAVAILABLE',
      writeOutcome: 'not_committed', message: '今日与日历查询暂不可用，请重新读取。' } });
    try {
      const result = parseScheduleReply(operation, await transport.invoke(operation, parsed.value));
      return result ? result as Result<T> : unavailable();
    } catch { return unavailable(); }
  }
  return {
    calendar: (input) => request('calendar', input),
    today: (input) => request('today', input),
    subscribe: (listener) => transport.onChanged((raw) => {
      const parsed = scheduleChangedEventSchema.safeParse(raw); if (!parsed.success) return;
      try { listener(parsed.data); } catch (error) { console.error('Schedule subscriber failed:', error); }
    }),
  };
}
