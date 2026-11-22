import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { DASHBOARD_BOARD_LIMIT, DASHBOARD_CARD_LIMIT, dashboardCardSchema } from '../../contracts/dashboard';
import type { DashboardBoard, DashboardCard, DashboardCardType, DashboardSize } from '../../contracts/dashboard';
import { comfyAddressSchema, comfyApiKeySchema } from '../../contracts/comfy-monitor';
import { newTaskId } from '../../contracts/result';
import { api, errorText } from '../lib/bridge';
import { useLive } from '../lib/live';
import { Icon } from '../components/icon';
import { Dialog, LoadError, Notice, Skeleton, useAction, useToast } from '../components/ui';
import { CardContent, cardKinds } from '../dashboard/cards';
import { NameDialog } from './todo';
import type { Navigate } from '../app';

const sizes: Array<[DashboardSize, string]> = [['s', '小'], ['m', '中'], ['l', '大']];

const BOARD_KEY = 'reipanel.dashboard.board';
function readBoard(): string | undefined { try { return localStorage.getItem(BOARD_KEY) ?? undefined; } catch { return undefined; } }

/** DASH-R1—R4, R15: the user's own boards of cards, one tab each; the layout is a local file, written whole on every change. */
export function DashboardPage({ navigate }: { navigate: Navigate }) {
  const stored = useLive(() => api.dashboard.getLayout(), [], []);
  const [boards, setBoards] = useState<DashboardBoard[]>();
  const [activeId, setActiveId] = useState(readBoard);
  const [dialog, setDialog] = useState<'add-card' | 'new-board' | 'board'>();
  const [editing, setEditing] = useState<string>();
  const closeCardSettings = useCallback(() => setEditing(undefined), []);
  const [dragId, setDragId] = useState<string>();
  const [overId, setOverId] = useState<string>();
  const toast = useToast();
  useEffect(() => { if (stored.data) setBoards(stored.data.boards); }, [stored.data]);

  const board = boards?.find((b) => b.id === activeId) ?? boards?.[0];
  const cards = board?.cards;
  const open = (id: string) => { setActiveId(id); try { localStorage.setItem(BOARD_KEY, id); } catch { /* per-viewer convenience only */ } };
  const saveBoards = async (next: DashboardBoard[]) => {
    setBoards(next);
    const result = await api.dashboard.setLayout({ boards: next });
    if (!result.ok) { toast('error', errorText(result.error)); stored.reload(); }
    return result;
  };
  const save = (next: DashboardCard[]) => void saveBoards(boards!.map((b) => b.id === board!.id ? { ...b, cards: next } : b));
  const move = (index: number, by: -1 | 1) => {
    const next = [...cards!], [card] = next.splice(index, 1);
    next.splice(index + by, 0, card!);
    save(next);
  };
  const full = (cards?.length ?? 0) >= DASHBOARD_CARD_LIMIT;
  const edited = cards?.find((c) => c.id === editing);
  // Dropping a card on another takes that card's place; the cards in between shift by one.
  const drop = (targetId: string) => {
    const from = cards!.findIndex((c) => c.id === dragId), to = cards!.findIndex((c) => c.id === targetId);
    setDragId(undefined); setOverId(undefined);
    if (from < 0 || to < 0 || from === to) return;
    const next = [...cards!], [card] = next.splice(from, 1);
    next.splice(to, 0, card!);
    save(next);
  };
  const sendTo = (card: DashboardCard, boardId: string) => {
    setEditing(undefined);
    void saveBoards(boards!.map((b) => b.id === board!.id ? { ...b, cards: b.cards.filter((c) => c.id !== card.id) }
      : b.id === boardId ? { ...b, cards: [...b.cards, card] } : b));
  };

  return <div className="page">
    <div className="page-inner">
      <header className="page-head">
        <h1 className="page-title">看板</h1>
        <div className="head-actions">
          <button type="button" className="btn btn-ghost subtle" disabled={!board} onClick={() => setDialog('board')}><Icon name="settings" />看板设置</button>
          <button type="button" className="btn btn-primary" disabled={!cards || full} title={full ? `最多 ${DASHBOARD_CARD_LIMIT} 张卡片` : undefined}
            onClick={() => setDialog('add-card')}><Icon name="plus" />添加卡片</button>
        </div>
      </header>
      {boards && board && <div className="page-tabs dash-tabs" role="tablist" aria-label="看板">
        {boards.map((b) => <button key={b.id} type="button" role="tab" aria-selected={b.id === board.id} title={b.name} onClick={() => open(b.id)}>
          <span className="ellipsis dash-tab-name">{b.name}</span></button>)}
        {boards.length < DASHBOARD_BOARD_LIMIT && <button type="button" className="dash-tab-add" aria-label="新建看板" title="新建看板" onClick={() => setDialog('new-board')}><Icon name="plus" size={14} /></button>}
      </div>}
      {stored.error && <LoadError message={errorText(stored.error)} onRetry={stored.reload} />}
      {!cards && !stored.error && <Skeleton rows={3} />}
      {cards && !cards.length && <div className="empty"><Icon name="grid" size={40} /><p>这个看板还是空的，添加几张卡片把常看的内容摆在一起</p></div>}
      {cards && cards.length > 0 && <div key={board!.id} className="dash-grid swap-in">
        {cards.map((card) => <BoardCard key={card.id} card={card} navigate={navigate}
          state={dragId === card.id ? 'dragging' : overId === card.id && dragId ? 'target' : undefined}
          onDragStart={() => setDragId(card.id)} onDragEnd={() => { setDragId(undefined); setOverId(undefined); }}
          onDragOver={dragId && dragId !== card.id ? () => setOverId(card.id) : undefined} onDrop={() => drop(card.id)}
          tools={<button type="button" className="btn btn-xs btn-icon btn-ghost subtle" aria-label="卡片设置" title="卡片设置" aria-haspopup="dialog"
            onClick={() => setEditing(card.id)}><Icon name="settings" size={14} /></button>} />)}
      </div>}
    </div>
    {edited && cards && boards && board && <CardSettingsDialog card={edited} index={cards.indexOf(edited)} count={cards.length} onClose={closeCardSettings}
      onChange={(next) => save(cards.map((c) => c.id === next.id ? next : c))}
      onMove={(by) => move(cards.indexOf(edited), by)}
      onRemove={() => { setEditing(undefined); save(cards.filter((c) => c.id !== edited.id)); }}
      otherBoards={boards.filter((b) => b.id !== board.id && b.cards.length < DASHBOARD_CARD_LIMIT)} onSend={(boardId) => sendTo(edited, boardId)} />}
    {dialog === 'add-card' && cards && <AddCardDialog onClose={() => setDialog(undefined)} onAdd={(card) => { setDialog(undefined); save([...cards, card]); }} />}
    {dialog === 'new-board' && boards && <NameDialog title="新建看板" label="看板名称" confirm="创建" onClose={() => setDialog(undefined)}
      onSubmit={async (name) => { const id = newTaskId(); const r = await saveBoards([...boards, { id, name: name.slice(0, 30), cards: [] }]); if (r.ok) open(id); return r; }} />}
    {dialog === 'board' && boards && board && <BoardSettingsDialog board={board} index={boards.indexOf(board)} count={boards.length} onClose={() => setDialog(undefined)}
      onRename={(name) => void saveBoards(boards.map((b) => b.id === board.id ? { ...b, name } : b))}
      onMove={(by) => { const next = [...boards], at = boards.indexOf(board); next.splice(at, 1); next.splice(at + by, 0, board); void saveBoards(next); }}
      onRemove={() => { const rest = boards.filter((b) => b.id !== board.id); setDialog(undefined); open(rest[Math.max(0, boards.indexOf(board) - 1)]!.id); void saveBoards(rest); }} />}
  </div>;
}

