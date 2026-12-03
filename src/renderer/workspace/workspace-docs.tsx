import { useMemo, useState } from 'react';
import { newProjectDocumentId, type DocumentCategory } from '../../contracts/project-content';
import type { ProjectDocumentSummary } from '../../contracts/project-content';
import { success } from '../../contracts/result';
import { filterBySubproject, mergeWorkspaceItems } from '../../core/project-workspace';
import type { ResolvedWorkspace } from '../../core/project-workspace';
import { DocumentActions, DocumentSearch, useDocumentFilters } from '../components/project-knowledge-docs';
import { Icon } from '../components/icon';
import { Dialog, LoadError, Notice, Spinner } from '../components/ui';
import { api, errorText } from '../lib/bridge';
import { useLive } from '../lib/live';
import { DocumentTree, listDirectoryDocuments } from '../components/document-tree';
import { ProjectDocumentImport } from '../pages/project-document-import';
import { DocumentView } from '../pages/projects';
import { SubprojectFilterChips, SubprojectTargetSelect } from './workspace-subproject-bar';

export function WorkspaceDocs({
  workspace,
  zone,
}: {
  workspace: ResolvedWorkspace;
  zone: string;
}) {

  const [query, setQuery] = useState('');
  const filters = useDocumentFilters();
  const category = filters.category || undefined, module = filters.module.trim() || undefined;
  const [subprojectFilter, setSubprojectFilter] = useState<string | null>(null);
  const [selectedDocId, setSelectedDocId] = useState<string>();
  const [creating, setCreating] = useState(false);

  const [choosingImportProject, setChoosingImportProject] = useState(false);
  const [importProjectId, setImportProjectId] = useState<string>();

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
          const r = await listDirectoryDocuments(p.id,query,category,module);
          return { projectId: p.id, res: r };
        }),
      );
      const failed = results.find((x) => !x.res.ok);
      if (failed && !failed.res.ok) return failed.res;
      return success(
        mergeWorkspaceItems<ProjectDocumentSummary>(
          results.map((x) => ({ projectId: x.projectId, entries: x.res.ok ? x.res.value : [] })),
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
  const documents=useMemo(()=>visibleDocs.map(d=>d.item),[visibleDocs]);
  const activeDocId = visibleDocs.some((d) => d.item.id === selectedDocId)
    ? selectedDocId
    : visibleDocs[0]?.item.id;

  const importProject = workspace.projects.find(project => project.id === importProjectId);
  function openImport() {
    if (isGroup && !subprojectFilter) setChoosingImportProject(true);
    else setImportProjectId(subprojectFilter ?? workspace.primaryProject.id);
  }

  return (
    <main className="ws-page doc-page" aria-label={workspace.name + ' · 文档'}>
      <div className="ws-inner">
        <div className="ws-split doc-split">
          <section className="ws-split-side doc-sidebar" aria-label="文档目录">
            <DocumentSearch query={query} setQuery={setQuery} filters={filters}/>
            {isGroup && <SubprojectFilterChips projects={workspace.projects} primaryProjectId={workspace.primaryProject.id}
              value={subprojectFilter} onChange={setSubprojectFilter}/>}
            {docsState.error && <LoadError message={errorText(docsState.error)} onRetry={docsState.reload} />}
            <DocumentTree docs={documents} projects={isGroup && !subprojectFilter ? projectNameById : undefined}
              selected={activeDocId} onSelect={setSelectedDocId} searching={Boolean(query || category || module)}/>
            {docsState.data && visibleDocs.length === 0 && (
              <p className="empty-inline">{query || category || module ? '没有匹配的文档' : '还没有文档'}</p>
            )}
            <DocumentActions onCreate={()=>setCreating(true)} onImport={api.projectAgent ? openImport : undefined}/>
          </section>

          <div className="ws-split-main doc-scroll" key={activeDocId}>
            {activeDocId ? (
              <DocumentView key={activeDocId} id={activeDocId} onDeleted={() => setSelectedDocId(undefined)} zone={zone} />
            ) : (
              <div className="empty">
                <Icon name="file" size={40} />
                <p>选一篇文档查看，或者新建一篇共用技术文档</p>
              </div>
            )}
          </div>
        </div>

        {choosingImportProject && <Dialog title="选择导入项目" closeLabel="取消" onClose={() => setChoosingImportProject(false)}>
          <div className="ws-import-projects">
            {workspace.projects.map(project => <button type="button" className="btn btn-secondary" key={project.id}
              onClick={() => { setChoosingImportProject(false); setImportProjectId(project.id); }}>
              <Icon name="folder" size={14} />{project.name}
            </button>)}
          </div>
        </Dialog>}
        {importProject && api.projectAgent && <ProjectDocumentImport key={importProject.id}
          projectId={importProject.id} projectName={importProject.name} client={api.projectAgent}
          onClose={() => setImportProjectId(undefined)} onImported={docsState.reload} />}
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
