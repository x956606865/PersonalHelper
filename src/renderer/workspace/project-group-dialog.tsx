import { useMemo, useState } from 'react';
import { projectCategories } from '../../contracts/organization';
import type { Project } from '../../contracts/organization';
import { newProjectGroupId } from '../../contracts/project-groups';
import type {
  CreateProjectGroupInput,
  HideableWorkspaceTab,
  ProjectGroup,
  ProjectApiShare,
} from '../../contracts/project-groups';
import { ProjectApiShares } from './project-api-shares';
import { Icon } from '../components/icon';
import { Dialog, Notice, Spinner } from '../components/ui';
import { HIDEABLE_TAB_OPTIONS } from './workspace-meta';

export function ProjectGroupDialog({
  initial, initialSection = 'members',
  projects,
  preselectedProjectIds,
  onSave,
  onDelete,
  onClose,
}: {
  initial?: ProjectGroup;
  initialSection?: 'members' | 'sharing';
  projects: readonly Project[];
  preselectedProjectIds?: readonly string[];
  onSave: (payload: CreateProjectGroupInput) => Promise<boolean>;
  onDelete?: (id: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [groupId] = useState(() => initial?.id ?? newProjectGroupId());
  const [name, setName] = useState(initial?.name ?? '');
  const [selectedIds, setSelectedIds] = useState<string[]>(() => {
    if (initial) return [...initial.projectIds];
    if (preselectedProjectIds?.length) return [...preselectedProjectIds];
    return [];
  });
  const [primaryId, setPrimaryId] = useState<string>(() => {
    if (initial) return initial.primaryProjectId;
    return preselectedProjectIds?.[0] ?? '';
  });
  const [hiddenTabs, setHiddenTabs] = useState<HideableWorkspaceTab[]>(() =>
    initial ? [...initial.hiddenTabs] : [],
  );
  const [section, setSection] = useState(initialSection);
  const [shares, setShares] = useState<ProjectApiShare[]>(initial?.apiShares ?? []);
  const [saving, setSaving] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [error, setError] = useState('');

  const availableProjects = useMemo(
    () => projects.filter((p) => p.status === 'active' || selectedIds.includes(p.id)),
    [projects, selectedIds],
  );
  const byId = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);

  function toggleMember(projectId: string) {
    setError('');
    if (selectedIds.includes(projectId)) {
      setShares(previous => previous.filter(s => s.sourceProjectId !== projectId && s.consumerProjectId !== projectId));
    }
    setSelectedIds((prev) => {
      if (prev.includes(projectId)) {
        const next = prev.filter((id) => id !== projectId);
        if (primaryId === projectId) setPrimaryId(next[0] ?? '');
        return next;
      }
      const next = [...prev, projectId];
      if (!primaryId || !next.includes(primaryId)) setPrimaryId(projectId);
      return next;
    });
  }

  function moveMember(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= selectedIds.length) return;
    setSelectedIds((prev) => {
      const copy = prev.slice();
      const [moved] = copy.splice(index, 1);
      if (moved) copy.splice(target, 0, moved);
      return copy;
    });
  }

  function toggleTabVisible(tab: HideableWorkspaceTab) {
    setHiddenTabs((prev) => (prev.includes(tab) ? prev.filter((t) => t !== tab) : [...prev, tab]));
  }

  async function submit() {
    if (saving) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setSection('members');
      setError('请输入项目组名称，例如“商城系统”。');
      return;
    }
    if (selectedIds.length === 0) {
      setSection('members');
      setError('请至少勾选一个成员项目。');
      return;
    }
    if (shares.some(s => s.folderIds?.length === 0)) {
      setSection('sharing'); setError('请为每项共享选择至少一个目录，或选择全部接口。'); return;
    }
    if (new Set(shares.map(s => s.sourceProjectId + ':' + s.consumerProjectId)).size !== shares.length) {
      setSection('sharing'); setError('同一对项目的同方向共享只能设置一次。'); return;
    }
    const resolvedPrimary = selectedIds.includes(primaryId) ? primaryId : selectedIds[0]!;
    setSaving(true);
    setError('');
    const ok = await onSave({
      id: groupId,
      name: trimmed,
      projectIds: selectedIds,
      primaryProjectId: resolvedPrimary,
      hiddenTabs,
      ...(JSON.stringify(shares) !== JSON.stringify(initial?.apiShares ?? []) && {apiShares:shares}),
    });
    setSaving(false);
    if (ok) onClose();
  }

  async function handleDelete() {
    if (!initial || !onDelete || saving) return;
    setSaving(true);
    const ok = await onDelete(initial.id);
    setSaving(false);
    if (ok) onClose();
  }

  return (
    <Dialog
      wide
      title={initial ? '编辑项目组' : '新建项目组'}
      description={section === 'sharing' ? `${name.trim() ? name + ' · ' : ''}使用方可通过自己的项目 MCP 读取共享接口及其关联文档和图例。` : '主项目默认承接组内新建的任务、文档、接口与数据库连接。'}
      onClose={() => {
        if (!saving) onClose();
      }}
      footer={
        <>
          {initial && onDelete && !confirmingDelete && (
            <button
              type="button"
              className="btn btn-danger"
              disabled={saving}
              onClick={() => setConfirmingDelete(true)}
            >
              <Icon name="trash" size={14} />
              解散项目组
            </button>
          )}
          {initial && onDelete && confirmingDelete && (
            <>
              <span className="caption danger-text">仅移除编组，原项目数据均保留：</span>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                disabled={saving}
                onClick={() => void handleDelete()}
              >
                {saving && <Spinner />}确认解散
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={saving}
                onClick={() => setConfirmingDelete(false)}
              >
                取消
              </button>
            </>
          )}
          <div className="ws-dialog-spacer" />
          <button type="button" className="btn btn-ghost" data-close disabled={saving} onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void submit()}>
            {saving && <Spinner />}
            {initial ? '保存修改' : '创建项目组'}
          </button>
        </>
      }
    >
      <div className="ws-group-sections" role="group" aria-label="项目组设置">
        <button type="button" className="chip" aria-pressed={section === 'members'} onClick={() => setSection('members')}>成员与模块</button>
        <button type="button" className="chip" aria-pressed={section === 'sharing'} onClick={() => setSection('sharing')}>接口共享</button>
      </div>
      <div className="ws-group-form">
        {section === 'sharing' ? <ProjectApiShares shares={shares}
          members={selectedIds.map(id => ({id,name:byId.get(id)?.name ?? '未知项目'}))}
          onChange={next => { setError(''); setShares(next); }}/> : <>
        <div className="field">
          <label className="field-label" htmlFor="ws-group-name">
            项目组名称
          </label>
          <input
            id="ws-group-name"
            className="input full"
            maxLength={80}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setError('');
            }}
            placeholder="例如：商城全栈系统"
          />
        </div>

        <div className="field">
          <span className="field-label">勾选要纳入项目组的项目（同一项目可加入多个项目组）</span>
          {availableProjects.length > 0 ? (
            <div className="ws-member-picker">
              {availableProjects.map((project) => {
                const checked = selectedIds.includes(project.id);
                return (
                  <button
                    key={project.id}
                    type="button"
                    className={`ws-member-option${checked ? ' checked' : ''}`}
                    aria-pressed={checked}
                    onClick={() => toggleMember(project.id)}
                  >
                    <span className={`check${checked ? ' done' : ''}`} aria-hidden="true">
                      <Icon name="check" size={12} strokeWidth={3} />
                    </span>
                    <span className="grow ellipsis">{project.name}</span>
                    <span className="badge">{projectCategories[project.category]}</span>
                    {project.status === 'archived' && <span className="badge badge-outline">已归档</span>}
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="empty-inline">暂无进行中的项目，请先新建项目。</p>
          )}
        </div>

        {selectedIds.length > 0 && (
          <div className="field">
            <span className="field-label">已选成员顺序与默认主项目（{selectedIds.length}）</span>
            <div className="ws-selected-members">
              {selectedIds.map((id, index) => {
                const project = byId.get(id);
                const isPrimary = (selectedIds.includes(primaryId) ? primaryId : selectedIds[0]) === id;
                return (
                  <div key={id} className="ws-selected-row">
                    <span className="ws-selected-index num">{index + 1}</span>
                    <span className="grow ellipsis">{project?.name ?? '未知项目'}</span>
                    <button
                      type="button"
                      className={`chip${isPrimary ? ' ws-primary-chip' : ''}`}
                      aria-pressed={isPrimary}
                      onClick={() => setPrimaryId(id)}
                    >
                      <Icon name="star" size={12} />
                      {isPrimary ? '主项目' : '设为主项目'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs btn-icon btn-ghost subtle"
                      aria-label={`上移 ${project?.name ?? ''}`}
                      disabled={index === 0}
                      onClick={() => moveMember(index, -1)}
                    >
                      <Icon name="chevronUp" size={14} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs btn-icon btn-ghost subtle"
                      aria-label={`下移 ${project?.name ?? ''}`}
                      disabled={index === selectedIds.length - 1}
                      onClick={() => moveMember(index, 1)}
                    >
                      <Icon name="chevronDown" size={14} />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div className="field">
          <span className="field-label">项目视角显示的模块（点击可隐藏该项目组用不到的模块）</span>
          <div className="field-row">
            <span className="chip" aria-pressed="true">
              概览（常驻）
            </span>
            {HIDEABLE_TAB_OPTIONS.map((opt) => {
              const shown = !hiddenTabs.includes(opt.tab);
              return (
                <button
                  key={opt.tab}
                  type="button"
                  className="chip"
                  aria-pressed={shown}
                  onClick={() => toggleTabVisible(opt.tab)}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        </>}
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </Dialog>
  );
}
