import { useContext, useEffect, useState } from 'react';
import type { DragShelfClient } from '../../contracts/desktop';
import type { NavigationChange, NavigationPage } from '../../contracts/navigation';
import { WORKSPACE_TAB_META, type PerspectiveMode } from '../workspace/workspace-meta';
import type { Theme } from '../app';
import { Icon, type IconName } from '../components/icon';
import { Notice, Spinner, useAction } from '../components/ui';
import { api, errorText } from '../lib/bridge';
import { useLive } from '../lib/live';
import { NavigationContext } from '../lib/navigation';
import { todayIn } from '../lib/time';
import { AiConnections } from './ai-connections';
import { DidaImportManager, DidaImportSettings } from './dida-import';
import { LanWebSettings } from './lan-web-settings';
import { ReleaseManager, ReleaseSettings } from './releases';
import './settings.css';

const sections = [
  { id: 'general', label: '通用', icon: 'settings' },
  { id: 'ai', label: 'AI 服务', icon: 'link' },
  { id: 'network', label: '网络与共享', icon: 'server' },
  { id: 'projects', label: '项目环境', icon: 'folder' },
  { id: 'calendar', label: '日历', icon: 'calendar' },
  { id: 'sources', label: '数据来源', icon: 'download' },
] as const;
type Section = typeof sections[number]['id'];

function ShelfOption({ shelf }: { shelf: DragShelfClient }) {
  const enabled = useLive(shelf.getEnabled, [shelf.onEnabledChanged], [shelf]);
  const { run, pending } = useAction();
  return <label className="navigation-option">
    <Icon name="inbox" size={16} /><span>屏幕边缘暂存区</span>
    <input type="checkbox" checked={enabled.data === true} disabled={enabled.data === undefined || pending.shelf}
      onChange={event => {
        const checked = event.currentTarget.checked;
        void run('shelf', () => shelf.setEnabled(checked), { onFail: enabled.reload });
      }} />
  </label>;
}

export function SettingsPage({ theme, onTheme, zone, nav, initialSection, initialPerspective }: {
  initialSection?: Section; initialPerspective: PerspectiveMode;
  theme: Theme; onTheme: (t: Theme) => void; zone: string;
  nav: Array<{ page: NavigationPage; label: string; icon: IconName }>;
}) {
  const { enabled, folded, workspace } = useContext(NavigationContext);
  const [perspective, setPerspective] = useState(initialPerspective);
  const apply = (change: NavigationChange) => void run('navigation', () => api.navigation.configure(change));
  const prefs = useLive(() => api.env.getPreferences(), [(l) => api.env.subscribe(l)], []);
  const year = Number(todayIn(zone).slice(0, 4));
  const holidays = useLive(() => api.holidays.query({ startDate: `${year}-01-01`, endDate: `${year}-12-31` }), [(l) => api.holidays.subscribe(l)], [year]);
  const { run, pending } = useAction();
  const status = holidays.data?.years.find((y) => y.year === year);
  const [managing, setManaging] = useState(false);
  const [importing, setImporting] = useState(false);
  const [portableVersion, setPortableVersion] = useState<string | null>(null);
  useEffect(() => { void api.portableUpdate.version().then(setPortableVersion); }, []);
  const [section, setSection] = useState<Section>(initialSection ?? 'general');
  return <main className="page settings-page"><div className="page-inner">
    <h1 className="page-title">设置</h1>
    <div className="settings-layout">
      <nav className="settings-menu" aria-label="设置分类">{sections.map(item =>
        <button key={item.id} aria-current={section === item.id ? 'page' : undefined} onClick={() => setSection(item.id)}>
          <Icon name={item.icon} /><span>{item.label}</span>
        </button>)}</nav>
      <section className="settings-panel" aria-labelledby="settings-heading">
        <h2 id="settings-heading">{sections.find(item => item.id === section)?.label}</h2>
        {section === 'general' && <>
          <div className="field">
            <span className="field-label">外观</span>
            <div className="segmented" role="group" aria-label="外观">
              {(['system', 'light', 'dark'] as const).map((t) => <button key={t} type="button" aria-pressed={theme === t} onClick={() => onTheme(t)}>
                {t === 'system' ? '跟随系统' : t === 'light' ? '浅色' : '深色'}</button>)}
            </div>
          </div>
          <div className="field" role="group" aria-labelledby="navigation-label">
            <span className="field-label" id="navigation-label">功能模块</span>
            <div className="segmented" role="group" aria-label="导航视角">
              <button type="button" aria-pressed={perspective === 'feature'} onClick={() => setPerspective('feature')}>功能视角</button>
              <button type="button" aria-pressed={perspective === 'workspace'} onClick={() => setPerspective('workspace')}>项目视角</button>
            </div>
            {perspective === 'feature'
              ? <ModuleOrder key="feature" nav={nav} enabled={enabled} folded={folded} busy={pending.navigation}
                  toggle={(page, enabled) => apply({ kind: 'enable', page, enabled })}
                  fold={(page, folded) => apply({ kind: 'fold', page, folded })}
                  move={(page, target, position) => apply({ kind: 'move', page, target, position })} />
              : <ModuleOrder key="workspace" nav={workspace.order.map(page => ({page, ...WORKSPACE_TAB_META[page]}))}
                  folded={workspace.folded} busy={pending.navigation}
                  fold={(page, folded) => apply({ kind: 'workspaceFold', page, folded })}
                  move={(page, target, position) => apply({ kind: 'workspaceMove', page, target, position })} />}
            {perspective === 'feature' && enabled.length === 1 && <span className="caption muted">至少保留一个导航页面</span>}
          </div>
          {api.shelf && <div className="field"><ShelfOption shelf={api.shelf} /></div>}
          {portableVersion && <div className="field">
            <span className="field-label">应用更新 <span className="caption muted">v{portableVersion}</span></span>
            <div><button type="button" className="btn btn-sm btn-secondary" disabled={pending.offlineUpdate}
              onClick={() => void run('offlineUpdate', () => api.portableUpdate.chooseFile())}>
              {pending.offlineUpdate ? <Spinner /> : <Icon name="folder" size={14} />}从文件更新
            </button></div>
          </div>}
        </>}
        {section === 'ai' && <AiConnections />}
        {section === 'network' && <LanWebSettings />}
        {section === 'projects' &&
          <div className="field">
            <span className="field-label">env 同名变量</span>
            {prefs.data ? <label className="checkbox-label">
              <input type="checkbox" checked={prefs.data.laterWins} disabled={pending.prefs}
                onChange={(e) => void run('prefs', () => api.env.setPreferences({ expectedRevision: prefs.data!.revision, laterWins: e.target.checked }), { onFail: prefs.reload })} />
              组合应用时总是用排在后面的值，不再逐个询问（对所有项目生效）
            </label> : prefs.error ? <Notice tone="error">{errorText(prefs.error)}</Notice> : <Spinner />}
          </div>
        }
        {section === 'calendar' && <>
          <div className="field">
            <span className="field-label">节假日数据</span>
            <p className="muted" style={{ fontSize: 13 }}>
              {status ? status.availability === 'available'
                ? `${year} 年数据已就绪（${status.origin === 'bundled' ? '内置' : '已联网更新'}）${status.lastError ? '，上次检查更新没成功，继续使用本地数据' : ''}。`
                : `还没有 ${year} 年的放假安排，日期旁会显示“数据缺失”。` : '正在读取…'}
            </p>
            <div><button type="button" className="btn btn-sm btn-secondary" disabled={pending.holidays}
              onClick={() => void run('holidays', () => api.holidays.refresh({ years: [year, year + 1] }), { success: '已检查节假日更新', onFail: holidays.reload })}>
              {pending.holidays ? <Spinner /> : <Icon name="refresh" size={14} />}检查更新
            </button></div>
          </div>
          <p className="caption muted">当前时区　{zone}</p>
        </>}
        {section === 'sources' && !managing && !importing && <>
          <ReleaseSettings onManage={() => setManaging(true)} />
          <DidaImportSettings onManage={() => setImporting(true)} />
        </>}
      </section>
    </div></div>
    {managing && <ReleaseManager onClose={() => setManaging(false)} />}
    {importing && <DidaImportManager onClose={() => setImporting(false)} />}
  </main>;
}


