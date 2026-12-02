import { useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import type {
  GitChangeEntry,
  GitChanges,
  GitCommitFileEntry,
  GitConflictEntry,
  GitFileStatus,
  GitStatus,
} from '../../contracts/git';
import { Icon } from '../components/icon';
import type { IconName } from '../components/icon';

export type GitWorkbenchTab = 'changes' | 'stashes' | 'commits' | 'cherry-pick' | 'output';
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

export function splitFileName(relPath: string): { name: string; dir: string } {
  const idx = relPath.lastIndexOf('/');
  return idx < 0 ? { name: relPath, dir: '' } : { name: relPath.slice(idx + 1), dir: relPath.slice(0, idx) };
}

export const STATUS_LABELS: Record<GitFileStatus, string> = {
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
  AU: '当前分支新增',
  UA: '传入分支新增',
  UD: '当前修改 · 传入删除',
  DU: '当前删除 · 传入修改',
};

export function describeConflictEntryLabel(
  entry: Pick<GitConflictEntry, 'code' | 'baseMode' | 'oursMode' | 'theirsMode'>,
): string {
  const hasBase = entry.baseMode !== '000000';
  const hasOurs = entry.oursMode !== '000000';
  const hasTheirs = entry.theirsMode !== '000000';
  if (entry.code === 'AU' || (!hasBase && hasOurs && !hasTheirs)) {
    return hasTheirs ? '当前分支新增 · 双方路径冲突 (AU)' : '当前分支新增 · 传入无此路径 (AU)';
  }
  if (entry.code === 'UA' || (!hasBase && !hasOurs && hasTheirs)) {
    return hasOurs ? '传入分支新增 · 双方路径冲突 (UA)' : '传入分支新增 · 当前无此路径 (UA)';
  }
  if (entry.code === 'UD' || (hasBase && hasOurs && !hasTheirs)) {
    return '当前修改 · 传入删除 (UD)';
  }
  if (entry.code === 'DU' || (hasBase && !hasOurs && hasTheirs)) {
    return '当前删除 · 传入修改 (DU)';
  }
  return `${CONFLICT_LABELS[entry.code]} (${entry.code})`;
}

const clampDepth = (d: number) => Math.min(7, Math.max(0, d));

/* ---------------- Top 5 Peer Icon Tab Bar (GIT-R34) ---------------- */

export interface GitViewTabBarProps {
  activeTab: GitWorkbenchTab;
  changeCount: number;
  hasConflicts: boolean;
  stashCount: number;
  commitCount: number;
  timelinePath?: string | null;
  hasOutput: boolean;
  onSelectTab: (tab: GitWorkbenchTab) => void;
}

export function GitViewTabBar({
  activeTab,
  changeCount,
  hasConflicts,
  stashCount,
  commitCount,
  timelinePath,
  hasOutput,
  onSelectTab,
}: GitViewTabBarProps) {
  const items: {
    id: GitWorkbenchTab;
    icon: IconName;
    label: string;
    hint: string;
    badge?: number;
    badgeWarn?: boolean;
    dot?: boolean;
  }[] = [
    {
      id: 'changes',
      icon: 'listChecks',
      label: '文件变动',
      hint: hasConflicts ? `文件变动与提交（存在待解决冲突 · 共 ${changeCount} 项）` : `文件变动与提交 (${changeCount})`,
      ...(changeCount > 0 ? { badge: changeCount, badgeWarn: hasConflicts } : {}),
    },
    {
      id: 'stashes',
      icon: 'archive',
      label: 'Stashes 暂存堆栈',
      hint: `Stashes 暂存堆栈 (${stashCount})`,
      ...(stashCount > 0 ? { badge: stashCount } : {}),
    },
    {
      id: 'commits',
      icon: 'gitCommit',
      label: '提交历史',
      hint: timelinePath ? `单文件演进历史：${timelinePath}` : `提交历史记录 (${commitCount})`,
      dot: Boolean(timelinePath),
    },
    {
      id: 'cherry-pick',
      icon: 'swap',
      label: '摘取提交',
      hint: '从其他分支摘取提交 (Cherry-pick)',
    },
    {
      id: 'output',
      icon: 'terminal',
      label: 'Git 命令日志',
      hint: '最近一次 Git 命令输出日志',
      dot: hasOutput,
    },
  ];

  return (
    <div className="git-view-tabbar" role="tablist" aria-label="Git 视图切换">
      {items.map((item) => {
        const selected = activeTab === item.id;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            className={`git-view-tab${selected ? ' is-active' : ''}`}
            aria-selected={selected}
            aria-label={item.label}
            data-hint={item.hint}
            onClick={() => onSelectTab(item.id)}
          >
            <Icon name={item.icon} size={16} />
            {item.badge !== undefined && (
              <span className={`git-view-tab-badge${item.badgeWarn ? ' is-warn' : ''}`}>{item.badge}</span>
            )}
            {item.badge === undefined && item.dot && <span className="git-view-tab-dot" />}
          </button>
        );
      })}
    </div>
  );
}

