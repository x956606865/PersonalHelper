import './git.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PRODUCT_NAME } from '../../contracts/product';
import { newTaskId } from '../../contracts/result';
import type { Result } from '../../contracts/result';
import type {
  GitBranch,
  GitChanges,
  GitCommit,
  GitCommitDetail,
  GitConflictDetail,
  GitFileDiff,
  GitLogEntry,
  GitOperationResult,
  GitOutput,
  GitRepository,
  GitStashEntry,
  GitStashPreview,
  GitStatus,
} from '../../contracts/git';
import { api, errorText } from '../lib/bridge';
import { useLive } from '../lib/live';
import { Icon } from '../components/icon';
import { Dialog, LoadError, Notice, Spinner, useAction, useToast } from '../components/ui';
import { GitChangesSidebar } from './git-changes';
import type { ChangeViewMode, SelectedGitFile } from './git-changes';
import { GitDiffView } from './git-diff-view';
import type { DiffLayoutMode, SelectedDiffLines } from './git-diff-view';
import { buildHunkPatch, buildSelectedLinesPatch } from '../../core/git-diff';
import { GitMergeEditor } from './git-merge-editor';
import {
  GitBranchSelector,
  GitCommitInspector,
  GitCommitsDrawer,
  GitFileTimelineInspector,
  GitStashDrawer,
  GitStashInspector,
} from './git-history';

type Ready = Extract<GitStatus, { state: 'ready' }>;
type StatusEntry = { status: GitStatus } | { failed: string };
type Tone = 'ok' | 'warn' | 'bad' | '';
type Choice = Extract<GitOperationResult, { kind: 'needs-choice' }>;
type DiscardConfirm =
  | { kind: 'all'; count: number; hasUntracked: boolean }
  | { kind: 'paths'; paths: string[]; hasUntracked: boolean }
  | { kind: 'patch'; patch: string; label: string };

type CanvasMode =
  | { kind: 'working' }
  | { kind: 'stash'; index: number; path: string | null }
  | { kind: 'commit'; hash: string; path: string | null }
  | { kind: 'timeline'; filePath: string; hash: string | null };

const operationName = { 'cherry-pick': 'cherry-pick', rebase: 'rebase', merge: '合并' } as const;
const opText = (op: keyof typeof operationName, rest: string) => operationName[op] + (op === 'merge' ? '' : ' ') + rest;
const unavailableText = { missing: '仓库目录不存在了', 'not-repository': '目录已经不是 Git 仓库' } as const;

function commitDate(iso: string) {
  const d = new Date(iso);
  return d.toLocaleString(
    'zh-CN',
    d.getFullYear() === new Date().getFullYear()
      ? { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }
      : { year: 'numeric', month: 'numeric', day: 'numeric' },
  );
}

function summary(entry: StatusEntry | undefined): { tone: Tone; text: string } {
  if (!entry) return { tone: '', text: '读取中…' };
  if ('failed' in entry) return { tone: 'bad', text: '读取失败' };
  const s = entry.status;
  if (s.state === 'unavailable') return { tone: 'bad', text: '不可用' };
  const branch = s.branch ?? '分离头指针';
  if (s.inProgress !== 'none') return { tone: 'bad', text: `${branch} · ${opText(s.inProgress, '进行中')}` };
  if (s.dirty || s.untracked > 0) return { tone: 'warn', text: `${branch} · 有改动` };
  return { tone: 'ok', text: branch };
}

function GitLoadingRows({ rows = 3 }: { rows?: number }) {
  return (
    <div className="git-skeleton-list" aria-label="正在读取">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton" />
      ))}
    </div>
  );
}

/** Status is always read live from git; events and window focus are the only refresh triggers (GIT-R13). */
function useStatuses(projectId: string, repos: GitRepository[] | undefined) {
  const [map, setMap] = useState<Map<string, StatusEntry>>(new Map());
  const [changesMap, setChangesMap] = useState<Map<string, GitChanges>>(new Map());
  const [refreshTick, setRefreshTick] = useState(0);
  const generations = useRef(new Map<string, number>());

  const load = useCallback((repositoryId: string) => {
    const mine = (generations.current.get(repositoryId) ?? 0) + 1;
    generations.current.set(repositoryId, mine);
    void Promise.all([api.git.status({ repositoryId }), api.git.changes({ repositoryId })]).then(([st, chg]) => {
      if (generations.current.get(repositoryId) !== mine) return;
      setMap((m) => new Map(m).set(repositoryId, st.ok ? { status: st.value } : { failed: errorText(st.error) }));
      if (chg.ok) setChangesMap((m) => new Map(m).set(repositoryId, chg.value));
      setRefreshTick((t) => t + 1);
    });
  }, []);

  const put = useCallback((status: GitStatus) => {
    const mine = (generations.current.get(status.repositoryId) ?? 0) + 1;
    generations.current.set(status.repositoryId, mine);
    setMap((m) => new Map(m).set(status.repositoryId, { status }));
    if (status.state === 'ready') {
      void api.git.changes({ repositoryId: status.repositoryId }).then((chg) => {
        if (generations.current.get(status.repositoryId) !== mine) return;
        if (chg.ok) setChangesMap((m) => new Map(m).set(status.repositoryId, chg.value));
        setRefreshTick((t) => t + 1);
      });
    }
  }, []);

  const ids = repos?.map((r) => r.id).join(',') ?? '';
  useEffect(() => {
    for (const id of ids.split(',').filter(Boolean)) load(id);
  }, [ids, load]);
  useEffect(
    () =>
      api.git.subscribe((e) => {
        if (e.projectId === projectId && e.reason === 'operation') load(e.repositoryId);
      }),
    [projectId, load],
  );
  return { map, changesMap, refreshTick, load, put, loadAll: () => repos?.forEach((r) => load(r.id)) };
}

export function GitPanel({ projectId }: { projectId: string }) {
  const toast = useToast();
  const repos = useLive(
    () => api.git.list({ projectId }),
    [
      (l) =>
        api.git.subscribe((e) => {
          if (e.projectId === projectId && e.reason !== 'operation') l();
        }),
    ],
    [projectId],
  );
  const statuses = useStatuses(projectId, repos.data);
  const [selected, setSelected] = useState<string>();
  const { run, pending } = useAction();
  const list = repos.data ?? [];
  const current = list.find((r) => r.id === selected) ?? list[0];

  const focusRefresh = useRef(() => {});
  focusRefresh.current = () => {
    repos.reload();
    statuses.loadAll();
  };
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
    if (r.ok) {
      toast('success', `已登记 ${r.value.name}`);
      setSelected(r.value.id);
      return;
    }
    if (r.error.code === 'GIT_REPOSITORY_EXISTS') {
      const existing = r.error.repositoryId;
      if (list.some((x) => x.id === existing)) {
        setSelected(existing);
        toast('info', '这个仓库已经登记在本项目里');
      } else {
        toast('error', '这个仓库已经登记在其他项目里，同一仓库只能属于一个项目。');
      }
      return;
    }
    if (r.error.code === 'OUTCOME_UNKNOWN') {
      const check = await api.git.list({ projectId });
      if (check.ok && check.value.some((x) => x.id === id)) {
        repos.reload();
        setSelected(id);
        toast('success', '已登记仓库');
        return;
      }
    }
    toast('error', r.error.code === 'SELECTION_EXPIRED' ? '目录选择已失效，请重新选择。' : errorText(r.error));
    repos.reload();
  };

  if (!repos.data && !repos.error) return <GitLoadingRows rows={3} />;
  if (repos.error) return <LoadError message={errorText(repos.error)} onRetry={repos.reload} />;

  if (!current) {
    return (
      <div className="empty card">
        <Icon name="branch" size={40} />
        <p>这个项目还没有登记 Git 仓库</p>
        <p className="caption muted">选择仓库里的任意目录都可以，登记的是仓库根目录；git 沿用你登录 shell 的环境、SSH key 和凭据助手。</p>
        <button type="button" className="btn btn-sm btn-primary" disabled={pending.choose} onClick={() => void register()}>
          {pending.choose ? <Spinner /> : <Icon name="plus" size={14} />}
          登记仓库
        </button>
      </div>
    );
  }

  return (
    <div className="git-workbench">
      <RepoWorkbench
        key={current.id}
        repos={list}
        repo={current}
        statuses={statuses.map}
        entry={statuses.map.get(current.id)}
        changes={statuses.changesMap.get(current.id)}
        refreshTick={statuses.refreshTick}
        registering={Boolean(pending.choose)}
        onSelectRepo={setSelected}
        onRegisterRepo={() => void register()}
        onStatus={statuses.put}
        onReloadStatus={() => statuses.load(current.id)}
        onReloadList={repos.reload}
      />
    </div>
  );
}