function ModuleOrder<T extends string>({ nav, enabled, folded, busy, toggle, fold, move }: {
  nav: {page: T; label: string; icon: IconName}[]; enabled?: T[]; folded: T[]; busy?: boolean;
  toggle?: (page: T, enabled: boolean) => void; fold: (page: T, folded: boolean) => void;
  move: (page: T, target: T, position: 'before' | 'after') => void;
}) {
  const [dragging, setDragging] = useState<T>();
  const [over, setOver] = useState<T>();
  return (
    <div className="module-order">
      {nav.map(({ page, label, icon }, index) => {
        const checked = enabled?.includes(page) ?? true;
        return <div className="module-row" key={page} data-drop={dragging !== page && over === page || undefined}
          onDragOver={event => {
            if (!dragging) return;
            event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setOver(page);
          }}
          onDrop={event => {
            if (!dragging) return;
            event.preventDefault();
            if (dragging !== page) move(dragging, page, nav.findIndex(item => item.page === dragging) < index ? 'after' : 'before');
            setDragging(undefined); setOver(undefined);
          }}>
          <span className="module-grip" draggable={!busy} title={`拖动排序：${label}`}
            onDragStart={event => {
              event.dataTransfer.setData('text/plain', page); event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setDragImage(event.currentTarget.parentElement!, 18, 16); setDragging(page);
            }} onDragEnd={() => { setDragging(undefined); setOver(undefined); }}><Icon name="grip" size={14} /></span>
          <label className="module-toggle">
            {toggle && <input type="checkbox" checked={checked} disabled={busy || (checked && enabled?.length === 1)}
              onChange={event => toggle(page, event.currentTarget.checked)} />}
            <Icon name={icon} size={16} /><span>{label}</span>
          </label>
          <select className="select module-position" aria-label={label + '展示位置'} value={folded.includes(page) ? 'more' : 'rail'}
            disabled={!checked || busy} onChange={event => fold(page, event.target.value === 'more')}>
            <option value="rail">导航栏</option><option value="more">更多</option>
          </select>
          <div className="module-arrows">
            <button className="btn btn-icon btn-sm btn-ghost" aria-label={'上移' + label} disabled={!index || busy}
              onClick={() => move(page, nav[index - 1]!.page, 'before')}><Icon name="chevronUp" size={14} /></button>
            <button className="btn btn-icon btn-sm btn-ghost" aria-label={'下移' + label} disabled={index === nav.length - 1 || busy}
              onClick={() => move(page, nav[index + 1]!.page, 'after')}><Icon name="chevronDown" size={14} /></button>
          </div>
        </div>;
      })}
    </div>
  );
}
