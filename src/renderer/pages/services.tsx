import { legacyServiceTunnel, tunnelLaunch } from '../../contracts/service-tunnel';
import { ServiceTunnelFields, parseTunnelDraft, tunnelDraft } from '../components/service-tunnel-fields';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { PRODUCT_NAME } from '../../contracts/product';
import { newTaskId } from '../../contracts/result';
import type { Result } from '../../contracts/result';
import type { PackageScript, ServiceAction, ServiceBackgroundState, ServiceDefinition, ServiceEnvironment, ServiceKind, ServiceLogEntry, ServicePortStatus, ServiceRunState, ServiceRuntime } from '../../contracts/services';
import { api, errorText } from '../lib/bridge';
import { ansiSpans, lineInfo } from '../lib/log-format';
import type { LogLevel } from '../lib/log-format';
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

/** SERVICE-R39: the command in flight first, then a failed last start/stop, then what the ports or status command say. */
export function backgroundStatus(bg: ServiceBackgroundState): { tone: Tone; text: string } {
  if (bg.phase !== 'idle') return { tone: 'warn', text: bg.phase === 'starting' ? '正在启动' : bg.phase === 'stopping' ? '正在停止' : '正在检查' };
  const last = bg.last;
  if (last && last.command !== 'status' && (last.timedOut || last.exitCode !== 0)) {
    const what = last.command === 'start' ? '启动命令' : '停止命令';
    return { tone: 'bad', text: last.timedOut ? `${what}未结束` : `${what}失败（退出码 ${last.exitCode ?? '未知'}）` };
  }
  switch (bg.status) {
    case 'running': return { tone: 'ok', text: '运行中' };
    case 'partial': return { tone: 'warn', text: '部分端口未监听' };
    case 'stopped': return { tone: '', text: '未运行' };
    case 'unknown': return { tone: '', text: bg.checkedAt ? '状态未知' : '检查中' };
  }
}
/** One status line for any service, used by the list, the detail view and the dock. */
export function serviceStatus(rt: ServiceRuntime): { tone: Tone; text: string } {
  if (rt.orphans.length) return { tone: 'warn', text: '上次运行遗留' };
  if (!rt.background && rt.run.state === 'idle' && rt.ports.some(p => p.state === 'listening')) return { tone: 'warn', text: '端口已占用' };
  return rt.background ? backgroundStatus(rt.background) : runStatus(rt.run);
}
/** Whether the stop button applies: an owned foreground run, or a background service that looks up. */
export const serviceRunning = (rt: ServiceRuntime) =>
  rt.background ? rt.background.status === 'running' || rt.background.status === 'partial' : active(rt.run);

const startFailure: Record<Extract<ServiceRunState, { state: 'start_failed' }>['reason'], string> = {
  directory_missing: '运行目录不存在了，请在编辑里重新选择目录。',
  shell_unsupported: '登录 shell 不是 zsh 或 bash，无法启动。',
  spawn_failed: '进程没能启动。',
  identity_permission: 'SSH 私钥文件权限异常，已停止启动。',
  ssh_file_missing: 'SSH 私钥或配置文件不可用，已停止启动。',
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

/** KTD7: port and status checks only run while a visible window watches the project. */
export function useStatusWatch(projectId: string | null, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    let close: (() => Promise<void>) | undefined, gone = false;
    void api.services.watchStatus({ projectId }).then((r) => { if (!r.ok) return; if (gone) void r.value.close(); else close = r.value.close; });
    return () => { gone = true; void close?.(); };
  }, [projectId, enabled]);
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

  useStatusWatch(projectId);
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
        const st = rt ? serviceStatus(rt) : { tone: '' as Tone, text: '…' };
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
      <p className="caption muted" style={{ margin: '8px 4px 0' }}>命令使用你登录 shell（zsh／bash）的环境，包括 .zshrc 里设置的 PATH；.zshrc 里的函数和别名不能直接用。</p>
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

