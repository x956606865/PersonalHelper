import type { Result } from '../contracts/result';
import { holidayChangedEventSchema } from '../contracts/holidays';
import type { HolidaysClient, HolidayQuery, HolidaySnapshot, HolidayRefreshInput, HolidayRefreshReport } from '../contracts/holidays';
import { parseHolidayReply, validateHolidayInput } from '../contracts/holidays-wire';
import type { HolidayOperation } from '../contracts/holidays-wire';

export function createHolidaysClient(transport: {
  invoke(operation: HolidayOperation, input: unknown): Promise<unknown>;
  onChanged(listener: (event: unknown) => void): () => void;
}): HolidaysClient {
  async function request<T>(operation: HolidayOperation, input: unknown): Promise<Result<T>> {
    const parsed = validateHolidayInput(operation, input); if (!parsed.ok) return parsed;
    const interrupted = (): Result<T> => operation === 'refresh'
      ? { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: '无法确认节假日刷新结果，请重新读取缓存后再决定是否重试。' } }
      : { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: '节假日查询暂不可用，请重新读取。' } };
    try {
      const reply = parseHolidayReply(operation, await transport.invoke(operation, parsed.value));
      if (!reply) return interrupted();
      if (reply.ok && operation === 'query') {
        const query = parsed.value as HolidayQuery, snapshot = reply.value as HolidaySnapshot;
        if (snapshot.startDate !== query.startDate || snapshot.endDate !== query.endDate) return interrupted();
      }
      if (reply.ok && operation === 'refresh') {
        const requested = (parsed.value as HolidayRefreshInput).years, returned = (reply.value as HolidayRefreshReport).years;
        if (requested.length !== returned.length || returned.some((status) => !requested.includes(status.year))) return interrupted();
      }
      return reply as Result<T>;
    } catch { return interrupted(); }
  }
  return {
    query: (input) => request('query', input), refresh: (input) => request('refresh', input),
    subscribe: (listener) => transport.onChanged((raw) => {
      const event = holidayChangedEventSchema.safeParse(raw); if (!event.success) return;
      try { listener(event.data); } catch (error) { console.error('Holiday subscriber failed:', error); }
    }),
  };
}
