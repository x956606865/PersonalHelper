import { useCallback, useEffect, useRef, useState } from 'react';
import { PRODUCT_NAME } from '../../contracts/product';
import { newTaskId } from '../../contracts/result';
import type { Result } from '../../contracts/result';
import type { GitBranch, GitCommit, GitOperationResult, GitOutput, GitRepository, GitStatus } from '../../contracts/git';
import { api, errorText } from '../lib/bridge';
import { useLive } from '../lib/live';
import { Icon } from '../components/icon';
import { Dialog, LoadError, Notice, Skeleton, Spinner, useAction, useToast } from '../components/ui';

type Ready = Extract<GitStatus, { state: 'ready' }>;
type StatusEntry = { status: GitStatus } | { failed: string };
type Tone = 'ok' | 'warn' | 'bad' | '';
type Choice = Extract<GitOperationResult, { kind: 'needs-choice' }>;

const operationName = { 'cherry-pick': 'cherry-pick', rebase: 'rebase', merge: '合并' } as const;
/** Latin operation names get a space before the Chinese that follows. */
const opText = (op: keyof typeof operationName, rest: string) => operationName[op] + (op === 'merge' ? '' : ' ') + rest;
const unavailableText = { missing: '仓库目录不存在了', 'not-repository': '目录已经不是 Git 仓库' } as const;

