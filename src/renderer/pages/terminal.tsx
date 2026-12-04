import { actionToolId, TerminalToolPicker, type TerminalTool } from './terminal-tool-picker';
import { TerminalBackground } from './terminal-background';
import { TerminalTunnels } from './terminal-tunnels';
import { TerminalDocker } from './terminal-docker';
import { containerLabel } from '../../contracts/terminal-docker';
import {TerminalFiles,type TransferTarget} from './terminal-files';
import {TerminalPm2} from './terminal-pm2';
import {TerminalGit} from './terminal-git';
import {TerminalCron} from './terminal-cron';
import type {ListeningPort} from '../../contracts/listening-port';
import {TerminalListeningPorts} from './terminal-listening-ports';
import {TerminalSystemServices} from './terminal-system-services';
import {TerminalFirewall} from './terminal-firewall';
import {TerminalNginx} from './terminal-nginx';
import {TerminalDisk} from './terminal-disk';
import {TerminalPerformance} from './terminal-performance';
import {AgentToolsDrawer} from './terminal-agent-tools';
import {actionHostKey,findActionHost,SshHostsDialog} from './terminal-ssh-hosts';
import {sshEndpoint,sshLabel,type SshHost} from '../../contracts/ssh';
import { flushSync } from 'react-dom';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../components/icon';
import { Dialog, topDialogBackdrop, useToast } from '../components/ui';
import { api } from '../lib/bridge';
import { completionText, terminalFontShortcut, type TerminalBlockTarget } from '../../contracts/terminal';
import { terminalWorkspaceSchema, type TerminalWorkspace, type SavedLayout } from '../../contracts/terminal-workspace';
import { adjacentPane, newPane, placeLayout, replaceNode, restorableLayout } from './terminal-layout';
import type { ContainerShellTarget, Divider, Layout, Pane, PaneDirection, SplitAxis } from './terminal-layout';
import { TerminalAiDialog, type TerminalAgentStatus, type TerminalAiTarget } from './terminal-block-question';
import {TerminalActionDialog} from './terminal-action-dialog';
import { readSavedCommands, savedCommandsChanged, savedCommandPrefix, SaveCommandDialog, type SavedCommand } from './terminal-saved-commands';
import { TerminalPane, type UpdatePane } from './terminal-pane';
import { LocalFontSelect } from './pinboard-local-fonts';
import '@xterm/xterm/css/xterm.css';
import './terminal.css';
import './terminal-git.css';

interface TerminalTab { id: string; number: number; customTitle?: string; scope?: string; focused: string; layout: Layout; maximized?: boolean }
export const GLOBAL_TERMINAL_SCOPE = 'global';
const normalizeScope = (scope?: string) => scope || GLOBAL_TERMINAL_SCOPE;

export interface WorkspaceTerminalQuickTargets {
  defaultDirectory?: { label: string; cwd: string };
  directories: ReadonlyArray<{ projectId: string; label: string; cwd: string }>;
  sshHosts: ReadonlyArray<{ host: SshHost; projectLabel?: string }>;
}

export interface WorkspaceDirectoryLaunchRequest {
  requestId: number;
  scopeKey: string;
  label: string;
  cwd: string;
}

const fullPane = { x: 0, y: 0, width: 100, height: 100 };
function tabTitle(tab: TerminalTab) {
  const pane=placeLayout(tab.layout).panes.find(item=>item.pane.id===tab.focused)?.pane;
  return tab.customTitle || pane?.container?.name || pane?.title || '终端 ' + tab.number;
}
const fontKey = 'reipanel.terminal.fontFamily';
const scrollbackKey = 'reipanel.terminal.scrollback';
const scrollbackLimits = [10_000, 50_000, 100_000];
const defaultScrollback = 50_000;
function readScrollback() {
  const value = Number(localStorage.getItem(scrollbackKey));
  return scrollbackLimits.includes(value) ? value : defaultScrollback;
}
const sizeKey = 'reipanel.terminal.fontSize';
const defaultSize = 14, minSize = 8, maxSize = 40;
function readFontSize() {
  const value = Number(localStorage.getItem(sizeKey));
  return Number.isInteger(value) && value >= minSize && value <= maxSize ? value : defaultSize;
}
const directions: Partial<Record<string, PaneDirection>> = {
  ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down',
};
const defaultFonts = '"MesloLGS NF", "Hack Nerd Font Mono", Menlo, Monaco, "PingFang SC", monospace';
type TabDirectory = 'home' | 'current';
const tabDirectoryKey = 'reipanel.terminal.tabDirectory';
const makeTab = (number: number, directoryFrom?: string, scope?: string, cwd?: string, customTitle?: string): TerminalTab => {
  const pane = cwd ? { ...newPane(directoryFrom), cwd } : newPane(directoryFrom);
  const normalized = scope && scope !== GLOBAL_TERMINAL_SCOPE ? scope : undefined;
  return { id: pane.id, number, ...(customTitle ? { customTitle } : {}), ...(normalized ? { scope: normalized } : {}), focused: pane.id, layout: pane };
};

function restoreTab(tab: TerminalWorkspace['tabs'][number]): TerminalTab {
  let focused: string | undefined;
  function restore(node: SavedLayout): Layout {
    if (node.kind === 'split') return { ...node, first: restore(node.first), second: restore(node.second) };
    const pane = { ...newPane(), ssh:node.ssh, cwd: node.cwd };
    if (node.id === tab.focused) focused = pane.id;
    return pane;
  }
  const layout = restore(tab.layout);
  return { ...tab, layout, focused: focused ?? placeLayout(layout).panes[0]!.pane.id };
}

function SplitIcon({ axis }: { axis: SplitAxis }) {
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7"><rect x="3" y="4" width="18" height="16" rx="2.5" />
    <path d={axis === 'row' ? 'M12 4v16' : 'M3 12h18'} /></svg>;
}

function Splitter({ divider: { split, rect }, change }: { divider: Divider; change: (ratio: number) => void }) {
  const horizontal = split.axis === 'row';
  return <div className="terminal-divider" role="separator" aria-label={horizontal ? '调整窗格宽度' : '调整窗格高度'}
    aria-orientation={horizontal ? 'vertical' : 'horizontal'} aria-valuenow={Math.round(split.ratio * 100)}
    aria-valuemin={10} aria-valuemax={90} tabIndex={0}
    style={horizontal ? { left: rect.x + rect.width * split.ratio + '%', top: rect.y + '%', height: rect.height + '%' }
      : { left: rect.x + '%', top: rect.y + rect.height * split.ratio + '%', width: rect.width + '%' }}
    onPointerDown={event => { if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId); }}
    onPointerMove={event => {
      const el = event.currentTarget;
      if (!el.hasPointerCapture(event.pointerId)) return;
      const workspace = el.parentElement!.getBoundingClientRect();
      const position = horizontal ? (event.clientX - workspace.left) / workspace.width : (event.clientY - workspace.top) / workspace.height;
      change((position * 100 - (horizontal ? rect.x : rect.y)) / (horizontal ? rect.width : rect.height));
    }}
    onPointerUp={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
    onKeyDown={event => {
      if (event.key === (horizontal ? 'ArrowLeft' : 'ArrowUp')) { event.preventDefault(); change(split.ratio - 0.05); }
      if (event.key === (horizontal ? 'ArrowRight' : 'ArrowDown')) { event.preventDefault(); change(split.ratio + 0.05); }
    }} />;
}

