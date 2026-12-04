import './workspace/workspace.css';
import type { NavigationPage } from '../contracts/navigation';
import type { Project, ProjectDirectory } from '../contracts/organization';
import type { ProjectGroup, WorkspaceTab, WorkspaceTarget } from '../contracts/project-groups';
import { success } from '../contracts/result';
import type { TaskView } from '../contracts/tasks';
import type { TerminalReloadRequest } from '../contracts/terminal';
import type { TerminalWorkspace } from '../contracts/terminal-workspace';
import {
  resolveActiveWorkspaceTab,
  resolveWorkspace,
  visibleWorkspaceTabs,
  workspaceScopeKey,
} from '../core/project-workspace';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './components/icon';
import type { IconName } from './components/icon';
import { Dialog, Notice, ToastHost, useToast } from './components/ui';
import { api, errorText } from './lib/bridge';
import { useLive } from './lib/live';
import { listAllProjects } from './lib/projects';
import { NavigationContext } from './lib/navigation';
import { currentZone } from './lib/time';
import { CalendarPage } from './pages/calendar';
import { DashboardPage } from './pages/dashboard';
import { DatabasePage } from './pages/database';
import { DatabaseAccessDialog } from './pages/database-access';
import { DatabaseSandboxDialog } from './pages/database-sandbox';
import { HttpPage } from './pages/http-projects';
import { PinboardPage } from './pages/pinboard';
import { ProjectsPage } from './pages/projects';
import { RssPage } from './pages/rss';
import { SettingsPage } from './pages/settings';
import { TableReferenceContext } from './components/table-reference';
import { ProjectTableDialog, TablesPage } from './pages/tables';
import {
  GLOBAL_TERMINAL_SCOPE,
  TerminalPage,
  type WorkspaceDirectoryLaunchRequest,
  type WorkspaceTerminalQuickTargets,
} from './pages/terminal';
import { savedHosts, subscribeSavedHosts } from './pages/terminal-ssh-hosts';
import { TodoPage } from './pages/todo';
import { TodayPage } from './pages/today';
import { ToolsPage } from './pages/tools';
import { ProjectGroupDialog } from './workspace/project-group-dialog';
import { WorkspaceDocs } from './workspace/workspace-docs';
import { WorkspaceEnv } from './workspace/workspace-env';
import { WorkspaceGit } from './workspace/workspace-git';
import {
  readSavedPerspective,
  readSavedWorkspaceTab,
  readSavedWorkspaceTarget,
  WORKSPACE_TAB_META,
  writeSavedPerspective,
  writeSavedWorkspaceTab,
  writeSavedWorkspaceTarget,
  type PerspectiveMode,
} from './workspace/workspace-meta';
import { WorkspaceOverview } from './workspace/workspace-overview';
import { WorkspaceRail } from './workspace/workspace-rail';
import { ServicesDirectory, WorkspaceServices } from './workspace/workspace-services';
import { WorkspaceSwitcherDialog } from './workspace/workspace-switcher';
import { WorkspaceTasks } from './workspace/workspace-tasks';

export type ProjectTab = 'overview' | 'tasks' | 'docs' | 'env' | 'services' | 'git';
export type Route =
  | { page: 'today' }
  | { page: 'dashboard' }
  | { page: 'calendar'; date?: string }
  | { page: 'todo'; view?: TaskView; taskId?: string }
  | { page: 'projects'; projectId?: string; tab?: ProjectTab }
  | { page: 'tables'; tableId?: string }
  | { page: 'pinboard' }
  | { page: 'settings'; section?: 'ai' }
  | { page: 'tools' }
  | { page: 'rss' }
  | { page: 'services' }
  | { page: 'http'; projectId?: string }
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
  ...(api.tables ? ([{ page: 'tables', label: '表格', icon: 'table' }] as const) : []),
  { page: 'pinboard', label: '便利贴墙', icon: 'pin', key: '7' },
  { page: 'tools', label: '工具', icon: 'wrench', key: '5' },
  { page: 'services', label: '后台服务', icon: 'server' },
  ...(api.rss ? ([{ page: 'rss', label: 'RSS', icon: 'rss' }] as const) : []),
  ...(api.http ? ([{ page: 'http', label: '接口', icon: 'link' }] as const) : []),
  ...(api.database ? ([{ page: 'database', label: '数据库', icon: 'database', key: '9' }] as const) : []),
  ...(api.terminal ? ([{ page: 'terminal', label: '终端', icon: 'terminal', key: '8' }] as const) : []),
];

