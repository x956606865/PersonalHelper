import { useMemo, useState } from 'react';
import { documentCategoryLabels, newProjectDocumentId, type DocumentCategory } from '../../contracts/project-content';
import type { ProjectDocumentSummary } from '../../contracts/project-content';
import { success } from '../../contracts/result';
import { filterBySubproject, mergeWorkspaceItems } from '../../core/project-workspace';
import type { ResolvedWorkspace } from '../../core/project-workspace';
import { DocumentFilters, useDocumentFilters } from '../components/project-knowledge-docs';
import { Icon } from '../components/icon';
import { Dialog, LoadError, Notice, Spinner } from '../components/ui';
import { api, errorText } from '../lib/bridge';
import { useLive } from '../lib/live';
import { todayIn } from '../lib/time';
import { DocumentView, updatedLabel } from '../pages/projects';
import { SubprojectFilterChips, SubprojectTargetSelect } from './workspace-subproject-bar';

export function WorkspaceDocs({
  workspace,
  zone,
}: {
  workspace: ResolvedWorkspace;
  zone: string;
}) {
  const today = todayIn(zone);
  const [query, setQuery] = useState('');
  const filters = useDocumentFilters();
  const category = filters.category || undefined, module = filters.module.trim() || undefined;
  const [subprojectFilter, setSubprojectFilter] = useState<string | null>(null);
  const [selectedDocId, setSelectedDocId] = useState<string>();
  const [creating, setCreating] = useState(false);

  const isGroup = workspace.projects.length > 1;
  const projectIdsKey = workspace.projects.map((p) => p.id).join(',');
  const projectNameById = useMemo(
    () => new Map(workspace.projects.map((p) => [p.id, p.name])),
    [workspace.projects],
  );

  const docsState = useLive(
    async () => {
      const results = await Promise.all(
        workspace.projects.map(async (p) => {
          const r = await api.projectContent.listDocuments({ projectId: p.id, query, scope: 'content', category, module, limit: 200 });
          return { projectId: p.id, res: r };
        }),
      );
      const failed = results.find((x) => !x.res.ok);
      if (failed && !failed.res.ok) return failed.res;
      return success(
        mergeWorkspaceItems<ProjectDocumentSummary>(
          results.map((x) => ({ projectId: x.projectId, entries: x.res.ok ? x.res.value.items : [] })),
        ),
      );
    },
    [(l) => api.projectContent.subscribe(l)],
    [projectIdsKey, query, category, module],
  );

  const visibleDocs = useMemo(
    () => filterBySubproject(docsState.data ?? [], subprojectFilter),
    [docsState.data, subprojectFilter],
  );
  const activeDocId = visibleDocs.some((d) => d.item.id === selectedDocId)
    ? selectedDocId
    : visibleDocs[0]?.item.id;

  return (
    <main className="ws-page">
      <div className="ws-inner">
        <header className="ws-header">
          <div className="ws-header-main">
            <h1 className="page-title">{workspace.name} · 文档</h1>
            {isGroup && (
              <SubprojectFilterChips
                projects={workspace.projects}
                primaryProjectId={workspace.primaryProject.id}
                value={subprojectFilter}
                onChange={setSubprojectFilter}
              />
            )}
          </div>
          <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
            <Icon name="plus" size={14} />
            新建文档
          </button>
        </header>

        <div className="ws-split">
          <section className="card-soft ws-split-side" aria-labelledby="ws-doclist-title">
            <div className="card-head">
              <h2 id="ws-doclist-title" className="card-title">
                文档列表<span className="count num">{visibleDocs.length}</span>
              </h2>
            </div>
            <label className="search full">
              <Icon name="search" />
              <input
                className="input"
                aria-label="搜索文档"
                maxLength={200}
                placeholder="搜索标题或正文"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <DocumentFilters filters={filters} />
            {docsState.error && <LoadError message={errorText(docsState.error)} onRetry={docsState.reload} />}
            <ul className="plain-list">
              {visibleDocs.map(({ projectId, item: d }) => (
                <li key={d.id} className={`row compact${activeDocId === d.id ? ' selected' : ''}`}>
                  <button
                    type="button"
                    className="row-button"
                    onClick={() => setSelectedDocId(d.id)}
                  >
                    <Icon name="file" size={16} />
                    <span className="row-main">
                      <span className="ellipsis">{d.title}</span>
                      <span className="row-meta num">
                        {isGroup && (
                          <span className="badge ws-subproject-tag">
                            {projectNameById.get(projectId) ?? '项目'}
                          </span>
                        )}
                        <span>{documentCategoryLabels[d.category ?? 'general']}{d.module && ' · ' + d.module}</span>
                        <span>{updatedLabel(d, zone, today)}</span>
                      </span>
                      {d.snippet && <span className="caption muted ellipsis">{d.snippet}</span>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {docsState.data && visibleDocs.length === 0 && (
              <p className="empty-inline">{query || category || module ? '没有匹配的文档' : '还没有文档，点击右上角新建'}</p>
            )}
          </section>

          <div className="ws-split-main">
            {activeDocId ? (
              <DocumentView key={activeDocId} id={activeDocId} onDeleted={() => setSelectedDocId(undefined)} zone={zone} />
            ) : (
              <div className="empty card">
                <Icon name="file" size={40} />
                <p>选一篇文档查看，或者新建一篇共用技术文档</p>
              </div>
            )}
          </div>
        </div>

        {creating && (
          <CreateWorkspaceDocDialog
            workspace={workspace} category={category} module={module}
            defaultProjectId={subprojectFilter ?? workspace.primaryProject.id}
            onClose={() => setCreating(false)}
            onCreated={(docId) => setSelectedDocId(docId)}
          />
        )}
      </div>
    </main>
  );
}

function CreateWorkspaceDocDialog({
  workspace,
  defaultProjectId, category, module,
  onClose,
  onCreated,
}: {
  workspace: ResolvedWorkspace;
  defaultProjectId: string;
  category?: DocumentCategory;
  module?: string;
  onClose: () => void;
  onCreated: (docId: string) => void;
}) {
  const [title, setTitle] = useState('');
  const [projectId, setProjectId] = useState(defaultProjectId);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function submit() {
    if (saving) return;
    if (!title.trim()) {
      setError('请输入文档标题。');
      return;
    }
    setSaving(true);
    const r = await api.projectContent.createDocument({
      id: newProjectDocumentId(),
      projectId,
      title: title.trim(), category, module,
    });
    setSaving(false);
    if (!r.ok) {
      setError(errorText(r.error));
      return;
    }
    onCreated(r.value.id);
    onClose();
  }

  return (
    <Dialog
      title="新建文档"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-ghost" data-close onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void submit()}>
            {saving && <Spinner />}创建文档
          </button>
        </>
      }
    >
      <form
        className="field"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label className="field-label" htmlFor="ws-doc-title">
          文档标题
        </label>
        <input
          id="ws-doc-title"
          className="input full"
          maxLength={200}
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            setError('');
          }}
          placeholder="例如：前后端接口鉴权约定"
        />
      </form>
      <SubprojectTargetSelect
        projects={workspace.projects}
        primaryProjectId={workspace.primaryProject.id}
        value={projectId}
        label="归属项目"
        onChange={setProjectId}
      />
      {error && <Notice tone="error">{error}</Notice>}
    </Dialog>
  );
}
