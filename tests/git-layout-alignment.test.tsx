import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { renderToStaticMarkup } from 'react-dom/server';
import type { GitChanges, GitCommitFileEntry, GitConflictDetail, GitStatus } from '../src/contracts/git';
import {
  buildCompactChangeTree,
  GitChangesSidebar,
  GitReadOnlyFileList,
  GitViewTabBar,
} from '../src/renderer/pages/git-changes';
import {
  computeConflictSnapshotSignature,
  GitMergeEditor,
  resolveModifyDeleteKeepStrategy,
  type GitMergeEditorProps,
} from '../src/renderer/pages/git-merge-editor';
import { GitDiffView } from '../src/renderer/pages/git-diff-view';
import { GitStashDetailCanvas, GitStashesSidebar } from '../src/renderer/pages/git-history';

type ElementNode = DefaultTreeAdapterMap['element'];
type ChildNode = DefaultTreeAdapterMap['childNode'];

function isElement(node: ChildNode): node is ElementNode {
  return 'tagName' in node;
}

function getAttr(el: ElementNode, name: string): string | undefined {
  return el.attrs.find((attr) => attr.name === name)?.value;
}

function hasClass(el: ElementNode, cls: string): boolean {
  return (getAttr(el, 'class') ?? '').split(/\s+/).includes(cls);
}

function textContent(node: ChildNode): string {
  if ('value' in node) return node.value;
  if ('childNodes' in node) return node.childNodes.map(textContent).join('');
  return '';
}

function findElements(nodes: ChildNode[], predicate: (el: ElementNode) => boolean): ElementNode[] {
  const found: ElementNode[] = [];
  for (const node of nodes) {
    if (isElement(node)) {
      if (predicate(node)) found.push(node);
      found.push(...findElements(node.childNodes, predicate));
    }
  }
  return found;
}

const sampleStatus: Extract<GitStatus, { state: 'ready' }> = {
  state: 'ready',
  repositoryId: '5ed00000-0000-4000-8000-000000000001',
  branch: 'main',
  head: '2886efb',
  upstream: 'origin/main',
  ahead: 1,
  behind: 0,
  dirty: true,
  untracked: 1,
  conflicted: ['src/core/merge.ts'],
  inProgress: 'cherry-pick',
};

const sampleChanges: GitChanges = {
  repositoryId: '5ed00000-0000-4000-8000-000000000001',
  conflicted: [
    { path: 'src/core/merge.ts', code: 'UU', baseMode: '100644', oursMode: '100644', theirsMode: '100644', worktreeMode: '100644' },
  ],
  staged: [
    { path: 'src/renderer/pages/deep/nested/view.tsx', oldPath: null, status: 'A', score: null, untracked: false, modeChanged: false },
    { path: 'src/renderer/pages/git.tsx', oldPath: 'src/renderer/pages/legacy-git.tsx', status: 'R', score: 96, untracked: false, modeChanged: false },
  ],
  unstaged: [
    { path: 'README.md', oldPath: null, status: 'M', score: null, untracked: false, modeChanged: false },
    { path: 'docs/guide.md', oldPath: null, status: 'U', score: null, untracked: true, modeChanged: false },
    { path: 'scripts/local-dev.sh', oldPath: null, status: 'U', score: null, untracked: true, modeChanged: false },
  ],
};

