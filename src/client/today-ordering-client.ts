import type { TodayOrderingClient, TodayOrderingResult } from '../contracts/today-ordering';
import type { Result } from '../contracts/result';
import { parseTodayOrderingReply, validateTodayOrderingInput } from '../contracts/today-ordering-wire';
import type { TodayOrderingOperation } from '../contracts/today-ordering-wire';

export function createTodayOrderingClient(transport: {
  invoke(operation: TodayOrderingOperation, input: unknown): Promise<unknown>;
}): TodayOrderingClient {
  return { reorder: async (input) => {
    const operation = 'todayOrdering.reorder';
    const parsed = validateTodayOrderingInput(operation, input);
    if (!parsed.ok) return parsed;
    const unknown = (): Result<TodayOrderingResult> => ({ ok: false, error: {
      code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown',
      message: '无法确认排序结果，请按原日期和时区重新读取，不要直接重发。',
    } });
    try {
      return parseTodayOrderingReply(operation, await transport.invoke(operation, structuredClone(parsed.value)), parsed.value) ?? unknown();
    } catch { return unknown(); }
  } };
}
