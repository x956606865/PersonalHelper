import { useEffect, useState } from 'react';
import type { HttpFolder } from '../../contracts/http-client';
import { apiFolderPath } from '../../contracts/project-knowledge-apis';
import type { ProjectApiShare } from '../../contracts/project-groups';
import { Notice, Spinner } from '../components/ui';
import { Icon } from '../components/icon';

interface Member { id: string; name: string }
type FolderChoice = { id: string; path: string };
function choices(folders: HttpFolder[]): FolderChoice[] {
  const byId = new Map(folders.map(folder => [folder.id, folder]));
  return folders.map(({id}) => ({id, path:apiFolderPath(id, byId).join(' / ')}))
    .sort((a, b) => a.path.localeCompare(b.path));
}

function FolderPicker({ source, selected, onChange }: {
  source: string; selected: string[]; onChange: (ids: string[]) => void;
}) {
  const [items, setItems] = useState<FolderChoice[]>();
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    const bridge = window.reiPanel;
    const client = bridge.mode === 'tasks' ? bridge.httpForProject?.(source) : undefined;
    setItems(undefined); setError('');
    if (!client) { setError('无法读取该项目的接口目录。'); return; }
    client.listFolders().then(folders => { if (active) setItems(choices(folders)); },
      () => { if (active) setError('无法读取该项目的接口目录。'); });
    return () => { active = false; };
  }, [source, refresh]);
  if (error) return <Notice tone="error" actions={<button type="button" className="btn btn-sm btn-secondary"
    onClick={() => setRefresh(n => n + 1)}>重试</button>}>{error}</Notice>;
  if (!items) return <span className="caption muted"><Spinner/> 正在读取接口目录…</span>;
  const rows = [...items, ...selected.filter(id => !items.some(folder => folder.id === id))
    .map(id => ({id, path:'已删除的目录 · ' + id.slice(0, 8)}))];
  return <div className="ws-share-folders" role="group" aria-label="可读接口目录">
    {rows.length === 0 && <span className="caption muted">来源项目暂无接口目录。</span>}
    {rows.map(({id, path}) => <label key={id}><input type="checkbox" checked={selected.includes(id)}
      onChange={e => onChange(e.target.checked ? [...selected, id] : selected.filter(other => other !== id))}/>
      <span>{path}</span></label>)}
  </div>;
}

export function ProjectApiShares({members, shares, onChange}: {
  members: Member[]; shares: ProjectApiShare[]; onChange: (shares: ProjectApiShare[]) => void;
}) {
  const available = members.flatMap(source => members.filter(consumer => consumer.id !== source.id &&
    !shares.some(s => s.sourceProjectId === source.id && s.consumerProjectId === consumer.id))
    .map(consumer => ({sourceProjectId:source.id, consumerProjectId:consumer.id, folderIds:null})))[0];
  function replace(index: number, row: ProjectApiShare) {
    onChange(shares.map((previous, i) => i === index ? row : previous));
  }
  return <div className="ws-share-settings">
    <div className="ws-share-head">
      <button type="button" className="btn btn-secondary btn-sm" disabled={!available}
        onClick={() => available && onChange([...shares, available])}><Icon name="plus" size={14}/>添加共享</button>
    </div>
    {members.length < 2 && <span className="caption muted">请先在「成员与模块」中选择至少两个项目。</span>}
    {members.length >= 2 && !shares.length && <span className="empty-inline">还没有共享接口</span>}
    {shares.map((share, index) => <fieldset className="ws-share-rule" key={index} aria-label={'接口共享 ' + (index + 1)}>
      <div className="ws-share-fields">
        <label className="field">来源项目<select className="select" value={share.sourceProjectId}
          onChange={e => replace(index, {sourceProjectId:e.target.value,
            consumerProjectId:e.target.value === share.consumerProjectId ? share.sourceProjectId : share.consumerProjectId,
            folderIds:share.folderIds === null ? null : []})}>
          {members.map(member => <option value={member.id} key={member.id}>{member.name}</option>)}
        </select></label>
        <label className="field">只读使用方<select className="select" value={share.consumerProjectId}
          onChange={e => replace(index, {...share, consumerProjectId:e.target.value})}>
          {members.filter(member => member.id !== share.sourceProjectId).map(member =>
            <option value={member.id} key={member.id}>{member.name}</option>)}
        </select></label>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => onChange(shares.filter((_, i) => i !== index))}>移除共享</button>
      </div>
      <label className="field ws-share-scope">可读范围<select className="select" value={share.folderIds === null ? 'all' : 'folders'}
        onChange={e => replace(index, {...share, folderIds:e.target.value === 'all' ? null : []})}>
        <option value="all">全部接口</option><option value="folders">指定目录及其子目录</option>
      </select></label>
      {share.folderIds !== null && <FolderPicker key={share.sourceProjectId} source={share.sourceProjectId} selected={share.folderIds}
        onChange={folderIds => replace(index,{...share,folderIds})}/>}
    </fieldset>)}
  </div>;
}
