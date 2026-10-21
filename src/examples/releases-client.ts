import type { ReleaseRefreshStatus, ReleasesClient, ReleaseVolume } from '../contracts/releases';
import type { ScheduleClient, TodaySnapshot } from '../contracts/schedule';
import type { Result } from '../contracts/result';
import type { IcsEvent } from '../core/release-ics';
import { createMockWorkspaceClient } from '../mocks/workspace';

/**
 * A refresh whose reply was lost may still have saved results and created tasks, so the answer comes from
 * reading the source status again, never from refreshing twice.
 */
export async function refreshAndConfirm(client: ReleasesClient): Promise<{ status: ReleaseRefreshStatus | null; settledByRead: boolean }> {
  const result = await client.refresh();
  if (result.ok) return { status: result.value.status, settledByRead: false };
  if (result.error.writeOutcome !== 'unknown') return { status: null, settledByRead: false };
  const source = await client.getSource();
  return { status: source.ok ? source.value.lastRefresh : null, settledByRead: true };
}

/** Text a settings page would show for the last refresh; the address itself is never available to the UI. */
export function describeRefresh(status: ReleaseRefreshStatus | null): string {
  if (status === null) return '尚未刷新';
  const reasons = { network: '网络不可用', http: '日历服务返回错误', 'invalid-data': '返回的内容不是日历（地址可能已失效）' } as const;
  return status.outcome === 'ok' ? `已读取 ${status.eventCount} 个事件` : `刷新失败：${reasons[status.outcome]}，保留上次结果`;
}

/** One line per volume, with the marks RSS-R30 asks the calendar to show. */
export function describeVolume(volume: ReleaseVolume): string {
  const marks = [volume.state === 'canceled' ? '已取消' : volume.state === 'removed' ? '来源已移除' : null,
    volume.editionConfirmed ? null : '版本未确认', volume.excluded ? '已排除' : null].filter(Boolean);
  return `${volume.releaseDate} ${volume.volume === null ? volume.title : `${volume.title} ${volume.volume}`}${marks.length ? `（${marks.join('，')}）` : ''}`;
}

export interface ReleasesExampleReport {
  maskedUrl: string | null;
  firstRefresh: string;
  volumes: string[];
  today: { title: string; task: string | null; done: boolean }[];
  afterCancel: string[];
  failure: string;
  excludedHidden: boolean;
}

/** Runs the UI-side flow against the shared Mock; pass `window.reiPanel` clients for the real core. */
export async function runReleasesExample(log: (line: string) => void = console.log): Promise<ReleasesExampleReport> {
  let step = 0;
  const feeds: (readonly IcsEvent[] | 'invalid-data')[] = [
    [event('a', '某作品 14', '2026-11-01', 'https://www.amazon.co.jp/dp/B0ABCDEFGH'), event('b', '某作品 第14巻', '2026-11-04'),
      event('c', '別作品 2', '2026-11-03'), event('d', '別作品（話売り）#9', '2026-11-01')],
    [event('a', '某作品 14', '2026-11-01', 'https://www.amazon.co.jp/dp/B0ABCDEFGH'), event('c', '【発売中止】別作品 2', '2026-11-03')],
    'invalid-data',
  ];
  const workspace = createMockWorkspaceClient({ timeZone: () => 'Asia/Tokyo', releases: { feed: () => feeds[step]!, today: () => '2026-11-01' } });
  const { releases, schedule } = workspace;
  const take = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(result.error.code); return result.value; };
  const unsubscribe = releases.subscribe(event => log(`releases.changed: ${event.reason}`));

  // 1. The address is typed by the user once; only its mask ever comes back.
  const source = take(await releases.getSource());
  // Synthetic address shaped like Google's secret iCal address.
  const url = 'https://calendar.google.com/calendar/ical/example%40group.calendar.google.com/private-00000000000000000000000000000000/basic.ics';
  const saved = take(await releases.setSource({ url, expectedRevision: source.revision }));
  log(`source: ${saved.maskedUrl}`);

  // 2. Refresh and show what was read.
  const first = await refreshAndConfirm(releases);
  log(describeRefresh(first.status));
  const range = { startDate: '2026-10-01', endDate: '2026-11-30' };
  const volumes = take(await releases.listVolumes(range));
  volumes.forEach(volume => log(describeVolume(volume)));

  // 3. Today's 作品发售 partition; completing goes through the ordinary task API.
  const today = await todayReleases(schedule);
  const due = today.releases[0];
  if (due?.task) take(await workspace.tasks.setCompleted({ id: due.task.id, expectedRevision: due.task.revision, completed: true }));
  const afterDone = await todayReleases(schedule);

  // 4. The next refresh cancels one volume; then the source breaks and the last result stays.
  step = 1;
  await refreshAndConfirm(releases);
  const afterCancel = take(await releases.listVolumes(range)).map(describeVolume);
  step = 2;
  const failure = describeRefresh((await refreshAndConfirm(releases)).status);

  // 5. Excluding a volume hides it from the calendar but keeps it listed so it can be restored.
  const other = take(await releases.listVolumes(range)).find(volume => volume.title === '別作品')!;
  take(await releases.setExcluded({ volumeId: other.id, excluded: true, expectedRevision: other.revision }));
  const calendar = take(await schedule.calendar({ ...range, timeZone: 'Asia/Tokyo', types: ['release'] }));
  unsubscribe();

  return { maskedUrl: saved.maskedUrl, firstRefresh: describeRefresh(first.status), volumes: volumes.map(describeVolume),
    today: afterDone.releases.map(entry => ({ title: describeVolume(entry.release), task: entry.task?.title ?? null, done: entry.task?.status === 'completed' })),
    afterCancel, failure, excludedHidden: !calendar.entries.some(entry => entry.kind === 'release' && entry.release.id === other.id) };
}

function event(uid: string, summary: string, date: string, description = ''): IcsEvent {
  return { uid, summary, date, description, url: null, cancelled: false };
}
async function todayReleases(schedule: ScheduleClient): Promise<TodaySnapshot> {
  const result = await schedule.today({ date: '2026-11-01', timeZone: 'Asia/Tokyo' });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}
