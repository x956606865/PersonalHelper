import './git.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  GitStashCompareMode,
  GitStashEntry,
  GitStashPreview,
  GitStatus,
} from '../../contracts/git';
import { api, errorText } from '../lib/bridge';
import { useLive } from '../lib/live';
import { Icon } from '../components/icon';
import { Dialog, LoadError, Notice, Spinner, useAction, useToast } from '../components/ui';
import { GitChangesSidebar, GitReadOnlyFileList, GitViewTabBar } from './git-changes';
import type { ChangeViewMode, GitWorkbenchTab, SelectedGitFile } from './git-changes';
import { GitDiffView } from './git-diff-view';
import type { DiffLayoutMode, SelectedDiffLines } from './git-diff-view';
import { buildHunkPatch, buildSelectedLinesPatch, isFormattingOnlyChange } from '../../core/git-diff';
import { sanitizeGeneratedCommitMessage } from '../../core/git-commit-message';
import { chatErrorText } from '../chat/chat-models';
import {
  addPathToIgnoreRules,
  canRepresentInLocalIgnore,
  extractMentionedPathsFromGitMessage,
  filterLocallyIgnoredPaths,
  removePathFromIgnoreRules,
} from '../../core/git-local-ignore';
import { GitMergeEditor } from './git-merge-editor';
import type { MergeEditorDraftState } from './git-merge-editor';
import {
  GitBranchSelector,
  GitCommitDetailCanvas,
  GitCommitsSidebar,
  GitStashDetailCanvas,
  GitStashesSidebar,
} from './git-history';

type Ready = Extract<GitStatus, { state: 'ready' }>;
type StatusEntry = { status: GitStatus } | { failed: string };
type Tone = 'ok' | 'warn' | 'bad' | '';
type Choice = Extract<GitOperationResult, { kind: 'needs-choice' }>;
type DiscardConfirm =
  | {
      kind: 'all';
      count: number;
      paths: string[];
      hasUntracked: boolean;
      targetKinds: Record<string, 'tracked' | 'untracked'>;
    }
  | {
      kind: 'paths';
      paths: string[];
      hasUntracked: boolean;
      targetKinds: Record<string, 'tracked' | 'untracked'>;
      customTitle?: string;
      expectedSnapshots?: Record<string, string>;
    }
  | { kind: 'patch'; patch: string; label: string; expectedSnapshotToken?: string };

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

export type GitStatusEntry = StatusEntry;
export { GitLoadingRows, RepoWorkbench };

