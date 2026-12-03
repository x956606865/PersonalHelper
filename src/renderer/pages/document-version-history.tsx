import { useEffect, useState } from 'react';
import { documentCategoryLabels, type DocumentVersion, type DocumentVersionSummary, type ProjectDocument } from '../../contracts/project-content';
import { api, errorText } from '../lib/bridge';
import { Dialog, Notice, Spinner } from '../components/ui';
import { VersionDiff } from '../components/version-diff';
import './document-version-history.css';

const sources = { workbench: '工作台', mcp: '项目 MCP', legacy: '升级时保留' };
function snapshotText(d: ProjectDocument | DocumentVersion) {
  return [d.title, '分类 · ' + documentCategoryLabels[d.category ?? 'general'], '模块 · ' + (d.module || '未指定'),
    ...d.attachments.map(a => '附件 · ' + a.originalName + ' (' + a.id + ')'), '', d.markdown].join('\n');
}

export function DocumentVersionHistory({ base, zone, onClose, onRefresh, onRestored }: {
  base: ProjectDocument; zone: string; onClose: () => void; onRefresh: (d: ProjectDocument) => void; onRestored: () => void;
}) {
  const { id, projectId } = base;
  const [items, setItems] = useState<DocumentVersionSummary[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [selected, setSelected] = useState<number>();
  const [detail, setDetail] = useState<DocumentVersion>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let live = true;
    void api.projectContent.listDocumentVersions({ id, projectId }).then(r => {
      if (!live) return;
      if (!r.ok) { setError(errorText(r.error)); return; }
      setItems(r.value.items); setNext(r.value.nextBefore); setSelected(r.value.items.find(v => v.revision < base.revision)?.revision ?? base.revision);
    });
    return () => { live = false; };
  }, [id, projectId, base.revision, refresh]);
  useEffect(() => {
    if (!selected) return;
    let live = true;
    void api.projectContent.getDocumentVersion({ id, projectId, revision: selected }).then(r => {
      if (!live) return;
      if (r.ok) setDetail(r.value); else setError(errorText(r.error));
    });
    return () => { live = false; };
  }, [id, projectId, selected, refresh]);
  async function loadMore() {
    if (next === null) return;
    setBusy(true);
    const r = await api.projectContent.listDocumentVersions({ id, projectId, beforeRevision: next });
    setBusy(false);
    if (!r.ok) { setError(errorText(r.error)); return; }
    setItems(list => [...list, ...r.value.items]); setNext(r.value.nextBefore);
  }
  async function reload() {
    setBusy(true);
    const r = await api.projectContent.getDocument({ id, projectId }); setBusy(false);
    if (!r.ok) { setError(errorText(r.error)); return; }
    setError(''); setDetail(undefined); setRefresh(n => n + 1); onRefresh(r.value);
  }
  async function restore() {
    if (!detail || detail.revision !== selected || busy) return;
    setBusy(true);
    const r = await api.projectContent.restoreDocumentVersion({ id, projectId, revision: detail.revision, expectedRevision: base.revision });
    setBusy(false); if (!r.ok) { setError(errorText(r.error)); return; }
    onRestored();
  }
  const active = detail?.revision === selected ? detail : undefined;
  const time = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'medium', timeZone: zone });
  return <Dialog wide title="文档版本历史" description={base.title} onClose={onClose} footer={<>
    <button className="btn btn-ghost" type="button" data-close onClick={onClose}>关闭</button>
    <button className="btn btn-primary" type="button" disabled={Boolean(error) || !active || active.revision === base.revision || busy}
      onClick={() => void restore()}>恢复为新版本</button></>}>
    <div className="document-version-history">
      <div className="document-version-choices">
        <label>历史版本<select className="input" aria-label="历史版本" value={selected ?? ''} disabled={!items.length || busy}
          onChange={e => setSelected(Number(e.target.value))}>
          {items.map(v => <option key={v.revision} value={v.revision}>v{v.revision} · {sources[v.source]} · {time.format(new Date(v.updatedAt))}
            {v.restoredFrom ? ' · 恢复自 v' + v.restoredFrom : ''}</option>)}
        </select></label>
        {next !== null && <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void loadMore()}>加载更早版本</button>}
      </div>
      {error && <Notice tone="error" actions={<button className="btn btn-secondary btn-sm" type="button" disabled={busy} onClick={() => void reload()}>刷新版本</button>}>{error}</Notice>}
      {active ? <><p className="caption muted">当前 v{base.revision} → 所选 v{active.revision}</p>
        <VersionDiff before={snapshotText(base)} after={snapshotText(active)} filename="文档.md" /></> : !error && <Spinner />}
    </div>
  </Dialog>;
}