describe('Git Workbench V2 peer icon tabs, tooltips, local-ignore grouping and CSS guardrails', () => {
  it('folds single-child directories into compact a/b/c chains in buildCompactChangeTree', () => {
    const tree = buildCompactChangeTree(sampleChanges.staged);
    assert.equal(tree.length, 1);
    assert.equal(tree[0]?.kind, 'dir');
    if (tree[0]?.kind === 'dir') {
      assert.equal(tree[0].label, 'src/renderer/pages');
      const childDirs = tree[0].children.filter((n) => n.kind === 'dir');
      const childFiles = tree[0].children.filter((n) => n.kind === 'file');
      assert.equal(childDirs.length, 1);
      assert.equal(childDirs[0]?.label, 'deep/nested');
      assert.equal(childFiles.length, 1);
      assert.equal(childFiles[0]?.entry.path, 'src/renderer/pages/git.tsx');
    }
  });

  it('renders 5 peer icon tabs with accessible names, counts, data-hint and zero blocking title attributes', () => {
    const html = renderToStaticMarkup(
      <GitViewTabBar
        activeTab="stashes"
        changeCount={4}
        hasConflicts
        stashCount={3}
        commitCount={12}
        hasOutput
        onSelectTab={() => {}}
      />,
    );
    const fragment = parseFragment(html);
    const tabs = findElements(fragment.childNodes, (el) => getAttr(el, 'role') === 'tab');
    assert.equal(tabs.length, 5, 'expected 5 peer icon tabs');
    for (const tab of tabs) {
      assert.ok(getAttr(tab, 'aria-label'), 'every icon tab must expose aria-label');
      assert.ok(getAttr(tab, 'data-hint'), 'every icon tab must expose data-hint for top-layer tooltip');
      assert.equal(getAttr(tab, 'title'), undefined, 'icon tab must not carry native title that blocks icon-button-hint');
    }
    const selectedTabs = tabs.filter((t) => getAttr(t, 'aria-selected') === 'true');
    assert.equal(selectedTabs.length, 1);
    assert.match(getAttr(selectedTabs[0]!, 'aria-label') ?? '', /Stash/);
  });

  it('renders Changes sidebar with local-ignore isolation, alert breakthrough, formatting-only tag, and tooltip-clean icon buttons', () => {
    const ignored = new Set(['scripts/local-dev.sh', 'src/core/merge.ts']);
    const fmtOnly = new Set(['README.md']);

    for (const viewMode of ['list', 'tree'] as const) {
      const html = renderToStaticMarkup(
        <GitChangesSidebar
          status={sampleStatus}
          changes={sampleChanges}
          viewMode={viewMode}
          filter=""
          commitMessage="feat: workbench"
          amend={false}
          busy={false}
          selectedFile={{ section: 'staged', path: 'src/renderer/pages/git.tsx' }}
          locallyIgnoredPaths={ignored}
          blockedIgnoredPaths={new Set()}
          formattingOnlyPaths={fmtOnly}
          onFilterChange={() => {}}
          onViewModeChange={() => {}}
          onCommitMessageChange={() => {}}
          onToggleAmend={() => {}}
          onCommit={() => {}}
          onCommitAndPush={() => {}}
          onSelectFile={() => {}}
          onStagePaths={() => {}}
          onStageAll={() => {}}
          onUnstagePaths={() => {}}
          onUnstageAll={() => {}}
          onRequestDiscardPaths={() => {}}
          onRequestDiscardAll={() => {}}
          onCopyPath={() => {}}
          onToggleLocalIgnorePath={() => {}}
          onOpenLocalIgnoreDialog={() => {}}
          onContinueOperation={() => {}}
          onSkipOperation={() => {}}
          onAbortOperation={() => {}}
        />,
      );
      const fragment = parseFragment(html);
      const rows = findElements(fragment.childNodes, (el) => hasClass(el, 'git-change-row'));
      // `scripts/local-dev.sh` is collapsed in "已本地忽略 (1)" by default, while conflicted `src/core/merge.ts` breaks through!
      assert.equal(rows.length, 5, `expected 5 visible rows (conflicted breakthrough + 2 staged + 2 non-ignored unstaged) in ${viewMode}`);

      for (const row of rows) {
        const badges = findElements(row.childNodes, (el) => hasClass(el, 'git-status-badge'));
        assert.equal(badges.length, 1);
        assert.ok(getAttr(badges[0]!, 'data-hint'), 'status badge must carry data-hint');
        const elementChildren = row.childNodes.filter(isElement);
        assert.ok(hasClass(elementChildren.at(-1)!, 'git-status-badge'), 'status badge must be rightmost slot');
      }

      // Formatting-only tag appears on README.md
      const fmtBadges = findElements(fragment.childNodes, (el) => hasClass(el, 'git-fmt-only-pill'));
      assert.equal(fmtBadges.length, 1);

      // Local-ignore breakthrough tag appears on conflicted `src/core/merge.ts`
      const breakthroughBadges = findElements(fragment.childNodes, (el) => hasClass(el, 'git-ignore-alert-pill'));
      assert.equal(breakthroughBadges.length, 1);

      // Zero icon-only buttons carry `title` (so `installIconButtonHints` always triggers)
      const iconBtns = findElements(
        fragment.childNodes,
        (el) => el.tagName === 'button' && !/[\p{L}\p{N}]/u.test(textContent(el)),
      );
      assert.ok(iconBtns.length > 0);
      for (const btn of iconBtns) {
        assert.ok(getAttr(btn, 'aria-label') || getAttr(btn, 'data-hint'), 'icon button must have aria-label or data-hint');
        assert.equal(getAttr(btn, 'title'), undefined, `icon button "${getAttr(btn, 'aria-label')}" must not set native title`);
      }

      // Zero nested buttons & zero inline style attributes
      const nestedButtons = findElements(
        fragment.childNodes,
        (el) => el.tagName === 'button' && findElements(el.childNodes, (inner) => inner.tagName === 'button').length > 0,
      );
      assert.equal(nestedButtons.length, 0);
      const inlineStyled = findElements(fragment.childNodes, (el) => getAttr(el, 'style') !== undefined);
      assert.equal(inlineStyled.length, 0);
    }
  });

  it('renders GitReadOnlyFileList master-detail file list in List and Tree modes with right-aligned badges', () => {
    const files: GitCommitFileEntry[] = [
      { path: 'src/engine/processor.ts', oldPath: null, status: 'M', score: null },
      { path: 'src/modern-service.ts', oldPath: 'src/legacy-name.ts', status: 'R', score: 96 },
    ];
    for (const mode of ['list', 'tree'] as const) {
      const html = renderToStaticMarkup(
        <GitReadOnlyFileList
          title="暂存变更文件"
          files={files}
          selectedPath="src/engine/processor.ts"
          viewMode={mode}
          onViewModeChange={() => {}}
          onSelectPath={() => {}}
          onCopyPath={() => {}}
        />,
      );
      const fragment = parseFragment(html);
      const rows = findElements(fragment.childNodes, (el) => hasClass(el, 'git-change-row'));
      assert.equal(rows.length, 2);
    }
  });

  it('enforces AGENTS.md zero single-side color bars and non-zero collapsible body top padding across git.css', () => {
    const css = readFileSync('src/renderer/pages/git.css', 'utf8');
    assert.doesNotMatch(css, /border-(left|right|top|bottom)\s*:\s*[^;]*(var\(--(primary|accent|warning|destructive|success|ring)|oklch)/);
    assert.doesNotMatch(css, /box-shadow\s*:\s*inset\s+[1-9][0-9]*px\s+0/);
    assert.doesNotMatch(css, /box-shadow\s*:\s*inset\s+-[1-9][0-9]*px\s+0/);
    assert.doesNotMatch(css, /box-shadow\s*:\s*inset\s+0\s+[1-9][0-9]*px/);
    assert.doesNotMatch(css, /box-shadow\s*:\s*inset\s+0\s+-[1-9][0-9]*px/);
    assert.doesNotMatch(css, /\.git-drawer-body\s*\{\s*padding:\s*0\s/);
  });

  it('R-07: GitMergeEditor shows loading state instead of stale conflict A when expectedPath switches to B', () => {
    const conflictA: GitConflictDetail = {
      kind: 'text',
      path: 'src/file-a.ts',
      code: 'UU',
      oursLabel: '当前分支 (main)',
      theirsLabel: '传入分支',
      baseText: 'const x = 0;\n',
      oursText: 'const x = 1;\n',
      theirsText: 'const x = 2;\n',
      worktreeText: '<<<<<<< HEAD\nconst x = 1;\n=======\nconst x = 2;\n>>>>>>> incoming\n',
    };
    const staleWhileSwitchingHtml = renderToStaticMarkup(
      <GitMergeEditor
        {...({
          conflict: conflictA,
          expectedPath: 'src/file-b.ts',
          loading: false,
          onResolve: () => {},
        } as GitMergeEditorProps & { expectedPath?: string })}
      />,
    );
    assert.doesNotMatch(staleWhileSwitchingHtml, /完成合并并暂存/, 'must not allow submitting stale conflict A while switching to B');
    assert.doesNotMatch(staleWhileSwitchingHtml, /src\/file-a\.ts/, 'must not display file A header when expectedPath is file B');
  });

  it('G17: GitMergeEditor renders explicit ours/theirs version picker when unmerged file has zero conflict markers', () => {
    const markerlessConflict: GitConflictDetail = {
      kind: 'text',
      path: 'src/no-markers.txt',
      code: 'UU',
      oursLabel: '当前分支 (main)',
      theirsLabel: '传入分支 (feat)',
      baseText: 'base\n',
      oursText: 'ours-only\n',
      theirsText: 'theirs-only\n',
      worktreeText: 'ours-only\n',
    };
    const html = renderToStaticMarkup(
      <GitMergeEditor conflict={markerlessConflict} loading={false} onResolve={() => {}} />,
    );
    assert.doesNotMatch(html, /全部冲突已解决/, 'must not falsely claim conflict is resolved when 0 markers were parsed');
    assert.match(html, /采用当前版本并暂存/);
    assert.match(html, /采用传入版本并暂存/);
  });

  it('G07: computeConflictSnapshotSignature distinguishes equal-length external edits (header vs HEADER)', () => {
    const base: GitConflictDetail = {
      kind: 'text',
      path: 'src/conflict.ts',
      code: 'UU',
      oursLabel: '当前分支',
      theirsLabel: '传入分支',
      baseText: 'header\nbody\n',
      oursText: 'header\nours\n',
      theirsText: 'header\ntheirs\n',
      worktreeText: 'header\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> side\n',
    };
    const sameLengthEdited: GitConflictDetail = {
      ...base,
      worktreeText: 'HEADER\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> side\n',
    };
    assert.equal(base.worktreeText?.length, sameLengthEdited.worktreeText?.length);
    assert.notEqual(
      computeConflictSnapshotSignature(base),
      computeConflictSnapshotSignature(sameLengthEdited),
      'equal-length external conflict edits must produce distinct snapshot signatures',
    );
  });

  it('R3-Line33: GitDiffView hides hunk patch actions when file mode involves symlink (120000) or submodule (160000)', () => {
    const html = renderToStaticMarkup(
      <GitDiffView
        diff={{
          kind: 'text',
          oldPath: 'current-link',
          newPath: 'current-link',
          oldText: 'plain-file-body\n',
          newText: '../target-path',
          status: 'M',
          modeChanged: true,
          oldMode: '100644',
          newMode: '120000',
        }}
        scope="unstaged"
        mode="inline"
        ignoreWhitespace={false}
        onModeChange={() => {}}
        onIgnoreWhitespaceChange={() => {}}
        onStageFile={() => {}}
        onDiscardFile={() => {}}
        onStageHunk={() => {}}
        onDiscardHunk={() => {}}
        onStageSelectedLines={() => {}}
      />,
    );
    assert.doesNotMatch(html, /暂存此块/, 'type-change to symlink must not offer partial hunk staging that would write a 100644 file');
    assert.match(html, /暂存文件/, 'whole-file stage action remains available');
  });

  it('R4-#18: Modify/Delete conflict keep-modified button resolves via stage side (`ours` / `theirs`) rather than overwriting submodule directory with text', () => {
    assert.deepEqual(
      resolveModifyDeleteKeepStrategy({
        code: 'UD',
        oursText: 'Subproject commit 1111111111111111111111111111111111111111\n',
        theirsText: null,
      }),
      { kind: 'ours' },
    );
    assert.deepEqual(
      resolveModifyDeleteKeepStrategy({
        code: 'DU',
        oursText: null,
        theirsText: 'Subproject commit 2222222222222222222222222222222222222222\n',
      }),
      { kind: 'theirs' },
    );
  });

  it('R8-#14: distinguishes AU, UA, UD, and DU conflict descriptions, badges, preview titles, and keep strategies by actual present stages', () => {
    // AU (`dir~HEAD` with only stage 2 `oursText`, `baseText: null`, `theirsText: null`)
    const auHtml = renderToStaticMarkup(
      <GitMergeEditor
        conflict={{
          kind: 'text',
          path: 'dir~HEAD',
          code: 'AU',
          oursLabel: '当前分支 (main)',
          theirsLabel: '传入分支 (Incoming)',
          baseText: null,
          oursText: 'ours\n',
          theirsText: null,
          worktreeText: 'ours\n',
          snapshotToken: 'tok-au',
        }}
        onResolve={() => {}}
      />,
    );
    assert.doesNotMatch(auHtml, /当前分支删除了此文件/, '#14: AU must NEVER claim current branch deleted the file');
    assert.match(auHtml, /当前分支新增|当前分支保留/, '#14: AU must state current branch added/kept the file');
    assert.match(auHtml, /当前分支文件内容预览/, '#14: AU preview header must identify current branch');
    assert.deepEqual(
      resolveModifyDeleteKeepStrategy({ code: 'AU', oursText: 'ours\n', theirsText: null }),
      { kind: 'ours' },
    );

    // UA (only stage 3 `theirsText`, `baseText: null`, `oursText: null`)
    const uaHtml = renderToStaticMarkup(
      <GitMergeEditor
        conflict={{
          kind: 'text',
          path: 'incoming-only.txt',
          code: 'UA',
          oursLabel: '当前分支 (main)',
          theirsLabel: '传入分支 (Incoming)',
          baseText: null,
          oursText: null,
          theirsText: 'theirs\n',
          worktreeText: 'theirs\n',
          snapshotToken: 'tok-ua',
        }}
        onResolve={() => {}}
      />,
    );
    assert.doesNotMatch(uaHtml, /传入分支删除了此文件/, '#14: UA must NEVER claim incoming branch deleted the file');
    assert.match(uaHtml, /传入分支新增/, '#14: UA must state incoming branch added the file');
    assert.match(uaHtml, /传入分支文件内容预览/, '#14: UA preview header must identify incoming branch');
    assert.deepEqual(
      resolveModifyDeleteKeepStrategy({ code: 'UA', oursText: null, theirsText: 'theirs\n' }),
      { kind: 'theirs' },
    );
  });

  it('R9-#14: describes AU (`theirsMode=000000`) and UA (`oursMode=000000`) conflict list rows by actual present stages without mentioning missing side modification', () => {
    const auUaChanges: GitChanges = {
      repositoryId: '5ed00000-0000-4000-8000-000000000001',
      conflicted: [
        { path: 'dir~HEAD', code: 'AU', baseMode: '000000', oursMode: '100644', theirsMode: '000000', worktreeMode: '100644' },
        { path: 'incoming~side', code: 'UA', baseMode: '000000', oursMode: '000000', theirsMode: '100644', worktreeMode: '100644' },
      ],
      staged: [],
      unstaged: [],
    };
    const sidebarHtml = renderToStaticMarkup(
      <GitChangesSidebar
        status={sampleStatus}
        changes={auUaChanges}
        viewMode="list"
        filter=""
        commitMessage=""
        amend={false}
        busy={false}
        selectedFile={{ section: 'conflicted', path: 'dir~HEAD' }}
        locallyIgnoredPaths={new Set()}
        blockedIgnoredPaths={new Set()}
        formattingOnlyPaths={new Set()}
        onFilterChange={() => {}}
        onViewModeChange={() => {}}
        onCommitMessageChange={() => {}}
        onToggleAmend={() => {}}
        onCommit={() => {}}
        onCommitAndPush={() => {}}
        onSelectFile={() => {}}
        onStagePaths={() => {}}
        onStageAll={() => {}}
        onUnstagePaths={() => {}}
        onUnstageAll={() => {}}
        onRequestDiscardPaths={() => {}}
        onRequestDiscardAll={() => {}}
        onCopyPath={() => {}}
        onToggleLocalIgnorePath={() => {}}
        onOpenLocalIgnoreDialog={() => {}}
        onContinueOperation={() => {}}
        onSkipOperation={() => {}}
        onAbortOperation={() => {}}
      />,
    );
    assert.doesNotMatch(sidebarHtml, /传入修改/, '#14: AU without stage 3 must NEVER hint incoming modification');
    assert.doesNotMatch(sidebarHtml, /当前修改/, '#14: UA without stage 2 must NEVER hint current modification');
    assert.match(sidebarHtml, /当前分支新增/, '#14: AU list row must describe current branch addition');
    assert.match(sidebarHtml, /传入分支新增/, '#14: UA list row must describe incoming branch addition');
  });

  it('R10-#6: restores cached manual merge draft and block choices when GitMergeEditor remounts for a previously edited conflict file', () => {
    const alphaConflict = {
      kind: 'text' as const,
      path: 'alpha.txt',
      code: 'UU' as const,
      oursLabel: '当前分支 (main)',
      theirsLabel: '传入分支 (side)',
      baseText: 'alpha=base\n',
      oursText: 'alpha=ours\n',
      theirsText: 'alpha=theirs\n',
      worktreeText: '<<<<<<< HEAD\nalpha=ours\n=======\nalpha=theirs\n>>>>>>> side\n',
      snapshotToken: 'tok-alpha-1',
    };
    const draftHtml = renderToStaticMarkup(
      <GitMergeEditor
        conflict={alphaConflict}
        initialDraft={{
          signature: [
            alphaConflict.path,
            alphaConflict.code,
            alphaConflict.baseText,
            alphaConflict.oursText,
            alphaConflict.theirsText,
            alphaConflict.worktreeText,
          ].join('\x01'),
          snapshotToken: 'tok-alpha-1',
          doc: {
            code: 'UU',
            isModifyDelete: false,
            unparsedConflict: false,
            eol: '\n',
            trailingNewline: true,
            oursTrailingNewline: true,
            theirsTrailingNewline: true,
            segments: [
              {
                kind: 'conflict',
                id: 'conflict-0',
                index: 0,
                oursLabel: 'HEAD',
                theirsLabel: 'side',
                baseLines: ['alpha=base'],
                oursLines: ['alpha=ours'],
                theirsLines: ['alpha=theirs'],
                oursEols: ['\n'],
                theirsEols: ['\n'],
                hasDiff3Base: true,
                markerSize: 7,
              },
            ],
            conflicts: [
              {
                kind: 'conflict',
                id: 'conflict-0',
                index: 0,
                oursLabel: 'HEAD',
                theirsLabel: 'side',
                baseLines: ['alpha=base'],
                oursLines: ['alpha=ours'],
                theirsLines: ['alpha=theirs'],
                oursEols: ['\n'],
                theirsEols: ['\n'],
                hasDiff3Base: true,
                markerSize: 7,
              },
            ],
          },
          decisions: { 0: { choice: 'manual', manualLines: ['alpha=hand-crafted-draft'] } },
          hasDirtyDraft: true,
          focusedConflict: 0,
          expandedClean: {},
        }}
        onResolve={() => {}}
      />,
    );
    assert.match(draftHtml, /手动已编辑/, '#6: remounted editor must restore manual badge');
    assert.match(draftHtml, /alpha=hand-crafted-draft/, '#6: remounted editor must restore manual textarea draft');
  });

  it('GIT-R38: renders Stash sync pills, clean-synced action, diff-only file filter, and current-worktree comparison canvas', () => {
    const sampleStashes = [
      {
        index: 0,
        ref: 'stash@{0}',
        hash: '1'.repeat(40),
        date: '2026-11-29T06:00:00.000Z',
        branch: 'main',
        subject: 'WIP on main: conflict draft',
        sync: { state: 'conflict' as const, totalFiles: 1, syncedFiles: 0, pendingFiles: 0, conflictFiles: 1 },
      },
      {
        index: 1,
        ref: 'stash@{1}',
        hash: '2'.repeat(40),
        date: '2026-11-29T05:00:00.000Z',
        branch: 'main',
        subject: 'WIP on main: partial work',
        sync: { state: 'partial' as const, totalFiles: 2, syncedFiles: 1, pendingFiles: 1, conflictFiles: 0 },
      },
      {
        index: 2,
        ref: 'stash@{2}',
        hash: '3'.repeat(40),
        date: '2026-11-29T04:00:00.000Z',
        branch: 'main',
        subject: 'WIP on main: already restored',
        sync: { state: 'synced' as const, totalFiles: 2, syncedFiles: 2, pendingFiles: 0, conflictFiles: 0 },
      },
    ];

    const sidebarHtml = renderToStaticMarkup(
      <GitStashesSidebar
        stashes={sampleStashes}
        preview={{
          index: 1,
          files: [
            { path: 'src/done.ts', oldPath: null, status: 'M', score: null, syncState: 'synced' },
            { path: 'src/todo.ts', oldPath: null, status: 'M', score: null, syncState: 'pending' },
          ],
          sync: sampleStashes[1]!.sync,
          diff: null,
        }}
        selectedIndex={1}
        selectedPath="src/done.ts"
        viewMode="list"
        canPush={false}
        busy={false}
        onViewModeChange={() => {}}
        onPushStash={async () => false}
        onSelectStash={() => {}}
        onSelectPath={() => {}}
        onApplyStash={() => {}}
        onPopStash={() => {}}
        onDropStash={() => {}}
        onDropSyncedStashes={() => {}}
        onCopyPath={() => {}}
      />,
    );
    assert.match(sidebarHtml, /清理已一致 \(1\)/, 'must display batch clean button counting synced stashes');
    assert.match(sidebarHtml, /已一致/, 'must render synced badge on stash row and synced file row');
    assert.match(sidebarHtml, /剩 1 项不同/, 'must render partial remaining badge on partial stash row');
    assert.match(sidebarHtml, /冲突差异/, 'must render conflict badge on conflicting stash row');
    assert.match(sidebarHtml, /只看差异 \(1\)/, 'must render diff-only filter chip when mixed synced/unsynced files exist');

    const syncedCanvasHtml = renderToStaticMarkup(
      <GitStashDetailCanvas
        stash={sampleStashes[2]}
        preview={{
          index: 2,
          files: [{ path: 'src/done.ts', oldPath: null, status: 'M', score: null, syncState: 'synced' }],
          sync: sampleStashes[2]!.sync,
          fileSyncState: 'synced',
          diff: {
            kind: 'text',
            oldPath: 'src/done.ts',
            newPath: 'src/done.ts',
            oldText: 'export const ok = true;\n',
            newText: 'export const ok = true;\n',
            status: 'M',
            modeChanged: false,
            oldMode: '100644',
            newMode: '100644',
          },
        }}
        selectedPath="src/done.ts"
        compareMode="current"
        loading={false}
        busy={false}
        diffMode="inline"
        ignoreWhitespace={false}
        onCompareModeChange={() => {}}
        onDiffModeChange={() => {}}
        onIgnoreWhitespaceChange={() => {}}
        onApply={() => {}}
        onPop={() => {}}
        onRequestDrop={() => {}}
      />,
    );
    assert.match(syncedCanvasHtml, /对比当前/, 'must render current-worktree compare segment');
    assert.match(syncedCanvasHtml, /原始暂存/, 'must render original base compare segment');
    assert.match(syncedCanvasHtml, /丢弃此项/, 'must offer direct safe drop button when stash is completely synced');
    assert.match(syncedCanvasHtml, /该文件的暂存改动已在当前工作区生效，无剩余差异/, 'must explain zero remaining diff');
    assert.match(syncedCanvasHtml, /查看原始暂存改动/, 'must offer quick switch to inspect historical stash diff');

    // Review #11: Missing 0-byte `.gitkeep` (`fileSyncState: 'pending'`, `status: 'A'`) must NEVER claim it is already synced!
    const missingEmptyCanvasHtml = renderToStaticMarkup(
      <GitStashDetailCanvas
        stash={sampleStashes[0]}
        preview={{
          index: 0,
          files: [{ path: '.gitkeep', oldPath: null, status: 'A', score: null, syncState: 'pending' }],
          sync: { state: 'partial', totalFiles: 1, syncedFiles: 0, pendingFiles: 1, conflictFiles: 0 },
          fileSyncState: 'pending',
          diff: {
            kind: 'text',
            oldPath: '.gitkeep',
            newPath: '.gitkeep',
            oldText: '',
            newText: '',
            status: 'A',
            modeChanged: false,
            oldMode: null,
            newMode: '100644',
          },
        }}
        selectedPath=".gitkeep"
        compareMode="current"
        loading={false}
        busy={false}
        diffMode="inline"
        ignoreWhitespace={false}
        onCompareModeChange={() => {}}
        onDiffModeChange={() => {}}
        onIgnoreWhitespaceChange={() => {}}
        onApply={() => {}}
        onPop={() => {}}
      />,
    );
    assert.doesNotMatch(missingEmptyCanvasHtml, /已在当前工作区生效/, '#11: pending empty file must never claim synced');
    assert.match(missingEmptyCanvasHtml, /待恢复新增空文件/, '#11: must explicitly state empty file is pending creation');
  });

  it('disables AI commit message generator when staged is empty (unless Amend), supports stop & restore states, and keeps zero inline styles', () => {
    const emptyStagedChanges: GitChanges = {
      repositoryId: sampleChanges.repositoryId,
      ignoreCase: false,
      conflicted: [],
      staged: [],
      unstaged: [{ path: 'src/dirty.ts', oldPath: null, status: 'M', score: null, untracked: false, modeChanged: false }],
    };

    const baseProps = {
      status: { ...sampleStatus, conflicted: [] },
      viewMode: 'list' as const,
      filter: '',
      commitMessage: '',
      amend: false,
      busy: false,
      onFilterChange: () => {},
      onViewModeChange: () => {},
      onCommitMessageChange: () => {},
      onToggleAmend: () => {},
      onCommit: () => {},
      onCommitAndPush: () => {},
      onGenerateCommitMessage: () => {},
      onCancelCommitMessage: () => {},
      onRestoreCommitDraft: () => {},
      onSelectFile: () => {},
      onStagePaths: () => {},
      onStageAll: () => {},
      onUnstagePaths: () => {},
      onUnstageAll: () => {},
      onRequestDiscardPaths: () => {},
      onRequestDiscardAll: () => {},
      onCopyPath: () => {},
      onContinueOperation: () => {},
      onSkipOperation: () => {},
      onAbortOperation: () => {},
    };

    // 1. Empty staged & amend=false -> disabled with clear hint
    const emptyHtml = renderToStaticMarkup(<GitChangesSidebar {...baseProps} changes={emptyStagedChanges} />);
    const emptyFrag = parseFragment(emptyHtml);
    const disabledBtn = findElements(emptyFrag.childNodes, (el) => hasClass(el, 'git-ai-commit-btn'))[0];
    assert.ok(disabledBtn, 'must render .git-ai-commit-btn');
    assert.equal(getAttr(disabledBtn, 'disabled'), '', 'AI button must be disabled when staged is empty and amend is false');
    assert.match(emptyHtml, /暂存区为空/, 'must explain why AI generation is disabled when staged is empty');

    // 2. Empty staged & amend=true (with non-null HEAD) -> enabled
    const amendFrag = parseFragment(
      renderToStaticMarkup(<GitChangesSidebar {...baseProps} changes={emptyStagedChanges} amend={true} />),
    );
    const amendBtn = findElements(amendFrag.childNodes, (el) => hasClass(el, 'git-ai-commit-btn'))[0];
    assert.ok(amendBtn);
    assert.equal(getAttr(amendBtn, 'disabled'), undefined, 'AI button must enable when Amend is checked on non-empty repo');

    // 3. Non-empty staged (even when search filter hides staged items) + draft restore visible
    const stagedChanges: GitChanges = {
      ...emptyStagedChanges,
      staged: [{ path: 'src/core/git-commit-message.ts', oldPath: null, status: 'A', score: null, untracked: false, modeChanged: false }],
    };
    const stagedFrag = parseFragment(
      renderToStaticMarkup(
        <GitChangesSidebar
          {...baseProps}
          changes={stagedChanges}
          filter="no-match-filter"
          commitMessage="feat(git): add ai commit generator"
          canRestoreCommitDraft={true}
        />,
      ),
    );
    const stagedBtn = findElements(stagedFrag.childNodes, (el) => hasClass(el, 'git-ai-commit-btn'))[0];
    assert.ok(stagedBtn);
    assert.equal(getAttr(stagedBtn, 'disabled'), undefined, 'unfiltered staged entries must keep AI button enabled');
    const restoreBtn = findElements(stagedFrag.childNodes, (el) => hasClass(el, 'git-ai-restore-btn'))[0];
    assert.ok(restoreBtn, 'must render restore draft button when canRestoreCommitDraft is true');

    // 4. Generating state -> switches to Stop, hides restore button, zero inline style
    const genFrag = parseFragment(
      renderToStaticMarkup(
        <GitChangesSidebar
          {...baseProps}
          changes={stagedChanges}
          generatingCommitMessage={true}
          canRestoreCommitDraft={true}
        />,
      ),
    );
    const genBtn = findElements(genFrag.childNodes, (el) => hasClass(el, 'git-ai-commit-btn'))[0];
    assert.ok(genBtn && hasClass(genBtn, 'is-generating'));
    assert.equal(getAttr(genBtn, 'disabled'), undefined, 'Stop button must remain clickable while generating');
    assert.match(textContent(genBtn), /停止/);
    assert.equal(
      findElements(genFrag.childNodes, (el) => hasClass(el, 'git-ai-restore-btn')).length,
      0,
      'restore button hides while actively streaming',
    );
    assert.equal(findElements(genFrag.childNodes, (el) => getAttr(el, 'style') !== undefined).length, 0);
  });
});
