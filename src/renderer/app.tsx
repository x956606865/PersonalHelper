import type { NavigationPage } from '../contracts/navigation';
import { SettingsPage } from './pages/settings';
import type { TerminalReloadRequest } from '../contracts/terminal';
import type { TerminalWorkspace } from '../contracts/terminal-workspace';
import { NavigationContext } from './lib/navigation';
import { useCallback, useContext, useEffect, useState } from 'react';
import { PRODUCT_NAME } from '../contracts/product';
import type { TaskView } from '../contracts/tasks';
import { api } from './lib/bridge';
import { currentZone } from './lib/time';
import { Icon } from './components/icon';
import type { IconName } from './components/icon';
import { Dialog, Notice, ToastHost } from './components/ui';
import { TodayPage } from './pages/today';
import { CalendarPage } from './pages/calendar';
import { TodoPage } from './pages/todo';
import { ProjectsPage } from './pages/projects';
import { TablesPage } from './pages/tables';
import { DashboardPage } from './pages/dashboard';
import { PinboardPage } from './pages/pinboard';
import { ToolsPage } from './pages/tools';
import {RssPage} from './pages/rss';
import {HttpPage} from './pages/http-projects';
import {DatabaseAccessDialog} from './pages/database-access';
import {DatabasePage} from './pages/database';
import { TerminalPage } from './pages/terminal';

export type ProjectTab = 'overview' | 'tasks' | 'docs' | 'env' | 'services' | 'git';
export type Route =
  | { page: 'today' }
  | { page: 'dashboard' }
  | { page: 'calendar'; date?: string }
  | { page: 'todo'; view?: TaskView; taskId?: string }
  | { page: 'projects'; projectId?: string; tab?: ProjectTab }
  | { page: 'tables'; tableId?: string }
  | { page: 'pinboard' }
  | { page: 'settings'; section?:'ai' }
  | { page: 'tools' }
  | { page: 'rss' }
  | { page: 'http'; projectId?:string }
  | { page: 'database' }
  | { page: 'terminal' };
export type Navigate = (route: Route) => void;

const nav: Array<{ page: NavigationPage; label: string; icon: IconName; key?: string }> = [
  { page: 'today', label: '今日', icon: 'sun', key: '1' },
  // Added later; the older pages keep their ⌘1–⌘5.
  { page: 'dashboard', label: '看板', icon: 'grid', key: '6' },
  { page: 'calendar', label: '日历', icon: 'calendar', key: '2' },
  { page: 'todo', label: '待办', icon: 'listChecks', key: '3' },
  { page: 'projects', label: '项目', icon: 'folder', key: '4' },
  ...(api.tables ? [{ page: 'tables', label: '表格', icon: 'table' }] as const : []),
  { page: 'pinboard', label: '便利贴墙', icon: 'pin', key: '7' },
  { page: 'tools', label: '工具', icon: 'wrench', key: '5' },
  ...(api.rss ? [{page:'rss',label:'RSS',icon:'rss'}] as const : []),
  ...(api.http ? [{page:'http',label:'接口',icon:'link'}] as const : []),
  ...(api.database ? [{ page:'database',label:'数据库',icon:'database',key:'9' }] as const : []),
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
  const route: Route = requested.page === 'settings' || enabled.includes(requested.page) ? requested : { page: enabled[0]! };
  if (route !== requested) setRoute(route);
  const [accessProfile,setAccessProfile]=useState<string>();
  const [accessTarget,setAccessTarget]=useState<{id:string}>();
  useEffect(()=>api.database?.onAccessChanged(id=>{if(id){setAccessTarget({id});setAccessProfile(old=>old??'');}}),[]);
  const [zone, setZone] = useState(currentZone);
  const [terminalOpened, setTerminalOpened] = useState(false);
  const httpVisible = route.page === 'http';
  const [httpOpened, setHttpOpened] = useState(httpVisible);
  useEffect(() => { if (httpVisible) setHttpOpened(true); }, [httpVisible]);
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
  const navigate = useCallback<Navigate>((next) => { if (next.page === 'settings' || enabled.includes(next.page)) setRoute(next); }, [enabled]);
  // PROJECT-R38: "在 reiPanel 中打开" from the edge dock.
  useEffect(() => api.dock.onNavigate((projectId) => navigate({ page: 'projects', projectId })), [navigate]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (reload || event.defaultPrevented || event.isComposing || (terminalVisible && !event.metaKey)) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      const item = nav.find((n) => n.key === event.key);
      if (item) { event.preventDefault(); navigate({ page: item.page }); }
      if (event.key === ',') { event.preventDefault(); navigate({ page: 'settings' }); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate, terminalVisible, reload]);
  return <ToastHost>
    <div className="shell" inert={Boolean(reload)}>
      <nav className="rail" aria-label="主导航">
        <img className="rail-logo" src="./logo.png" alt={PRODUCT_NAME} width={44} height={44} draggable={false} />
        {nav.filter(n => enabled.includes(n.page)).map((n) => <button key={n.page} type="button" className="rail-item" title={n.key?`${n.label}（⌘${n.key}）`:n.label}
          aria-current={route.page === n.page ? 'page' : undefined} onClick={() => navigate({ page: n.page })}>
          <Icon name={n.icon} size={20} />{n.label}
        </button>)}
        <div className="rail-spacer" />
        <button type="button" className="rail-icon" title="设置（⌘,）" aria-label="设置" aria-current={route.page === 'settings' ? 'page' : undefined} onClick={() => navigate({ page: 'settings' })}><Icon name="settings" size={20} /></button>
      </nav>
      {route.page === 'today' && <TodayPage key="today" zone={zone} navigate={navigate} />}
      {route.page === 'dashboard' && <DashboardPage key="dashboard" navigate={navigate} />}
      {route.page === 'calendar' && <CalendarPage key="calendar" zone={zone} initialDate={route.date} />}
      {route.page === 'todo' && <TodoPage key={`todo:${JSON.stringify(route.view ?? null)}:${route.taskId ?? ''}`} zone={zone} initialView={route.view} initialTaskId={route.taskId} />}
      {route.page === 'projects' && <ProjectsPage key="projects" zone={zone} projectId={route.projectId} tab={route.tab} navigate={navigate} />}
      {route.page === 'tables' && api.tables && <TablesPage key="tables" requestedTableId={route.tableId} navigate={navigate} />}
      {route.page === 'pinboard' && <PinboardPage navigate={navigate} />}
      {enabled.includes('http') && (httpVisible || httpOpened) && <HttpPage visible={httpVisible} requestedId={route.page==='http'?route.projectId:undefined} navigate={navigate}/>}
      {route.page === 'rss' && <RssPage/>}
      {route.page === 'database' && <DatabasePage openAccess={setAccessProfile}/>}
      {route.page === 'tools' && <ToolsPage key="tools" zone={zone} />}
      {(terminalVisible || terminalOpened) && <TerminalPage openTerminal={() => navigate({ page: 'terminal' })} visible={terminalVisible} shortcutsEnabled={route.page !== 'settings' && !reload} initialWorkspace={initialWorkspace} />}
      {route.page === 'settings' && <SettingsPage initialSection={route.section} nav={nav} theme={theme} onTheme={(t) => { setTheme(t); try { localStorage.setItem(THEME_KEY, t); } catch { /* per-viewer convenience only */ } }}
        zone={zone} />}
    </div>
    {accessProfile!==undefined && <DatabaseAccessDialog initial={accessProfile} target={accessTarget} close={()=>{setAccessProfile(undefined);setAccessTarget(undefined);}}/>}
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
