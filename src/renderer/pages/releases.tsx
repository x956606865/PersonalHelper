import { useState } from 'react';
import type { ReleaseRefreshStatus, ReleaseSource, ReleaseVolume } from '../../contracts/releases';
import type { TodayReleaseEntry } from '../../contracts/schedule';
import type { TaskSource } from '../../contracts/tasks';
import { api, errorText } from '../lib/bridge';
import { useLive } from '../lib/live';
import { addDays, shortDate, todayIn } from '../lib/time';
import { Icon } from '../components/icon';
import { CheckButton, Dialog, LoadError, Notice, Skeleton, Spinner, useAction, useToast } from '../components/ui';

export const releaseTitle = (r: { title: string; volume: string | null }) => r.volume === null ? r.title : `${r.title} ${r.volume}`;

/** State labels shared by Today, Calendar and the manager; `scheduled` and confirmed editions need no label. */
export function releaseFlags(r: Pick<ReleaseVolume, 'state' | 'editionConfirmed'>): string[] {
  return [r.state === 'canceled' ? '已取消' : r.state === 'removed' ? '来源已移除' : null, r.editionConfirmed ? null : '版本未确认']
    .filter((x): x is string => x !== null);
}

/** Generated tasks carry a read-only source; a canceled release is not a completion (RSS-R16). */
export function releaseTaskFlags(source: TaskSource): string[] {
  return source?.kind === 'release' ? ['作品发售', ...(source.canceled ? ['已取消'] : [])] : [];
}

const failure: Record<Exclude<ReleaseRefreshStatus['outcome'], 'ok'>, string> = {
  network: '网络连不上',
  http: 'Google 返回了错误',
  'invalid-data': '读到的不是日历，私密地址可能已经重置失效',
};
const when = (iso: string) => new Date(iso).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function refreshText(source: ReleaseSource): string {
  if (!source.configured) return '还没有接入。';
  const last = source.lastRefresh;
  if (!last) return '已设置地址，正在第一次读取…';
  return last.outcome === 'ok' ? `${when(last.at)} 读取成功，共 ${last.eventCount ?? 0} 个事件。`
    : `${when(last.at)} 读取失败：${failure[last.outcome]}。继续显示上次的结果。`;
}

export function TodayReleases({ entries, onReload }: { entries: TodayReleaseEntry[]; onReload: () => void }) {
  const source = useLive(() => api.releases.getSource(), [(l) => api.releases.subscribe(l)], []);
  const [managing, setManaging] = useState(false);
  const { run, pending } = useAction();
  const failed = source.data?.lastRefresh && source.data.lastRefresh.outcome !== 'ok';
  return <section className="card" aria-labelledby="h-release">
    <div className="card-head">
      <h2 id="h-release" className="card-title">作品发售</h2>
      <button type="button" className="btn btn-xs btn-ghost subtle" onClick={() => setManaging(true)}>管理</button>
    </div>
    {source.data && !source.data.configured && !entries.length
      ? <div className="empty-inline">还没有接入 Bell Alert 日历。<button type="button" className="btn btn-xs btn-ghost" onClick={() => setManaging(true)}>去接入</button></div>
      : !entries.length && <p className="empty-inline">今天没有发售的作品</p>}
    {failed && <p className="caption danger-text" style={{ padding: '0 8px 6px' }}>上次读取没成功，显示的是之前的结果。</p>}
    {entries.map(({ release: r, task }) => {
      const done = task?.status === 'completed';
      const flags = [...releaseFlags(r), ...(task?.source?.kind === 'release' && task.source.canceled && r.state !== 'canceled' ? ['已取消'] : [])];
      return <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0' }}>
        {task ? <CheckButton done={done} pending={pending[task.id]} label={`${done ? '撤销完成' : '完成'} ${releaseTitle(r)}`}
          onClick={() => void run(task.id, () => api.tasks.setCompleted({ id: task.id, expectedRevision: task.revision, completed: !done }), { onFail: onReload })} />
          : <span style={{ display: 'flex', color: 'var(--muted-foreground)' }}><Icon name="book" /></span>}
        <span className="row-main">
          <span className={`row-title${done ? ' done' : ''}`}>{releaseTitle(r)}</span>
          <span className="caption muted">{[...flags, ...(task ? [] : ['没有待办'])].join(' · ') || '电子版'}</span>
        </span>
      </div>;
    })}
    {managing && <ReleaseManager onClose={() => setManaging(false)} />}
  </section>;
}

