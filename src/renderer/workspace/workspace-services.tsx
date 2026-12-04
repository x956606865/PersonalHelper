import { useEffect, useMemo, useRef, useState } from 'react';
import { success } from '../../contracts/result';
import type { ServiceDefinition, ServiceRuntime } from '../../contracts/services';
import type { ResolvedWorkspace } from '../../core/project-workspace';
import { Icon } from '../components/icon';
import { LoadError, Skeleton } from '../components/ui';
import { api, errorText } from '../lib/bridge';
import { useLive } from '../lib/live';
import { active, ServiceDialog, serviceStatus, ServiceView, useStatusWatch } from '../pages/services';
import { SubprojectFilterChips, SubprojectTargetSelect } from './workspace-subproject-bar';

function MemberStatusWatcher({ projectId }: { projectId: string | null }) {
  useStatusWatch(projectId, true);
  return null;
}

export function WorkspaceServices({ workspace }: { workspace: ResolvedWorkspace }) {
  return <ServicesDirectory projects={workspace.projects} primaryProjectId={workspace.primaryProject.id} title={workspace.name + ' · 本地服务'} />;
}

export function ServicesDirectory({ projects, primaryProjectId, title, global = false, background = global }: {
  projects: ResolvedWorkspace['projects']; primaryProjectId: string | null; title: string; global?: boolean; background?: boolean;
}) {
  const isGroup = !global && projects.length > 1;
  const projectIdsSet = useMemo(() => new Set<string | null>(background ? [null] : projects.map(p => p.id)), [background, projects]);
  const projectIdsKey = background ? 'background:' + projects.map(p => p.id).join(',') : projects.map(p => p.id).join(',');
  const projectNameById = useMemo(
    () => new Map(projects.map((p) => [p.id, p.name])),
    [projects],
  );

  const [subprojectFilter, setSubprojectFilter] = useState<string | null>(null);
  const [createTargetId, setCreateTargetId] = useState(primaryProjectId);
  const [selectedServiceId, setSelectedServiceId] = useState<string>();
  const [editing, setEditing] = useState<ServiceDefinition | 'new'>();

  const effectiveCreateProjectId =
    subprojectFilter ??
    (projects.some((p) => p.id === createTargetId) ? createTargetId : primaryProjectId);

  const defsState = useLive(
    async () => {
      const results = await Promise.all(
        [...projectIdsSet].map(projectId => api.services.list({ projectId })),
      );
      const entries: ServiceDefinition[] = [];
      for (const result of results) {
        if (!result.ok) return result;
        entries.push(...result.value);
      }
      return success(entries);
    },
    [
      (l) =>
        api.services.subscribe((e) => {
          if (e.type === 'services.changed' && projectIdsSet.has(e.projectId)) l();
        }),
    ],
    [projectIdsKey],
  );

  const [runtimeMap, setRuntimeMap] = useState<Map<string, ServiceRuntime>>(() => new Map());
  const generation = useRef(0);
  const reloadRuntime = useRef(() => {});

  useEffect(() => {
    reloadRuntime.current = () => {
      const mine = ++generation.current;
      void Promise.all([...projectIdsSet].map(projectId => api.services.getRuntime({ projectId }))).then(
        (results) => {
          if (mine !== generation.current) return;
          const next = new Map<string, ServiceRuntime>();
          for (const r of results) {
            if (r.ok) {
              for (const rt of r.value) next.set(rt.serviceId, rt);
            }
          }
          setRuntimeMap(next);
        },
      );
    };
    const off = api.services.subscribe((e) => {
      if (e.type === 'services.runtime') {
        if (projectIdsSet.has(e.runtime.projectId)) {
          setRuntimeMap((prev) => new Map(prev).set(e.runtime.serviceId, e.runtime));
        }
      } else if (projectIdsSet.has(e.projectId)) {
        reloadRuntime.current();
      }
    });
    reloadRuntime.current();
    return () => {
      generation.current++;
      off();
    };
  }, [projectIdsKey, projectIdsSet, projects]);

  useEffect(() => {
    const onFocus = () => {
      defsState.reload();
      reloadRuntime.current();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [projectIdsKey]);

  const visibleEntries = useMemo(
    () => (defsState.data ?? []).filter(def => {
      if (global) return true;
      const owner = background ? def.linkedProjectId : def.projectId;
      return owner && projectNameById.has(owner) && (!subprojectFilter || owner === subprojectFilter);
    }),
    [defsState.data, global, background, projectNameById, subprojectFilter],
  );
  const currentEntry =
    visibleEntries.find((entry) => entry.id === selectedServiceId) ?? visibleEntries[0];

  return (
    <main className="ws-page">
      {Array.from(new Set(visibleEntries.map(entry => entry.projectId))).map(projectId => (
        <MemberStatusWatcher key={projectId ?? 'background'} projectId={projectId} />
      ))}
      <div className="ws-inner">
        <header className="ws-header">
          <div className="ws-header-main">
            <h1 className="page-title">{title}</h1>
            {isGroup && primaryProjectId && (
              <SubprojectFilterChips
                projects={projects}
                primaryProjectId={primaryProjectId}
                value={subprojectFilter}
                onChange={setSubprojectFilter}
              />
            )}
          </div>
          <div className="head-actions">
            {isGroup && primaryProjectId && effectiveCreateProjectId && subprojectFilter === null && (
              <SubprojectTargetSelect
                projects={projects}
                primaryProjectId={primaryProjectId}
                value={effectiveCreateProjectId}
                label="新服务归属"
                onChange={setCreateTargetId}
              />
            )}
            <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>
              <Icon name="plus" size={14} />
              新建服务
            </button>
          </div>
        </header>

        <div className="ws-split">
          <aside className="ws-split-side" aria-label="本地服务列表">
            {defsState.error && <LoadError message={errorText(defsState.error)} onRetry={defsState.reload} />}
            {visibleEntries.map(d => {
              const rt = runtimeMap.get(d.id);
              const st = rt ? serviceStatus(rt) : { tone: '', text: '…' };
              const association = global || isGroup ? (background ? d.linkedProjectId : d.projectId) : null;
              const projectLabel = association ? projectNameById.get(association) ?? '已归档项目' : undefined;
              return (
                <button
                  key={d.id}
                  type="button"
                  className="target-btn ws-target-btn"
                  aria-current={currentEntry?.id === d.id}
                  onClick={() => setSelectedServiceId(d.id)}
                >
                  <span className="ws-target-head">
                    <span className="ws-target-name" title={d.name}>
                      {d.name}
                    </span>
                    {projectLabel && (
                      <span className="badge ws-subproject-tag" title={projectLabel}>
                        {projectLabel}
                      </span>
                    )}
                  </span>
                  <span className="ws-target-meta">
                    <span className={`status-dot ${st.tone}`} />
                    <span className="ellipsis">
                      {st.text}{d.autoStart && ' · 随软件启动'}
                      {d.ports.length > 0 ? ` · ${d.ports.join(', ')}` : ''}
                    </span>
                  </span>
                </button>
              );
            })}

          </aside>

          <div className="ws-split-main">
            {!defsState.data && !defsState.error && <Skeleton rows={3} />}
            {defsState.data && !currentEntry && (
              <div className="empty card">
                <Icon name="server" size={40} />
                <p>{background ? '还没有后台服务' : '当前范围还没有服务'}</p>
                <button type="button" className="btn btn-sm btn-primary" onClick={() => setEditing('new')}>
                  <Icon name="plus" size={14} />
                  新建服务
                </button>
              </div>
            )}
            {currentEntry && (
              <div key={currentEntry.id} className="swap-in stack-16">
                <ServiceView
                  def={currentEntry}
                  rt={runtimeMap.get(currentEntry.id)}
                  archived={Boolean(currentEntry.linkedProjectId && !projectNameById.has(currentEntry.linkedProjectId))}
                  onEdit={() => setEditing(currentEntry)}
                  onReload={() => {
                    defsState.reload();
                    reloadRuntime.current();
                  }}
                />
              </div>
            )}
          </div>
        </div>

        {editing && (
          <ServiceDialog
            projectId={editing === 'new' ? (background ? null : effectiveCreateProjectId) : editing.projectId}
            defaultLinkedProjectId={background && !global ? effectiveCreateProjectId : null}
            projects={projects}
            def={editing === 'new' ? undefined : editing}
            running={
              editing !== 'new' &&
              Boolean(runtimeMap.get(editing.id)) &&
              active(runtimeMap.get(editing.id)!.run)
            }
            onClose={() => setEditing(undefined)}
            onSaved={(id) => {
              setSelectedServiceId(id);
              setEditing(undefined);
              defsState.reload();
              reloadRuntime.current();
            }}
            onReload={defsState.reload}
          />
        )}
      </div>
    </main>
  );
}
