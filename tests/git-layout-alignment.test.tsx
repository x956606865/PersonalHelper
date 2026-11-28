import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { renderToStaticMarkup } from 'react-dom/server';
import type { GitChanges, GitStatus } from '../src/contracts/git';
import { buildCompactChangeTree, GitChangesSidebar } from '../src/renderer/pages/git-changes';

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
  ],
};

describe('Git M1 Source Control sidebar layout, compact tree folding and AGENTS.md CSS guardrails', () => {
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

  it('renders Merge/Staged/Changes sections, right-aligned status badges, and zero nested buttons in List and Tree modes', () => {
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
          onContinueOperation={() => {}}
          onSkipOperation={() => {}}
          onAbortOperation={() => {}}
        />,
      );
      const fragment = parseFragment(html);
      const rows = findElements(fragment.childNodes, (el) => hasClass(el, 'git-change-row'));
      assert.equal(rows.length, 5, `expected all 5 file rows in ${viewMode} mode`);

      for (const row of rows) {
        const badges = findElements(row.childNodes, (el) => hasClass(el, 'git-status-badge'));
        assert.equal(badges.length, 1, 'each change row must carry exactly one right-hand status badge');
        // Status badge must be the last element child in the row so right edges align vertically
        const elementChildren = row.childNodes.filter(isElement);
        assert.ok(hasClass(elementChildren.at(-1)!, 'git-status-badge'), 'status badge must be the rightmost slot of .git-change-row');
      }

      const nestedButtons = findElements(
        fragment.childNodes,
        (el) => el.tagName === 'button' && findElements(el.childNodes, (inner) => inner.tagName === 'button').length > 0,
      );
      assert.equal(nestedButtons.length, 0, `must not nest <button> elements in ${viewMode} mode`);

      // Zero inline style attributes anywhere in rendered markup (CSP style-src 'self')
      const inlineStyled = findElements(fragment.childNodes, (el) => getAttr(el, 'style') !== undefined);
      assert.equal(inlineStyled.length, 0, 'rendered markup must contain zero inline style attributes');
    }
  });

  it('enforces AGENTS.md zero single-side color bars across git.css', () => {
    const css = readFileSync('src/renderer/pages/git.css', 'utf8');
    assert.doesNotMatch(css, /border-(left|right|top|bottom)\s*:\s*[^;]*(var\(--(primary|accent|warning|destructive|success|ring)|oklch)/);
    assert.doesNotMatch(css, /box-shadow\s*:\s*inset\s+[1-9][0-9]*px\s+0/);
    assert.doesNotMatch(css, /box-shadow\s*:\s*inset\s+-[1-9][0-9]*px\s+0/);
    assert.doesNotMatch(css, /box-shadow\s*:\s*inset\s+0\s+[1-9][0-9]*px/);
    assert.doesNotMatch(css, /box-shadow\s*:\s*inset\s+0\s+-[1-9][0-9]*px/);
  });
});
