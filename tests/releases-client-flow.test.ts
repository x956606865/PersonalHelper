import assert from 'node:assert/strict';
import test from 'node:test';
import { createReleasesClient } from '../src/client/releases-client';
import { refreshAndConfirm, runReleasesExample } from '../src/examples/releases-client';
import { createMockWorkspaceClient } from '../src/mocks/workspace';
import type { ReleasesClient } from '../src/contracts/releases';

const url = 'https://calendar.google.com/calendar/ical/example%40group.calendar.google.com/private-00000000000000000000000000000000/basic.ics';

test('the example runs the main path: address, refresh, today partition, cancellation, failure and exclusion', async () => {
  const report = await runReleasesExample(() => {});
  assert.equal(report.maskedUrl, 'https://calendar.google.com/calendar/ical/…/private-••••/basic.ics');
  assert.equal(report.firstRefresh, '已读取 4 个事件');
  assert.deepEqual(report.volumes, ['2026-11-01 某作品 14', '2026-11-03 別作品 2（版本未确认）']);
  assert.deepEqual(report.today, [{ title: '2026-11-01 某作品 14', task: '某作品 14', done: true }]);
  assert.deepEqual(report.afterCancel, ['2026-11-01 某作品 14', '2026-11-03 別作品 2（已取消，版本未确认）']);
  assert.equal(report.failure, '刷新失败：返回的内容不是日历（地址可能已失效），保留上次结果');
  assert.equal(report.excludedHidden, true);
});

test('a lost refresh reply is settled by reading the source, and refresh is not sent twice', async () => {
  const workspace = createMockWorkspaceClient({ releases: { feed: () => [], today: () => '2026-11-01' } });
  const mock = workspace.releases;
  const saved = await mock.setSource({ url, expectedRevision: 1 });
  assert.ok(saved.ok);
  let refreshes = 0;
  const client = createReleasesClient({ onChanged: () => () => {}, invoke: async (operation, input) => {
    const method = operation.slice('releases.'.length) as keyof ReleasesClient;
    const reply = await (mock[method] as (value: unknown) => Promise<unknown>)(input);
    if (operation === 'releases.refresh') { refreshes++; throw new Error('reply lost after the refresh ran'); }
    return reply;
  } });
  const settled = await refreshAndConfirm(client);
  assert.deepEqual([settled.settledByRead, settled.status?.outcome, refreshes], [true, 'ok', 1]);
});