/* ---------------- Reusable Master-Detail File List (Stashes / Commits / Cherry-Pick) ---------------- */

export interface GitReadOnlyFileListProps {
  title: string;
  files: GitCommitFileEntry[];
  selectedPath: string | null;
  viewMode: ChangeViewMode;
  headerActions?: ReactNode;
  emptyText?: string;
  onViewModeChange: (mode: ChangeViewMode) => void;
  onSelectPath: (path: string) => void;
  onCopyPath: (path: string) => void;
  onOpenFileHistory?: (path: string) => void;
}

export function GitReadOnlyFileList({
  title,
  files,
  selectedPath,
  viewMode,
  headerActions,
  emptyText = '暂无变更文件',
  onViewModeChange,
  onSelectPath,
  onCopyPath,
  onOpenFileHistory,
}: GitReadOnlyFileListProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>({});

  const toggleDir = (key: string) => setCollapsedDirs((prev) => ({ ...prev, [key]: !prev[key] }));

  const renderRow = (entry: GitCommitFileEntry, displayName: string, dirHint: string, depth: number) => {
    const isSelected = selectedPath === entry.path;
    const isSynced = entry.syncState === 'synced';
    const isConflict = entry.syncState === 'conflict';
    const statusDesc = entry.oldPath
      ? `${STATUS_LABELS[entry.status]}（自 ${entry.oldPath}）`
      : STATUS_LABELS[entry.status];
    return (
      <div
        key={entry.path}
        className={`git-change-row${isSelected ? ' is-selected' : ''}${isSynced ? ' is-stash-synced' : ''}`}
        data-depth={clampDepth(depth)}
      >
        <button
          type="button"
          className="git-change-select"
          aria-current={isSelected ? 'true' : undefined}
          title={`${entry.path} · ${statusDesc}`}
          onClick={() => onSelectPath(entry.path)}
        >
          <span className={`git-change-name${entry.status === 'D' ? ' is-deleted' : ''}`}>{displayName}</span>
          {isSynced && (
            <span
              className="git-stash-file-pill is-synced"
              data-hint="该文件的暂存改动已在当前工作区生效，无剩余差异"
            >
              已一致
            </span>
          )}
          {isConflict && (
            <span
              className="git-stash-file-pill is-conflict"
              data-hint="该文件在同一位置与当前工作区的修改不同，直接恢复会产生合并冲突"
            >
              冲突差异
            </span>
          )}
          {entry.oldPath && <span className="git-change-dir">← {splitFileName(entry.oldPath).name}</span>}
          {!entry.oldPath && dirHint && <span className="git-change-dir">{dirHint}</span>}
        </button>
        <div className="git-change-actions">
          {onOpenFileHistory && entry.status !== 'U' && (
            <button
              type="button"
              className="git-row-icon-btn"
              aria-label={`查看文件历史 ${entry.path}`}
              data-hint="查看单文件演进历史 (git log --follow)"
              onClick={() => onOpenFileHistory(entry.path)}
            >
              <Icon name="clock" size={12} />
            </button>
          )}
          <button
            type="button"
            className="git-row-icon-btn"
            aria-label={`复制路径 ${entry.path}`}
            data-hint="复制文件相对路径"
            onClick={() => onCopyPath(entry.path)}
          >
            <Icon name="copy" size={12} />
          </button>
        </div>
        <span
          className={`git-status-badge status-${entry.status.toLowerCase()}`}
          data-hint={statusDesc}
          aria-label={`状态 ${entry.status}`}
        >
          {entry.status}
        </span>
      </div>
    );
  };

  function renderTree(nodes: ChangeTreeNode<GitCommitFileEntry>[], depth: number): ReactNode {
    return nodes.map((node) => {
      if (node.kind === 'file') {
        return renderRow(node.entry, node.name, '', depth);
      }
      const isClosed = Boolean(collapsedDirs[node.path]);
      const count = collectDirPaths(node).length;
      return (
        <div key={node.path} className="git-tree-dir-block">
          <div className="git-tree-dir-row" data-depth={clampDepth(depth)}>
            <button
              type="button"
              className="git-tree-dir-toggle"
              aria-expanded={!isClosed}
              onClick={() => toggleDir(node.path)}
            >
              <Icon name={isClosed ? 'chevronRight' : 'chevronDown'} size={12} />
              <Icon name="folder" size={12} />
              <span className="git-tree-dir-label">{node.label}</span>
            </button>
            <span className="git-dir-count">{count}</span>
          </div>
          {!isClosed && renderTree(node.children, depth + 1)}
        </div>
      );
    });
  }

  return (
    <section className="git-subpanel">
      <div className="git-subpanel-head">
        <button
          type="button"
          className="git-subpanel-toggle"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((v) => !v)}
        >
          <Icon name={collapsed ? 'chevronRight' : 'chevronDown'} size={14} />
          <span className="git-subpanel-title">{title}</span>
          <span className="badge git-group-badge">{files.length}</span>
        </button>
        <div className="git-subpanel-head-right">
          {headerActions}
          <div className="segmented git-view-toggle" role="group" aria-label="文件展示模式">
            <button
              type="button"
              aria-label="列表视图"
              data-hint="列表视图 (List)"
              aria-pressed={viewMode === 'list'}
              onClick={() => onViewModeChange('list')}
            >
              <Icon name="menu" size={14} />
            </button>
            <button
              type="button"
              aria-label="目录树视图"
              data-hint="紧凑目录树视图 (Tree)"
              aria-pressed={viewMode === 'tree'}
              onClick={() => onViewModeChange('tree')}
            >
              <Icon name="folderTree" size={14} />
            </button>
          </div>
        </div>
      </div>
      {!collapsed && (
        <div className="git-subpanel-body">
          {files.length === 0 ? (
            <p className="caption muted git-clean-hint">{emptyText}</p>
          ) : (
            <div className="git-group-list">
              {viewMode === 'list'
                ? files.map((f) => {
                    const { name, dir } = splitFileName(f.path);
                    return renderRow(f, name, dir, 0);
                  })
                : renderTree(buildCompactChangeTree(files), 0)}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/* ---------------- Source Control Changes Pane (GIT-R15..R20, R35, R36) ---------------- */

type ChangeSubGroup = 'conflicted' | 'blockedIgnored' | 'staged' | 'unstaged' | 'ignored';

export interface GitChangesSidebarProps {
  status: Extract<GitStatus, { state: 'ready' }>;
  changes: GitChanges | undefined;
  viewMode: ChangeViewMode;
  filter: string;
  commitMessage: string;
  amend: boolean;
  busy: boolean;
  generatingCommitMessage?: boolean;
  canRestoreCommitDraft?: boolean;
  selectedFile?: SelectedGitFile | null;
  locallyIgnoredPaths?: ReadonlySet<string>;
  blockedIgnoredPaths?: ReadonlySet<string>;
  formattingOnlyPaths?: ReadonlySet<string>;
  onFilterChange: (value: string) => void;
  onViewModeChange: (mode: ChangeViewMode) => void;
  onCommitMessageChange: (value: string) => void;
  onToggleAmend: (next: boolean) => void;
  onCommit: () => void;
  onCommitAndPush: () => void;
  onGenerateCommitMessage?: () => void;
  onCancelCommitMessage?: () => void;
  onRestoreCommitDraft?: () => void;
  onSelectFile: (selection: SelectedGitFile) => void;
  onStagePaths: (paths: string[], opts?: { allowConflicted?: boolean; respectLocalIgnore?: boolean }) => void;
  onStageAll: () => void;
  onUnstagePaths: (paths: string[]) => void;
  onUnstageAll: () => void;
  onRequestDiscardPaths: (paths: string[], hasUntracked: boolean) => void;
  onRequestDiscardAll: () => void;
  onRequestDiscardFormattingOnly?: (paths: string[]) => void;
  onCopyPath: (path: string) => void;
  onOpenFileHistory?: (path: string) => void;
  onToggleLocalIgnorePath?: (path: string, currentlyIgnored: boolean) => void;
  onOpenLocalIgnoreDialog?: () => void;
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
    generatingCommitMessage,
    canRestoreCommitDraft,
    selectedFile,
    locallyIgnoredPaths,
    blockedIgnoredPaths,
    formattingOnlyPaths,
    onFilterChange,
    onViewModeChange,
    onCommitMessageChange,
    onToggleAmend,
    onCommit,
    onCommitAndPush,
    onGenerateCommitMessage,
    onCancelCommitMessage,
    onRestoreCommitDraft,
    onSelectFile,
    onStagePaths,
    onStageAll,
    onUnstagePaths,
    onUnstageAll,
    onRequestDiscardPaths,
    onRequestDiscardAll,
    onRequestDiscardFormattingOnly,
    onCopyPath,
    onOpenFileHistory,
    onToggleLocalIgnorePath,
    onOpenLocalIgnoreDialog,
    onContinueOperation,
    onSkipOperation,
    onAbortOperation,
  } = props;

  const [collapsedSections, setCollapsedSections] = useState<Record<ChangeSubGroup, boolean>>({
    conflicted: false,
    blockedIgnored: false,
    staged: false,
    unstaged: false,
    ignored: true,
  });
  const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>({});

  const needle = filter.trim().toLowerCase();
  const conflicted = (changes?.conflicted ?? []).filter((c) => !needle || c.path.toLowerCase().includes(needle));
  const staged = (changes?.staged ?? []).filter(
    (c) => !needle || c.path.toLowerCase().includes(needle) || (c.oldPath?.toLowerCase().includes(needle) ?? false),
  );
  const allUnstaged = (changes?.unstaged ?? []).filter((c) => !needle || c.path.toLowerCase().includes(needle));

  // Partition unstaged into: blocked-ignored breakthrough alerts, normal visible unstaged, and hidden locally-ignored
  const blockedIgnoredEntries: GitChangeEntry[] = [];
  const visibleUnstaged: GitChangeEntry[] = [];
  const ignoredUnstaged: GitChangeEntry[] = [];
  for (const item of allUnstaged) {
    const isIgnored = Boolean(locallyIgnoredPaths?.has(item.path));
    if (isIgnored && blockedIgnoredPaths?.has(item.path)) {
      blockedIgnoredEntries.push(item);
    } else if (isIgnored) {
      ignoredUnstaged.push(item);
    } else {
      visibleUnstaged.push(item);
    }
  }

  const visibleFormattingOnlyPaths = visibleUnstaged
    .filter((c) => formattingOnlyPaths?.has(c.path))
    .map((c) => c.path);

  const firstLineLen = (commitMessage.split('\n')[0] ?? '').length;
  const estimatedVisualLines = commitMessage
    .split('\n')
    .reduce((sum, line) => sum + Math.max(1, Math.ceil((line.length || 1) / 34)), 0);
  const composerRows = Math.min(7, Math.max(3, estimatedVisualLines));
  const hasConflicts = (changes?.conflicted.length ?? status.conflicted.length) > 0;
  const canCommit = !busy && !generatingCommitMessage && !hasConflicts && commitMessage.trim().length > 0;
  const canCommitAndPush = canCommit && status.branch !== null && status.inProgress === 'none';
  const totalStagedCount = changes?.staged.length ?? 0;
  const canGenerateAi =
    Boolean(onGenerateCommitMessage) &&
    !busy &&
    !hasConflicts &&
    (totalStagedCount > 0 || (amend && status.head !== null));
  const aiButtonDisabled = !generatingCommitMessage && !canGenerateAi;
  const aiButtonHint = generatingCommitMessage
    ? '停止正在进行的 AI 提交说明生成'
    : hasConflicts
      ? '请先解决合并冲突后再生成提交说明'
      : !amend && totalStagedCount === 0
        ? '暂存区为空，请先暂存要提交的更改后再使用 AI 生成'
        : busy
          ? '正在执行 Git 操作，请稍候'
          : commitMessage.trim()
            ? '结合当前草稿提示与暂存区更改生成英文提交说明'
            : '根据暂存区更改自动生成英文提交说明';

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canCommit) {
      e.preventDefault();
      onCommit();
    }
  };

  const toggleSection = (sec: ChangeSubGroup) =>
    setCollapsedSections((prev) => ({ ...prev, [sec]: !prev[sec] }));

  const toggleDir = (key: string) =>
    setCollapsedDirs((prev) => ({ ...prev, [key]: !prev[key] }));

  const renderConflictRow = (entry: GitConflictEntry, displayName: string, dirHint: string, depth: number) => {
    const isSelected = selectedFile?.section === 'conflicted' && selectedFile.path === entry.path;
    const isIgnoredBreakthrough = Boolean(locallyIgnoredPaths?.has(entry.path));
    const conflictDesc = describeConflictEntryLabel(entry);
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
          title={`${entry.path} · ${conflictDesc}`}
          onClick={() => onSelectFile({ section: 'conflicted', path: entry.path })}
        >
          <span className="git-change-name">{displayName}</span>
          {isIgnoredBreakthrough && (
            <span
              className="git-ignore-alert-pill"
              data-hint="该文件命中了本地忽略规则，但因发生合并冲突被强制穿透展示"
            >
              本地忽略·冲突
            </span>
          )}
          {dirHint && <span className="git-change-dir">{dirHint}</span>}
        </button>
        <div className="git-change-actions">
          <button
            type="button"
            className="git-row-icon-btn"
            aria-label={`复制路径 ${entry.path}`}
            data-hint="复制文件相对路径"
            onClick={() => onCopyPath(entry.path)}
          >
            <Icon name="copy" size={12} />
          </button>
          <button
            type="button"
            className="git-row-icon-btn"
            aria-label={`标记已解决并暂存 ${entry.path}`}
            data-hint="将当前工作区内容标为已解决并暂存"
            disabled={busy}
            onClick={() => onStagePaths([entry.path], { allowConflicted: true })}
          >
            <Icon name="plus" size={12} />
          </button>
        </div>
        <span
          className="git-status-badge status-conflict"
          data-hint={conflictDesc}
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
    opts?: { isIgnored?: boolean; isBlockedAlert?: boolean },
  ) => {
    const isSelected = selectedFile?.section === section && selectedFile.path === entry.path;
    const statusDesc = entry.oldPath
      ? `${STATUS_LABELS[entry.status]}（自 ${entry.oldPath}${entry.score !== null ? ` · ${entry.score}%` : ''}）`
      : STATUS_LABELS[entry.status];
    const isIgnored = Boolean(opts?.isIgnored || locallyIgnoredPaths?.has(entry.path));
    const isFmtOnly = section === 'unstaged' && Boolean(formattingOnlyPaths?.has(entry.path));

    return (
      <div
        key={`${section}:${opts?.isBlockedAlert ? 'blocked:' : opts?.isIgnored ? 'ignored:' : ''}${entry.path}`}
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
          {opts?.isBlockedAlert && (
            <span
              className="git-ignore-alert-pill"
              data-hint="本地忽略文件阻拦了最近的切换分支或拉取操作，已强制置顶提醒处理"
            >
              阻拦告警
            </span>
          )}
          {section === 'staged' && isIgnored && (
            <span
              className="git-ignore-alert-pill"
              data-hint="该文件命中了本地忽略规则，但当前已处于暂存区，提交时会被一并提交"
            >
              本地忽略
            </span>
          )}
          {isFmtOnly && (
            <span
              className="git-fmt-only-pill"
              data-hint="仅包含空白、折行、引号或尾分号/尾逗号等纯格式化变化，代码逻辑未变"
            >
              仅格式
            </span>
          )}
          {entry.oldPath && <span className="git-change-dir">← {splitFileName(entry.oldPath).name}</span>}
          {!entry.oldPath && dirHint && <span className="git-change-dir">{dirHint}</span>}
        </button>
        <div className="git-change-actions">
          {section === 'unstaged' && onToggleLocalIgnorePath && (
            <button
              type="button"
              className="git-row-icon-btn"
              aria-label={isIgnored ? `移出本地忽略 ${entry.path}` : `本地忽略 ${entry.path}`}
              data-hint={
                isIgnored
                  ? '恢复在变动列表中显示（移出本地忽略）'
                  : '加入本地忽略（仅本软件内隐藏且全部暂存时跳过，遇冲突自动提醒）'
              }
              onClick={() => onToggleLocalIgnorePath(entry.path, isIgnored)}
            >
              <Icon name={isIgnored ? 'eye' : 'eyeOff'} size={12} />
            </button>
          )}
          {onOpenFileHistory && !entry.untracked && (
            <button
              type="button"
              className="git-row-icon-btn"
              aria-label={`查看文件历史 ${entry.path}`}
              data-hint="查看单文件提交历史 (Timeline)"
              onClick={() => onOpenFileHistory(entry.path)}
            >
              <Icon name="clock" size={12} />
            </button>
          )}
          <button
            type="button"
            className="git-row-icon-btn"
            aria-label={`复制路径 ${entry.path}`}
            data-hint="复制文件相对路径"
            onClick={() => onCopyPath(entry.path)}
          >
            <Icon name="copy" size={12} />
          </button>
          {section === 'unstaged' && (
            <button
              type="button"
              className="git-row-icon-btn"
              aria-label={`放弃更改 ${entry.path}`}
              data-hint={entry.untracked ? '从磁盘删除此未跟踪文件' : '放弃工作区更改并还原'}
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
              data-hint="暂存此文件更改 (git add)"
              disabled={busy}
              onClick={() => onStagePaths([entry.path], isIgnored ? undefined : { respectLocalIgnore: true })}
            >
              <Icon name="plus" size={12} />
            </button>
          ) : (
            <button
              type="button"
              className="git-row-icon-btn"
              aria-label={`取消暂存 ${entry.path}`}
              data-hint="取消暂存此文件 (Unstage)"
              disabled={busy}
              onClick={() => onUnstagePaths([entry.path])}
            >
              <Icon name="minus" size={12} />
            </button>
          )}
        </div>
        <span
          className={`git-status-badge status-${entry.status.toLowerCase()}`}
          data-hint={statusDesc}
          aria-label={`状态 ${entry.status}`}
        >
          {entry.status}
        </span>
      </div>
    );
  };

  function renderTreeNodes<T extends { path: string }>(
    groupKey: string,
    section: ChangeSection,
    nodes: ChangeTreeNode<T>[],
    depth: number,
    renderLeaf: (entry: T, name: string, depth: number) => ReactNode,
  ): ReactNode {
    return nodes.map((node) => {
      if (node.kind === 'file') {
        return renderLeaf(node.entry, node.name, depth);
      }
      const dirKey = `${groupKey}:${node.path}`;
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
              {section === 'unstaged' && onToggleLocalIgnorePath && groupKey !== 'ignored' && (
                <button
                  type="button"
                  className="git-row-icon-btn"
                  aria-label={`本地忽略目录 ${node.label}`}
                  data-hint={`将目录 ${node.path}/ 加入本地忽略`}
                  onClick={() => onToggleLocalIgnorePath(`${node.path}/`, false)}
                >
                  <Icon name="eyeOff" size={12} />
                </button>
              )}
              {section === 'unstaged' && (
                <button
                  type="button"
                  className="git-row-icon-btn"
                  aria-label={`暂存目录 ${node.label}`}
                  data-hint="暂存此目录下全部文件"
                  disabled={busy}
                  onClick={() => onStagePaths(dirPaths, groupKey !== 'ignored' ? { respectLocalIgnore: true } : undefined)}
                >
                  <Icon name="plus" size={12} />
                </button>
              )}
              {section === 'staged' && (
                <button
                  type="button"
                  className="git-row-icon-btn"
                  aria-label={`取消暂存目录 ${node.label}`}
                  data-hint="取消暂存此目录下全部文件"
                  disabled={busy}
                  onClick={() => onUnstagePaths(dirPaths)}
                >
                  <Icon name="minus" size={12} />
                </button>
              )}
            </div>
            <span className="git-dir-count">{dirPaths.length}</span>
          </div>
          {!isClosed && renderTreeNodes(groupKey, section, node.children, depth + 1, renderLeaf)}
        </div>
      );
    });
  }

  const ignoredTotal = ignoredUnstaged.length;

  return (
    <div className="git-scm-pane" aria-label="源代码管理">
      <div className="git-commit-box">
        <div className="git-commit-input-wrap">
          <div className={`git-commit-composer${generatingCommitMessage ? ' is-generating' : ''}`}>
            <textarea
              className="textarea git-commit-textarea"
              rows={composerRows}
              placeholder={
                status.inProgress === 'merge'
                  ? '输入合并提交说明（⌘Enter 提交合并）'
                  : '输入提交说明，或输入简短意图后点击 AI 生成（⌘Enter 提交）'
              }
              aria-label="提交说明"
              readOnly={generatingCommitMessage}
              value={commitMessage}
              onChange={(e) => onCommitMessageChange(e.target.value)}
              onKeyDown={onKeyDown}
            />
            <div className="git-commit-composer-bar">
              <span className={`git-char-count${firstLineLen > 72 ? ' is-over' : firstLineLen > 50 ? ' is-warn' : ''}`}>
                首行 {firstLineLen} 字
              </span>
              <div className="git-commit-ai-actions">
                {canRestoreCommitDraft && !generatingCommitMessage && onRestoreCommitDraft && (
                  <button
                    type="button"
                    className="git-ai-restore-btn"
                    aria-label="还原生成前的草稿"
                    data-hint="还原 AI 生成前的草稿"
                    onClick={onRestoreCommitDraft}
                  >
                    <Icon name="undo" size={12} />
                    <span>还原</span>
                  </button>
                )}
                <span className="git-ai-btn-slot" data-hint={aiButtonDisabled ? aiButtonHint : undefined}>
                  <button
                    type="button"
                    className={`git-ai-commit-btn${generatingCommitMessage ? ' is-generating' : ''}`}
                    disabled={aiButtonDisabled}
                    aria-label={generatingCommitMessage ? '停止 AI 生成' : 'AI 生成 Commit Message'}
                    data-hint={aiButtonDisabled ? undefined : aiButtonHint}
                    onClick={generatingCommitMessage ? onCancelCommitMessage : onGenerateCommitMessage}
                  >
                    <Icon name={generatingCommitMessage ? 'square' : 'sparkles'} size={12} />
                    <span>{generatingCommitMessage ? '停止' : 'AI 生成'}</span>
                  </button>
                </span>
              </div>
            </div>
          </div>
          <div className="git-commit-meta-row">
            <label className="checkbox-label git-amend-toggle">
              <input
                type="checkbox"
                checked={amend}
                disabled={busy || Boolean(generatingCommitMessage) || status.head === null || status.inProgress !== 'none'}
                onChange={(e) => onToggleAmend(e.target.checked)}
              />
              <span>修正上次提交 (Amend)</span>
            </label>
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

        {visibleFormattingOnlyPaths.length > 0 && onRequestDiscardFormattingOnly && (
          <button
            type="button"
            className="btn btn-xs btn-ghost btn-icon git-toolbar-icon-btn"
            aria-label="放弃全部纯格式更改"
            data-hint={`一键放弃 ${visibleFormattingOnlyPaths.length} 个仅格式化改动的文件`}
            disabled={busy}
            onClick={() => onRequestDiscardFormattingOnly(visibleFormattingOnlyPaths)}
          >
            <Icon name="sparkles" size={14} />
          </button>
        )}

        {onOpenLocalIgnoreDialog && (
          <button
            type="button"
            className={`btn btn-xs btn-ghost btn-icon git-toolbar-icon-btn${(locallyIgnoredPaths?.size ?? 0) > 0 ? ' is-active-tool' : ''}`}
            aria-label="本地忽略规则"
            data-hint={
              ignoredTotal > 0
                ? `管理本地忽略规则（当前已隐藏 ${ignoredTotal} 个文件，仅本软件生效）`
                : '配置本地忽略规则（仅本软件内隐藏文件，不写入仓库 .gitignore）'
            }
            onClick={onOpenLocalIgnoreDialog}
          >
            <Icon name="eyeOff" size={14} />
          </button>
        )}

        <div className="segmented git-view-toggle" role="group" aria-label="变更展示模式">
          <button
            type="button"
            aria-label="列表视图"
            data-hint="列表视图 (List)"
            aria-pressed={viewMode === 'list'}
            onClick={() => onViewModeChange('list')}
          >
            <Icon name="menu" size={14} />
          </button>
          <button
            type="button"
            aria-label="目录树视图"
            data-hint="紧凑目录树视图 (Tree)"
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
                  : renderTreeNodes('conflicted', 'conflicted', buildCompactChangeTree(conflicted), 0, (c, name, depth) =>
                      renderConflictRow(c, name, '', depth),
                    )}
              </div>
            )}
          </div>
        )}

        {blockedIgnoredEntries.length > 0 && (
          <div className="git-change-group git-alert-group">
            <div className="git-group-header">
              <button
                type="button"
                className="git-group-toggle"
                aria-expanded={!collapsedSections.blockedIgnored}
                onClick={() => toggleSection('blockedIgnored')}
              >
                <Icon name={collapsedSections.blockedIgnored ? 'chevronRight' : 'chevronDown'} size={14} />
                <span className="git-group-title">本地忽略阻拦告警</span>
              </button>
              <span className="badge badge-warning git-group-badge">{blockedIgnoredEntries.length}</span>
            </div>
            {!collapsedSections.blockedIgnored && (
              <div className="git-group-list">
                {blockedIgnoredEntries.map((c) => {
                  const { name, dir } = splitFileName(c.path);
                  return renderChangeRow('unstaged', c, name, dir, 0, { isIgnored: true, isBlockedAlert: true });
                })}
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
                  data-hint="全部取消暂存 (git reset HEAD)"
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
                  : renderTreeNodes('staged', 'staged', buildCompactChangeTree(staged), 0, (c, name, depth) =>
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
            {visibleUnstaged.length > 0 && (
              <div className="git-group-actions">
                <button
                  type="button"
                  className="git-row-icon-btn"
                  aria-label="放弃全部更改"
                  data-hint="放弃列表中全部未暂存更改（跳过已本地忽略文件）"
                  disabled={busy}
                  onClick={onRequestDiscardAll}
                >
                  <Icon name="undo" size={12} />
                </button>
                <button
                  type="button"
                  className="git-row-icon-btn"
                  aria-label="全部暂存"
                  data-hint={
                    ignoredTotal > 0
                      ? `暂存全部可见更改（自动跳过 ${ignoredTotal} 个本地忽略文件）`
                      : '暂存全部工作区更改 (Stage All)'
                  }
                  disabled={busy}
                  onClick={onStageAll}
                >
                  <Icon name="plus" size={12} />
                </button>
              </div>
            )}
            <span className="badge git-group-badge">{visibleUnstaged.length}</span>
          </div>
          {!collapsedSections.unstaged && (
            <div className="git-group-list">
              {visibleUnstaged.length === 0 ? (
                <p className="git-clean-hint caption muted">
                  {needle
                    ? '没有匹配过滤条件的更改'
                    : ignoredTotal > 0 && conflicted.length === 0 && staged.length === 0
                      ? `可见更改已清空（另有 ${ignoredTotal} 个文件已本地忽略）`
                      : conflicted.length === 0 && staged.length === 0
                        ? '工作区干净，没有未提交更改'
                        : '没有未暂存的工作区更改'}
                </p>
              ) : viewMode === 'list' ? (
                visibleUnstaged.map((c) => {
                  const { name, dir } = splitFileName(c.path);
                  return renderChangeRow('unstaged', c, name, dir, 0);
                })
              ) : (
                renderTreeNodes('unstaged', 'unstaged', buildCompactChangeTree(visibleUnstaged), 0, (c, name, depth) =>
                  renderChangeRow('unstaged', c, name, '', depth),
                )
              )}
            </div>
          )}
        </div>

        {ignoredUnstaged.length > 0 && (
          <div className="git-change-group git-ignored-group">
            <div className="git-group-header">
              <button
                type="button"
                className="git-group-toggle"
                aria-expanded={!collapsedSections.ignored}
                onClick={() => toggleSection('ignored')}
              >
                <Icon name={collapsedSections.ignored ? 'chevronRight' : 'chevronDown'} size={14} />
                <Icon name="eyeOff" size={12} />
                <span className="git-group-title">已本地忽略</span>
              </button>
              {onOpenLocalIgnoreDialog && (
                <div className="git-group-actions">
                  <button
                    type="button"
                    className="git-row-icon-btn"
                    aria-label="编辑本地忽略规则"
                    data-hint="编辑本地忽略规则列表"
                    onClick={onOpenLocalIgnoreDialog}
                  >
                    <Icon name="pencil" size={12} />
                  </button>
                </div>
              )}
              <span className="badge git-group-badge">{ignoredUnstaged.length}</span>
            </div>
            {!collapsedSections.ignored && (
              <div className="git-group-list">
                {viewMode === 'list'
                  ? ignoredUnstaged.map((c) => {
                      const { name, dir } = splitFileName(c.path);
                      return renderChangeRow('unstaged', c, name, dir, 0, { isIgnored: true });
                    })
                  : renderTreeNodes('ignored', 'unstaged', buildCompactChangeTree(ignoredUnstaged), 0, (c, name, depth) =>
                      renderChangeRow('unstaged', c, name, '', depth, { isIgnored: true }),
                    )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
