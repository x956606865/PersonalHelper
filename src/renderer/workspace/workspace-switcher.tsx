import { useMemo, useState } from 'react';
import { projectCategories } from '../../contracts/organization';
import type { Project } from '../../contracts/organization';
import type { ProjectGroup, WorkspaceTarget } from '../../contracts/project-groups';
import { workspaceScopeKey } from '../../core/project-workspace';
import { Icon } from '../components/icon';
import { Dialog } from '../components/ui';

export function WorkspaceSwitcherDialog({
  groups,
  projects,
  currentKey,
  inWorkspaceMode,
  onSelectTarget,
  onCreateGroup,
  onEditGroup,
  onReturnToFeature,
  onClose,
}: {
  groups: readonly ProjectGroup[];
  projects: readonly Project[];
  currentKey: string | null;
  inWorkspaceMode: boolean;
  onSelectTarget: (target: WorkspaceTarget) => void;
  onCreateGroup: () => void;
  onEditGroup: (group: ProjectGroup) => void;
  onReturnToFeature: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const normalized = query.trim().toLowerCase();

  const activeProjects = useMemo(
    () => projects.filter((project) => project.status === 'active'),
    [projects],
  );
  const activeById = useMemo(
    () => new Map(activeProjects.map((project) => [project.id, project])),
    [activeProjects],
  );

  const visibleGroups = useMemo(() => {
    return groups.flatMap((group) => {
      const members = group.projectIds.flatMap((id) => {
        const found = activeById.get(id);
        return found ? [found] : [];
      });
      if (members.length === 0) return [];
      const matches =
        !normalized ||
        group.name.toLowerCase().includes(normalized) ||
        members.some((m) => m.name.toLowerCase().includes(normalized));
      return matches ? [{ group, members, primary: activeById.get(group.primaryProjectId) ?? members[0]! }] : [];
    });
  }, [groups, activeById, normalized]);

  const visibleProjects = useMemo(() => {
    if (!normalized) return activeProjects;
    return activeProjects.filter((project) => project.name.toLowerCase().includes(normalized));
  }, [activeProjects, normalized]);

  return (
    <Dialog
      wide
      title="选择项目工作空间"
      description="选定一个项目组或单个项目后，左侧导航将聚焦为该项目专属模块，方便在前后端代码、服务、接口、数据库与终端间一键切换。"
      onClose={onClose}
      footer={
        <>
          {inWorkspaceMode && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                onClose();
                onReturnToFeature();
              }}
            >
              <Icon name="grid" size={14} />
              返回功能视角
            </button>
          )}
          <div className="ws-dialog-spacer" />
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              onClose();
              onCreateGroup();
            }}
          >
            <Icon name="plus" size={14} />
            新建项目组
          </button>
          <button type="button" className="btn btn-ghost" data-close onClick={onClose}>
            关闭
          </button>
        </>
      }
    >
      <div className="ws-switcher-body">
        <label className="search full">
          <Icon name="search" size={16} />
          <input
            className="input"
            placeholder="搜索项目组或项目名称…"
            aria-label="搜索项目组或项目名称"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>

        <section className="ws-switcher-section" aria-label="项目组列表">
          <div className="ws-switcher-head">
            <h3 className="ws-switcher-heading">项目组</h3>
            <span className="caption muted">支持聚合前端、后端等多个关联仓库项目</span>
          </div>
          {visibleGroups.length > 0 ? (
            <div className="ws-switcher-list">
              {visibleGroups.map(({ group, members, primary }) => {
                const key = workspaceScopeKey({ kind: 'group', groupId: group.id });
                const active = currentKey === key && inWorkspaceMode;
                return (
                  <div key={group.id} className={`ws-switcher-row${active ? ' is-current' : ''}`}>
                    <button
                      type="button"
                      className="ws-switcher-main"
                      onClick={() => {
                        onSelectTarget({ kind: 'group', groupId: group.id });
                        onClose();
                      }}
                    >
                      <span className="ws-switcher-icon group">
                        <Icon name="folderTree" size={16} />
                      </span>
                      <span className="ws-switcher-text">
                        <span className="ws-switcher-title-row">
                          <span className="ws-switcher-name ellipsis">{group.name}</span>
                          {active && <span className="badge badge-accent">当前</span>}
                        </span>
                        <span className="ws-switcher-chips">
                          {members.map((member) => (
                            <span
                              key={member.id}
                              className={`badge${member.id === primary.id ? ' badge-accent' : ''}`}
                            >
                              {member.id === primary.id ? `主 · ${member.name}` : member.name}
                            </span>
                          ))}
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs btn-icon btn-ghost subtle"
                      aria-label={`编辑项目组 ${group.name}`}
                      title="编辑项目组"
                      onClick={() => {
                        onClose();
                        onEditGroup(group);
                      }}
                    >
                      <Icon name="pencil" size={14} />
                    </button>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="empty-inline">
              {normalized ? '没有匹配的项目组' : '还没有创建项目组。可以把前后端两个项目组合成一个项目组。'}
            </p>
          )}
        </section>

        <section className="ws-switcher-section" aria-label="单个项目列表">
          <div className="ws-switcher-head">
            <h3 className="ws-switcher-heading">单个进行中项目</h3>
            <span className="caption muted">无需编组也可直接进入项目视角</span>
          </div>
          {visibleProjects.length > 0 ? (
            <div className="ws-switcher-list compact">
              {visibleProjects.map((project) => {
                const key = workspaceScopeKey({ kind: 'project', projectId: project.id });
                const active = currentKey === key && inWorkspaceMode;
                return (
                  <div key={project.id} className={`ws-switcher-row${active ? ' is-current' : ''}`}>
                    <button
                      type="button"
                      className="ws-switcher-main"
                      onClick={() => {
                        onSelectTarget({ kind: 'project', projectId: project.id });
                        onClose();
                      }}
                    >
                      <span className="ws-switcher-icon">
                        <Icon name="folder" size={16} />
                      </span>
                      <span className="ws-switcher-text">
                        <span className="ws-switcher-title-row">
                          <span className="ws-switcher-name ellipsis">{project.name}</span>
                          <span className="badge">{projectCategories[project.category]}</span>
                          {active && <span className="badge badge-accent">当前</span>}
                        </span>
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="empty-inline">
              {normalized ? '没有匹配的进行中项目' : '还没有进行中的项目，请先在「项目」页新建项目。'}
            </p>
          )}
        </section>
      </div>
    </Dialog>
  );
}