function RepoWorkbench({
  repos,
  repo,
  statuses,
  entry,
  changes,
  refreshTick,
  registering,
  onSelectRepo,
  onRegisterRepo,
  onStatus,
  onReloadStatus,
  onReloadList,
}: {
  repos: GitRepository[];
  repo: GitRepository;
  statuses: Map<string, StatusEntry>;
  entry?: StatusEntry;
  changes?: GitChanges;
  refreshTick: number;
  registering: boolean;
  onSelectRepo: (id: string) => void;
  onRegisterRepo: () => void;
  onStatus: (s: GitStatus) => void;
  onReloadStatus: () => void;
  onReloadList: () => void;
}) {
  const toast = useToast();
  const { run, pending } = useAction();
  const [choice, setChoice] = useState<Choice>();
  const [dialog, setDialog] = useState<'rename' | 'unregister' | 'abort' | 'stage-all-commit'>();
  const [pendingPushAfterCommit, setPendingPushAfterCommit] = useState(false);
  const [discardConfirm, setDiscardConfirm] = useState<DiscardConfirm>();
  const [dirtyBlockedOp, setDirtyBlockedOp] = useState<{
    label: string;
    retry: () => Promise<Result<GitOperationResult>>;
    doneMsg: string;
  }>();
  const [outputTick, setOutputTick] = useState(0);
  const [viewMode, setViewMode] = useState<ChangeViewMode>('list');
  const [filter, setFilter] = useState('');
  const [commitMessage, setCommitMessage] = useState('');
  const [amend, setAmend] = useState(false);
  const [selectedFile, setSelectedFile] = useState<SelectedGitFile | null>(null);
  const [canvasMode, setCanvasMode] = useState<CanvasMode>({ kind: 'working' });

  const [diffMode, setDiffMode] = useState<DiffLayoutMode>('side-by-side');
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const [diffState, setDiffState] = useState<{ diff: GitFileDiff | null; loading: boolean; error?: string }>({
    diff: null,
    loading: false,
  });
  const diffGenRef = useRef(0);

  const [conflictState, setConflictState] = useState<{
    conflict: GitConflictDetail | null;
    loading: boolean;
    error?: string;
  }>({ conflict: null, loading: false });
  const conflictGenRef = useRef(0);

  // M5 state: Stashes, Commits, Inspectors
  const [stashes, setStashes] = useState<GitStashEntry[]>([]);
  const [stashPreviewState, setStashPreviewState] = useState<{ preview: GitStashPreview | null; loading: boolean }>({
    preview: null,
    loading: false,
  });

  const [historyQuery, setHistoryQuery] = useState('');
  const [debouncedHistoryQuery, setDebouncedHistoryQuery] = useState('');
  const [showAllBranches, setShowAllBranches] = useState(false);
  const [historyState, setHistoryState] = useState<{ commits: GitLogEntry[]; loading: boolean }>({
    commits: [],
    loading: false,
  });

  const [commitDetailState, setCommitDetailState] = useState<{
    detail: GitCommitDetail | null;
    diff: GitFileDiff | null;
    loading: boolean;
  }>({ detail: null, diff: null, loading: false });

  const [timelineState, setTimelineState] = useState<{
    commits: GitLogEntry[];
    diff: GitFileDiff | null;
    loading: boolean;
  }>({ commits: [], diff: null, loading: false });

  const status = entry && 'status' in entry ? entry.status : undefined;
  const ready = status?.state === 'ready' ? status : undefined;
  const busy = Boolean(pending.write);
  const repositoryId = repo.id;
  const ref = { repositoryId };

  useEffect(() => {
    const t = setTimeout(() => setDebouncedHistoryQuery(historyQuery.trim()), 200);
    return () => clearTimeout(t);
  }, [historyQuery]);

  // Prefill `.git/MERGE_MSG` when entering merge resolution with empty commit message
  useEffect(() => {
    if (ready?.inProgress === 'merge' && !commitMessage.trim()) {
      void api.git.headCommitMessage({ repositoryId }).then((res) => {
        if (res.ok && res.value.mergeMessage) {
          setCommitMessage((cur) => (cur.trim() ? cur : res.value.mergeMessage!));
        }
      });
    }
  }, [repositoryId, ready?.inProgress]);

  // Keep selectedFile valid or pick first available file
  useEffect(() => {
    if (!changes) return;
    if (selectedFile) {
      const exists =
        (selectedFile.section === 'conflicted' && changes.conflicted.some((c) => c.path === selectedFile.path)) ||
        (selectedFile.section === 'staged' && changes.staged.some((c) => c.path === selectedFile.path)) ||
        (selectedFile.section === 'unstaged' && changes.unstaged.some((c) => c.path === selectedFile.path));
      if (exists) return;
    }
    if (changes.conflicted[0]) setSelectedFile({ section: 'conflicted', path: changes.conflicted[0].path });
    else if (changes.unstaged[0]) setSelectedFile({ section: 'unstaged', path: changes.unstaged[0].path });
    else if (changes.staged[0]) setSelectedFile({ section: 'staged', path: changes.staged[0].path });
    else setSelectedFile(null);
  }, [changes]);

  // Load stashes whenever repository refreshes
  useEffect(() => {
    if (!ready) return;
    void api.git.stashList({ repositoryId }).then((res) => {
      if (res.ok) setStashes(res.value);
    });
  }, [repositoryId, ready?.head, refreshTick]);

  // Load commit history list
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    setHistoryState((cur) => ({ ...cur, loading: true }));
    void api.git
      .log({
        repositoryId,
        limit: 80,
        branchOrAll: showAllBranches ? 'all' : 'HEAD',
        ...(debouncedHistoryQuery ? { query: debouncedHistoryQuery } : {}),
      })
      .then((res) => {
        if (cancelled) return;
        setHistoryState({ commits: res.ok ? res.value : [], loading: false });
      });
    return () => {
      cancelled = true;
    };
  }, [repositoryId, ready?.head, ready?.branch, showAllBranches, debouncedHistoryQuery, refreshTick]);

  // Load working diff whenever a staged or unstaged file is selected in working mode
  useEffect(() => {
    if (canvasMode.kind !== 'working' || !selectedFile || selectedFile.section === 'conflicted') {
      setDiffState({ diff: null, loading: false });
      return;
    }
    const mine = ++diffGenRef.current;
    setDiffState((cur) => ({ ...cur, loading: cur.diff === null }));
    const scope = selectedFile.section === 'staged' ? 'staged' : 'unstaged';
    void api.git.diff({ repositoryId, path: selectedFile.path, scope }).then((res) => {
      if (diffGenRef.current !== mine) return;
      setDiffState(
        res.ok ? { diff: res.value, loading: false } : { diff: null, loading: false, error: errorText(res.error) },
      );
    });
  }, [repositoryId, canvasMode.kind, selectedFile?.section, selectedFile?.path, changes]);

  // Load 3-way conflict detail whenever a conflicted file is selected in working mode
  useEffect(() => {
    if (canvasMode.kind !== 'working' || !selectedFile || selectedFile.section !== 'conflicted') {
      setConflictState({ conflict: null, loading: false });
      return;
    }
    const mine = ++conflictGenRef.current;
    setConflictState((cur) => ({ ...cur, loading: cur.conflict === null }));
    void api.git.readConflict({ repositoryId, path: selectedFile.path }).then((res) => {
      if (conflictGenRef.current !== mine) return;
      setConflictState(
        res.ok
          ? { conflict: res.value, loading: false }
          : { conflict: null, loading: false, error: errorText(res.error) },
      );
    });
  }, [repositoryId, canvasMode.kind, selectedFile?.section, selectedFile?.path, changes]);

  // Load Stash Inspector preview & file diff
  useEffect(() => {
    if (canvasMode.kind !== 'stash') return;
    let cancelled = false;
    setStashPreviewState((cur) => ({ ...cur, loading: true }));
    void api.git
      .stashShow({
        repositoryId,
        index: canvasMode.index,
        ...(canvasMode.path ? { path: canvasMode.path } : {}),
      })
      .then((res) => {
        if (cancelled) return;
        if (!res.ok) {
          setStashPreviewState({ preview: null, loading: false });
          return;
        }
        const firstPath = res.value.files[0]?.path ?? null;
        if (!canvasMode.path && firstPath) {
          setCanvasMode({ kind: 'stash', index: canvasMode.index, path: firstPath });
          return;
        }
        setStashPreviewState({ preview: res.value, loading: false });
      });
    return () => {
      cancelled = true;
    };
  }, [repositoryId, canvasMode]);

  // Load Commit Detail Inspector & file diff
  useEffect(() => {
    if (canvasMode.kind !== 'commit') return;
    let cancelled = false;
    setCommitDetailState((cur) => ({ ...cur, loading: true }));
    void api.git.commitDetail({ repositoryId, hash: canvasMode.hash }).then(async (res) => {
      if (cancelled) return;
      if (!res.ok) {
        setCommitDetailState({ detail: null, diff: null, loading: false });
        return;
      }
      const targetPath = canvasMode.path ?? res.value.files[0]?.path ?? null;
      if (!canvasMode.path && targetPath) {
        setCanvasMode({ kind: 'commit', hash: canvasMode.hash, path: targetPath });
        return;
      }
      const diffRes = targetPath
        ? await api.git.commitFileDiff({ repositoryId, hash: canvasMode.hash, path: targetPath })
        : null;
      if (cancelled) return;
      setCommitDetailState({
        detail: res.value,
        diff: diffRes && diffRes.ok ? diffRes.value : null,
        loading: false,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [repositoryId, canvasMode]);

  // Load Single-File Timeline (`git log --follow`) & commit diff
  useEffect(() => {
    if (canvasMode.kind !== 'timeline') return;
    let cancelled = false;
    setTimelineState((cur) => ({ ...cur, loading: true }));
    void api.git.log({ repositoryId, limit: 60, path: canvasMode.filePath }).then(async (res) => {
      if (cancelled) return;
      const list = res.ok ? res.value : [];
      const activeHash = canvasMode.hash ?? list[0]?.hash ?? null;
      if (!canvasMode.hash && activeHash) {
        setCanvasMode({ kind: 'timeline', filePath: canvasMode.filePath, hash: activeHash });
        return;
      }
      let diff: GitFileDiff | null = null;
      if (activeHash) {
        // Resolve the path name at that historical commit (in case `--follow` crossed a rename)
        const det = await api.git.commitDetail({ repositoryId, hash: activeHash });
        const matchedPath =
          det.ok && !det.value.files.some((f) => f.path === canvasMode.filePath)
            ? (det.value.files[0]?.path ?? canvasMode.filePath)
            : canvasMode.filePath;
        const dRes = await api.git.commitFileDiff({ repositoryId, hash: activeHash, path: matchedPath });
        if (dRes.ok) diff = dRes.value;
      }
      if (cancelled) return;
      setTimelineState({ commits: list, diff, loading: false });
    });
    return () => {
      cancelled = true;
    };
  }, [repositoryId, canvasMode]);

  const orderedFiles: SelectedGitFile[] = [
    ...(changes?.conflicted.map((c) => ({ section: 'conflicted' as const, path: c.path })) ?? []),
    ...(changes?.staged.map((c) => ({ section: 'staged' as const, path: c.path })) ?? []),
    ...(changes?.unstaged.map((c) => ({ section: 'unstaged' as const, path: c.path })) ?? []),
  ];
  const currentFileIdx = selectedFile
    ? orderedFiles.findIndex((f) => f.section === selectedFile.section && f.path === selectedFile.path)
    : -1;
  const hasBothScopes = Boolean(
    selectedFile &&
      changes?.staged.some((c) => c.path === selectedFile.path) &&
      changes?.unstaged.some((c) => c.path === selectedFile.path),
  );

  const write = async (
    operate: () => Promise<Result<GitOperationResult>>,
    done?: string | ((r: Extract<GitOperationResult, { kind: 'done' }>) => string),
    dirtyHelper?: { label: string; doneMsg: string },
  ) => {
    const result = await run('write', operate, { onFail: onReloadStatus });
    setOutputTick((n) => n + 1);
    if (!result) return undefined;
    onStatus(result.status);
    if (result.kind === 'rejected' && result.reason === 'dirty' && dirtyHelper) {
      setDirtyBlockedOp({ label: dirtyHelper.label, retry: operate, doneMsg: dirtyHelper.doneMsg });
      return result;
    }
    switch (result.kind) {
      case 'done':
        if (done) toast('success', typeof done === 'string' ? done : done(result));
        break;
      case 'needs-choice':
        setChoice(result);
        break;
      case 'conflict':
        setCanvasMode({ kind: 'working' });
        toast(
          'info',
          result.files.length
            ? `${opText(result.operation, '遇到冲突，请在右侧三路合并器解决')}`
            : `${opText(result.operation, '已暂停，请查看 Git 输出')}`,
        );
        break;
      case 'rejected':
        toast('error', result.message);
        break;
    }
    return result;
  };

  const handleToggleAmend = (next: boolean) => {
    setAmend(next);
    if (next && !commitMessage.trim()) {
      void api.git.headCommitMessage({ repositoryId }).then((r) => {
        if (r.ok && r.value.headMessage) setCommitMessage((cur) => (cur.trim() ? cur : r.value.headMessage!));
      });
    }
  };

  const executeCommit = async (alsoPush: boolean, stageAllFirst = false) => {
    const message = commitMessage.trim();
    if (!message) return;
    if (!amend && !stageAllFirst && ready?.inProgress === 'none') {
      const stagedCount = changes?.staged.length ?? 0;
      const unstagedCount = changes?.unstaged.length ?? 0;
      if (stagedCount === 0 && unstagedCount > 0) {
        setPendingPushAfterCommit(alsoPush);
        setDialog('stage-all-commit');
        return;
      }
    }
    if (stageAllFirst) {
      const stRes = await write(() => api.git.stage({ repositoryId, all: true }));
      if (!stRes || stRes.kind !== 'done') return;
    }
    const res = await write(
      () => api.git.commit({ repositoryId, message, amend }),
      amend ? '已修正提交' : '已提交更改',
    );
    if (res?.kind === 'done') {
      setCommitMessage('');
      setAmend(false);
      if (alsoPush) {
        await write(() => api.git.push(ref), '已推送');
      }
    }
  };

  const copyPath = (relPath: string) => {
    void navigator.clipboard?.writeText(relPath).then(
      () => toast('success', `已复制路径 ${relPath}`),
      () => toast('error', '复制失败'),
    );
  };

  const handleHunkAction = (hunkIndex: number, target: 'stage' | 'unstage' | 'discard') => {
    const d = diffState.diff;
    if (!d || d.kind !== 'text') return;
    const patch = buildHunkPatch({
      oldPath: d.oldPath,
      newPath: d.newPath,
      oldText: d.oldText,
      newText: d.newText,
      hunkIndex,
    });
    if (!patch) return;
    if (target === 'discard') {
      setDiscardConfirm({ kind: 'patch', patch, label: `${d.newPath} 的第 ${hunkIndex + 1} 处改动块` });
      return;
    }
    void write(
      () => api.git.applyPatch({ repositoryId, patch, target }),
      target === 'stage' ? '已暂存改动块' : '已取消暂存改动块',
    );
  };

  const handleSelectedLinesAction = (selection: SelectedDiffLines, target: 'stage' | 'unstage' | 'discard') => {
    const d = diffState.diff;
    if (!d || d.kind !== 'text') return;
    const patch = buildSelectedLinesPatch({
      oldPath: d.oldPath,
      newPath: d.newPath,
      oldText: d.oldText,
      newText: d.newText,
      selectedOldLines: selection.oldLines,
      selectedNewLines: selection.newLines,
      target,
    });
    if (!patch) return;
    if (target === 'discard') {
      setDiscardConfirm({ kind: 'patch', patch, label: `${d.newPath} 中所选的 ${selection.count} 行改动` });
      return;
    }
    void write(
      () => api.git.applyPatch({ repositoryId, patch, target }),
      target === 'stage' ? `已暂存所选 ${selection.count} 行` : `已取消暂存所选 ${selection.count} 行`,
    );
  };

  return (
    <>
      <header className="git-topbar">
        <div className="git-repo-strip">
          <div className="git-repo-pills" role="tablist" aria-label="已登记仓库">
            {repos.map((r) => {
              const st = summary(statuses.get(r.id));
              return (
                <button
                  key={r.id}
                  type="button"
                  className="git-repo-pill"
                  aria-current={r.id === repo.id ? 'true' : undefined}
                  onClick={() => onSelectRepo(r.id)}
                  title={`${r.name} (${st.text})`}
                >
                  <span className={`status-dot ${st.tone}`} />
                  <span className="ellipsis">{r.name}</span>
                </button>
              );
            })}
            <button type="button" className="btn btn-xs btn-ghost" disabled={registering} onClick={onRegisterRepo}>
              {registering ? <Spinner /> : <Icon name="plus" size={12} />}
              登记仓库
            </button>
          </div>
          <div className="head-actions">
            <button
              type="button"
              className="btn btn-xs btn-ghost btn-icon"
              aria-label="重新读取状态"
              title="重新读取状态"
              onClick={onReloadStatus}
            >
              <Icon name="refresh" size={14} />
            </button>
            <button
              type="button"
              className="btn btn-xs btn-ghost btn-icon"
              aria-label="改名"
              title="修改仓库显示名"
              onClick={() => setDialog('rename')}
            >
              <Icon name="pencil" size={14} />
            </button>
            <button
              type="button"
              className="btn btn-xs btn-ghost btn-icon"
              aria-label="移除登记"
              title="移除仓库登记"
              onClick={() => setDialog('unregister')}
            >
              <Icon name="trash" size={14} />
            </button>
          </div>
        </div>

        {!entry && <GitLoadingRows rows={1} />}
        {entry && 'failed' in entry && <LoadError message={entry.failed} onRetry={onReloadStatus} />}
        {status?.state === 'unavailable' && (
          <Notice
            tone="error"
            actions={
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setDialog('unregister')}>
                移除登记
              </button>
            }
          >
            仓库不可用：{unavailableText[status.reason]}。登记会保留，恢复目录后重新读取即可。
          </Notice>
        )}
        {ready && (
          <SyncToolbar
            repo={repo}
            status={ready}
            busy={busy}
            refreshTick={refreshTick}
            onFetch={() => void write(() => api.git.fetch(ref), '已 fetch')}
            onPull={() =>
              void write(() => api.git.pull(ref), '已 pull', { label: '拉取远端更新 (pull)', doneMsg: '已拉取并恢复本地改动' })
            }
            onPush={() => void write(() => api.git.push(ref), '已推送')}
            onSwitch={(branch) =>
              void write(
                () => api.git.switchBranch({ repositoryId, branch }),
                (r) => `已切换到 ${r.status.state === 'ready' ? r.status.branch ?? branch : branch}`,
                { label: `切换到分支 ${branch}`, doneMsg: `已切换到 ${branch} 并恢复本地改动` },
              )
            }
            onCreateBranch={async (name, startPoint, checkout) => {
              const res = await write(
                () => api.git.createBranch({ repositoryId, name, ...(startPoint ? { startPoint } : {}), checkout }),
                checkout ? `已创建并切换到 ${name}` : `已创建分支 ${name}`,
              );
              return res?.kind === 'done';
            }}
            onRenameBranch={async (oldName, newName) => {
              const res = await write(
                () => api.git.renameBranch({ repositoryId, oldName, newName }),
                `已将分支重命名为 ${newName}`,
              );
              return res?.kind === 'done';
            }}
            onDeleteBranch={async (name, force) => {
              const res = await run('write', () => api.git.deleteBranch({ repositoryId, name, force }), {
                onFail: onReloadStatus,
              });
              setOutputTick((n) => n + 1);
              if (!res) return 'failed';
              onStatus(res.status);
              if (res.kind === 'done') {
                toast('success', `已删除分支 ${name}`);
                return 'done';
              }
              if (res.kind === 'rejected' && !force && /未合并|强制删除/.test(res.message)) {
                return 'needs-force';
              }
              toast('error', res.kind === 'rejected' ? res.message : '删除分支失败');
              return 'failed';
            }}
          />
        )}
      </header>

      {ready && (
        <div className="git-workbench-grid">
          <div className="git-left-column">
            <GitChangesSidebar
              status={ready}
              changes={changes}
              viewMode={viewMode}
              filter={filter}
              commitMessage={commitMessage}
              amend={amend}
              busy={busy}
              selectedFile={canvasMode.kind === 'working' ? selectedFile : null}
              onFilterChange={setFilter}
              onViewModeChange={setViewMode}
              onCommitMessageChange={setCommitMessage}
              onToggleAmend={handleToggleAmend}
              onCommit={() => void executeCommit(false)}
              onCommitAndPush={() => void executeCommit(true)}
              onSelectFile={(sel) => {
                setCanvasMode({ kind: 'working' });
                setSelectedFile(sel);
              }}
              onStagePaths={(paths) => void write(() => api.git.stage({ repositoryId, paths }))}
              onStageAll={() => void write(() => api.git.stage({ repositoryId, all: true }), '已全部暂存')}
              onUnstagePaths={(paths) => void write(() => api.git.unstage({ repositoryId, paths }))}
              onUnstageAll={() => void write(() => api.git.unstage({ repositoryId, all: true }), '已全部取消暂存')}
              onRequestDiscardPaths={(paths, hasUntracked) => setDiscardConfirm({ kind: 'paths', paths, hasUntracked })}
              onRequestDiscardAll={() =>
                setDiscardConfirm({
                  kind: 'all',
                  count: changes?.unstaged.length ?? 0,
                  hasUntracked: Boolean(changes?.unstaged.some((c) => c.untracked)),
                })
              }
              onCopyPath={copyPath}
              onOpenFileHistory={(filePath) => setCanvasMode({ kind: 'timeline', filePath, hash: null })}
              onContinueOperation={() => void write(() => api.git.continueOperation(ref), '已完成操作')}
              onSkipOperation={() => void write(() => api.git.skipOperation(ref), '已跳过这个提交')}
              onAbortOperation={() => setDialog('abort')}
            />

            <details className="git-drawer">
              <summary className="git-drawer-summary">
                <span className="git-drawer-title">
                  <Icon name="archive" size={14} />
                  Stashes 暂存堆栈
                </span>
                <span className="badge git-group-badge">{stashes.length}</span>
              </summary>
              <div className="git-drawer-body">
                <GitStashDrawer
                  stashes={stashes}
                  canPush={ready.head !== null && (ready.dirty || ready.untracked > 0)}
                  busy={busy}
                  selectedIndex={canvasMode.kind === 'stash' ? canvasMode.index : null}
                  onPushStash={async (message, includeUntracked, keepIndex) => {
                    const res = await write(
                      () =>
                        api.git.stashPush({
                          repositoryId,
                          ...(message.trim() ? { message: message.trim() } : {}),
                          includeUntracked,
                          keepIndex,
                        }),
                      '已推入 Stash',
                    );
                    return res?.kind === 'done';
                  }}
                  onSelectStash={(index) => setCanvasMode({ kind: 'stash', index, path: null })}
                  onApplyStash={(index) =>
                    void write(() => api.git.stashApply({ repositoryId, index }), `已应用 stash@{${index}}`)
                  }
                  onPopStash={(index) =>
                    void write(() => api.git.stashPop({ repositoryId, index }), `已弹出恢复 stash@{${index}}`).then(
                      (r) => {
                        if (r?.kind === 'done' && canvasMode.kind === 'stash' && canvasMode.index === index) {
                          setCanvasMode({ kind: 'working' });
                        }
                      },
                    )
                  }
                  onDropStash={(index) =>
                    void write(() => api.git.stashDrop({ repositoryId, index }), `已丢弃 stash@{${index}}`).then(
                      (r) => {
                        if (r?.kind === 'done' && canvasMode.kind === 'stash' && canvasMode.index === index) {
                          setCanvasMode({ kind: 'working' });
                        }
                      },
                    )
                  }
                />
              </div>
            </details>

            <details className="git-drawer">
              <summary className="git-drawer-summary">
                <span className="git-drawer-title">
                  <Icon name="gitCommit" size={14} />
                  提交历史 (Commits)
                </span>
                <span className="caption muted">{historyState.commits.length} 条</span>
              </summary>
              <div className="git-drawer-body">
                <GitCommitsDrawer
                  commits={historyState.commits}
                  loading={historyState.loading}
                  query={historyQuery}
                  showAllBranches={showAllBranches}
                  selectedHash={canvasMode.kind === 'commit' ? canvasMode.hash : null}
                  onQueryChange={setHistoryQuery}
                  onToggleAllBranches={setShowAllBranches}
                  onSelectCommit={(hash) => setCanvasMode({ kind: 'commit', hash, path: null })}
                />
              </div>
            </details>

            <details className="git-drawer">
              <summary className="git-drawer-summary">
                <span className="git-drawer-title">
                  <Icon name="branch" size={14} />
                  从其他分支 cherry-pick
                </span>
                <span className="caption muted">摘取提交</span>
              </summary>
              <div className="git-drawer-body">
                <CherryPickCard
                  repositoryId={repositoryId}
                  status={ready}
                  busy={busy}
                  onPick={(commits, recordOrigin) =>
                    write(
                      () => api.git.cherryPick({ repositoryId, commits, recordOrigin }),
                      `已应用 ${commits.length} 个提交`,
                    )
                  }
                />
              </div>
            </details>

            <details className="git-drawer">
              <summary className="git-drawer-summary">
                <span className="git-drawer-title">
                  <Icon name="terminal" size={14} />
                  最近一次 Git 输出
                </span>
                <span className="caption muted">命令日志</span>
              </summary>
              <div className="git-drawer-body">
                <OutputCard repositoryId={repositoryId} tick={outputTick} />
              </div>
            </details>
          </div>

          <div className="git-right-column">
            {canvasMode.kind === 'stash' ? (
              <GitStashInspector
                stash={stashes.find((s) => s.index === canvasMode.index)}
                preview={stashPreviewState.preview}
                selectedPath={canvasMode.path}
                loading={stashPreviewState.loading}
                busy={busy}
                diffMode={diffMode}
                ignoreWhitespace={ignoreWhitespace}
                onDiffModeChange={setDiffMode}
                onIgnoreWhitespaceChange={setIgnoreWhitespace}
                onSelectPath={(path) => setCanvasMode({ kind: 'stash', index: canvasMode.index, path })}
                onApply={() =>
                  void write(() => api.git.stashApply({ repositoryId, index: canvasMode.index }), '已应用 Stash')
                }
                onPop={() =>
                  void write(() => api.git.stashPop({ repositoryId, index: canvasMode.index }), '已弹出恢复 Stash').then(
                    (r) => {
                      if (r?.kind === 'done') setCanvasMode({ kind: 'working' });
                    },
                  )
                }
                onBackToWorking={() => setCanvasMode({ kind: 'working' })}
              />
            ) : canvasMode.kind === 'commit' ? (
              <GitCommitInspector
                detail={commitDetailState.detail}
                diff={commitDetailState.diff}
                selectedPath={canvasMode.path}
                loading={commitDetailState.loading}
                diffMode={diffMode}
                ignoreWhitespace={ignoreWhitespace}
                onDiffModeChange={setDiffMode}
                onIgnoreWhitespaceChange={setIgnoreWhitespace}
                onSelectPath={(path) => setCanvasMode({ kind: 'commit', hash: canvasMode.hash, path })}
                onOpenFileHistory={(filePath) => setCanvasMode({ kind: 'timeline', filePath, hash: canvasMode.hash })}
                onBackToWorking={() => setCanvasMode({ kind: 'working' })}
              />
            ) : canvasMode.kind === 'timeline' ? (
              <GitFileTimelineInspector
                filePath={canvasMode.filePath}
                commits={timelineState.commits}
                selectedHash={canvasMode.hash}
                diff={timelineState.diff}
                loading={timelineState.loading}
                diffMode={diffMode}
                ignoreWhitespace={ignoreWhitespace}
                onDiffModeChange={setDiffMode}
                onIgnoreWhitespaceChange={setIgnoreWhitespace}
                onSelectCommit={(hash) => setCanvasMode({ kind: 'timeline', filePath: canvasMode.filePath, hash })}
                onBackToWorking={() => setCanvasMode({ kind: 'working' })}
              />
            ) : selectedFile && selectedFile.section !== 'conflicted' ? (
              <GitDiffView
                diff={diffState.diff}
                loading={diffState.loading}
                error={diffState.error}
                scope={selectedFile.section}
                hasBothScopes={hasBothScopes}
                mode={diffMode}
                ignoreWhitespace={ignoreWhitespace}
                busy={busy}
                canPrevFile={currentFileIdx > 0}
                canNextFile={currentFileIdx >= 0 && currentFileIdx < orderedFiles.length - 1}
                onModeChange={setDiffMode}
                onIgnoreWhitespaceChange={setIgnoreWhitespace}
                onScopeChange={(nextScope) => setSelectedFile({ section: nextScope, path: selectedFile.path })}
                onPrevFile={currentFileIdx > 0 ? () => setSelectedFile(orderedFiles[currentFileIdx - 1]!) : undefined}
                onNextFile={
                  currentFileIdx >= 0 && currentFileIdx < orderedFiles.length - 1
                    ? () => setSelectedFile(orderedFiles[currentFileIdx + 1]!)
                    : undefined
                }
                onStageFile={() => void write(() => api.git.stage({ repositoryId, paths: [selectedFile.path] }))}
                onUnstageFile={() => void write(() => api.git.unstage({ repositoryId, paths: [selectedFile.path] }))}
                onDiscardFile={() => {
                  const isUntracked = Boolean(
                    changes?.unstaged.find((c) => c.path === selectedFile.path)?.untracked,
                  );
                  setDiscardConfirm({ kind: 'paths', paths: [selectedFile.path], hasUntracked: isUntracked });
                }}
                onOpenFileHistory={(filePath) => setCanvasMode({ kind: 'timeline', filePath, hash: null })}
                onStageHunk={(idx) => handleHunkAction(idx, 'stage')}
                onUnstageHunk={(idx) => handleHunkAction(idx, 'unstage')}
                onDiscardHunk={(idx) => handleHunkAction(idx, 'discard')}
                onStageSelectedLines={(sel) => handleSelectedLinesAction(sel, 'stage')}
                onUnstageSelectedLines={(sel) => handleSelectedLinesAction(sel, 'unstage')}
                onDiscardSelectedLines={(sel) => handleSelectedLinesAction(sel, 'discard')}
              />
            ) : selectedFile?.section === 'conflicted' ? (
              <GitMergeEditor
                conflict={conflictState.conflict}
                loading={conflictState.loading}
                error={conflictState.error}
                busy={busy}
                onResolve={(strategy) =>
                  void write(
                    () => api.git.resolveConflict({ repositoryId, path: selectedFile.path, strategy }),
                    '已完成合并并暂存该冲突文件',
                  )
                }
              />
            ) : (
              <div className="git-canvas-card">
                <div className="git-canvas-empty">
                  <Icon name="circleCheck" size={40} />
                  <p>工作区干净，可从左侧打开历史提交或 Stash 查看差异</p>
                  <p className="caption muted">
                    当前分支：{ready.branch ?? '分离头指针'} · {ready.head ?? '空仓库（尚未提交）'}
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {dirtyBlockedOp && (
        <Dialog
          title="本地有未提交改动，是否暂存到 Stash 后继续？"
          description={`Git 因工作区存在本地修改阻止了“${dirtyBlockedOp.label}”。是否自动将当前改动推入 Stash，完成操作后立即弹出恢复（Pop）？`}
          onClose={() => setDirtyBlockedOp(undefined)}
          footer={
            <>
              <button type="button" className="btn btn-sm btn-ghost" data-close onClick={() => setDirtyBlockedOp(undefined)}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={async () => {
                  const captured = dirtyBlockedOp;
                  setDirtyBlockedOp(undefined);
                  const pushed = await write(() =>
                    api.git.stashPush({ repositoryId, message: `auto-stash: ${captured.label}`, includeUntracked: true }),
                  );
                  if (pushed?.kind !== 'done') return;
                  const retried = await write(captured.retry);
                  if (retried?.kind === 'done') {
                    await write(() => api.git.stashPop({ repositoryId, index: 0 }), captured.doneMsg);
                  }
                }}
              >
                暂存、执行并恢复
              </button>
            </>
          }
        />
      )}

      {discardConfirm && (
        <Dialog
          title={
            discardConfirm.kind === 'all'
              ? `放弃全部 ${discardConfirm.count} 项更改？`
              : discardConfirm.kind === 'patch'
                ? `放弃 ${discardConfirm.label}？`
                : '放弃所选文件的更改？'
          }
          description={
            discardConfirm.kind === 'patch'
              ? '此操作将在工作区反向还原所选代码改动，丢失的内容无法撤销。'
              : discardConfirm.hasUntracked
                ? '此操作将丢弃已跟踪文件的未暂存修改，并从磁盘永久删除未跟踪的新文件，无法撤销。'
                : '此操作将把文件的未暂存修改还原为索引中的状态，丢失的内容无法找回。'
          }
          onClose={() => setDiscardConfirm(undefined)}
          footer={
            <>
              <button type="button" className="btn btn-sm btn-ghost" data-close onClick={() => setDiscardConfirm(undefined)}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={() => {
                  const currentConfirm = discardConfirm;
                  setDiscardConfirm(undefined);
                  if (currentConfirm.kind === 'all') {
                    void write(() => api.git.discard({ repositoryId, all: true, includeUntracked: true }), '已放弃全部更改');
                  } else if (currentConfirm.kind === 'patch') {
                    void write(
                      () => api.git.applyPatch({ repositoryId, patch: currentConfirm.patch, target: 'discard' }),
                      '已放弃所选代码改动',
                    );
                  } else {
                    void write(
                      () => api.git.discard({ repositoryId, paths: currentConfirm.paths, includeUntracked: true }),
                      '已放弃更改',
                    );
                  }
                }}
              >
                确认放弃
              </button>
            </>
          }
        >
          {discardConfirm.kind === 'paths' && (
            <ul className="git-files" data-selectable>
              {discardConfirm.paths.map((p) => (
                <li key={p} className="mono">
                  {p}
                </li>
              ))}
            </ul>
          )}
        </Dialog>
      )}

      {dialog === 'stage-all-commit' && (
        <Dialog
          title="暂存区为空，是否全部暂存并提交？"
          description={`当前没有已暂存的文件，但工作区有 ${changes?.unstaged.length ?? 0} 项更改。是否自动暂存全部更改并立即提交？`}
          onClose={() => setDialog(undefined)}
          footer={
            <>
              <button type="button" className="btn btn-sm btn-ghost" data-close onClick={() => setDialog(undefined)}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => {
                  const alsoPush = pendingPushAfterCommit;
                  setDialog(undefined);
                  void executeCommit(alsoPush, true);
                }}
              >
                全部暂存并提交
              </button>
            </>
          }
        />
      )}

      {choice?.choice === 'pull-strategy' && (
        <Dialog
          title="本地和远端已经分叉"
          onClose={() => setChoice(undefined)}
          description={`本地有 ${ready?.ahead ?? '若干'} 个提交还没推送，${choice.branch ?? '上游'} 有 ${ready?.behind ?? '若干'} 个新提交，不能直接快进。选择这一次的处理方式：`}
          footer={
            <>
              <button type="button" className="btn btn-sm btn-ghost" data-close onClick={() => setChoice(undefined)}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-sm btn-secondary"
                onClick={() => {
                  setChoice(undefined);
                  void write(() => api.git.pull({ repositoryId, strategy: 'merge' }), '已 pull（merge）');
                }}
              >
                merge
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => {
                  setChoice(undefined);
                  void write(() => api.git.pull({ repositoryId, strategy: 'rebase' }), '已 pull（rebase）');
                }}
              >
                rebase
              </button>
            </>
          }
        >
          <ul className="choice-notes caption muted">
            <li>
              <b>rebase</b>：把本地提交接到远端提交之后，历史保持一条线。
            </li>
            <li>
              <b>merge</b>：保留两边的提交，生成一个合并提交。
            </li>
            <li>只对这一次生效。遇到冲突会停下，在工作台内处理。</li>
          </ul>
        </Dialog>
      )}

      {choice?.choice === 'set-upstream' && (
        <Dialog
          title="当前分支还没有上游"
          onClose={() => setChoice(undefined)}
          description={`推送到 ${choice.remote} 的同名分支 ${choice.branch ?? ''}，并建立关联？之后直接推送即可。`}
          footer={
            <>
              <button type="button" className="btn btn-sm btn-ghost" data-close onClick={() => setChoice(undefined)}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => {
                  setChoice(undefined);
                  void write(
                    () => api.git.push({ repositoryId, setUpstream: true }),
                    `已推送到 ${choice.remote}/${choice.branch ?? ''}`,
                  );
                }}
              >
                推送并关联
              </button>
            </>
          }
        />
      )}

      {dialog === 'abort' && ready && ready.inProgress !== 'none' && (
        <Dialog
          title={`中止${ready.inProgress === 'merge' ? '' : ' '}${operationName[ready.inProgress]}？`}
          description={
            ready.inProgress === 'cherry-pick'
              ? '仓库会回到这次 cherry-pick 之前，这一轮已经应用的提交也会撤回。'
              : '仓库会回到这次操作之前。'
          }
          onClose={() => setDialog(undefined)}
          footer={
            <>
              <button type="button" className="btn btn-sm btn-ghost" data-close onClick={() => setDialog(undefined)}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-sm btn-strong"
                onClick={() => {
                  setDialog(undefined);
                  void write(() => api.git.abortOperation(ref), '已中止，仓库回到操作之前');
                }}
              >
                中止
              </button>
            </>
          }
        />
      )}

      {dialog === 'rename' && <RenameDialog repo={repo} onClose={() => setDialog(undefined)} onReload={onReloadList} />}
      {dialog === 'unregister' && (
        <UnregisterDialog repo={repo} onClose={() => setDialog(undefined)} onReload={onReloadList} />
      )}
    </>
  );
}

function SyncToolbar({
  repo,
  status: s,
  busy,
  refreshTick,
  onFetch,
  onPull,
  onPush,
  onSwitch,
  onCreateBranch,
  onRenameBranch,
  onDeleteBranch,
}: {
  repo: GitRepository;
  status: Ready;
  busy: boolean;
  refreshTick: number;
  onFetch: () => void;
  onPull: () => void;
  onPush: () => void;
  onSwitch: (branch: string) => void;
  onCreateBranch: (name: string, startPoint: string | undefined, checkout: boolean) => Promise<boolean>;
  onRenameBranch: (oldName: string, newName: string) => Promise<boolean>;
  onDeleteBranch: (name: string, force: boolean) => Promise<'done' | 'needs-force' | 'failed'>;
}) {
  const branches = useLive(() => api.git.branches({ repositoryId: s.repositoryId }), [], [
    s.repositoryId,
    s.branch,
    s.head,
    s.upstream,
    refreshTick,
  ]);
  const stuck = s.inProgress !== 'none';
  const blockedTitle = stuck ? '请先处理进行中的操作' : undefined;

  return (
    <div className="git-repo-meta-bar">
      <div className="git-sync-left">
        <GitBranchSelector
          status={s}
          branches={branches.data ?? []}
          busy={busy}
          onSwitchBranch={onSwitch}
          onCreateBranch={onCreateBranch}
          onRenameBranch={onRenameBranch}
          onDeleteBranch={onDeleteBranch}
        />

        {s.head && (
          <span className="mono caption muted" data-selectable>
            {s.head}
          </span>
        )}

        {s.upstream ? (
          <span className="git-divergence-pill" title={`上游分支 ${s.upstream}`}>
            <span className="mono">{s.upstream}</span>
            <span className="git-count" title={`领先 ${s.ahead} 个提交`}>
              ↑{s.ahead}
            </span>
            <span className="git-count" title={`落后 ${s.behind} 个提交`}>
              ↓{s.behind}
            </span>
          </span>
        ) : (
          <span className="caption muted">{s.branch ? '尚未关联上游' : '分离头指针'}</span>
        )}

        <span className="mono ellipsis git-root-path" title={repo.root} data-selectable>
          {repo.root}
        </span>
      </div>

      <div className="git-sync-right">
        {busy && (
          <span className="caption muted git-inline-busy">
            <Spinner />
            执行中
          </span>
        )}
        <button
          type="button"
          className="btn btn-sm btn-secondary"
          disabled={busy || stuck}
          title={blockedTitle}
          onClick={onFetch}
        >
          <Icon name="refresh" size={14} />
          抓取
        </button>
        <button
          type="button"
          className="btn btn-sm btn-secondary"
          disabled={busy || stuck || !s.branch || !s.upstream}
          title={
            blockedTitle ??
            (!s.branch ? '当前不在分支上' : !s.upstream ? '当前分支没有上游' : '快进拉取；分叉时可选择策略')
          }
          onClick={onPull}
        >
          <Icon name="download" size={14} />
          拉取
        </button>
        <button
          type="button"
          className={`btn btn-sm ${!s.upstream && s.branch ? 'btn-primary' : 'btn-secondary'}`}
          disabled={busy || stuck || !s.branch}
          title={blockedTitle ?? (!s.branch ? '当前不在分支上' : undefined)}
          onClick={onPush}
        >
          <Icon name="upload" size={14} />
          {!s.upstream && s.branch ? '发布分支' : '推送'}
        </button>
      </div>
    </div>
  );
}

function CherryPickCard({
  repositoryId,
  status: s,
  busy,
  onPick,
}: {
  repositoryId: string;
  status: Ready;
  busy: boolean;
  onPick: (commits: string[], recordOrigin: boolean) => Promise<GitOperationResult | undefined>;
}) {
  const branches = useLive(() => api.git.branches({ repositoryId }), [], [repositoryId, s.branch, s.upstream]);
  const [source, setSource] = useState('');
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [recordOrigin, setRecordOrigin] = useState(false);
  const [list, setList] = useState<{ commits: GitCommit[]; error?: string; loading: boolean }>({
    commits: [],
    loading: false,
  });
  const generation = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 250);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => {
    if (!source) {
      setList({ commits: [], loading: false });
      return;
    }
    const mine = ++generation.current;
    setList((cur) => ({ ...cur, loading: true }));
    void api.git.candidates({ repositoryId, source, ...(debounced ? { query: debounced } : {}) }).then((r) => {
      if (mine !== generation.current) return;
      setList(r.ok ? { commits: r.value, loading: false } : { commits: [], loading: false, error: errorText(r.error) });
      if (r.ok) setPicked((p) => new Set([...p].filter((h) => r.value.some((c) => c.hash === h))));
    });
  }, [repositoryId, source, debounced, s.head, s.branch]);

  const sources = (branches.data ?? []).filter(
    (b: GitBranch) => !(b.kind === 'local' && b.current) && b.name !== s.upstream,
  );
  const toggle = (hash: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(hash)) n.delete(hash);
      else n.add(hash);
      return n;
    });
  const allOn = list.commits.length > 0 && list.commits.every((c) => picked.has(c.hash));
  const stuck = s.inProgress !== 'none';
  const apply = async () => {
    const result = await onPick([...picked], recordOrigin);
    if (result?.kind === 'done' || result?.kind === 'conflict') setPicked(new Set());
  };

  return (
    <>
      <div className="field-row">
        <select
          className="select btn-sm git-cherry-source-select"
          aria-label="来源分支"
          value={source}
          disabled={!branches.data}
          onChange={(e) => {
            setSource(e.target.value);
            setPicked(new Set());
          }}
        >
          <option value="">选择来源分支…</option>
          {sources.some((b) => b.kind === 'local') && (
            <optgroup label="本地">
              {sources
                .filter((b) => b.kind === 'local')
                .map((b) => (
                  <option key={b.name} value={b.name}>
                    {b.name}
                  </option>
                ))}
            </optgroup>
          )}
          {sources.some((b) => b.kind === 'remote') && (
            <optgroup label="远端">
              {sources
                .filter((b) => b.kind === 'remote')
                .map((b) => (
                  <option key={b.name} value={b.name}>
                    {b.name}
                  </option>
                ))}
            </optgroup>
          )}
        </select>
        <label className="search git-cherry-search">
          <Icon name="search" size={14} />
          <input
            className="input btn-sm"
            placeholder="按提交信息或作者搜索"
            value={query}
            disabled={!source}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="搜索提交"
          />
        </label>
      </div>
      {!source && (
        <p className="caption muted">
          列出来源分支有、当前分支没有的提交（已应用内容自动隐藏，合并提交不列出）。
        </p>
      )}
      {source && list.error && <Notice tone="error">{list.error}</Notice>}
      {source && !list.error && (
        <>
          <div className="git-commits" aria-busy={list.loading}>
            {list.commits.length > 0 && (
              <label className="git-commit git-commit-all">
                <input
                  type="checkbox"
                  checked={allOn}
                  onChange={() => setPicked(allOn ? new Set() : new Set(list.commits.map((c) => c.hash)))}
                />
                <span className="caption muted">
                  全选（{list.commits.length} 个{list.commits.length >= 200 ? '，只显示最近 200 个' : ''}）
                </span>
              </label>
            )}
            {list.commits.map((c) => (
              <label key={c.hash} className="git-commit">
                <input type="checkbox" checked={picked.has(c.hash)} onChange={() => toggle(c.hash)} />
                <span className="mono caption muted">{c.shortHash}</span>
                <span className="grow ellipsis" title={c.subject}>
                  {c.subject}
                </span>
                <span className="caption muted git-commit-meta">
                  {c.author} · {commitDate(c.date)}
                </span>
              </label>
            ))}
            {list.commits.length === 0 && (
              <p className="caption muted git-empty-commits">
                {list.loading ? '读取中…' : debounced ? '没有匹配的提交' : '没有可以 cherry-pick 的提交'}
              </p>
            )}
          </div>
          <div className="field-row">
            <label className="checkbox-label">
              <input type="checkbox" checked={recordOrigin} onChange={(e) => setRecordOrigin(e.target.checked)} />
              记录来源（-x）
            </label>
            <span className="grow" />
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={picked.size === 0 || busy || stuck}
              title={stuck ? '先处理进行中的操作' : undefined}
              onClick={() => void apply()}
            >
              {busy && <Spinner />}
              {picked.size ? `应用 ${picked.size} 个提交` : '应用所选提交'}
            </button>
          </div>
        </>
      )}
    </>
  );
}

