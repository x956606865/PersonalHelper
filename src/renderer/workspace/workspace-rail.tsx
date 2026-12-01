import type { NavigationPage } from '../../contracts/navigation';
import { PRODUCT_NAME } from '../../contracts/product';
import type { WorkspaceTab } from '../../contracts/project-groups';
import type { ResolvedWorkspace } from '../../core/project-workspace';
import { Icon } from '../components/icon';
import type { IconName } from '../components/icon';
import { WORKSPACE_TAB_META } from './workspace-meta';
import type { PerspectiveMode } from './workspace-meta';

export interface FeatureNavItem {
  page: NavigationPage;
  label: string;
  icon: IconName;
  key?: string;
}

export function WorkspaceRail({
  mode,
  featureNav,
  activeFeaturePage,
  onSelectFeaturePage,
  onOpenSettings,
  settingsActive,
  workspace,
  workspaceTabs,
  activeWorkspaceTab,
  onSelectWorkspaceTab,
  onEnterWorkspacePerspective,
  onReturnToFeaturePerspective,
  onOpenWorkspaceSwitcher,
}: {
  mode: PerspectiveMode;
  featureNav: readonly FeatureNavItem[];
  activeFeaturePage: NavigationPage | 'settings';
  onSelectFeaturePage: (page: NavigationPage) => void;
  onOpenSettings: () => void;
  settingsActive: boolean;
  workspace: ResolvedWorkspace | null;
  workspaceTabs: readonly WorkspaceTab[];
  activeWorkspaceTab: WorkspaceTab;
  onSelectWorkspaceTab: (tab: WorkspaceTab) => void;
  onEnterWorkspacePerspective: () => void;
  onReturnToFeaturePerspective: () => void;
  onOpenWorkspaceSwitcher: () => void;
}) {
  const inWorkspace = mode === 'workspace' && workspace !== null;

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
          ? workspaceTabs.map((tab) => {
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
