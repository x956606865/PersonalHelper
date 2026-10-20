import assert from 'node:assert/strict';
import test from 'node:test';
import { createTodayOrderingClient } from '../src/client/today-ordering-client';
import { parseCoreReply, validateCoreInput } from '../src/contracts/task-wire';

const ids = ['98000000-0000-4000-8000-000000000001', '98000000-0000-4000-8000-000000000002'];
const input = { date: '2026-10-20', timeZone: 'Asia/Taipei', expectedRevision: 2, taskIds: ids };
const value = { date: input.date, timeZone: input.timeZone, revision: 3, taskIds: ids };

test('ordering client validates before transport and correlates successful replies', async () => {
  let calls = 0;
  const client = createTodayOrderingClient({ invoke: async () => { calls++; return { ok: true, value }; } });
  assert.equal((await client.reorder({ ...input, taskIds: [ids[0]!, ids[0]!] })).ok, false);
  assert.equal(calls, 0);
  assert.deepEqual(await client.reorder(input), { ok: true, value });
  assert.equal(calls, 1);
  assert.equal(validateCoreInput('todayOrdering.reorder', input).ok, true);
  assert.deepEqual(parseCoreReply('todayOrdering.reorder', { ok: true, value }, input), { ok: true, value });
});

test('untrusted replies and interruptions are unknown writes without automatic replay', async () => {
  for (const reply of [
    { ok: true, value: { ...value, date: '2026-10-21' } },
    { ok: true, value: { ...value, timeZone: 'asia/taipei' } },
    { ok: true, value: { ...value, taskIds: [...ids].reverse() } },
    { ok: true, value: { ...value, revision: 4 } },
    { ok: true, value: { ...value, revision: 1 } },
    { ok: true, value: {} }, null, new Error('transport'),
  ]) {
    let calls = 0;
    const client = createTodayOrderingClient({ invoke: async () => {
      calls++; if (reply instanceof Error) throw reply; return reply;
    } });
    const result = await client.reorder(input);
    assert.ok(!result.ok && result.error.code === 'OUTCOME_UNKNOWN');
    assert.equal(calls, 1);
  }
});

test('conflict replies must match the request context, revision and conflict reason', () => {
  const error = { code: 'TODAY_ORDERING_CONFLICT', writeOutcome: 'not_committed', message: 'refresh',
    date: input.date, timeZone: input.timeZone, expectedRevision: 2, currentRevision: 3, reason: 'revision' };
  assert.ok(parseCoreReply('todayOrdering.reorder', { ok: false, error }, input));
  for (const patch of [{ date: '2026-10-21' }, { expectedRevision: 1 }, { currentRevision: 2 }, { reason: 'membership' }])
    assert.equal(parseCoreReply('todayOrdering.reorder', { ok: false, error: { ...error, ...patch } }, input), undefined);
});
