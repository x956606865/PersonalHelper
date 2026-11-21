import type { DragShelfClient } from '../contracts/desktop';
import type { TerminalReloadRequest } from '../contracts/terminal';
import type { TerminalWorkspace } from '../contracts/terminal-workspace';
import { NavigationContext } from './lib/navigation';
import { LanWebSettings } from './pages/lan-web-settings';
import { useCallback, useContext, useEffect, useState } from 'react';
import { PRODUCT_NAME } from '../contracts/product';
import type { TaskView } from '../contracts/tasks';
import { api, errorText } from './lib/bridge';
import { useLive } from './lib/live';
import { currentZone, todayIn } from './lib/time';
import { Icon } from './components/icon';
import type { IconName } from './components/icon';
import { Dialog, Notice, Spinner, ToastHost, useAction } from './components/ui';
import { TodayPage } from './pages/today';
import { ReleaseManager, ReleaseSettings } from './pages/releases';
import { DidaImportManager, DidaImportSettings } from './pages/dida-import';
import { CalendarPage } from './pages/calendar';
import { TodoPage } from './pages/todo';
import { ProjectsPage } from './pages/projects';
import { DashboardPage } from './pages/dashboard';
import { PinboardPage } from './pages/pinboard';
import { ToolsPage } from './pages/tools';
import { TerminalPage } from './pages/terminal';

export type ProjectTab = 'overview' | 'tasks' | 'docs' | 'env' | 'services' | 'git';
export type Route =
  | { page: 'today' }
  | { page: 'dashboard' }
  | { page: 'calendar'; date?: string }
  | { page: 'todo'; view?: TaskView; taskId?: string }
  | { page: 'projects'; projectId?: string; tab?: ProjectTab }
  | { page: 'pinboard' }
  | { page: 'tools' }
  | { page: 'terminal' };
export type Navigate = (route: Route) => void;

const nav: Array<{ page: Route['page']; label: string; icon: IconName; key: string }> = [
  { page: 'today', label: '今日', icon: 'sun', key: '1' },
  // Added later; the older pages keep their ⌘1–⌘5.
  { page: 'dashboard', label: '看板', icon: 'grid', key: '6' },
  { page: 'calendar', label: '日历', icon: 'calendar', key: '2' },
  { page: 'todo', label: '待办', icon: 'listChecks', key: '3' },
  { page: 'projects', label: '项目', icon: 'folder', key: '4' },
  { page: 'pinboard', label: '便利贴墙', icon: 'pin', key: '7' },
  { page: 'tools', label: '工具', icon: 'wrench', key: '5' },
  ...(api.terminal ? [{ page: 'terminal', label: '终端', icon: 'terminal', key: '8' }] as const : []),
];

export type Theme = 'system' | 'light' | 'dark';
export const THEME_KEY = 'reipanel.theme';
export function readTheme(): Theme {
  try { const v = localStorage.getItem(THEME_KEY); return v === 'light' || v === 'dark' ? v : 'system'; } catch { return 'system'; }
}
export function applyTheme(theme: Theme) {
  const root = document.documentElement;
  // Switching themes must not animate every colour across the screen.
  root.classList.add('no-transitions');
  if (theme === 'system') delete root.dataset.theme; else root.dataset.theme = theme;
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('no-transitions')));
}