/** DASH-R15: one board's name, place among the tabs, and removal. The last board cannot be removed. */
function BoardSettingsDialog({ board, index, count, onClose, onRename, onMove, onRemove }: { board: DashboardBoard; index: number; count: number; onClose: () => void;
  onRename: (name: string) => void; onMove: (by: -1 | 1) => void; onRemove: () => void }) {
  const [name, setName] = useState(board.name);
  const [confirming, setConfirming] = useState(false);
  const commit = () => { const next = name.trim().slice(0, 30); if (next && next !== board.name) onRename(next); else setName(board.name); };
  return <Dialog title="看板设置" onClose={onClose} footer={<>
    <button type="button" className="btn btn-ghost danger-text dash-remove" disabled={count === 1} title={count === 1 ? '至少保留一个看板' : undefined}
      onClick={() => board.cards.length ? setConfirming(true) : onRemove()}><Icon name="trash" />删除看板</button>
    <button type="button" className="btn btn-secondary" data-close onClick={onClose}>完成</button>
  </>}>
    <div className="field"><label className="field-label" htmlFor="dash-board-name">名称</label>
      <input id="dash-board-name" className="input full" maxLength={30} value={name} onChange={(e) => setName(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }} /></div>
    <div className="field">
      <span className="field-label">位置</span>
      <div className="field-row">
        <button type="button" className="btn btn-sm btn-secondary" disabled={index === 0} onClick={() => onMove(-1)}><Icon name="chevronLeft" size={14} />往前移</button>
        <button type="button" className="btn btn-sm btn-secondary" disabled={index === count - 1} onClick={() => onMove(1)}>往后移<Icon name="chevronRight" size={14} /></button>
        <span className="dash-position muted num">第 {index + 1} 个，共 {count} 个</span>
      </div>
    </div>
    {confirming && <Dialog title={`删除“${board.name}”？`} description={`这个看板上的 ${board.cards.length} 张卡片会一起删除，不能撤销。卡片指向的项目、服务和容器本身不受影响。`}
      onClose={() => setConfirming(false)} footer={<>
        <button type="button" className="btn btn-ghost" data-close onClick={() => setConfirming(false)}>取消</button>
        <button type="button" className="btn btn-danger" onClick={onRemove}>删除看板</button>
      </>} />}
  </Dialog>;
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

/** What a card of each type knows beyond its size and place; a draft may be incomplete while the user is still filling it in. */
type Config = Record<string, unknown>;
const initialConfig: Record<DashboardCardType, Config> = {
  'today-tasks': {}, project: {}, 'project-services': {}, 'project-env': {}, 'project-git': {},
  comfyui: { title: 'ComfyUI', address: '' },
  docker: { scope: { kind: 'all' } }, ports: {}, brew: { names: [] }, command: { title: '', command: '', projectId: null, intervalSeconds: 0 },
};
const complete = (base: { id: string; size: DashboardSize; interactive: boolean; type: DashboardCardType }, config: Config): DashboardCard | undefined => {
  const parsed = dashboardCardSchema.safeParse({ ...config, ...base });
  return parsed.success ? parsed.data : undefined;
};

/** Only the draft input holds the plaintext. The layout receives a key encrypted for this card and address. */
function useComfyKeyDraft() {
  const [value, setValue] = useState('');
  const { run, pending } = useAction();
  async function apply(card: DashboardCard, done: (next: DashboardCard) => void) {
    if (card.type !== 'comfyui' || !value.trim()) { done(card); return; }
    const sealedKey = await run('seal', () => api.dashboard.sealComfyKey({ cardId: card.id, address: card.address, apiKey: value }));
    if (sealedKey) done({ ...card, sealedKey });
  }
  return { value, setValue, apply, busy: !!pending.seal, invalid: !!value.trim() && !comfyApiKeySchema.safeParse(value).success };
}

function ComfyKeyField({ draft, saved, remove }: { draft: ReturnType<typeof useComfyKeyDraft>; saved?: boolean; remove?: () => void }) {
  return <div className="field">
    <label className="field-label" htmlFor="comfy-key">API Key（可选）</label>
    <div className="field-row comfy-key-row">
      <input id="comfy-key" type="password" autoComplete="new-password" spellCheck={false} className="input"
        maxLength={4096} placeholder={saved ? '已保存，输入可替换' : '留空使用无认证连接'} value={draft.value}
        aria-invalid={draft.invalid} onChange={e => draft.setValue(e.target.value)} />
      {saved && <button type="button" className="btn btn-ghost btn-sm" onClick={remove}>移除密钥</button>}
    </div>
    {draft.invalid && <span className="caption danger-text">请输入有效的 API Key。</span>}
  </div>;
}

/** DASH-R3, R6: everything about one card: what it shows and its place on the board. Each valid change is saved as it is made. */
function CardSettingsDialog({ card, index, count, onClose, onChange, onMove, onRemove, otherBoards, onSend }: { card: DashboardCard; index: number; count: number; onClose: () => void;
  onChange: (next: DashboardCard) => void; onMove: (by: -1 | 1) => void; onRemove: () => void; otherBoards: DashboardBoard[]; onSend: (boardId: string) => void }) {
  const [config, setConfig] = useState<Config>(() => { const { id: _id, type: _type, size: _size, interactive: _interactive, ...rest } = card; return rest; });
  const base = { id: card.id, size: card.size, interactive: card.interactive, type: card.type };
  // An unfinished choice (no container ticked, a half-typed port) stays in the dialog; the card keeps what it showed.
  const changeConfig = (next: Config) => { setConfig(next); const done = complete(base, next); if (done) onChange(done); };
  const valid = !!complete(base, config);
  const keyDraft = useComfyKeyDraft();
  const finish = () => {
    if (card.type !== 'comfyui' || !keyDraft.value.trim()) { onClose(); return; }
    const next = complete(base, config);
    if (next) void keyDraft.apply(next, updated => { onChange(updated); onClose(); });
  };
  return <Dialog title={`${cardKinds[card.type].label}卡片`} onClose={onClose} footer={<>
    <button type="button" className="btn btn-ghost danger-text dash-remove" onClick={onRemove}><Icon name="trash" />删除卡片</button>
    <button type="button" className="btn btn-secondary" data-close disabled={keyDraft.busy || keyDraft.invalid || (!!keyDraft.value.trim() && !valid)} onClick={finish}>完成</button>
  </>}>
    <ConfigFields type={card.type} config={config} onChange={changeConfig} live={false} />
    {card.type === 'comfyui' && <ComfyKeyField draft={keyDraft} saved={!!config.sealedKey} remove={() => {
      keyDraft.setValue(''); changeConfig({ ...config, sealedKey: undefined });
    }} />}
    {!valid && <p className="caption muted">这部分还没填完，卡片暂时保持原样。</p>}
    <div className="field">
      <span className="field-label">尺寸</span>
      {/* Each button draws the shape the size takes on the grid. */}
      <div className="segmented dash-size-options" role="group" aria-label="尺寸">
        {sizes.map(([size, label]) => <button key={size} type="button" aria-pressed={card.size === size} onClick={() => onChange({ ...card, size })}>
          <span className="dash-shape-box"><span className={`dash-shape dash-shape-${size}`} /></span>{label}</button>)}
      </div>
    </div>
    <div className="field">
      <span className="field-label">位置</span>
      <div className="field-row">
        <button type="button" className="btn btn-sm btn-secondary" disabled={index === 0} onClick={() => onMove(-1)}><Icon name="chevronLeft" size={14} />往前移</button>
        <button type="button" className="btn btn-sm btn-secondary" disabled={index === count - 1} onClick={() => onMove(1)}>往后移<Icon name="chevronRight" size={14} /></button>
        <span className="dash-position muted num">第 {index + 1} 张，共 {count} 张</span>
      </div>
    </div>
    {otherBoards.length > 0 && <div className="field"><label className="field-label" htmlFor="dash-send">移到其他看板</label>
      <select id="dash-send" className="select" style={{ alignSelf: 'flex-start' }} value="" onChange={(e) => { if (e.target.value) onSend(e.target.value); }}>
        <option value="">留在这个看板</option>
        {otherBoards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
      </select></div>}
    {card.type !== 'comfyui' && <label className="checkbox-label">
      <input type="checkbox" checked={!card.interactive} onChange={(e) => onChange({ ...card, interactive: !e.target.checked })} />
      只读：不显示启动、停止、勾选这类操作
    </label>}
  </Dialog>;
}

function AddCardDialog({ onClose, onAdd }: { onClose: () => void; onAdd: (card: DashboardCard) => void }) {
  const [id] = useState(newTaskId);
  const keyDraft = useComfyKeyDraft();
  const [type, setType] = useState<DashboardCardType>('today-tasks');
  const [config, setConfig] = useState<Config>(initialConfig['today-tasks']);
  const card = complete({ id, size: cardKinds[type].initial, interactive: type !== 'comfyui', type }, config);
  return <Dialog title="添加卡片" onClose={onClose} footer={<>
    <button type="button" className="btn btn-ghost" data-close onClick={onClose}>取消</button>
    <button type="button" className="btn btn-primary" disabled={!card || keyDraft.busy || keyDraft.invalid} onClick={() => card && void keyDraft.apply(card, onAdd)}>添加</button>
  </>}>
    <div className="dash-kinds" role="radiogroup" aria-label="卡片类型">
      {(Object.keys(cardKinds) as DashboardCardType[]).map((t) => <button key={t} type="button" role="radio" aria-checked={type === t}
        className="dash-kind" onClick={() => { setType(t); setConfig(initialConfig[t]); keyDraft.setValue(''); }}><Icon name={cardKinds[t].icon} size={16} />{cardKinds[t].label}</button>)}
    </div>
    <ConfigFields key={type} type={type} config={config} onChange={setConfig} live />
    {type === 'comfyui' && <ComfyKeyField draft={keyDraft} />}
  </Dialog>;
}

/**
 * The fields a card type asks for, shared by the add and settings dialogs. Choices report at once. Typed text reports as it is
 * typed when `live` (the add dialog needs it to enable its button) and on leaving the field otherwise, so a card behind the
 * settings dialog never runs a half-typed command.
 */
function ConfigFields({ type, config, onChange, live }: { type: DashboardCardType; config: Config; onChange: (config: Config) => void; live: boolean }) {
  if (cardKinds[type].needsProject) return <ProjectField value={config.projectId as string | undefined} onChange={(projectId) => onChange({ ...config, projectId })} />;
  if (type === 'comfyui') return <ComfyFields config={config} onChange={onChange} live={live} />;
  if (type === 'docker') return <DockerConfig scope={config.scope as DockerScope | undefined} onChange={(scope) => onChange({ ...config, scope })} />;
  if (type === 'ports') return <PortsField ports={config.ports as number[] | undefined} onChange={(ports) => onChange({ ...config, ports })} />;
  if (type === 'brew') return <BrewField names={config.names as string[]} onChange={(names) => onChange({ ...config, names })} />;
  if (type === 'command') return <CommandFields config={config} onChange={onChange} live={live} />;
  return null;
}

/** A text box that keeps what is being typed and reports it as typed (`live`) or when the field is left. */
function useTyped(initial: string, report: (text: string) => void, live: boolean) {
  const [text, setText] = useState(initial);
  return { value: text, onChange: (e: { target: { value: string } }) => { setText(e.target.value); if (live) report(e.target.value); }, onBlur: () => { if (!live && text !== initial) report(text); } };
}

function ComfyFields({ config, onChange, live }: { config: Config; onChange: (config: Config) => void; live: boolean }) {
  const title = useTyped(config.title as string, value => onChange({ ...config, title: value }), live);
  const address = useTyped(config.address as string, value => onChange({ ...config, address: value, sealedKey: value.trim() === config.address ? config.sealedKey : undefined }), live);
  const invalid = !!address.value && !comfyAddressSchema.safeParse(address.value).success;
  return <>
    <div className="field"><label className="field-label" htmlFor="comfy-title">实例名称</label>
      <input id="comfy-title" className="input full" maxLength={40} {...title} /></div>
    <div className="field"><label className="field-label" htmlFor="comfy-address">实例地址</label>
      <input id="comfy-address" type="url" className="input full" spellCheck={false} placeholder="http://192.168.1.20:8188" {...address} aria-invalid={invalid}
        aria-describedby={invalid ? 'comfy-url-help' : undefined} />
      {invalid && <span id="comfy-url-help" className="caption danger-text">请输入以 http:// 或 https:// 开头的实例地址，省略账号、密码、查询参数和锚点。</span>}</div>
  </>;
}

const COMMON_PORTS = [3000, 5173, 8080, 8000, 5432, 3306, 6379, 27017];
const PORT_LIMIT = 16;

/** Ports the user's own services declare come first as suggestions; well-known development ports fill the rest. */
async function suggestedPorts(): Promise<Array<{ port: number; from?: string }>> {
  const projects = await api.projects.list({ status: 'active', category: null, limit: 200 });
  const lists = projects.ok ? await Promise.all(projects.value.items.map((p) => api.services.list({ projectId: p.id }))) : [];
  const seen = new Map<number, string | undefined>();
  for (const list of lists) if (list.ok) for (const service of list.value) for (const port of service.ports) if (!seen.has(port)) seen.set(port, service.name);
  for (const port of COMMON_PORTS) if (!seen.has(port)) seen.set(port, undefined);
  return [...seen].map(([port, from]) => ({ port, from }));
}

/**
 * DASH-R11: ports as removable tags. Enter, space or a comma turns what was typed into a tag, a paste may carry several,
 * and Backspace in the empty box takes the last one back. Suggestions add with one click.
 */
export function PortsField({ ports = [], onChange }: { ports: number[] | undefined; onChange: (ports: number[] | undefined) => void }) {
  const [text, setText] = useState('');
  const [bad, setBad] = useState(false);
  const [suggestions, setSuggestions] = useState<Array<{ port: number; from?: string }>>([]);
  useEffect(() => { let gone = false; void suggestedPorts().then((list) => { if (!gone) setSuggestions(list); }); return () => { gone = true; }; }, []);
  // An empty list is not a card yet, so it reports as "nothing chosen".
  const report = (next: number[]) => onChange(next.length ? next : undefined);
  const full = ports.length >= PORT_LIMIT;
  /** Adds every port in `raw`; returns false when some part of it is not a port, leaving the text for the user to fix. */
  const add = (raw: string): boolean => {
    const parts = raw.split(/[\s,，、;；]+/).filter(Boolean);
    if (!parts.length) return true;
    const numbers = parts.map(Number);
    if (parts.some((part, i) => !/^\d{1,5}$/.test(part) || numbers[i]! < 1 || numbers[i]! > 65535)) { setBad(true); return false; }
    report([...new Set([...ports, ...numbers])].slice(0, PORT_LIMIT));
    setText(''); setBad(false);
    return true;
  };
  const offered = suggestions.filter((item) => !ports.includes(item.port)).slice(0, 8);
  return <div className="field">
    <label className="field-label" htmlFor="dash-ports">端口</label>
    <div className={`port-input${bad ? ' invalid' : ''}`} onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.querySelector('input')?.focus(); }}>
      {ports.map((port) => <span key={port} className="port-tag mono">{port}
        <button type="button" aria-label={`移除端口 ${port}`} onClick={() => report(ports.filter((p) => p !== port))}><Icon name="x" size={12} /></button></span>)}
      <input id="dash-ports" className="mono" inputMode="numeric" autoComplete="off" disabled={full} value={text}
        placeholder={full ? `最多 ${PORT_LIMIT} 个` : ports.length ? '' : '输入端口后按回车'}
        onChange={(e) => { const value = e.target.value; if (/[\s,，、;；]/.test(value)) { if (!add(value)) setText(value.trim()); } else { setText(value); setBad(false); } }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); add(text); }
          else if (e.key === 'Backspace' && !text && ports.length) report(ports.slice(0, -1));
        }}
        onBlur={() => { add(text); }} />
    </div>
    {bad && <span className="caption danger-text">端口是 1–65535 之间的数字。</span>}
    {!full && offered.length > 0 && <div className="field-row port-suggestions">
      {offered.map(({ port, from }) => <button key={port} type="button" className="chip mono" title={from ? `服务“${from}”的端口` : undefined}
        onClick={() => report([...ports, port])}><Icon name="plus" size={12} />{port}</button>)}
    </div>}
  </div>;
}

