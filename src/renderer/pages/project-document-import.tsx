import { useEffect, useRef, useState } from 'react';
import type { ProjectAgentClient } from '../../contracts/project-agent';
import type { KnowledgeImportRow, KnowledgeImportResult } from '../../contracts/project-knowledge-import';
import { documentCategoryLabels } from '../../contracts/project-content';
import { Dialog, Notice, Spinner } from '../components/ui';
import { Icon } from '../components/icon';
import './project-document-import.css';

const statusLabels: Record<KnowledgeImportRow['status'], string> = {
  new: '新增', update: '可更新', unchanged: '已同步', conflict: '有冲突', unavailable: '无法导入',
};
const canImport = (row: KnowledgeImportRow) => row.status === 'new' || row.status === 'update';
const errorText = (reason: unknown) => reason instanceof Error
  ? reason.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : String(reason);

export function ProjectDocumentImport({ projectId, projectName, client, onClose, onImported }: {
  projectId: string; projectName?: string; client: ProjectAgentClient; onClose: () => void; onImported: () => void;
}) {
  const [scan, setScan] = useState(0);
  const [rows, setRows] = useState<KnowledgeImportRow[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [operation, setOperation] = useState<'scan' | 'ai' | 'import' | undefined>('scan');
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(60);
  const [result, setResult] = useState<KnowledgeImportResult>();
  const [classified, setClassified] = useState(0);
  const classification = useRef<AbortController | null>(null);
  useEffect(() => () => classification.current?.abort(), []);
  useEffect(() => {
    let live = true;
    setOperation('scan'); setError(''); setResult(undefined); setRows([]); setSelected(new Set()); setLimit(60);
    client.previewImport(projectId).then(preview => {
      if (!live) return;
      setRows(preview.rows); setSelected(new Set(preview.rows.filter(canImport).map(row => row.path)));
    }).catch(reason => { if (live) setError(errorText(reason)); })
      .finally(() => { if (live) setOperation(undefined); });
    return () => { live = false; };
  }, [client, projectId, scan]);

  const term = query.trim().toLowerCase();
  const visible = rows.filter(row => !term || (row.path + ' ' + row.title).toLowerCase().includes(term));
  const filteredCandidates = visible.filter(canImport);
  const allChecked = filteredCandidates.length > 0 && filteredCandidates.every(row => selected.has(row.path));
  const busy = Boolean(operation);
  function toggle(paths: string[], checked: boolean) {
    setSelected(previous => {
      const next = new Set(previous);
      for (const path of paths) { if (checked) next.add(path); else next.delete(path); }
      return next;
    });
  }

  async function classify() {
    setOperation('ai'); setError(''); setClassified(0);
    const controller = new AbortController();
    classification.current = controller;
    try {
      const input = rows.filter(row => selected.has(row.path)).map(({ path, title }) => ({ path, title }));
      for (let offset = 0; offset < input.length && !controller.signal.aborted; offset += 8) {
        const suggestions = await client.suggestImport(projectId, input.slice(offset, offset + 8));
        if (controller.signal.aborted) return;
        const byPath = new Map(suggestions.map(item => [item.path, item]));
        setRows(previous => previous.map(row => {
          const suggestion = byPath.get(row.path);
          return suggestion ? { ...row, category: suggestion.category, module: suggestion.module } : row;
        }));
        setClassified(offset + suggestions.length);
      }
    } catch (reason) { if (!controller.signal.aborted) setError(errorText(reason)); }
    finally { if (!controller.signal.aborted) setOperation(undefined); }
  }
  async function apply() {
    setOperation('import'); setError('');
    try {
      const entries = rows.filter(row => selected.has(row.path)).map(({ path, token, category, module }) => ({ path, token, category, module }));
      const receipt = await client.applyImport(projectId, entries);
      setResult(receipt); onImported();
    } catch (reason) { setError(errorText(reason)); }
    finally { setOperation(undefined); }
  }
  const close = () => {
    if (operation === 'import') return;
    classification.current?.abort();
    onClose();
  };
  return <Dialog wide title={projectName ? `导入仓库文档 · ${projectName}` : '导入仓库文档'} description="从项目目录的 ai-wiki、aiwiki、doc 和 docs 导入 Markdown，保留原文件。" onClose={close}
    footer={<>
      {result && <button className="btn btn-secondary" type="button" onClick={() => setScan(scan + 1)}>重新扫描</button>}
      <button className={result ? 'btn btn-primary' : 'btn btn-secondary'} data-close type="button"
        disabled={operation === 'import'} onClick={close}>{result ? '完成' : '关闭'}</button>
      {!result && <button className="btn btn-primary" type="button" disabled={busy || !selected.size}
        onClick={() => void apply()}>{operation === 'import' ? <><Spinner />导入中</> : '导入所选' + (selected.size ? '（' + selected.size + '）' : '')}</button>}
    </>}>
    <div className="knowledge-import">
      {error && <Notice tone="error" actions={!rows.length && <button className="btn btn-sm btn-secondary" type="button" onClick={() => setScan(scan + 1)}>重新扫描</button>}>{error}</Notice>}
      {operation === 'scan' && <p className="field-row muted" role="status"><Spinner />正在扫描项目目录…</p>}
      {result ? <div className="knowledge-import-receipt" role="status">
        <strong>新增 {result.created} 篇 · 更新 {result.updated} 篇 · 跳过 {result.skipped} 篇</strong>
        {result.errors.length > 0 && <><p>以下 {result.errors.length} 个文件未能导入</p>
          <ul>{result.errors.map(item => <li key={item.path}><code>{item.path}</code><span>{item.message}</span></li>)}</ul></>}
      </div> : rows.length > 0 ? <>
        <div className="knowledge-import-tools">
          <label className="search"><Icon name="search" /><input className="input" aria-label="筛选仓库文档" placeholder="搜索标题或文件路径"
            value={query} onChange={event => { setQuery(event.target.value); setLimit(60); }} /></label>
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy || !selected.size} onClick={() => void classify()}
            aria-describedby="import-ai-input">{operation === 'ai' ? <Spinner /> : <Icon name="sparkles" size={14} />}AI 整理分类</button>
        </div>
        <p id="import-ai-input" className="caption muted" role="status">{operation === 'ai'
          ? 'AI 已整理 ' + classified + ' / ' + selected.size + ' 篇，关闭后停止后续批次。'
          : 'AI 整理会将所选文件的标题和相对路径发送给已配置的模型。'}</p>
        <div className="knowledge-import-list-head">
          <label><input type="checkbox" aria-label="全选可导入文档" checked={allChecked} ref={el => {
            if (el) el.indeterminate = !allChecked && filteredCandidates.some(row => selected.has(row.path));
          }} disabled={busy || !filteredCandidates.length} onChange={event => toggle(filteredCandidates.map(row => row.path), event.target.checked)} />
            {term ? '选择筛选结果' : '全选可导入文档'}</label>
          <span className="caption muted">已选 {selected.size} / {rows.length}</span>
        </div>
        <ul className="knowledge-import-list" aria-label="仓库文档预览">
          {visible.slice(0, limit).map(row => <li key={row.path}>
            <label className={'knowledge-import-row' + (selected.has(row.path) ? ' selected' : '')}>
              <input type="checkbox" aria-label={row.path} disabled={busy || !canImport(row)} checked={selected.has(row.path)}
                onChange={event => toggle([row.path], event.target.checked)} />
              <span className="knowledge-import-file"><strong>{row.title}</strong><small>{row.path}</small>
                {row.reason && <small>{row.reason}</small>}</span>
              <span className="knowledge-import-meta">{documentCategoryLabels[row.category]}{row.module && ' · ' + row.module}</span>
              <span className={'badge' + (row.status === 'conflict' || row.status === 'unavailable' ? ' badge-warning' : ' badge-outline')}>{statusLabels[row.status]}</span>
            </label>
          </li>)}
          {visible.length > limit && <li><button type="button" className="btn btn-sm btn-ghost" onClick={() => setLimit(limit + 60)}>显示更多文件</button></li>}
          {!visible.length && <li className="empty-inline">没有匹配的文件</li>}
        </ul>
      </> : !operation && !error && <p className="empty-inline">项目资料目录中没有找到 Markdown 文件。</p>}
    </div>
  </Dialog>;
}
