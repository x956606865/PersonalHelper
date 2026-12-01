import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TerminalGitView } from '../src/contracts/terminal-git';
import { TerminalGitConfirmDialogBody, TerminalGitPanelBody } from '../src/renderer/pages/terminal-git';

type ElementNode = DefaultTreeAdapterMap['element'];
type ChildNode = DefaultTreeAdapterMap['childNode'];

function isElement(node: ChildNode): node is ElementNode {
  return 'tagName' in node;
}

function walkElements(nodes: ChildNode[], visit: (el: ElementNode) => void): void {
  for (const node of nodes) {
    if (isElement(node)) {
      visit(node);
      walkElements(node.childNodes, visit);
    }
  }
}

function getAttr(el: ElementNode, name: string): string | undefined {
  return el.attrs.find(a => a.name === name)?.value;
}

function textOf(node: ChildNode | DefaultTreeAdapterMap['documentFragment']): string {
  if ('value' in node) return node.value;
  if ('childNodes' in node) return node.childNodes.map(textOf).join('');
  return '';
}

test('TerminalGitPanelBody renders HEAD, previous deployment target, conflict stash warning, and obeys CSP & icon-hint rules', () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const view: TerminalGitView = {
    kind: 'repository',
    repoRoot: '/srv/payments-api',
    cwd: '/srv/payments-api',
    branch: 'main',
    detached: false,
    head: {
      sha: '9f8e7d6c5b4a39281726354433221100aabbccdd',
      shortSha: '9f8e7d6',
      subject: 'feat: faulty payment webhook change',
      timestamp: nowSec - 180,
    },
    dirtyCount: 2,
    untrackedCount: 1,
    dirtyFiles: ['config/prod.json', 'local-debug.sh'],
    previousTarget: {
      commit: {
        sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9011223344',
        shortSha: 'a1b2c3d',
        subject: 'chore: stable v2.4.0 release',
        timestamp: nowSec - 86400,
      },
      triggerAction: 'pull: Fast-forward',
      commitsBehind: 4,
      commitsAhead: 0,
    },
    reflog: [
      {
        sha: '9f8e7d6c5b4a39281726354433221100aabbccdd',
        shortSha: '9f8e7d6',
        subject: 'feat: faulty payment webhook change',
        timestamp: nowSec - 180,
        selector: 'HEAD@{0}',
        reason: 'pull: Fast-forward',
      },
      {
        sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9011223344',
        shortSha: 'a1b2c3d',
        subject: 'chore: stable v2.4.0 release',
        timestamp: nowSec - 86400,
        selector: 'HEAD@{1}',
        reason: 'pull: Fast-forward',
      },
    ],
    commits: [],
  };

  const html = renderToStaticMarkup(
    <TerminalGitPanelBody
      host="root@10.0.1.25"
      remote={true}
      view={view}
      loading={false}
      banner={{
        tone: 'warn',
        text: '代码已干净回退至 a1b2c3d；原修改已安全保留在 stash@{0}。',
      }}
      dirPickerOpen={false}
      dirDraft="/srv/payments-api"
      recentDirs={['/srv/payments-api', '/srv/admin-web']}
      historyTab="reflog"
      onToggleDirPicker={() => {}}
      onDirDraftChange={() => {}}
      onApplyDir={() => {}}
      onRefresh={() => {}}
      onClose={() => {}}
      onHistoryTabChange={() => {}}
      onSelectRollback={() => {}}
      onDismissBanner={() => {}}
    />
  );

  assert.match(html, /9f8e7d6/);
  assert.match(html, /a1b2c3d/);
  assert.match(html, /落后当前 4 个提交/);
  assert.match(html, /2 处未提交修改/);
  assert.match(html, /回退到此指向/);
  assert.match(html, /stash@\{0\}/);

  const fragment = parseFragment(html);
  walkElements(fragment.childNodes, el => {
    assert.equal(getAttr(el, 'style'), undefined, 'CSP forbids inline style attributes');
    if (el.tagName === 'button' && (getAttr(el, 'class') ?? '').includes('terminal-icon')) {
      assert.equal(getAttr(el, 'title'), undefined, 'Icon-only buttons must omit native title so fast hints work');
      assert.ok((getAttr(el, 'aria-label') ?? '').trim().length > 0, 'Icon-only buttons must provide Chinese aria-label');
    }
  });

  // Non-repository view automatically expands directory selector and recent repositories
  const nonRepoHtml = renderToStaticMarkup(
    <TerminalGitPanelBody
      host="root@10.0.1.25"
      remote={true}
      view={{ kind: 'notRepository', cwd: '/root' }}
      loading={false}
      dirPickerOpen={false}
      dirDraft="/root"
      recentDirs={['/srv/payments-api']}
      historyTab="reflog"
      onToggleDirPicker={() => {}}
      onDirDraftChange={() => {}}
      onApplyDir={() => {}}
      onRefresh={() => {}}
      onClose={() => {}}
      onHistoryTabChange={() => {}}
      onSelectRollback={() => {}}
      onDismissBanner={() => {}}
    />
  );
  assert.match(nonRepoHtml, /不在 Git 仓库中/);
  assert.match(nonRepoHtml, /最近仓库/);
  assert.match(nonRepoHtml, /\/srv\/payments-api/);
  assert.ok(textOf(parseFragment(nonRepoHtml)).includes('定位仓库'));

  // Verify CSS obeys the no-single-side-color-bar rule on cards, rows, badges, and banners
  const css = readFileSync('src/renderer/pages/terminal-git.css', 'utf8');
  assert.doesNotMatch(css, /border-(left|right|top)\s*:/);
  // Only the outer panel container (.terminal-git) uses a standard structural divider line; inner items use full borders
  const borderBottomMatches = [...css.matchAll(/border-bottom\s*:/g)];
  assert.equal(borderBottomMatches.length, 1, 'Only outer .terminal-git structural divider may use border-bottom');

  // #5: Even when snapshot dirtyCount === 0, rollback confirmation dialog renders preserve toggle checked by default
  const cleanDialogHtml = renderToStaticMarkup(
    <TerminalGitConfirmDialogBody
      host="root@10.0.1.25"
      repo={{ ...view, dirtyCount: 0, untrackedCount: 0, dirtyFiles: [] }}
      target={view.previousTarget!.commit}
      preserveChanges={true}
      rollingBack={false}
      dialogError=""
      onPreserveChangesChange={() => {}}
    />
  );
  assert.match(cleanDialogHtml, /type="checkbox"/);
  assert.match(cleanDialogHtml, /checked=""/);
  assert.match(cleanDialogHtml, /保留未提交的本地修改/);
  walkElements(parseFragment(cleanDialogHtml).childNodes, el => {
    assert.equal(getAttr(el, 'style'), undefined, 'Confirm dialog body must not use inline styles');
  });
});
