import { useState } from 'react';
import { PRODUCT_NAME } from '../../contracts/product';
import type { DidaImportReport, DidaImportStatus, DidaRemoteList, DidaSkipReason, DidaTarget } from '../../contracts/dida-import';
import { api, errorText } from '../lib/bridge';
import { useLive } from '../lib/live';
import { Icon } from '../components/icon';
import { Dialog, LoadError, Notice, Skeleton, Spinner, useAction } from '../components/ui';

const skipLabel: Record<DidaSkipReason, string> = {
  'not-recurring': '不重复', timed: '有具体时刻', 'multi-day': '跨多天', lunar: '农历（待办不支持）', 'unsupported-rule': '规则暂不支持', invalid: '缺标题或日期',
};
const targetLabel: Record<DidaTarget, string> = { calendar: '日历日程', task: '待办', skip: '不导入' };
const day = (iso: string) => new Date(iso).toLocaleDateString('zh-CN');

function statusText(s: DidaImportStatus): string {
  if (!s.configured) return '还没有接入。';
  if (!s.connected) return s.expiresAt ? '授权已过期，请重新连接。' : '已填写应用信息，还没有授权。';
  return `已连接，授权到 ${day(s.expiresAt!)} 为止；已导入 ${s.importedCount} 条。`;
}

function reportText(r: DidaImportReport): string {
  const skipped = (Object.entries(r.skipped) as [DidaSkipReason, number][]).filter(([, n]) => n > 0).map(([k, n]) => `${skipLabel[k]} ${n}`);
  return [`新建日程 ${r.created.calendar}、待办 ${r.created.task}`, `已导入过 ${r.existing}`,
    skipped.length ? `跳过：${skipped.join('，')}` : '', r.remindersDropped ? `${r.remindersDropped} 条的提醒没有导入` : '',
    r.failed ? `失败 ${r.failed}` : ''].filter(Boolean).join('；') + '。';
}

/** TODO-R66: the summary row inside the settings dialog. */
export function DidaImportSettings({ onManage }: { onManage: () => void }) {
  const status = useLive(() => api.didaImport.getStatus(), [], []);
  return <div className="field">
    <span className="field-label">滴答清单导入</span>
    <p className="caption muted" style={{ fontSize: 13 }}>{status.data ? statusText(status.data) : status.error ? errorText(status.error) : '正在读取…'}</p>
    <div><button type="button" className="btn btn-sm btn-secondary" onClick={onManage}><Icon name="refresh" size={14} />{status.data?.connected ? '选择清单并导入' : '接入滴答清单'}</button></div>
  </div>;
}