/** DASH-R12: every Homebrew service, or the ticked ones. A ticked service that brew no longer lists stays so it can be unticked. */
function BrewField({ names, onChange }: { names: string[]; onChange: (names: string[]) => void }) {
  const snap = useLive(() => api.localTools.listBrewServices(), [], []);
  const [picking, setPicking] = useState(names.length > 0);
  const listed = snap.data?.state === 'ready' ? snap.data.services.map((service) => service.name) : [];
  const all = [...new Set([...listed, ...names])];
  return <>
    <div className="field">
      <span className="field-label">显示哪些服务</span>
      <div className="segmented" role="group" aria-label="显示哪些服务" style={{ alignSelf: 'flex-start' }}>
        <button type="button" aria-pressed={!picking} onClick={() => { setPicking(false); onChange([]); }}>全部</button>
        <button type="button" aria-pressed={picking} onClick={() => setPicking(true)}>手动选择</button>
      </div>
    </div>
    {snap.error && <Notice tone="error">{errorText(snap.error)}</Notice>}
    {snap.data?.state === 'not_installed' && <Notice tone="info">这台电脑上没有找到 brew 命令。</Notice>}
    {snap.data?.state === 'unavailable' && <Notice tone="info">读不到 Homebrew 服务。</Notice>}
    {picking && snap.data && (all.length
      ? <div className="dash-pick">{all.map((name) => <label key={name} className="checkbox-label">
        <input type="checkbox" checked={names.includes(name)} onChange={() => onChange(names.includes(name) ? names.filter((n) => n !== name) : [...names, name])} />
        <span className="ellipsis">{name}</span>{!listed.includes(name) && <span className="caption muted">已不在 Homebrew 里</span>}
      </label>)}</div>
      : <Notice tone="info">没有 Homebrew 服务。</Notice>)}
    {picking && all.length > 0 && !names.length && <p className="caption muted">一个都不选时显示全部。</p>}
  </>;
}

