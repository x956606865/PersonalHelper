import { useEffect, useRef, useState } from 'react';
import type {
  GitBranch,
  GitCommitDetail,
  GitCommitFileEntry,
  GitFileDiff,
  GitLogEntry,
  GitRefDecoration,
  GitStashCompareMode,
  GitStashEntry,
  GitStashPreview,
  GitStashSyncSummary,
  GitStatus,
} from '../../contracts/git';
import { Icon } from '../components/icon';
import { Dialog, Spinner } from '../components/ui';
import { GitReadOnlyFileList } from './git-changes';
import type { ChangeViewMode } from './git-changes';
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

export function GitRefBadge({ dec }: { dec: GitRefDecoration }) {
  if (dec.kind === 'tag') {
    return (
      <span className="git-ref-pill is-tag" data-hint={`标签 (Tag): ${dec.name}`}>
        <Icon name="flag" size={12} />
        {dec.name}
      </span>
    );
  }
  if (dec.kind === 'remote') {
    return (
      <span className="git-ref-pill is-remote" data-hint={`远端跟踪分支: ${dec.name}`}>
        {dec.name}
      </span>
    );
  }
  if (dec.isHead) {
    return (
      <span
        className="git-ref-pill is-head"
        data-hint={dec.kind === 'head' ? '当前处于分离头指针 (Detached HEAD)' : `当前检出分支 HEAD → ${dec.name}`}
      >
        <Icon name="branch" size={12} />
        {dec.kind === 'head' ? 'HEAD' : `HEAD → ${dec.name}`}
      </span>
    );
  }
  return (
    <span className="git-ref-pill is-branch" data-hint={`本地分支: ${dec.name}`}>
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
        data-hint={stuck ? '请先完成进行中的冲突操作' : '切换、搜索、新建、重命名或删除分支'}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={stuck}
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
                    data-hint="重命名此本地分支"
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
                      data-hint="删除此本地分支"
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

/* ---------------- Stashes Left Master-Detail Sidebar & Right Diff Pane ---------------- */

function renderStashSyncPill(sync: GitStashSyncSummary | undefined) {
  if (!sync) return null;
  if (sync.state === 'synced') {
    return (
      <span
        className="git-stash-sync-pill is-synced"
        data-hint={`此 Stash 的全部 ${sync.totalFiles} 项改动均已在当前工作区生效，可安全丢弃`}
      >
        已一致
      </span>
    );
  }
  if (sync.state === 'conflict') {
    return (
      <span
        className="git-stash-sync-pill is-conflict"
        data-hint={`有 ${sync.conflictFiles} 个文件在同一位置与当前工作区修改不同，直接恢复会产生合并冲突`}
      >
        冲突差异
      </span>
    );
  }
  if (sync.state === 'partial') {
    const remainingCount = sync.pendingFiles + sync.conflictFiles;
    return (
      <span
        className="git-stash-sync-pill is-partial"
        data-hint={`共 ${sync.totalFiles} 个文件：${sync.syncedFiles} 个已与当前工作区一致，仍有 ${remainingCount} 个文件不同`}
      >
        剩 {remainingCount} 项不同
      </span>
    );
  }
  return (
    <span
      className="git-stash-sync-pill is-pending"
      data-hint={`共 ${sync.pendingFiles} 个文件的暂存改动尚未恢复到当前工作区`}
    >
      待恢复 {sync.pendingFiles}
    </span>
  );
}

export interface GitStashesSidebarProps {
  stashes: GitStashEntry[];
  preview: GitStashPreview | null;
  selectedIndex: number | null;
  selectedPath: string | null;
  viewMode: ChangeViewMode;
  canPush: boolean;
  busy: boolean;
  onViewModeChange: (mode: ChangeViewMode) => void;
  onPushStash: (message: string, includeUntracked: boolean, keepIndex: boolean) => Promise<boolean>;
  onSelectStash: (index: number) => void;
  onSelectPath: (path: string) => void;
  onApplyStash: (stash: GitStashEntry) => void;
  onPopStash: (stash: GitStashEntry) => void;
  onDropStash: (stash: GitStashEntry, requireSynced?: boolean) => void;
  onDropSyncedStashes?: (stashes: GitStashEntry[]) => void;
  onCopyPath: (path: string) => void;
}

export function GitStashesSidebar({
  stashes,
  preview,
  selectedIndex,
  selectedPath,
  viewMode,
  canPush,
  busy,
  onViewModeChange,
  onPushStash,
  onSelectStash,
  onSelectPath,
  onApplyStash,
  onPopStash,
  onDropStash,
  onDropSyncedStashes,
  onCopyPath,
}: GitStashesSidebarProps) {
  const [listCollapsed, setListCollapsed] = useState(false);
  const [note, setNote] = useState('');
  const [includeUntracked, setIncludeUntracked] = useState(true);
  const [keepIndex, setKeepIndex] = useState(false);
  const [onlyDiffFiles, setOnlyDiffFiles] = useState(false);
  const [dropTarget, setDropTarget] = useState<GitStashEntry | null>(null);
  const [cleanSyncedOpen, setCleanSyncedOpen] = useState(false);

  const activeStash = stashes.find((s) => s.index === selectedIndex);
  const syncedStashes = stashes.filter((s) => s.sync?.state === 'synced');
  const allFiles: GitCommitFileEntry[] = preview?.files ?? [];
  const syncedFileCount = allFiles.filter((f) => f.syncState === 'synced').length;
  const diffFileCount = allFiles.length - syncedFileCount;
  const visibleFiles = onlyDiffFiles ? allFiles.filter((f) => f.syncState !== 'synced') : allFiles;

  return (
    <div className="git-master-detail-pane" aria-label="Stashes 暂存堆栈面板">
      <section className="git-subpanel">
        <div className="git-subpanel-head">
          <button
            type="button"
            className="git-subpanel-toggle"
            aria-expanded={!listCollapsed}
            onClick={() => setListCollapsed((v) => !v)}
          >
            <Icon name={listCollapsed ? 'chevronRight' : 'chevronDown'} size={14} />
            <span className="git-subpanel-title">Stashes 暂存列表</span>
            <span className="badge git-group-badge">{stashes.length}</span>
          </button>
          {syncedStashes.length > 0 && onDropSyncedStashes && (
            <div className="git-subpanel-head-right">
              <button
                type="button"
                className="chip git-clean-synced-btn"
                disabled={busy}
                data-hint={`一键清理全部已与当前工作区一致的 Stash（共 ${syncedStashes.length} 条）`}
                onClick={() => setCleanSyncedOpen(true)}
              >
                <Icon name="trash" size={12} />
                清理已一致 ({syncedStashes.length})
              </button>
            </div>
          )}
        </div>

        {!listCollapsed && (
          <div className="git-subpanel-body">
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
                  data-hint={!canPush ? '当前没有可推入 Stash 的本地改动' : '将当前更改推入 Stash 暂存堆栈'}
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
                  const isSynced = s.sync?.state === 'synced';
                  return (
                    <div
                      key={s.ref}
                      className={`git-stash-row${isSelected ? ' is-selected' : ''}${isSynced ? ' is-stash-synced' : ''}`}
                    >
                      <button
                        type="button"
                        className="git-stash-main-btn"
                        aria-current={isSelected ? 'true' : undefined}
                        title={`${s.ref}${s.branch ? ` (${s.branch})` : ''} · ${s.subject}`}
                        onClick={() => onSelectStash(s.index)}
                      >
                        <span className="git-stash-main-top">
                          <span className="git-stash-ref mono">{s.ref}</span>
                          <span className="git-stash-subject ellipsis">{s.subject}</span>
                        </span>
                        {(s.sync || s.branch) && (
                          <span className="git-stash-main-meta">
                            {renderStashSyncPill(s.sync)}
                            {s.branch && <span className="git-stash-branch caption muted">({s.branch})</span>}
                          </span>
                        )}
                      </button>
                      <div className="git-stash-actions">
                        <button
                          type="button"
                          className="git-row-icon-btn"
                          aria-label={`弹出恢复 ${s.ref}`}
                          data-hint="弹出并恢复更改 (Stash Pop)"
                          disabled={busy}
                          onClick={() => onPopStash(s)}
                        >
                          <Icon name="upload" size={12} />
                        </button>
                        <button
                          type="button"
                          className="git-row-icon-btn"
                          aria-label={`应用 ${s.ref}`}
                          data-hint="应用更改并保留此记录 (Stash Apply)"
                          disabled={busy}
                          onClick={() => onApplyStash(s)}
                        >
                          <Icon name="copy" size={12} />
                        </button>
                        <button
                          type="button"
                          className="git-row-icon-btn"
                          aria-label={`丢弃 ${s.ref}`}
                          data-hint={isSynced ? '此 Stash 已与当前工作区一致，可安全丢弃 (Drop)' : '永久丢弃此 Stash (Drop)'}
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
          </div>
        )}
      </section>

      <GitReadOnlyFileList
        title={activeStash ? `${activeStash.ref} 文件` : '暂存变更文件'}
        files={visibleFiles}
        selectedPath={selectedPath}
        viewMode={viewMode}
        headerActions={
          syncedFileCount > 0 && allFiles.length > 0 ? (
            <button
              type="button"
              className="chip git-diff-only-chip"
              aria-pressed={onlyDiffFiles}
              data-hint={onlyDiffFiles ? '显示此 Stash 中的全部文件' : '隐藏已与当前工作区一致的文件，仅聚焦仍有差异的文件'}
              onClick={() => {
                const next = !onlyDiffFiles;
                setOnlyDiffFiles(next);
                if (next && selectedPath) {
                  const curEntry = allFiles.find((f) => f.path === selectedPath);
                  const firstDiff = allFiles.find((f) => f.syncState !== 'synced');
                  if (curEntry?.syncState === 'synced' && firstDiff) {
                    onSelectPath(firstDiff.path);
                  }
                }
              }}
            >
              只看差异 ({diffFileCount})
            </button>
          ) : undefined
        }
        emptyText={
          stashes.length === 0
            ? '推入 Stash 后可在此查看其包含的文件列表'
            : onlyDiffFiles && allFiles.length > 0
              ? '此 Stash 的所有文件均已与当前工作区一致，可放心清理'
              : '选择上方一条 Stash 查看其变更文件'
        }
        onViewModeChange={onViewModeChange}
        onSelectPath={onSelectPath}
        onCopyPath={onCopyPath}
      />

      {dropTarget && (
        <Dialog
          title={`丢弃 ${dropTarget.ref}？`}
          description={
            dropTarget.sync?.state === 'synced'
              ? `经比对，"${dropTarget.subject}" 的全部改动均已在当前工作区生效，清理后不会影响现有代码（删除后无法恢复该 Stash 记录）。`
              : `将从 Stash 堆栈永久删除 "${dropTarget.subject}"，删除后无法恢复。`
          }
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
                  const target = dropTarget;
                  setDropTarget(null);
                  onDropStash(target, target.sync?.state === 'synced');
                }}
              >
                确认丢弃
              </button>
            </>
          }
        />
      )}

      {cleanSyncedOpen && syncedStashes.length > 0 && onDropSyncedStashes && (
        <Dialog
          title={`清理 ${syncedStashes.length} 条已一致的 Stash？`}
          description="以下 Stash 记录中的全部改动均已在当前工作区生效，清理后不会改动当前工作区文件，但会从 Stash 列表永久移除这些备份记录。"
          onClose={() => setCleanSyncedOpen(false)}
          footer={
            <>
              <button type="button" className="btn btn-sm btn-ghost" data-close onClick={() => setCleanSyncedOpen(false)}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                disabled={busy}
                onClick={() => {
                  const targets = syncedStashes;
                  setCleanSyncedOpen(false);
                  onDropSyncedStashes(targets);
                }}
              >
                确认清理 ({syncedStashes.length})
              </button>
            </>
          }
        >
          <ul className="git-files" data-selectable>
            {syncedStashes.map((s) => (
              <li key={s.ref} className="mono">
                {s.ref} · {s.subject}
              </li>
            ))}
          </ul>
        </Dialog>
      )}
    </div>
  );
}

