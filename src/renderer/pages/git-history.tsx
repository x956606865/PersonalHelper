import { useEffect, useRef, useState } from 'react';
import type {
  GitBranch,
  GitCommitDetail,
  GitCommitFileEntry,
  GitFileDiff,
  GitLogEntry,
  GitRefDecoration,
  GitStashEntry,
  GitStashPreview,
  GitStatus,
} from '../../contracts/git';
import { Icon } from '../components/icon';
import { Dialog, Spinner } from '../components/ui';
import { GitDiffView } from './git-diff-view';
import type { DiffLayoutMode } from './git-diff-view';

function shortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(
    'zh-CN',
    d.getFullYear() === new Date().getFullYear()
      ? { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }
      : { year: 'numeric', month: 'numeric', day: 'numeric' },
  );
}

function RefBadge({ dec }: { dec: GitRefDecoration }) {
  if (dec.kind === 'tag') {
    return (
      <span className="git-ref-pill is-tag" title={`Tag: ${dec.name}`}>
        <Icon name="flag" size={12} />
        {dec.name}
      </span>
    );
  }
  if (dec.kind === 'remote') {
    return (
      <span className="git-ref-pill is-remote" title={`远端分支: ${dec.name}`}>
        {dec.name}
      </span>
    );
  }
  if (dec.isHead) {
    return (
      <span className="git-ref-pill is-head" title={dec.kind === 'head' ? '分离 HEAD' : `当前分支 HEAD -> ${dec.name}`}>
        <Icon name="branch" size={12} />
        {dec.kind === 'head' ? 'HEAD' : `HEAD → ${dec.name}`}
      </span>
    );
  }
  return (
    <span className="git-ref-pill is-branch" title={`本地分支: ${dec.name}`}>
      <Icon name="branch" size={12} />
      {dec.name}
    </span>
  );
}

/* ---------------- Searchable Branch Popover & Dialogs ---------------- */

export interface GitBranchSelectorProps {
  status: Extract<GitStatus, { state: 'ready' }>;
  branches: GitBranch[];
  busy: boolean;
  onSwitchBranch: (name: string) => void;
  onCreateBranch: (name: string, startPoint: string | undefined, checkout: boolean) => Promise<boolean>;
  onRenameBranch: (oldName: string, newName: string) => Promise<boolean>;
  onDeleteBranch: (name: string, force: boolean) => Promise<'done' | 'needs-force' | 'failed'>;
}

