import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { renderToStaticMarkup } from 'react-dom/server';
import type { RssFeed, RssItem } from '../src/contracts/rss';
import * as rssMenus from '../src/renderer/pages/rss-menus';
const { RssArticleRow, RssSourcesSidebar } = rssMenus;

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

describe('RSS M1 sidebar alignment, error indicators and article list quick actions', () => {
  it('aligns top-level all-articles, folder rows and ungrouped feeds with a shared leading slot and surfaces feed errors', () => {
    const feeds: RssFeed[] = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        title: '核心运维动态',
        sourceTitle: '运维周报',
        customTitle: '核心运维动态',
        folder: '基础设施',
        fetchFullText: false,
        url: 'https://ops.example.com/rss.xml',
        refreshed: 1700000000000,
        error: 'HTTP 503',
        unread: 2,
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        title: '开发札记',
        sourceTitle: '开发札记',
        customTitle: null,
        folder: null,
        fetchFullText: false,
        url: 'https://dev.example.com/atom.xml',
        refreshed: 1700000000000,
        error: null,
        unread: 1,
      },
    ];

    const html = renderToStaticMarkup(
      <RssSourcesSidebar
        feeds={feeds}
        folders={[['基础设施', [feeds[0]!]]]}
        ungrouped={[feeds[1]!]}
        selection={{ kind: 'all' }}
        collapsedFolders={{ 基础设施: true }}
        busy={false}
        onSelect={() => {}}
        onToggleFolder={() => {}}
        onRefreshFeed={() => {}}
        onRefreshFolder={() => {}}
        onMarkFeedRead={() => {}}
        onMarkFolderRead={() => {}}
        onEditFeed={() => {}}
        onCopyFeedUrl={() => {}}
        onRemoveFeed={() => {}}
        onRenameFolder={() => {}}
        onUngroupFolder={() => {}}
      />,
    );

    const fragment = parseFragment(html);
    const allRow = findElements(fragment.childNodes, (el) => hasClass(el, 'rss-source-row'))[0];
    const folderRow = findElements(fragment.childNodes, (el) => hasClass(el, 'rss-folder-row'))[0];
    const ungroupedRow = findElements(fragment.childNodes, (el) => hasClass(el, 'rss-source-row'))[1];

    assert.ok(allRow, 'expected all-articles row');
    assert.ok(folderRow, 'expected folder row');
    assert.ok(ungroupedRow, 'expected ungrouped feed row');

    const firstEl = (row: ElementNode) => row.childNodes.find(isElement);
    assert.equal(firstEl(allRow)?.tagName, 'span');
    assert.ok(firstEl(allRow) && hasClass(firstEl(allRow)!, 'rss-tree-spacer'));
    assert.equal(getAttr(firstEl(allRow)!, 'aria-hidden'), 'true');

    assert.equal(firstEl(folderRow)?.tagName, 'button');
    assert.ok(firstEl(folderRow) && hasClass(firstEl(folderRow)!, 'rss-folder-toggle'));

    assert.equal(firstEl(ungroupedRow)?.tagName, 'span');
    assert.ok(firstEl(ungroupedRow) && hasClass(firstEl(ungroupedRow)!, 'rss-tree-spacer'));

    // Collapsed folder containing an errored feed surfaces an accessible alert icon
    const folderAlerts = findElements(folderRow.childNodes, (el) => hasClass(el, 'rss-error-icon'));
    assert.equal(folderAlerts.length, 1);

    // No nested buttons anywhere in sidebar
    const nestedButtons = findElements(
      fragment.childNodes,
      (el) => el.tagName === 'button' && findElements(el.childNodes, (inner) => inner.tagName === 'button').length > 0,
    );
    assert.equal(nestedButtons.length, 0);
  });

  it('renders article snippet and sibling quick action buttons without nesting buttons or altering .rss-item-title text', () => {
    const item: RssItem = {
      id: '33333333-3333-4333-8333-333333333333',
      feedId: '22222222-2222-4222-8222-222222222222',
      title: '给订阅源加上稳定标识',
      snippet: '条目的 ID 保持稳定，详见阅读设计指南。',
      link: 'https://dev.example.com/notes/feed-ids',
      published: 1700000000000,
      received: 1700000000000,
      read: false,
      starred: true,
    };

    const html = renderToStaticMarkup(
      <RssArticleRow
        item={item}
        feedTitle="开发札记"
        selected={true}
        timeLabel="2026年11月25日 17:00"
        onOpen={() => {}}
        onToggleRead={() => {}}
        onToggleStarred={() => {}}
        onOpenOriginal={() => {}}
      />,
    );

    const fragment = parseFragment(html);
    const mainBtn = findElements(fragment.childNodes, (el) => el.tagName === 'button' && hasClass(el, 'rss-item'))[0];
    assert.ok(mainBtn, 'expected button.rss-item');
    assert.equal(getAttr(mainBtn, 'data-read'), 'false');
    assert.equal(getAttr(mainBtn, 'aria-pressed'), 'true');

    const snippetEl = findElements(mainBtn.childNodes, (el) => hasClass(el, 'rss-item-snippet'))[0];
    assert.ok(snippetEl, 'expected .rss-item-snippet inside .rss-item');

    const nestedInMain = findElements(mainBtn.childNodes, (el) => el.tagName === 'button');
    assert.equal(nestedInMain.length, 0, 'must not nest <button> inside button.rss-item');

    const actionButtons = findElements(
      fragment.childNodes,
      (el) => el.tagName === 'button' && !hasClass(el, 'rss-item'),
    );
    const labels = actionButtons.map((b) => getAttr(b, 'aria-label') ?? '');
    assert.ok(labels.some((l) => l.includes('标为已读 给订阅源加上稳定标识')));
    assert.ok(labels.some((l) => l.includes('取消收藏 给订阅源加上稳定标识')));
    assert.ok(labels.some((l) => l.includes('文章操作 给订阅源加上稳定标识')));

    const css = readFileSync('src/renderer/pages/rss.css', 'utf8');
    assert.doesNotMatch(css, /border-(left|right|top|bottom):[^;]*var\(--primary\)/);
  });

  it('R-14: unread article navigation preserves predecessor and successor when opened article leaves unread list', () => {
    const captureAnchor = (rssMenus as Record<string, unknown>).captureArticleNavAnchor as
      | ((items: ReadonlyArray<{ id: string }>, targetId: string) => unknown)
      | undefined;
    const resolveNeighbors = (rssMenus as Record<string, unknown>).resolveArticleNeighbors as
      | ((items: ReadonlyArray<{ id: string }>, activeId: string | undefined, anchor: unknown) => { prevId?: string; nextId?: string })
      | undefined;
    assert.equal(typeof captureAnchor, 'function', 'captureArticleNavAnchor must be exported');
    assert.equal(typeof resolveNeighbors, 'function', 'resolveArticleNeighbors must be exported');

    const initialUnread = [{ id: 'A' }, { id: 'B' }, { id: 'C' }];
    // User opens B -> capture anchor before B is marked read and removed from unread items
    const anchorB = captureAnchor!(initialUnread, 'B');
    const afterBMarkedRead = [{ id: 'A' }, { id: 'C' }];
    assert.deepEqual(resolveNeighbors!(afterBMarkedRead, 'B', anchorB), {
      prevId: 'A',
      nextId: 'C',
    });

    // User then clicks Next ('C') -> C is opened and marked read, leaving only [A] in unread list
    const anchorC = captureAnchor!(afterBMarkedRead, 'C');
    const afterCMarkedRead = [{ id: 'A' }];
    assert.deepEqual(resolveNeighbors!(afterCMarkedRead, 'C', anchorC), {
      prevId: 'A',
      nextId: undefined,
    });
  });
});
