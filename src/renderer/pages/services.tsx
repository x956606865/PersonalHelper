import { useEffect, useMemo, useRef, useState } from 'react';
import { newTaskId } from '../../contracts/result';
import type { Result } from '../../contracts/result';
import type { ServiceAction, ServiceDefinition, ServiceLogEntry, ServicePortStatus, ServiceRunState, ServiceRuntime } from '../../contracts/services';
import { api, errorText } from '../lib/bridge';
import { useLive } from '../lib/live';
import { Icon } from '../components/icon';
import { Dialog, LoadError, Notice, Skeleton, Spinner, useAction, useToast } from '../components/ui';

type Tone = 'ok' | 'warn' | 'bad' | '';
export const active = (run: ServiceRunState) => run.state === 'running' || run.state === 'stopping' || run.state === 'stop_failed';
const clock = (iso: string) => new Date(iso).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });

export function runStatus(run: ServiceRunState): { tone: Tone; text: string } {
  switch (run.state) {
    case 'idle': return { tone: '', text: '未启动' };
    case 'running': return { tone: 'ok', text: '运行中' };
    case 'stopping': return { tone: 'warn', text: '正在停止' };
    case 'stop_failed': return { tone: 'bad', text: '停止失败' };
    case 'stopped': return { tone: '', text: '已停止' };
    case 'exited': return run.exitCode === 0 ? { tone: '', text: '已退出' }
      : { tone: 'bad', text: run.signal ? `已退出（${run.signal}）` : `已退出（退出码 ${run.exitCode ?? '未知'}）` };
    case 'start_failed': return { tone: 'bad', text: '启动失败' };
  }
}

const startFailure: Record<Extract<ServiceRunState, { state: 'start_failed' }>['reason'], string> = {
  directory_missing: '运行目录不存在了，请在编辑里重新选择目录。',
  shell_unsupported: '登录 shell 不是 zsh 或 bash，无法启动。',
  spawn_failed: '进程没能启动。',
};

// Port state and run state are shown side by side and never inferred from each other (SERVICE-R32).
export function portStatus(port: ServicePortStatus, running: boolean): { tone: Tone; text: string } {
  if (port.checkedAt === null) return { tone: '', text: '检查中' };
  if (port.state === 'unknown') return { tone: 'warn', text: '无法确认' };
  if (port.state === 'listening') return running ? { tone: 'ok', text: '监听中' } : { tone: 'warn', text: '被其他进程占用' };
  return running ? { tone: 'warn', text: '未监听，可能还在启动' } : { tone: '', text: '未监听' };
}

/** Runtime snapshots arrive whole, so each event simply replaces that service's copy. */
export function useRuntime(projectId: string) {
  const [map, setMap] = useState<Map<string, ServiceRuntime>>(new Map());
  const generation = useRef(0);
  const reload = useRef(() => {});
  useEffect(() => {
    reload.current = () => {
      const mine = ++generation.current;
      void api.services.getRuntime({ projectId }).then((r) => {
        if (mine === generation.current && r.ok) setMap(new Map(r.value.map((x) => [x.serviceId, x])));
      });
    };
    const off = api.services.subscribe((e) => {
      if (e.type === 'services.runtime') {
        if (e.runtime.projectId === projectId) setMap((m) => new Map(m).set(e.runtime.serviceId, e.runtime));
      } else if (e.projectId === projectId) reload.current();
    });
    reload.current();
    return () => { generation.current++; off(); };
  }, [projectId]);
  return { map, reload: () => reload.current() };
}

