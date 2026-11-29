import { diffWordsWithSpace } from 'diff';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { GitConflictDetail, GitResolveStrategy } from '../../contracts/git';
import { tokenizeCodeLine } from '../../core/git-diff';
import {
  applyManualResultEdit,
  composeConflictResult,
  countRemainingConflicts,
  hasConflictMarkers,
  parseConflictDocument,
} from '../../core/git-merge';
import type { ConflictBlockDecision, ConflictBlockSegment, ConflictChoice, GitConflictDocument } from '../../core/git-merge';
import { Icon } from '../components/icon';
import { Dialog } from '../components/ui';

export interface MergeEditorDraftState {
  signature: string;
  snapshotToken?: string;
  doc: GitConflictDocument | null;
  decisions: Record<number, ConflictBlockDecision>;
  hasDirtyDraft: boolean;
  manualEdited?: boolean;
  focusedConflict: number;
  expandedClean: Record<string, boolean>;
}

export interface GitMergeEditorProps {
  conflict: GitConflictDetail | null;
  expectedPath?: string;
  loading?: boolean;
  error?: string;
  busy?: boolean;
  initialDraft?: MergeEditorDraftState;
  onDraftChange?: (path: string, draft: MergeEditorDraftState | null) => void;
  onResolve: (strategy: GitResolveStrategy, conflictPath: string, expectedSnapshotToken?: string) => void;
}

const CODE_BADGES: Record<GitConflictDetail['code'], string> = {
  UU: 'UU · 双方修改',
  AA: 'AA · 双方新增',
  DD: 'DD · 双方删除',
  AU: 'AU · 当前新增',
  UA: 'UA · 传入新增',
  UD: 'UD · 当前修改·传入删除',
  DU: 'DU · 当前删除·传入修改',
};