type Filter = 'all' | 'unconfirmed' | 'excluded';

/** Source address and volume list. The full address only ever travels renderer → core (RSS-R19). */
export function ReleaseManager({ onClose }: { onClose: () => void }) {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const today = todayIn(zone);
  const start = addDays(today, -60), end = addDays(today, 330);
  const source = useLive(() => api.releases.getSource(), [(l) => api.releases.subscribe(l)], []);
  const volumes = useLive(() => api.releases.listVolumes({ startDate: start, endDate: end }), [(l) => api.releases.subscribe(l)], [start, end]);
  const { run, pending } = useAction();
  const toast = useToast();
  const [url, setUrl] = useState('');
  const [editing, setEditing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const s = source.data;

  const save = async () => {
    if (!s) return;
    const r = await api.releases.setSource({ url: url.trim(), expectedRevision: s.revision });
    if (!r.ok) {
      toast('error', r.error.code === 'VALIDATION_ERROR' ? '请粘贴 Google 日历里“iCal 格式的私密地址”，以 basic.ics 结尾。' : errorText(r.error));
      source.reload(); return;
    }
    setUrl(''); setEditing(false);
    toast('success', '已保存，正在读取日历');
  };
  const refresh = async () => {
    const r = await run('refresh', () => api.releases.refresh(), { onFail: source.reload });
    if (!r) return;
    if (r.status.outcome === 'ok') toast('success', `读取成功，共 ${r.status.eventCount ?? 0} 个事件${r.createdTasks ? `，新建 ${r.createdTasks} 条待办` : ''}`);
    else toast('error', `读取失败：${failure[r.status.outcome]}。保留了上次的结果。`);
  };
  const clear = async () => {
    if (!s) return;
    const r = await run('clear', () => api.releases.clearSource({ expectedRevision: s.revision }), { success: '已停止接入，已有的发售和待办都保留', onFail: source.reload });
    if (r) setConfirmClear(false);
  };

  const list = volumes.data ?? [];
  const shown = list.filter((v) => filter === 'excluded' ? v.excluded : filter === 'unconfirmed' ? !v.excluded && !v.editionConfirmed : !v.excluded);
  const counts = { all: list.filter((v) => !v.excluded).length, unconfirmed: list.filter((v) => !v.excluded && !v.editionConfirmed).length, excluded: list.filter((v) => v.excluded).length };

  return <Dialog wide title="作品发售" description="从 Bell Alert 同步到的 Google 日历读取电子版整卷的发售日，发售当天自动生成待办。"
    onClose={onClose} footer={<button type="button" className="btn btn-secondary" data-close onClick={onClose}>完成</button>}>
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {source.error && <LoadError message={errorText(source.error)} onRetry={source.reload} />}
      {!s && !source.error && <Skeleton rows={2} />}
      {s && <div className="field">
        <span className="field-label">日历来源</span>
        {s.configured && !editing ? <>
          <div className="field-row">
            <span className="mono ellipsis grow" style={{ fontSize: 13, minWidth: 0 }} title="完整地址只保存在本机，不会再显示">{s.maskedUrl}</span>
            <button type="button" className="btn btn-sm btn-secondary" disabled={pending.refresh} onClick={() => void refresh()}>{pending.refresh ? <Spinner /> : <Icon name="refresh" size={14} />}立即读取</button>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setEditing(true)}>更换地址</button>
            <button type="button" className="btn btn-sm btn-ghost subtle" onClick={() => setConfirmClear(true)}>停止接入</button>
          </div>
          <p className={`caption ${s.lastRefresh && s.lastRefresh.outcome !== 'ok' ? 'danger-text' : 'muted'}`}>{refreshText(s)}
            {s.firstAccessDate && <span className="muted"> 从 {shortDate(s.firstAccessDate)} 起的发售才会生成待办。</span>}</p>
          {confirmClear && <Notice tone="warning" actions={<>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setConfirmClear(false)}>取消</button>
            <button type="button" className="btn btn-sm btn-strong" disabled={pending.clear} onClick={() => void clear()}>{pending.clear && <Spinner />}停止接入</button></>}>
            之后不再读取日历。已有的发售记录和待办都会保留。</Notice>}
        </> : <>
          <p className="caption muted">在 Google 日历网页打开 Bell Alert 同步的日历 → “设置和共享” → “集成日历”，复制“iCal 格式的私密地址”。这个地址相当于只读密码，只明文保存在本机。</p>
          <form className="field-row" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            <input className="input mono grow" style={{ minWidth: 0 }} aria-label="iCal 私密地址" placeholder="https://calendar.google.com/calendar/ical/…/private-…/basic.ics"
              value={url} onChange={(e) => setUrl(e.target.value)} autoComplete="off" spellCheck={false} />
            <button type="submit" className="btn btn-sm btn-primary" disabled={!url.trim()}>保存</button>
            {editing && <button type="button" className="btn btn-sm btn-ghost" onClick={() => { setEditing(false); setUrl(''); }}>取消</button>}
          </form>
        </>}
      </div>}

      <div className="field">
        <div className="title-row" style={{ justifyContent: 'space-between' }}>
          <span className="field-label">各卷</span>
          <div className="segmented" role="group" aria-label="筛选">
            {([['all', '全部'], ['unconfirmed', '版本未确认'], ['excluded', '已排除']] as const).map(([k, label]) =>
              <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)}>{label} {counts[k]}</button>)}
          </div>
        </div>
        <p className="caption muted">显示两个月前到之后约 11 个月的发售。单话和能判断出的纸质版已经自动去掉；认不出版本的标“版本未确认”，不需要的可以排除。</p>
        {volumes.error && <LoadError message={errorText(volumes.error)} onRetry={volumes.reload} />}
        {!volumes.data && !volumes.error && <Skeleton rows={3} />}
        {volumes.data && !shown.length && <p className="empty-inline">{filter === 'excluded' ? '没有排除的卷' : filter === 'unconfirmed' ? '没有版本未确认的卷' : '这段时间没有发售记录'}</p>}
        <ul className="plain-list release-list">
          {shown.map((v) => <li key={v.id} className="release-row">
            <span className="num muted release-date">{shortDate(v.releaseDate)}</span>
            <span className="row-main">
              <span className={`row-title${v.state !== 'scheduled' ? ' done' : ''}`}>{releaseTitle(v)}</span>
              {(releaseFlags(v).length > 0 || v.taskGenerated) && <span className="caption muted">
                {[...releaseFlags(v), ...(v.taskGenerated ? [v.taskId ? '已生成待办' : '待办已删除'] : [])].join(' · ')}</span>}
            </span>
            <button type="button" className="btn btn-xs btn-ghost" disabled={pending[v.id]}
              onClick={() => void run(v.id, () => api.releases.setExcluded({ volumeId: v.id, excluded: !v.excluded, expectedRevision: v.revision }),
                { success: v.excluded ? '已恢复' : '已排除，日历和今日不再显示', onFail: volumes.reload })}>{v.excluded ? '恢复' : '排除'}</button>
          </li>)}
        </ul>
      </div>
    </div>
  </Dialog>;
}

export function ReleaseSettings({ onManage }: { onManage: () => void }) {
  const source = useLive(() => api.releases.getSource(), [(l) => api.releases.subscribe(l)], []);
  return <div className="field">
    <span className="field-label">作品发售</span>
    <p className={`caption ${source.data?.lastRefresh && source.data.lastRefresh.outcome !== 'ok' ? 'danger-text' : 'muted'}`} style={{ fontSize: 13 }}>
      {source.data ? refreshText(source.data) : source.error ? errorText(source.error) : '正在读取…'}</p>
    <div><button type="button" className="btn btn-sm btn-secondary" onClick={onManage}><Icon name="book" size={14} />{source.data?.configured ? '管理来源和各卷' : '接入 Bell Alert 日历'}</button></div>
  </div>;
}