export function GitBranchSelector({
  status,
  branches,
  busy,
  onSwitchBranch,
  onCreateBranch,
  onRenameBranch,
  onDeleteBranch,
}: GitBranchSelectorProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [newBranchName, setNewBranchName] = useState('');
  const [newBranchStart, setNewBranchStart] = useState('');
  const [newBranchCheckout, setNewBranchCheckout] = useState(true);

  const [renameTarget, setRenameTarget] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');

  const [deleteTarget, setDeleteTarget] = useState<{ name: string; forceRequired: boolean } | null>(null);

  const anchorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (anchorRef.current && !anchorRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const needle = search.trim().toLowerCase();
  const locals = branches.filter((b) => b.kind === 'local' && (!needle || b.name.toLowerCase().includes(needle)));
  const remotes = branches.filter(
    (b) =>
      b.kind === 'remote' &&
      !branches.some((l) => l.kind === 'local' && l.upstream === b.name) &&
      (!needle || b.name.toLowerCase().includes(needle)),
  );
  const stuck = status.inProgress !== 'none';

  return (
    <div ref={anchorRef} className="git-branch-anchor">
      <button
        type="button"
        className="git-branch-trigger"
        aria-label="分支管理"
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={stuck}
        title={stuck ? '请先完成进行中的冲突操作' : '切换、搜索、新建、重命名或删除分支'}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="branch" size={14} />
        <span className="ellipsis">{status.branch ?? '分离头指针'}</span>
        <Icon name="chevronDown" size={12} />
      </button>

      {open && (
        <div className="git-branch-popover" role="dialog" aria-label="分支选择与管理">
          <div className="git-branch-pop-head">
            <label className="search git-branch-search">
              <Icon name="search" size={14} />
              <input
                className="input"
                placeholder="搜索本地或远端分支…"
                aria-label="搜索分支"
                value={search}
                autoFocus
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
            <button
              type="button"
              className="btn btn-xs btn-primary"
              disabled={busy}
              onClick={() => {
                setOpen(false);
                setNewBranchName('');
                setNewBranchStart('');
                setNewBranchCheckout(true);
                setCreateOpen(true);
              }}
            >
              <Icon name="plus" size={12} />
              新建分支
            </button>
          </div>

          <div className="git-branch-pop-list">
            <div className="git-branch-section-label">本地分支 ({locals.length})</div>
            {locals.length === 0 && <p className="caption muted git-pop-empty">没有匹配的本地分支</p>}
            {locals.map((b) => (
              <div key={`local:${b.name}`} className={`git-branch-row${b.current ? ' is-current' : ''}`}>
                <button
                  type="button"
                  className="git-branch-select-btn"
                  aria-current={b.current ? 'true' : undefined}
                  disabled={busy}
                  onClick={() => {
                    setOpen(false);
                    if (!b.current) onSwitchBranch(b.name);
                  }}
                >
                  <Icon name={b.current ? 'check' : 'branch'} size={12} />
                  <span className="git-branch-row-name ellipsis">{b.name}</span>
                  {b.upstream && <span className="git-branch-row-up mono ellipsis">{b.upstream}</span>}
                </button>
                <div className="git-branch-row-actions">
                  <button
                    type="button"
                    className="git-row-icon-btn"
                    aria-label={`重命名分支 ${b.name}`}
                    title="重命名此分支"
                    disabled={busy}
                    onClick={() => {
                      setOpen(false);
                      setRenameTarget(b.name);
                      setRenameValue(b.name);
                    }}
                  >
                    <Icon name="pencil" size={12} />
                  </button>
                  {!b.current && (
                    <button
                      type="button"
                      className="git-row-icon-btn"
                      aria-label={`删除分支 ${b.name}`}
                      title="删除此本地分支"
                      disabled={busy}
                      onClick={() => {
                        setOpen(false);
                        setDeleteTarget({ name: b.name, forceRequired: false });
                      }}
                    >
                      <Icon name="trash" size={12} />
                    </button>
                  )}
                </div>
              </div>
            ))}

            {remotes.length > 0 && (
              <>
                <div className="git-branch-section-label">远端分支（点击检出跟踪）</div>
                {remotes.map((b) => (
                  <div key={`remote:${b.name}`} className="git-branch-row">
                    <button
                      type="button"
                      className="git-branch-select-btn"
                      disabled={busy}
                      onClick={() => {
                        setOpen(false);
                        onSwitchBranch(b.name);
                      }}
                    >
                      <Icon name="globe" size={12} />
                      <span className="git-branch-row-name ellipsis">{b.name}</span>
                    </button>
                  </div>
                ))}
              </>
            )}
          </div>
        </div>
      )}

      {createOpen && (
        <Dialog
          title="新建本地分支"
          description={`基于 ${newBranchStart.trim() || status.branch || '当前 HEAD'} 创建新分支。`}
          onClose={() => setCreateOpen(false)}
          footer={
            <>
              <button type="button" className="btn btn-sm btn-ghost" data-close onClick={() => setCreateOpen(false)}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={busy || !newBranchName.trim()}
                onClick={async () => {
                  const ok = await onCreateBranch(
                    newBranchName.trim(),
                    newBranchStart.trim() || undefined,
                    newBranchCheckout,
                  );
                  if (ok) setCreateOpen(false);
                }}
              >
                {busy && <Spinner />}
                创建分支
              </button>
            </>
          }
        >
          <div className="field">
            <label className="field-label" htmlFor="git-new-branch-name">
              分支名称
            </label>
            <input
              id="git-new-branch-name"
              className="input full mono"
              placeholder="例如：feat/user-profile"
              value={newBranchName}
              onChange={(e) => setNewBranchName(e.target.value)}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="git-new-branch-start">
              起点分支或提交（留空默认当前 HEAD）
            </label>
            <input
              id="git-new-branch-start"
              className="input full mono"
              placeholder={status.branch ?? 'HEAD'}
              value={newBranchStart}
              onChange={(e) => setNewBranchStart(e.target.value)}
            />
          </div>
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={newBranchCheckout}
              onChange={(e) => setNewBranchCheckout(e.target.checked)}
            />
            创建后立即切换到该分支
          </label>
        </Dialog>
      )}

      {renameTarget && (
        <Dialog
          title={`重命名分支 "${renameTarget}"`}
          description="只修改本地分支名称；若已关联远端上游，远端分支名不会自动改变。"
          onClose={() => setRenameTarget(null)}
          footer={
            <>
              <button type="button" className="btn btn-sm btn-ghost" data-close onClick={() => setRenameTarget(null)}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={busy || !renameValue.trim() || renameValue.trim() === renameTarget}
                onClick={async () => {
                  const ok = await onRenameBranch(renameTarget, renameValue.trim());
                  if (ok) setRenameTarget(null);
                }}
              >
                保存新名称
              </button>
            </>
          }
        >
          <input
            className="input full mono"
            aria-label="新分支名称"
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
          />
        </Dialog>
      )}

      {deleteTarget && (
        <Dialog
          title={deleteTarget.forceRequired ? `强制删除未合并分支 "${deleteTarget.name}"？` : `删除本地分支 "${deleteTarget.name}"？`}
          description={
            deleteTarget.forceRequired
              ? '该分支包含尚未合并到当前分支的独占提交。强制删除（git branch -D）后这些提交可能难以找回，请确认！'
              : '将执行安全删除（git branch -d）；若存在未合并提交，Git 会阻止删除并询问你是否强制删除。'
          }
          onClose={() => setDeleteTarget(null)}
          footer={
            <>
              <button type="button" className="btn btn-sm btn-ghost" data-close onClick={() => setDeleteTarget(null)}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                disabled={busy}
                onClick={async () => {
                  const outcome = await onDeleteBranch(deleteTarget.name, deleteTarget.forceRequired);
                  if (outcome === 'done') setDeleteTarget(null);
                  else if (outcome === 'needs-force') setDeleteTarget({ name: deleteTarget.name, forceRequired: true });
                }}
              >
                {deleteTarget.forceRequired ? '确认强制删除 (-D)' : '删除分支'}
              </button>
            </>
          }
        />
      )}
    </div>
  );
}

/* ---------------- Stash Drawer Content ---------------- */

export interface GitStashDrawerProps {
  stashes: GitStashEntry[];
  canPush: boolean;
  busy: boolean;
  selectedIndex: number | null;
  onPushStash: (message: string, includeUntracked: boolean, keepIndex: boolean) => Promise<boolean>;
  onSelectStash: (index: number) => void;
  onApplyStash: (index: number) => void;
  onPopStash: (index: number) => void;
  onDropStash: (index: number) => void;
}

export function GitStashDrawer({
  stashes,
  canPush,
  busy,
  selectedIndex,
  onPushStash,
  onSelectStash,
  onApplyStash,
  onPopStash,
  onDropStash,
}: GitStashDrawerProps) {
  const [note, setNote] = useState('');
  const [includeUntracked, setIncludeUntracked] = useState(true);
  const [keepIndex, setKeepIndex] = useState(false);
  const [dropTarget, setDropTarget] = useState<GitStashEntry | null>(null);

  return (
    <div className="git-stash-section">
      <div className="git-stash-push-box">
        <div className="git-stash-input-row">
          <input
            className="input git-stash-note-input"
            aria-label="Stash 备注"
            placeholder="暂存备注（可选）"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-xs btn-primary"
            disabled={busy || !canPush}
            title={!canPush ? '当前没有可推入 Stash 的本地改动' : '将当前更改推入 Stash 暂存堆栈'}
            onClick={async () => {
              const ok = await onPushStash(note, includeUntracked, keepIndex);
              if (ok) setNote('');
            }}
          >
            <Icon name="archive" size={12} />
            推入 Stash
          </button>
        </div>
        <div className="git-stash-flags">
          <label className="checkbox-label caption muted">
            <input
              type="checkbox"
              checked={includeUntracked}
              onChange={(e) => setIncludeUntracked(e.target.checked)}
            />
            含未跟踪文件 (-u)
          </label>
          <label className="checkbox-label caption muted">
            <input type="checkbox" checked={keepIndex} onChange={(e) => setKeepIndex(e.target.checked)} />
            保留已暂存 (--keep-index)
          </label>
        </div>
      </div>

      {stashes.length === 0 ? (
        <p className="caption muted git-clean-hint">当前 Stash 堆栈为空</p>
      ) : (
        <div className="git-stash-list">
          {stashes.map((s) => {
            const isSelected = selectedIndex === s.index;
            return (
              <div key={s.ref} className={`git-stash-row${isSelected ? ' is-selected' : ''}`}>
                <button
                  type="button"
                  className="git-stash-main-btn"
                  aria-current={isSelected ? 'true' : undefined}
                  onClick={() => onSelectStash(s.index)}
                >
                  <span className="git-stash-ref mono">{s.ref}</span>
                  <span className="git-stash-subject ellipsis" title={s.subject}>
                    {s.subject}
                  </span>
                  {s.branch && <span className="caption muted">({s.branch})</span>}
                </button>
                <div className="git-stash-actions">
                  <button
                    type="button"
                    className="git-row-icon-btn"
                    aria-label={`弹出恢复 ${s.ref}`}
                    title="弹出并恢复更改 (Pop)"
                    disabled={busy}
                    onClick={() => onPopStash(s.index)}
                  >
                    <Icon name="upload" size={12} />
                  </button>
                  <button
                    type="button"
                    className="git-row-icon-btn"
                    aria-label={`应用 ${s.ref}`}
                    title="应用更改并保留 Stash 记录 (Apply)"
                    disabled={busy}
                    onClick={() => onApplyStash(s.index)}
                  >
                    <Icon name="copy" size={12} />
                  </button>
                  <button
                    type="button"
                    className="git-row-icon-btn"
                    aria-label={`丢弃 ${s.ref}`}
                    title="永久丢弃此 Stash (Drop)"
                    disabled={busy}
                    onClick={() => setDropTarget(s)}
                  >
                    <Icon name="trash" size={12} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {dropTarget && (
        <Dialog
          title={`丢弃 ${dropTarget.ref}？`}
          description={`将从 Stash 堆栈永久删除 "${dropTarget.subject}"，删除后无法恢复。`}
          onClose={() => setDropTarget(null)}
          footer={
            <>
              <button type="button" className="btn btn-sm btn-ghost" data-close onClick={() => setDropTarget(null)}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={() => {
                  const idx = dropTarget.index;
                  setDropTarget(null);
                  onDropStash(idx);
                }}
              >
                确认丢弃
              </button>
            </>
          }
        />
      )}
    </div>
  );
}

/* ---------------- Commits History Drawer Content ---------------- */

export interface GitCommitsDrawerProps {
  commits: GitLogEntry[];
  loading: boolean;
  query: string;
  showAllBranches: boolean;
  selectedHash: string | null;
  onQueryChange: (q: string) => void;
  onToggleAllBranches: (next: boolean) => void;
  onSelectCommit: (hash: string) => void;
}

export function GitCommitsDrawer({
  commits,
  loading,
  query,
  showAllBranches,
  selectedHash,
  onQueryChange,
  onToggleAllBranches,
  onSelectCommit,
}: GitCommitsDrawerProps) {
  return (
    <div className="git-history-drawer">
      <div className="git-history-filter-row">
        <label className="search git-history-search">
          <Icon name="search" size={14} />
          <input
            className="input"
            aria-label="搜索历史提交"
            placeholder="搜索说明、作者、哈希或 Tag…"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
          />
        </label>
        <button
          type="button"
          className="chip"
          aria-pressed={showAllBranches}
          onClick={() => onToggleAllBranches(!showAllBranches)}
        >
          全部分支
        </button>
      </div>

      <div className="git-history-list" aria-busy={loading}>
        {commits.length === 0 ? (
          <p className="caption muted git-clean-hint">{loading ? '正在读取提交历史…' : '暂无匹配的提交记录'}</p>
        ) : (
          commits.map((c) => {
            const isSelected = selectedHash === c.hash;
            return (
              <button
                key={c.hash}
                type="button"
                className={`git-history-item${isSelected ? ' is-selected' : ''}`}
                aria-current={isSelected ? 'true' : undefined}
                onClick={() => onSelectCommit(c.hash)}
              >
                <div className="git-history-item-top">
                  <span className="git-history-subject ellipsis" title={c.subject}>
                    {c.subject}
                  </span>
                </div>
                {c.refs.length > 0 && (
                  <div className="git-history-refs">
                    {c.refs.map((dec, idx) => (
                      <RefBadge key={`${dec.kind}:${dec.name}:${idx}`} dec={dec} />
                    ))}
                  </div>
                )}
                <div className="git-history-item-meta caption muted">
                  <span className="mono">{c.shortHash}</span>
                  {c.isMerge && <span className="git-merge-commit-tag">Merge</span>}
                  <span className="ellipsis">{c.author}</span>
                  <span>· {shortTime(c.date)}</span>
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

/* ---------------- Right-Pane Inspectors: Stash, Commit Detail, File Timeline ---------------- */

export function GitStashInspector({
  stash,
  preview,
  selectedPath,
  loading,
  busy,
  diffMode,
  ignoreWhitespace,
  onDiffModeChange,
  onIgnoreWhitespaceChange,
  onSelectPath,
  onApply,
  onPop,
  onBackToWorking,
}: {
  stash: GitStashEntry | undefined;
  preview: GitStashPreview | null;
  selectedPath: string | null;
  loading: boolean;
  busy: boolean;
  diffMode: DiffLayoutMode;
  ignoreWhitespace: boolean;
  onDiffModeChange: (m: DiffLayoutMode) => void;
  onIgnoreWhitespaceChange: (v: boolean) => void;
  onSelectPath: (path: string) => void;
  onApply: () => void;
  onPop: () => void;
  onBackToWorking: () => void;
}) {
  const files = preview?.files ?? [];
  return (
    <div className="git-inspector-stack">
      <div className="git-inspector-card">
        <div className="git-inspector-head">
          <div className="git-inspector-title-wrap">
            <span className="badge badge-accent mono">{stash?.ref ?? `stash@{${preview?.index ?? 0}}`}</span>
            <h3 className="git-inspector-title ellipsis">{stash?.subject ?? 'Stash 变更预览'}</h3>
            {stash?.date && <span className="caption muted">{shortTime(stash.date)}</span>}
          </div>
          <div className="git-inspector-actions">
            <button type="button" className="btn btn-xs btn-primary" disabled={busy} onClick={onPop}>
              <Icon name="upload" size={12} />
              弹出恢复 (Pop)
            </button>
            <button type="button" className="btn btn-xs btn-secondary" disabled={busy} onClick={onApply}>
              应用并保留 (Apply)
            </button>
            <button type="button" className="btn btn-xs btn-ghost" onClick={onBackToWorking}>
              返回工作区
            </button>
          </div>
        </div>
        <FilePillsStrip files={files} selectedPath={selectedPath} onSelectPath={onSelectPath} />
      </div>

      <GitDiffView
        diff={preview?.diff ?? null}
        loading={loading}
        readOnly
        titleBadge={stash?.ref ?? 'Stash 预览'}
        mode={diffMode}
        ignoreWhitespace={ignoreWhitespace}
        onModeChange={onDiffModeChange}
        onIgnoreWhitespaceChange={onIgnoreWhitespaceChange}
      />
    </div>
  );
}

export function GitCommitInspector({
  detail,
  diff,
  selectedPath,
  loading,
  diffMode,
  ignoreWhitespace,
  onDiffModeChange,
  onIgnoreWhitespaceChange,
  onSelectPath,
  onOpenFileHistory,
  onBackToWorking,
}: {
  detail: GitCommitDetail | null;
  diff: GitFileDiff | null;
  selectedPath: string | null;
  loading: boolean;
  diffMode: DiffLayoutMode;
  ignoreWhitespace: boolean;
  onDiffModeChange: (m: DiffLayoutMode) => void;
  onIgnoreWhitespaceChange: (v: boolean) => void;
  onSelectPath: (path: string) => void;
  onOpenFileHistory: (path: string) => void;
  onBackToWorking: () => void;
}) {
  const c = detail?.commit;
  const files = detail?.files ?? [];
  return (
    <div className="git-inspector-stack">
      <div className="git-inspector-card">
        <div className="git-inspector-head">
          <div className="git-inspector-title-wrap">
            {c && (
              <span className="badge badge-outline mono" data-selectable>
                {c.shortHash}
              </span>
            )}
            {c?.isMerge && <span className="badge badge-accent">合并提交</span>}
            <h3 className="git-inspector-title" data-selectable>
              {c?.subject ?? '正在读取提交详情…'}
            </h3>
          </div>
          <button type="button" className="btn btn-xs btn-ghost" onClick={onBackToWorking}>
            返回工作区
          </button>
        </div>

        {c && (
          <>
            <div className="git-commit-detail-meta caption muted">
              <span>
                作者：<b>{c.author}</b> &lt;{c.authorEmail}&gt;
              </span>
              <span>· {shortTime(c.date)}</span>
              <span className="mono" data-selectable>
                · {c.hash}
              </span>
            </div>
            {c.refs.length > 0 && (
              <div className="git-history-refs">
                {c.refs.map((dec, idx) => (
                  <RefBadge key={`${dec.kind}:${dec.name}:${idx}`} dec={dec} />
                ))}
              </div>
            )}
            {c.body && (
              <pre className="git-commit-body-box" data-selectable>
                {c.body}
              </pre>
            )}
          </>
        )}

        <FilePillsStrip files={files} selectedPath={selectedPath} onSelectPath={onSelectPath} />
      </div>

      <GitDiffView
        diff={diff}
        loading={loading}
        readOnly
        titleBadge={c ? `提交 ${c.shortHash}` : '提交详情'}
        mode={diffMode}
        ignoreWhitespace={ignoreWhitespace}
        onModeChange={onDiffModeChange}
        onIgnoreWhitespaceChange={onIgnoreWhitespaceChange}
        onOpenFileHistory={onOpenFileHistory}
      />
    </div>
  );
}

export function GitFileTimelineInspector({
  filePath,
  commits,
  selectedHash,
  diff,
  loading,
  diffMode,
  ignoreWhitespace,
  onDiffModeChange,
  onIgnoreWhitespaceChange,
  onSelectCommit,
  onBackToWorking,
}: {
  filePath: string;
  commits: GitLogEntry[];
  selectedHash: string | null;
  diff: GitFileDiff | null;
  loading: boolean;
  diffMode: DiffLayoutMode;
  ignoreWhitespace: boolean;
  onDiffModeChange: (m: DiffLayoutMode) => void;
  onIgnoreWhitespaceChange: (v: boolean) => void;
  onSelectCommit: (hash: string) => void;
  onBackToWorking: () => void;
}) {
  return (
    <div className="git-inspector-stack">
      <div className="git-inspector-card">
        <div className="git-inspector-head">
          <div className="git-inspector-title-wrap">
            <Icon name="clock" size={16} />
            <h3 className="git-inspector-title mono" data-selectable>
              {filePath}
            </h3>
            <span className="badge badge-accent">单文件演进历史 (--follow · {commits.length})</span>
          </div>
          <button type="button" className="btn btn-xs btn-ghost" onClick={onBackToWorking}>
            返回工作区
          </button>
        </div>

        {commits.length === 0 ? (
          <p className="caption muted">该文件尚未产生历史提交记录。</p>
        ) : (
          <div className="git-timeline-strip" role="listbox" aria-label={`${filePath} 提交演进记录`}>
            {commits.map((c) => {
              const active = selectedHash === c.hash;
              return (
                <button
                  key={c.hash}
                  type="button"
                  className={`git-timeline-pill${active ? ' is-selected' : ''}`}
                  aria-selected={active}
                  onClick={() => onSelectCommit(c.hash)}
                >
                  <span className="mono caption">{c.shortHash}</span>
                  <span className="ellipsis">{c.subject}</span>
                  <span className="caption muted">{shortTime(c.date)}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <GitDiffView
        diff={diff}
        loading={loading}
        readOnly
        titleBadge={selectedHash ? `演进快照 ${selectedHash.slice(0, 7)}` : '单文件历史'}
        mode={diffMode}
        ignoreWhitespace={ignoreWhitespace}
        onModeChange={onDiffModeChange}
        onIgnoreWhitespaceChange={onIgnoreWhitespaceChange}
      />
    </div>
  );
}

function FilePillsStrip({
  files,
  selectedPath,
  onSelectPath,
}: {
  files: GitCommitFileEntry[];
  selectedPath: string | null;
  onSelectPath: (path: string) => void;
}) {
  if (files.length === 0) return <p className="caption muted">此次记录未包含文件变动。</p>;
  return (
    <div className="git-file-pills" role="list" aria-label="变更文件清单">
      {files.map((f) => {
        const active = selectedPath === f.path;
        return (
          <button
            key={f.path}
            type="button"
            className={`git-file-pill${active ? ' is-selected' : ''}`}
            aria-current={active ? 'true' : undefined}
            title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}
            onClick={() => onSelectPath(f.path)}
          >
            <span className={`git-status-badge status-${f.status.toLowerCase()}`}>{f.status}</span>
            <span className="mono ellipsis">{f.path}</span>
          </button>
        );
      })}
    </div>
  );
}