/* ---------------- Commits & Single-File Timeline Left Master-Detail Sidebar ---------------- */

export interface GitCommitsSidebarProps {
  commits: GitLogEntry[];
  files: GitCommitFileEntry[];
  loading: boolean;
  query: string;
  showAllBranches: boolean;
  timelineFilePath: string | null;
  selectedHash: string | null;
  selectedPath: string | null;
  viewMode: ChangeViewMode;
  onViewModeChange: (mode: ChangeViewMode) => void;
  onQueryChange: (q: string) => void;
  onToggleAllBranches: (next: boolean) => void;
  onClearTimelineFilter: () => void;
  onSelectCommit: (hash: string) => void;
  onSelectPath: (path: string) => void;
  onCopyPath: (path: string) => void;
  onOpenFileHistory: (path: string) => void;
}

export function GitCommitsSidebar({
  commits,
  files,
  loading,
  query,
  showAllBranches,
  timelineFilePath,
  selectedHash,
  selectedPath,
  viewMode,
  onViewModeChange,
  onQueryChange,
  onToggleAllBranches,
  onClearTimelineFilter,
  onSelectCommit,
  onSelectPath,
  onCopyPath,
  onOpenFileHistory,
}: GitCommitsSidebarProps) {
  const [commitsCollapsed, setCommitsCollapsed] = useState(false);

  return (
    <div className="git-master-detail-pane" aria-label="提交历史面板">
      {timelineFilePath && (
        <div className="git-timeline-filter-banner">
          <div className="git-timeline-filter-info">
            <Icon name="clock" size={14} />
            <span className="caption">单文件演进 (--follow)：</span>
            <b className="mono ellipsis" title={timelineFilePath}>
              {timelineFilePath}
            </b>
          </div>
          <button
            type="button"
            className="git-row-icon-btn"
            aria-label="退出单文件历史过滤"
            data-hint="退出单文件过滤，返回完整仓库提交历史"
            onClick={onClearTimelineFilter}
          >
            <Icon name="x" size={12} />
          </button>
        </div>
      )}

      <section className="git-subpanel">
        <div className="git-subpanel-head">
          <button
            type="button"
            className="git-subpanel-toggle"
            aria-expanded={!commitsCollapsed}
            onClick={() => setCommitsCollapsed((v) => !v)}
          >
            <Icon name={commitsCollapsed ? 'chevronRight' : 'chevronDown'} size={14} />
            <span className="git-subpanel-title">{timelineFilePath ? '单文件演进记录' : '提交历史记录'}</span>
            <span className="badge git-group-badge">{commits.length}</span>
          </button>
          {!timelineFilePath && (
            <button
              type="button"
              className="chip"
              aria-pressed={showAllBranches}
              onClick={() => onToggleAllBranches(!showAllBranches)}
            >
              全部分支
            </button>
          )}
        </div>

        {!commitsCollapsed && (
          <div className="git-subpanel-body">
            {!timelineFilePath && (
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
            )}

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
                            <GitRefBadge key={`${dec.kind}:${dec.name}:${idx}`} dec={dec} />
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
        )}
      </section>

      <GitReadOnlyFileList
        title={selectedHash ? `提交 ${selectedHash.slice(0, 7)} 变更文件` : '提交变更文件'}
        files={files}
        selectedPath={selectedPath}
        viewMode={viewMode}
        emptyText="选择上方一条提交查看其变更文件"
        onViewModeChange={onViewModeChange}
        onSelectPath={onSelectPath}
        onCopyPath={onCopyPath}
        onOpenFileHistory={timelineFilePath ? undefined : onOpenFileHistory}
      />
    </div>
  );
}

