import { useState } from 'react';
import type { ProjectAgentConnection, ProjectAgentDirectory } from '../../contracts/project-agent';

export function ProjectAgentCredentialScope({directory, selectedIds}:{
  directory:ProjectAgentDirectory; selectedIds?:string[];
}) {
  const [selectedCredential,setSelectedCredential] = useState<string>();
  const {credentials,running,otherConnections} = directory.databaseAccess;
  const credential = credentials.find(c => c.id === (selectedCredential ?? credentials[0]?.id));
  const intended = new Set(selectedIds ?? directory.connections.map(c => c.id));
  const available = new Set(credential?.connectionIds ?? []);
  const missing = selectedIds ? directory.connections.filter(c => intended.has(c.id) && !available.has(c.id)) : [];
  const extra = [...directory.connections, ...otherConnections].filter(c => available.has(c.id) && !intended.has(c.id));
  const matched = directory.connections.filter(c => intended.has(c.id) && available.has(c.id));
  const labels = (rows:ProjectAgentConnection[]) => rows.map(c => {
    const where = otherConnections.some(o => o.id === c.id) ? '本项目外 · ' : '';
    return where + c.name + '（' + c.database + '）';
  }).join('、');
  return <section className="project-agent-credential" aria-label="数据库凭据范围">
    <div className="project-agent-credential-picker">
      {running ? <label className="field-label" htmlFor="agent-credential">核对数据库客户端凭据</label> : <span className="field-label">数据库凭据范围</span>}
      {running && <select className="select" id="agent-credential" value={credential?.id ?? ''}
        onChange={event => setSelectedCredential(event.target.value)}>
        {!credential && <option value="">选择可用凭据</option>}
        {credentials.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>}
    </div>
    {!running ? <span className="muted">数据库 MCP 未启用，当前无法核对可申请范围。</span>
      : !credential ? <span className="muted">请选择 AI 客户端使用的凭据。</span>
      : <div aria-live="polite" className="project-agent-credential-result">
          <span>匹配 {matched.length} 个连接{available.size === 0 ? ' · 凭据当前无可申请连接' : ''}</span>
          {missing.length > 0 && <span><strong>已勾选但不可申请</strong>　{labels(missing)}</span>}
          {extra.length > 0 && <span><strong>凭据还可申请</strong>　{labels(extra)}</span>}
          {!missing.length && !extra.length && matched.length > 0 && <span>规则与可申请范围一致</span>}
        </div>}
  </section>;
}