export function App({ initialWorkspace }: { initialWorkspace: TerminalWorkspace | null }) {
  const enabled = useContext(NavigationContext);
  const [requested, setRoute] = useState<Route>(() => ({ page: initialWorkspace?.visible && enabled.includes('terminal') ? 'terminal' : enabled[0]! }));
  const route: Route = enabled.includes(requested.page) ? requested : { page: enabled[0]! };
  if (route !== requested) setRoute(route);
  const [zone, setZone] = useState(currentZone);
  const [settings, setSettings] = useState(false);
  const [terminalOpened, setTerminalOpened] = useState(false);
  const [reload, setReload] = useState<TerminalReloadRequest | null>(null);
  const cancelReload = useCallback(() => setReload(null), []);
  useEffect(() => api.terminal?.onReloadRequested(request => setReload(current => current ?? request)), []);
  const terminalVisible = route.page === 'terminal';
  useEffect(() => { if (terminalVisible) setTerminalOpened(true); }, [terminalVisible]);
  const [theme, setTheme] = useState<Theme>(readTheme);
  useEffect(() => applyTheme(theme), [theme]);
  useEffect(() => {
    // The Mac time zone can change while the app stays open (PLATFORM-R14 follows the Mac).
    const id = setInterval(() => setZone((z) => { const next = currentZone(); return next === z ? z : next; }), 60_000);
    return () => clearInterval(id);
  }, []);
  const navigate = useCallback<Navigate>((next) => { if (enabled.includes(next.page)) setRoute(next); }, [enabled]);
  // PROJECT-R38: "在 reiPanel 中打开" from the edge dock.
  useEffect(() => api.dock.onNavigate((projectId) => navigate({ page: 'projects', projectId })), [navigate]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (reload || event.defaultPrevented || event.isComposing || (terminalVisible && !event.metaKey)) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      const item = nav.find((n) => n.key === event.key);
      if (item) { event.preventDefault(); navigate({ page: item.page }); }
      if (event.key === ',') { event.preventDefault(); setSettings(true); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate, terminalVisible, reload]);
  return <ToastHost>
    <div className="shell" inert={Boolean(reload)}>
      <nav className="rail" aria-label="主导航">
        <img className="rail-logo" src="./logo.png" alt={PRODUCT_NAME} width={44} height={44} draggable={false} />
        {nav.filter(n => enabled.includes(n.page)).map((n) => <button key={n.page} type="button" className="rail-item" title={`${n.label}（⌘${n.key}）`}
          aria-current={route.page === n.page ? 'page' : undefined} onClick={() => navigate({ page: n.page })}>
          <Icon name={n.icon} size={20} />{n.label}
        </button>)}
        <div className="rail-spacer" />
        <button type="button" className="rail-icon" title="设置（⌘,）" aria-label="设置" onClick={() => setSettings(true)}><Icon name="settings" size={20} /></button>
      </nav>
      {route.page === 'today' && <TodayPage key="today" zone={zone} navigate={navigate} />}
      {route.page === 'dashboard' && <DashboardPage key="dashboard" navigate={navigate} />}
      {route.page === 'calendar' && <CalendarPage key="calendar" zone={zone} initialDate={route.date} />}
      {route.page === 'todo' && <TodoPage key={`todo:${JSON.stringify(route.view ?? null)}:${route.taskId ?? ''}`} zone={zone} initialView={route.view} initialTaskId={route.taskId} />}
      {route.page === 'projects' && <ProjectsPage key="projects" zone={zone} projectId={route.projectId} tab={route.tab} navigate={navigate} />}
      {route.page === 'pinboard' && <PinboardPage navigate={navigate} />}
      {route.page === 'tools' && <ToolsPage key="tools" zone={zone} />}
      {(terminalVisible || terminalOpened) && <TerminalPage openTerminal={() => { setSettings(false); navigate({page:'terminal'}); }} visible={terminalVisible} shortcutsEnabled={!settings && !reload} initialWorkspace={initialWorkspace} />}
    </div>
    {settings && <SettingsDialog theme={theme} onTheme={(t) => { setTheme(t); try { localStorage.setItem(THEME_KEY, t); } catch { /* per-viewer convenience only */ } }}
      zone={zone} onClose={() => setSettings(false)} />}
    {reload && <TerminalReloadDialog request={reload} cancel={cancelReload} />}
  </ToastHost>;
}

function TerminalReloadDialog({ request, cancel }: { request: TerminalReloadRequest; cancel: () => void }) {
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState('');
  const dismiss = useCallback(() => { if (!stopping) cancel(); }, [stopping, cancel]);
  async function confirm() {
    setStopping(true);
    try {
      await api.terminal!.confirmReload(request.force);
    } catch (reason) {
      setStopping(false);
      setError(String(reason));
    }
  }
  return <Dialog title="结束终端会话并刷新窗口？"
    description={`刷新将关闭此窗口中的 ${request.count} 个终端会话，并中断其中运行的命令。`}
    onClose={dismiss} footer={<>
      <button className="btn btn-primary" disabled={stopping} onClick={dismiss}>取消</button>
      <button className="btn btn-secondary" disabled={stopping} onClick={() => void confirm()}>结束会话并刷新</button>
    </>}>{error && <Notice tone="error">{error}</Notice>}</Dialog>;
}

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