export type Theme = 'system' | 'light' | 'dark';
export const THEME_KEY = 'reipanel.theme';
export function readTheme(): Theme {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}
export function applyTheme(theme: Theme) {
  const root = document.documentElement;
  // Switching themes must not animate every colour across the screen.
  root.classList.add('no-transitions');
  if (theme === 'system') delete root.dataset.theme;
  else root.dataset.theme = theme;
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('no-transitions')));
}

export function App({ initialWorkspace }: { initialWorkspace: TerminalWorkspace | null }) {
  return (
    <ToastHost>
      <AppBody initialWorkspace={initialWorkspace} />
    </ToastHost>
  );
}

function AppBody({ initialWorkspace }: { initialWorkspace: TerminalWorkspace | null }) {
  const { enabled, order, folded, workspace: workspaceLayout } = useContext(NavigationContext);
  const toast = useToast();
  useEffect(() => api.services.subscribe(event => {
    if (event.type === 'services.runtime' && event.notice && document.hasFocus()) toast('error', event.notice);
  }), [toast]);
  const [perspective, setPerspective] = useState<PerspectiveMode>(readSavedPerspective);
  const [requested, setRoute] = useState<Route>(() => ({
    page: perspective === 'feature' && initialWorkspace?.visible && enabled.includes('terminal') ? 'terminal' : enabled[0]!,
  }));
  const route: Route = requested.page === 'settings' || enabled.includes(requested.page) ? requested : { page: enabled[0]! };
  if (route !== requested) setRoute(route);

  // Dual-perspective state (WORKSPACE-R3, R4, R5)
  const [workspaceTarget, setWorkspaceTarget] = useState<WorkspaceTarget | null>(readSavedWorkspaceTarget);
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>(() => {
    const savedTarget = readSavedWorkspaceTarget();
    return (savedTarget && readSavedWorkspaceTab(workspaceScopeKey(savedTarget))) ?? 'overview';
  });
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [groupDialog, setGroupDialog] = useState<{ group?: ProjectGroup; sharing?: boolean } | null>(null);
  const launchSeq = useRef(0);
  const [pendingDirLaunch, setPendingDirLaunch] = useState<WorkspaceDirectoryLaunchRequest | null>(null);

  const projectsState = useLive(
    () => listAllProjects('active'),
    [(l) => api.projects.subscribe(l)],
    [],
  );
  const groupsClient = api.projectGroups;
  const groupsState = useLive(
    () => (groupsClient ? groupsClient.list() : Promise.resolve({ ok: true as const, value: [] as ProjectGroup[] })),
    groupsClient ? [(l) => groupsClient.subscribe(() => l())] : [],
    [],
  );

  const activeProjects = projectsState.data ?? [];
  const projectGroups = groupsState.data ?? [];
  const dataReady = Boolean(projectsState.data && groupsState.data);

  const resolvedWorkspace = useMemo(
    () => (workspaceTarget ? resolveWorkspace(workspaceTarget, projectGroups, activeProjects) : null),
    [workspaceTarget, projectGroups, activeProjects],
  );

  useEffect(() => {
    if (perspective === 'workspace' && dataReady && !resolvedWorkspace) {
      setPerspective('feature');
      writeSavedPerspective('feature');
    }
  }, [perspective, dataReady, resolvedWorkspace]);

  const workspaceVisibleTabs = useMemo(
    () => (resolvedWorkspace ? visibleWorkspaceTabs(enabled, resolvedWorkspace.hiddenTabs) : []),
    [enabled, resolvedWorkspace],
  );
  const activeWorkspaceTab = resolveActiveWorkspaceTab(workspaceTab, workspaceVisibleTabs);

  const inWorkspace = perspective === 'workspace' && resolvedWorkspace !== null;
  const settingsActive = route.page === 'settings';

  // Workspace directories & SSH hosts for quick terminal launching (WORKSPACE-R12)
  const wsProjectIdsKey = resolvedWorkspace?.projects.map((p) => p.id).join(',') ?? '';
  const wsDirectoriesState = useLive(
    async () => {
      const projects = resolvedWorkspace?.projects ?? [];
      const results = await Promise.all(
        projects.map((p) => api.projectDirectory.get({ id: p.id })),
      );
      const rows: Array<{ project: Project; dir: ProjectDirectory }> = [];
      for (let i = 0; i < projects.length; i++) {
        const res = results[i]!;
        if (res.ok) rows.push({ project: projects[i]!, dir: res.value });
      }
      return success({ projectIds: wsProjectIdsKey, rows });
    },
    [(l) => api.projects.subscribe(l)],
    [wsProjectIdsKey],
  );

  const [sshHosts, setSshHosts] = useState(savedHosts);
  useEffect(() => subscribeSavedHosts(() => setSshHosts(savedHosts())), []);

  const workspaceQuickTargets = useMemo<WorkspaceTerminalQuickTargets | undefined>(() => {
    const directories = wsDirectoriesState.data;
    if (!inWorkspace || !resolvedWorkspace || directories?.projectIds !== wsProjectIdsKey) return undefined;
    const dirs = directories.rows.flatMap(({ project, dir }) =>
      dir.state === 'ok' && dir.directory
        ? [{ projectId: project.id, label: project.name, cwd: dir.directory }]
        : [],
    );
    const primaryDir = dirs.find((d) => d.projectId === resolvedWorkspace.primaryProject.id) ?? dirs[0];
    const memberNameById = new Map(resolvedWorkspace.projects.map((p) => [p.id, p.name]));
    const hosts = sshHosts.flatMap((host) =>
      host.projectId && memberNameById.has(host.projectId)
        ? [{ host, projectLabel: memberNameById.get(host.projectId) }]
        : [],
    );
    return {
      defaultDirectory: primaryDir ? { label: primaryDir.label, cwd: primaryDir.cwd } : undefined,
      directories: dirs,
      sshHosts: hosts,
    };
  }, [inWorkspace, resolvedWorkspace, wsProjectIdsKey, wsDirectoriesState.data, sshHosts]);

  const [referenceTables, setReferenceTables] = useState<string[]>([]);
  const referenceTools = useMemo(() => api.tables && ({
    client: api.tables, openTable: (id: string) => setReferenceTables(stack => [...stack, id]),
  }), []);
  const [accessProfile, setAccessProfile] = useState<string>();
  const [accessTarget, setAccessTarget] = useState<{ id: string }>();
  const [sandboxNoticeOpen, setSandboxNoticeOpen] = useState(false);
  useEffect(
    () =>
      api.database?.onAccessChanged((id) => {
        if (!id) return;
        if (id.startsWith('slice:')) {
          setSandboxNoticeOpen(true);
          return;
        }
        setAccessTarget({ id });
        setAccessProfile((old) => old ?? '');
      }),
    [],
  );

  const [zone, setZone] = useState(currentZone);
  const httpVisible = !settingsActive && (inWorkspace ? activeWorkspaceTab === 'http' : route.page === 'http');
  const [httpOpened, setHttpOpened] = useState(httpVisible);
  useEffect(() => {
    if (httpVisible) setHttpOpened(true);
  }, [httpVisible]);

  const [reload, setReload] = useState<TerminalReloadRequest | null>(null);
  const cancelReload = useCallback(() => setReload(null), []);
  useEffect(() => api.terminal?.onReloadRequested((request) => setReload((current) => current ?? request)), []);

  const terminalVisible = !settingsActive && (inWorkspace ? activeWorkspaceTab === 'terminal' : route.page === 'terminal');
  const [terminalOpened, setTerminalOpened] = useState(terminalVisible);
  useEffect(() => {
    if (terminalVisible) setTerminalOpened(true);
  }, [terminalVisible]);

  const [theme, setTheme] = useState<Theme>(readTheme);
  useEffect(() => applyTheme(theme), [theme]);
  useEffect(() => {
    // The Mac time zone can change while the app stays open (PLATFORM-R14 follows the Mac).
    const id = setInterval(() => setZone((z) => {
      const next = currentZone();
      return next === z ? z : next;
    }), 60_000);
    return () => clearInterval(id);
  }, []);

  const enterWorkspace = useCallback(
    (target: WorkspaceTarget, preferredTab?: WorkspaceTab) => {
      const key = workspaceScopeKey(target);
      const requestedTab = preferredTab ?? (inWorkspace ? activeWorkspaceTab : readSavedWorkspaceTab(key));
      const group = target.kind === 'group' ? projectGroups.find((g) => g.id === target.groupId) : undefined;
      const nextTab = resolveActiveWorkspaceTab(requestedTab ?? undefined, visibleWorkspaceTabs(enabled, group?.hiddenTabs ?? []));
      setWorkspaceTarget(target);
      writeSavedWorkspaceTarget(target);
      setWorkspaceTab(nextTab);
      writeSavedWorkspaceTab(key, nextTab);
      setPerspective('workspace');
      writeSavedPerspective('workspace');
      setRoute((prev) => (prev.page === 'settings' ? { page: enabled[0]! } : prev));
    },
    [enabled, inWorkspace, activeWorkspaceTab, projectGroups],
  );

  const returnToFeature = useCallback(() => {
    setPerspective('feature');
    writeSavedPerspective('feature');
    setRoute((prev) => (prev.page === 'settings' ? { page: enabled[0]! } : prev));
  }, [enabled]);

  const selectWorkspaceTab = useCallback(
    (tab: WorkspaceTab) => {
      setWorkspaceTab(tab);
      if (resolvedWorkspace) writeSavedWorkspaceTab(resolvedWorkspace.key, tab);
      setRoute((prev) => (prev.page === 'settings' ? { page: enabled[0]! } : prev));
    },
    [enabled, resolvedWorkspace],
  );

  const handleRailEnterWorkspace = useCallback(() => {
    const candidate = workspaceTarget ?? readSavedWorkspaceTarget();
    if (candidate && resolveWorkspace(candidate, projectGroups, activeProjects)) {
      enterWorkspace(candidate);
      return;
    }
    setSwitcherOpen(true);
  }, [workspaceTarget, projectGroups, activeProjects, enterWorkspace]);

  const navigate = useCallback<Navigate>(
    (next) => {
      if (next.page === 'settings') {
        setRoute(next);
        return;
      }
      if (enabled.includes(next.page)) {
        setPerspective('feature');
        writeSavedPerspective('feature');
        setRoute(next);
      }
    },
    [enabled],
  );

  const openTerminalForScope = useCallback(
    (targetScope?: string) => {
      if (targetScope && targetScope.startsWith('group:')) {
        enterWorkspace({ kind: 'group', groupId: targetScope.slice('group:'.length) }, 'terminal');
        return;
      }
      if (targetScope && targetScope.startsWith('project:')) {
        enterWorkspace({ kind: 'project', projectId: targetScope.slice('project:'.length) }, 'terminal');
        return;
      }
      navigate({ page: 'terminal' });
    },
    [enterWorkspace, navigate],
  );

  // PROJECT-R38: "在 reiPanel 中打开" from the edge dock.
  useEffect(() => api.dock.onNavigate((projectId) => navigate({ page: 'projects', projectId })), [navigate]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (reload || event.defaultPrevented || event.isComposing || (terminalVisible && !event.metaKey)) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (event.key === ',') {
        event.preventDefault();
        setRoute({ page: 'settings' });
        return;
      }
      if (inWorkspace) {
        const wsTab = workspaceVisibleTabs.find((tab) => WORKSPACE_TAB_META[tab].shortcut === event.key);
        if (wsTab) {
          event.preventDefault();
          selectWorkspaceTab(wsTab);
        }
        return;
      }
      const item = nav.find((n) => n.key === event.key);
      if (item && enabled.includes(item.page)) {
        event.preventDefault();
        navigate({ page: item.page });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    reload,
    terminalVisible,
    inWorkspace,
    workspaceVisibleTabs,
    selectWorkspaceTab,
    enabled,
    navigate,
  ]);

  const orderedNav = useMemo(() => order.flatMap(page => nav.filter(item => item.page === page)), [order]);
  const featureNav = orderedNav.filter(item => enabled.includes(item.page));
  const httpScope = useMemo(
    () =>
      inWorkspace && resolvedWorkspace
        ? {
            key: resolvedWorkspace.key,
            projects: resolvedWorkspace.projects,
            primaryProjectId: resolvedWorkspace.primaryProject.id,
          }
        : undefined,
    [inWorkspace, resolvedWorkspace],
  );
  const databaseScope = useMemo(
    () =>
      inWorkspace && resolvedWorkspace
        ? {
            key: resolvedWorkspace.key,
            name: resolvedWorkspace.name,
            projects: resolvedWorkspace.projects,
            primaryProjectId: resolvedWorkspace.primaryProject.id,
          }
        : undefined,
    [inWorkspace, resolvedWorkspace],
  );
  const tablesScope = useMemo(
    () =>
      inWorkspace && resolvedWorkspace
        ? {
            key: resolvedWorkspace.key,
            projects: resolvedWorkspace.projects,
            primaryProjectId: resolvedWorkspace.primaryProject.id,
          }
        : undefined,
    [inWorkspace, resolvedWorkspace],
  );

  return (
    <TableReferenceContext.Provider value={referenceTools}>
      <div className="shell" inert={Boolean(reload)}>
        <WorkspaceRail
          mode={inWorkspace ? 'workspace' : 'feature'}
          featureNav={featureNav.filter(item => !folded.includes(item.page))}
          moreNav={featureNav.filter(item => folded.includes(item.page))}
          activeFeaturePage={route.page}
          onSelectFeaturePage={(page) => navigate({ page })}
          onOpenSettings={() => setRoute({ page: 'settings' })}
          settingsActive={settingsActive}
          workspace={resolvedWorkspace}
          workspaceTabs={workspaceLayout.order.filter(tab => workspaceVisibleTabs.includes(tab))}
          workspaceFolded={workspaceLayout.folded}
          activeWorkspaceTab={activeWorkspaceTab}
          onSelectWorkspaceTab={selectWorkspaceTab}
          onEnterWorkspacePerspective={handleRailEnterWorkspace}
          onReturnToFeaturePerspective={returnToFeature}
          onOpenWorkspaceSwitcher={() => setSwitcherOpen(true)}
        />

        {settingsActive && (
          <SettingsPage
            initialSection={route.section}
            nav={orderedNav}
            initialPerspective={inWorkspace ? 'workspace' : 'feature'}
            theme={theme}
            onTheme={(t) => {
              setTheme(t);
              try {
                localStorage.setItem(THEME_KEY, t);
              } catch {
                /* per-viewer convenience only */
              }
            }}
            zone={zone}
          />
        )}

        {!settingsActive && !inWorkspace && (
          <>
            {route.page === 'today' && <TodayPage key="today" zone={zone} navigate={navigate} />}
            {route.page === 'dashboard' && <DashboardPage key="dashboard" navigate={navigate} />}
            {route.page === 'calendar' && <CalendarPage key="calendar" zone={zone} initialDate={route.date} />}
            {route.page === 'todo' && (
              <TodoPage
                key={`todo:${JSON.stringify(route.view ?? null)}:${route.taskId ?? ''}`}
                zone={zone}
                initialView={route.view}
                initialTaskId={route.taskId}
              />
            )}
            {route.page === 'projects' && (
              <ProjectsPage
                key="projects"
                zone={zone}
                projectId={route.projectId}
                tab={route.tab}
                navigate={navigate}
                onEnterWorkspace={enterWorkspace}
              />
            )}
            {route.page === 'tables' && api.tables && (
              <TablesPage key="tables" requestedTableId={route.tableId} navigate={navigate} />
            )}
            {route.page === 'pinboard' && <PinboardPage navigate={navigate} />}
            {route.page === 'services' && <ServicesDirectory global projects={activeProjects} primaryProjectId={null} title="后台服务" />}
            {route.page === 'rss' && <RssPage />}
            {route.page === 'database' && <DatabasePage key="db:global" openAccess={setAccessProfile} />}
            {route.page === 'tools' && <ToolsPage key="tools" zone={zone} />}
          </>
        )}

        {!settingsActive && inWorkspace && resolvedWorkspace && (
          <>
            {activeWorkspaceTab === 'overview' && (
              <WorkspaceOverview
                key={`overview:${resolvedWorkspace.key}`}
                workspace={resolvedWorkspace}
                zone={zone}
                onSelectTab={selectWorkspaceTab}
                onOpenTerminalAtDirectory={
                  enabled.includes('terminal') && api.terminal
                    ? (project, directory) => {
                        setPendingDirLaunch({
                          requestId: ++launchSeq.current,
                          scopeKey: resolvedWorkspace.key,
                          label: project.name,
                          cwd: directory,
                        });
                        selectWorkspaceTab('terminal');
                      }
                    : undefined
                }
                sharingGroups={resolvedWorkspace.group ? [resolvedWorkspace.group] : projectGroups.filter(group => group.projectIds.includes(resolvedWorkspace.primaryProject.id))}
                onEditSharing={group => setGroupDialog({ group, sharing: true })}
                onEditGroup={
                  resolvedWorkspace.group ? () => setGroupDialog({ group: resolvedWorkspace.group! }) : undefined
                }
              />
            )}
            {activeWorkspaceTab === 'tasks' && (
              <WorkspaceTasks key={`tasks:${resolvedWorkspace.key}`} workspace={resolvedWorkspace} zone={zone} />
            )}
            {activeWorkspaceTab === 'docs' && (
              <WorkspaceDocs key={`docs:${resolvedWorkspace.key}`} workspace={resolvedWorkspace} zone={zone} />
            )}
            {activeWorkspaceTab === 'git' && (
              <WorkspaceGit key={`git:${resolvedWorkspace.key}`} workspace={resolvedWorkspace} />
            )}
            {activeWorkspaceTab === 'services' && (
              <WorkspaceServices key={`services:${resolvedWorkspace.key}`} workspace={resolvedWorkspace} />
            )}
            {activeWorkspaceTab === 'backgroundServices' && (
              <ServicesDirectory key={'background:' + resolvedWorkspace.key} background projects={resolvedWorkspace.projects}
                primaryProjectId={resolvedWorkspace.primaryProject.id} title={resolvedWorkspace.name + ' · 后台服务'} />
            )}
            {activeWorkspaceTab === 'env' && (
              <WorkspaceEnv key={`env:${resolvedWorkspace.key}`} workspace={resolvedWorkspace} />
            )}
            {activeWorkspaceTab === 'database' && api.database && (
              <DatabasePage
                key={`db:${resolvedWorkspace.key}`}
                openAccess={setAccessProfile}
                workspaceScope={databaseScope}
              />
            )}
            {activeWorkspaceTab === 'tables' && api.tables && (
              <TablesPage
                key={`tables:${resolvedWorkspace.key}`}
                navigate={navigate}
                workspaceScope={tablesScope}
              />
            )}
          </>
        )}

        {enabled.includes('http') && (httpVisible || httpOpened) && (
          <HttpPage
            visible={httpVisible}
            requestedId={!inWorkspace && route.page === 'http' ? route.projectId : undefined}
            navigate={navigate}
            workspaceScope={httpScope}
          />
        )}

        {(terminalVisible || terminalOpened) && (
          <TerminalPage
            openTerminal={openTerminalForScope}
            visible={terminalVisible}
            shortcutsEnabled={!settingsActive && !reload}
            initialWorkspace={initialWorkspace}
            scopeKey={inWorkspace && resolvedWorkspace ? resolvedWorkspace.key : GLOBAL_TERMINAL_SCOPE}
            workspaceQuickTargets={workspaceQuickTargets}
            pendingDirectoryRequest={pendingDirLaunch}
          />
        )}
      </div>

      {switcherOpen && (
        <WorkspaceSwitcherDialog
          groups={projectGroups}
          projects={activeProjects}
          currentKey={resolvedWorkspace?.key ?? null}
          inWorkspaceMode={inWorkspace}
          onSelectTarget={(target) => enterWorkspace(target)}
          onCreateGroup={() => setGroupDialog({})}
          onEditGroup={(group) => setGroupDialog({ group })}
          onReturnToFeature={returnToFeature}
          onClose={() => setSwitcherOpen(false)}
        />
      )}

      {groupDialog && groupsClient && (
        <ProjectGroupDialog
          initial={groupDialog.group}
          initialSection={groupDialog.sharing ? 'sharing' : 'members'}
          projects={activeProjects}
          onClose={() => setGroupDialog(null)}
          onSave={async (payload) => {
            const res =
              !groupDialog.group
                ? await groupsClient.create(payload)
                : await groupsClient.update(payload);
            if (!res.ok) {
              toast('error', errorText(res.error));
              return false;
            }
            toast('success', !groupDialog.group ? '项目组已创建' : '项目组已保存');
            groupsState.reload();
            if (!groupDialog.sharing) enterWorkspace({ kind: 'group', groupId: res.value.id });
            return true;
          }}
          onDelete={
            !groupDialog.group
              ? undefined
              : async (id) => {
                  const res = await groupsClient.delete({ id });
                  if (!res.ok) {
                    toast('error', errorText(res.error));
                    return false;
                  }
                  toast('success', '已解散项目组，原项目数据均完整保留');
                  groupsState.reload();
                  if (workspaceTarget?.kind === 'group' && workspaceTarget.groupId === id) {
                    returnToFeature();
                  }
                  return true;
                }
          }
        />
      )}

      {sandboxNoticeOpen && (
        <DatabaseSandboxDialog
          close={() => setSandboxNoticeOpen(false)}
        />
      )}
      {accessProfile !== undefined && (
        <DatabaseAccessDialog
          initial={accessProfile}
          target={accessTarget}
          close={() => {
            setAccessProfile(undefined);
            setAccessTarget(undefined);
          }}
        />
      )}
      {referenceTables.map((id, i) => <ProjectTableDialog key={i + ':' + id} tableId={id}
        onClose={() => setReferenceTables(stack => stack.slice(0, i))}
        navigate={route => { setReferenceTables([]); navigate(route); }} />)}
      {reload && <TerminalReloadDialog request={reload} cancel={cancelReload} />}
    </TableReferenceContext.Provider>
  );
}

function TerminalReloadDialog({ request, cancel }: { request: TerminalReloadRequest; cancel: () => void }) {
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState('');
  const dismiss = useCallback(() => {
    if (!stopping) cancel();
  }, [stopping, cancel]);
  async function confirm() {
    setStopping(true);
    try {
      await api.terminal!.confirmReload(request.force);
    } catch (reason) {
      setStopping(false);
      setError(String(reason));
    }
  }
  return (
    <Dialog
      title="结束终端会话并刷新窗口？"
      description={`刷新将关闭此窗口中的 ${request.count} 个终端会话，并中断其中运行的命令。`}
      onClose={dismiss}
      footer={
        <>
          <button className="btn btn-primary" disabled={stopping} onClick={dismiss}>
            取消
          </button>
          <button className="btn btn-secondary" disabled={stopping} onClick={() => void confirm()}>
            结束会话并刷新
          </button>
        </>
      }
    >
      {error && <Notice tone="error">{error}</Notice>}
    </Dialog>
  );
}
