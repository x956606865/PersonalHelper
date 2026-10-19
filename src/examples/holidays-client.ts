import type { HolidaysClient, HolidayQuery } from '../contracts/holidays';
import { createMockHolidays } from '../mocks/holidays';
import { sampleHolidays, sampleHolidayQuery } from '../mocks/holiday-fixtures';

/** Run against either the desktop bridge or the browser Mock; no application UI is required. */
export async function runHolidaysExample(
  client: HolidaysClient = createMockHolidays(sampleHolidays()).client,
  log: (message: string, value?: unknown) => void = console.log,
): Promise<void> {
  let invalidated = false;
  const unsubscribe = client.subscribe((event) => { invalidated = true; log('节假日缓存已变化', event); });
  async function read(query: HolidayQuery): Promise<void> {
    let result;
    do { invalidated = false; result = await client.query(query); } while (invalidated);
    if (!result.ok) { log('节假日查询失败，可保留日期范围后重试', result.error); return; }
    log('日期分类与工作日判断', result.value.days.map(({ date, kind, name, isWorkday }) => ({ date, kind, name, isWorkday })));
    const missing = result.value.years.filter((year) => year.availability === 'missing');
    if (missing.length) log('该年节假日安排尚未获取', missing.map((year) => year.year));
    log('节假日来源和更新时间', result.value.years);
  }
  const future = { startDate: '2027-01-01', endDate: '2027-01-01' };
  try {
    await read(sampleHolidayQuery); await read(future);
    const refresh = await client.refresh({ years: [2026, 2027] });
    if (!refresh.ok) {
      log(refresh.error.code === 'OUTCOME_UNKNOWN' ? '刷新结果无法确认，重新读取缓存' : '刷新请求失败，可稍后重试', refresh.error);
    } else {
      for (const status of refresh.value.years) {
        if (status.lastError) log('刷新未完成，继续使用已有缓存', { year: status.year, lastError: status.lastError, availability: status.availability });
        else log('年度刷新完成', status);
      }
    }
    await read(sampleHolidayQuery); await read(future);
  } finally { unsubscribe(); log('已取消节假日订阅'); }
}