export function ServicesPanel({ projectId, archived }: { projectId: string; archived: boolean }) {
  const defs = useLive(() => api.services.list({ projectId }),
    [(l) => api.services.subscribe((e) => { if (e.type === 'services.changed' && e.projectId === projectId) l(); })], [projectId]);
  const runtime = useRuntime(projectId);
  const [selected, setSelected] = useState<string>();
  const [editing, setEditing] = useState<ServiceDefinition | 'new'>();
  const { run, pending } = useAction();
  const list = defs.data ?? [];
  const current = list.find((d) => d.id === selected) ?? list[0];

  // Port checks only run while this page watches the project.
  useEffect(() => {
    let close: (() => Promise<void>) | undefined, gone = false;
    void api.services.watchStatus({ projectId }).then((r) => { if (!r.ok) return; if (gone) void r.value.close(); else close = r.value.close; });
    return () => { gone = true; void close?.(); };
  }, [projectId]);
  // A missed event is recovered whenever the window comes back.
  useEffect(() => {
    const onFocus = () => { defs.reload(); runtime.reload(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [projectId]);

  const move = (id: string, d: -1 | 1) => {
    const i = list.findIndex((x) => x.id === id), j = i + d;
    if (i < 0 || j < 0 || j >= list.length) return;
    const next = [...list]; next[i] = list[j]!; next[j] = list[i]!;
    void run('reorder', () => api.services.reorder({ projectId, services: next.map((x) => ({ id: x.id, expectedRevision: x.revision })) }), { onFail: defs.reload });
  };

  return <div className="columns">
    <aside aria-label="服务" style={{ flex: '1 1 220px', maxWidth: 260, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
      <h2 className="caption muted" style={{ fontWeight: 500, padding: '0 4px 6px' }}>服务</h2>
      {defs.error && <LoadError message={errorText(defs.error)} onRetry={defs.reload} />}
      {list.map((d, i) => {
        const rt = runtime.map.get(d.id);
        const st = rt?.orphans.length ? { tone: 'warn' as Tone, text: '上次运行遗留' } : rt ? runStatus(rt.run) : { tone: '' as Tone, text: '…' };
        return <div key={d.id} className="service-item">
          <button type="button" className="target-btn" aria-current={current?.id === d.id} onClick={() => setSelected(d.id)}>
            <span className="ellipsis" style={{ fontSize: 13, fontWeight: 500, maxWidth: '100%' }}>{d.name}</span>
            <span className="caption muted" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span className={`status-dot ${st.tone}`} />{st.text}{d.ports.length > 0 && <span className="mono">· {d.ports.join(', ')}</span>}</span>
          </button>
          {list.length > 1 && <span className="service-move">
            <button type="button" className="btn btn-xs btn-ghost btn-icon" aria-label={`上移 ${d.name}`} disabled={i === 0 || pending.reorder} onClick={() => move(d.id, -1)}><Icon name="chevronUp" size={14} /></button>
            <button type="button" className="btn btn-xs btn-ghost btn-icon" aria-label={`下移 ${d.name}`} disabled={i === list.length - 1 || pending.reorder} onClick={() => move(d.id, 1)}><Icon name="chevronDown" size={14} /></button>
          </span>}
        </div>;
      })}
      <button type="button" className="btn btn-sm btn-secondary" style={{ marginTop: 8 }} onClick={() => setEditing('new')}><Icon name="plus" size={14} />新建服务</button>
      <p className="caption muted" style={{ margin: '8px 4px 0' }}>命令用你的登录 shell（zsh／bash）运行，会读取 .zshrc。打开应用时不会自动启动任何服务。</p>
    </aside>
    <div style={{ flex: '999 1 560px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
      {!defs.data && !defs.error && <Skeleton rows={3} />}
      {defs.data && !current && <div className="empty card"><Icon name="server" size={40} /><p>这个项目还没有本地服务</p>
        <button type="button" className="btn btn-sm btn-primary" onClick={() => setEditing('new')}><Icon name="plus" size={14} />新建服务</button></div>}
      {current && <div key={current.id} className="swap-in stack-16"><ServiceView def={current} rt={runtime.map.get(current.id)} archived={archived}
        onEdit={() => setEditing(current)} onReload={() => { defs.reload(); runtime.reload(); }} /></div>}
    </div>
    {editing && <ServiceDialog projectId={projectId} def={editing === 'new' ? undefined : list.find((d) => d.id === editing.id) ?? editing}
      running={editing !== 'new' && !!runtime.map.get(editing.id) && active(runtime.map.get(editing.id)!.run)}
      onClose={() => setEditing(undefined)} onSaved={(id) => { setSelected(id); setEditing(undefined); }} onReload={defs.reload} />}
  </div>;
}

function ServiceView({ def, rt, archived, onEdit, onReload }: { def: ServiceDefinition; rt?: ServiceRuntime; archived: boolean; onEdit: () => void; onReload: () => void }) {
  const { run, pending } = useAction();
  const [confirm, setConfirm] = useState<{ kind: 'delete' } | { kind: 'release'; runId: string }>();
  const [logTab, setLogTab] = useState<string | null>(null);
  const r = rt?.run ?? { state: 'idle' as const };
  const st = runStatus(r);
  const orphans = rt?.orphans ?? [];
  const isActive = active(r);
  const blocked = archived || orphans.length > 0;
  const actionRuns = new Map((rt?.actions ?? []).map((a) => [a.actionId, a.run]));
  const actionBusy = [...actionRuns.values()].some(active);
  const anyPending = pending.start || pending.stop || pending.restart;
  const call = (key: string, action: () => Promise<Result<ServiceRuntime>>, success?: string) => run(key, action, { success, onFail: onReload });
  const svc = { serviceId: def.id };
  // Tabs only list actions that have output this session, plus the one just started.
  const logActions = def.actions.filter((a) => actionRuns.has(a.id) || a.id === logTab);

  return <>
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="title-row" style={{ flexWrap: 'wrap', gap: 12 }}>
        <div className="grow" style={{ minWidth: 0 }}>
          <h2 className="card-title ellipsis">{def.name}</h2>
          <p className="caption muted" style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
            <span className={`status-dot ${st.tone}`} />{st.text}
            {(r.state === 'running' || r.state === 'stopping' || r.state === 'stop_failed') && <span className="mono">· PID {r.pid} · {clock(r.startedAt)} 启动</span>}
            {(r.state === 'stopped' || r.state === 'exited') && <span>· {clock(r.endedAt)} 结束</span>}
          </p>
        </div>
        <div className="head-actions">
          {!isActive && <button type="button" className="btn btn-sm btn-primary" disabled={blocked || anyPending}
            title={archived ? '项目已归档，不能启动' : orphans.length ? '先处理上次运行遗留的进程' : undefined}
            onClick={() => void call('start', () => api.services.start(svc))}>{pending.start ? <Spinner /> : <Icon name="play" size={14} />}启动</button>}
          {isActive && <button type="button" className="btn btn-sm btn-secondary" disabled={r.state === 'stopping' || anyPending}
            onClick={() => void call('stop', () => api.services.stop(svc))}>{pending.stop || r.state === 'stopping' ? <Spinner /> : <Icon name="square" size={14} />}{r.state === 'stop_failed' ? '再次停止' : '停止'}</button>}
          {r.state === 'running' && <button type="button" className="btn btn-sm btn-secondary" disabled={anyPending || archived}
            onClick={() => void call('restart', () => api.services.restart(svc))}>{pending.restart ? <Spinner /> : <Icon name="rotate" size={14} />}重启</button>}
          <button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label="编辑服务" title="编辑" onClick={onEdit}><Icon name="pencil" size={14} /></button>
          <button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label="删除服务" title="删除" onClick={() => setConfirm({ kind: 'delete' })}><Icon name="trash" size={14} /></button>
        </div>
      </div>

      {archived && <Notice tone="info">项目已归档，服务不能启动；正在运行的仍可以停止。</Notice>}
      {orphans.map((o) => <Notice key={o.runId} tone="warning" actions={<>
        <button type="button" className="btn btn-sm btn-secondary" disabled={pending[`orphan-${o.runId}`]}
          onClick={() => void call(`orphan-${o.runId}`, () => api.services.stopOrphan({ serviceId: def.id, runId: o.runId }), '遗留进程已停止')}>
          {pending[`orphan-${o.runId}`] && <Spinner />}停止遗留进程</button>
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => setConfirm({ kind: 'release', runId: o.runId })}>不再管理</button>
      </>}>
        上次运行遗留的{o.actionId ? `操作“${def.actions.find((a) => a.id === o.actionId)?.name ?? '已删除的操作'}”` : '进程'}还在运行
        <span className="mono">（PID {o.pid}，{new Date(o.startedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 启动）</span>。处理之前不能再次启动。
      </Notice>)}
      {r.state === 'start_failed' && <Notice tone="error">{startFailure[r.reason]}{r.message && <span className="mono" style={{ display: 'block', fontSize: 12, marginTop: 2 }}>{r.message}</span>}</Notice>}
      {r.state === 'stop_failed' && <Notice tone="error">强制结束后仍有进程没有退出，可以再停止一次。</Notice>}

      <dl className="props service-props">
        <dt>运行目录</dt><dd className="mono ellipsis" title={def.directory}>{def.directory}</dd>
        <dt>启动命令</dt><dd><pre className="cmd">{def.startCommand}</pre></dd>
        <dt>停止命令</dt><dd>{def.stopCommand ? <pre className="cmd">{def.stopCommand}</pre> : <span className="muted">未设置，直接发送停止信号</span>}</dd>
        <dt>端口</dt><dd>{def.ports.length === 0 ? <span className="muted">未设置</span> : <span className="field-row" style={{ gap: 6 }}>
          {def.ports.map((p) => { const ps = rt?.ports.find((x) => x.port === p); const s = ps ? portStatus(ps, r.state === 'running') : { tone: '' as Tone, text: '检查中' };
            return <span key={p} className="badge badge-outline port-badge"><span className={`status-dot ${s.tone}`} /><span className="mono">{p}</span>{s.text}</span>; })}
        </span>}</dd>
      </dl>
    </div>

    {def.actions.length > 0 && <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="card-head"><h3 className="card-title">自定义操作</h3>{actionBusy && <span className="caption muted">同一服务一次只能执行一个操作</span>}</div>
      <div className="field-row">
        {def.actions.map((a) => {
          const ar = actionRuns.get(a.id);
          const running = !!ar && active(ar);
          const key = `action-${a.id}`;
          const as = !ar || running ? undefined : ar.state === 'exited' && ar.exitCode === 0 ? { tone: '' as Tone, text: '完成' } : runStatus(ar);
          return running
            ? <button key={a.id} type="button" className="btn btn-sm btn-secondary" disabled={pending[key] || ar.state === 'stopping'}
              onClick={() => void call(key, () => api.services.abortAction({ serviceId: def.id, actionId: a.id }))}><Spinner />{a.name} · 中止</button>
            : <button key={a.id} type="button" className="btn btn-sm btn-secondary" disabled={blocked || actionBusy || pending[key]} title={a.command}
              onClick={async () => { const ok = await call(key, () => api.services.runAction({ serviceId: def.id, actionId: a.id })); if (ok) setLogTab(a.id); }}>
              {pending[key] ? <Spinner /> : <Icon name="play" size={14} />}{a.name}{as && <span className={`caption ${as.tone === 'bad' ? 'danger-text' : 'muted'}`}>{as.text}</span>}</button>;
        })}
      </div>
    </div>}

    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="tabs" role="tablist" aria-label="日志">
        <button type="button" role="tab" className="tab" aria-selected={logTab === null} onClick={() => setLogTab(null)}>服务输出</button>
        {logActions.map((a) => <button key={a.id} type="button" role="tab" className="tab" aria-selected={logTab === a.id} onClick={() => setLogTab(a.id)}>{a.name}</button>)}
      </div>
      <LogView key={`${def.id}:${logTab ?? ''}`} serviceId={def.id} actionId={logTab} />
    </div>

    {confirm?.kind === 'delete' && <DeleteDialog def={def} running={isActive || orphans.length > 0} onClose={() => setConfirm(undefined)} onReload={onReload} />}
    {confirm?.kind === 'release' && <Dialog title="不再管理这个进程？" description="进程会继续运行，但工作台不再记录它，之后也无法从这里停止。需要时请自己在终端或活动监视器里结束它。"
      onClose={() => setConfirm(undefined)} footer={<>
        <button type="button" className="btn btn-sm btn-ghost" data-close onClick={() => setConfirm(undefined)}>取消</button>
        <button type="button" className="btn btn-sm btn-strong" disabled={pending.release} onClick={async () => {
          const id = confirm.runId; setConfirm(undefined);
          await call('release', () => api.services.releaseOrphan({ serviceId: def.id, runId: id }), '已不再管理这个进程');
        }}>不再管理</button></>} />}
  </>;
}

const MAX_LINES = 3000;
// Colour codes are kept by the core; the view shows plain text.
const plain = (text: string) => text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');

function LogView({ serviceId, actionId }: { serviceId: string; actionId: string | null }) {
  const [log, setLog] = useState<{ runId: string | null; entries: ServiceLogEntry[]; truncated: boolean; failed?: string }>({ runId: null, entries: [], truncated: false });
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    let close: (() => Promise<void>) | undefined, gone = false;
    void api.services.openLog({ serviceId, actionId }, (batch) => {
      if (gone) return;
      setLog((cur) => {
        // A new run starts from an empty view (SERVICE-R9).
        const base = batch.reset || batch.runId !== cur.runId ? [] : cur.entries;
        const merged = [...base, ...batch.entries];
        const over = merged.length > MAX_LINES;
        return { runId: batch.runId, entries: over ? merged.slice(-MAX_LINES) : merged, truncated: (batch.reset ? false : cur.truncated) || over };
      });
    }).then((r) => {
      if (gone) { if (r.ok) void r.value.close(); return; }
      setLoading(false);
      if (!r.ok) { setLog((cur) => ({ ...cur, failed: errorText(r.error) })); return; }
      close = r.value.close;
      const snap = r.value.snapshot;
      // Batches may land before the snapshot; the client already de-duplicates, so only adopt a newer run.
      if (snap) setLog((cur) => cur.runId && cur.runId !== snap.runId ? cur
        : { runId: snap.runId, entries: mergeBySeq(snap.entries, cur.runId === snap.runId ? cur.entries : []).slice(-MAX_LINES), truncated: snap.truncated });
    });
    return () => { gone = true; void close?.(); };
  }, [serviceId, actionId]);

  useEffect(() => { if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight; }, [log.entries]);

  const q = query.trim().toLowerCase();
  const shown = useMemo(() => q ? log.entries.filter((e) => plain(e.text).toLowerCase().includes(q)) : log.entries, [log.entries, q]);
  return <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
    <div className="field-row">
      <label className="search grow"><Icon name="search" size={14} /><input className="input" placeholder="在当前输出里查找" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="查找日志" /></label>
      {log.entries.length > 0 && <span className="caption muted num">{q ? `${shown.length} / ` : ''}{log.entries.length} 行</span>}
    </div>
    {log.failed && <Notice tone="error">{log.failed}</Notice>}
    {log.truncated && <p className="caption muted">较早的输出已丢弃，只显示最近的部分。</p>}
    <div ref={box} className="log-view" data-selectable onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}>
      {loading ? <span className="muted">读取中…</span>
        : !log.runId ? <span className="muted">尚无输出</span>
        : shown.length === 0 ? <span className="muted">{q ? '没有匹配的行' : '还没有输出'}</span>
        : shown.map((e) => <div key={e.seq} className={`log-line ${e.stream}`}>{plain(e.text) || ' '}{e.lineTruncated && <span className="badge badge-outline" style={{ marginLeft: 6 }}>已截断</span>}</div>)}
    </div>
  </div>;
}

function mergeBySeq(a: ServiceLogEntry[], b: ServiceLogEntry[]): ServiceLogEntry[] {
  const seen = new Map<number, ServiceLogEntry>();
  for (const e of [...a, ...b]) seen.set(e.seq, e);
  return [...seen.values()].sort((x, y) => x.seq - y.seq);
}

function DeleteDialog({ def, running, onClose, onReload }: { def: ServiceDefinition; running: boolean; onClose: () => void; onReload: () => void }) {
  const { run, pending } = useAction();
  return <Dialog title={`删除“${def.name}”？`} description={running ? '服务还在运行或有遗留进程，请先停止后再删除。' : '服务配置和它的自定义操作都会删除，不影响运行目录里的文件。'}
    onClose={onClose} footer={<>
      <button type="button" className="btn btn-sm btn-ghost" data-close onClick={onClose}>取消</button>
      <button type="button" className="btn btn-sm btn-danger" disabled={running || pending.delete} onClick={async () => {
        const ok = await run('delete', () => api.services.delete({ id: def.id, expectedRevision: def.revision }), { success: '服务已删除', onFail: onReload });
        if (ok) onClose();
      }}>{pending.delete && <Spinner />}删除</button></>} />;
}

interface ActionDraft { id: string; name: string; command: string }

function parsePorts(text: string): number[] | string {
  const parts = text.split(/[\s,，]+/).filter(Boolean);
  const ports = parts.map(Number);
  if (ports.some((p) => !Number.isInteger(p) || p < 1 || p > 65535)) return '端口需要是 1—65535 的整数。';
  if (new Set(ports).size !== ports.length) return '端口不能重复。';
  if (ports.length > 16) return '最多 16 个端口。';
  return ports;
}

function ServiceDialog({ projectId, def, running, onClose, onSaved, onReload }: { projectId: string; def?: ServiceDefinition; running: boolean;
  onClose: () => void; onSaved: (id: string) => void; onReload: () => void }) {
  const toast = useToast();
  const { run, pending } = useAction();
  // The create id is generated once so a retry can never create a second service.
  const [id] = useState(() => def?.id ?? newTaskId());
  const [openedRevision] = useState(def?.revision);
  const [name, setName] = useState(def?.name ?? '');
  const [start, setStart] = useState(def?.startCommand ?? '');
  const [stop, setStop] = useState(def?.stopCommand ?? '');
  const [ports, setPorts] = useState(def?.ports.join(', ') ?? '');
  const [actions, setActions] = useState<ActionDraft[]>(def?.actions.map((a) => ({ ...a })) ?? []);
  const [dir, setDir] = useState<{ selectionId: string; displayPath: string }>();
  const [problem, setProblem] = useState<string>();
  const [creating, setCreating] = useState(false);
  const stale = def && openedRevision !== undefined && def.revision !== openedRevision;

  const choose = async () => {
    const r = await run('choose', () => api.services.chooseDirectory({ projectId }));
    if (r && !r.canceled && r.selectionId && r.displayPath) setDir({ selectionId: r.selectionId, displayPath: r.displayPath });
  };
  const setAction = (i: number, patch: Partial<ActionDraft>) => setActions((list) => list.map((a, j) => j === i ? { ...a, ...patch } : a));

  const save = async () => {
    const parsed = parsePorts(ports);
    const cleanActions: ServiceAction[] = actions.filter((a) => a.name.trim() || a.command.trim()).map((a) => ({ id: a.id, name: a.name.trim(), command: a.command }));
    const issue = !name.trim() ? '请填写服务名称。' : !start.trim() ? '请填写启动命令。' : !def && !dir ? '请选择运行目录。'
      : typeof parsed === 'string' ? parsed : cleanActions.some((a) => !a.name || !a.command.trim()) ? '每个自定义操作都需要名称和命令。' : undefined;
    setProblem(issue);
    if (issue || typeof parsed === 'string') return;
    const stopCommand = stop.trim() ? stop : null;

    if (!def) {
      if (creating) return;
      setCreating(true);
      const r = await api.services.create({ id, projectId, name: name.trim(), startCommand: start, stopCommand, directorySelectionId: dir!.selectionId, ports: parsed, actions: cleanActions });
      setCreating(false);
      if (r.ok) { toast('success', '服务已创建'); onSaved(id); return; }
      if (r.error.code === 'SELECTION_EXPIRED') { setDir(undefined); setProblem('目录选择已失效，请重新选择运行目录。'); return; }
      // An unknown outcome is checked by id, never resent blindly.
      if (r.error.code === 'OUTCOME_UNKNOWN' || r.error.code === 'SERVICE_ALREADY_EXISTS') {
        const check = await api.services.list({ projectId });
        if (check.ok && check.value.some((s) => s.id === id)) { toast('success', '服务已创建'); onSaved(id); return; }
      }
      setProblem(errorText(r.error)); onReload(); return;
    }

    const changes: Record<string, unknown> = {};
    if (name.trim() !== def.name) changes.name = name.trim();
    if (start !== def.startCommand) changes.startCommand = start;
    if (stopCommand !== def.stopCommand) changes.stopCommand = stopCommand;
    if (dir) changes.directorySelectionId = dir.selectionId;
    if (parsed.join(',') !== def.ports.join(',')) changes.ports = parsed;
    if (JSON.stringify(cleanActions) !== JSON.stringify(def.actions)) changes.actions = cleanActions;
    if (Object.keys(changes).length === 0) { onClose(); return; }
    const r = await run('save', () => api.services.update({ id: def.id, expectedRevision: def.revision, changes }), { onFail: onReload });
    if (r) { toast('success', running ? '已保存，重启服务后生效' : '已保存'); onSaved(def.id); }
    else if (dir) setDir(undefined);
  };

  return <Dialog wide title={def ? '编辑服务' : '新建服务'} onClose={onClose} footer={<>
    <button type="button" className="btn btn-sm btn-ghost" data-close onClick={onClose}>取消</button>
    <button type="button" className="btn btn-sm btn-primary" disabled={pending.save || pending.choose || creating} onClick={() => void save()}>{(pending.save || creating) && <Spinner />}{def ? '保存' : '创建'}</button>
  </>}>
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {stale && <Notice tone="warning">这个服务刚在其他地方改过。保存会以你现在填写的内容为准。</Notice>}
      {running && <Notice tone="info">服务正在运行，修改会在下次启动或重启后生效。</Notice>}
      <div className="field"><label className="field-label" htmlFor="svc-name">名称</label>
        <input id="svc-name" className="input full" maxLength={80} placeholder="例如：前端开发服务器" value={name} onChange={(e) => setName(e.target.value)} /></div>
      <div className="field"><span className="field-label">运行目录</span>
        <div className="field-row">
          <span className="mono ellipsis grow" style={{ fontSize: 13, minWidth: 0 }} title={dir?.displayPath ?? def?.directory}>{dir?.displayPath ?? def?.directory ?? <span className="muted">还没有选择</span>}</span>
          <button type="button" className="btn btn-sm btn-secondary" disabled={pending.choose} onClick={() => void choose()}>{pending.choose ? <Spinner /> : <Icon name="folder" size={14} />}{def || dir ? '更换' : '选择目录'}</button>
        </div></div>
      <div className="field"><label className="field-label" htmlFor="svc-start">启动命令</label>
        <textarea id="svc-start" className="textarea code-area cmd-input" placeholder="npm run dev" value={start} onChange={(e) => setStart(e.target.value)} spellCheck={false} /></div>
      <div className="field"><label className="field-label" htmlFor="svc-stop">停止命令（可选）</label>
        <textarea id="svc-stop" className="textarea code-area cmd-input" placeholder="不填时直接发送停止信号；docker compose up -d 这类会脱离的命令需要填写" value={stop} onChange={(e) => setStop(e.target.value)} spellCheck={false} /></div>
      <div className="field"><label className="field-label" htmlFor="svc-ports">端口（可选）</label>
        <input id="svc-ports" className="input full mono" placeholder="3000, 5173" value={ports} onChange={(e) => setPorts(e.target.value)} />
        <span className="caption muted">只检查本机端口是否在监听。SSH 隧道填本地转发的端口。</span></div>
      <div className="field"><span className="field-label">自定义操作</span>
        {actions.map((a, i) => <div key={a.id} className="field-row" style={{ flexWrap: 'nowrap' }}>
          <input className="input" style={{ flex: '0 0 140px' }} aria-label="操作名称" placeholder="名称" maxLength={80} value={a.name} onChange={(e) => setAction(i, { name: e.target.value })} />
          <input className="input mono grow" style={{ minWidth: 0 }} aria-label="操作命令" placeholder="npm run build" value={a.command} onChange={(e) => setAction(i, { command: e.target.value })} spellCheck={false} />
          <button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label="删除这个操作" onClick={() => setActions((list) => list.filter((_, j) => j !== i))}><Icon name="x" size={14} /></button>
        </div>)}
        <div><button type="button" className="btn btn-xs btn-ghost" disabled={actions.length >= 32} onClick={() => setActions((list) => [...list, { id: newTaskId(), name: '', command: '' }])}><Icon name="plus" size={12} />添加操作</button></div>
      </div>
      {problem && <Notice tone="error">{problem}</Notice>}
    </div>
  </Dialog>;
}
