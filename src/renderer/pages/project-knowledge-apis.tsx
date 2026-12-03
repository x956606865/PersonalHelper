import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ApiDefinition } from '../../contracts/project-knowledge-apis';
import { documentCategoryLabels, type ProjectDocument } from '../../contracts/project-content';
import { Dialog } from '../components/ui';
import { RichMarkdownView } from '../components/rich-markdown-view';
import { Icon } from '../components/icon';
import { api, errorText } from '../lib/bridge';
import { HttpDefinitionHistory } from './http-definition-history';
import './project-knowledge-apis.css';

export function ApiKnowledgeDialog({ projectId, definition, onClose }: {
  projectId: string; definition: ApiDefinition; onClose: () => void;
}) {
  const [history, setHistory] = useState(false);
  const [documents, setDocuments] = useState<ProjectDocument[]>([]);
  const [openDocument, setOpenDocument] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const idsKey = definition.documentIds.join(',');
  useEffect(() => {
    const ids = idsKey ? idsKey.split(',') : [];
    let generation = 0;
    const load = async () => {
      const current = ++generation;
      try {
        const results = await Promise.all(ids.map(id => api.projectContent.getDocument({ id, projectId })));
        if (current !== generation) return;
        const failed = results.find(result => !result.ok && result.error.code !== 'DOCUMENT_NOT_FOUND');
        setError(failed && !failed.ok ? errorText(failed.error) : '');
        setDocuments(results.flatMap(result => result.ok ? [result.value] : []).sort((a,b) => b.updatedAt.localeCompare(a.updatedAt)));
      } catch (cause) {
        if (current === generation) setError(cause instanceof Error ? cause.message : '无法读取关联资料。');
      } finally {
        if (current === generation) setLoading(false);
      }
    };
    setLoading(true);
    void load();
    const stop = api.projectContent.subscribe(event => { if (event.projectId === projectId && ids.includes(event.documentId)) void load(); });
    return () => { generation++; stop(); };
  }, [projectId, idsKey]);
  const doc = documents.find(item => item.id === openDocument);
  const previewImage = useCallback(async (attachmentId: string) => {
    if (!openDocument) return;
    const result = await api.projectContent.getPreview({ owner:{kind:'document',id:openDocument,projectId},attachmentId });
    return result.ok ? result.value.url : undefined;
  }, [openDocument,projectId]);
  if (history) return <HttpDefinitionHistory projectId={projectId} id={definition.id} onClose={()=>setHistory(false)}/>;
  return <Dialog wide title={doc?.title ?? '接口知识'} closeLabel="关闭" onClose={onClose}>
    <div className="api-knowledge">
      {doc ? <>
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => setOpenDocument(undefined)}>返回接口知识</button>
        <RichMarkdownView markdown={doc.markdown} onOpenLink={url => void api.projectContent.openLink({url})}
          onOpenAttachment={attachmentId => void api.projectContent.revealAttachment({owner:{kind:'document',id:doc.id,projectId},attachmentId})} previewImage={previewImage}/>
      </> : <>
        <header>{definition.folderPath.length > 0 && <div className="caption muted">{definition.folderPath.join(' / ')}</div>}
          <div className="api-knowledge-heading"><h3>{definition.name}</h3><button className="btn btn-secondary btn-sm" onClick={()=>setHistory(true)}>版本历史</button></div><code>{definition.method} {definition.path}</code>
        </header>
        <section><h4>用途</h4><p>{definition.purpose || '尚未填写用途'}</p></section>
        {definition.constraints.length > 0 && <section><h4>使用约束</h4><ul>{definition.constraints.map((value,i) => <li key={i}>{value}</li>)}</ul></section>}
        {definition.examples.length > 0 && <section><h4>示例</h4>{definition.examples.map((value,i) => <pre key={i}>{value}</pre>)}</section>}
        <section><h4>关联文档</h4>{error && <p role="alert">{error}</p>}
          {!documents.length && <p className="muted">{loading ? '正在加载…' : '暂无关联文档'}</p>}
          {documents.map(item => <button type="button" className="api-knowledge-link" key={item.id} onClick={() => setOpenDocument(item.id)}>
            <Icon name="file" size={14}/><span>{item.title}</span><small>{documentCategoryLabels[item.category ?? 'general']}</small>
          </button>)}
        </section>
      </>}
    </div>
  </Dialog>;
}

export function DocumentLinkedApis({ projectId, documentId }: { projectId: string; documentId: string }) {
  const client = useMemo(() => api.httpForProject?.(projectId), [projectId]);
  const [definitions, setDefinitions] = useState<ApiDefinition[]>([]);
  const [opened, setOpened] = useState<string>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!client) return;
    let generation = 0;
    const load = async () => {
      const current = ++generation;
      try {
        const value = await client.linkedApis(documentId);
        if (generation === current) { setDefinitions(value); setError(''); }
      } catch (cause) { if (generation === current) setError(cause instanceof Error ? cause.message : '无法读取关联资料。'); }
    };
    setDefinitions([]);
    void load();
    const stop = client.onKnowledgeChanged(load);
    return () => { generation++; stop(); };
  }, [client, documentId]);
  const definition = definitions.find(item => item.id === opened);
  if (!definitions.length && !error) return null;
  return <section className="api-knowledge-related"><h4>关联接口</h4>
    {error && <p role="alert">{error}</p>}
    {definitions.map(item => <button type="button" className="api-knowledge-link" key={item.id} onClick={() => setOpened(item.id)}>
      <code>{item.method} {item.path}</code><span>{item.name}</span>
    </button>)}
    {definition && <ApiKnowledgeDialog projectId={projectId} definition={definition} onClose={() => setOpened(undefined)}/>}
  </section>;
}