function RepoWorkbench({
  repos,
  repo,
  repoProjectLabels,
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
  repoProjectLabels?: ReadonlyMap<string, string>;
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
  const [dialog, setDialog] = useState<'rename' | 'unregister' | 'abort' | 'stage-all-commit' | 'local-ignore'>();
  const [pendingPushAfterCommit, setPendingPushAfterCommit] = useState(false);
  const [localIgnoreRules, setLocalIgnoreRules] = useState('');
  const [blockedIgnoredPaths, setBlockedIgnoredPaths] = useState<Set<string>>(new Set());
  const [formattingOnlySnapshots, setFormattingOnlySnapshots] = useState<Map<string, string>>(new Map());
  const formattingOnlyPaths = useMemo(() => new Set(formattingOnlySnapshots.keys()), [formattingOnlySnapshots]);
  const [discardConfirm, setDiscardConfirm] = useState<DiscardConfirm>();
  const [dirtyBlockedOp, setDirtyBlockedOp] = useState<{
    label: string;
    retry: () => Promise<Result<GitOperationResult>>;
    doneMsg: string;
  }>();
  const [outputTick, setOutputTick] = useState(0);

  // Top 5 Peer View Tab state (GIT-R34)
  const [activeTab, setActiveTab] = useState<GitWorkbenchTab>('changes');
  const [viewMode, setViewMode] = useState<ChangeViewMode>('list');
  const [filter, setFilter] = useState('');
  const [commitMessage, setCommitMessage] = useState('');
  const [amend, setAmend] = useState(false);
  const [generatingCommitMessage, setGeneratingCommitMessage] = useState(false);
  const [prevCommitDraft, setPrevCommitDraft] = useState<string | null>(null);
  const aiCommitSessionRef = useRef<{ requestId: string; rawText: string; fallbackDraft: string } | null>(null);
  const [selectedFile, setSelectedFile] = useState<SelectedGitFile | null>(null);

  // Diff & Merge state
  const [diffMode, setDiffMode] = useState<DiffLayoutMode>('side-by-side');
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const [filterFormattingNoise, setFilterFormattingNoise] = useState(false);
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

  // Stashes tab master-detail state
  const [stashes, setStashes] = useState<GitStashEntry[]>([]);
  const [selectedStashIndex, setSelectedStashIndex] = useState<number | null>(null);
  const [selectedStashPath, setSelectedStashPath] = useState<string | null>(null);
  const [stashScope, setStashScope] = useState<'worktree' | 'index'>('worktree');
  const [stashCompareMode, setStashCompareMode] = useState<GitStashCompareMode>('current');
  const [stashPreviewState, setStashPreviewState] = useState<{
    preview: GitStashPreview | null;
    loading: boolean;
    key: string;
  }>({
    preview: null,
    loading: false,
    key: '',
  });

  // Commits & Timeline tab master-detail state
  const [historyQuery, setHistoryQuery] = useState('');
  const [debouncedHistoryQuery, setDebouncedHistoryQuery] = useState('');
  const [showAllBranches, setShowAllBranches] = useState(false);
  const [timelineFilePath, setTimelineFilePath] = useState<string | null>(null);
  const [selectedCommitHash, setSelectedCommitHash] = useState<string | null>(null);
  const [selectedCommitPath, setSelectedCommitPath] = useState<string | null>(null);
  const [historyState, setHistoryState] = useState<{ commits: GitLogEntry[]; loading: boolean }>({
    commits: [],
    loading: false,
  });
  const [commitDetailState, setCommitDetailState] = useState<{
    detail: GitCommitDetail | null;
    diff: GitFileDiff | null;
    loading: boolean;
  }>({ detail: null, diff: null, loading: false });

  // Cherry-pick tab master-detail preview state
  const [cherryPreviewHash, setCherryPreviewHash] = useState<string | null>(null);
  const [cherryPreviewPath, setCherryPreviewPath] = useState<string | null>(null);
  const [cherryDetailState, setCherryDetailState] = useState<{
    detail: GitCommitDetail | null;
    diff: GitFileDiff | null;
    loading: boolean;
  }>({ detail: null, diff: null, loading: false });

  // Output tab state
  const [outputState, setOutputState] = useState<{ value: GitOutput | null; error?: string }>({ value: null });

  const status = entry && 'status' in entry ? entry.status : undefined;
  const ready = status?.state === 'ready' ? status : undefined;
  const busy = Boolean(pending.write);
  const repositoryId = repo.id;
  const ref = { repositoryId };
  const mergeDraftsRef = useRef<Map<string, MergeEditorDraftState>>(new Map());
  const handleMergeDraftChange = useCallback((filePath: string, draft: MergeEditorDraftState | null) => {
    if (draft) mergeDraftsRef.current.set(filePath, draft);
    else mergeDraftsRef.current.delete(filePath);
  }, []);

  useEffect(() => {
    mergeDraftsRef.current.clear();
  }, [repositoryId]);

  // Stream AI-generated commit messages into the commit composer
  useEffect(() => {
    return api.ai.onText((delta) => {
      const session = aiCommitSessionRef.current;
      if (!session || delta.requestId !== session.requestId || !('text' in delta)) return;
      session.rawText += delta.text;
      const cleaned = sanitizeGeneratedCommitMessage(session.rawText);
      setCommitMessage(cleaned || session.rawText.trimStart());
    });
  }, []);

  useEffect(() => {
    setGeneratingCommitMessage(false);
    setPrevCommitDraft(null);
    return () => {
      const active = aiCommitSessionRef.current;
      if (active) {
        aiCommitSessionRef.current = null;
        void api.ai.request({ kind: 'cancelGeneration', requestId: active.requestId }).catch(() => {});
      }
    };
  }, [repositoryId]);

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

  // Load app-only Local Ignore rules (GIT-R35)
  useEffect(() => {
    void api.git.getLocalIgnore({ repositoryId }).then((res) => {
      if (res.ok) setLocalIgnoreRules(res.value.rulesText);
    });
  }, [repositoryId, refreshTick]);

  const repoIgnoreCase = Boolean(changes?.ignoreCase);

  const locallyIgnoredPaths = useMemo(() => {
    if (!changes || !localIgnoreRules.trim()) return new Set<string>();
    const allPaths = [
      ...changes.conflicted.map((c) => c.path),
      ...changes.staged.map((c) => c.path),
      ...changes.unstaged.map((c) => c.path),
    ];
    return filterLocallyIgnoredPaths(allPaths, localIgnoreRules, { ignoreCase: repoIgnoreCase });
  }, [changes, localIgnoreRules, repoIgnoreCase]);

  const visibleUnstagedEntries = useMemo(
    () => (changes?.unstaged ?? []).filter((c) => !locallyIgnoredPaths.has(c.path)),
    [changes, locallyIgnoredPaths],
  );

  // Detect pure-formatting modified files (`status === 'M'`, zero mode changes) and bind their worktree snapshot tokens (GIT-R36)
  useEffect(() => {
    const candidates = visibleUnstagedEntries
      .filter((c) => c.status === 'M' && !c.untracked && !c.modeChanged)
      .slice(0, 25);
    if (candidates.length === 0) {
      setFormattingOnlySnapshots((prev) => (prev.size === 0 ? prev : new Map()));
      return;
    }
    let cancelled = false;
    void Promise.all(
      candidates.map(async (entry) => {
        const res = await api.git.diff({ repositoryId, path: entry.path, scope: 'unstaged' });
        if (!res.ok || res.value.kind !== 'text') return null;
        const d = res.value;
        if (
          d.cleanFiltered ||
          d.modeChanged ||
          d.oldMode === '120000' ||
          d.newMode === '120000' ||
          d.oldMode === '160000' ||
          d.newMode === '160000' ||
          (d.oldMode && d.newMode && d.oldMode !== d.newMode)
        ) {
          return null;
        }
        if (!isFormattingOnlyChange(d.oldText, d.newText, entry.path)) return null;
        return [entry.path, d.worktreeToken ?? ''] as const;
      }),
    ).then((results) => {
      if (cancelled) return;
      const next = new Map<string, string>();
      for (const pair of results) {
        if (pair && pair[1]) next.set(pair[0], pair[1]);
      }
      setFormattingOnlySnapshots(next);
    });
    return () => {
      cancelled = true;
    };
  }, [repositoryId, visibleUnstagedEntries, changes?.staged]);

  // Prune blockedIgnoredPaths once those files are no longer unstaged or no longer ignored
  useEffect(() => {
    if (!changes || blockedIgnoredPaths.size === 0) return;
    setBlockedIgnoredPaths((prev) => {
      const next = new Set(
        [...prev].filter((p) => locallyIgnoredPaths.has(p) && changes.unstaged.some((u) => u.path === p)),
      );
      return next.size === prev.size ? prev : next;
    });
  }, [changes, locallyIgnoredPaths]);

  // Keep selectedFile valid or pick first available visible file, and prune drafts of resolved conflicts
  useEffect(() => {
    if (!changes) return;
    for (const k of mergeDraftsRef.current.keys()) {
      if (!changes.conflicted.some((c) => c.path === k)) {
        mergeDraftsRef.current.delete(k);
      }
    }
    if (selectedFile) {
      const exists =
        (selectedFile.section === 'conflicted' && changes.conflicted.some((c) => c.path === selectedFile.path)) ||
        (selectedFile.section === 'staged' && changes.staged.some((c) => c.path === selectedFile.path)) ||
        (selectedFile.section === 'unstaged' && changes.unstaged.some((c) => c.path === selectedFile.path));
      if (exists) return;
    }
    const firstNonIgnoredUnstaged = changes.unstaged.find((c) => !locallyIgnoredPaths.has(c.path));
    if (changes.conflicted[0]) setSelectedFile({ section: 'conflicted', path: changes.conflicted[0].path });
    else if (firstNonIgnoredUnstaged) setSelectedFile({ section: 'unstaged', path: firstNonIgnoredUnstaged.path });
    else if (changes.staged[0]) setSelectedFile({ section: 'staged', path: changes.staged[0].path });
    else setSelectedFile(null);
  }, [changes, locallyIgnoredPaths]);

  // Load stashes whenever repository refreshes (computes 3-way sync summary when Stashes tab is active)
  const includeStashSync = activeTab === 'stashes';
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    void api.git.stashList({ repositoryId, ...(includeStashSync ? { includeSync: true } : {}) }).then((res) => {
      if (cancelled || !res.ok) return;
      setStashes(res.value);
      setSelectedStashIndex((cur) => {
        if (cur !== null && res.value.some((s) => s.index === cur)) return cur;
        return res.value[0]?.index ?? null;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [repositoryId, ready?.head, refreshTick, includeStashSync]);

  // Load Stash preview & selected file diff when on `stashes` tab
  const currentStashRequestKey =
    selectedStashIndex === null
      ? ''
      : `${repositoryId}:${selectedStashIndex}:${selectedStashPath ?? ''}:${stashScope}:${stashCompareMode}`;
  useEffect(() => {
    if (activeTab !== 'stashes' || selectedStashIndex === null) {
      setStashPreviewState({ preview: null, loading: false, key: '' });
      return;
    }
    let cancelled = false;
    setStashPreviewState((cur) => ({ ...cur, loading: true }));
    void api.git
      .stashShow({
        repositoryId,
        index: selectedStashIndex,
        ...(selectedStashPath ? { path: selectedStashPath } : {}),
        scope: stashScope,
        compare: stashCompareMode,
      })
      .then((res) => {
        if (cancelled) return;
        if (!res.ok) {
          setStashPreviewState({ preview: null, loading: false, key: currentStashRequestKey });
          return;
        }
        const files = res.value.files;
        const validPath =
          selectedStashPath && files.some((f) => f.path === selectedStashPath)
            ? selectedStashPath
            : (files[0]?.path ?? null);
        if (validPath !== selectedStashPath) {
          setStashScope('worktree');
          setSelectedStashPath(validPath);
          return;
        }
        if (stashScope === 'index' && (!validPath || !res.value.indexPaths?.includes(validPath))) {
          setStashScope('worktree');
          return;
        }
        setStashPreviewState({ preview: res.value, loading: false, key: currentStashRequestKey });
      });
    return () => {
      cancelled = true;
    };
  }, [repositoryId, activeTab, selectedStashIndex, selectedStashPath, stashScope, stashCompareMode, stashes, refreshTick, currentStashRequestKey]);

  // Load commit history list (or single-file `--follow` timeline when `timelineFilePath` is set)
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    setHistoryState((cur) => ({ ...cur, loading: true }));
    void api.git
      .log({
        repositoryId,
        limit: 80,
        ...(timelineFilePath
          ? { path: timelineFilePath }
          : {
              branchOrAll: showAllBranches ? 'all' : 'HEAD',
              ...(debouncedHistoryQuery ? { query: debouncedHistoryQuery } : {}),
            }),
      })
      .then((res) => {
        if (cancelled) return;
        const list = res.ok ? res.value : [];
        setHistoryState({ commits: list, loading: false });
        setSelectedCommitHash((cur) => {
          if (cur && list.some((c) => c.hash === cur)) return cur;
          return list[0]?.hash ?? null;
        });
      });
    return () => {
      cancelled = true;
    };
  }, [repositoryId, ready?.head, ready?.branch, showAllBranches, debouncedHistoryQuery, timelineFilePath, refreshTick]);

  // Load Commit Detail & selected file diff when on `commits` tab
  useEffect(() => {
    if (activeTab !== 'commits' || !selectedCommitHash) {
      setCommitDetailState({ detail: null, diff: null, loading: false });
      return;
    }
    let cancelled = false;
    setCommitDetailState((cur) => ({ ...cur, loading: true }));
    void api.git.commitDetail({ repositoryId, hash: selectedCommitHash }).then(async (res) => {
      if (cancelled) return;
      if (!res.ok) {
        setCommitDetailState({ detail: null, diff: null, loading: false });
        return;
      }
      const files = res.value.files;
      const activeCommitEntry = historyState.commits.find((c) => c.hash === selectedCommitHash);
      const preferredTimelinePath = timelineFilePath
        ? (activeCommitEntry?.trackedPath ?? timelineFilePath)
        : null;
      let targetPath = selectedCommitPath;
      if (!targetPath || !files.some((f) => f.path === targetPath)) {
        if (preferredTimelinePath && files.some((f) => f.path === preferredTimelinePath)) {
          targetPath = preferredTimelinePath;
        } else {
          targetPath = files[0]?.path ?? null;
        }
        if (targetPath !== selectedCommitPath) {
          setSelectedCommitPath(targetPath);
          return;
        }
      }
      const diffRes = targetPath
        ? await api.git.commitFileDiff({ repositoryId, hash: selectedCommitHash, path: targetPath })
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
  }, [repositoryId, activeTab, selectedCommitHash, selectedCommitPath, timelineFilePath, historyState.commits]);

  // Load Cherry-pick candidate preview & selected file diff when on `cherry-pick` tab
  useEffect(() => {
    if (activeTab !== 'cherry-pick' || !cherryPreviewHash) {
      setCherryDetailState({ detail: null, diff: null, loading: false });
      return;
    }
    let cancelled = false;
    setCherryDetailState((cur) => ({ ...cur, loading: true }));
    void api.git.commitDetail({ repositoryId, hash: cherryPreviewHash }).then(async (res) => {
      if (cancelled) return;
      if (!res.ok) {
        setCherryDetailState({ detail: null, diff: null, loading: false });
        return;
      }
      const files = res.value.files;
      const validPath =
        cherryPreviewPath && files.some((f) => f.path === cherryPreviewPath)
          ? cherryPreviewPath
          : (files[0]?.path ?? null);
      if (validPath !== cherryPreviewPath) {
        setCherryPreviewPath(validPath);
        return;
      }
      const diffRes = validPath
        ? await api.git.commitFileDiff({ repositoryId, hash: cherryPreviewHash, path: validPath })
        : null;
      if (cancelled) return;
      setCherryDetailState({
        detail: res.value,
        diff: diffRes && diffRes.ok ? diffRes.value : null,
        loading: false,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [repositoryId, activeTab, cherryPreviewHash, cherryPreviewPath]);

  // Load latest Git output log
  useEffect(() => {
    let gone = false;
    void api.git.lastOutput({ repositoryId }).then((r) => {
      if (!gone) setOutputState(r.ok ? { value: r.value } : { value: null, error: errorText(r.error) });
    });
    return () => {
      gone = true;
    };
  }, [repositoryId, outputTick]);

  // Load working diff whenever a staged or unstaged file is selected on `changes` tab
  useEffect(() => {
    if (activeTab !== 'changes' || !selectedFile || selectedFile.section === 'conflicted') {
      setDiffState({ diff: null, loading: false });
      return;
    }
    const mine = ++diffGenRef.current;
    setDiffState((cur) =>
      cur.diff?.newPath === selectedFile.path ? { ...cur, loading: false, error: undefined } : { diff: null, loading: true },
    );
    const scope = selectedFile.section === 'staged' ? 'staged' : 'unstaged';
    void api.git.diff({ repositoryId, path: selectedFile.path, scope }).then((res) => {
      if (diffGenRef.current !== mine) return;
      setDiffState(
        res.ok ? { diff: res.value, loading: false } : { diff: null, loading: false, error: errorText(res.error) },
      );
    });
  }, [repositoryId, activeTab, selectedFile?.section, selectedFile?.path, changes]);

  // Load 3-way conflict detail whenever a conflicted file is selected on `changes` tab
  useEffect(() => {
    if (activeTab !== 'changes' || !selectedFile || selectedFile.section !== 'conflicted') {
      setConflictState({ conflict: null, loading: false });
      return;
    }
    const mine = ++conflictGenRef.current;
    setConflictState((cur) =>
      cur.conflict?.path === selectedFile.path
        ? { ...cur, loading: false, error: undefined }
        : { conflict: null, loading: true },
    );
    void api.git.readConflict({ repositoryId, path: selectedFile.path }).then((res) => {
      if (conflictGenRef.current !== mine) return;
      setConflictState(
        res.ok
          ? { conflict: res.value, loading: false }
          : { conflict: null, loading: false, error: errorText(res.error) },
      );
    });
  }, [repositoryId, activeTab, selectedFile?.section, selectedFile?.path, changes]);

  const orderedFiles: SelectedGitFile[] = [
    ...(changes?.conflicted.map((c) => ({ section: 'conflicted' as const, path: c.path })) ?? []),
    ...(changes?.staged.map((c) => ({ section: 'staged' as const, path: c.path })) ?? []),
    ...visibleUnstagedEntries.map((c) => ({ section: 'unstaged' as const, path: c.path })),
  ];
  const currentFileIdx = selectedFile
    ? orderedFiles.findIndex((f) => f.section === selectedFile.section && f.path === selectedFile.path)
    : -1;
  const hasBothScopes = Boolean(
    selectedFile &&
      changes?.staged.some((c) => c.path === selectedFile.path) &&
      changes?.unstaged.some((c) => c.path === selectedFile.path),
  );

  const openFileTimeline = (filePath: string, initialHash: string | null = null) => {
    setTimelineFilePath(filePath);
    setSelectedCommitHash(initialHash);
    setSelectedCommitPath(null);
    setActiveTab('commits');
  };

  const write = async (
    operate: () => Promise<Result<GitOperationResult>>,
    done?: string | ((r: Extract<GitOperationResult, { kind: 'done' }>) => string),
    dirtyHelper?: { label: string; doneMsg: string },
  ) => {
    const result = await run('write', operate, { onFail: onReloadStatus });
    setOutputTick((n) => n + 1);
    if (!result) return undefined;
    onStatus(result.status);
    if (result.kind === 'rejected' && locallyIgnoredPaths.size > 0) {
      const outRes = await api.git.lastOutput({ repositoryId });
      const combinedText = `${result.message}\n${outRes.ok ? (outRes.value?.output ?? '') : ''}`;
      const mentionedIgnored = extractMentionedPathsFromGitMessage(combinedText, [...locallyIgnoredPaths]);
      if (mentionedIgnored.length > 0) {
        setBlockedIgnoredPaths((prev) => new Set([...prev, ...mentionedIgnored]));
        setActiveTab('changes');
      }
    }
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
        setActiveTab('changes');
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

  const handleGenerateCommitMessage = async () => {
    if (generatingCommitMessage) return;
    const totalStaged = changes?.staged.length ?? 0;
    if (!amend && totalStaged === 0) {
      toast('info', '暂存区为空，请先暂存要提交的更改后再生成提交说明。');
      return;
    }
    const priorDraft = commitMessage;
    const trimmedHint = priorDraft.trim();
    if (trimmedHint) {
      setPrevCommitDraft(priorDraft);
    }
    const requestId = newTaskId();
    const session = { requestId, rawText: '', fallbackDraft: priorDraft };
    aiCommitSessionRef.current = session;
    setGeneratingCommitMessage(true);
    try {
      await api.ai.request({
        kind: 'generateCommitMessage',
        requestId,
        repositoryId,
        amend,
        ...(trimmedHint ? { userHint: trimmedHint } : {}),
      });
      if (aiCommitSessionRef.current?.requestId === requestId) {
        const finalCleaned = sanitizeGeneratedCommitMessage(session.rawText);
        if (finalCleaned) {
          setCommitMessage(finalCleaned);
        } else if (session.fallbackDraft) {
          setCommitMessage(session.fallbackDraft);
        }
      }
    } catch (err) {
      if (aiCommitSessionRef.current?.requestId === requestId) {
        if (!session.rawText.trim() && session.fallbackDraft) {
          setCommitMessage(session.fallbackDraft);
        }
        toast('error', chatErrorText(err));
      }
    } finally {
      if (aiCommitSessionRef.current?.requestId === requestId) {
        aiCommitSessionRef.current = null;
        setGeneratingCommitMessage(false);
      }
    }
  };

  const handleCancelCommitMessage = () => {
    const active = aiCommitSessionRef.current;
    if (!active) return;
    const partial = sanitizeGeneratedCommitMessage(active.rawText);
    const fallback = active.fallbackDraft;
    aiCommitSessionRef.current = null;
    setGeneratingCommitMessage(false);
    if (!partial && fallback) {
      setCommitMessage(fallback);
    } else if (partial) {
      setCommitMessage(partial);
    }
    void api.ai.request({ kind: 'cancelGeneration', requestId: active.requestId }).catch(() => {});
  };

  const handleRestoreCommitDraft = () => {
    if (prevCommitDraft === null) return;
    setCommitMessage(prevCommitDraft);
    setPrevCommitDraft(null);
  };

  const buildDiscardTargetKinds = (paths: readonly string[]): Record<string, 'tracked' | 'untracked'> => {
    const byPath = new Map((changes?.unstaged ?? []).map((c) => [c.path, c.untracked]));
    const out: Record<string, 'tracked' | 'untracked'> = {};
    for (const p of paths) {
      out[p] = byPath.get(p) ? 'untracked' : 'tracked';
    }
    return out;
  };

  const stageVisibleChanges = () => {
    const paths = visibleUnstagedEntries.map((c) => c.path);
    if (paths.length === 0) return Promise.resolve(undefined);
    const doneMsg =
      locallyIgnoredPaths.size > 0
        ? `已暂存 ${paths.length} 项更改（已跳过本地忽略文件）`
        : '已全部暂存';
    return write(() => api.git.stage({ repositoryId, paths, excludeConflicted: true, respectLocalIgnore: true }), doneMsg);
  };

  const toggleLocalIgnorePath = async (targetPath: string, currentlyIgnored: boolean) => {
    if (!canRepresentInLocalIgnore(targetPath)) {
      toast('error', '该文件名包含换行符，无法生成精确的本地忽略规则。');
      return;
    }
    const nextRules = currentlyIgnored
      ? removePathFromIgnoreRules(localIgnoreRules, targetPath, { ignoreCase: repoIgnoreCase })
      : addPathToIgnoreRules(localIgnoreRules, targetPath, { ignoreCase: repoIgnoreCase });
    const res = await api.git.setLocalIgnore({ repositoryId, rulesText: nextRules });
    if (res.ok) {
      setLocalIgnoreRules(res.value.rulesText);
      toast('success', currentlyIgnored ? `已恢复显示 ${targetPath}` : `已加入本地忽略 ${targetPath}`);
    } else {
      toast('error', errorText(res.error));
    }
  };

  const executeCommit = async (alsoPush: boolean, stageAllFirst = false) => {
    const message = commitMessage.trim();
    if (!message) return;
    if (!amend && !stageAllFirst && ready?.inProgress === 'none') {
      const stagedCount = changes?.staged.length ?? 0;
      const unstagedCount = visibleUnstagedEntries.length;
      if (stagedCount === 0 && unstagedCount > 0) {
        setPendingPushAfterCommit(alsoPush);
        setDialog('stage-all-commit');
        return;
      }
    }
    if (stageAllFirst) {
      const stRes = await stageVisibleChanges();
      if (!stRes || stRes.kind !== 'done') return;
    }
    const res = await write(
      () => api.git.commit({ repositoryId, message, amend }),
      amend ? '已修正提交' : '已提交更改',
    );
    if (res?.kind === 'done') {
      setCommitMessage('');
      setPrevCommitDraft(null);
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
      ignoreWhitespace,
      target,
      status: d.status,
      oldMode: d.oldMode,
      newMode: d.newMode,
    });
    if (!patch) return;
    const expectedSnapshotToken = d.worktreeToken;
    if (target === 'discard') {
      setDiscardConfirm({
        kind: 'patch',
        patch,
        label: `${d.newPath} 的第 ${hunkIndex + 1} 处改动块`,
        ...(expectedSnapshotToken ? { expectedSnapshotToken } : {}),
      });
      return;
    }
    void write(
      () =>
        api.git.applyPatch({
          repositoryId,
          patch,
          target,
          ...(expectedSnapshotToken ? { expectedSnapshotToken } : {}),
        }),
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
      status: d.status,
      oldMode: d.oldMode,
      newMode: d.newMode,
    });
    if (!patch) return;
    const expectedSnapshotToken = d.worktreeToken;
    if (target === 'discard') {
      setDiscardConfirm({
        kind: 'patch',
        patch,
        label: `${d.newPath} 中所选的 ${selection.count} 行改动`,
        ...(expectedSnapshotToken ? { expectedSnapshotToken } : {}),
      });
      return;
    }
    void write(
      () =>
        api.git.applyPatch({
          repositoryId,
          patch,
          target,
          ...(expectedSnapshotToken ? { expectedSnapshotToken } : {}),
        }),
      target === 'stage' ? `已暂存所选 ${selection.count} 行` : `已取消暂存所选 ${selection.count} 行`,
    );
  };

  const totalVisibleChanges =
    (changes?.conflicted.length ?? 0) + (changes?.staged.length ?? 0) + visibleUnstagedEntries.length;

  return (
    <>
      <header className="git-topbar">
        <div className="git-repo-strip">
          <div className="git-repo-pills" role="tablist" aria-label="已登记仓库">
            {repos.map((r) => {
              const st = summary(statuses.get(r.id));
              const projectLabel = repoProjectLabels?.get(r.id);
              return (
                <button
                  key={r.id}
                  type="button"
                  className="git-repo-pill"
                  aria-current={r.id === repo.id ? 'true' : undefined}
                  onClick={() => onSelectRepo(r.id)}
                  title={projectLabel ? `${projectLabel} · ${r.name} (${st.text})` : `${r.name} (${st.text})`}
                >
                  <span className={`status-dot ${st.tone}`} />
                  <span className="ellipsis">{r.name}</span>
                  {projectLabel && <span className="badge ws-subproject-tag">{projectLabel}</span>}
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
              data-hint="重新读取仓库与变更状态"
              onClick={onReloadStatus}
            >
              <Icon name="refresh" size={14} />
            </button>
            <button
              type="button"
              className="btn btn-xs btn-ghost btn-icon"
              aria-label="改名"
              data-hint="修改仓库在工作台中的显示名称"
              onClick={() => setDialog('rename')}
            >
              <Icon name="pencil" size={14} />
            </button>
            <button
              type="button"
              className="btn btn-xs btn-ghost btn-icon"
              aria-label="移除登记"
              data-hint="从当前项目中移除此仓库登记（不删除磁盘文件）"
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
          <aside className="git-left-column">
            <section className="git-scm-card" aria-label="Git 视图面板">
              <GitViewTabBar
                activeTab={activeTab}
                changeCount={totalVisibleChanges}
                hasConflicts={(changes?.conflicted.length ?? ready.conflicted.length) > 0}
                stashCount={stashes.length}
                commitCount={historyState.commits.length}
                timelinePath={timelineFilePath}
                hasOutput={Boolean(outputState.value)}
                onSelectTab={setActiveTab}
              />

              {activeTab === 'changes' && (
                <GitChangesSidebar
                  status={ready}
                  changes={changes}
                  viewMode={viewMode}
                  filter={filter}
                  commitMessage={commitMessage}
                  amend={amend}
                  busy={busy}
                  generatingCommitMessage={generatingCommitMessage}
                  canRestoreCommitDraft={prevCommitDraft !== null && prevCommitDraft !== commitMessage}
                  selectedFile={selectedFile}
                  locallyIgnoredPaths={locallyIgnoredPaths}
                  blockedIgnoredPaths={blockedIgnoredPaths}
                  formattingOnlyPaths={formattingOnlyPaths}
                  onFilterChange={setFilter}
                  onViewModeChange={setViewMode}
                  onCommitMessageChange={setCommitMessage}
                  onToggleAmend={handleToggleAmend}
                  onCommit={() => void executeCommit(false)}
                  onCommitAndPush={() => void executeCommit(true)}
                  onGenerateCommitMessage={() => void handleGenerateCommitMessage()}
                  onCancelCommitMessage={handleCancelCommitMessage}
                  onRestoreCommitDraft={handleRestoreCommitDraft}
                  onSelectFile={setSelectedFile}
                  onStagePaths={(paths, opts) =>
                    void write(() =>
                      api.git.stage({
                        repositoryId,
                        paths,
                        ...(opts?.allowConflicted
                          ? { allowConflicted: true }
                          : {
                              excludeConflicted: true,
                              ...(opts?.respectLocalIgnore ? { respectLocalIgnore: true } : {}),
                            }),
                      }),
                    )
                  }
                  onStageAll={() => void stageVisibleChanges()}
                  onUnstagePaths={(paths) => void write(() => api.git.unstage({ repositoryId, paths }))}
                  onUnstageAll={() => {
                    if ((changes?.staged.length ?? 0) === 0) return;
                    void write(() => api.git.unstage({ repositoryId, all: true }), '已全部取消暂存');
                  }}
                  onRequestDiscardPaths={(paths, hasUntracked) =>
                    setDiscardConfirm({
                      kind: 'paths',
                      paths,
                      hasUntracked,
                      targetKinds: buildDiscardTargetKinds(paths),
                    })
                  }
                  onRequestDiscardAll={() => {
                    const visiblePaths = visibleUnstagedEntries.map((c) => c.path);
                    setDiscardConfirm({
                      kind: 'all',
                      count: visiblePaths.length,
                      paths: visiblePaths,
                      hasUntracked: Boolean(visibleUnstagedEntries.some((c) => c.untracked)),
                      targetKinds: buildDiscardTargetKinds(visiblePaths),
                    });
                  }}
                  onRequestDiscardFormattingOnly={(paths) => {
                    const expectedSnapshots: Record<string, string> = {};
                    const targetKinds: Record<string, 'tracked' | 'untracked'> = {};
                    for (const p of paths) {
                      const tok = formattingOnlySnapshots.get(p);
                      if (!tok) {
                        toast('info', '正在刷新纯格式更改状态，请稍后重试。');
                        onReloadStatus();
                        return;
                      }
                      expectedSnapshots[p] = tok;
                      targetKinds[p] = 'tracked';
                    }
                    setDiscardConfirm({
                      kind: 'paths',
                      paths,
                      hasUntracked: false,
                      targetKinds,
                      customTitle: `放弃 ${paths.length} 个仅包含格式化修改的文件？`,
                      expectedSnapshots,
                    });
                  }}
                  onCopyPath={copyPath}
                  onOpenFileHistory={(filePath) => openFileTimeline(filePath)}
                  onToggleLocalIgnorePath={(path, currentlyIgnored) => void toggleLocalIgnorePath(path, currentlyIgnored)}
                  onOpenLocalIgnoreDialog={() => setDialog('local-ignore')}
                  onContinueOperation={() => void write(() => api.git.continueOperation(ref), '已完成操作')}
                  onSkipOperation={() => void write(() => api.git.skipOperation(ref), '已跳过这个提交')}
                  onAbortOperation={() => setDialog('abort')}
                />
              )}

              {activeTab === 'stashes' && (
                <GitStashesSidebar
                  stashes={stashes}
                  preview={stashPreviewState.preview}
                  selectedIndex={selectedStashIndex}
                  selectedPath={selectedStashPath}
                  viewMode={viewMode}
                  canPush={ready.head !== null && (ready.dirty || ready.untracked > 0)}
                  busy={busy}
                  onViewModeChange={setViewMode}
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
                    if (res?.kind === 'done') {
                      setSelectedStashIndex(0);
                      setSelectedStashPath(null);
                      return true;
                    }
                    return false;
                  }}
                  onSelectStash={(index) => {
                    setSelectedStashIndex(index);
                    setSelectedStashPath(null);
                    setStashScope('worktree');
                  }}
                  onSelectPath={(p) => {
                    setSelectedStashPath(p);
                    setStashScope('worktree');
                  }}
                  onApplyStash={(stash) =>
                    void write(
                      () => api.git.stashApply({ repositoryId, index: stash.index, expectedHash: stash.hash }),
                      `已应用 ${stash.ref}`,
                    )
                  }
                  onPopStash={(stash) =>
                    void write(
                      () => api.git.stashPop({ repositoryId, index: stash.index, expectedHash: stash.hash }),
                      `已弹出恢复 ${stash.ref}`,
                    ).then((r) => {
                      if (r?.kind === 'done' && stashes.length <= 1) {
                        setActiveTab('changes');
                      }
                    })
                  }
                  onDropStash={(stash, requireSynced) =>
                    void write(
                      () =>
                        api.git.stashDrop({
                          repositoryId,
                          index: stash.index,
                          expectedHash: stash.hash,
                          ...(requireSynced ? { requireSynced: true } : {}),
                        }),
                      `已丢弃 ${stash.ref}`,
                    )
                  }
                  onDropSyncedStashes={(targets) =>
                    void write(
                      () =>
                        api.git.stashDrop({
                          repositoryId,
                          targets: targets.map((s) => ({ index: s.index, expectedHash: s.hash })),
                        }),
                      `已清理 ${targets.length} 条已一致的 Stash`,
                    )
                  }
                  onCopyPath={copyPath}
                />
              )}

              {activeTab === 'commits' && (
                <GitCommitsSidebar
                  commits={historyState.commits}
                  files={commitDetailState.detail?.files ?? []}
                  loading={historyState.loading}
                  query={historyQuery}
                  showAllBranches={showAllBranches}
                  timelineFilePath={timelineFilePath}
                  selectedHash={selectedCommitHash}
                  selectedPath={selectedCommitPath}
                  viewMode={viewMode}
                  onViewModeChange={setViewMode}
                  onQueryChange={setHistoryQuery}
                  onToggleAllBranches={setShowAllBranches}
                  onClearTimelineFilter={() => {
                    setTimelineFilePath(null);
                    setSelectedCommitPath(null);
                  }}
                  onSelectCommit={(hash) => {
                    const entry = historyState.commits.find((c) => c.hash === hash);
                    setSelectedCommitHash(hash);
                    setSelectedCommitPath(timelineFilePath ? (entry?.trackedPath ?? timelineFilePath) : null);
                  }}
                  onSelectPath={setSelectedCommitPath}
                  onCopyPath={copyPath}
                  onOpenFileHistory={(filePath) => openFileTimeline(filePath, selectedCommitHash)}
                />
              )}

              {activeTab === 'cherry-pick' && (
                <CherryPickSidebar
                  repositoryId={repositoryId}
                  status={ready}
                  busy={busy}
                  previewHash={cherryPreviewHash}
                  previewFiles={cherryDetailState.detail?.files ?? []}
                  previewSelectedPath={cherryPreviewPath}
                  viewMode={viewMode}
                  onViewModeChange={setViewMode}
                  onPreviewCommit={(hash) => {
                    setCherryPreviewHash(hash);
                    setCherryPreviewPath(null);
                  }}
                  onSelectPreviewPath={setCherryPreviewPath}
                  onCopyPath={copyPath}
                  onPick={(commits, recordOrigin) =>
                    write(
                      () => api.git.cherryPick({ repositoryId, commits, recordOrigin }),
                      `已应用 ${commits.length} 个提交`,
                    )
                  }
                />
              )}

              {activeTab === 'output' && (
                <OutputSidebar output={outputState.value} error={outputState.error} />
              )}
            </section>
          </aside>

          <div className="git-right-column">
            {activeTab === 'stashes' ? (
              <GitStashDetailCanvas
                stash={stashes.find((s) => s.index === selectedStashIndex)}
                preview={
                  stashPreviewState.preview?.index === selectedStashIndex ? stashPreviewState.preview : null
                }
                selectedPath={selectedStashPath}
                scope={stashScope}
                compareMode={stashCompareMode}
                loading={
                  stashPreviewState.loading ||
                  (selectedStashIndex !== null && stashPreviewState.key !== currentStashRequestKey)
                }
                busy={busy}
                diffMode={diffMode}
                ignoreWhitespace={ignoreWhitespace}
                filterFormattingNoise={filterFormattingNoise}
                onScopeChange={setStashScope}
                onCompareModeChange={setStashCompareMode}
                onDiffModeChange={setDiffMode}
                onIgnoreWhitespaceChange={setIgnoreWhitespace}
                onFilterFormattingNoiseChange={setFilterFormattingNoise}
                onApply={() => {
                  const activeStash = stashes.find((s) => s.index === selectedStashIndex);
                  if (activeStash) {
                    void write(
                      () => api.git.stashApply({ repositoryId, index: activeStash.index, expectedHash: activeStash.hash }),
                      '已应用 Stash',
                    );
                  }
                }}
                onPop={() => {
                  const activeStash = stashes.find((s) => s.index === selectedStashIndex);
                  if (activeStash) {
                    void write(
                      () => api.git.stashPop({ repositoryId, index: activeStash.index, expectedHash: activeStash.hash }),
                      '已弹出恢复 Stash',
                    ).then((r) => {
                      if (r?.kind === 'done' && stashes.length <= 1) setActiveTab('changes');
                    });
                  }
                }}
                onRequestDrop={() => {
                  const activeStash = stashes.find((s) => s.index === selectedStashIndex);
                  if (activeStash) {
                    void write(
                      () =>
                        api.git.stashDrop({
                          repositoryId,
                          index: activeStash.index,
                          expectedHash: activeStash.hash,
                          requireSynced: true,
                        }),
                      `已丢弃 ${activeStash.ref}`,
                    );
                  }
                }}
              />
            ) : activeTab === 'commits' ? (
              <GitCommitDetailCanvas
                detail={commitDetailState.detail}
                diff={commitDetailState.diff}
                loading={commitDetailState.loading}
                timelineFilePath={timelineFilePath}
                diffMode={diffMode}
                ignoreWhitespace={ignoreWhitespace}
                filterFormattingNoise={filterFormattingNoise}
                onDiffModeChange={setDiffMode}
                onIgnoreWhitespaceChange={setIgnoreWhitespace}
                onFilterFormattingNoiseChange={setFilterFormattingNoise}
                onOpenFileHistory={(filePath) => openFileTimeline(filePath, selectedCommitHash)}
              />
            ) : activeTab === 'cherry-pick' ? (
              cherryPreviewHash ? (
                <GitCommitDetailCanvas
                  detail={cherryDetailState.detail}
                  diff={cherryDetailState.diff}
                  loading={cherryDetailState.loading}
                  diffMode={diffMode}
                  ignoreWhitespace={ignoreWhitespace}
                  filterFormattingNoise={filterFormattingNoise}
                  onDiffModeChange={setDiffMode}
                  onIgnoreWhitespaceChange={setIgnoreWhitespace}
                  onFilterFormattingNoiseChange={setFilterFormattingNoise}
                />
              ) : (
                <div className="git-canvas-card">
                  <div className="git-canvas-empty">
                    <Icon name="swap" size={40} />
                    <p>在左侧选择来源分支，点击任意待摘取提交即可在此预览变更详情与代码差异</p>
                  </div>
                </div>
              )
            ) : activeTab === 'output' ? (
              <OutputCanvas output={outputState.value} error={outputState.error} />
            ) : selectedFile && selectedFile.section !== 'conflicted' ? (
              <GitDiffView
                diff={diffState.diff?.newPath === selectedFile.path ? diffState.diff : null}
                loading={diffState.loading || (diffState.diff !== null && diffState.diff.newPath !== selectedFile.path)}
                error={diffState.error}
                scope={selectedFile.section}
                hasBothScopes={hasBothScopes}
                mode={diffMode}
                ignoreWhitespace={ignoreWhitespace}
                filterFormattingNoise={filterFormattingNoise}
                busy={busy}
                canPrevFile={currentFileIdx > 0}
                canNextFile={currentFileIdx >= 0 && currentFileIdx < orderedFiles.length - 1}
                onModeChange={setDiffMode}
                onIgnoreWhitespaceChange={setIgnoreWhitespace}
                onFilterFormattingNoiseChange={setFilterFormattingNoise}
                onScopeChange={(nextScope) => setSelectedFile({ section: nextScope, path: selectedFile.path })}
                onPrevFile={currentFileIdx > 0 ? () => setSelectedFile(orderedFiles[currentFileIdx - 1]!) : undefined}
                onNextFile={
                  currentFileIdx >= 0 && currentFileIdx < orderedFiles.length - 1
                    ? () => setSelectedFile(orderedFiles[currentFileIdx + 1]!)
                    : undefined
                }
                onStageFile={() => {
                  const targetPath = diffState.diff?.newPath ?? selectedFile.path;
                  const isIgnored = locallyIgnoredPaths.has(targetPath);
                  void write(() =>
                    api.git.stage({
                      repositoryId,
                      paths: [targetPath],
                      excludeConflicted: true,
                      ...(isIgnored ? {} : { respectLocalIgnore: true }),
                    }),
                  );
                }}
                onUnstageFile={() => {
                  const targetPath = diffState.diff?.newPath ?? selectedFile.path;
                  void write(() => api.git.unstage({ repositoryId, paths: [targetPath] }));
                }}
                onDiscardFile={() => {
                  const targetPath = diffState.diff?.newPath ?? selectedFile.path;
                  const isUntracked = Boolean(
                    changes?.unstaged.find((c) => c.path === targetPath)?.untracked,
                  );
                  setDiscardConfirm({
                    kind: 'paths',
                    paths: [targetPath],
                    hasUntracked: isUntracked,
                    targetKinds: buildDiscardTargetKinds([targetPath]),
                  });
                }}
                onDiscardFormattingOnlyFile={() => {
                  const d = diffState.diff;
                  const targetPath = d?.newPath ?? selectedFile.path;
                  if (!d || d.kind !== 'text' || !d.worktreeToken) {
                    onReloadStatus();
                    return;
                  }
                  setDiscardConfirm({
                    kind: 'paths',
                    paths: [targetPath],
                    hasUntracked: false,
                    targetKinds: { [targetPath]: 'tracked' },
                    customTitle: `放弃纯格式文件 "${targetPath}" 的更改？`,
                    expectedSnapshots: { [targetPath]: d.worktreeToken },
                  });
                }}
                onOpenFileHistory={(filePath) => openFileTimeline(filePath)}
                onStageHunk={(idx) => handleHunkAction(idx, 'stage')}
                onUnstageHunk={(idx) => handleHunkAction(idx, 'unstage')}
                onDiscardHunk={(idx) => handleHunkAction(idx, 'discard')}
                onStageSelectedLines={(sel) => handleSelectedLinesAction(sel, 'stage')}
                onUnstageSelectedLines={(sel) => handleSelectedLinesAction(sel, 'unstage')}
                onDiscardSelectedLines={(sel) => handleSelectedLinesAction(sel, 'discard')}
              />
            ) : selectedFile?.section === 'conflicted' ? (
              <GitMergeEditor
                key={selectedFile.path}
                conflict={conflictState.conflict}
                expectedPath={selectedFile.path}
                loading={conflictState.loading}
                error={conflictState.error}
                busy={busy}
                initialDraft={mergeDraftsRef.current.get(selectedFile.path)}
                onDraftChange={handleMergeDraftChange}
                onResolve={(strategy, conflictPath, expectedSnapshotToken) =>
                  void write(
                    () =>
                      api.git.resolveConflict({
                        repositoryId,
                        path: conflictPath,
                        strategy,
                        ...(expectedSnapshotToken ? { expectedSnapshotToken } : {}),
                      }),
                    '已完成合并并暂存该冲突文件',
                  ).then((res) => {
                    if (res?.kind === 'done') {
                      mergeDraftsRef.current.delete(conflictPath);
                    }
                  })
                }
              />
            ) : (
              <div className="git-canvas-card">
                <div className="git-canvas-empty">
                  <Icon name="circleCheck" size={40} />
                  <p>工作区干净，可通过左栏顶部图标切换查看 Stashes、提交历史或 Cherry-pick</p>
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
                  const topStashes = await api.git.stashList({ repositoryId });
                  const autoStashHash = topStashes.ok ? topStashes.value[0]?.hash : undefined;
                  const retried = await write(captured.retry);
                  if (retried?.kind === 'done') {
                    await write(
                      () =>
                        api.git.stashPop({
                          repositoryId,
                          index: 0,
                          ...(autoStashHash ? { expectedHash: autoStashHash } : {}),
                          reinstateIndex: true,
                        }),
                      captured.doneMsg,
                    );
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
                : discardConfirm.customTitle ?? '放弃所选文件的更改？'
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
                    void write(
                      () =>
                        api.git.discard({
                          repositoryId,
                          paths: currentConfirm.paths,
                          includeUntracked: currentConfirm.hasUntracked,
                          targetKinds: currentConfirm.targetKinds,
                        }),
                      '已放弃全部更改',
                    );
                  } else if (currentConfirm.kind === 'patch') {
                    void write(
                      () =>
                        api.git.applyPatch({
                          repositoryId,
                          patch: currentConfirm.patch,
                          target: 'discard',
                          ...(currentConfirm.expectedSnapshotToken
                            ? { expectedSnapshotToken: currentConfirm.expectedSnapshotToken }
                            : {}),
                        }),
                      '已放弃所选代码改动',
                    );
                  } else {
                    void write(
                      () =>
                        api.git.discard({
                          repositoryId,
                          paths: currentConfirm.paths,
                          includeUntracked: currentConfirm.hasUntracked && !currentConfirm.expectedSnapshots,
                          targetKinds: currentConfirm.targetKinds,
                          ...(currentConfirm.expectedSnapshots
                            ? { expectedSnapshots: currentConfirm.expectedSnapshots }
                            : {}),
                        }),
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
          description={`当前没有已暂存的文件，但工作区有 ${visibleUnstagedEntries.length} 项可见更改${locallyIgnoredPaths.size > 0 ? '（已自动排除本地忽略文件）' : ''}。是否自动暂存并立即提交？`}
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

      {dialog === 'local-ignore' && (
        <LocalIgnoreDialog
          repositoryId={repositoryId}
          initialRules={localIgnoreRules}
          candidatePaths={(changes?.unstaged ?? []).map((c) => c.path)}
          onSaved={(savedText) => setLocalIgnoreRules(savedText)}
          onClose={() => setDialog(undefined)}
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
  const blockedHint = stuck ? '请先处理进行中的操作' : undefined;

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
          <span className="git-divergence-pill" data-hint={`上游跟踪分支 ${s.upstream}（领先 ${s.ahead} · 落后 ${s.behind}）`}>
            <span className="mono">{s.upstream}</span>
            <span className="git-count">↑{s.ahead}</span>
            <span className="git-count">↓{s.behind}</span>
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
          data-hint={blockedHint ?? '从远端抓取最新分支与提交引用 (git fetch)'}
          onClick={onFetch}
        >
          <Icon name="refresh" size={14} />
          抓取
        </button>
        <button
          type="button"
          className="btn btn-sm btn-secondary"
          disabled={busy || stuck || !s.branch || !s.upstream}
          data-hint={
            blockedHint ??
            (!s.branch ? '当前不在分支上' : !s.upstream ? '当前分支尚未关联上游' : '从上游拉取更新（分叉时可选择 merge 或 rebase）')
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
          data-hint={
            blockedHint ??
            (!s.branch ? '当前不在分支上' : !s.upstream ? '推送并关联远端同名分支' : '将本地提交推送到远端上游 (git push)')
          }
          onClick={onPush}
        >
          <Icon name="upload" size={14} />
          {!s.upstream && s.branch ? '发布分支' : '推送'}
        </button>
      </div>
    </div>
  );
}

function CherryPickSidebar({
  repositoryId,
  status: s,
  busy,
  previewHash,
  previewFiles,
  previewSelectedPath,
  viewMode,
  onViewModeChange,
  onPreviewCommit,
  onSelectPreviewPath,
  onCopyPath,
  onPick,
}: {
  repositoryId: string;
  status: Ready;
  busy: boolean;
  previewHash: string | null;
  previewFiles: GitCommitDetail['files'];
  previewSelectedPath: string | null;
  viewMode: ChangeViewMode;
  onViewModeChange: (mode: ChangeViewMode) => void;
  onPreviewCommit: (hash: string | null) => void;
  onSelectPreviewPath: (path: string) => void;
  onCopyPath: (path: string) => void;
  onPick: (commits: string[], recordOrigin: boolean) => Promise<GitOperationResult | undefined>;
}) {
  const branches = useLive(() => api.git.branches({ repositoryId }), [], [repositoryId, s.branch, s.upstream]);
  const [listCollapsed, setListCollapsed] = useState(false);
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
      onPreviewCommit(null);
      return;
    }
    const mine = ++generation.current;
    setList((cur) => ({ ...cur, loading: true }));
    void api.git.candidates({ repositoryId, source, ...(debounced ? { query: debounced } : {}) }).then((r) => {
      if (mine !== generation.current) return;
      setList(r.ok ? { commits: r.value, loading: false } : { commits: [], loading: false, error: errorText(r.error) });
      if (r.ok) {
        setPicked((p) => new Set([...p].filter((h) => r.value.some((c) => c.hash === h))));
        if (!previewHash || !r.value.some((c) => c.hash === previewHash)) {
          onPreviewCommit(r.value[0]?.hash ?? null);
        }
      }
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
    <div className="git-master-detail-pane" aria-label="摘取提交面板">
      <section className="git-subpanel">
        <div className="git-subpanel-head">
          <button
            type="button"
            className="git-subpanel-toggle"
            aria-expanded={!listCollapsed}
            onClick={() => setListCollapsed((v) => !v)}
          >
            <Icon name={listCollapsed ? 'chevronRight' : 'chevronDown'} size={14} />
            <span className="git-subpanel-title">从其他分支 cherry-pick</span>
            {picked.size > 0 && <span className="badge badge-accent git-group-badge">已选 {picked.size}</span>}
          </button>
        </div>

        {!listCollapsed && (
          <div className="git-subpanel-body">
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
            </div>
            {source && (
              <label className="search git-cherry-search">
                <Icon name="search" size={14} />
                <input
                  className="input btn-sm"
                  placeholder="按提交信息或作者搜索"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="搜索提交"
                />
              </label>
            )}
            {!source && (
              <p className="caption muted">
                列出来源分支独有的提交（已应用提交自动隐藏）；点击提交可预览差异，勾选后按从旧到新顺序应用。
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
                  {list.commits.map((c) => {
                    const isPreviewed = previewHash === c.hash;
                    return (
                      <div key={c.hash} className={`git-cherry-row${isPreviewed ? ' is-selected' : ''}`}>
                        <input
                          type="checkbox"
                          aria-label={`勾选提交 ${c.shortHash}`}
                          checked={picked.has(c.hash)}
                          onChange={() => toggle(c.hash)}
                        />
                        <button
                          type="button"
                          className="git-cherry-preview-btn"
                          aria-current={isPreviewed ? 'true' : undefined}
                          onClick={() => onPreviewCommit(c.hash)}
                        >
                          <div className="git-cherry-preview-top">
                            <span className="mono caption muted">{c.shortHash}</span>
                            <span className="grow ellipsis" title={c.subject}>
                              {c.subject}
                            </span>
                          </div>
                          <span className="caption muted">
                            {c.author} · {commitDate(c.date)}
                          </span>
                        </button>
                      </div>
                    );
                  })}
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
                    data-hint={stuck ? '请先处理进行中的操作' : undefined}
                    onClick={() => void apply()}
                  >
                    {busy && <Spinner />}
                    {picked.size ? `应用 ${picked.size} 个提交` : '应用所选提交'}
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </section>

      <GitReadOnlyFileList
        title={previewHash ? `候选提交 ${previewHash.slice(0, 7)} 文件` : '候选提交变更文件'}
        files={previewFiles}
        selectedPath={previewSelectedPath}
        viewMode={viewMode}
        emptyText="点击上方任意候选提交查看其包含的文件列表"
        onViewModeChange={onViewModeChange}
        onSelectPath={onSelectPreviewPath}
        onCopyPath={onCopyPath}
      />
    </div>
  );
}

function OutputSidebar({ output, error }: { output: GitOutput | null; error?: string }) {
  return (
    <div className="git-master-detail-pane" aria-label="Git 命令日志摘要">
      <section className="git-subpanel">
        <div className="git-subpanel-head">
          <span className="git-subpanel-title">最近一次执行的命令</span>
          {output && (
            <span className={`badge ${output.exitCode === 0 ? 'badge-outline' : 'badge-warning'}`}>
              {output.exitCode === null ? '超时终止' : `退出码 ${output.exitCode}`}
            </span>
          )}
        </div>
        <div className="git-subpanel-body">
          {error && <Notice tone="error">{error}</Notice>}
          {!output && !error && <p className="caption muted">本次打开应用后还没有执行过 Git 写操作。</p>}
          {output && (
            <>
              <div className="caption muted">
                执行时间：
                {new Date(output.at).toLocaleTimeString('zh-CN', {
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })}
              </div>
              <pre className="cmd git-command" data-selectable>
                {output.command}
              </pre>
            </>
          )}
        </div>
      </section>
    </div>
  );
}

function OutputCanvas({ output, error }: { output: GitOutput | null; error?: string }) {
  if (!output && !error) {
    return (
      <div className="git-canvas-card">
        <div className="git-canvas-empty">
          <Icon name="terminal" size={40} />
          <p>暂无 Git 命令输出记录</p>
          <p className="caption muted">执行暂存、提交、同步、Stash 或分支操作后，可在此查看完整标准输出与错误日志。</p>
        </div>
      </div>
    );
  }
  return (
    <section className="git-output-canvas" aria-label="Git 命令输出详情">
      {error && <Notice tone="error">{error}</Notice>}
      {output && (
        <>
          <div className="git-inspector-head">
            <div className="git-inspector-title-wrap">
              <Icon name="terminal" size={16} />
              <strong className="git-context-subject mono" data-selectable>
                {output.command}
              </strong>
            </div>
            <div className="git-output-meta caption muted">
              <span>
                {new Date(output.at).toLocaleTimeString('zh-CN', {
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })}
              </span>
              <span className={`badge ${output.exitCode === 0 ? 'badge-outline' : 'badge-warning'}`}>
                {output.exitCode === null ? '超时终止' : `退出码 ${output.exitCode}`}
              </span>
            </div>
          </div>
          {output.truncated && <p className="caption muted">输出较长，只保留了末尾部分。</p>}
          <div className="log-view git-log" data-selectable>
            {output.output ? (
              output.output.split('\n').map((line, i) => (
                <div key={i} className="log-line">
                  {line || ' '}
                </div>
              ))
            ) : (
              <span className="muted">命令成功完成，无标准输出内容。</span>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function LocalIgnoreDialog({
  repositoryId,
  initialRules,
  candidatePaths,
  onSaved,
  onClose,
}: {
  repositoryId: string;
  initialRules: string;
  candidatePaths: string[];
  onSaved: (rulesText: string) => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const { run, pending } = useAction();
  const [draft, setDraft] = useState(initialRules);
  const matchedCount = useMemo(() => filterLocallyIgnoredPaths(candidatePaths, draft).size, [candidatePaths, draft]);

  const save = async () => {
    const res = await run('localIgnore', () => api.git.setLocalIgnore({ repositoryId, rulesText: draft }));
    if (res) {
      onSaved(res.rulesText);
      toast('success', '已保存本地忽略规则');
      onClose();
    }
  };

  return (
    <Dialog
      title="本地忽略规则（仅本软件生效）"
      description="语法同 .gitignore（每行一条规则，支持 *、**、目录后缀 / 与 !反向取消）。仅在工作台内隐藏文件并在「全部暂存」时自动跳过，绝不修改仓库 .gitignore；当发生冲突或阻拦 Git 操作时仍会自动置顶提醒。"
      onClose={onClose}
      footer={
        <>
          <span className="caption muted">当前工作区匹配：{matchedCount} 个文件</span>
          <span className="grow" />
          <button type="button" className="btn btn-sm btn-ghost" data-close onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn btn-sm btn-primary" disabled={Boolean(pending.localIgnore)} onClick={() => void save()}>
            {pending.localIgnore && <Spinner />}
            保存规则
          </button>
        </>
      }
    >
      <textarea
        className="textarea mono git-local-ignore-textarea"
        rows={8}
        aria-label="本地忽略规则内容"
        placeholder={'# 示例规则（不会写入仓库）\n*.local.sh\ndocs/private/\nconfig/dev-local.json\n!scripts/must-keep.local.sh'}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
      />
    </Dialog>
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