const intervals: Array<[number, string]> = [[0, '手动'], [10, '每 10 秒'], [30, '每 30 秒'], [60, '每分钟'], [300, '每 5 分钟']];

/** DASH-R13: what to run, where, and how often. */
function CommandFields({ config, onChange, live }: { config: Config; onChange: (config: Config) => void; live: boolean }) {
  const projects = useLive(() => api.projects.list({ status: 'active', category: null, limit: 200 }), [(l) => api.projects.subscribe(l)], []);
  // Each field reports against the latest config, not the one captured when the other field was typed.
  const latest = useRef(config); latest.current = config;
  const title = useTyped(config.title as string, (text) => onChange({ ...latest.current, title: text }), live);
  const command = useTyped(config.command as string, (text) => onChange({ ...latest.current, command: text }), live);
  const projectId = config.projectId as string | null;
  const items = projects.data?.items ?? [];
  return <>
    <div className="field"><label className="field-label" htmlFor="dash-command-title">标题</label>
      <input id="dash-command-title" className="input full" maxLength={40} placeholder="比如：磁盘空间" {...title} /></div>
    <div className="field"><label className="field-label" htmlFor="dash-command">命令</label>
      <textarea id="dash-command" className="textarea code-area cmd-input" spellCheck={false} placeholder="df -h /" {...command} />
      <span className="caption muted">用你的登录 shell 执行，最长 10 秒，卡片显示输出的最后几行。</span></div>
    <div className="field-row">
      <div className="field"><label className="field-label" htmlFor="dash-command-dir">执行目录</label>
        <select id="dash-command-dir" className="select" value={projectId ?? ''} onChange={(e) => onChange({ ...config, projectId: e.target.value || null })}>
          <option value="">主目录</option>
          {projectId && projects.data && !items.some((p) => p.id === projectId) && <option value={projectId}>已归档或不存在的项目</option>}
          {items.map((p) => <option key={p.id} value={p.id}>{p.name} 的目录</option>)}
        </select></div>
      <div className="field"><label className="field-label" htmlFor="dash-command-interval">刷新</label>
        <select id="dash-command-interval" className="select" value={String(config.intervalSeconds)} onChange={(e) => onChange({ ...config, intervalSeconds: Number(e.target.value) })}>
          {intervals.map(([seconds, label]) => <option key={seconds} value={seconds}>{label}</option>)}
        </select></div>
    </div>
  </>;
}