function OutputCard({ repositoryId, tick }: { repositoryId: string; tick: number }) {
  const [output, setOutput] = useState<{ value: GitOutput | null; error?: string }>();
  useEffect(() => {
    let gone = false;
    void api.git.lastOutput({ repositoryId }).then((r) => {
      if (!gone) setOutput(r.ok ? { value: r.value } : { value: null, error: errorText(r.error) });
    });
    return () => {
      gone = true;
    };
  }, [repositoryId, tick]);
  const o = output?.value;
  return (
    <>
      {o && (
        <div className="git-output-meta caption muted">
          <span>
            {new Date(o.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
          </span>
          <span className={`badge ${o.exitCode === 0 ? 'badge-outline' : 'badge-warning'}`}>
            {o.exitCode === null ? '超时终止' : `退出码 ${o.exitCode}`}
          </span>
        </div>
      )}
      {output?.error && <Notice tone="error">{output.error}</Notice>}
      {!o && !output?.error && <p className="caption muted">本次打开应用后还没有执行过 Git 写操作。</p>}
      {o && (
        <>
          <pre className="cmd git-command" data-selectable>
            {o.command}
          </pre>
          {o.truncated && <p className="caption muted">输出较长，只保留了末尾部分。</p>}
          <div className="log-view git-log" data-selectable>
            {o.output ? (
              o.output.split('\n').map((line, i) => (
                <div key={i} className="log-line">
                  {line || ' '}
                </div>
              ))
            ) : (
              <span className="muted">没有输出</span>
            )}
          </div>
        </>
      )}
    </>
  );
}

function RenameDialog({ repo, onClose, onReload }: { repo: GitRepository; onClose: () => void; onReload: () => void }) {
  const { run, pending } = useAction();
  const [name, setName] = useState(repo.name);
  const save = async () => {
    if (!name.trim()) return;
    const r = await run(
      'rename',
      () => api.git.rename({ id: repo.id, expectedRevision: repo.revision, name: name.trim() }),
      { onFail: onReload },
    );
    if (r) onClose();
  };
  return (
    <Dialog
      title="改名"
      description={`只改在 ${PRODUCT_NAME} 里显示的名称，不影响仓库目录。`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-sm btn-ghost" data-close onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={!name.trim() || pending.rename}
            onClick={() => void save()}
          >
            {pending.rename && <Spinner />}
            保存
          </button>
        </>
      }
    >
      <input
        className="input full"
        aria-label="仓库名称"
        maxLength={80}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onFocus={(e) => e.target.select()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void save();
        }}
      />
    </Dialog>
  );
}

function UnregisterDialog({
  repo,
  onClose,
  onReload,
}: {
  repo: GitRepository;
  onClose: () => void;
  onReload: () => void;
}) {
  const { run, pending } = useAction();
  return (
    <Dialog
      title={`移除“${repo.name}”的登记？`}
      description="只从这个项目里移除登记，磁盘上的仓库和文件都不会动。之后可以重新登记。"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-sm btn-ghost" data-close onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-sm btn-danger"
            disabled={pending.remove}
            onClick={async () => {
              const r = await run(
                'remove',
                () => api.git.unregister({ id: repo.id, expectedRevision: repo.revision }),
                { success: '已移除登记', onFail: onReload },
              );
              if (r) onClose();
            }}
          >
            {pending.remove && <Spinner />}
            移除登记
          </button>
        </>
      }
    />
  );
}
