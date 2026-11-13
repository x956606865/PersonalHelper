import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { DASHBOARD_CARD_LIMIT } from '../../contracts/dashboard';
import type { DashboardCard, DashboardCardType, DashboardSize } from '../../contracts/dashboard';
import { newTaskId } from '../../contracts/result';
import { api, errorText } from '../lib/bridge';
import { useLive } from '../lib/live';
import { Icon } from '../components/icon';
import { Dialog, LoadError, Notice, Skeleton, useToast } from '../components/ui';
import { CardContent, cardKinds } from '../dashboard/cards';
import type { Navigate } from '../app';

const sizes: Array<[DashboardSize, string]> = [['s', '小'], ['m', '中'], ['l', '大']];

/** DASH-R1—R4: the user's own grid of cards; the layout is a local file, written whole on every change. */
export function DashboardPage({ navigate }: { navigate: Navigate }) {
  const stored = useLive(() => api.dashboard.getLayout(), [], []);
  const [cards, setCards] = useState<DashboardCard[]>();
  const [adding, setAdding] = useState(false);
  const [dragId, setDragId] = useState<string>();
  const [overId, setOverId] = useState<string>();
  const toast = useToast();
  useEffect(() => { if (stored.data) setCards(stored.data.cards); }, [stored.data]);

  const save = async (next: DashboardCard[]) => {
    setCards(next);
    const result = await api.dashboard.setLayout({ cards: next });
    if (!result.ok) { toast('error', errorText(result.error)); stored.reload(); }
  };
  const move = (index: number, by: -1 | 1) => {
    const next = [...cards!], [card] = next.splice(index, 1);
    next.splice(index + by, 0, card!);
    void save(next);
  };
  const full = (cards?.length ?? 0) >= DASHBOARD_CARD_LIMIT;
  // Dropping a card on another takes that card's place; the cards in between shift by one.
  const drop = (targetId: string) => {
    const from = cards!.findIndex((c) => c.id === dragId), to = cards!.findIndex((c) => c.id === targetId);
    setDragId(undefined); setOverId(undefined);
    if (from < 0 || to < 0 || from === to) return;
    const next = [...cards!], [card] = next.splice(from, 1);
    next.splice(to, 0, card!);
    void save(next);
  };

  return <div className="page">
    <div className="page-inner">
      <header className="page-head">
        <h1 className="page-title">看板</h1>
        <button type="button" className="btn btn-primary" disabled={!cards || full} title={full ? `最多 ${DASHBOARD_CARD_LIMIT} 张卡片` : undefined}
          onClick={() => setAdding(true)}><Icon name="plus" />添加卡片</button>
      </header>
      {stored.error && <LoadError message={errorText(stored.error)} onRetry={stored.reload} />}
      {!cards && !stored.error && <Skeleton rows={3} />}
      {cards && !cards.length && <div className="empty"><Icon name="grid" size={40} /><p>看板还是空的，添加几张卡片把常看的内容摆在一起</p></div>}
      {cards && cards.length > 0 && <div className="dash-grid">
        {cards.map((card, index) => <BoardCard key={card.id} card={card} navigate={navigate}
          state={dragId === card.id ? 'dragging' : overId === card.id && dragId ? 'target' : undefined}
          onDragStart={() => setDragId(card.id)} onDragEnd={() => { setDragId(undefined); setOverId(undefined); }}
          onDragOver={dragId && dragId !== card.id ? () => setOverId(card.id) : undefined} onDrop={() => drop(card.id)}
          tools={<>
            {/* The buttons draw the shape each size takes on the grid. */}
            <span className="dash-sizes" role="group" aria-label="卡片尺寸">
              {sizes.map(([size, label]) => <button key={size} type="button" className="btn btn-xs btn-icon btn-ghost subtle" aria-pressed={card.size === size} aria-label={label} title={label}
                onClick={() => void save(cards.map((c) => c.id === card.id ? { ...c, size } : c))}><span className={`dash-shape dash-shape-${size}`} /></button>)}
            </span>
            <button type="button" className="btn btn-xs btn-icon btn-ghost subtle" aria-pressed={!card.interactive} aria-label="只读" title={card.interactive ? '设为只读' : '恢复可操作'}
              onClick={() => void save(cards.map((c) => c.id === card.id ? { ...c, interactive: !c.interactive } : c))}><Icon name="lock" size={14} /></button>
            <button type="button" className="btn btn-xs btn-icon btn-ghost subtle" aria-label="往前移" title="往前移" disabled={index === 0} onClick={() => move(index, -1)}><Icon name="chevronLeft" size={14} /></button>
            <button type="button" className="btn btn-xs btn-icon btn-ghost subtle" aria-label="往后移" title="往后移" disabled={index === cards.length - 1} onClick={() => move(index, 1)}><Icon name="chevronRight" size={14} /></button>
            <button type="button" className="btn btn-xs btn-icon btn-ghost subtle" aria-label="删除卡片" title="删除卡片" onClick={() => void save(cards.filter((c) => c.id !== card.id))}><Icon name="x" size={14} /></button>
          </>} />)}
      </div>}
    </div>
    {adding && cards && <AddCardDialog onClose={() => setAdding(false)} onAdd={(card) => { setAdding(false); void save([...cards, card]); }} />}
  </div>;
}

