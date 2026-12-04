import { useEffect, useId, useRef, useState } from 'react';
import type { NavigationPage } from '../../contracts/navigation';
import { PRODUCT_NAME } from '../../contracts/product';
import type { WorkspaceTab } from '../../contracts/project-groups';
import type { ResolvedWorkspace } from '../../core/project-workspace';
import { Icon } from '../components/icon';
import type { IconName } from '../components/icon';
import { WORKSPACE_TAB_META } from './workspace-meta';
import type { PerspectiveMode } from './workspace-meta';

export interface FeatureNavItem<T extends string = NavigationPage> {
  page: T;
  label: string;
  icon: IconName;
  key?: string;
}

function MoreModules<T extends string>({ items, active, select }: {
  items: readonly FeatureNavItem<T>[]; active: string; select: (page: T) => void;
}) {
  const [mode, setMode] = useState<'hover' | 'pinned' | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(hideTimer.current), []);
  const id = useId();
  const open = mode !== null;
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setMode(null); };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (root.current?.contains(document.activeElement)) trigger.current?.focus();
      setMode(null);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [open]);
  function focusItem(index: number) {
    requestAnimationFrame(() => menu.current?.querySelectorAll<HTMLButtonElement>('button')[index]?.focus());
  }
  return <div className="rail-more" ref={root}
    onPointerEnter={e => {
      window.clearTimeout(hideTimer.current);
      if (e.pointerType === 'mouse') setMode(current => current ?? 'hover');
    }}
    onPointerLeave={() => {
      if (mode === 'hover') hideTimer.current = window.setTimeout(() => {
        if (!menu.current?.contains(document.activeElement)) setMode(current => current === 'hover' ? null : current);
      }, 150);
    }}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setMode(null); }}>
    <button type="button" ref={trigger} className="rail-item" aria-expanded={open} aria-haspopup="menu" aria-controls={id}
      data-active={items.some(item => item.page === active) || undefined}
      onClick={() => { if (mode === 'pinned') setMode(null); else { setMode('pinned'); focusItem(0); } }}
      onKeyDown={e => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'ArrowRight') {
          e.preventDefault(); setMode('pinned'); focusItem(e.key === 'ArrowUp' ? items.length - 1 : 0);
        }
      }}><Icon name="more" size={20} />更多</button>
    {open && <div className="rail-more-bridge"><div id={id} ref={menu} className="rail-more-menu" role="menu" aria-label="更多模块"
      onKeyDown={e => {
        const index = Array.from(e.currentTarget.children).indexOf(document.activeElement as Element);
        const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
        if (step) { e.preventDefault(); focusItem((index + step + items.length) % items.length); }
        if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); focusItem(e.key === 'Home' ? 0 : items.length - 1); }
        if (e.key === 'ArrowLeft') { e.preventDefault(); trigger.current?.focus(); setMode(null); }
      }}>
      {items.map(item => <button type="button" role="menuitem" key={item.page} tabIndex={-1}
        aria-current={active === item.page ? 'page' : undefined}
        onClick={() => { trigger.current?.focus(); setMode(null); select(item.page); }}>
        <Icon name={item.icon} size={16} /><span>{item.label}</span>{item.key && <kbd>⌘{item.key}</kbd>}
      </button>)}
    </div></div>}
  </div>;
}