export function ServiceView({ def, rt, archived, onEdit, onReload }: { def: ServiceDefinition; rt?: ServiceRuntime; archived: boolean; onEdit: () => void; onReload: () => void }) {
  const { run, pending } = useAction();
  const [confirm, setConfirm] = useState<{ kind: 'delete' } | { kind: 'release'; runId: string }>();
  const [logTab, setLogTab] = useState<string | null>(null);
  const r = rt?.run ?? { state: 'idle' as const };
  const bg = def.kind === 'background' ? rt?.background ?? null : null;
  const st = rt ? serviceStatus(rt) : runStatus(r);
  const orphans = rt?.orphans ?? [];
  const isActive = active(r);
  const blocked = archived || orphans.length > 0;
  const bgBusy = !!bg && bg.phase !== 'idle';
  const actionRuns = new Map((rt?.actions ?? []).map((a) => [a.actionId, a.run]));
  const actionBusy = [...actionRuns.values()].some(active);
  const anyPending = pending.start || pending.stop || pending.restart || pending.status || bgBusy;
  const call = (key: string, action: () => Promise<Result<ServiceRuntime>>, success?: string) => run(key, action, { success, onFail: onReload });
  const svc = { serviceId: def.id };
  const tunnel = configuredTunnel(def);
  // Tabs only list actions that have output this session, plus the one just started.
  const logActions = def.actions.filter((a) => actionRuns.has(a.id) || a.id === logTab);

  return <>
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="title-row" style={{ flexWrap: 'wrap', gap: 12 }}>
        <div className="grow" style={{ flexBasis: 260, minWidth: 0 }}>
          <h2 className="card-title ellipsis">{def.name}</h2>
          <p className="caption muted" style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
            <span className={`status-dot ${st.tone}`} />{st.text}
            {(r.state === 'running' || r.state === 'stopping' || r.state === 'stop_failed') && <span className="mono">· PID {r.pid} · {clock(r.startedAt)} 启动</span>}
            {(r.state === 'stopped' || r.state === 'exited') && <span>· {clock(r.endedAt)} 结束</span>}
            {def.autoStart && <span>· 随软件启动</span>}
            {bg && <span>· 后台服务{bg.checkedAt ? ` · ${clock(bg.checkedAt)} 检查` : ''}</span>}
          </p>
          {rt?.recoveryMessage && <p className="caption" role="status" style={{ marginTop: 4, overflowWrap: 'anywhere' }}>{rt.recoveryMessage}</p>}
          {rt?.startupMessage && <p className="caption muted" style={{ marginTop: 6 }}>
            {r.state === 'start_failed' && rt.startupMessage === r.message ? '本次随软件启动未通过前置检查，已停止自动重试。' : rt.startupMessage}
          </p>}
        </div>
        {bg ? <div className="head-actions">
          <button type="button" className="btn btn-sm btn-primary" disabled={blocked || anyPending}
            title={archived ? '项目已归档，不能启动' : bg.status === 'running' ? '已经在运行；仍可再次执行启动命令' : undefined}
            onClick={() => void call('start', () => api.services.start(svc))}>{pending.start || bg.phase === 'starting' ? <Spinner /> : <Icon name="play" size={14} />}启动</button>
          <button type="button" className="btn btn-sm btn-secondary" disabled={anyPending}
            onClick={() => void call('stop', () => api.services.stop(svc))}>{pending.stop || bg.phase === 'stopping' ? <Spinner /> : <Icon name="square" size={14} />}停止</button>
          <button type="button" className="btn btn-sm btn-secondary" disabled={anyPending || archived}
            onClick={() => void call('restart', () => api.services.restart(svc))}>{pending.restart ? <Spinner /> : <Icon name="rotate" size={14} />}重启</button>
          {def.statusCommand && <button type="button" className="btn btn-sm btn-ghost" disabled={anyPending}
            onClick={() => void call('status', () => api.services.checkStatus(svc))}>{pending.status || bg.phase === 'checking' ? <Spinner /> : <Icon name="info" size={14} />}查看状态</button>}
          <button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label="编辑服务" title="编辑" onClick={onEdit}><Icon name="pencil" size={14} /></button>
          <button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label="删除服务" title="删除" onClick={() => setConfirm({ kind: 'delete' })}><Icon name="trash" size={14} /></button>
        </div> : <div className="head-actions">
          {!isActive && <button type="button" className="btn btn-sm btn-primary" disabled={blocked || anyPending}
            title={archived ? '项目已归档，不能启动' : orphans.length ? '先处理上次运行遗留的进程' : undefined}
            onClick={() => void call('start', () => api.services.start(svc))}>{pending.start ? <Spinner /> : <Icon name="play" size={14} />}启动</button>}
          {(isActive || rt?.retryPending) && <button type="button" className="btn btn-sm btn-secondary" disabled={r.state === 'stopping' || anyPending}
            onClick={() => void call('stop', () => api.services.stop(svc))}>{pending.stop || r.state === 'stopping' ? <Spinner /> : <Icon name="square" size={14} />}{!isActive && rt?.retryPending ? '取消自动重启' : r.state === 'stop_failed' ? '再次停止' : '停止'}</button>}
          {r.state === 'running' && <button type="button" className="btn btn-sm btn-secondary" disabled={anyPending || archived}
            onClick={() => void call('restart', () => api.services.restart(svc))}>{pending.restart ? <Spinner /> : <Icon name="rotate" size={14} />}重启</button>}
          <button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label="编辑服务" title="编辑" onClick={onEdit}><Icon name="pencil" size={14} /></button>
          <button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label="删除服务" title="删除" onClick={() => setConfirm({ kind: 'delete' })}><Icon name="trash" size={14} /></button>
        </div>}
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
      {r.state === 'start_failed' && <Notice tone="error">{startFailure[r.reason]}{r.message && <span className="mono" style={{ display: 'block', fontSize: 12, marginTop: 2, overflowWrap: 'anywhere' }}>{r.message}</span>}</Notice>}
      {r.state === 'stop_failed' && <Notice tone="error">强制结束后仍有进程没有退出，可以再停止一次。</Notice>}
      {bg?.last && bg.last.command !== 'status' && (bg.last.timedOut || bg.last.exitCode !== 0) && <Notice tone="error">
        {bg.last.timedOut ? (bg.last.command === 'start' ? '启动命令 60 秒内没有结束。如果它是一直在前台运行的命令，请在编辑里把类型改为“前台”。' : '停止命令没有按时结束，已终止。')
          : `${bg.last.command === 'start' ? '启动' : '停止'}命令以退出码 ${bg.last.exitCode ?? '未知'} 结束，输出见下方。`}</Notice>}


      <dl className="props service-props">
        {tunnel ? <>
          <dt>SSH 主机</dt><dd className="mono">{tunnel.user && tunnel.user + '@'}{tunnel.host}{tunnel.port && ' · ' + tunnel.port}</dd>
          <dt>转发目标</dt><dd className="mono">{tunnel.targetHost} · {tunnel.targetPort}</dd>
        </> : <><dt>运行目录</dt><dd className="mono service-directory" title={def.directory}>{def.directory}</dd>
        <dt>启动命令</dt><dd><pre className="cmd">{def.startCommand}</pre></dd>
        <dt>停止命令</dt><dd>{def.stopCommand ? <pre className="cmd">{def.stopCommand}</pre> : <span className="muted">未设置，直接发送停止信号</span>}</dd>
        {def.kind === 'background' && <><dt>状态命令</dt><dd>{def.statusCommand ? <pre className="cmd">{def.statusCommand}</pre> : <span className="muted">未设置，按端口判断</span>}</dd></>}
        {def.environment.variables.length > 0 && <><dt>环境变量</dt><dd className="field-row" style={{ gap: 6 }}>
          {def.environment.variables.map((v) => <span key={v.name} className="badge badge-outline mono" title="值不在这里显示">{v.name}</span>)}</dd></>}
        {def.environment.path.length > 0 && <><dt>PATH</dt><dd className="field-row" style={{ gap: 6 }}>
          {def.environment.path.map((entry) => <span key={entry} className="badge badge-outline mono">{entry}</span>)}<span className="caption muted">加在前面</span></dd></>}
        </>}
        <dt>{tunnel ? '本地转发端口' : '端口'}</dt><dd>{def.ports.length === 0 ? <span className="muted">未设置</span> : <span className="field-row" style={{ gap: 6 }}>
          {def.ports.map((p) => { const ps = rt?.ports.find((x) => x.port === p); const s = ps ? portStatus(ps, bg ? bg.status !== 'stopped' : r.state === 'running') : { tone: '' as Tone, text: '检查中' };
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
const LEVELS: [LogLevel | null, string][] = [[null, '全部'], ['warn', '警告'], ['error', '错误']];

function LogView({ serviceId, actionId }: { serviceId: string; actionId: string | null }) {
  const [log, setLog] = useState<{ runId: string | null; entries: ServiceLogEntry[]; truncated: boolean; failed?: string }>({ runId: null, entries: [], truncated: false });
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [level, setLevel] = useState<LogLevel | null>(null);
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
  // "警告" keeps errors too: it means "warnings and worse".
  const shown = useMemo(() => q || level ? log.entries.filter((e) => {
    const info = lineInfo(e);
    return (!level || info.level === 'error' || info.level === level) && (!q || info.plain.toLowerCase().includes(q));
  }) : log.entries, [log.entries, q, level]);
  const filtered = q !== '' || level !== null;
  return <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
    <div className="field-row">
      <label className="search grow"><Icon name="search" size={14} /><input className="input" placeholder="在当前输出里查找" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="查找日志" /></label>
      <div className="segmented" role="group" aria-label="日志级别">
        {LEVELS.map(([value, text]) => <button key={text} type="button" aria-pressed={level === value} onClick={() => setLevel(value)}>{text}</button>)}
      </div>
      {log.entries.length > 0 && <span className="caption muted num" title={`最多显示最近 ${MAX_LINES} 行；每次运行在内存中最多保留 5000 行或 2 MB`}>{filtered ? `${shown.length} / ` : ''}{log.entries.length} 行{log.entries.length >= MAX_LINES ? `（最近 ${MAX_LINES} 行）` : ''}</span>}
    </div>
    {log.failed && <Notice tone="error">{log.failed}</Notice>}
    {log.truncated && <p className="caption muted">较早的输出已丢弃，只显示最近的部分。</p>}
    <div ref={box} className="log-view" data-selectable onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}>
      {loading ? <span className="muted">读取中…</span>
        : !log.runId ? <span className="muted">尚无输出</span>
        : shown.length === 0 ? <span className="muted">{filtered ? '没有匹配的行' : '还没有输出'}</span>
        : shown.map((e) => <LogLine key={e.seq} entry={e} />)}
    </div>
  </div>;
}

// Entries never change once received, so a new batch only renders its own rows.
const LogLine = memo(function LogLine({ entry }: { entry: ServiceLogEntry }) {
  const info = lineInfo(entry);
  const [open, setOpen] = useState(false);
  const cls = `log-line ${entry.stream}${info.level ? ` level-${info.level}` : ''}`;
  const cut = entry.lineTruncated && <span className="badge badge-outline" style={{ marginLeft: 6 }}>已截断</span>;
  if (info.json) {
    const { msg, message, ...rest } = info.json;
    const text = typeof msg === 'string' ? msg : typeof message === 'string' ? message : null;
    return <div className={`${cls} json`}>
      <button type="button" className="log-fold" aria-expanded={open} aria-label={open ? '收起' : '展开'} onClick={() => setOpen(!open)}>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} /></button>
      {open ? JSON.stringify(info.json, null, 2)
        : <>{text !== null && <span className="log-msg">{text} </span>}<span className="muted">{JSON.stringify(text === null ? info.json : rest)}</span></>}
      {cut}</div>;
  }
  return <div className={cls}>{entry.text ? ansiSpans(entry.text).map((span, i) => span.className || span.style
    ? <span key={i} className={span.className} style={span.style}>{span.text}</span> : span.text) : ' '}{cut}</div>;
});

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
interface VariableDraft { key: string; name: string; value: string }

/** Mirrors `serviceEnvironmentSchema` so the dialog can point at the problem before saving. */
function parseEnvironment(variables: VariableDraft[], pathText: string): ServiceEnvironment | string {
  const filled = variables.filter((v) => v.name.trim() || v.value);
  const names = filled.map((v) => v.name.trim());
  const bad = names.find((n) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(n));
  if (bad !== undefined) return bad ? `变量名“${bad}”只能包含字母、数字和下划线，且不能以数字开头。` : '每个环境变量都需要名称。';
  if (names.includes('PATH')) return '请在“加到 PATH 前面的目录”里添加 PATH 目录。';
  if (names.some((n) => n.startsWith('ELECTRON_'))) return '不能设置 ELECTRON_ 开头的变量。';
  if (new Set(names).size !== names.length) return '环境变量名不能重复。';
  const path = pathText.split('\n').map((line) => line.trim()).filter(Boolean);
  if (path.some((entry) => entry.includes(':'))) return 'PATH 目录不能包含冒号。';
  if (path.length > 16) return '最多 16 个 PATH 目录。';
  return { variables: filled.map((v) => ({ name: v.name.trim(), value: v.value })), path };
}

function parsePorts(text: string): number[] | string {
  const parts = text.split(/[\s,，]+/).filter(Boolean);
  const ports = parts.map(Number);
  if (ports.some((p) => !Number.isInteger(p) || p < 1 || p > 65535)) return '端口需要是 1—65535 的整数。';
  if (new Set(ports).size !== ports.length) return '端口不能重复。';
  if (ports.length > 16) return '最多 16 个端口。';
  return ports;
}

function PackageScriptPicker({ projectId, selectionId, start, onPick }: {
  projectId: string | null; selectionId: string | null; start: string; onPick: (script: PackageScript) => void;
}) {
  const scripts = useLive(() => api.services.listPackageScripts({ projectId, directorySelectionId: selectionId }), [], [projectId, selectionId]);
  if (scripts.error) return <p className="caption muted">{errorText(scripts.error)}</p>;
  if (!scripts.data?.length) return null;
  return <div className="field"><label className="field-label" htmlFor="svc-script">package.json 脚本</label>
    <select className="select" id="svc-script" value={scripts.data.find(script => script.command === start)?.name ?? ''}
      onChange={e => { const script = scripts.data?.find(item => item.name === e.target.value); if (script) onPick(script); }}>
      <option value="" disabled>选择脚本</option>
      {scripts.data.map(script => <option key={script.name} value={script.name}>{script.name}</option>)}
    </select></div>;
}

function configuredTunnel(def?: ServiceDefinition) {
  if (!def || def.tunnel) return def?.tunnel;
  if (def.kind !== 'foreground' || def.stopCommand || def.statusCommand || def.actions.length
    || def.environment.variables.length || def.environment.path.length) return undefined;
  return legacyServiceTunnel(def.startCommand, def.ports);
}

export function ServiceDialog({ projectId, defaultLinkedProjectId = null, projects = [], def, running, onClose, onSaved, onReload }: { projectId: string | null; defaultLinkedProjectId?: string | null; projects?: readonly {id: string; name: string}[]; def?: ServiceDefinition; running: boolean;
  onClose: () => void; onSaved: (id: string) => void; onReload: () => void }) {
  const toast = useToast();
  const { run, pending } = useAction();
  // The create id is generated once so a retry can never create a second service.
  const [id] = useState(() => def?.id ?? newTaskId());
  const [linkedProjectId, setLinkedProjectId] = useState(def ? def.linkedProjectId ?? null : defaultLinkedProjectId);
  const directoryProject = projectId ?? linkedProjectId;
  const [openedRevision] = useState(def?.revision);
  const [name, setName] = useState(def?.name ?? '');
  const [autoStart, setAutoStart] = useState(def?.autoStart ?? false);
  const [initialTunnel] = useState(() => configuredTunnel(def));
  const [isTunnel, setIsTunnel] = useState(!!initialTunnel);
  const [tunnelForm, setTunnelForm] = useState(() => tunnelDraft(initialTunnel));
  const [start, setStart] = useState(def?.startCommand ?? '');
  const [stop, setStop] = useState(def?.stopCommand ?? '');
  const [ports, setPorts] = useState(def?.ports.join(', ') ?? '');
  const [actions, setActions] = useState<ActionDraft[]>(def?.actions.map((a) => ({ ...a })) ?? []);
  const [kind, setKind] = useState<ServiceKind>(def?.kind ?? 'foreground');
  const [status, setStatus] = useState(def?.statusCommand ?? '');
  const [variables, setVariables] = useState<VariableDraft[]>(def?.environment.variables.map((v) => ({ key: newTaskId(), ...v })) ?? []);
  const [pathText, setPathText] = useState(def?.environment.path.join('\n') ?? '');
  const [dir, setDir] = useState<{ selectionId: string; displayPath: string }>();
  const pickedScript = useRef<PackageScript | null>(null);
  const [problem, setProblem] = useState<string>();
  const [creating, setCreating] = useState(false);
  // PROJECT-R32: a new service runs in the project's home directory unless another one is chosen.
  const [home, setHome] = useState<string>();
  useEffect(() => {
    setHome(undefined);
    if (def || !directoryProject) return;
    let gone = false;
    void api.projectDirectory.get({ id: directoryProject }).then((r) => { if (!gone && r.ok && r.value.state === 'ok' && r.value.directory) setHome(r.value.directory); });
    return () => { gone = true; };
  }, [def, directoryProject]);
  const stale = def && openedRevision !== undefined && def.revision !== openedRevision;

  const choose = async () => {
    const r = await run('choose', () => api.services.chooseDirectory({ projectId: directoryProject ?? undefined }));
    if (r && !r.canceled && r.selectionId && r.displayPath) {
      if (pickedScript.current && r.displayPath !== (dir?.displayPath ?? home)) {
        if (name === pickedScript.current.name.slice(0, 80)) setName('');
        if (start === pickedScript.current.command) setStart('');
        pickedScript.current = null;
      }
      setDir({ selectionId: r.selectionId, displayPath: r.displayPath });
    }
  };
  const setAction = (i: number, patch: Partial<ActionDraft>) => setActions((list) => list.map((a, j) => j === i ? { ...a, ...patch } : a));

  const save = async () => {
    const tunnel = isTunnel ? parseTunnelDraft(tunnelForm) : undefined;
    if (typeof tunnel === 'string') { setProblem(tunnel); return; }
    const launch = tunnel ? tunnelLaunch(tunnel) : undefined;
    const startCommand = launch?.startCommand ?? start;
    const runKind = launch?.kind ?? kind;
    const parsed = launch?.ports ?? parsePorts(ports);
    const cleanActions: ServiceAction[] = isTunnel ? [] : actions.filter((a) => a.name.trim() || a.command.trim()).map((a) => ({ id: a.id, name: a.name.trim(), command: a.command }));
    const environment = isTunnel ? { variables: [], path: [] } : parseEnvironment(variables, pathText);
    const statusCommand = runKind === 'background' && status.trim() ? status : null;
    const issue = !name.trim() ? '请填写服务名称。' : !startCommand.trim() ? '请填写启动命令。' : !isTunnel && !def && !dir && !home ? '请选择运行目录。'
      : typeof parsed === 'string' ? parsed : cleanActions.some((a) => !a.name || !a.command.trim()) ? '每个自定义操作都需要名称和命令。'
      : runKind === 'background' && !stop.trim() ? '后台服务需要停止命令。'
      : runKind === 'background' && !statusCommand && parsed.length === 0 ? '后台服务需要端口或状态命令，用来判断它是否在运行。'
      : typeof environment === 'string' ? environment : undefined;
    setProblem(issue);
    if (issue || typeof parsed === 'string' || typeof environment === 'string') return;
    const stopCommand = !isTunnel && stop.trim() ? stop : null;

    if (!def) {
      if (creating) return;
      setCreating(true);
      const r = await api.services.create({ id, projectId, ...(linkedProjectId ? {linkedProjectId} : {}), name: name.trim(), kind: runKind, autoStart, ...(tunnel ? { tunnel } : {}), startCommand, stopCommand, statusCommand,
        directorySelectionId: isTunnel ? null : dir?.selectionId ?? null, ports: parsed, environment, actions: cleanActions });
      setCreating(false);
      if (r.ok) { toast('success', '服务已创建'); onSaved(id); return; }
      if (r.error.code === 'SELECTION_EXPIRED') { setDir(undefined); setProblem('目录选择已失效，请重新选择运行目录。'); return; }
      if (r.error.code === 'VALIDATION_ERROR' && !dir) { setHome(undefined); setProblem(errorText(r.error)); return; }
      // An unknown outcome is checked by id, never resent blindly.
      if (r.error.code === 'OUTCOME_UNKNOWN' || r.error.code === 'SERVICE_ALREADY_EXISTS') {
        const check = await api.services.list({ projectId });
        if (check.ok && check.value.some((s) => s.id === id)) { toast('success', '服务已创建'); onSaved(id); return; }
      }
      setProblem(errorText(r.error)); onReload(); return;
    }

    const changes: Record<string, unknown> = {};
    if (linkedProjectId !== (def.linkedProjectId ?? null)) changes.linkedProjectId = linkedProjectId;
    if (name.trim() !== def.name) changes.name = name.trim();
    if (tunnel && JSON.stringify(tunnel) !== JSON.stringify(def.tunnel)) changes.tunnel = tunnel;
    if (startCommand !== def.startCommand) changes.startCommand = startCommand;
    if (stopCommand !== def.stopCommand) changes.stopCommand = stopCommand;
    if (autoStart !== def.autoStart) changes.autoStart = autoStart;
    if (runKind !== def.kind) changes.kind = runKind;
    if (statusCommand !== def.statusCommand) changes.statusCommand = statusCommand;
    if (JSON.stringify(environment) !== JSON.stringify(def.environment)) changes.environment = environment;
    if (!isTunnel && dir) changes.directorySelectionId = dir.selectionId;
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
    <div className="service-config-body">
      {stale && <Notice tone="warning">这个服务刚在其他地方改过。保存会以你现在填写的内容为准。</Notice>}
      {running && <Notice tone="info">服务正在运行，修改会在下次启动或重启后生效。</Notice>}
      {!def && <div className="segmented" role="group" aria-label="服务配置方式" style={{ alignSelf: 'flex-start' }}>
        <button type="button" aria-pressed={!isTunnel} onClick={() => { setIsTunnel(false); setProblem(undefined); }}>脚本服务</button>
        <button type="button" aria-pressed={isTunnel} onClick={() => { setIsTunnel(true); setProblem(undefined); }}>SSH 隧道</button>
      </div>}
      <div className="field"><label className="field-label" htmlFor="svc-name">名称</label>
        <input id="svc-name" className="input full" maxLength={80} placeholder={isTunnel ? '例如：开发库隧道' : '例如：前端开发服务器'} value={name} onChange={(e) => setName(e.target.value)} /></div>
      {projectId === null && <label className="field"><span className="field-label">关联项目</span>
        <select className="select" value={linkedProjectId ?? ''} onChange={e => setLinkedProjectId(e.target.value || null)}>
          <option value="">不关联项目</option>
          {linkedProjectId && !projects.some(p => p.id === linkedProjectId) && <option value={linkedProjectId}>已归档项目</option>}
          {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select></label>}
      <label className="field-row"><input type="checkbox" checked={autoStart} onChange={e => setAutoStart(e.target.checked)} />随软件启动</label>
      {isTunnel ? <ServiceTunnelFields draft={tunnelForm} change={setTunnelForm} /> : <>
      <div className="field"><span className="field-label">运行目录</span>
        <div className="field-row">
          <span className="mono grow" style={{ fontSize: 13, minWidth: 0, overflowWrap: 'anywhere' }} title={dir?.displayPath ?? def?.directory ?? home}>{dir?.displayPath ?? def?.directory ?? home ?? <span className="muted">还没有选择</span>}
            {!def && !dir && home && <span className="caption muted" style={{ fontFamily: 'var(--font-sans)' }}>（项目目录）</span>}</span>
          <button type="button" className="btn btn-sm btn-secondary" disabled={pending.choose} onClick={() => void choose()}>{pending.choose ? <Spinner /> : <Icon name="folder" size={14} />}{def || dir || home ? '更换' : '选择目录'}</button>
        </div></div>

      {autoStart && !ports.trim() && kind === 'foreground' && <span className="caption muted">如需识别从其他工具启动的服务，请填写监听端口。</span>}
      <div className="field"><span className="field-label">类型</span>
        <div className="segmented" role="group" aria-label="服务类型" style={{ alignSelf: 'flex-start' }}>
          <button type="button" aria-pressed={kind === 'foreground'} disabled={running} onClick={() => setKind('foreground')}>前台</button>
          <button type="button" aria-pressed={kind === 'background'} disabled={running} onClick={() => setKind('background')}>后台</button>
        </div>
        <span className="caption muted">{kind === 'foreground' ? `启动命令一直运行（如 npm run dev），由 ${PRODUCT_NAME} 管理进程，退出 ${PRODUCT_NAME} 时会停止。`
          : `启动命令把服务交给后台进程后就结束（如 ./tunnels.sh start）。${PRODUCT_NAME} 只执行启动、停止和状态命令，退出时不停止它。`}{running && '服务运行中，不能切换类型。'}</span></div>
      {!def && (dir || home) && <PackageScriptPicker key={dir?.selectionId ?? directoryProject ?? 'global'} projectId={directoryProject}
        selectionId={dir?.selectionId ?? null} start={start} onPick={script => {
          if (!name.trim() || name === pickedScript.current?.name.slice(0, 80)) setName(script.name.slice(0, 80));
          setStart(script.command);
          pickedScript.current = script;
        }} />}
      <div className="field"><label className="field-label" htmlFor="svc-start">启动命令</label>
        <textarea id="svc-start" className="textarea code-area cmd-input" placeholder="npm run dev" value={start} onChange={(e) => setStart(e.target.value)} spellCheck={false} /></div>
      <div className="field"><label className="field-label" htmlFor="svc-stop">停止命令{kind === 'foreground' && '（可选）'}</label>
        <textarea id="svc-stop" className="textarea code-area cmd-input" placeholder="不填时直接发送停止信号；docker compose up -d 这类会脱离的命令需要填写" value={stop} onChange={(e) => setStop(e.target.value)} spellCheck={false} /></div>
      {kind === 'background' && <div className="field"><label className="field-label" htmlFor="svc-status">状态命令（可选）</label>
        <textarea id="svc-status" className="textarea code-area cmd-input" placeholder="./tunnels.sh status" value={status} onChange={(e) => setStatus(e.target.value)} spellCheck={false} />
        <span className="caption muted">配置了端口时按端口判断是否在运行；没有端口时按这个命令的退出码判断（0 表示运行中）。“查看状态”会显示它的输出。</span></div>}
      <div className="field"><label className="field-label" htmlFor="svc-ports">端口{kind === 'foreground' && '（可选）'}</label>
        <input id="svc-ports" className="input full mono" placeholder="3000, 5173" value={ports} onChange={(e) => setPorts(e.target.value)} />
        <span className="caption muted">检查本机端口是否在监听。</span></div>
      <div className="field"><span className="field-label">环境变量（可选）</span>
        {variables.map((v, i) => <div key={v.key} className="field-row" style={{ flexWrap: 'nowrap' }}>
          <input className="input mono" style={{ flex: '0 0 180px' }} aria-label="变量名" placeholder="NODE_ENV" value={v.name} spellCheck={false}
            onChange={(e) => setVariables((list) => list.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} />
          <input className="input mono grow" style={{ minWidth: 0 }} aria-label="变量值" placeholder="development" value={v.value} spellCheck={false} autoComplete="off"
            onChange={(e) => setVariables((list) => list.map((x, j) => j === i ? { ...x, value: e.target.value } : x))} />
          <button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label="删除这个变量" onClick={() => setVariables((list) => list.filter((_, j) => j !== i))}><Icon name="x" size={14} /></button>
        </div>)}
        <div><button type="button" className="btn btn-xs btn-ghost" disabled={variables.length >= 64} onClick={() => setVariables((list) => [...list, { key: newTaskId(), name: '', value: '' }])}><Icon name="plus" size={12} />添加变量</button></div>
        <span className="caption muted">启动、停止、状态命令和自定义操作都会带上这些变量。值以明文保存在本机数据库里，密钥建议放在 env 文件中。</span></div>
      <div className="field"><label className="field-label" htmlFor="svc-path">加到 PATH 前面的目录（可选）</label>
        <textarea id="svc-path" className="textarea code-area cmd-input" placeholder={'./node_modules/.bin\n~/.local/bin'} value={pathText} onChange={(e) => setPathText(e.target.value)} spellCheck={false} />
        <span className="caption muted">每行一个；相对路径按运行目录解析，~/ 表示主目录。</span></div>
      <div className="field"><span className="field-label">自定义操作</span>
        {actions.map((a, i) => <div key={a.id} className="field-row" style={{ flexWrap: 'nowrap' }}>
          <input className="input" style={{ flex: '0 0 140px' }} aria-label="操作名称" placeholder="名称" maxLength={80} value={a.name} onChange={(e) => setAction(i, { name: e.target.value })} />
          <input className="input mono grow" style={{ minWidth: 0 }} aria-label="操作命令" placeholder="npm run build" value={a.command} onChange={(e) => setAction(i, { command: e.target.value })} spellCheck={false} />
          <button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label="删除这个操作" onClick={() => setActions((list) => list.filter((_, j) => j !== i))}><Icon name="x" size={14} /></button>
        </div>)}
        <div><button type="button" className="btn btn-xs btn-ghost" disabled={actions.length >= 32} onClick={() => setActions((list) => [...list, { id: newTaskId(), name: '', command: '' }])}><Icon name="plus" size={12} />添加操作</button></div>
      </div>
      </>}
      {problem && <Notice tone="error">{problem}</Notice>}
    </div>
  </Dialog>;
}