/** One grid cell. The card is dragged by its header (DASH-R3) and reports whether it is on screen (DASH-R10). */
function BoardCard({ card, navigate, tools, state, onDragStart, onDragEnd, onDragOver, onDrop }: { card: DashboardCard; navigate: Navigate; tools: ReactNode;
  state?: 'dragging' | 'target'; onDragStart: () => void; onDragEnd: () => void; onDragOver?: () => void; onDrop: () => void }) {
  const ref = useRef<HTMLElement>(null);
  // Starts hidden so a card below the fold never asks for checks; the observer reports within a frame.
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry!.isIntersecting));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  return <article ref={ref} className={`dash-card dash-${card.size}${state ? ` ${state}` : ''}`}
    onDragStart={(e) => {
      // Only the header starts a drag, so text and rows inside the card behave normally.
      if (!(e.target as HTMLElement).closest('.dash-card-head')) { e.preventDefault(); return; }
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setDragImage(ref.current!, 24, 20);
      onDragStart();
    }}
    onDragEnd={onDragEnd}
    onDragOver={onDragOver && ((e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; onDragOver(); })}
    onDrop={(e) => { e.preventDefault(); onDrop(); }}>
    <CardContent card={card} navigate={navigate} tools={tools} visible={visible} />
  </article>;
}

function AddCardDialog({ onClose, onAdd }: { onClose: () => void; onAdd: (card: DashboardCard) => void }) {
  const [type, setType] = useState<DashboardCardType>('today-tasks');
  const [projectId, setProjectId] = useState('');
  const [docker, setDocker] = useState<{ kind: 'all' | 'compose' | 'names'; project: string; names: string[] }>({ kind: 'all', project: '', names: [] });
  const projects = useLive(() => api.projects.list({ status: 'active', category: null, limit: 200 }), [(l) => api.projects.subscribe(l)], []);
  const containers = useLive(() => api.docker.list(), [], []);
  const kind = cardKinds[type];
  const items = projects.data?.items ?? [];
  const chosen = items.some((p) => p.id === projectId) ? projectId : items[0]?.id;
  const listed = containers.data?.state === 'ready' ? containers.data.containers : [];
  const composeProjects = [...new Set(listed.flatMap((c) => c.composeProject ? [c.composeProject] : []))].sort();
  const composeProject = composeProjects.includes(docker.project) ? docker.project : composeProjects[0];
  const ready = type === 'docker' ? docker.kind === 'all' || (docker.kind === 'compose' ? !!composeProject : docker.names.length > 0)
    : !kind.needsProject || !!chosen;
  const submit = () => {
    const base = { id: newTaskId(), size: kind.initial, interactive: true };
    if (type === 'today-tasks') onAdd({ ...base, type });
    else if (type === 'docker') onAdd({ ...base, type, scope: docker.kind === 'all' ? { kind: 'all' }
      : docker.kind === 'compose' ? { kind: 'compose', project: composeProject! } : { kind: 'names', names: docker.names } });
    else if (chosen) onAdd({ ...base, type, projectId: chosen });
  };
  return <Dialog title="添加卡片" onClose={onClose} footer={<>
    <button type="button" className="btn btn-ghost" data-close onClick={onClose}>取消</button>
    <button type="button" className="btn btn-primary" disabled={!ready} onClick={submit}>添加</button>
  </>}>
    <div className="dash-kinds" role="radiogroup" aria-label="卡片类型">
      {(Object.keys(cardKinds) as DashboardCardType[]).map((t) => <button key={t} type="button" role="radio" aria-checked={type === t}
        className="dash-kind" onClick={() => setType(t)}><Icon name={cardKinds[t].icon} size={16} />{cardKinds[t].label}</button>)}
    </div>
    {kind.needsProject && (projects.error ? <Notice tone="error">{errorText(projects.error)}</Notice>
      : projects.data && !items.length ? <Notice tone="info">还没有进行中的项目。</Notice>
        : <div className="field"><label className="field-label" htmlFor="dash-project">项目</label>
          <select id="dash-project" className="select" value={chosen ?? ''} onChange={(e) => setProjectId(e.target.value)}>
            {items.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select></div>)}
    {type === 'docker' && <>
      <div className="field">
        <span className="field-label">显示哪些容器</span>
        <div className="segmented" role="group" aria-label="显示哪些容器">
          {([['all', '全部'], ['compose', 'compose 项目'], ['names', '手动选择']] as const).map(([k, label]) =>
            <button key={k} type="button" aria-pressed={docker.kind === k} onClick={() => setDocker((d) => ({ ...d, kind: k }))}>{label}</button>)}
        </div>
      </div>
      {containers.error && <Notice tone="error">{errorText(containers.error)}</Notice>}
      {containers.data?.state === 'not_installed' && <Notice tone="info">这台电脑上没有找到 docker 命令{docker.kind === 'all' ? '，卡片可以先加上。' : '。'}</Notice>}
      {containers.data?.state === 'unavailable' && <Notice tone="info">Docker 没有在运行{docker.kind === 'all' ? '，卡片可以先加上。' : '，启动后才能选择。'}</Notice>}
      {docker.kind === 'compose' && containers.data?.state === 'ready' && (composeProjects.length
        ? <select className="select" aria-label="compose 项目" value={composeProject} onChange={(e) => setDocker((d) => ({ ...d, project: e.target.value }))}>
          {composeProjects.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
        : <Notice tone="info">现在没有属于 compose 项目的容器。</Notice>)}
      {docker.kind === 'names' && containers.data?.state === 'ready' && (listed.length
        ? <div className="dash-pick">{listed.map((c) => <label key={c.id} className="checkbox-label">
          <input type="checkbox" checked={docker.names.includes(c.name)}
            onChange={() => setDocker((d) => ({ ...d, names: d.names.includes(c.name) ? d.names.filter((n) => n !== c.name) : [...d.names, c.name] }))} />
          <span className="ellipsis">{c.name}</span><span className="caption muted ellipsis">{c.image}</span>
        </label>)}</div>
        : <Notice tone="info">现在没有容器。</Notice>)}
    </>}
  </Dialog>;
}