/** TODO-R66—R70: credentials, OAuth, list targets and the import run. Secrets only travel renderer → main once. */
export function DidaImportManager({ onClose }: { onClose: () => void }) {
  const status = useLive(() => api.didaImport.getStatus(), [], []);
  const { run, pending } = useAction();
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [editing, setEditing] = useState(false);
  const [lists, setLists] = useState<DidaRemoteList[]>();
  const [report, setReport] = useState<DidaImportReport>();
  const s = status.data;

  const save = async () => {
    if (await run('save', () => api.didaImport.setCredentials({ clientId, clientSecret }), { success: '已保存应用信息', onFail: status.reload })) {
      setClientId(''); setClientSecret(''); setEditing(false); status.reload();
    }
  };
  const loadLists = async () => { const value = await run('lists', () => api.didaImport.listRemoteLists(), { onFail: status.reload }); if (value) setLists(value); };
  const connect = async () => {
    if (await run('connect', () => api.didaImport.connect(), { success: '已连接滴答清单', onFail: status.reload })) { status.reload(); void loadLists(); }
  };
  const importNow = async () => { const value = await run('import', () => api.didaImport.run(), { onFail: status.reload }); if (value) { setReport(value); status.reload(); } };

  return <Dialog wide title="滴答清单导入" description="把滴答清单里的重复事项单向导入到日历或待办。只读取滴答，不会修改滴答里的数据。"
    onClose={onClose} footer={<button type="button" className="btn btn-secondary" data-close onClick={onClose}>完成</button>}>
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {status.error && <LoadError message={errorText(status.error)} onRetry={status.reload} />}
      {!s && !status.error && <Skeleton rows={2} />}
      {s && <div className="field">
        <span className="field-label">账号</span>
        <p className="caption muted">{statusText(s)}</p>
        {s.configured && !editing ? <div className="field-row">
          <span className="mono grow" style={{ fontSize: 13 }}>client_id {s.maskedClientId}</span>
          <button type="button" className="btn btn-sm btn-primary" disabled={pending.connect} onClick={() => void connect()}>
            {pending.connect && <Spinner />}{s.connected ? '重新授权' : '去浏览器授权'}</button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setEditing(true)}>更换应用</button>
          <button type="button" className="btn btn-sm btn-ghost subtle" disabled={pending.disconnect}
            onClick={() => void run('disconnect', () => api.didaImport.disconnect(), { success: '已断开，已删除本机保存的密钥和授权', onFail: status.reload }).then(() => { setLists(undefined); status.reload(); })}>断开</button>
        </div> : <>
          <p className="caption muted">在 developer.dida365.com 创建应用，回调地址（Redirect URI）填 <span className="mono">{s.redirectUri}</span>，然后把 client_id 和 client_secret 填到这里。密钥只保存在本机。</p>
          <form className="field-row" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            <input className="input mono grow" style={{ minWidth: 0 }} aria-label="client_id" placeholder="client_id" value={clientId}
              onChange={(e) => setClientId(e.target.value)} autoComplete="off" spellCheck={false} />
            <input className="input mono grow" style={{ minWidth: 0 }} type="password" aria-label="client_secret" placeholder="client_secret" value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)} autoComplete="off" spellCheck={false} />
            <button type="submit" className="btn btn-sm btn-primary" disabled={!clientId.trim() || !clientSecret.trim() || pending.save}>保存</button>
            {editing && <button type="button" className="btn btn-sm btn-ghost" onClick={() => { setEditing(false); setClientId(''); setClientSecret(''); }}>取消</button>}
          </form>
        </>}
        {pending.connect && <p className="caption muted">已在浏览器打开滴答授权页，授权完成后这里会自动继续（最多等 5 分钟）。</p>}
      </div>}

      {s?.connected && <div className="field">
        <div className="title-row" style={{ justifyContent: 'space-between' }}>
          <span className="field-label">清单与导入位置</span>
          <button type="button" className="btn btn-xs btn-ghost" disabled={pending.lists} onClick={() => void loadLists()}>
            {pending.lists ? <Spinner /> : <Icon name="refresh" size={14} />}{lists ? '刷新' : '读取清单'}</button>
        </div>
        <p className="caption muted">只导入未完成、全天、带重复规则的事项；导入过的不会重复创建，在 {PRODUCT_NAME} 删掉后也不会再导入。农历重复只能导入为日历日程；提醒暂不支持。</p>
        {lists && !lists.length && <p className="empty-inline">滴答里没有任务清单</p>}
        {lists && <ul className="plain-list">
          {lists.map((list) => <li key={list.id} className="field-row" style={{ padding: '4px 0' }}>
            <span className={`grow${list.closed ? ' muted' : ''}`}>{list.name}{list.closed ? '（已归档）' : ''}</span>
            <div className="segmented" role="group" aria-label={`${list.name} 导入到`}>
              {(['calendar', 'task', 'skip'] as const).map((target) => <button key={target} type="button" aria-pressed={list.target === target} disabled={pending[list.id]}
                onClick={() => void run(list.id, () => api.didaImport.setListTarget({ listId: list.id, target })).then((value) => value && setLists(value))}>{targetLabel[target]}</button>)}
            </div>
          </li>)}
        </ul>}
        <div><button type="button" className="btn btn-sm btn-primary" disabled={pending.import || !lists?.some((list) => list.target !== 'skip')} onClick={() => void importNow()}>
          {pending.import && <Spinner />}导入</button></div>
        {report && <Notice tone={report.failed ? 'warning' : 'info'}>{reportText(report)}
          {report.failures.length > 0 && <ul className="plain-list">{report.failures.map((f, i) => <li key={i} className="caption">{f.title}：{f.message}</li>)}</ul>}
        </Notice>}
      </div>}
    </div>
  </Dialog>;
}
