import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { GitDiffScope, GitFileDiff } from '../../contracts/git';
import { buildDiffModel, tokenizeCodeLine } from '../../core/git-diff';
import type { CodeTokenKind, DiffContentLine, WordSpan } from '../../core/git-diff';
import { Icon } from '../components/icon';

export type DiffLayoutMode = 'inline' | 'side-by-side';

export interface SelectedDiffLines {
  oldLines: ReadonlySet<number>;
  newLines: ReadonlySet<number>;
  count: number;
}

export interface GitDiffViewProps {
  diff: GitFileDiff | null;
  loading?: boolean;
  error?: string;
  scope?: GitDiffScope;
  /** True when this path has both staged and unstaged changes (`MM`), enabling the scope toggle. */
  hasBothScopes?: boolean;
  readOnly?: boolean;
  titleBadge?: string;
  identicalTextHint?: string;
  identicalTone?: 'synced' | 'pending';
  identicalAction?: ReactNode;
  mode: DiffLayoutMode;
  ignoreWhitespace: boolean;
  filterFormattingNoise?: boolean;
  busy?: boolean;
  canPrevFile?: boolean;
  canNextFile?: boolean;
  onModeChange: (mode: DiffLayoutMode) => void;
  onIgnoreWhitespaceChange: (next: boolean) => void;
  onFilterFormattingNoiseChange?: (next: boolean) => void;
  onScopeChange?: (scope: GitDiffScope) => void;
  onPrevFile?: () => void;
  onNextFile?: () => void;
  onStageFile?: () => void;
  onUnstageFile?: () => void;
  onDiscardFile?: () => void;
  onDiscardFormattingOnlyFile?: () => void;
  onOpenFileHistory?: (path: string) => void;
  // M3 interactive hunk & line staging callbacks (enabled when !readOnly)
  onStageHunk?: (hunkIndex: number) => void;
  onUnstageHunk?: (hunkIndex: number) => void;
  onDiscardHunk?: (hunkIndex: number) => void;
  onStageSelectedLines?: (selection: SelectedDiffLines) => void;
  onUnstageSelectedLines?: (selection: SelectedDiffLines) => void;
  onDiscardSelectedLines?: (selection: SelectedDiffLines) => void;
}

interface StyledSegment {
  text: string;
  tokenKind: CodeTokenKind;
  wordChanged: boolean;
}