/** Holds the scope draft so switching kinds keeps what was picked under the others; reports nothing while the draft is incomplete. */
function DockerConfig({ scope, onChange }: { scope: DockerScope | undefined; onChange: (scope: DockerScope | undefined) => void }) {
  const [draft, setDraft] = useState<DockerScopeDraft>(() => !scope ? emptyScope
    : { kind: scope.kind, project: scope.kind === 'compose' ? scope.project : '', names: scope.kind === 'names' ? scope.names : [] });
  return <DockerScopeField draft={draft} onChange={(next) => { setDraft(next); onChange(dockerScope(next)); }} />;
}

/** Shared by the add and settings dialogs. With nothing chosen yet it settles on the first active project. */
export function ProjectField({ value, onChange }: { value: string | undefined; onChange: (projectId: string) => void }) {
  const projects = useLive(() => api.projects.list({ status: 'active', category: null, limit: 200 }), [(l) => api.projects.subscribe(l)], []);
  const items = projects.data?.items ?? [];
  const first = items[0]?.id;
  useEffect(() => { if (!value && first) onChange(first); }, [value, first]); // eslint-disable-line react-hooks/exhaustive-deps
  if (projects.error) return <Notice tone="error">{errorText(projects.error)}</Notice>;
  if (projects.data && !items.length) return <Notice tone="info">还没有进行中的项目。</Notice>;
  return <div className="field"><label className="field-label" htmlFor="dash-project">项目</label>
    <select id="dash-project" className="select" value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
      {/* DASH-R7: a card may still point at a project that was archived or removed. */}
      {value && projects.data && !items.some((p) => p.id === value) && <option value={value}>已归档或不存在的项目</option>}
      {items.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select></div>;
}

type DockerScope = Extract<DashboardCard, { type: 'docker' }>['scope'];
/** Keeps the compose project and the ticked names while the user switches between the three kinds. */
type DockerScopeDraft = { kind: DockerScope['kind']; project: string; names: string[] };
const emptyScope: DockerScopeDraft = { kind: 'all', project: '', names: [] };
/** The scope a draft stands for, or nothing while it is incomplete. */
function dockerScope(draft: DockerScopeDraft): DockerScope | undefined {
  return draft.kind === 'all' ? { kind: 'all' }
    : draft.kind === 'compose' ? (draft.project ? { kind: 'compose', project: draft.project } : undefined)
      : draft.names.length ? { kind: 'names', names: draft.names } : undefined;
}

/** DASH-R8: which containers a Docker card lists. Names and projects already chosen stay selectable even when Docker no longer reports them. */
function DockerScopeField({ draft, onChange }: { draft: DockerScopeDraft; onChange: (draft: DockerScopeDraft) => void }) {
  const containers = useLive(() => api.docker.list(), [], []);
  const listed = containers.data?.state === 'ready' ? containers.data.containers : [];
  const composeProjects = [...new Set([...listed.flatMap((c) => c.composeProject ? [c.composeProject] : []), ...(draft.project ? [draft.project] : [])])].sort();
  const names = [...new Set([...listed.map((c) => c.name), ...draft.names])];
  const firstProject = composeProjects[0];
  useEffect(() => { if (draft.kind === 'compose' && !draft.project && firstProject) onChange({ ...draft, project: firstProject }); }, [draft.kind, draft.project, firstProject]); // eslint-disable-line react-hooks/exhaustive-deps
  const loaded = containers.data !== undefined;
  return <>
    <div className="field">
      <span className="field-label">显示哪些容器</span>
      <div className="segmented" role="group" aria-label="显示哪些容器" style={{ alignSelf: 'flex-start' }}>
        {([['all', '全部'], ['compose', 'compose 项目'], ['names', '手动选择']] as const).map(([k, label]) =>
          <button key={k} type="button" aria-pressed={draft.kind === k} onClick={() => onChange({ ...draft, kind: k })}>{label}</button>)}
      </div>
    </div>
    {containers.error && <Notice tone="error">{errorText(containers.error)}</Notice>}
    {containers.data?.state === 'not_installed' && <Notice tone="info">这台电脑上没有找到 docker 命令。</Notice>}
    {containers.data?.state === 'unavailable' && <Notice tone="info">Docker 没有在运行{draft.kind === 'all' ? '。' : '，启动后才能看到全部选项。'}</Notice>}
    {draft.kind === 'compose' && loaded && (composeProjects.length
      ? <select className="select" aria-label="compose 项目" value={draft.project} onChange={(e) => onChange({ ...draft, project: e.target.value })}>
        {composeProjects.map((p) => <option key={p} value={p}>{p}</option>)}
      </select>
      : <Notice tone="info">现在没有属于 compose 项目的容器。</Notice>)}
    {draft.kind === 'names' && loaded && (names.length
      ? <div className="dash-pick">{names.map((name) => { const container = listed.find((c) => c.name === name); return <label key={name} className="checkbox-label">
        <input type="checkbox" checked={draft.names.includes(name)}
          onChange={() => onChange({ ...draft, names: draft.names.includes(name) ? draft.names.filter((n) => n !== name) : [...draft.names, name] })} />
        <span className="ellipsis">{name}</span><span className="caption muted ellipsis">{container ? container.image : '容器不存在'}</span>
      </label>; })}</div>
      : <Notice tone="info">现在没有容器。</Notice>)}
    {draft.kind === 'names' && loaded && names.length > 0 && !draft.names.length && <p className="caption muted">至少选一个容器。</p>}
  </>;
}