/* ---------------- Compact Right-Pane Context Headers (Full-Height Diff Below) ---------------- */

export function GitStashDetailCanvas({
  stash,
  preview,
  selectedPath,
  scope = 'worktree',
  compareMode = 'base',
  loading,
  busy,
  diffMode,
  ignoreWhitespace,
  filterFormattingNoise,
  onScopeChange,
  onCompareModeChange,
  onDiffModeChange,
  onIgnoreWhitespaceChange,
  onFilterFormattingNoiseChange,
  onApply,
  onPop,
  onRequestDrop,
}: {
  stash: GitStashEntry | undefined;
  preview: GitStashPreview | null;
  selectedPath?: string | null;
  scope?: 'worktree' | 'index';
  compareMode?: GitStashCompareMode;
  loading: boolean;
  busy: boolean;
  diffMode: DiffLayoutMode;
  ignoreWhitespace: boolean;
  filterFormattingNoise?: boolean;
  onScopeChange?: (next: 'worktree' | 'index') => void;
  onCompareModeChange?: (next: GitStashCompareMode) => void;
  onDiffModeChange: (m: DiffLayoutMode) => void;
  onIgnoreWhitespaceChange: (v: boolean) => void;
  onFilterFormattingNoiseChange?: (v: boolean) => void;
  onApply: () => void;
  onPop: () => void;
  onRequestDrop?: () => void;
}) {
  const [confirmDropOpen, setConfirmDropOpen] = useState(false);

  if (!stash && !loading) {
    return (
      <div className="git-canvas-card">
        <div className="git-canvas-empty">
          <Icon name="archive" size={40} />
          <p>在左侧推入或选择一条 Stash 记录，即可在此全高查看代码差异</p>
        </div>
      </div>
    );
  }
  const hasDualStashScopes = Boolean(selectedPath && preview?.indexPaths?.includes(selectedPath));
  const selectedFileEntry = selectedPath ? preview?.files.find((f) => f.path === selectedPath) : undefined;
  const effectiveSync = preview?.sync ?? stash?.sync;
  const isEntireStashSynced = effectiveSync?.state === 'synced';
  const showConflictNotice = compareMode === 'current' && preview?.fileSyncState === 'conflict';

  const currentEmptyHint = (() => {
    if (compareMode !== 'current') return undefined;
    if (preview?.fileSyncState === 'synced') {
      if (hasDualStashScopes && selectedFileEntry?.syncState && selectedFileEntry.syncState !== 'synced') {
        return scope === 'index'
          ? '该文件的「已暂存」快照已在当前索引生效，请切换到「未暂存」查看剩余改动'
          : '该文件的「未暂存」部分已在当前工作区生效，请切换到「已暂存」查看独立暂存改动';
      }
      return '该文件的暂存改动已在当前工作区生效，无剩余差异';
    }
    if (preview?.diff?.status === 'A') {
      return '待恢复新增空文件（0 B）：当前工作区尚未创建该路径';
    }
    if (preview?.diff?.status === 'D') {
      return '待执行删除空文件（0 B）：当前工作区仍保留该路径';
    }
    return '该路径仍有待恢复的状态变更（无文本行差异）';
  })();

  return (
    <div className="git-inspector-stack">
      {stash && (
        <div className="git-context-banner">
          <div className="git-inspector-title-wrap">
            <span className="badge badge-accent mono">{stash.ref}</span>
            <strong className="git-context-subject ellipsis">{stash.subject}</strong>
            {renderStashSyncPill(effectiveSync)}
            <span className="caption muted">{shortTime(stash.date)}</span>
          </div>
          <div className="git-inspector-actions">
            {onCompareModeChange && (
              <div className="segmented git-stash-compare-toggle" role="group" aria-label="Stash 对比基准">
                <button
                  type="button"
                  aria-pressed={compareMode === 'current'}
                  data-hint="只展示相对于当前工作区尚未生效的差异（自动隐去已一致代码与后续无关提交）"
                  onClick={() => onCompareModeChange('current')}
                >
                  对比当前
                </button>
                <button
                  type="button"
                  aria-pressed={compareMode === 'base'}
                  data-hint="查看推入 Stash 时的原始快照差异 (stash^1 → stash)"
                  onClick={() => onCompareModeChange('base')}
                >
                  原始暂存
                </button>
              </div>
            )}
            {isEntireStashSynced && onRequestDrop && (
              <button
                type="button"
                className="btn btn-xs btn-danger"
                disabled={busy}
                data-hint="此 Stash 全部改动已在当前工作区生效，可安全删除"
                onClick={() => setConfirmDropOpen(true)}
              >
                <Icon name="trash" size={12} />
                丢弃此项
              </button>
            )}
            <button type="button" className="btn btn-xs btn-primary" disabled={busy} onClick={onPop}>
              <Icon name="upload" size={12} />
              弹出恢复 (Pop)
            </button>
            <button type="button" className="btn btn-xs btn-secondary" disabled={busy} onClick={onApply}>
              应用并保留 (Apply)
            </button>
          </div>
        </div>
      )}

      {showConflictNotice && (
        <div className="git-stash-conflict-notice" role="status">
          <Icon name="alert" size={14} />
          <span>
            当前工作区与该 Stash 在同一位置存在不同修改（直接恢复会产生合并冲突）。下方红色为<b>当前工作区</b>，绿色为<b>Stash 暂存写法</b>。
          </span>
        </div>
      )}

      <GitDiffView
        diff={preview?.diff ?? null}
        loading={loading}
        readOnly
        scope={scope === 'index' ? 'staged' : 'unstaged'}
        hasBothScopes={hasDualStashScopes}
        titleBadge={
          stash
            ? compareMode === 'current'
              ? `${stash.ref} · 对比当前`
              : `${stash.ref} · 原始暂存`
            : 'Stash 预览'
        }
        identicalTextHint={currentEmptyHint}
        identicalTone={
          compareMode === 'current'
            ? preview?.fileSyncState === 'synced' && (!hasDualStashScopes || selectedFileEntry?.syncState === 'synced')
              ? 'synced'
              : 'pending'
            : undefined
        }
        identicalAction={
          compareMode === 'current' && onCompareModeChange ? (
            <button
              type="button"
              className="btn btn-xs btn-secondary"
              onClick={() => onCompareModeChange('base')}
            >
              查看原始暂存改动
            </button>
          ) : undefined
        }
        mode={diffMode}
        ignoreWhitespace={ignoreWhitespace}
        filterFormattingNoise={filterFormattingNoise}
        onScopeChange={onScopeChange ? (next) => onScopeChange(next === 'staged' ? 'index' : 'worktree') : undefined}
        onModeChange={onDiffModeChange}
        onIgnoreWhitespaceChange={onIgnoreWhitespaceChange}
        onFilterFormattingNoiseChange={onFilterFormattingNoiseChange}
      />

      {confirmDropOpen && stash && onRequestDrop && (
        <Dialog
          title={`丢弃 ${stash.ref}？`}
          description={`经比对，"${stash.subject}" 的全部改动均已在当前工作区生效，清理后不会影响现有代码（删除后无法恢复该 Stash 记录）。`}
          onClose={() => setConfirmDropOpen(false)}
          footer={
            <>
              <button type="button" className="btn btn-sm btn-ghost" data-close onClick={() => setConfirmDropOpen(false)}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={() => {
                  setConfirmDropOpen(false);
                  onRequestDrop();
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

export function GitCommitDetailCanvas({
  detail,
  diff,
  loading,
  timelineFilePath,
  diffMode,
  ignoreWhitespace,
  filterFormattingNoise,
  onDiffModeChange,
  onIgnoreWhitespaceChange,
  onFilterFormattingNoiseChange,
  onOpenFileHistory,
}: {
  detail: GitCommitDetail | null;
  diff: GitFileDiff | null;
  loading: boolean;
  timelineFilePath?: string | null;
  diffMode: DiffLayoutMode;
  ignoreWhitespace: boolean;
  filterFormattingNoise?: boolean;
  onDiffModeChange: (m: DiffLayoutMode) => void;
  onIgnoreWhitespaceChange: (v: boolean) => void;
  onFilterFormattingNoiseChange?: (v: boolean) => void;
  onOpenFileHistory?: (path: string) => void;
}) {
  const [bodyExpanded, setBodyExpanded] = useState(false);
  const c = detail?.commit;

  if (!c && !loading) {
    return (
      <div className="git-canvas-card">
        <div className="git-canvas-empty">
          <Icon name="gitCommit" size={40} />
          <p>从左侧选择一条提交记录查看变更差异</p>
        </div>
      </div>
    );
  }

  return (
    <div className="git-inspector-stack">
      {c && (
        <div className="git-context-banner git-commit-banner">
          <div className="git-commit-banner-main">
            <div className="git-inspector-title-wrap">
              <span className="badge badge-outline mono" data-selectable>
                {c.shortHash}
              </span>
              {c.isMerge && <span className="badge badge-accent">Merge</span>}
              {timelineFilePath && <span className="badge badge-accent">单文件演进 (--follow)</span>}
              <strong className="git-context-subject" data-selectable>
                {c.subject}
              </strong>
            </div>
            <div className="git-commit-detail-meta caption muted">
              <span>
                <b>{c.author}</b>
              </span>
              <span>· {shortTime(c.date)}</span>
              {c.refs.map((dec, idx) => (
                <GitRefBadge key={`${dec.kind}:${dec.name}:${idx}`} dec={dec} />
              ))}
              {c.body && (
                <button
                  type="button"
                  className="btn btn-xs btn-ghost"
                  onClick={() => setBodyExpanded((v) => !v)}
                >
                  {bodyExpanded ? '收起详细说明' : '展开详细说明'}
                </button>
              )}
            </div>
          </div>
          {bodyExpanded && c.body && (
            <pre className="git-commit-body-box" data-selectable>
              {c.body}
            </pre>
          )}
        </div>
      )}

      <GitDiffView
        diff={diff}
        loading={loading}
        readOnly
        titleBadge={c ? (timelineFilePath ? `演进快照 ${c.shortHash}` : `提交 ${c.shortHash}`) : '提交详情'}
        mode={diffMode}
        ignoreWhitespace={ignoreWhitespace}
        filterFormattingNoise={filterFormattingNoise}
        onModeChange={onDiffModeChange}
        onIgnoreWhitespaceChange={onIgnoreWhitespaceChange}
        onFilterFormattingNoiseChange={onFilterFormattingNoiseChange}
        onOpenFileHistory={timelineFilePath ? undefined : onOpenFileHistory}
      />
    </div>
  );
}
