import { useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { GitChangeEntry, GitChanges, GitConflictEntry, GitFileStatus, GitStatus } from '../../contracts/git';
import { Icon } from '../components/icon';

export type ChangeSection = 'conflicted' | 'staged' | 'unstaged';
export type SelectedGitFile = { section: ChangeSection; path: string };
export type ChangeViewMode = 'list' | 'tree';

export type ChangeTreeDir<T extends { path: string }> = {
  kind: 'dir';
  path: string;
  label: string;
  children: ChangeTreeNode<T>[];
};
export type ChangeTreeFile<T extends { path: string }> = {
  kind: 'file';
  name: string;
  entry: T;
};
export type ChangeTreeNode<T extends { path: string }> = ChangeTreeDir<T> | ChangeTreeFile<T>;

interface RawDir<T extends { path: string }> {
  name: string;
  path: string;
  dirs: Map<string, RawDir<T>>;
  files: ChangeTreeFile<T>[];
}

/** GIT-R15: builds a VS Code style compact folder tree where single-child directory chains collapse into `a/b/c`. */
export function buildCompactChangeTree<T extends { path: string }>(entries: readonly T[]): ChangeTreeNode<T>[] {
  const root: RawDir<T> = { name: '', path: '', dirs: new Map(), files: [] };

  for (const entry of entries) {
    const parts = entry.path.split('/').filter(Boolean);
    const fileName = parts.pop() ?? entry.path;
    let cur = root;
    let prefix = '';
    for (const seg of parts) {
      prefix = prefix ? `${prefix}/${seg}` : seg;
      let next = cur.dirs.get(seg);
      if (!next) {
        next = { name: seg, path: prefix, dirs: new Map(), files: [] };
        cur.dirs.set(seg, next);
      }
      cur = next;
    }
    cur.files.push({ kind: 'file', name: fileName, entry });
  }

  function compact(dir: RawDir<T>): ChangeTreeNode<T>[] {
    const subDirs = [...dir.dirs.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((sub): ChangeTreeDir<T> => {
        let cur = sub;
        let label = sub.name;
        while (cur.files.length === 0 && cur.dirs.size === 1) {
          const only = [...cur.dirs.values()][0]!;
          label = `${label}/${only.name}`;
          cur = only;
        }
        return {
          kind: 'dir',
          path: cur.path,
          label,
          children: compact(cur),
        };
      });
    const files = [...dir.files].sort((a, b) => a.name.localeCompare(b.name));
    return [...subDirs, ...files];
  }

  return compact(root);
}

function collectDirPaths<T extends { path: string }>(node: ChangeTreeDir<T>): string[] {
  const out: string[] = [];
  for (const child of node.children) {
    if (child.kind === 'file') out.push(child.entry.path);
    else out.push(...collectDirPaths(child));
  }
  return out;
}

function splitFileName(relPath: string): { name: string; dir: string } {
  const idx = relPath.lastIndexOf('/');
  return idx < 0 ? { name: relPath, dir: '' } : { name: relPath.slice(idx + 1), dir: relPath.slice(0, idx) };
}

const STATUS_LABELS: Record<GitFileStatus, string> = {
  M: '已修改 (Modified)',
  A: '已新增 (Added)',
  D: '已删除 (Deleted)',
  R: '已重命名 (Renamed)',
  C: '已复制 (Copied)',
  U: '未跟踪 / 未合并',
};

const CONFLICT_LABELS: Record<GitConflictEntry['code'], string> = {
  UU: '双方均已修改 (Both Modified)',
  AA: '双方均已新增 (Both Added)',
  DD: '双方均已删除 (Both Deleted)',
  AU: '当前新增 · 传入修改',
  UA: '传入新增 · 当前修改',
  UD: '当前修改 · 传入删除',
  DU: '当前删除 · 传入修改',
};

const clampDepth = (d: number) => Math.min(7, Math.max(0, d));

export interface GitChangesSidebarProps {
  status: Extract<GitStatus, { state: 'ready' }>;
  changes: GitChanges | undefined;
  viewMode: ChangeViewMode;
  filter: string;
  commitMessage: string;
  amend: boolean;
  busy: boolean;
  selectedFile?: SelectedGitFile | null;
  onFilterChange: (value: string) => void;
  onViewModeChange: (mode: ChangeViewMode) => void;
  onCommitMessageChange: (value: string) => void;
  onToggleAmend: (next: boolean) => void;
  onCommit: () => void;
  onCommitAndPush: () => void;
  onSelectFile: (selection: SelectedGitFile) => void;
  onStagePaths: (paths: string[]) => void;
  onStageAll: () => void;
  onUnstagePaths: (paths: string[]) => void;
  onUnstageAll: () => void;
  onRequestDiscardPaths: (paths: string[], hasUntracked: boolean) => void;
  onRequestDiscardAll: () => void;
  onCopyPath: (path: string) => void;
  onOpenFileHistory?: (path: string) => void;
  onContinueOperation: () => void;
  onSkipOperation: () => void;
  onAbortOperation: () => void;
}

export function GitChangesSidebar(props: GitChangesSidebarProps) {
  const {
    status,
    changes,
    viewMode,
    filter,
    commitMessage,
    amend,
    busy,
    selectedFile,
    onFilterChange,
    onViewModeChange,
    onCommitMessageChange,
    onToggleAmend,
    onCommit,
    onCommitAndPush,
    onSelectFile,
    onStagePaths,
    onStageAll,
    onUnstagePaths,
    onUnstageAll,
    onRequestDiscardPaths,
    onRequestDiscardAll,
    onCopyPath,
    onOpenFileHistory,
    onContinueOperation,
    onSkipOperation,
    onAbortOperation,
  } = props;

  const [collapsedSections, setCollapsedSections] = useState<Record<ChangeSection, boolean>>({
    conflicted: false,
    staged: false,
    unstaged: false,
  });
  const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>({});

  const needle = filter.trim().toLowerCase();
  const conflicted = (changes?.conflicted ?? []).filter((c) => !needle || c.path.toLowerCase().includes(needle));
  const staged = (changes?.staged ?? []).filter(
    (c) => !needle || c.path.toLowerCase().includes(needle) || (c.oldPath?.toLowerCase().includes(needle) ?? false),
  );
  const unstaged = (changes?.unstaged ?? []).filter((c) => !needle || c.path.toLowerCase().includes(needle));

  const firstLineLen = (commitMessage.split('\n')[0] ?? '').length;
  const hasConflicts = (changes?.conflicted.length ?? status.conflicted.length) > 0;
  const canCommit = !busy && !hasConflicts && commitMessage.trim().length > 0;
  const canCommitAndPush = canCommit && status.branch !== null && status.inProgress === 'none';

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canCommit) {
      e.preventDefault();
      onCommit();
    }
  };

  const toggleSection = (sec: ChangeSection) =>
    setCollapsedSections((prev) => ({ ...prev, [sec]: !prev[sec] }));

  const toggleDir = (key: string) =>
    setCollapsedDirs((prev) => ({ ...prev, [key]: !prev[key] }));

  const renderConflictRow = (entry: GitConflictEntry, displayName: string, dirHint: string, depth: number) => {
    const isSelected = selectedFile?.section === 'conflicted' && selectedFile.path === entry.path;
    return (
      <div
        key={`conflicted:${entry.path}`}
        className={`git-change-row${isSelected ? ' is-selected' : ''}`}
        data-depth={clampDepth(depth)}
      >
        <button
          type="button"
          className="git-change-select"
          aria-current={isSelected ? 'true' : undefined}
          title={`${entry.path} · ${CONFLICT_LABELS[entry.code]}`}
          onClick={() => onSelectFile({ section: 'conflicted', path: entry.path })}
        >
          <span className="git-change-name">{displayName}</span>
          {dirHint && <span className="git-change-dir">{dirHint}</span>}
        </button>
        <div className="git-change-actions">
          <button
            type="button"
            className="git-row-icon-btn"
            aria-label={`复制路径 ${entry.path}`}
            title="复制相对路径"
            onClick={() => onCopyPath(entry.path)}
          >
            <Icon name="copy" size={12} />
          </button>
          <button
            type="button"
            className="git-row-icon-btn"
            aria-label={`标记已解决并暂存 ${entry.path}`}
            title="将当前工作区内容标为已解决并暂存"
            disabled={busy}
            onClick={() => onStagePaths([entry.path])}
          >
            <Icon name="plus" size={12} />
          </button>
        </div>
        <span
          className="git-status-badge status-conflict"
          title={`${CONFLICT_LABELS[entry.code]} (${entry.code})`}
          aria-label={`冲突状态 ${entry.code}`}
        >
          U
        </span>
      </div>
    );
  };

  const renderChangeRow = (
    section: 'staged' | 'unstaged',
    entry: GitChangeEntry,
    displayName: string,
    dirHint: string,
    depth: number,
  ) => {
    const isSelected = selectedFile?.section === section && selectedFile.path === entry.path;
    const statusDesc = entry.oldPath
      ? `${STATUS_LABELS[entry.status]}（自 ${entry.oldPath}${entry.score !== null ? ` · ${entry.score}%` : ''}）`
      : STATUS_LABELS[entry.status];
    return (
      <div
        key={`${section}:${entry.path}`}
        className={`git-change-row${isSelected ? ' is-selected' : ''}`}
        data-depth={clampDepth(depth)}
      >
        <button
          type="button"
          className="git-change-select"
          aria-current={isSelected ? 'true' : undefined}
          title={`${entry.path} · ${statusDesc}`}
          onClick={() => onSelectFile({ section, path: entry.path })}
        >
          <span className={`git-change-name${entry.status === 'D' ? ' is-deleted' : ''}`}>{displayName}</span>
          {entry.oldPath && <span className="git-change-dir">← {splitFileName(entry.oldPath).name}</span>}
          {!entry.oldPath && dirHint && <span className="git-change-dir">{dirHint}</span>}
        </button>
        <div className="git-change-actions">
          {onOpenFileHistory && !entry.untracked && (
            <button
              type="button"
              className="git-row-icon-btn"
              aria-label={`查看文件历史 ${entry.path}`}
              title="查看单文件提交历史"
              onClick={() => onOpenFileHistory(entry.path)}
            >
              <Icon name="clock" size={12} />
            </button>
          )}
          <button
            type="button"
            className="git-row-icon-btn"
            aria-label={`复制路径 ${entry.path}`}
            title="复制相对路径"
            onClick={() => onCopyPath(entry.path)}
          >
            <Icon name="copy" size={12} />
          </button>
          {section === 'unstaged' && (
            <button
              type="button"
              className="git-row-icon-btn"
              aria-label={`放弃更改 ${entry.path}`}
              title={entry.untracked ? '删除未跟踪文件' : '放弃工作区更改'}
              disabled={busy}
              onClick={() => onRequestDiscardPaths([entry.path], entry.untracked)}
            >
              <Icon name="undo" size={12} />
            </button>
          )}
          {section === 'unstaged' ? (
            <button
              type="button"
              className="git-row-icon-btn"
              aria-label={`暂存 ${entry.path}`}
              title="暂存更改"
              disabled={busy}
              onClick={() => onStagePaths([entry.path])}
            >
              <Icon name="plus" size={12} />
            </button>
          ) : (
            <button
              type="button"
              className="git-row-icon-btn"
              aria-label={`取消暂存 ${entry.path}`}
              title="取消暂存"
              disabled={busy}
              onClick={() => onUnstagePaths([entry.path])}
            >
              <Icon name="minus" size={12} />
            </button>
          )}
        </div>
        <span
          className={`git-status-badge status-${entry.status.toLowerCase()}`}
          title={statusDesc}
          aria-label={`状态 ${entry.status}`}
        >
          {entry.status}
        </span>
      </div>
    );
  };

  function renderTreeNodes<T extends { path: string }>(
    section: ChangeSection,
    nodes: ChangeTreeNode<T>[],
    depth: number,
    renderLeaf: (entry: T, name: string, depth: number) => React.ReactNode,
  ): React.ReactNode {
    return nodes.map((node) => {
      if (node.kind === 'file') {
        return renderLeaf(node.entry, node.name, depth);
      }
      const dirKey = `${section}:${node.path}`;
      const isClosed = Boolean(collapsedDirs[dirKey]);
      const dirPaths = collectDirPaths(node);
      return (
        <div key={dirKey} className="git-tree-dir-block">
          <div className="git-tree-dir-row" data-depth={clampDepth(depth)}>
            <button
              type="button"
              className="git-tree-dir-toggle"
              aria-expanded={!isClosed}
              onClick={() => toggleDir(dirKey)}
            >
              <Icon name={isClosed ? 'chevronRight' : 'chevronDown'} size={12} />
              <Icon name="folder" size={12} />
              <span className="git-tree-dir-label">{node.label}</span>
            </button>
            <div className="git-change-actions">
              {section === 'unstaged' && (
                <button
                  type="button"
                  className="git-row-icon-btn"
                  aria-label={`暂存目录 ${node.label}`}
                  title="暂存此目录下全部文件"
                  disabled={busy}
                  onClick={() => onStagePaths(dirPaths)}
                >
                  <Icon name="plus" size={12} />
                </button>
              )}
              {section === 'staged' && (
                <button
                  type="button"
                  className="git-row-icon-btn"
                  aria-label={`取消暂存目录 ${node.label}`}
                  title="取消暂存此目录下全部文件"
                  disabled={busy}
                  onClick={() => onUnstagePaths(dirPaths)}
                >
                  <Icon name="minus" size={12} />
                </button>
              )}
            </div>
            <span className="git-dir-count">{dirPaths.length}</span>
          </div>
          {!isClosed && renderTreeNodes(section, node.children, depth + 1, renderLeaf)}
        </div>
      );
    });
  }

  return (
    <section className="git-scm-card" aria-label="源代码管理">
      <div className="git-commit-box">
        <div className="git-commit-input-wrap">
          <textarea
            className="textarea git-commit-textarea"
            rows={3}
            placeholder={
              status.inProgress === 'merge'
                ? '输入合并提交说明（⌘Enter 提交合并）'
                : '输入提交说明（⌘Enter / Ctrl+Enter 提交）'
            }
            aria-label="提交说明"
            value={commitMessage}
            onChange={(e) => onCommitMessageChange(e.target.value)}
            onKeyDown={onKeyDown}
          />
          <div className="git-commit-meta-row">
            <label className="checkbox-label git-amend-toggle">
              <input
                type="checkbox"
                checked={amend}
                disabled={busy || status.head === null || status.inProgress !== 'none'}
                onChange={(e) => onToggleAmend(e.target.checked)}
              />
              <span>修正上次提交 (Amend)</span>
            </label>
            <span className={`git-char-count${firstLineLen > 72 ? ' is-over' : firstLineLen > 50 ? ' is-warn' : ''}`}>
              首行 {firstLineLen} 字
            </span>
          </div>
        </div>

        {status.inProgress !== 'none' && (
          <div className="git-inprogress-bar" role="status">
            <div className="git-inprogress-title">
              <Icon name="alert" size={14} />
              <span>
                {status.inProgress === 'merge' ? '合并' : status.inProgress} 进行中
                {hasConflicts ? ` · 剩余 ${changes?.conflicted.length ?? status.conflicted.length} 个冲突` : ' · 冲突已全部解决'}
              </span>
            </div>
            <div className="git-inprogress-actions">
              <button
                type="button"
                className="btn btn-xs btn-primary"
                disabled={busy || hasConflicts}
                onClick={onContinueOperation}
              >
                继续完成
              </button>
              {status.inProgress !== 'merge' && (
                <button type="button" className="btn btn-xs btn-secondary" disabled={busy} onClick={onSkipOperation}>
                  跳过此提交
                </button>
              )}
              <button type="button" className="btn btn-xs btn-ghost" disabled={busy} onClick={onAbortOperation}>
                中止
              </button>
            </div>
          </div>
        )}

        <div className="git-commit-actions">
          <button
            type="button"
            className="btn btn-sm btn-primary git-commit-primary"
            disabled={!canCommit}
            title={hasConflicts ? '请先解决合并冲突' : !commitMessage.trim() ? '请先输入提交说明' : undefined}
            onClick={onCommit}
          >
            <Icon name="check" size={14} />
            {amend ? '修正提交' : status.inProgress === 'merge' ? '完成合并提交' : '提交'}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-secondary"
            disabled={!canCommitAndPush}
            title={!status.branch ? '分离头指针下无法直接推送' : status.inProgress !== 'none' ? '请先完成当前操作' : undefined}
            onClick={onCommitAndPush}
          >
            <Icon name="upload" size={14} />
            提交并推送
          </button>
        </div>
      </div>

      <div className="git-changes-toolbar">
        <label className="search git-changes-search">
          <Icon name="search" size={14} />
          <input
            className="input"
            placeholder="过滤变更文件…"
            aria-label="过滤变更文件"
            value={filter}
            onChange={(e) => onFilterChange(e.target.value)}
          />
        </label>
        <div className="segmented git-view-toggle" role="group" aria-label="变更展示模式">
          <button
            type="button"
            aria-label="列表视图"
            title="列表视图 (List)"
            aria-pressed={viewMode === 'list'}
            onClick={() => onViewModeChange('list')}
          >
            <Icon name="menu" size={14} />
          </button>
          <button
            type="button"
            aria-label="目录树视图"
            title="紧凑目录树视图 (Tree)"
            aria-pressed={viewMode === 'tree'}
            onClick={() => onViewModeChange('tree')}
          >
            <Icon name="folderTree" size={14} />
          </button>
        </div>
      </div>

      <div className="git-changes-groups">
        {conflicted.length > 0 && (
          <div className="git-change-group">
            <div className="git-group-header">
              <button
                type="button"
                className="git-group-toggle"
                aria-expanded={!collapsedSections.conflicted}
                onClick={() => toggleSection('conflicted')}
              >
                <Icon name={collapsedSections.conflicted ? 'chevronRight' : 'chevronDown'} size={14} />
                <span className="git-group-title">合并冲突</span>
              </button>
              <span className="badge badge-warning git-group-badge">{conflicted.length}</span>
            </div>
            {!collapsedSections.conflicted && (
              <div className="git-group-list">
                {viewMode === 'list'
                  ? conflicted.map((c) => {
                      const { name, dir } = splitFileName(c.path);
                      return renderConflictRow(c, name, dir, 0);
                    })
                  : renderTreeNodes('conflicted', buildCompactChangeTree(conflicted), 0, (c, name, depth) =>
                      renderConflictRow(c, name, '', depth),
                    )}
              </div>
            )}
          </div>
        )}

        {(staged.length > 0 || (changes?.staged.length ?? 0) > 0) && (
          <div className="git-change-group">
            <div className="git-group-header">
              <button
                type="button"
                className="git-group-toggle"
                aria-expanded={!collapsedSections.staged}
                onClick={() => toggleSection('staged')}
              >
                <Icon name={collapsedSections.staged ? 'chevronRight' : 'chevronDown'} size={14} />
                <span className="git-group-title">暂存的更改</span>
              </button>
              <div className="git-group-actions">
                <button
                  type="button"
                  className="git-row-icon-btn"
                  aria-label="全部取消暂存"
                  title="全部取消暂存"
                  disabled={busy}
                  onClick={onUnstageAll}
                >
                  <Icon name="minus" size={12} />
                </button>
              </div>
              <span className="badge git-group-badge">{staged.length}</span>
            </div>
            {!collapsedSections.staged && (
              <div className="git-group-list">
                {viewMode === 'list'
                  ? staged.map((c) => {
                      const { name, dir } = splitFileName(c.path);
                      return renderChangeRow('staged', c, name, dir, 0);
                    })
                  : renderTreeNodes('staged', buildCompactChangeTree(staged), 0, (c, name, depth) =>
                      renderChangeRow('staged', c, name, '', depth),
                    )}
              </div>
            )}
          </div>
        )}

        <div className="git-change-group">
          <div className="git-group-header">
            <button
              type="button"
              className="git-group-toggle"
              aria-expanded={!collapsedSections.unstaged}
              onClick={() => toggleSection('unstaged')}
            >
              <Icon name={collapsedSections.unstaged ? 'chevronRight' : 'chevronDown'} size={14} />
              <span className="git-group-title">更改</span>
            </button>
            {unstaged.length > 0 && (
              <div className="git-group-actions">
                <button
                  type="button"
                  className="git-row-icon-btn"
                  aria-label="放弃全部更改"
                  title="放弃全部工作区更改"
                  disabled={busy}
                  onClick={onRequestDiscardAll}
                >
                  <Icon name="undo" size={12} />
                </button>
                <button
                  type="button"
                  className="git-row-icon-btn"
                  aria-label="全部暂存"
                  title="全部暂存"
                  disabled={busy}
                  onClick={onStageAll}
                >
                  <Icon name="plus" size={12} />
                </button>
              </div>
            )}
            <span className="badge git-group-badge">{unstaged.length}</span>
          </div>
          {!collapsedSections.unstaged && (
            <div className="git-group-list">
              {unstaged.length === 0 ? (
                <p className="git-clean-hint caption muted">
                  {needle
                    ? '没有匹配过滤条件的更改'
                    : conflicted.length === 0 && staged.length === 0
                      ? '工作区干净，没有未提交更改'
                      : '没有未暂存的工作区更改'}
                </p>
              ) : viewMode === 'list' ? (
                unstaged.map((c) => {
                  const { name, dir } = splitFileName(c.path);
                  return renderChangeRow('unstaged', c, name, dir, 0);
                })
              ) : (
                renderTreeNodes('unstaged', buildCompactChangeTree(unstaged), 0, (c, name, depth) =>
                  renderChangeRow('unstaged', c, name, '', depth),
                )
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