export function WorkspaceRail({
  mode,
  featureNav,
  moreNav = [],
  activeFeaturePage,
  onSelectFeaturePage,
  onOpenSettings,
  settingsActive,
  workspace,
  workspaceTabs,
  workspaceFolded = [],
  activeWorkspaceTab,
  onSelectWorkspaceTab,
  onEnterWorkspacePerspective,
  onReturnToFeaturePerspective,
  onOpenWorkspaceSwitcher,
}: {
  mode: PerspectiveMode;
  featureNav: readonly FeatureNavItem[];
  moreNav?: readonly FeatureNavItem[];
  activeFeaturePage: NavigationPage | 'settings';
  onSelectFeaturePage: (page: NavigationPage) => void;
  onOpenSettings: () => void;
  settingsActive: boolean;
  workspace: ResolvedWorkspace | null;
  workspaceTabs: readonly WorkspaceTab[];
  workspaceFolded?: readonly WorkspaceTab[];
  activeWorkspaceTab: WorkspaceTab;
  onSelectWorkspaceTab: (tab: WorkspaceTab) => void;
  onEnterWorkspacePerspective: () => void;
  onReturnToFeaturePerspective: () => void;
  onOpenWorkspaceSwitcher: () => void;
}) {
  const inWorkspace = mode === 'workspace' && workspace !== null;

  const foldedTabs = workspaceTabs.filter(tab => workspaceFolded.includes(tab)).map(tab =>
    ({ page: tab, ...WORKSPACE_TAB_META[tab], key: WORKSPACE_TAB_META[tab].shortcut }));
  return (
    <nav className="rail ws-rail" aria-label={inWorkspace ? `项目导航：${workspace.name}` : '主导航'}>
      <img className="rail-logo ws-rail-logo" src="./logo.png" alt={PRODUCT_NAME} width={44} height={44} draggable={false} />

      {inWorkspace ? (
        <button
          type="button"
          className="rail-ws-trigger"
          title={`当前工作空间：${workspace.name}（点击切换项目组或项目）`}
          aria-label={`切换工作空间，当前：${workspace.name}`}
          onClick={onOpenWorkspaceSwitcher}
        >
          <span className="rail-ws-trigger-icons">
            <Icon name={workspace.kind === 'group' ? 'folderTree' : 'folder'} size={16} />
            <Icon name="chevronDown" size={12} />
          </span>
          <span className="rail-ws-name">{workspace.name}</span>
        </button>
      ) : (
        <button
          type="button"
          className="rail-mode-pill"
          title="切换到项目视角"
          onClick={onEnterWorkspacePerspective}
        >
          <Icon name="folderTree" size={16} />
          <span>项目视角</span>
        </button>
      )}

      <div className="rail-divider" role="presentation" />

      <div className="rail-scroll">
        {inWorkspace
          ? workspaceTabs.filter(tab => !workspaceFolded.includes(tab)).map((tab) => {
              const meta = WORKSPACE_TAB_META[tab];
              return (
                <button
                  key={tab}
                  type="button"
                  className="rail-item"
                  title={meta.shortcut ? `${meta.label}（⌘${meta.shortcut}）` : meta.label}
                  aria-current={!settingsActive && activeWorkspaceTab === tab ? 'page' : undefined}
                  onClick={() => onSelectWorkspaceTab(tab)}
                >
                  <Icon name={meta.icon} size={20} />
                  {meta.label}
                </button>
              );
            })
          : featureNav.map((item) => (
              <button
                key={item.page}
                type="button"
                className="rail-item"
                title={item.key ? `${item.label}（⌘${item.key}）` : item.label}
                aria-current={!settingsActive && activeFeaturePage === item.page ? 'page' : undefined}
                onClick={() => onSelectFeaturePage(item.page)}
              >
                <Icon name={item.icon} size={20} />
                {item.label}
              </button>
            ))}
      </div>

      <div className="rail-foot">
        {inWorkspace && foldedTabs.length > 0 && <MoreModules items={foldedTabs} active={settingsActive ? 'settings' : activeWorkspaceTab} select={onSelectWorkspaceTab} />}
        {!inWorkspace && moreNav.length > 0 && <MoreModules items={moreNav} active={activeFeaturePage} select={onSelectFeaturePage} />}
        {inWorkspace && (
          <button
            type="button"
            className="rail-item rail-return-btn"
            title="返回全局功能视角"
            onClick={onReturnToFeaturePerspective}
          >
            <Icon name="grid" size={16} />
            功能视角
          </button>
        )}
        <button
          type="button"
          className="rail-icon"
          title="设置（⌘,）"
          aria-label="设置"
          aria-current={settingsActive ? 'page' : undefined}
          onClick={onOpenSettings}
        >
          <Icon name="settings" size={20} />
        </button>
      </div>
    </nav>
  );
}
