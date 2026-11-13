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

const sizeLabel: Record<DashboardSize, string> = { '1x1': '小', '2x1': '宽', '1x2': '高', '2x2': '大', '4x2': '整行' };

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
            <select className="select dash-size" aria-label="卡片尺寸" title="尺寸" value={card.size}
              onChange={(e) => void save(cards.map((c) => c.id === card.id ? { ...c, size: e.target.value as DashboardSize } : c))}>
              {cardKinds[card.type].sizes.map((size) => <option key={size} value={size}>{sizeLabel[size]}</option>)}
            </select>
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
  const projects = useLive(() => api.projects.list({ status: 'active', category: null, limit: 200 }), [(l) => api.projects.subscribe(l)], []);
  const kind = cardKinds[type];
  const items = projects.data?.items ?? [];
  const chosen = items.some((p) => p.id === projectId) ? projectId : items[0]?.id;
  const submit = () => {
    const base = { id: newTaskId(), size: kind.initial, interactive: true };
    if (type === 'today-tasks') onAdd({ ...base, type });
    else if (chosen) onAdd({ ...base, type, projectId: chosen });
  };
  return <Dialog title="添加卡片" onClose={onClose} footer={<>
    <button type="button" className="btn btn-ghost" data-close onClick={onClose}>取消</button>
    <button type="button" className="btn btn-primary" disabled={kind.needsProject && !chosen} onClick={submit}>添加</button>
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
  </Dialog>;
}
