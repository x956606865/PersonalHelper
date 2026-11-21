import { useEffect, useRef, useState } from 'react';
import type { WallPanel } from '../../contracts/pinboard';
import type { Navigate } from '../app';
import { Icon } from '../components/icon';
import { Dialog, Notice } from '../components/ui';
import { CardContent, cardKinds } from '../dashboard/cards';
import { WallTodayTasks } from './pinboard-tasks';
import { PortsField, ProjectField } from './dashboard';

const types = ['today-tasks', 'project-git', 'ports'] as const;

export function WallPanelDialog({ initial, onSave, onClose }: {
  initial?: WallPanel; onSave: (panel: WallPanel) => Promise<void>; onClose: () => void;
}) {
  const [type, setType] = useState<WallPanel['type']>(initial?.type ?? 'today-tasks');
  const [ports, setPorts] = useState(initial?.type === 'ports' ? initial.ports : undefined);
  const [project, setProject] = useState(initial?.type === 'project-git' ? initial.projectId : undefined);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const panel: WallPanel | undefined = type === 'ports' ? ports && { type, ports }
    : type === 'project-git' ? project ? { type, projectId: project } : undefined : { type };
  async function submit() {
    if (!panel || saving) return;
    setSaving(true);
    try { await onSave(panel); onClose(); }
    catch { setFailed(true); setSaving(false); }
  }
  return <Dialog title={initial ? '面板设置' : '添加面板'} onClose={onClose} footer={<>
    <button className="btn btn-secondary" onClick={onClose}>取消</button>
    <button className="btn btn-primary" disabled={!panel || saving} onClick={submit}>{initial ? '保存' : '钉上'}</button>
  </>}>
    {!initial && <div className="dash-kinds" role="radiogroup" aria-label="面板类型">
      {types.map(t => <button type="button" key={t} className="dash-kind" role="radio" aria-checked={type === t} onClick={() => setType(t)}>
        <Icon name={cardKinds[t].icon} />{cardKinds[t].label}
      </button>)}
    </div>}
    {type === 'project-git' && <ProjectField value={project} onChange={setProject} />}
    {type === 'ports' && <PortsField ports={ports} onChange={setPorts} />}
    {failed && <Notice tone="error">面板保存失败，请重试。</Notice>}
  </Dialog>;
}

export function WallPanelContent({ id, panel, navigate, onEdit, onRemove }: {
  id: number; panel: WallPanel; navigate: Navigate; onEdit: () => void; onRemove: () => void;
}) {
  const element = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(!!entry?.isIntersecting));
    observer.observe(element.current!);
    return () => observer.disconnect();
  }, []);
  const tools = <>
    {panel.type !== 'today-tasks' && <button className="btn btn-xs btn-icon btn-ghost" title="面板设置" aria-label="面板设置" onClick={onEdit}><Icon name="settings" size={14} /></button>}
    <button className="btn btn-xs btn-icon btn-ghost" title="移除面板" aria-label="移除面板" onClick={onRemove}><Icon name="trash" size={14} /></button>
  </>;
  return <div className="wall-panel-content" data-panel-type={panel.type} ref={element} onDragStart={e => e.preventDefault()}>
    {panel.type === 'today-tasks' ? <WallTodayTasks panelId={id} typography={panel.typography} tools={tools} navigate={navigate} /> :
      <CardContent card={{ ...panel, id: String(id), size: 'm', interactive: false }} navigate={navigate} visible={visible} tools={tools} />}
  </div>;
}