function commitDate(iso: string) {
  const d = new Date(iso);
  return d.toLocaleString('zh-CN', d.getFullYear() === new Date().getFullYear()
    ? { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' } : { year: 'numeric', month: 'numeric', day: 'numeric' });
}

function summary(entry: StatusEntry | undefined): { tone: Tone; text: string } {
  if (!entry) return { tone: '', text: '读取中…' };
  if ('failed' in entry) return { tone: 'bad', text: '读取失败' };
  const s = entry.status;
  if (s.state === 'unavailable') return { tone: 'bad', text: '不可用' };
  const branch = s.branch ?? '分离头指针';
  if (s.inProgress !== 'none') return { tone: 'bad', text: `${branch} · ${opText(s.inProgress, '进行中')}` };
  if (s.dirty) return { tone: 'warn', text: `${branch} · 有未提交改动` };
  return { tone: 'ok', text: branch };
}

/** Status is always read live from git; events and window focus are the only refresh triggers (GIT-R13). */
function useStatuses(projectId: string, repos: GitRepository[] | undefined) {
  const [map, setMap] = useState<Map<string, StatusEntry>>(new Map());
  const generations = useRef(new Map<string, number>());
  const load = useCallback((repositoryId: string) => {
    const mine = (generations.current.get(repositoryId) ?? 0) + 1;
    generations.current.set(repositoryId, mine);
    void api.git.status({ repositoryId }).then((r) => {
      if (generations.current.get(repositoryId) !== mine) return;
      setMap((m) => new Map(m).set(repositoryId, r.ok ? { status: r.value } : { failed: errorText(r.error) }));
    });
  }, []);
  // An operation result already carries the re-read status; it also supersedes any read still in flight.
  const put = useCallback((status: GitStatus) => {
    generations.current.set(status.repositoryId, (generations.current.get(status.repositoryId) ?? 0) + 1);
    setMap((m) => new Map(m).set(status.repositoryId, { status }));
  }, []);
  const ids = repos?.map((r) => r.id).join(',') ?? '';
  useEffect(() => { for (const id of ids.split(',').filter(Boolean)) load(id); }, [ids, load]);
  useEffect(() => api.git.subscribe((e) => { if (e.projectId === projectId && e.reason === 'operation') load(e.repositoryId); }), [projectId, load]);
  return { map, load, put, loadAll: () => repos?.forEach((r) => load(r.id)) };
}

export function GitPanel({ projectId }: { projectId: string }) {
  const toast = useToast();
  const repos = useLive(() => api.git.list({ projectId }),
    [(l) => api.git.subscribe((e) => { if (e.projectId === projectId && e.reason !== 'operation') l(); })], [projectId]);
  const statuses = useStatuses(projectId, repos.data);
  const [selected, setSelected] = useState<string>();
  const { run, pending } = useAction();
  const list = repos.data ?? [];
  const current = list.find((r) => r.id === selected) ?? list[0];

  // Changes made in a terminal or IDE produce no event, so they are picked up when the window comes back.
  const focusRefresh = useRef(() => {});
  focusRefresh.current = () => { repos.reload(); statuses.loadAll(); };
  useEffect(() => {
    const onFocus = () => focusRefresh.current();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  const register = async () => {
    const selection = await run('choose', () => api.git.chooseRepository({ projectId }));
    if (!selection || selection.canceled || !selection.selectionId) return;
    const id = newTaskId();
    const r = await api.git.register({ id, projectId, selectionId: selection.selectionId });
    if (r.ok) { toast('success', `已登记 ${r.value.name}`); setSelected(r.value.id); return; }
    if (r.error.code === 'GIT_REPOSITORY_EXISTS') {
      const existing = r.error.repositoryId;
      if (list.some((x) => x.id === existing)) { setSelected(existing); toast('info', '这个仓库已经登记在本项目里'); }
      else toast('error', '这个仓库已经登记在其他项目里，同一仓库只能属于一个项目。');
      return;
    }
    // A lost reply may still have registered it; check by id instead of registering again.
    if (r.error.code === 'OUTCOME_UNKNOWN') {
      const check = await api.git.list({ projectId });
      if (check.ok && check.value.some((x) => x.id === id)) { repos.reload(); setSelected(id); toast('success', '已登记仓库'); return; }
    }
    toast('error', r.error.code === 'SELECTION_EXPIRED' ? '目录选择已失效，请重新选择。' : errorText(r.error));
    repos.reload();
  };

  return <div className="columns">
    <aside aria-label="Git 仓库" style={{ flex: '1 1 220px', maxWidth: 260, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
      <h2 className="caption muted" style={{ fontWeight: 500, padding: '0 4px 6px' }}>仓库</h2>
      {repos.error && <LoadError message={errorText(repos.error)} onRetry={repos.reload} />}
      {list.map((r) => {
        const st = summary(statuses.map.get(r.id));
        return <button key={r.id} type="button" className="target-btn" aria-current={current?.id === r.id} onClick={() => setSelected(r.id)}>
          <span className="ellipsis" style={{ fontSize: 13, fontWeight: 500, maxWidth: '100%' }}>{r.name}</span>
          <span className="caption muted ellipsis" style={{ display: 'flex', alignItems: 'center', gap: 6, maxWidth: '100%' }}>
            <span className={`status-dot ${st.tone}`} /><span className="ellipsis">{st.text}</span></span>
        </button>;
      })}
      <button type="button" className="btn btn-sm btn-secondary" style={{ marginTop: 8 }} disabled={pending.choose} onClick={() => void register()}>
        {pending.choose ? <Spinner /> : <Icon name="plus" size={14} />}登记仓库</button>
      <p className="caption muted" style={{ margin: '8px 4px 0' }}>选择仓库里的任意目录都可以，登记的是仓库根目录。git 沿用你登录 shell 的环境、SSH key 和凭据助手。</p>
    </aside>
    <div style={{ flex: '999 1 560px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
      {!repos.data && !repos.error && <Skeleton rows={3} />}
      {repos.data && !current && <div className="empty card"><Icon name="branch" size={40} /><p>这个项目还没有登记 Git 仓库</p>
        <button type="button" className="btn btn-sm btn-primary" disabled={pending.choose} onClick={() => void register()}><Icon name="plus" size={14} />登记仓库</button></div>}
      {current && <div key={current.id} className="swap-in stack-16">
        <RepoView repo={current} entry={statuses.map.get(current.id)} onStatus={statuses.put}
          onReloadStatus={() => statuses.load(current.id)} onReloadList={repos.reload} />
      </div>}
    </div>
  </div>;
}

function RepoView({ repo, entry, onStatus, onReloadStatus, onReloadList }: { repo: GitRepository; entry?: StatusEntry;
  onStatus: (s: GitStatus) => void; onReloadStatus: () => void; onReloadList: () => void }) {
  const toast = useToast();
  const { run, pending } = useAction();
  const [choice, setChoice] = useState<Choice>();
  const [dialog, setDialog] = useState<'rename' | 'unregister' | 'abort'>();
  const [outputTick, setOutputTick] = useState(0);
  const [blockedByChanges,setBlockedByChanges]=useState(false);
  const status = entry && 'status' in entry ? entry.status : undefined;
  const ready = status?.state === 'ready' ? status : undefined;
  const busy = !!pending.write;
  const repositoryId = repo.id;

  /** Every write goes through here: one at a time, the returned status is adopted, and the output is re-read. */
  const write = async (operate: () => Promise<Result<GitOperationResult>>, done: string | ((r: Extract<GitOperationResult, { kind: 'done' }>) => string)) => {
    const result = await run('write', operate, { onFail: onReloadStatus });
    setOutputTick((n) => n + 1);
    if (!result) return undefined;
    onStatus(result.status);
    setBlockedByChanges(result.kind==='rejected' && result.reason==='dirty');
    switch (result.kind) {
      case 'done': toast('success', typeof done === 'string' ? done : done(result)); break;
      case 'needs-choice': setChoice(result); break;
      case 'conflict': toast('info', result.files.length ? `${opText(result.operation, '遇到冲突，处理方式见上方')}` : `${opText(result.operation, '已暂停，请查看 Git 输出')}`); break;
      case 'rejected': toast('error', result.message); break;
    }
    return result;
  };
  const ref = { repositoryId };

  return <>
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="title-row" style={{ flexWrap: 'wrap', gap: 12 }}>
        <div className="grow" style={{ minWidth: 0 }}>
          <h2 className="card-title ellipsis">{repo.name}</h2>
          <p className="caption muted mono ellipsis" style={{ marginTop: 4 }} title={repo.root} data-selectable>{repo.root}</p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label="重新读取状态" title="重新读取状态" onClick={onReloadStatus}><Icon name="refresh" size={14} /></button>
          <button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label="改名" title="改名" onClick={() => setDialog('rename')}><Icon name="pencil" size={14} /></button>
          <button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label="移除登记" title="移除登记" onClick={() => setDialog('unregister')}><Icon name="trash" size={14} /></button>
        </div>
      </div>

      {!entry && <Skeleton rows={2} />}
      {entry && 'failed' in entry && <LoadError message={entry.failed} onRetry={onReloadStatus} />}
      {status?.state === 'unavailable' && <Notice tone="error" actions={<button type="button" className="btn btn-sm btn-ghost" onClick={() => setDialog('unregister')}>移除登记</button>}>
        仓库不可用：{unavailableText[status.reason]}。登记会保留，恢复目录后重新读取即可。</Notice>}
      {ready && <StatusView status={ready} busy={busy}
        onFetch={() => void write(() => api.git.fetch(ref), '已 fetch')}
        onPull={() => void write(() => api.git.pull(ref), '已 pull')}
        onPush={() => void write(() => api.git.push(ref), '已推送')}
        onSwitch={(branch) => void write(() => api.git.switchBranch({ repositoryId, branch }), (r) => `已切换到 ${r.status.state === 'ready' ? r.status.branch ?? branch : branch}`)} />}
    </div>

    {ready && ready.inProgress !== 'none' && <ConflictCard status={ready} busy={busy} blockedByChanges={blockedByChanges}
      onContinue={() => void write(() => api.git.continueOperation(ref), '已完成')}
      onSkip={() => void write(() => api.git.skipOperation(ref), '已跳过这个提交')}
      onAbort={() => setDialog('abort')} />}

    {ready && <CherryPickCard repositoryId={repositoryId} status={ready} busy={busy}
      onPick={(commits, recordOrigin) => write(() => api.git.cherryPick({ repositoryId, commits, recordOrigin }), `已应用 ${commits.length} 个提交`)} />}

    <OutputCard repositoryId={repositoryId} tick={outputTick} />

    {choice?.choice === 'pull-strategy' && <Dialog title="本地和远端已经分叉" onClose={() => setChoice(undefined)}
      description={`本地有 ${ready?.ahead ?? '若干'} 个提交还没推送，${choice.branch ?? '上游'} 有 ${ready?.behind ?? '若干'} 个新提交，不能直接快进。选择这一次的处理方式：`}
      footer={<>
        <button type="button" className="btn btn-sm btn-ghost" data-close onClick={() => setChoice(undefined)}>取消</button>
        <button type="button" className="btn btn-sm btn-secondary" onClick={() => { setChoice(undefined); void write(() => api.git.pull({ repositoryId, strategy: 'merge' }), '已 pull（merge）'); }}>merge</button>
        <button type="button" className="btn btn-sm btn-primary" onClick={() => { setChoice(undefined); void write(() => api.git.pull({ repositoryId, strategy: 'rebase' }), '已 pull（rebase）'); }}>rebase</button>
      </>}>
      <ul className="choice-notes caption muted">
        <li><b>rebase</b>：把本地提交接到远端提交之后，历史保持一条线。</li>
        <li><b>merge</b>：保留两边的提交，生成一个合并提交。</li>
        <li>只对这一次生效。遇到冲突会停下，在下方处理。</li>
      </ul>
    </Dialog>}
    {choice?.choice === 'set-upstream' && <Dialog title="当前分支还没有上游" onClose={() => setChoice(undefined)}
      description={`推送到 ${choice.remote} 的同名分支 ${choice.branch ?? ''}，并建立关联？之后直接推送即可。`}
      footer={<>
        <button type="button" className="btn btn-sm btn-ghost" data-close onClick={() => setChoice(undefined)}>取消</button>
        <button type="button" className="btn btn-sm btn-primary" onClick={() => { setChoice(undefined); void write(() => api.git.push({ repositoryId, setUpstream: true }), `已推送到 ${choice.remote}/${choice.branch ?? ''}`); }}>推送</button>
      </>} />}
    {dialog === 'abort' && ready && ready.inProgress !== 'none' && <Dialog title={`中止${ready.inProgress === 'merge' ? '' : ' '}${operationName[ready.inProgress]}？`}
      description={ready.inProgress === 'cherry-pick' ? '仓库会回到这次 cherry-pick 之前，这一轮已经应用的提交也会撤回。' : '仓库会回到这次操作之前。'}
      onClose={() => setDialog(undefined)} footer={<>
        <button type="button" className="btn btn-sm btn-ghost" data-close onClick={() => setDialog(undefined)}>取消</button>
        <button type="button" className="btn btn-sm btn-strong" onClick={() => { setDialog(undefined); void write(() => api.git.abortOperation(ref), '已中止，仓库回到操作之前'); }}>中止</button>
      </>} />}
    {dialog === 'rename' && <RenameDialog repo={repo} onClose={() => setDialog(undefined)} onReload={onReloadList} />}
    {dialog === 'unregister' && <UnregisterDialog repo={repo} onClose={() => setDialog(undefined)} onReload={onReloadList} />}
  </>;
}

function StatusView({ status: s, busy, onFetch, onPull, onPush, onSwitch }: { status: Ready; busy: boolean;
  onFetch: () => void; onPull: () => void; onPush: () => void; onSwitch: (branch: string) => void }) {
  const branches = useLive(() => api.git.branches({ repositoryId: s.repositoryId }), [], [s.repositoryId, s.branch, s.head, s.upstream]);
  const stuck = s.inProgress !== 'none';
  const list = branches.data ?? [];
  const locals = list.filter((b) => b.kind === 'local');
  // A remote branch that already has a local twin is reached through the local one.
  const remotes = list.filter((b) => b.kind === 'remote' && !locals.some((l) => l.upstream === b.name));
  const blockedTitle = stuck ? '先处理进行中的操作' : undefined;
  return <>
    <dl className="props git-props">
      <dt>分支</dt><dd>
        {s.branch ? <span className="badge badge-accent"><Icon name="branch" size={12} />{s.branch}</span> : <span className="badge badge-warning">分离头指针</span>}
        {s.head && <span className="mono caption muted" data-selectable>{s.head}</span>}
        {!s.head && <span className="caption muted">还没有提交</span>}
      </dd>
      <dt>上游</dt><dd>
        {s.upstream ? <>
          <span className="mono" style={{ fontSize: 13 }}>{s.upstream}</span>
          <span className="git-count" title={`领先 ${s.ahead} 个提交`}><Icon name="upload" size={12} />{s.ahead}</span>
          <span className="git-count" title={`落后 ${s.behind} 个提交`}><Icon name="download" size={12} />{s.behind}</span>
          {s.ahead === 0 && s.behind === 0 && <span className="caption muted">已同步（以本地记录的远端为准）</span>}
        </> : <span className="muted">{s.branch ? '没有上游，推送时可以建立关联' : '—'}</span>}
      </dd>
      <dt>工作区</dt><dd>
        {s.dirty ? <span className="badge badge-warning">有未提交改动</span> : <span className="caption muted">没有未提交改动</span>}
        {s.untracked > 0 && <span className="badge badge-outline">{s.untracked} 个未跟踪文件</span>}
      </dd>
    </dl>
    <div className="field-row">
      <button type="button" className="btn btn-sm btn-secondary" disabled={busy || stuck} title={blockedTitle} onClick={onFetch}>
        <Icon name="refresh" size={14} />fetch</button>
      <button type="button" className="btn btn-sm btn-secondary" disabled={busy || stuck || !s.branch || !s.upstream}
        title={blockedTitle ?? (!s.branch ? '当前不在分支上' : !s.upstream ? '当前分支没有上游，请先推送' : '只快进；分叉时会让你选择')} onClick={onPull}>
        <Icon name="download" size={14} />pull</button>
      <button type="button" className="btn btn-sm btn-secondary" disabled={busy || stuck || !s.branch} title={blockedTitle ?? (!s.branch ? '当前不在分支上' : undefined)} onClick={onPush}>
        <Icon name="upload" size={14} />push</button>
      <span className="grow" />
      {busy && <span className="caption muted" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Spinner />执行中</span>}
      <label className="caption muted" htmlFor={`switch-${s.repositoryId}`}>切换分支</label>
      <select id={`switch-${s.repositoryId}`} className="select git-branch-select" disabled={busy || stuck || !branches.data} value={s.branch ?? ''}
        title={blockedTitle} onChange={(e) => { if (e.target.value && e.target.value !== s.branch) onSwitch(e.target.value); }}>
        {!s.branch && <option value="">分离头指针</option>}
        {locals.length > 0 && <optgroup label="本地">{locals.map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}</optgroup>}
        {remotes.length > 0 && <optgroup label="远端（切换时建立本地分支）">{remotes.map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}</optgroup>}
      </select>
    </div>
    {branches.error && <p className="caption danger-text">分支列表读取失败：{errorText(branches.error)}</p>}
  </>;
}

function ConflictCard({ status: s, busy, blockedByChanges, onContinue, onSkip, onAbort }: { status: Ready; busy: boolean; blockedByChanges:boolean; onContinue: () => void; onSkip: () => void; onAbort: () => void }) {
  if (s.inProgress === 'none') return null;
  return <div className="card git-conflict" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
    <div className="card-head"><h3 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}><Icon name="alert" size={16} />{opText(s.inProgress, '进行中')}</h3></div>
    {s.conflicted.length > 0 ? <>
      <p className="caption muted">以下文件有冲突。请在编辑器里解决并暂存（git add，多数编辑器的“标记为已解决”就是暂存），然后点继续。</p>
      <ul className="git-files" data-selectable>{s.conflicted.map((f) => <li key={f} className="mono">{f}</li>)}</ul>
    </> : <p className="caption muted">{blockedByChanges ? '上次操作因本地改动被阻止。请核对 Git 输出中列出的文件，处理改动后再继续。' : s.inProgress === 'merge' ? '冲突都已解决，可以继续完成合并。' : '当前没有未解决的冲突文件。请核对 Git 输出和工作区，准备好后点继续。跳过将略过当前提交。'}</p>}
    <div className="field-row">
      <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={onContinue}>{busy && <Spinner />}{s.conflicted.length?'已在外部解决，继续':'继续'}</button>
      {s.inProgress !== 'merge' && <button type="button" className="btn btn-sm btn-secondary" disabled={busy} onClick={onSkip}>跳过这一个提交</button>}
      <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={onAbort}>中止</button>
    </div>
  </div>;
}

function CherryPickCard({ repositoryId, status: s, busy, onPick }: { repositoryId: string; status: Ready; busy: boolean;
  onPick: (commits: string[], recordOrigin: boolean) => Promise<GitOperationResult | undefined> }) {
  const branches = useLive(() => api.git.branches({ repositoryId }), [], [repositoryId, s.branch, s.upstream]);
  const [source, setSource] = useState('');
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [recordOrigin, setRecordOrigin] = useState(false);
  const [list, setList] = useState<{ commits: GitCommit[]; error?: string; loading: boolean }>({ commits: [], loading: false });
  const generation = useRef(0);

  useEffect(() => { const t = setTimeout(() => setDebounced(query.trim()), 250); return () => clearTimeout(t); }, [query]);
  // Candidates depend on HEAD, so they are re-read whenever it moves.
  useEffect(() => {
    if (!source) { setList({ commits: [], loading: false }); return; }
    const mine = ++generation.current;
    setList((cur) => ({ ...cur, loading: true }));
    void api.git.candidates({ repositoryId, source, ...(debounced ? { query: debounced } : {}) }).then((r) => {
      if (mine !== generation.current) return;
      setList(r.ok ? { commits: r.value, loading: false } : { commits: [], loading: false, error: errorText(r.error) });
      if (r.ok) setPicked((p) => new Set([...p].filter((h) => r.value.some((c) => c.hash === h))));
    });
  }, [repositoryId, source, debounced, s.head, s.branch]);

  const sources = (branches.data ?? []).filter((b: GitBranch) => !(b.kind === 'local' && b.current) && b.name !== s.upstream);
  const toggle = (hash: string) => setPicked((p) => { const n = new Set(p); if (n.has(hash)) n.delete(hash); else n.add(hash); return n; });
  const allOn = list.commits.length > 0 && list.commits.every((c) => picked.has(c.hash));
  const stuck = s.inProgress !== 'none';
  const apply = async () => {
    const result = await onPick([...picked], recordOrigin);
    if (result?.kind === 'done' || result?.kind === 'conflict') setPicked(new Set());
  };

  return <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
    <div className="card-head"><h3 className="card-title">从其他分支 cherry-pick</h3>
      <span className="caption muted">应用到 {s.branch ?? '当前 HEAD'}</span></div>
    <div className="field-row">
      <select className="select" aria-label="来源分支" value={source} disabled={!branches.data} onChange={(e) => { setSource(e.target.value); setPicked(new Set()); }} style={{ minWidth: 180 }}>
        <option value="">选择来源分支…</option>
        {sources.some((b) => b.kind === 'local') && <optgroup label="本地">{sources.filter((b) => b.kind === 'local').map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}</optgroup>}
        {sources.some((b) => b.kind === 'remote') && <optgroup label="远端">{sources.filter((b) => b.kind === 'remote').map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}</optgroup>}
      </select>
      <label className="search grow"><Icon name="search" size={14} /><input className="input" style={{ width: '100%' }} placeholder="按提交信息或作者搜索" value={query}
        disabled={!source} onChange={(e) => setQuery(e.target.value)} aria-label="搜索提交" /></label>
    </div>
    {!source && <p className="caption muted">列出来源分支有、当前分支没有的提交（内容已经存在的会自动隐藏，合并提交不列出）。远端分支以本地记录为准，需要最新的提交请先 fetch。</p>}
    {source && list.error && <Notice tone="error">{list.error}</Notice>}
    {source && !list.error && <>
      <div className="git-commits" aria-busy={list.loading}>
        {list.commits.length > 0 && <label className="git-commit git-commit-all">
          <input type="checkbox" checked={allOn} onChange={() => setPicked(allOn ? new Set() : new Set(list.commits.map((c) => c.hash)))} />
          <span className="caption muted">全选（{list.commits.length} 个{list.commits.length >= 200 ? '，只显示最近 200 个' : ''}）</span>
        </label>}
        {list.commits.map((c) => <label key={c.hash} className="git-commit">
          <input type="checkbox" checked={picked.has(c.hash)} onChange={() => toggle(c.hash)} />
          <span className="mono caption muted">{c.shortHash}</span>
          <span className="grow ellipsis" style={{ minWidth: 0 }} title={c.subject}>{c.subject}</span>
          <span className="caption muted git-commit-meta">{c.author} · {commitDate(c.date)}</span>
        </label>)}
        {list.commits.length === 0 && <p className="caption muted" style={{ padding: '14px 12px' }}>{list.loading ? '读取中…' : debounced ? '没有匹配的提交' : '没有可以 cherry-pick 的提交'}</p>}
      </div>
      <div className="field-row">
        <label className="checkbox-label"><input type="checkbox" checked={recordOrigin} onChange={(e) => setRecordOrigin(e.target.checked)} />记录来源（-x）</label>
        <span className="caption muted">提交信息末尾会追加原提交说明</span>
        <span className="grow" />
        {picked.size > 0 && <span className="caption muted">按提交顺序从旧到新应用</span>}
        <button type="button" className="btn btn-sm btn-primary" disabled={picked.size === 0 || busy || stuck}
          title={stuck ? '先处理进行中的操作' : undefined} onClick={() => void apply()}>
          {busy && <Spinner />}{picked.size ? `应用 ${picked.size} 个提交` : '应用所选提交'}</button>
      </div>
    </>}
  </div>;
}

function OutputCard({ repositoryId, tick }: { repositoryId: string; tick: number }) {
  const [output, setOutput] = useState<{ value: GitOutput | null; error?: string }>();
  useEffect(() => {
    let gone = false;
    void api.git.lastOutput({ repositoryId }).then((r) => { if (!gone) setOutput(r.ok ? { value: r.value } : { value: null, error: errorText(r.error) }); });
    return () => { gone = true; };
  }, [repositoryId, tick]);
  const o = output?.value;
  return <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
    <div className="card-head"><h3 className="card-title">最近一次输出</h3>
      {o && <span className="caption muted" style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
        {new Date(o.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
        <span className={`badge ${o.exitCode === 0 ? 'badge-outline' : 'badge-warning'}`}>{o.exitCode === null ? '超时终止' : `退出码 ${o.exitCode}`}</span></span>}</div>
    {output?.error && <Notice tone="error">{output.error}</Notice>}
    {!o && !output?.error && <p className="caption muted">还没有执行过操作。只保留本次打开应用后的最近一次，不会保存。</p>}
    {o && <>
      <pre className="cmd git-command" data-selectable>{o.command}</pre>
      {o.truncated && <p className="caption muted">输出较长，只保留了末尾部分。</p>}
      <div className="log-view git-log" data-selectable>{o.output ? o.output.split('\n').map((line, i) => <div key={i} className="log-line">{line || ' '}</div>) : <span className="muted">没有输出</span>}</div>
    </>}
  </div>;
}

function RenameDialog({ repo, onClose, onReload }: { repo: GitRepository; onClose: () => void; onReload: () => void }) {
  const { run, pending } = useAction();
  const [name, setName] = useState(repo.name);
  const save = async () => {
    if (!name.trim()) return;
    const r = await run('rename', () => api.git.rename({ id: repo.id, expectedRevision: repo.revision, name: name.trim() }), { onFail: onReload });
    if (r) onClose();
  };
  return <Dialog title="改名" description={`只改在 ${PRODUCT_NAME} 里显示的名称，不影响仓库目录。`} onClose={onClose} footer={<>
    <button type="button" className="btn btn-sm btn-ghost" data-close onClick={onClose}>取消</button>
    <button type="button" className="btn btn-sm btn-primary" disabled={!name.trim() || pending.rename} onClick={() => void save()}>{pending.rename && <Spinner />}保存</button>
  </>}>
    <input className="input full" aria-label="仓库名称" maxLength={80} value={name} onChange={(e) => setName(e.target.value)}
      onFocus={(e) => e.target.select()} onKeyDown={(e) => { if (e.key === 'Enter') void save(); }} />
  </Dialog>;
}

function UnregisterDialog({ repo, onClose, onReload }: { repo: GitRepository; onClose: () => void; onReload: () => void }) {
  const { run, pending } = useAction();
  return <Dialog title={`移除“${repo.name}”的登记？`} description="只从这个项目里移除登记，磁盘上的仓库和文件都不会动。之后可以重新登记。" onClose={onClose} footer={<>
    <button type="button" className="btn btn-sm btn-ghost" data-close onClick={onClose}>取消</button>
    <button type="button" className="btn btn-sm btn-danger" disabled={pending.remove} onClick={async () => {
      const r = await run('remove', () => api.git.unregister({ id: repo.id, expectedRevision: repo.revision }), { success: '已移除登记', onFail: onReload });
      if (r) onClose();
    }}>{pending.remove && <Spinner />}移除登记</button>
  </>} />;
}