function mergeSyntaxAndWordSpans(text: string, filePath: string, wordSpans?: WordSpan[]): StyledSegment[] {
  if (!text) return [];
  const tokens = tokenizeCodeLine(text, filePath);
  if (!wordSpans || wordSpans.length === 0) {
    return tokens.map((t) => ({ text: t.text, tokenKind: t.kind, wordChanged: false }));
  }
  const out: StyledSegment[] = [];
  let ti = 0;
  let toff = 0;
  let wi = 0;
  let woff = 0;
  while (ti < tokens.length && wi < wordSpans.length) {
    const tok = tokens[ti]!;
    const wsp = wordSpans[wi]!;
    const tRem = tok.text.length - toff;
    const wRem = wsp.text.length - woff;
    const step = Math.min(tRem, wRem);
    if (step > 0) {
      out.push({
        text: tok.text.slice(toff, toff + step),
        tokenKind: tok.kind,
        wordChanged: wsp.changed,
      });
    }
    toff += step;
    woff += step;
    if (toff >= tok.text.length) {
      ti++;
      toff = 0;
    }
    if (woff >= wsp.text.length) {
      wi++;
      woff = 0;
    }
  }
  return out;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function RenderedCodeText({
  line,
  filePath,
  changeTone,
}: {
  line: DiffContentLine;
  filePath: string;
  changeTone: 'add' | 'del' | 'ctx';
}) {
  const segments = useMemo(
    () => mergeSyntaxAndWordSpans(line.text, filePath, line.wordSpans),
    [line.text, filePath, line.wordSpans],
  );
  if (segments.length === 0) return <span className="git-code-empty">{' '}</span>;
  return (
    <>
      {segments.map((seg, i) => {
        const cls = [
          seg.tokenKind !== 'plain' ? `git-tok-${seg.tokenKind}` : '',
          seg.wordChanged ? `git-word-${changeTone}` : '',
        ]
          .filter(Boolean)
          .join(' ');
        return cls ? (
          <span key={i} className={cls}>
            {seg.text}
          </span>
        ) : (
          seg.text
        );
      })}
      {line.noNewline && <span className="git-no-newline-pill" title="文件末尾无换行符">⏎ 无换行</span>}
    </>
  );
}

export function GitDiffView(props: GitDiffViewProps) {
  const {
    diff,
    loading,
    error,
    scope = 'unstaged',
    hasBothScopes,
    readOnly = false,
    titleBadge,
    identicalTextHint,
    identicalTone,
    identicalAction,
    mode,
    ignoreWhitespace,
    filterFormattingNoise = false,
    busy,
    canPrevFile,
    canNextFile,
    onModeChange,
    onIgnoreWhitespaceChange,
    onFilterFormattingNoiseChange,
    onScopeChange,
    onPrevFile,
    onNextFile,
    onStageFile,
    onUnstageFile,
    onDiscardFile,
    onDiscardFormattingOnlyFile,
    onOpenFileHistory,
    onStageHunk,
    onUnstageHunk,
    onDiscardHunk,
    onStageSelectedLines,
    onUnstageSelectedLines,
    onDiscardSelectedLines,
  } = props;

  const [expandedFolds, setExpandedFolds] = useState<Record<string, number | 'all'>>({});
  const [focusedHunk, setFocusedHunk] = useState(0);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const lastClickedIndexRef = useRef<number | null>(null);
  const scrollWrapRef = useRef<HTMLDivElement>(null);

  const fileIdentity = diff ? `${diff.oldPath}->${diff.newPath}:${scope}:${titleBadge ?? ''}` : '';
  useEffect(() => {
    setExpandedFolds({});
    setFocusedHunk(0);
    setSelectedKeys(new Set());
    lastClickedIndexRef.current = null;
  }, [fileIdentity]);

  const model = useMemo(() => {
    if (!diff || diff.kind !== 'text') return null;
    return buildDiffModel(diff.oldText, diff.newText, {
      contextLines: 3,
      ignoreWhitespace,
      filterFormattingNoise,
      filePath: diff.newPath,
      expandedFolds,
    });
  }, [diff, ignoreWhitespace, filterFormattingNoise, expandedFolds]);

  // Flat list of selectable changed lines for click & Shift+click range selection (M3)
  const selectableLines = useMemo(() => {
    if (!model) return [];
    const list: { key: string; kind: 'add' | 'del'; oldLine: number | null; newLine: number | null }[] = [];
    for (const row of model.inlineRows) {
      if (row.type === 'line' && (row.kind === 'add' || row.kind === 'del')) {
        const key = row.kind === 'del' ? `old:${row.oldLine}` : `new:${row.newLine}`;
        list.push({ key, kind: row.kind, oldLine: row.oldLine, newLine: row.newLine });
      }
    }
    return list;
  }, [model]);

  const selectedSummary = useMemo<SelectedDiffLines>(() => {
    const oldLines = new Set<number>();
    const newLines = new Set<number>();
    for (const key of selectedKeys) {
      if (key.startsWith('old:')) oldLines.add(Number(key.slice(4)));
      else if (key.startsWith('new:')) newLines.add(Number(key.slice(4)));
    }
    return { oldLines, newLines, count: oldLines.size + newLines.size };
  }, [selectedKeys]);

  const isSymlink = Boolean(diff && diff.kind === 'text' && (diff.oldMode === '120000' || diff.newMode === '120000'));
  const isSubmodule = Boolean(diff && diff.kind === 'text' && (diff.oldMode === '160000' || diff.newMode === '160000'));
  const isSpecialMode = isSymlink || isSubmodule;
  const hasModeMutation = Boolean(
    diff &&
      (diff.modeChanged ||
        isSpecialMode ||
        (diff.kind === 'text' && diff.oldMode && diff.newMode && diff.oldMode !== diff.newMode)),
  );
  const canSelectLines =
    !readOnly && !isSpecialMode && Boolean(onStageSelectedLines || onUnstageSelectedLines || onDiscardSelectedLines);

  const handleLineSelect = (line: DiffContentLine, shiftKey: boolean) => {
    if (!canSelectLines || (line.kind !== 'add' && line.kind !== 'del')) return;
    const targetKey = line.kind === 'del' ? `old:${line.oldLine}` : `new:${line.newLine}`;
    const idx = selectableLines.findIndex((item) => item.key === targetKey);
    if (idx < 0) return;

    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (shiftKey && lastClickedIndexRef.current !== null) {
        const start = Math.min(lastClickedIndexRef.current, idx);
        const end = Math.max(lastClickedIndexRef.current, idx);
        for (let i = start; i <= end; i++) {
          next.add(selectableLines[i]!.key);
        }
      } else if (next.has(targetKey)) {
        next.delete(targetKey);
      } else {
        next.add(targetKey);
      }
      return next;
    });
    lastClickedIndexRef.current = idx;
  };

  const jumpHunk = (delta: -1 | 1) => {
    if (!model || model.hunks.length === 0) return;
    const next = (focusedHunk + delta + model.hunks.length) % model.hunks.length;
    setFocusedHunk(next);
    const el = scrollWrapRef.current?.querySelector<HTMLElement>(`[data-hunk-index="${next}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  };

  const expandFold = (foldId: string, modeArg: 'step' | 'all') => {
    setExpandedFolds((prev) => {
      if (modeArg === 'all') return { ...prev, [foldId]: 'all' };
      const cur = prev[foldId];
      if (cur === 'all') return prev;
      return { ...prev, [foldId]: (typeof cur === 'number' ? cur : 0) + 20 };
    });
  };

  if (loading) {
    return (
      <div className="git-canvas-card" aria-busy="true">
        <div className="git-skeleton-list" aria-label="正在加载代码差异">
          <div className="skeleton" />
          <div className="skeleton" />
          <div className="skeleton" />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="git-canvas-card">
        <div className="git-canvas-empty">
          <Icon name="octagonX" size={40} />
          <p>读取差异失败：{error}</p>
        </div>
      </div>
    );
  }

  if (!diff) {
    return (
      <div className="git-canvas-card">
        <div className="git-canvas-empty">
          <Icon name="file" size={40} />
          <p>从左侧选择变更文件查看行内或左右并排代码差异</p>
        </div>
      </div>
    );
  }

  const isRenamed = diff.oldPath !== diff.newPath;
  const canPartialDiscard = !(diff.kind === 'text' && diff.cleanFiltered);
  const hunkActionsEnabled =
    !readOnly && !isSpecialMode && Boolean(onStageHunk || onUnstageHunk || (canPartialDiscard && onDiscardHunk));

  const renderHunkBar = (hunkIndex: number, header: string) => (
    <div
      key={`hunk-${hunkIndex}`}
      data-hunk-index={hunkIndex}
      className={`git-diff-hunk-bar${focusedHunk === hunkIndex ? ' is-focused-hunk' : ''}`}
    >
      <span className="git-diff-hunk-range mono">{header}</span>
      {hunkActionsEnabled && (
        <div className="git-diff-hunk-actions">
          {scope === 'unstaged' && onStageHunk && (
            <button
              type="button"
              className="git-hunk-pill is-primary"
              disabled={busy}
              onClick={() => onStageHunk(hunkIndex)}
            >
              <Icon name="plus" size={12} />
              暂存此块
            </button>
          )}
          {scope === 'staged' && onUnstageHunk && (
            <button
              type="button"
              className="git-hunk-pill"
              disabled={busy}
              onClick={() => onUnstageHunk(hunkIndex)}
            >
              <Icon name="minus" size={12} />
              取消暂存此块
            </button>
          )}
          {scope === 'unstaged' && canPartialDiscard && onDiscardHunk && (
            <button
              type="button"
              className="git-hunk-pill is-danger"
              disabled={busy}
              onClick={() => onDiscardHunk(hunkIndex)}
            >
              <Icon name="undo" size={12} />
              放弃此块
            </button>
          )}
        </div>
      )}
    </div>
  );

  const renderFoldBar = (foldId: string, hiddenCount: number) => (
    <div key={foldId} className="git-diff-fold-bar">
      <button type="button" className="git-fold-btn" onClick={() => expandFold(foldId, 'step')}>
        <Icon name="chevronDown" size={12} />
        展开 {Math.min(20, hiddenCount)} 行未改动上下文（共隐藏 {hiddenCount} 行）
      </button>
      {hiddenCount > 20 && (
        <button type="button" className="git-fold-btn" onClick={() => expandFold(foldId, 'all')}>
          展开全部
        </button>
      )}
    </div>
  );

  const renderFormattingFoldBar = (foldId: string, hunkIndex: number, dels: number, adds: number) => (
    <div key={foldId} data-hunk-index={hunkIndex} className="git-formatting-fold-bar">
      <div className="git-formatting-fold-left">
        <Icon name="sparkles" size={12} />
        <span>
          已折叠纯格式化差异（-{dels} / +{adds} 行，代码逻辑未变）
        </span>
        <button type="button" className="git-fold-btn" onClick={() => expandFold(foldId, 'all')}>
          展开查看
        </button>
      </div>
      {hunkActionsEnabled && (
        <div className="git-diff-hunk-actions">
          {scope === 'unstaged' && onStageHunk && (
            <button
              type="button"
              className="git-hunk-pill"
              disabled={busy}
              onClick={() => onStageHunk(hunkIndex)}
            >
              <Icon name="plus" size={12} />
              暂存此块
            </button>
          )}
          {scope === 'staged' && onUnstageHunk && (
            <button
              type="button"
              className="git-hunk-pill"
              disabled={busy}
              onClick={() => onUnstageHunk(hunkIndex)}
            >
              <Icon name="minus" size={12} />
              取消暂存此块
            </button>
          )}
          {scope === 'unstaged' && canPartialDiscard && onDiscardHunk && (
            <button
              type="button"
              className="git-hunk-pill is-danger"
              disabled={busy}
              onClick={() => onDiscardHunk(hunkIndex)}
            >
              <Icon name="undo" size={12} />
              放弃此格式块
            </button>
          )}
        </div>
      )}
    </div>
  );

  return (
    <section className="git-diff-card" aria-label={`代码差异 ${diff.newPath}`}>
      <header className="git-diff-header">
        <div className="git-diff-title-row">
          <span className={`git-status-badge status-${diff.status.toLowerCase()}`}>{diff.status}</span>
          <span className="git-diff-path mono" title={isRenamed ? `${diff.oldPath} → ${diff.newPath}` : diff.newPath} data-selectable>
            {isRenamed ? `${diff.oldPath} → ${diff.newPath}` : diff.newPath}
          </span>
          {titleBadge && <span className="badge badge-accent">{titleBadge}</span>}
          {!readOnly && !hasBothScopes && (
            <span className="badge badge-outline">{scope === 'staged' ? '已暂存 (HEAD ↔ Index)' : '未暂存 (Index ↔ 工作区)'}</span>
          )}
          {isSymlink && (
            <span className="badge badge-outline" data-hint="符号链接替换仅支持整文件暂存、取消暂存或还原">
              符号链接 (120000) · 整文件操作
            </span>
          )}
          {isSubmodule && (
            <span className="badge badge-outline" data-hint="子模块指针变更仅支持整文件暂存、取消暂存或还原">
              子模块 (160000) · 整文件操作
            </span>
          )}
          {diff.modeChanged && (
            <span className="badge badge-warning" title={isSpecialMode ? '文件类型模式发生变化' : '文件可执行权限发生变化'}>
              {isSpecialMode ? '模式变更' : '权限变更'}
              {diff.kind === 'text' && diff.oldMode && diff.newMode ? ` ${diff.oldMode} → ${diff.newMode}` : ''}
            </span>
          )}
          {model && (
            <span className="git-diff-stats mono">
              <span className="git-stat-add">+{model.additions}</span>
              <span className="git-stat-del">-{model.deletions}</span>
            </span>
          )}
        </div>

        <div className="git-diff-toolbar">
          {hasBothScopes && onScopeChange && (
            <div className="segmented git-compact-segmented" role="group" aria-label="对比范围">
              <button
                type="button"
                aria-pressed={scope === 'unstaged'}
                onClick={() => onScopeChange('unstaged')}
              >
                工作区
              </button>
              <button
                type="button"
                aria-pressed={scope === 'staged'}
                onClick={() => onScopeChange('staged')}
              >
                已暂存
              </button>
            </div>
          )}

          <div className="segmented git-compact-segmented" role="group" aria-label="差异布局">
            <button
              type="button"
              aria-pressed={mode === 'side-by-side'}
              onClick={() => onModeChange('side-by-side')}
            >
              并排
            </button>
            <button
              type="button"
              aria-pressed={mode === 'inline'}
              onClick={() => onModeChange('inline')}
            >
              行内
            </button>
          </div>

          <button
            type="button"
            className="chip"
            aria-pressed={ignoreWhitespace}
            data-hint="忽略同行首尾与连续空白字符变化 (-w)"
            onClick={() => onIgnoreWhitespaceChange(!ignoreWhitespace)}
          >
            忽略空白
          </button>

          {onFilterFormattingNoiseChange && (
            <button
              type="button"
              className="chip git-fmt-filter-chip"
              aria-pressed={filterFormattingNoise}
              data-hint="智能过滤缩进、自动折行、单双引号、尾分号与尾逗号等格式化差异，仅聚焦真实逻辑改动"
              onClick={() => onFilterFormattingNoiseChange(!filterFormattingNoise)}
            >
              <Icon name="sparkles" size={12} />
              过滤格式
            </button>
          )}

          {model && model.hunks.length > 0 && (
            <div className="git-nav-group" role="group" aria-label="差异块导航">
              <button
                type="button"
                className="btn btn-xs btn-ghost btn-icon"
                aria-label="上一处差异"
                data-hint="定位到上一处差异块"
                onClick={() => jumpHunk(-1)}
              >
                <Icon name="chevronUp" size={14} />
              </button>
              <span className="caption muted num">
                {focusedHunk + 1}/{model.hunks.length}
              </span>
              <button
                type="button"
                className="btn btn-xs btn-ghost btn-icon"
                aria-label="下一处差异"
                data-hint="定位到下一处差异块"
                onClick={() => jumpHunk(1)}
              >
                <Icon name="chevronDown" size={14} />
              </button>
            </div>
          )}

          {(onPrevFile || onNextFile) && (
            <div className="git-nav-group" role="group" aria-label="文件切换">
              <button
                type="button"
                className="btn btn-xs btn-ghost btn-icon"
                aria-label="上一文件"
                data-hint="切换到上一个变更文件"
                disabled={!canPrevFile}
                onClick={onPrevFile}
              >
                <Icon name="chevronLeft" size={14} />
              </button>
              <button
                type="button"
                className="btn btn-xs btn-ghost btn-icon"
                aria-label="下一文件"
                data-hint="切换到下一个变更文件"
                disabled={!canNextFile}
                onClick={onNextFile}
              >
                <Icon name="chevronRight" size={14} />
              </button>
            </div>
          )}

          {onOpenFileHistory && diff.status !== 'U' && (
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              onClick={() => onOpenFileHistory(diff.newPath)}
            >
              <Icon name="clock" size={12} />
              文件历史
            </button>
          )}

          {!readOnly && scope === 'unstaged' && onStageFile && (
            <button type="button" className="btn btn-xs btn-secondary" disabled={busy} onClick={onStageFile}>
              <Icon name="plus" size={12} />
              暂存文件
            </button>
          )}
          {!readOnly && scope === 'staged' && onUnstageFile && (
            <button type="button" className="btn btn-xs btn-secondary" disabled={busy} onClick={onUnstageFile}>
              <Icon name="minus" size={12} />
              取消暂存
            </button>
          )}
          {!readOnly && scope === 'unstaged' && onDiscardFile && (
            <button type="button" className="btn btn-xs btn-danger" disabled={busy} onClick={onDiscardFile}>
              <Icon name="undo" size={12} />
              放弃文件更改
            </button>
          )}
        </div>
      </header>

      {canSelectLines && selectedSummary.count > 0 && (
        <div className="git-line-selection-bar" role="region" aria-label="已选代码行操作">
          <span className="git-selection-label">
            已选中 <b>{selectedSummary.count}</b> 行改动（点击或 Shift+点击增删行可多选）
          </span>
          <div className="git-selection-actions">
            {scope === 'unstaged' && onStageSelectedLines && (
              <button
                type="button"
                className="btn btn-xs btn-primary"
                disabled={busy}
                onClick={() => {
                  onStageSelectedLines(selectedSummary);
                  setSelectedKeys(new Set());
                }}
              >
                <Icon name="plus" size={12} />
                暂存所选 {selectedSummary.count} 行
              </button>
            )}
            {scope === 'staged' && onUnstageSelectedLines && (
              <button
                type="button"
                className="btn btn-xs btn-primary"
                disabled={busy}
                onClick={() => {
                  onUnstageSelectedLines(selectedSummary);
                  setSelectedKeys(new Set());
                }}
              >
                <Icon name="minus" size={12} />
                取消暂存所选 {selectedSummary.count} 行
              </button>
            )}
            {scope === 'unstaged' && canPartialDiscard && onDiscardSelectedLines && (
              <button
                type="button"
                className="btn btn-xs btn-danger"
                disabled={busy}
                onClick={() => {
                  onDiscardSelectedLines(selectedSummary);
                  setSelectedKeys(new Set());
                }}
              >
                <Icon name="undo" size={12} />
                放弃所选 {selectedSummary.count} 行
              </button>
            )}
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              onClick={() => setSelectedKeys(new Set())}
            >
              取消选择
            </button>
          </div>
        </div>
      )}

      <div ref={scrollWrapRef} className="git-diff-scroll" data-selectable>
        {diff.kind === 'binary' && (
          <div className="git-canvas-empty">
            <Icon name="box" size={40} />
            <p>二进制或非 UTF-8 编码文件不展示有损文本行差异，请使用整文件暂存或还原</p>
            <p className="caption muted mono">
              旧版本：{formatBytes(diff.oldSize)} → 新版本：{formatBytes(diff.newSize)}
            </p>
          </div>
        )}

        {diff.kind === 'too-large' && (
          <div className="git-canvas-empty">
            <Icon name="alert" size={40} />
            <p>文件体积超过 1 MiB 安全渲染上限，已跳过全文对比以保证界面流畅</p>
            <p className="caption muted mono">
              旧版本：{formatBytes(diff.oldSize)} → 新版本：{formatBytes(diff.newSize)}
            </p>
          </div>
        )}

        {diff.kind === 'text' && model && model.hunks.length === 0 && (
          <div className="git-canvas-empty">
            <Icon
              name={
                identicalTone === 'synced'
                  ? 'circleCheck'
                  : diff.status === 'A'
                    ? 'file'
                    : diff.status === 'D'
                      ? 'trash'
                      : identicalTone === 'pending'
                        ? 'info'
                        : 'circleCheck'
              }
              size={40}
            />
            <p>
              {ignoreWhitespace && diff.oldText !== diff.newText
                ? '仅包含空白字符改动（当前已开启“忽略空白”）'
                : diff.modeChanged
                  ? '文件内容未变，仅文件可执行权限发生更改'
                  : isRenamed
                    ? '文件已重命名，文本内容完全一致'
                    : identicalTextHint
                      ? identicalTextHint
                      : diff.status === 'A'
                        ? '新增空文件（0 B，无文本行差异）'
                        : diff.status === 'D'
                          ? '删除空文件（0 B，无文本行差异）'
                          : '新旧版本文本内容一致'}
            </p>
            {identicalAction}
          </div>
        )}

        {diff.kind === 'text' && !diff.cleanFiltered && !hasModeMutation && filterFormattingNoise && model?.formattingOnlyFile && (
          <div className="git-formatting-file-banner" role="status">
            <div className="git-formatting-fold-left">
              <Icon name="sparkles" size={14} />
              <span>此文件的全部修改均为代码格式化差异，未发现任何真实逻辑变更。</span>
            </div>
            {!readOnly && scope === 'unstaged' && (onDiscardFormattingOnlyFile || onDiscardFile) && (
              <button
                type="button"
                className="btn btn-xs btn-secondary"
                disabled={busy}
                onClick={onDiscardFormattingOnlyFile ?? onDiscardFile}
              >
                <Icon name="undo" size={12} />
                还原此纯格式文件
              </button>
            )}
          </div>
        )}

        {diff.kind === 'text' && model && model.hunks.length > 0 && mode === 'inline' && (
          <div className="git-diff-inline-table" role="table" aria-label="行内代码对比">
            {model.inlineRows.map((row, idx) => {
              if (row.type === 'fold') return renderFoldBar(row.foldId, row.hiddenCount);
              if (row.type === 'formatting-fold') {
                return renderFormattingFoldBar(row.foldId, row.hunkIndex, row.deletions, row.additions);
              }
              if (row.type === 'hunk') return renderHunkBar(row.hunkIndex, row.header);
              const lineKey = row.kind === 'del' ? `old:${row.oldLine}` : row.kind === 'add' ? `new:${row.newLine}` : '';
              const isSelected = Boolean(lineKey && selectedKeys.has(lineKey));
              const selectable = canSelectLines && (row.kind === 'add' || row.kind === 'del');
              const tone = row.kind === 'add' ? 'add' : row.kind === 'del' ? 'del' : 'ctx';
              return (
                <div
                  key={`in-${idx}`}
                  role="row"
                  className={`git-diff-row is-${tone}${row.formattingNoise ? ' is-formatting-noise' : ''}${isSelected ? ' is-line-selected' : ''}${selectable ? ' is-selectable' : ''}`}
                  onClick={selectable ? (e) => handleLineSelect(row, e.shiftKey) : undefined}
                >
                  <span className="git-ln mono">{row.oldLine ?? ''}</span>
                  <span className="git-ln mono">{row.newLine ?? ''}</span>
                  <span className="git-sign mono">{row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : ' '}</span>
                  <span className="git-code mono">
                    <RenderedCodeText line={row} filePath={diff.newPath} changeTone={tone} />
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {diff.kind === 'text' && model && model.hunks.length > 0 && mode === 'side-by-side' && (
          <div className="git-diff-sbs-table" role="table" aria-label="左右并排代码对比">
            {model.sideBySideRows.map((row, idx) => {
              if (row.type === 'fold') return renderFoldBar(row.foldId, row.hiddenCount);
              if (row.type === 'formatting-fold') {
                return renderFormattingFoldBar(row.foldId, row.hunkIndex, row.deletions, row.additions);
              }
              if (row.type === 'hunk') return renderHunkBar(row.hunkIndex, row.header);
              const left = row.left;
              const right = row.right;
              const leftTone = left ? (left.kind === 'del' ? 'del' : 'ctx') : 'empty';
              const rightTone = right ? (right.kind === 'add' ? 'add' : 'ctx') : 'empty';
              const leftSelected = Boolean(left?.kind === 'del' && selectedKeys.has(`old:${left.oldLine}`));
              const rightSelected = Boolean(right?.kind === 'add' && selectedKeys.has(`new:${right.newLine}`));
              const leftSelectable = Boolean(canSelectLines && left?.kind === 'del');
              const rightSelectable = Boolean(canSelectLines && right?.kind === 'add');

              return (
                <div key={`sbs-${idx}`} role="row" className="git-sbs-pair-row">
                  <div
                    className={`git-sbs-cell is-${leftTone}${left?.formattingNoise ? ' is-formatting-noise' : ''}${leftSelected ? ' is-line-selected' : ''}${leftSelectable ? ' is-selectable' : ''}`}
                    onClick={left && leftSelectable ? (e) => handleLineSelect(left, e.shiftKey) : undefined}
                  >
                    <span className="git-ln mono">{left?.oldLine ?? ''}</span>
                    <span className="git-sign mono">{left ? (left.kind === 'del' ? '-' : ' ') : ''}</span>
                    <span className="git-code mono">
                      {left ? (
                        <RenderedCodeText line={left} filePath={diff.oldPath} changeTone={left.kind === 'del' ? 'del' : 'ctx'} />
                      ) : (
                        ''
                      )}
                    </span>
                  </div>
                  <div
                    className={`git-sbs-cell is-${rightTone}${right?.formattingNoise ? ' is-formatting-noise' : ''}${rightSelected ? ' is-line-selected' : ''}${rightSelectable ? ' is-selectable' : ''}`}
                    onClick={right && rightSelectable ? (e) => handleLineSelect(right, e.shiftKey) : undefined}
                  >
                    <span className="git-ln mono">{right?.newLine ?? ''}</span>
                    <span className="git-sign mono">{right ? (right.kind === 'add' ? '+' : ' ') : ''}</span>
                    <span className="git-code mono">
                      {right ? (
                        <RenderedCodeText line={right} filePath={diff.newPath} changeTone={right.kind === 'add' ? 'add' : 'ctx'} />
                      ) : (
                        ''
                      )}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
