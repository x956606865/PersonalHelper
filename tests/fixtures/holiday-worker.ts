import { mock } from 'node:test';

mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-20T00:00:00.000Z') });
// Stub only HTTP at its boundary; exercise the production fetch parser, cache, dispatcher and transport.
globalThis.fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.origin !== 'https://raw.githubusercontent.com' || !url.pathname.startsWith('/NateScarlet/holiday-cn/master/'))
    throw new Error('Unexpected holiday request.');
  const year = Number(url.pathname.split('/').at(-1)!.replace('.json', ''));
  if (year === 2030) return new Response(JSON.stringify({ year, papers: ['https://www.gov.cn/fixture-2030.htm'], days: [
    { name: '测试元旦', date: '2030-01-01', isOffDay: true },
    { name: '测试补班', date: '2030-01-06', isOffDay: false },
  ] }));
  if (year === 2031) return new Response('', { status: 404 });
  if (year === 2032) return new Response('{malformed');
  if (year === 2033) throw new TypeError('Simulated network failure.');
  return new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal;
    if (signal?.aborted) reject(signal.reason);
    else signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
};
void import('../../src/core/tasks-worker');