interface CloseTarget { label: string; panes: Pane[] }
export function TerminalPage({
  openTerminal,
  visible,
  shortcutsEnabled,
  initialWorkspace,
  scopeKey = GLOBAL_TERMINAL_SCOPE,
  workspaceQuickTargets,
  pendingDirectoryRequest,
}: {
  openTerminal: (targetScope?: string) => void;
  visible: boolean;
  shortcutsEnabled: boolean;
  initialWorkspace: TerminalWorkspace | null;
  scopeKey?: string;
  workspaceQuickTargets?: WorkspaceTerminalQuickTargets;
  pendingDirectoryRequest?: WorkspaceDirectoryLaunchRequest | null;
}) {
  const activeScope = normalizeScope(scopeKey);
  const scopeField = activeScope === GLOBAL_TERMINAL_SCOPE ? undefined : activeScope;
  const [tabs, setTabs] = useState<TerminalTab[]>(() => initialWorkspace ? initialWorkspace.tabs.map(restoreTab) : [makeTab(1)]);
  const [currentByScope, setCurrentByScope] = useState<Record<string, string | undefined>>(() => {
    const map: Record<string, string | undefined> = {
      [GLOBAL_TERMINAL_SCOPE]: initialWorkspace?.current ?? tabs.find(t => normalizeScope(t.scope) === GLOBAL_TERMINAL_SCOPE)?.id,
    };
    for (const tab of tabs) {
      const sc = normalizeScope(tab.scope);
      if (!map[sc]) map[sc] = tab.id;
    }
    return map;
  });
  const current = currentByScope[activeScope];
  const setCurrent = useCallback((next: string | undefined | ((prev: string | undefined) => string | undefined)) => {
    setCurrentByScope(prev => ({
      ...prev,
      [activeScope]: typeof next === 'function' ? next(prev[activeScope]) : next,
    }));
  }, [activeScope]);
  const scopeTabs = useMemo(() => tabs.filter(tab => normalizeScope(tab.scope) === activeScope), [tabs, activeScope]);
  const [restoreLayout, setRestoreLayout] = useState(Boolean(initialWorkspace));
  const [renaming, setRenaming] = useState<{ id: string; initialTitle: string } | null>(null);
  const [confirm, setConfirm] = useState<CloseTarget | null>(null);
  const [closing, setClosing] = useState(false);
  const [drag, setDrag] = useState<{tab:string;pane?:string}>();
  const [dropTarget,setDropTarget] = useState<string>();
  const [searchPane, setSearchPane] = useState<string | null>(null);
  const [asking, setAsking] = useState<TerminalAiTarget & {paneId:string}>();
  const [agentCollapsed,setAgentCollapsed] = useState(false);
  const [agentStatus,setAgentStatus] = useState<TerminalAgentStatus>('查看 Agent 对话');
  const collapseAgent = useCallback(() => setAgentCollapsed(true), []);
  const expandAgent = useCallback(() => setAgentCollapsed(false), []);
  const [approvalTicket,setApprovalTicket] = useState<string>();
  const closeQuestion = useCallback(() => { setApprovalTicket(undefined); setAsking(undefined); }, []);
  const [savingCommand, setSavingCommand] = useState<string | SavedCommand>();
  const [createAction,setCreateAction]=useState<false|true|SavedCommand>(false);
  const [actions,setActions]=useState(readSavedCommands);
  const [action,setAction]=useState<{entry:SavedCommand;pane:string;tab:string}>();
  useEffect(()=>{
    const refresh=()=>setActions(readSavedCommands());
    const sync=(event:StorageEvent)=>{if(event.key===null || event.key.startsWith(savedCommandPrefix))refresh();};
    window.addEventListener(savedCommandsChanged,refresh);window.addEventListener('storage',sync);
    return ()=>{window.removeEventListener(savedCommandsChanged,refresh);window.removeEventListener('storage',sync);};
  },[]);
  const closeSaveCommand = useCallback(() => setSavingCommand(undefined), []);
  const [backgroundOpen,setBackgroundOpen]=useState<boolean|string>(false);
  const [tunnelPane,setTunnelPane]=useState<{id:string;host:string;listener?:ListeningPort}>();
  const [dockerPanels,setDockerPanels]=useState<{id:string;host:string;cwd?:string;context?:string}[]>([]);
  function closeDockerPanel(id:string) {
    setDockerPanels(panels=>panels.filter(panel=>panel.id!==id));
  }
  const [toolsPane,setToolsPane]=useState<{id:string;host?:string;cwd?:string;environmentOpen?:boolean}>();
  const [transferTarget,setTransferTarget]=useState<TransferTarget>();
  const [processSort,setProcessSort]=useState<'cpu'|'memory'>();
  const [pm2Open,setPm2Open]=useState(false);
  const [gitOpen,setGitOpen]=useState(false);
  const [cronOpen,setCronOpen]=useState(false);
  const [portsOpen,setPortsOpen]=useState(false);
  const [servicesOpen,setServicesOpen]=useState(false);
  const [firewallOpen,setFirewallOpen]=useState(false);
  const [nginxPane,setNginxPane]=useState<{id:string;host:string}>();
  const [diskOpen,setDiskOpen]=useState(false);
  const [performanceOpen,setPerformanceOpen]=useState(false);
  const [sshList,setSshList]=useState(false);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [font, setFont] = useState(() => localStorage.getItem(fontKey) ?? '');
  const [scrollback, setScrollback] = useState(readScrollback);
  const [fontSize, setFontSize] = useState(readFontSize);
  const fontFamily = font ? '"' + CSS.escape(font) + '", ' + defaultFonts : defaultFonts;
  const closePreferences = useCallback(() => setPreferencesOpen(false), []);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === fontKey || event.key === null) setFont(localStorage.getItem(fontKey) ?? '');
      if (event.key === scrollbackKey || event.key === null) setScrollback(readScrollback());
      if (event.key === sizeKey || event.key === null) setFontSize(readFontSize());
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  const nextNumber = useRef(Math.max(0, ...tabs.map(tab => tab.number)) + 1);
  const toast = useToast();
  const globalCurrent = currentByScope[GLOBAL_TERMINAL_SCOPE];
  const workspace = useMemo(() => {
    if (!restoreLayout) return null;
    // Container exec sessions belong to the current Docker connection.
    const saved=tabs.flatMap(tab=>{
      const layout=restorableLayout(tab.layout);
      if (!layout) return [];
      if (layout===tab.layout) return [tab];
      const panes=placeLayout(layout).panes;
      return [{...tab,layout,focused:panes.some(p=>p.pane.id===tab.focused) ? tab.focused : panes[0]!.pane.id}];
    });
    const globalSaved = saved.filter(tab => normalizeScope(tab.scope) === GLOBAL_TERMINAL_SCOPE);
    return terminalWorkspaceSchema.parse({visible,current:globalSaved.some(tab=>tab.id===globalCurrent)?globalCurrent:globalSaved[0]?.id,tabs:saved});
  }, [restoreLayout, visible, globalCurrent, tabs]);
  useEffect(() => {
    void api.terminal?.setWorkspace(workspace).catch(error => toast('error', String(error)));
  }, [workspace, toast]);
  const activeTab = scopeTabs.find(tab => tab.id === current) ?? scopeTabs[0];
  const focusedPane = activeTab && placeLayout(activeTab.layout).panes.find(({ pane }) => pane.id === activeTab.focused)?.pane;
  const dockerOpen=dockerPanels.some(panel=>panel.id===focusedPane?.id);
  const directorySource = focusedPane?.state === 'running' && !focusedPane.container ? focusedPane.id : undefined;
  useEffect(()=>{if(!directorySource){setPortsOpen(false);setDiskOpen(false);}},[directorySource]);
  const container = focusedPane?.container;
  const backgroundPane = container && focusedPane.state === 'running' && focusedPane.remoteDirectory && !focusedPane.approvalTicket
    ? focusedPane.id : directorySource;
  useEffect(()=>{if(!directorySource || !focusedPane?.ssh){setFirewallOpen(false);setServicesOpen(false);setCronOpen(false);}},[directorySource,focusedPane?.ssh]);
  const backgroundHost = container ? containerLabel(container.host,container.context,container.name) : focusedPane?.ssh && sshLabel(focusedPane.ssh);
  const acceptsKeys = visible && shortcutsEnabled && confirm === null && !sshList && !transferTarget && !toolsPane && !dockerOpen && !tunnelPane && !backgroundOpen && !nginxPane && !firewallOpen && !portsOpen && !diskOpen && !servicesOpen && !cronOpen && !preferencesOpen && !action && !createAction && savingCommand === undefined && (!asking || agentCollapsed);
  useEffect(() => {
    if (visible && activeTab) document.getElementById('tab-' + activeTab.id)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [visible, activeTab?.id]);
  const update = useCallback<UpdatePane>((id, patch) => {
    setTabs(previous => previous.map(tab => {
      const layout = replaceNode(tab.layout, id, node => node.kind === 'pane' ? { ...node, ...patch } : node)!;
      return layout === tab.layout ? tab : { ...tab, layout };
    }));
  }, []);
  function addContainerTab(container:ContainerShellTarget,cwd?:string) {
    const pane={...newPane(),container,cwd};
    const tab: TerminalTab={id:pane.id,number:nextNumber.current++, ...(scopeField ? { scope: scopeField } : {}), focused:pane.id,layout:pane};
    setTabs(previous=>[...previous,tab]);setCurrent(tab.id);setSearchPane(null);
  }
  const addDirectoryTab = useCallback((cwd: string, customTitle?: string, targetScope = activeScope) => {
    const tab = makeTab(nextNumber.current++, undefined, targetScope, cwd, customTitle);
    setTabs(previous => [...previous, tab]);
    setCurrentByScope(prev => ({ ...prev, [targetScope]: tab.id }));
    setSearchPane(null);
  }, [activeScope]);
  const initializedScopes = useRef<Set<string>>(new Set());
  const handledLaunchRef = useRef(0);
  useEffect(() => {
    if (!pendingDirectoryRequest || pendingDirectoryRequest.requestId === handledLaunchRef.current) return;
    handledLaunchRef.current = pendingDirectoryRequest.requestId;
    initializedScopes.current.add(pendingDirectoryRequest.scopeKey);
    addDirectoryTab(pendingDirectoryRequest.cwd, pendingDirectoryRequest.label, pendingDirectoryRequest.scopeKey);
  }, [pendingDirectoryRequest, addDirectoryTab]);
  useEffect(() => {
    if (!visible || activeScope === GLOBAL_TERMINAL_SCOPE || !workspaceQuickTargets) return;
    if (pendingDirectoryRequest && pendingDirectoryRequest.scopeKey === activeScope) return;
    if (initializedScopes.current.has(activeScope)) return;
    initializedScopes.current.add(activeScope);
    if (tabs.some(tab => normalizeScope(tab.scope) === activeScope)) return;
    const def = workspaceQuickTargets?.defaultDirectory;
    const tab = makeTab(nextNumber.current++, undefined, activeScope, def?.cwd, def?.label);
    setTabs(previous => [...previous, tab]);
    setCurrentByScope(prev => ({ ...prev, [activeScope]: tab.id }));
  }, [visible, activeScope, tabs, workspaceQuickTargets, pendingDirectoryRequest]);
  const addTab = (directory: TabDirectory = localStorage.getItem(tabDirectoryKey) === 'current' ? 'current' : 'home') => {
    if (directory === 'current' && focusedPane?.container && focusedPane.state==='running' && focusedPane.remoteDirectory) {
      addContainerTab({...focusedPane.container,source:focusedPane.id},focusedPane.remoteDirectory);
      return;
    }
    if (directory === 'current' && focusedPane?.ssh) { connectSsh(focusedPane.ssh,focusedPane.remoteDirectory); return; }
    const def = directory === 'home' && activeScope !== GLOBAL_TERMINAL_SCOPE && scopeTabs.length === 0 ? workspaceQuickTargets?.defaultDirectory : undefined;
    const tab = makeTab(nextNumber.current++, directory === 'current' ? directorySource : undefined, activeScope, def?.cwd, def?.label);
    setTabs(previous => [...previous, tab]);
    setCurrent(tab.id);
    setSearchPane(null);
  };
  function connectSsh(host:SshHost,cwd?:string,activate=true) {
    const pane={...newPane(),ssh:host,cwd};
    const tab: TerminalTab={id:pane.id,number:nextNumber.current++,customTitle:host.name || sshLabel(host), ...(scopeField ? { scope: scopeField } : {}), focused:pane.id,layout:pane};
    setTabs(previous=>[...previous,tab]);
    if(activate){setCurrent(tab.id);setSearchPane(null);setSshList(false);}
    return pane.id;
  }
  const selectTab = (tab: TerminalTab) => {
    setCurrent(tab.id);
    setSearchPane(null);
    if (activeTab?.id === tab.id) document.getElementById('pane-' + tab.focused)?.querySelector<HTMLTextAreaElement>('textarea')?.focus();
  };
  const editTab = (id: string, edit: (tab: TerminalTab) => TerminalTab) => {
    setTabs(previous => previous.map(tab => tab.id === id ? edit(tab) : tab));
  };
  const toggleMaximize = () => {
    if (activeTab?.layout.kind !== 'split') return;
    editTab(activeTab.id, tab => ({ ...tab, maximized: !tab.maximized }));
    const pane = document.getElementById('pane-' + activeTab.focused);
    if (pane && !pane.contains(document.activeElement)) {
      (pane.querySelector<HTMLTextAreaElement>('.entry-line textarea') ?? pane.querySelector('textarea'))?.focus();
    }
  };
  const selectPane = (tab: TerminalTab, id: string) => {
    if (tab.focused === id) return;
    setSearchPane(null);
    editTab(tab.id, currentTab => ({ ...currentTab, focused: id }));
  };
  const revealPane = (tab:TerminalTab,paneId:string) => {
    const targetScope = normalizeScope(tab.scope);
    openTerminal(targetScope);
    setCurrentByScope(prev => ({ ...prev, [targetScope]: tab.id }));
    selectPane(tab,paneId);
    setSearchPane(null);
    setPreferencesOpen(false);
    setRenaming(null);
  };
  const agentPane = asking?.paneId;
  const agentTab = agentPane && tabs.find(tab => placeLayout(tab.layout).panes.some(({pane}) => pane.id === agentPane));
  const approvalTabTitle = agentTab ? tabTitle(agentTab) : undefined;
  const cardVisible = visible && !agentCollapsed && !confirm && !preferencesOpen && !savingCommand && shortcutsEnabled;
  const showApproval = useRef<(ticket:string) => void>(() => {});
  useLayoutEffect(() => {
    showApproval.current = ticket => {
      if (ticket !== approvalTicket || !agentTab || !agentPane) return;
      revealPane(agentTab,agentPane);
      setSavingCommand(undefined);
      if (!closing) setConfirm(null);
      expandAgent();
    };
  });
  const dismissReminder = useRef<() => void>(undefined);
  useEffect(() => {
    if (!approvalTicket) return;
    const unsubscribe = api.terminal?.onApprovalReminder(event => {
      if (event.ticket !== approvalTicket) return;
      const open = () => showApproval.current(event.ticket);
      if (event.kind === 'open') open();
      else dismissReminder.current = toast('info',event.text,{label:'查看请求',run:open});
    });
    return () => { unsubscribe?.(); dismissReminder.current?.(); dismissReminder.current = undefined; };
  },[approvalTicket,toast]);
  useEffect(() => {
    if (!approvalTicket || !approvalTabTitle) return;
    if (cardVisible) dismissReminder.current?.();
    void api.terminal?.approvalVisibility(approvalTicket,approvalTabTitle,cardVisible).catch(error => toast('error',String(error)));
  },[approvalTicket,approvalTabTitle,cardVisible,toast]);
  const [jump, setJump] = useState<TerminalBlockTarget>();
  const openBlock = (target: TerminalBlockTarget) => {
    const tab = tabs.find(item => placeLayout(item.layout).panes.some(({pane}) => pane.id === target.paneId));
    if (!tab) { toast('info', '此终端窗格已关闭'); return; }
    revealPane(tab,target.paneId);
    setJump(target);
  };
  const reveal = useRef(openBlock);
  useLayoutEffect(() => { reveal.current = openBlock; });
  useEffect(() => api.terminal?.onOpenBlock(target => reveal.current(target)), []);
  const completed = async (tab: TerminalTab, paneId: string, blockId: number, elapsedMs: number, status: number) => {
    const notice = { paneId, blockId, elapsedMs, status, tabTitle: tabTitle(tab) };
    const viewing = visible && activeTab?.id === tab.id && tab.focused === paneId;
    try {
      if (await api.terminal!.reportCompletion(notice, viewing) === 'workbench') {
        const {title, body} = completionText(notice);
        toast(status === 0 ? 'success' : 'error', title + ' · ' + body, { label: '查看命令', run: () => reveal.current(notice) });
      }
    } catch (error) { toast('error', String(error)); }
  };
  const splitPane = (axis: SplitAxis, tab = activeTab, source = tab?.focused, requested?: Pane) => {
    if (!tab || !source) return;
    const pane = requested ?? newPane(directorySource);
    if (!requested && focusedPane?.container) {
      if (focusedPane.state !== 'running') return;
      pane.container = {...focusedPane.container, source:focusedPane.id};
      pane.cwd = focusedPane.remoteDirectory;
    } else if (!requested && focusedPane?.ssh) {
      pane.directoryFrom = undefined;
      pane.ssh = focusedPane.ssh;
      pane.cwd = focusedPane.remoteDirectory;
    }
    const splitId = crypto.randomUUID();
    editTab(tab.id, tab => ({ ...tab, maximized: false, focused: pane.id, layout: replaceNode(tab.layout, source, first => ({
      kind: 'split', id: splitId, axis, ratio: 0.5, first, second: pane,
    }))! }));
    setSearchPane(null);
  };
  function endDrag() { setDrag(undefined); setDropTarget(undefined); }
  function startDrag(event:React.DragEvent,tab:string,pane?:string) {
    event.dataTransfer.effectAllowed='move';
    event.dataTransfer.setData('application/x-reipanel-terminal',pane ?? tab);
    setDrag({tab,pane});
  }
  function allowDrop(event:React.DragEvent,target:string) {
    event.preventDefault();
    event.dataTransfer.dropEffect='move';
    setDropTarget(target);
  }
  function focusMovedPane(id:string) {
    requestAnimationFrame(()=>{
      const pane=document.getElementById('pane-'+id);
      (pane?.querySelector<HTMLTextAreaElement>('.entry-line textarea') ?? pane?.querySelector('textarea'))?.focus();
    });
  }
  function mergeTab(target:TerminalTab) {
    const source=tabs.find(tab=>tab.id===drag?.tab);
    endDrag();
    if (!source || drag?.pane || target.id===source.id) return;
    const layout:Layout={kind:'split',id:crypto.randomUUID(),axis:'row',ratio:0.5,first:target.layout,second:source.layout};
    setTabs(previous=>previous.filter(tab=>tab.id!==source.id).map(tab=>tab.id===target.id ?
      {...tab,layout,focused:source.focused,maximized:false} : tab));
    setCurrent(target.id);setSearchPane(null);focusMovedPane(source.focused);
  }
  function detachPane(tab:TerminalTab,pane:Pane) {
    endDrag();
    if (tab.layout.kind!=='split') return;
    const layout=replaceNode(tab.layout,pane.id,()=>null)!;
    const detached:TerminalTab={id:crypto.randomUUID(),number:nextNumber.current++, ...(tab.scope ? { scope: tab.scope } : {}), layout:pane,focused:pane.id};
    const focused=tab.focused===pane.id ? placeLayout(layout).panes[0]!.pane.id : tab.focused;
    setTabs(previous=>previous.flatMap(item=>item.id===tab.id ? [{...item,layout,focused,maximized:false},detached] : [item]));
    setCurrent(detached.id);setSearchPane(null);focusMovedPane(pane.id);
  }
  const restart = (tabId: string, previous: Pane) => {
    closeDockerPanel(previous.id);
    if (asking?.paneId === previous.id) closeQuestion();
    const pane = previous.ssh ? {...newPane(),ssh:previous.ssh,cwd:previous.remoteDirectory} : newPane(previous.state === 'failed' ? previous.directoryFrom : undefined);
    editTab(tabId, tab => ({ ...tab, focused: pane.id, layout: replaceNode(tab.layout, previous.id, () => pane)! }));
    setSearchPane(null);
  };
  const removePane = (id: string) => {
    // Return from a container Shell to the pane that opened it, including nested tabs.
    const closingPane = activeTab?.layout;
    if (closingPane?.kind === 'pane' && closingPane.id === id && closingPane.container) {
      const source = closingPane.container.source;
      const parent = tabs.find(tab => placeLayout(tab.layout).panes.some(({pane}) => pane.id === source));
      if (parent) {
        editTab(parent.id,tab=>({...tab,focused:source}));
        setCurrent(selected=>selected===activeTab?.id ? parent.id : selected);
      }
    }
    closeDockerPanel(id);
    if (asking?.paneId === id) closeQuestion();
    setTabs(previous => previous.flatMap(tab => {
      const layout = replaceNode(tab.layout, id, () => null);
      if (layout === tab.layout) return [tab];
      if (!layout) return [];
      const focused = tab.focused === id ? placeLayout(layout).panes[0]!.pane.id : tab.focused;
      return [{ ...tab, maximized: false, focused, layout }];
    }));
    setSearchPane(old => old === id ? null : old);
  };
  const requestClose = (target: CloseTarget) => {
    if (target.panes.some(pane => pane.state === 'starting')) return;
    if (target.panes.some(pane => pane.state === 'running')) setConfirm(target);
    else target.panes.forEach(pane => removePane(pane.id));
  };
  const closeFocused = () => {
    if (!activeTab) return;
    const panes = placeLayout(activeTab.layout).panes;
    const target = panes.find(item => item.pane.id === activeTab.focused)!.pane;
    requestClose({ label: panes.length > 1 ? '当前窗格' : activeTab.customTitle ?? '终端 ' + activeTab.number, panes: [target] });
  };
  const cancel = useCallback(() => { if (!closing) setConfirm(null); }, [closing]);
  async function closeConfirmed() {
    if (closing || !confirm) return;
    setClosing(true);
    try {
      const live = tabs.flatMap(tab => placeLayout(tab.layout).panes.map(item => item.pane));
      for (const target of confirm.panes) {
        if (live.find(p => p.id === target.id)?.state === 'running') await api.terminal!.close(target.id);
        removePane(target.id);
      }
    } catch (error) { toast('error', String(error)); }
    finally { setConfirm(null); setClosing(false); }
  }
  const openSearch = () => {
    if (!activeTab) return;
    setSearchPane(activeTab.focused);
    if (searchPane === activeTab.focused) {
      const input = document.getElementById('pane-' + searchPane)?.querySelector('input');
      input?.focus(); input?.select();
    }
  };
  useEffect(() => {
    if (!visible || !api.terminal) return;
    const client = api.terminal;
    void client.setActive(shortcutsEnabled).catch(error => toast('error', String(error)));
    return () => { void client.setActive(false).catch(() => {}); };
  }, [visible, shortcutsEnabled, toast]);
  useEffect(() => {
    if (!visible || !shortcutsEnabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey || e.ctrlKey || e.isComposing) return;
      const key = e.key.toLowerCase();
      let action: (() => void) | undefined;
      const fontShortcut = terminalFontShortcut(e.key, e.shiftKey);
      const direction = directions[e.key];
      if (!e.altKey && fontShortcut) {
        action = () => {
          const size = fontShortcut === 'reset' ? defaultSize
            : Math.max(minSize, Math.min(maxSize, readFontSize() + (fontShortcut === 'larger' ? 1 : -1)));
          localStorage.setItem(sizeKey, String(size));
          setFontSize(size);
        };
      } else if (!e.altKey && e.shiftKey && key === 'enter' && activeTab?.layout.kind === 'split') {
        action = toggleMaximize;
      } else if (e.altKey && !e.shiftKey && direction && activeTab) {
        action = () => {
          const neighbor = adjacentPane(placeLayout(activeTab.layout).panes, activeTab.focused, direction);
          if (neighbor) selectPane(activeTab, neighbor.id);
        };
      } else if (!e.altKey && key === 'd' && activeTab) {
        action = () => splitPane(e.shiftKey ? 'column' : 'row');
      } else if (e.shiftKey && !e.altKey && ['BracketLeft', 'BracketRight'].includes(e.code) && activeTab && scopeTabs.length > 0) {
        const step = e.code === 'BracketLeft' ? -1 : 1;
        action = () => selectTab(scopeTabs[(scopeTabs.indexOf(activeTab) + scopeTabs.length + step) % scopeTabs.length]!);
      } else if (!e.shiftKey && !e.altKey) {
        if (key === 't') action = addTab;
        if (key === 'f') action = openSearch;
        if (key === 'w') action = closeFocused;
      }
      if (!action) return;
      e.preventDefault();
      e.stopPropagation();
      if ((pm2Open || gitOpen) && topDialogBackdrop()) return;
      if (acceptsKeys && !renaming && !e.repeat) action();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });
  const terminalTools:TerminalTool[]=[{id:'ssh',name:'SSH 主机',icon:'server',open:()=>setSshList(true)}];
  if(focusedPane?.ssh) {
    const {id,state,remoteDirectory}=focusedPane, host=sshLabel(focusedPane.ssh);
    terminalTools.push(
      {id:'tunnels',name:'SSH 隧道',icon:'link',disabled:state!=='running',open:()=>setTunnelPane({id,host})},
      {id:'files',name:'SSH 文件传输',icon:'folder',disabled:state!=='running'||!remoteDirectory,
        title:remoteDirectory ? undefined : '等待远端报告当前目录',open:()=>{if(remoteDirectory)setTransferTarget({pane:id,host,cwd:remoteDirectory,paths:[]});}},
    );
  }
  terminalTools.push(
    {id:'tasks',name:'后台任务中心',icon:'listChecks',open:()=>setBackgroundOpen(true)},
    {id:'docker',name:'容器工作区',icon:'box',disabled:!directorySource,
      open:()=>{
        if(!focusedPane || dockerOpen)return;
        const panel={id:focusedPane.id,host:focusedPane.ssh?sshLabel(focusedPane.ssh):'本机 Mac',cwd:focusedPane.remoteDirectory,context:focusedPane.dockerContext};
        setDockerPanels(panels=>[...panels,panel]);
      }},
    {id:'agent',name:'Agent 工具',icon:'wrench',disabled:!directorySource,
      open:()=>{if(focusedPane)setToolsPane({id:focusedPane.id,cwd:focusedPane.remoteDirectory,host:focusedPane.ssh && sshLabel(focusedPane.ssh)});}},
    {id:'pm2',name:'PM2 进程',icon:'listProcesses',disabled:focusedPane?.state!=='running',pressed:pm2Open,open:()=>setPm2Open(value=>!value)},
    {id:'git',name:'Git 版本',icon:'branch',disabled:focusedPane?.state!=='running',pressed:gitOpen,open:()=>setGitOpen(value=>!value)},
    {id:'cron',name:'定时任务',icon:'clock',disabled:!directorySource || !focusedPane?.ssh,title:!focusedPane?.ssh ? '仅 SSH 窗格可用' : undefined,open:()=>setCronOpen(true)},
    {id:'listening-ports',name:'监听端口',icon:'network',disabled:!directorySource,open:()=>setPortsOpen(true)},
    {id:'system-services',name:'系统服务',icon:'cog',disabled:!directorySource || !focusedPane?.ssh,title:!focusedPane?.ssh ? '仅 SSH 窗格可用' : undefined,open:()=>setServicesOpen(true)},
    {id:'firewall',name:'防火墙',icon:'lock',disabled:!directorySource || !focusedPane?.ssh,title:!focusedPane?.ssh ? '仅 SSH 窗格可用' : undefined,open:()=>setFirewallOpen(true)},
    {id:'nginx',name:'Nginx 管理',icon:'globe',disabled:!directorySource,open:()=>{if(directorySource)setNginxPane({id:directorySource,host:backgroundHost || '本机 Mac'});}},
    {id:'performance',name:'系统性能',icon:'activity',disabled:!!focusedPane?.container,pressed:performanceOpen,open:()=>setPerformanceOpen(value=>!value)},
  );
  terminalTools.push({id:'new-action',name:'新增运维按钮',icon:'plus',open:()=>setCreateAction(true)});
  function openAction(entry:SavedCommand) {
    const binding=entry.actionTarget;
    if(!binding){setCreateAction(entry);return;}
    if(binding==='current'){
      if(!activeTab || !focusedPane || focusedPane.state!=='running' || focusedPane.approvalTicket){
        toast('info','请先打开可用的终端窗格。');return;
      }
      setAction({entry,pane:focusedPane.id,tab:activeTab.id});
      return;
    }
    const host=findActionHost(binding);
    if(!host){toast('info','原 SSH 主机已移除，请重新选择执行目标。');setCreateAction(entry);return;}
    const matches=(p:Pane)=>p.ssh && !p.container && !p.approvalTicket && (p.state==='running' || p.state==='starting')
      && (!p.ssh.id || actionHostKey(p.ssh)===actionHostKey(host)) && sshEndpoint(p.ssh)===sshEndpoint(host)
      && JSON.stringify(p.ssh.auth)===JSON.stringify(host.auth) && JSON.stringify(p.ssh.jump?.auth)===JSON.stringify(host.jump?.auth);
    if(activeTab && focusedPane && matches(focusedPane)){setAction({entry,pane:focusedPane.id,tab:activeTab.id});return;}
    for(const tab of tabs){
      const match=placeLayout(tab.layout).panes.find(({pane})=>matches(pane));
      if(match){setAction({entry,pane:match.pane.id,tab:tab.id});return;}
    }
    const pane=connectSsh(host);
    setAction({entry,pane,tab:pane});
  }
  for(const entry of actions) terminalTools.push({
    id:actionToolId(entry.name),name:entry.name,icon:'play',showName:true,
    title:entry.name+'（右键编辑）',edit:()=>setCreateAction(entry),open:()=>openAction(entry),
  });
  const actionSource=action && tabs.find(tab=>tab.id===action.tab);
  const actionPane=actionSource && placeLayout(actionSource.layout).panes.find(p=>p.pane.id===action?.pane)?.pane;
  useEffect(()=>{if(action && (!actionPane || actionPane.state==='exited' || actionPane.state==='failed')){
    setAction(undefined);toast('info',actionPane?.message || '目标窗格已关闭。');
  }},[action,actionPane,toast]);
  return <main className="terminal-page" aria-label="终端" hidden={!visible}>
    <div className="terminal-bar">
      <div className="terminal-tablist" role="tablist" aria-label="终端标签">
        {scopeTabs.map(tab => {
          const panes = placeLayout(tab.layout).panes.map(item => item.pane);
          const label = tab.customTitle ?? panes.find(p=>p.id===tab.focused)?.container?.name ?? '终端 ' + tab.number;
          const title = tabTitle(tab);
          const currentPane=panes.find(p=>p.id===tab.focused);
          const container=currentPane?.container;
          const environment=currentPane?.ssh?.environment;
          return <div key={tab.id} className="terminal-tab-item" data-active={activeTab?.id === tab.id} data-drop={dropTarget===tab.id}
            onDragOver={event=>{if(drag && !drag.pane && drag.tab!==tab.id) allowDrop(event,tab.id);}}
            onDragLeave={event=>{if(!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDropTarget(undefined);}}
            onDrop={event=>{if(drag && !drag.pane && drag.tab!==tab.id) {event.preventDefault();mergeTab(tab);}}}>
            {renaming?.id === tab.id ? <input className="terminal-tab-name" aria-label="标签名称" id={'tab-' + tab.id}
              defaultValue={renaming.initialTitle} autoFocus onFocus={event => event.currentTarget.select()}
              onBlur={() => setRenaming(null)} onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                if (event.key !== 'Enter' && event.key !== 'Escape') return;
                event.preventDefault();
                event.stopPropagation();
                if (event.key === 'Enter') {
                  const customTitle = event.currentTarget.value.trim() || undefined;
                  editTab(tab.id, old => ({ ...old, customTitle }));
                }
                setRenaming(null);
                selectTab(tab);
              }} /> : <button type="button" className="terminal-tab" role="tab" id={'tab-' + tab.id} aria-controls="terminal-workspace" draggable={acceptsKeys}
              onDragStart={event=>startDrag(event,tab.id)} onDragEnd={endDrag}
              aria-selected={activeTab?.id === tab.id} onClick={() => selectTab(tab)}
              onDoubleClick={() => setRenaming({ id: tab.id, initialTitle: title })} data-hint={(container ? container.host+' · '+container.context+' · '+container.name : title) + '（双击改名）'}>
              <Icon name={container?"box":"terminal"} size={14} /><span>{title}</span>{environment && <small className="ssh-tab-environment">{environment}</small>}
            </button>}
            <button type="button" className="terminal-icon terminal-tab-close" aria-label={'关闭' + label}
              data-hint="关闭标签" disabled={closing || panes.some(p => p.state === 'starting')} onClick={() => requestClose({ label, panes })}>
              <Icon name="x" size={12} />
            </button>
          </div>;
        })}
      </div>
      <div className="terminal-new-tab" data-drop={dropTarget==='new'}
        onDragOver={event=>{if(drag?.pane) allowDrop(event,'new');}}
        onDragLeave={()=>setDropTarget(undefined)}
        onDrop={event=>{
          if(!drag?.pane)return;
          event.preventDefault();
          const tab=tabs.find(t=>t.id===drag.tab);
          const pane=tab && placeLayout(tab.layout).panes.find(p=>p.pane.id===drag.pane)?.pane;
          if(tab && pane) detachPane(tab,pane);
        }}>
        <button type="button" className="terminal-icon terminal-add" aria-label="新建终端" data-hint="新建终端（⌘T）" onClick={() => addTab()}>
          <Icon name="plus" size={16} />
        </button>
        {drag?.pane && <span className="terminal-detach-label">拆为新标签</span>}
        <label className="terminal-icon terminal-location" data-hint="选择新标签的起始目录或项目目标">
          <Icon name="chevronDown" size={12} />
          <select value="" aria-label="新标签起始目录" onChange={event => {
            const raw = event.target.value;
            if (raw.startsWith('dir:')) {
              const entry = workspaceQuickTargets?.directories[Number(raw.slice(4))];
              if (entry) addDirectoryTab(entry.cwd, entry.label);
              return;
            }
            if (raw.startsWith('ssh:')) {
              const entry = workspaceQuickTargets?.sshHosts[Number(raw.slice(4))];
              if (entry) connectSsh(entry.host);
              return;
            }
            const directory = raw === 'current' ? 'current' : 'home';
            localStorage.setItem(tabDirectoryKey, directory);
            addTab(directory);
          }}>
            <option value="" hidden disabled>新标签起始目录</option>
            <option value="current" disabled={!directorySource && !(focusedPane?.container && focusedPane.state==='running' && focusedPane.remoteDirectory)}>从当前目录新建标签</option>
            <option value="home">从个人主目录新建标签</option>
            {workspaceQuickTargets && workspaceQuickTargets.directories.length > 0 && (
              <optgroup label="本项目组目录">
                {workspaceQuickTargets.directories.map((d, idx) => (
                  <option key={d.projectId} value={'dir:' + idx}>{d.label} · {d.cwd}</option>
                ))}
              </optgroup>
            )}
            {workspaceQuickTargets && workspaceQuickTargets.sshHosts.length > 0 && (
              <optgroup label="本项目组 SSH 主机">
                {workspaceQuickTargets.sshHosts.map((h, idx) => (
                  <option key={(h.host.id ?? idx) + ':' + idx} value={'ssh:' + idx}>
                    {(h.host.name || sshLabel(h.host)) + (h.projectLabel ? ' · ' + h.projectLabel : '')}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
      </div>
      {sshList && <SshHostsDialog close={()=>setSshList(false)} connect={connectSsh}/>}
      <div className="terminal-tools" role="group" aria-label="终端工具栏">
        {visible && <TerminalToolPicker tools={terminalTools}/>}
        <span className="terminal-tools-divider" aria-hidden="true"/>
        <button className="terminal-icon" aria-label="终端设置" data-hint="终端设置" onClick={() => setPreferencesOpen(true)}><Icon name="settings" /></button>
        {activeTab && <>
        <button className="terminal-icon" aria-label="左右分屏" data-hint="左右分屏（⌘D）" onClick={() => splitPane('row')}><SplitIcon axis="row" /></button>
        <button className="terminal-icon" aria-label="上下分屏" data-hint="上下分屏（⌘⇧D）" onClick={() => splitPane('column')}><SplitIcon axis="column" /></button>
        {activeTab.layout.kind === 'split' && <button className="terminal-icon" aria-keyshortcuts="Meta+Shift+Enter"
          aria-label={activeTab.maximized ? '恢复分屏' : '最大化当前窗格'} data-hint={(activeTab.maximized ? '恢复分屏' : '最大化当前窗格') + '（⌘⇧↵）'}
          onMouseDown={e => e.preventDefault()} onClick={toggleMaximize}><Icon name={activeTab.maximized ? 'minimize' : 'resize'}/></button>}
        {activeTab.layout.kind === 'split' && <button className="terminal-icon" aria-label="关闭当前窗格" data-hint="关闭当前窗格（⌘W）"
          onClick={closeFocused}><Icon name="x" size={14} /></button>}
        <button className="terminal-icon" aria-label="搜索当前窗格" data-hint="搜索当前窗格（⌘F）" onClick={openSearch}><Icon name="search" /></button>
        </>}
      </div>
    </div>
    {createAction && <SaveCommandDialog source={createAction===true?'':createAction} currentSsh={focusedPane?.container?undefined:focusedPane?.ssh} createAction close={()=>setCreateAction(false)}/>}
    {action && actionSource && actionPane && <TerminalActionDialog key={actionPane.id} entry={action.entry} pane={actionPane.id} running={actionPane.state==='running'}
      showConnection={()=>{setAction(undefined);revealPane(actionSource,actionPane.id);}}
      ssh={actionPane.container ? undefined : actionPane.ssh}
      sshPanes={tabs.flatMap(tab=>placeLayout(tab.layout).panes.map(item=>item.pane)).filter(p=>p.ssh && !p.container && !p.approvalTicket)}
      connect={profile=>connectSsh(profile,undefined,false)}
      remote={!!(actionPane.ssh || actionPane.container)} cwd={actionPane.remoteDirectory}
      host={actionPane.container?containerLabel(actionPane.container.host,actionPane.container.context,actionPane.container.name):actionPane.ssh?sshLabel(actionPane.ssh):'本机 Mac'}
      onBackground={id=>{setAction(undefined);setBackgroundOpen(id);}} close={()=>setAction(undefined)} run={(cwd,command,replies)=>{
        setAction(undefined);
        setCurrent(actionSource.id);
        splitPane('row',actionSource,actionPane.id,{...newPane(),ssh:actionPane.ssh,
          container:actionPane.container && {...actionPane.container,source:actionPane.id},cwd,initialCommand:{command,replies}});
      }}/>}
    {cronOpen && focusedPane?.ssh && directorySource && <TerminalCron key={directorySource} pane={directorySource} host={sshLabel(focusedPane.ssh)} close={()=>setCronOpen(false)}/>}
    {visible && portsOpen && directorySource && <TerminalListeningPorts key={directorySource} pane={directorySource} host={backgroundHost || '本机 Mac'}
      forward={focusedPane?.ssh && backgroundHost ? listener=>{
        setPortsOpen(false);
        setTunnelPane({id:directorySource,host:backgroundHost,listener});
      } : undefined}
      close={()=>{setPortsOpen(false);focusMovedPane(directorySource);}}/>}
    {servicesOpen && focusedPane?.ssh && directorySource && <TerminalSystemServices key={'services:'+directorySource} pane={directorySource} host={sshLabel(focusedPane.ssh)} close={()=>setServicesOpen(false)}/>}
    {firewallOpen && focusedPane?.ssh && directorySource && <TerminalFirewall key={directorySource} pane={directorySource} host={sshLabel(focusedPane.ssh)} close={()=>setFirewallOpen(false)}/>}
    {nginxPane && <TerminalNginx key={nginxPane.id} pane={nginxPane.id} host={nginxPane.host} close={()=>setNginxPane(undefined)}/>}
    {visible && gitOpen && focusedPane?.state==='running' && api.terminal && <TerminalGit key={'git:'+focusedPane.id}
      client={api.terminal} pane={focusedPane.id} remote={!!(focusedPane.ssh || focusedPane.container)} cwd={focusedPane.remoteDirectory}
      host={focusedPane.container ? containerLabel(focusedPane.container.host,focusedPane.container.context,focusedPane.container.name) : focusedPane.ssh ? sshLabel(focusedPane.ssh) : '本机 Mac'}
      close={()=>setGitOpen(false)}/>}
    {visible && pm2Open && focusedPane?.state==='running' && <TerminalPm2 key={focusedPane.id+'|'+(focusedPane.pm2Home ?? '')}
      pane={focusedPane.id} cwd={focusedPane.remoteDirectory} home={focusedPane.pm2Home} host={backgroundHost || '本机 Mac'} close={()=>setPm2Open(false)}
      install={directorySource ? ()=>setToolsPane({id:focusedPane.id,environmentOpen:true,cwd:focusedPane.remoteDirectory,host:focusedPane.ssh && sshLabel(focusedPane.ssh)}) : undefined}/>}
    {visible && diskOpen && directorySource && <TerminalDisk key={'disk:'+directorySource} pane={directorySource} remote={!!focusedPane?.ssh}
      host={backgroundHost || '本机 Mac'} cwd={focusedPane?.remoteDirectory} close={()=>{setDiskOpen(false);focusMovedPane(directorySource);}}/>}
    {performanceOpen && !focusedPane?.container && <TerminalPerformance sort={processSort} setSort={setProcessSort} key={focusedPane?.ssh ? focusedPane.id : 'local'} visible={visible}
      openDisk={directorySource ? ()=>setDiskOpen(true) : undefined} remotePane={focusedPane?.ssh ? focusedPane.id : undefined} host={focusedPane?.ssh && sshLabel(focusedPane.ssh)}
      available={!focusedPane?.ssh || focusedPane.state==='running'}/>}
    {tabs.length > 0 && <div id="terminal-workspace" hidden={!activeTab} role="tabpanel" aria-labelledby={activeTab ? 'tab-'+activeTab.id : undefined}
      data-split={Boolean(activeTab && activeTab.layout.kind==='split' && !activeTab.maximized)} className="terminal-workspace">
      {tabs.flatMap(tab=>{
        const {panes}=placeLayout(tab.layout);
        const active=visible && Boolean(activeTab) && tab.id===activeTab?.id;
        return panes.map(({pane,rect},index)=><TerminalPane key={pane.id} pane={pane}
          moveHandle={panes.length>1 && <button type="button" draggable className="terminal-icon terminal-pane-grip"
            data-hint="拖到 + 或点击，拆为独立标签" aria-label={'拆出窗格 '+(index+1)}
            onDragStart={event=>startDrag(event,tab.id,pane.id)} onDragEnd={endDrag}
            onClick={()=>detachPane(tab,pane)}><Icon name="grip" size={14}/></button>}
          rect={tab.maximized && pane.id === tab.focused ? fullPane : rect} active={active && (!tab.maximized || pane.id === tab.focused)}
          fontFamily={fontFamily} fontSize={fontSize} scrollback={scrollback}
          name={'终端 ' + tab.number + ' 窗格 ' + (index + 1)} focused={pane.id === tab.focused} focusAllowed={acceptsKeys}
          jump={jump?.paneId === pane.id ? jump : undefined}
          agentEntry={asking?.paneId === pane.id && agentCollapsed && <button type="button" className="terminal-agent-resume"
            data-pending={agentStatus === '待确认'} onMouseDown={e => e.preventDefault()} onClick={e => { e.stopPropagation(); expandAgent(); }}>
            <Icon name={agentStatus === '待确认' ? 'alert' : agentStatus === 'Agent 运行中' ? 'loader' : 'terminal'} size={14}/>
            {agentStatus}<Icon name="chevronUp" size={12}/>
          </button>}
          openFiles={setTransferTarget} openAi={target => {
            if (asking) {
              if (asking.paneId === pane.id && (asking.conversation === target.conversation || (asking.kind === 'agent' && target.kind === 'agent'))) expandAgent();
              else toast('info','请先关闭已有的 Agent 对话，再打开新对话。');
              return;
            }
            setAsking({...target,paneId:pane.id});
            expandAgent();
          }} saveCommand={setSavingCommand}
          completed={(blockId, elapsedMs, status) => void completed(tab, pane.id, blockId, elapsedMs, status)}
          searching={searchPane === pane.id} update={update} restart={() => restart(tab.id, pane)}
          select={() => selectPane(tab, pane.id)} endSearch={() => setSearchPane(null)} />);
      })}
      {activeTab && !activeTab.maximized && placeLayout(activeTab.layout).dividers.map(divider=><Splitter key={divider.split.id} divider={divider} change={ratio=>{
        editTab(activeTab.id,old=>({...old,layout:replaceNode(old.layout,divider.split.id,
          node=>node.kind==='split' ? {...node,ratio:Math.min(0.9,Math.max(0.1,ratio))} : node)!}));
      }}/>)}
    </div>}
    {!scopeTabs.length && <div className="terminal-empty">
      {workspaceQuickTargets?.directories.map((d) => (
        <button key={d.projectId} type="button" className="btn btn-primary" onClick={() => addDirectoryTab(d.cwd, d.label)}>
          <Icon name="folder" size={14} />打开 {d.label} 终端
        </button>
      ))}
      {workspaceQuickTargets?.sshHosts.map((h, idx) => (
        <button key={(h.host.id ?? idx) + ':ssh'} type="button" className="btn btn-secondary" onClick={() => connectSsh(h.host)}>
          <Icon name="server" size={14} />连接 {h.host.name || sshLabel(h.host)}
        </button>
      ))}
      <button type="button" className="btn btn-secondary" onClick={() => addTab()}>
        <Icon name="plus" />新建终端
      </button>
    </div>}
    {asking && <TerminalAiDialog visible={visible && !agentCollapsed} target={asking} close={closeQuestion}
      openCommandPane={(ticket, cwd) => {
        if (!agentTab || !agentPane) return;
        // Let the dialog restore its previous focus before transferring the keyboard to the PTY.
        flushSync(collapseAgent);
        const source = placeLayout(agentTab.layout).panes.find(({pane}) => pane.id === agentPane)?.pane;
        splitPane('row', agentTab, agentPane, {...newPane(), approvalTicket:ticket, ssh:source?.ssh, container:source?.container, remoteDirectory:source?.ssh || source?.container ? cwd : undefined, cwd});
        setCurrent(agentTab.id);
      }} collapse={collapseAgent} reportStatus={setAgentStatus} reportTicket={setApprovalTicket}/>}
    {visible && transferTarget && <TerminalFiles key={'files:'+transferTarget.pane} target={transferTarget} close={()=>{setTransferTarget(undefined);focusMovedPane(transferTarget.pane);}}/>}
    {visible && savingCommand !== undefined && <SaveCommandDialog source={savingCommand} currentSsh={focusedPane?.container?undefined:focusedPane?.ssh} close={closeSaveCommand}/>}
    {visible && backgroundOpen && <TerminalBackground initialTaskId={typeof backgroundOpen==='string'?backgroundOpen:undefined} pane={backgroundPane} host={backgroundHost}
      remoteDirectory={focusedPane?.remoteDirectory} close={()=>setBackgroundOpen(false)}/>}
    {visible && tunnelPane && <TerminalTunnels pane={tunnelPane.id} host={tunnelPane.host} listener={tunnelPane.listener}
      close={()=>{setTunnelPane(undefined);focusMovedPane(tunnelPane.id);}}/>}
    {dockerPanels.map(panel=><TerminalDocker key={panel.id} visible={visible && panel.id===focusedPane?.id}
      pane={panel.id} host={panel.host} cwd={panel.cwd} context={panel.context} close={()=>closeDockerPanel(panel.id)}
      openShell={(target,id,name)=>addContainerTab({source:panel.id,token:target.token,id,name,host:panel.host,context:target.context})}/>)}
    {toolsPane && <AgentToolsDrawer key={toolsPane.id} pane={toolsPane.id} environmentOpen={toolsPane.environmentOpen} host={toolsPane.host} cwd={toolsPane.cwd} close={()=>setToolsPane(undefined)}/>}
    {visible && preferencesOpen && <Dialog title="终端设置" onClose={closePreferences} footer={
      <button className="btn btn-primary" onClick={closePreferences}>完成</button>
    }>
      <LocalFontSelect value={font} disabled={false} defaultLabel="自动（优先 Nerd Font）" change={family => {
        if (family) localStorage.setItem(fontKey, family);
        else localStorage.removeItem(fontKey);
        setFont(family);
      }} />
      <pre className="terminal-font-preview" style={{ fontFamily, fontSize }}>❯ ~/项目   main  0123456789</pre>
      <label className="navigation-option"><span>下次打开时恢复布局</span>
        <input type="checkbox" checked={restoreLayout} onChange={event => setRestoreLayout(event.target.checked)} />
      </label>
      <label className="mark-field">每个窗格的回滚行数
        <select className="input" aria-label="每个窗格的回滚行数" value={scrollback} onChange={event => {
          const value = Number(event.target.value);
          localStorage.setItem(scrollbackKey, String(value));
          setScrollback(value);
        }}>
          {scrollbackLimits.map(limit => <option key={limit} value={limit}>{limit / 10000} 万行</option>)}
        </select>
      </label>
    </Dialog>}
    {visible && confirm && <Dialog title={'关闭' + confirm.label + '？'}
      description={confirm.panes.length > 1 ? '此标签中所有窗格的程序将随会话结束。' : '此终端正在运行的程序将随会话结束。'}
      onClose={cancel} footer={<>
        <button type="button" className="btn btn-secondary" disabled={closing} onClick={cancel}>取消</button>
        <button type="button" className="btn btn-danger" disabled={closing} onClick={() => void closeConfirmed()}>关闭终端</button>
      </>} />}
  </main>;
}