function SettingsDialog({ theme, onTheme, zone, onClose }: { theme: Theme; onTheme: (t: Theme) => void; zone: string; onClose: () => void }) {
  const enabled = useContext(NavigationContext);
  const prefs = useLive(() => api.env.getPreferences(), [(l) => api.env.subscribe(l)], []);
  const year = Number(todayIn(zone).slice(0, 4));
  const holidays = useLive(() => api.holidays.query({ startDate: `${year}-01-01`, endDate: `${year}-12-31` }), [(l) => api.holidays.subscribe(l)], [year]);
  const { run, pending } = useAction();
  const status = holidays.data?.years.find((y) => y.year === year);
  const [managing, setManaging] = useState(false);
  // The manager replaces the settings dialog so only one dialog handles Esc at a time.
  const [importing, setImporting] = useState(false);
  const [portableVersion, setPortableVersion] = useState<string | null>(null);
  useEffect(() => { void api.portableUpdate.version().then(setPortableVersion); }, []);
  if (managing) return <ReleaseManager onClose={() => setManaging(false)} />;
  if (importing) return <DidaImportManager onClose={() => setImporting(false)} />;
  return <Dialog title="设置" onClose={onClose} footer={<button type="button" className="btn btn-secondary" data-close onClick={onClose}>完成</button>}>
    <div className="field">
      <span className="field-label">外观</span>
      <div className="segmented" role="group" aria-label="外观">
        {(['system', 'light', 'dark'] as const).map((t) => <button key={t} type="button" aria-pressed={theme === t} onClick={() => onTheme(t)}>
          {t === 'system' ? '跟随系统' : t === 'light' ? '浅色' : '深色'}</button>)}
      </div>
    </div>
    <div className="field" role="group" aria-labelledby="navigation-label">
      <span className="field-label" id="navigation-label">功能模块</span>
      <div className="navigation-options">
        {nav.map(({ page, label, icon }) => <label key={page} className="navigation-option">
          <Icon name={icon} size={16} /><span>{label}</span>
          <input type="checkbox" checked={enabled.includes(page)}
            disabled={pending.navigation || (enabled.length === 1 && enabled[0] === page)}
            onChange={event => { const checked = event.currentTarget.checked; void run('navigation', () => api.navigation.set(page, checked)); }} />
        </label>)}
        {api.shelf && <ShelfOption shelf={api.shelf} />}
      </div>
      {enabled.length === 1 && <span className="caption muted">至少保留一个导航页面</span>}
    </div>
    {portableVersion && <div className="field">
      <span className="field-label">应用更新 <span className="caption muted">v{portableVersion}</span></span>
      <div><button type="button" className="btn btn-sm btn-secondary" disabled={pending.offlineUpdate}
        onClick={() => void run('offlineUpdate', () => api.portableUpdate.chooseFile())}>
        {pending.offlineUpdate ? <Spinner /> : <Icon name="folder" size={14} />}从文件更新
      </button></div>
    </div>}
    <LanWebSettings />
    <div className="field">
      <span className="field-label">env 同名变量</span>
      {prefs.data ? <label className="checkbox-label">
        <input type="checkbox" checked={prefs.data.laterWins} disabled={pending.prefs}
          onChange={(e) => void run('prefs', () => api.env.setPreferences({ expectedRevision: prefs.data!.revision, laterWins: e.target.checked }), { onFail: prefs.reload })} />
        组合应用时总是用排在后面的值，不再逐个询问（对所有项目生效）
      </label> : prefs.error ? <Notice tone="error">{errorText(prefs.error)}</Notice> : <Spinner />}
    </div>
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
    <ReleaseSettings onManage={() => setManaging(true)} />
    <DidaImportSettings onManage={() => setImporting(true)} />
    <p className="caption muted">当前时区：{zone}</p>
  </Dialog>;
}