const CHOICE_LABELS: Record<ConflictChoice, string> = {
  unresolved: '待决策',
  current: '已采用当前',
  incoming: '已采用传入',
  'both-current-first': '已保留双方 (当前在前)',
  'both-incoming-first': '已保留双方 (传入在前)',
  manual: '手动已编辑',
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function resolveModifyDeleteKeepStrategy(
  conflict: Pick<Extract<GitConflictDetail, { kind: 'text' }>, 'code' | 'oursText' | 'theirsText'>,
): GitResolveStrategy {
  if (conflict.oursText !== null) return { kind: 'ours' };
  if (conflict.theirsText !== null) return { kind: 'theirs' };
  return conflict.code === 'DU' ? { kind: 'theirs' } : { kind: 'ours' };
}

function SyntaxLine({ text, filePath, highlightText }: { text: string; filePath: string; highlightText?: string }) {
  const spans = useMemo(() => {
    if (!text) return null;
    if (highlightText !== undefined && text.length + highlightText.length <= 1600) {
      return diffWordsWithSpace(highlightText, text).filter((p) => !p.removed);
    }
    return null;
  }, [text, highlightText]);

  const tokens = useMemo(() => tokenizeCodeLine(text, filePath), [text, filePath]);

  if (!text) return <span className="git-code-empty">{' '}</span>;
  if (spans) {
    return (
      <>
        {spans.map((part, idx) =>
          part.added ? (
            <span key={idx} className="git-merge-word-diff">
              {part.value}
            </span>
          ) : (
            part.value
          ),
        )}
      </>
    );
  }
  return (
    <>
      {tokens.map((tok, idx) =>
        tok.kind !== 'plain' ? (
          <span key={idx} className={`git-tok-${tok.kind}`}>
            {tok.text}
          </span>
        ) : (
          tok.text
        ),
      )}
    </>
  );
}

export function computeConflictSnapshotSignature(conflict: GitConflictDetail | null): string {
  if (!conflict) return '';
  if (conflict.kind !== 'text') {
    return `${conflict.path}\0${conflict.code}\0${conflict.kind}\0${conflict.oursSize}:${conflict.theirsSize}:${conflict.worktreeSize}`;
  }
  return [
    conflict.path,
    conflict.code,
    conflict.baseText ?? '\x00',
    conflict.oursText ?? '\x00',
    conflict.theirsText ?? '\x00',
    conflict.worktreeText ?? '\x00',
  ].join('\x01');
}

function buildParsedConflictDoc(conflict: GitConflictDetail | null): GitConflictDocument | null {
  if (!conflict || conflict.kind !== 'text') return null;
  return parseConflictDocument({
    code: conflict.code,
    baseText: conflict.baseText,
    oursText: conflict.oursText,
    theirsText: conflict.theirsText,
    worktreeText: conflict.worktreeText,
  });
}

export function GitMergeEditor({
  conflict: rawConflict,
  expectedPath,
  loading,
  error,
  busy,
  initialDraft,
  onDraftChange,
  onResolve,
}: GitMergeEditorProps) {
  const isPathMismatch = Boolean(expectedPath && rawConflict && rawConflict.path !== expectedPath);
  const conflict = isPathMismatch ? null : rawConflict;
  const effectiveLoading = Boolean(loading || isPathMismatch);
  const snapshotSignature = computeConflictSnapshotSignature(conflict);
  const matchingInitialDraft =
    initialDraft && initialDraft.hasDirtyDraft && conflict && conflict.kind === 'text' && initialDraft.signature === snapshotSignature
      ? initialDraft
      : null;
  const [loadedSig, setLoadedSig] = useState(() => (matchingInitialDraft ? matchingInitialDraft.signature : snapshotSignature));
  const [draftBaseSig, setDraftBaseSig] = useState(() => (matchingInitialDraft ? matchingInitialDraft.signature : snapshotSignature));
  const [loadedToken, setLoadedToken] = useState<string | undefined>(
    () => conflict?.snapshotToken ?? matchingInitialDraft?.snapshotToken,
  );
  const [loadedPath, setLoadedPath] = useState<string | null>(() => conflict?.path ?? null);
  const [doc, setDoc] = useState<GitConflictDocument | null>(() =>
    matchingInitialDraft ? matchingInitialDraft.doc : buildParsedConflictDoc(conflict),
  );
  const [decisions, setDecisions] = useState<Record<number, ConflictBlockDecision>>(
    () => (matchingInitialDraft ? matchingInitialDraft.decisions : {}),
  );
  const [hasDirtyDraft, setHasDirtyDraft] = useState(() => Boolean(matchingInitialDraft));
  const [manualEdited, setManualEdited] = useState(() => Boolean(matchingInitialDraft?.manualEdited));
  const [externalConflictUpdate, setExternalConflictUpdate] = useState<Extract<GitConflictDetail, { kind: 'text' }> | null>(null);
  const [showBase, setShowBase] = useState(false);
  const [focusedConflict, setFocusedConflict] = useState(() => matchingInitialDraft?.focusedConflict ?? 0);
  const [expandedClean, setExpandedClean] = useState<Record<string, boolean>>(() => matchingInitialDraft?.expandedClean ?? {});
  const [confirmUnresolved, setConfirmUnresolved] = useState(false);
  const upperScrollRef = useRef<HTMLDivElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (snapshotSignature === loadedSig) {
      if (conflict?.snapshotToken && conflict.snapshotToken !== loadedToken && !externalConflictUpdate) {
        setLoadedToken(conflict.snapshotToken);
      }
      return;
    }
    if (!conflict || conflict.kind !== 'text') {
      setDoc(null);
      setDecisions({});
      setLoadedPath(conflict?.path ?? null);
      setLoadedSig(snapshotSignature);
      setDraftBaseSig(snapshotSignature);
      setLoadedToken(conflict?.snapshotToken);
      setHasDirtyDraft(false);
      setManualEdited(false);
      setExternalConflictUpdate(null);
      return;
    }
    if (loadedPath !== conflict.path || !hasDirtyDraft) {
      if (initialDraft?.hasDirtyDraft) {
        setDoc(initialDraft.doc);
        setDecisions(initialDraft.decisions);
        setLoadedPath(conflict.path);
        setLoadedSig(snapshotSignature);
        setDraftBaseSig(initialDraft.signature);
        setHasDirtyDraft(true);
        setManualEdited(Boolean(initialDraft.manualEdited));
        setFocusedConflict(initialDraft.focusedConflict);
        setExpandedClean(initialDraft.expandedClean);
        setConfirmUnresolved(false);
        if (initialDraft.signature === snapshotSignature) {
          setLoadedToken(conflict.snapshotToken ?? initialDraft.snapshotToken);
          setExternalConflictUpdate(null);
        } else {
          setLoadedToken(initialDraft.snapshotToken);
          setExternalConflictUpdate(conflict);
        }
        return;
      }
      setDoc(buildParsedConflictDoc(conflict));
      setDecisions({});
      setLoadedPath(conflict.path);
      setLoadedSig(snapshotSignature);
      setDraftBaseSig(snapshotSignature);
      setLoadedToken(conflict.snapshotToken);
      setHasDirtyDraft(false);
      setManualEdited(false);
      setExternalConflictUpdate(null);
      setFocusedConflict(0);
      setExpandedClean({});
      setConfirmUnresolved(false);
      return;
    }
    setExternalConflictUpdate(conflict);
    setLoadedSig(snapshotSignature);
  }, [snapshotSignature, loadedSig, loadedToken, loadedPath, hasDirtyDraft, conflict, externalConflictUpdate, initialDraft]);

  useEffect(() => {
    if (!onDraftChange || !loadedPath) return;
    if (!hasDirtyDraft) {
      onDraftChange(loadedPath, null);
      return;
    }
    onDraftChange(loadedPath, {
      signature: draftBaseSig,
      ...(loadedToken ? { snapshotToken: loadedToken } : {}),
      doc,
      decisions,
      hasDirtyDraft,
      manualEdited,
      focusedConflict,
      expandedClean,
    });
  }, [onDraftChange, loadedPath, draftBaseSig, loadedToken, doc, decisions, hasDirtyDraft, manualEdited, focusedConflict, expandedClean]);

  const resultText = useMemo(() => {
    if (!doc) return '';
    return composeConflictResult(doc, decisions);
  }, [doc, decisions]);

  const resultLineCount = useMemo(() => {
    if (!resultText) return 1;
    const lines = resultText.split('\n');
    if (resultText.endsWith('\n')) lines.pop();
    return Math.max(1, lines.length);
  }, [resultText]);

  const remainingCount = useMemo(() => {
    if (!doc) return 0;
    return countRemainingConflicts(doc, decisions);
  }, [doc, decisions]);

  const setBlockChoice = (index: number, choice: ConflictChoice) => {
    setHasDirtyDraft(true);
    setDecisions((prev) => ({ ...prev, [index]: { choice } }));
  };

  const applyAllChoice = (choice: 'current' | 'incoming' | 'unresolved') => {
    if (!doc) return;
    const next: Record<number, ConflictBlockDecision> = {};
    for (const c of doc.conflicts) {
      next[c.index] = { choice };
    }
    setHasDirtyDraft(manualEdited || choice !== 'unresolved');
    setDecisions(next);
  };

  const reloadFromExternalConflict = () => {
    if (!externalConflictUpdate) return;
    const nextSig = computeConflictSnapshotSignature(externalConflictUpdate);
    setDoc(buildParsedConflictDoc(externalConflictUpdate));
    setDecisions({});
    setLoadedSig(nextSig);
    setDraftBaseSig(nextSig);
    setLoadedToken(externalConflictUpdate.snapshotToken);
    setHasDirtyDraft(false);
    setManualEdited(false);
    setExternalConflictUpdate(null);
    setFocusedConflict(0);
    setExpandedClean({});
    setConfirmUnresolved(false);
  };

  const jumpConflict = (delta: -1 | 1) => {
    if (!doc || doc.conflicts.length === 0) return;
    const next = (focusedConflict + delta + doc.conflicts.length) % doc.conflicts.length;
    setFocusedConflict(next);
    const el = upperScrollRef.current?.querySelector<HTMLElement>(`[data-conflict-index="${next}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  };

  const handleCompleteMerge = () => {
    if (!doc || !conflict) return;
    if (remainingCount > 0 || hasConflictMarkers(resultText)) {
      setConfirmUnresolved(true);
      return;
    }
    onResolve({ kind: 'content', content: resultText }, conflict.path, loadedToken ?? conflict.snapshotToken);
  };

  if (effectiveLoading) {
    return (
      <div className="git-canvas-card" aria-busy="true">
        <div className="git-skeleton-list" aria-label="正在加载三路合并冲突">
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
          <p>读取冲突详情失败：{error}</p>
        </div>
      </div>
    );
  }

  if (!conflict) {
    return (
      <div className="git-canvas-card">
        <div className="git-canvas-empty">
          <Icon name="gitMerge" size={40} />
          <p>从左侧选择冲突文件打开三路合并冲突解决器</p>
        </div>
      </div>
    );
  }

  if (conflict.kind === 'binary' || conflict.kind === 'too-large') {
    return (
      <section className="git-merge-card" aria-label={`冲突解决器 ${conflict.path}`}>
        <header className="git-merge-header">
          <div className="git-merge-title-group">
            <span className="git-status-badge status-conflict">U</span>
            <span className="git-diff-path mono" data-selectable>
              {conflict.path}
            </span>
            <span className="badge badge-warning">{CODE_BADGES[conflict.code]}</span>
          </div>
        </header>
        <div className="git-canvas-empty">
          <Icon name="box" size={40} />
          <p>
            {conflict.kind === 'binary'
              ? '二进制文件冲突无法按行融合，请选择要保留的完整文件版本：'
              : '冲突文件超过 1 MiB 渲染上限，请直接选择要检出暂存的版本：'}
          </p>
          <p className="caption muted mono">
            当前版本：{formatBytes(conflict.oursSize)} · 传入版本：{formatBytes(conflict.theirsSize)}
          </p>
          <div className="field-row">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busy}
              onClick={() => onResolve({ kind: 'ours' }, conflict.path, conflict.snapshotToken)}
            >
              采用当前版本并暂存
            </button>
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              disabled={busy}
              onClick={() => onResolve({ kind: 'theirs' }, conflict.path, conflict.snapshotToken)}
            >
              采用传入版本并暂存
            </button>
          </div>
        </div>
      </section>
    );
  }

  // Single-side or Modify/Delete (`AU` / `UA` / `UD` / `DU` / `DD`) specialized resolution view (#14)
  if (doc?.isModifyDelete) {
    const hasBase = conflict.baseText !== null;
    const hasOurs = conflict.oursText !== null;
    const hasTheirs = conflict.theirsText !== null;
    const survivingText = conflict.oursText ?? conflict.theirsText ?? '';
    const keepStrategy: GitResolveStrategy = resolveModifyDeleteKeepStrategy(conflict);
    const canKeep = hasOurs || hasTheirs;

    let badgeText = CODE_BADGES[conflict.code];
    let noticeText: string;
    let previewTitle: string;
    let keepLabel = '保留修改版本并暂存';

    if (hasOurs && !hasTheirs) {
      if (!hasBase || conflict.code === 'AU') {
        badgeText = `${conflict.code} · 当前分支新增`;
        noticeText = '当前分支新增（或保留）了此文件，而传入分支未包含此路径（通常由目录与文件同名冲突引起）。你可以预览下方当前分支内容，选择保留文件或确认删除。';
        previewTitle = '当前分支文件内容预览';
        keepLabel = '保留当前文件并暂存';
      } else {
        badgeText = 'UD · 当前修改·传入删除';
        noticeText = '当前分支修改了此文件，而传入分支删除了此文件。你可以预览下方保留的修改内容，选择保留文件或确认删除。';
        previewTitle = '当前分支修改内容预览';
      }
    } else if (!hasOurs && hasTheirs) {
      if (!hasBase || conflict.code === 'UA') {
        badgeText = `${conflict.code} · 传入分支新增`;
        noticeText = '传入分支新增了此文件，而当前分支未包含此路径（通常由目录与文件同名冲突引起）。你可以预览下方传入分支内容，选择采用传入文件或确认删除。';
        previewTitle = '传入分支文件内容预览';
        keepLabel = '采用传入文件并暂存';
      } else {
        badgeText = 'DU · 当前删除·传入修改';
        noticeText = '当前分支删除了此文件，而传入分支修改了此文件。你可以预览下方保留的修改内容，选择保留文件或确认删除。';
        previewTitle = '传入分支修改内容预览';
      }
    } else {
      badgeText = 'DD · 双方删除';
      noticeText = '当前分支与传入分支均已删除此文件。请确认删除此文件以完成冲突处理。';
      previewTitle = '已删除文件（无保留内容）';
    }

    return (
      <section className="git-merge-card" aria-label={`冲突解决器 ${conflict.path}`}>
        <header className="git-merge-header">
          <div className="git-merge-title-group">
            <span className="git-status-badge status-conflict">U</span>
            <span className="git-diff-path mono" data-selectable>
              {conflict.path}
            </span>
            <span className="badge badge-warning">{badgeText}</span>
          </div>
          <div className="git-merge-toolbar">
            {canKeep && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={busy}
                onClick={() => onResolve(keepStrategy, conflict.path, loadedToken ?? conflict.snapshotToken)}
              >
                <Icon name="check" size={14} />
                {keepLabel}
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm btn-danger"
              disabled={busy}
              onClick={() => onResolve({ kind: 'remove' }, conflict.path, loadedToken ?? conflict.snapshotToken)}
            >
              <Icon name="trash" size={14} />
              确认删除此文件
            </button>
          </div>
        </header>
        <div className="git-merge-md-notice">
          <Icon name="alert" size={16} />
          <span>{noticeText}</span>
        </div>
        <div className="git-merge-lower">
          <div className="git-merge-pane-head">
            <span className="git-merge-pane-title">{previewTitle}</span>
          </div>
          <pre className="git-merge-md-preview mono" data-selectable>
            {survivingText || '（空文件）'}
          </pre>
        </div>
      </section>
    );
  }

  // Unparsed conflict (`-merge` attribute or custom driver left unmerged index stages without conflict markers)
  if (doc?.unparsedConflict) {
    return (
      <section className="git-merge-card" aria-label={`三路合并解决器 ${conflict.path}`}>
        <header className="git-merge-header">
          <div className="git-merge-title-group">
            <span className="git-status-badge status-conflict">U</span>
            <span className="git-diff-path mono" data-selectable>
              {conflict.path}
            </span>
            <span className="badge badge-outline">{CODE_BADGES[conflict.code]}</span>
            <span className="badge badge-warning">未解析到冲突标记 · 需选择版本</span>
          </div>
          <div className="git-merge-toolbar">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busy}
              onClick={() => onResolve({ kind: 'ours' }, conflict.path, conflict.snapshotToken)}
            >
              采用当前版本并暂存
            </button>
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              disabled={busy}
              onClick={() => onResolve({ kind: 'theirs' }, conflict.path, conflict.snapshotToken)}
            >
              采用传入版本并暂存
            </button>
          </div>
        </header>
        <div className="git-merge-md-notice">
          <Icon name="alert" size={16} />
          <span>
            此文件在索引中仍有未合并阶段，但工作树不含标准冲突标记（如配置了 <code>-merge</code> 属性）。请直接选择保留当前版本或传入版本的原始索引内容。
          </span>
        </div>
        <div className="git-merge-upper" data-selectable>
          <div className="git-conflict-columns">
            <div className="git-conflict-side is-current">
              <div className="git-conflict-side-head">
                <span>{conflict.oursLabel}</span>
              </div>
              <pre className="git-merge-md-preview mono">{conflict.oursText || '（空文件）'}</pre>
            </div>
            <div className="git-conflict-side is-incoming">
              <div className="git-conflict-side-head">
                <span>{conflict.theirsLabel}</span>
              </div>
              <pre className="git-merge-md-preview mono">{conflict.theirsText || '（空文件）'}</pre>
            </div>
          </div>
        </div>
      </section>
    );
  }

  const renderConflictBlock = (block: ConflictBlockSegment) => {
    const decision = decisions[block.index];
    const choice = decision?.choice ?? 'unresolved';
    const isFocused = focusedConflict === block.index;
    const hasBase = conflict.baseText !== null || block.baseLines.length > 0;

    return (
      <div
        key={block.id}
        data-conflict-index={block.index}
        className={`git-conflict-block${isFocused ? ' is-focused-conflict' : ''}${choice !== 'unresolved' ? ' is-resolved' : ''}`}
      >
        <div className="git-conflict-block-bar">
          <div className="git-conflict-block-meta">
            <span className="git-conflict-index mono">冲突 #{block.index + 1}</span>
            <span className={`git-conflict-state-pill state-${choice}`}>{CHOICE_LABELS[choice]}</span>
          </div>
          <div className="git-conflict-pills" role="group" aria-label={`冲突 #${block.index + 1} 解决方案`}>
            <button
              type="button"
              className="git-choice-pill"
              aria-pressed={choice === 'current'}
              onClick={() => setBlockChoice(block.index, 'current')}
            >
              采用当前
            </button>
            <button
              type="button"
              className="git-choice-pill"
              aria-pressed={choice === 'incoming'}
              onClick={() => setBlockChoice(block.index, 'incoming')}
            >
              采用传入
            </button>
            <button
              type="button"
              className="git-choice-pill"
              aria-pressed={choice === 'both-current-first'}
              onClick={() => setBlockChoice(block.index, 'both-current-first')}
            >
              保留双方 (当前在前)
            </button>
            <button
              type="button"
              className="git-choice-pill"
              aria-pressed={choice === 'both-incoming-first'}
              onClick={() => setBlockChoice(block.index, 'both-incoming-first')}
            >
              保留双方 (传入在前)
            </button>
          </div>
        </div>

        <div className={`git-conflict-columns${showBase && hasBase ? ' is-three-col' : ''}`}>
          <div className="git-conflict-side is-current">
            <div className="git-conflict-side-head">
              <span>{conflict.oursLabel}</span>
              <span className="mono caption muted">{block.oursLines.length} 行</span>
            </div>
            <div className="git-conflict-code-list mono">
              {block.oursLines.length === 0 ? (
                <div className="git-conflict-empty-lines">（此侧无内容）</div>
              ) : (
                block.oursLines.map((ln, idx) => (
                  <div key={idx} className="git-conflict-code-line">
                    <span className="git-ln">{idx + 1}</span>
                    <span className="git-code">
                      <SyntaxLine
                        text={ln}
                        filePath={conflict.path}
                        highlightText={block.theirsLines[idx]}
                      />
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>

          {showBase && hasBase && (
            <div className="git-conflict-side is-base">
              <div className="git-conflict-side-head">
                <span>共同祖先 (Base)</span>
                <span className="mono caption muted">{block.baseLines.length} 行</span>
              </div>
              <div className="git-conflict-code-list mono">
                {block.baseLines.length === 0 ? (
                  <div className="git-conflict-empty-lines">（Base 无内容）</div>
                ) : (
                  block.baseLines.map((ln, idx) => (
                    <div key={idx} className="git-conflict-code-line">
                      <span className="git-ln">{idx + 1}</span>
                      <span className="git-code">
                        <SyntaxLine text={ln} filePath={conflict.path} />
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          <div className="git-conflict-side is-incoming">
            <div className="git-conflict-side-head">
              <span>{conflict.theirsLabel}</span>
              <span className="mono caption muted">{block.theirsLines.length} 行</span>
            </div>
            <div className="git-conflict-code-list mono">
              {block.theirsLines.length === 0 ? (
                <div className="git-conflict-empty-lines">（此侧无内容）</div>
              ) : (
                block.theirsLines.map((ln, idx) => (
                  <div key={idx} className="git-conflict-code-line">
                    <span className="git-ln">{idx + 1}</span>
                    <span className="git-code">
                      <SyntaxLine
                        text={ln}
                        filePath={conflict.path}
                        highlightText={block.oursLines[idx]}
                      />
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <section className="git-merge-card" aria-label={`三路合并解决器 ${conflict.path}`}>
      <header className="git-merge-header">
        <div className="git-merge-title-group">
          <span className="git-status-badge status-conflict">U</span>
          <span className="git-diff-path mono" data-selectable>
            {conflict.path}
          </span>
          <span className="badge badge-outline">{CODE_BADGES[conflict.code]}</span>
          <span className={`badge ${remainingCount > 0 ? 'badge-warning' : 'badge-accent'}`}>
            {remainingCount > 0 ? `剩余 ${remainingCount} 处冲突` : '全部冲突已解决'}
          </span>
        </div>

        <div className="git-merge-toolbar">
          {doc && doc.conflicts.length > 1 && (
            <div className="git-nav-group" role="group" aria-label="冲突块跳转">
              <button
                type="button"
                className="btn btn-xs btn-ghost btn-icon"
                aria-label="上一处冲突"
                data-hint="定位到上一处冲突块"
                onClick={() => jumpConflict(-1)}
              >
                <Icon name="chevronUp" size={14} />
              </button>
              <span className="caption muted num">
                {focusedConflict + 1}/{doc.conflicts.length}
              </span>
              <button
                type="button"
                className="btn btn-xs btn-ghost btn-icon"
                aria-label="下一处冲突"
                data-hint="定位到下一处冲突块"
                onClick={() => jumpConflict(1)}
              >
                <Icon name="chevronDown" size={14} />
              </button>
            </div>
          )}

          <button
            type="button"
            className="btn btn-xs btn-secondary"
            disabled={busy}
            onClick={() => applyAllChoice('current')}
          >
            全部采用当前
          </button>
          <button
            type="button"
            className="btn btn-xs btn-secondary"
            disabled={busy}
            onClick={() => applyAllChoice('incoming')}
          >
            全部采用传入
          </button>
          {conflict.baseText !== null && (
            <button
              type="button"
              className="chip"
              aria-pressed={showBase}
              onClick={() => setShowBase((v) => !v)}
            >
              Base 对照
            </button>
          )}
          <button
            type="button"
            className="btn btn-xs btn-ghost"
            disabled={busy}
            onClick={() => applyAllChoice('unresolved')}
          >
            重置
          </button>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={busy || !doc || Boolean(externalConflictUpdate)}
            onClick={handleCompleteMerge}
          >
            <Icon name="check" size={14} />
            完成合并并暂存
          </button>
        </div>
      </header>

      {externalConflictUpdate && (
        <div className="git-merge-md-notice" role="alert">
          <Icon name="alert" size={16} />
          <span>检测到此冲突文件已在外部更新，为避免覆盖你未保存的合并草稿，请先选择如何处理：</span>
          <div className="field-row">
            <button type="button" className="btn btn-xs btn-primary" onClick={reloadFromExternalConflict}>
              加载最新外部内容
            </button>
            <button
              type="button"
              className="btn btn-xs btn-secondary"
              onClick={() => {
                setLoadedToken(externalConflictUpdate.snapshotToken);
                setExternalConflictUpdate(null);
              }}
            >
              保留当前草稿
            </button>
          </div>
        </div>
      )}

      <div ref={upperScrollRef} className="git-merge-upper" data-selectable>
        {doc?.segments.map((seg) => {
          if (seg.kind === 'conflict') return renderConflictBlock(seg);
          if (seg.lines.length <= 4 || expandedClean[seg.id]) {
            return (
              <div key={seg.id} className="git-merge-clean-lines mono">
                {seg.lines.map((ln, idx) => (
                  <div key={idx} className="git-merge-clean-row">
                    <span className="git-code">
                      <SyntaxLine text={ln} filePath={conflict.path} />
                    </span>
                  </div>
                ))}
              </div>
            );
          }
          return (
            <div key={seg.id} className="git-diff-fold-bar">
              <button
                type="button"
                className="git-fold-btn"
                onClick={() => setExpandedClean((prev) => ({ ...prev, [seg.id]: true }))}
              >
                <Icon name="chevronDown" size={12} />
                展开 {seg.lines.length} 行无冲突上下文代码
              </button>
            </div>
          );
        })}
      </div>

      <div className="git-merge-lower">
        <div className="git-merge-pane-head">
          <span className="git-merge-pane-title">
            合并结果 (Result) — 上方点选实时同步，也可直接在下方手动编辑融合代码
          </span>
          <span className="caption muted mono">{resultLineCount} 行</span>
        </div>
        <div className="git-merge-result-editor">
          <div ref={gutterRef} className="git-merge-result-gutter mono" aria-hidden="true">
            {Array.from({ length: resultLineCount }, (_, i) => (
              <div key={i} className="git-merge-gutter-ln">
                {i + 1}
              </div>
            ))}
          </div>
          <textarea
            className="git-merge-textarea mono"
            aria-label="合并结果代码编辑器"
            spellCheck={false}
            value={resultText}
            onScroll={(e) => {
              if (gutterRef.current) gutterRef.current.scrollTop = e.currentTarget.scrollTop;
            }}
            onChange={(e) => {
              if (!doc) return;
              const next = applyManualResultEdit(doc, decisions, e.target.value);
              setHasDirtyDraft(true);
              setManualEdited(true);
              setDoc(next.doc);
              setDecisions(next.decisions);
            }}
          />
        </div>
      </div>

      {confirmUnresolved && (
        <Dialog
          title="合并结果中仍有未决冲突标记"
          description="当前合并结果仍包含未选择的冲突块或 <<<<<<< 冲突标记。确定仍要将当前文本写回文件并暂存为已解决吗？"
          onClose={() => setConfirmUnresolved(false)}
          footer={
            <>
              <button type="button" className="btn btn-sm btn-ghost" data-close onClick={() => setConfirmUnresolved(false)}>
                返回继续处理
              </button>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={() => {
                  setConfirmUnresolved(false);
                  onResolve({ kind: 'content', content: resultText }, conflict.path, loadedToken ?? conflict.snapshotToken);
                }}
              >
                仍然写回并暂存
              </button>
            </>
          }
        />
      )}
    </section>
  );
}
