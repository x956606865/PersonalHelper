import { useRef, type MouseEvent, type ReactNode } from 'react';
import type { RssFeed, RssItem } from '../../contracts/rss';
import { Icon } from '../components/icon';

export type RssSelection =
  | { kind: 'all' }
  | { kind: 'folder'; folder: string }
  | { kind: 'feed'; feedId: string };

export interface RssArticleNavAnchor {
  articleId: string;
  prevIds: string[];
  nextIds: string[];
}

export function captureArticleNavAnchor(
  items: ReadonlyArray<{ id: string }>,
  targetId: string,
): RssArticleNavAnchor | null {
  const idx = items.findIndex((item) => item.id === targetId);
  if (idx === -1) return null;
  return {
    articleId: targetId,
    prevIds: items.slice(0, idx).map((item) => item.id),
    nextIds: items.slice(idx + 1).map((item) => item.id),
  };
}

export function resolveArticleNeighbors(
  items: ReadonlyArray<{ id: string }>,
  activeId: string | undefined,
  anchor: RssArticleNavAnchor | null | undefined,
): { prevId?: string; nextId?: string } {
  if (!activeId) return { prevId: undefined, nextId: undefined };
  const idx = items.findIndex((item) => item.id === activeId);
  if (idx !== -1) {
    return {
      prevId: idx > 0 ? items[idx - 1]?.id : undefined,
      nextId: idx < items.length - 1 ? items[idx + 1]?.id : undefined,
    };
  }
  if (anchor && anchor.articleId === activeId) {
    const present = new Set(items.map((item) => item.id));
    let prevId: string | undefined;
    for (let i = anchor.prevIds.length - 1; i >= 0; i--) {
      if (present.has(anchor.prevIds[i]!)) {
        prevId = anchor.prevIds[i];
        break;
      }
    }
    const nextId = anchor.nextIds.find((id) => present.has(id));
    return { prevId, nextId };
  }
  return { prevId: undefined, nextId: items[0]?.id };
}

// RSS-R42, RSS-R43: native Popover context menu with macOS right-click mouseup guard (matches http-library.tsx).
export function openRssContextMenu(event: MouseEvent<HTMLElement>): void {
  const target = event.target;
  if (!(target instanceof Element) || target.closest('[role="menu"]')) return;
  const row = target.closest('[data-rss-menu-row]');
  const trigger = row?.querySelector<HTMLButtonElement>('[data-rss-menu-trigger][popovertarget]');
  const menu = trigger?.popoverTargetElement;
  if (!trigger || !(menu instanceof HTMLElement)) return;
  event.preventDefault();
  const { clientX, clientY } = event;
  const show = () => {
    if (!trigger.isConnected || !trigger.checkVisibility()) return;
    menu.dataset.atPointer = '';
    menu.showPopover({ source: trigger });
    const x = Math.min(clientX, window.innerWidth - menu.offsetWidth - 4);
    const y = Math.min(clientY, window.innerHeight - menu.offsetHeight - 4);
    menu.style.left = Math.max(4, x) + 'px';
    menu.style.top = Math.max(4, y) + 'px';
  };
  if (!event.buttons) {
    show();
    return;
  }
  const pending = new AbortController();
  const options = { signal: pending.signal, capture: true };
  const cancel = () => pending.abort();
  const button = event.button;
  window.addEventListener('pointerdown', cancel, options);
  window.addEventListener('blur', cancel, options);
  window.addEventListener('keydown', cancel, options);
  window.addEventListener('mouseup', (up) => {
    cancel();
    if (up.button === button && up.target instanceof Element && row?.contains(up.target)) show();
  }, options);
}

export function RssRowMenu({
  id,
  label,
  title,
  children,
}: {
  id: string;
  label: string;
  title: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <>
      <button
        type="button"
        data-rss-menu-trigger
        className="btn btn-ghost btn-icon btn-sm rss-row-action"
        aria-haspopup="menu"
        popoverTarget={id}
        aria-label={label}
        title={title}
      >
        <Icon name="more" size={14} />
      </button>
      <div
        id={id}
        ref={ref}
        popover="auto"
        role="menu"
        className="rss-popover-menu"
        aria-label={title}
        onClick={() => ref.current?.hidePopover()}
        onBeforeToggle={(e) => {
          if (e.newState === 'closed') {
            const menu = e.currentTarget;
            delete menu.dataset.atPointer;
            menu.style.removeProperty('left');
            menu.style.removeProperty('top');
          }
        }}
        onToggle={(e) => {
          if (e.newState === 'open') {
            ref.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true });
          }
        }}
        onKeyDown={(e) => {
          const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
          const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            buttons[(idx + buttons.length + (e.key === 'ArrowDown' ? 1 : -1)) % buttons.length]?.focus();
          }
        }}
      >
        {children}
      </div>
    </>
  );
}

function folderMenuId(folder: string): string {
  const encoded = Array.from(folder, (ch) => ch.codePointAt(0)?.toString(16) ?? '0').join('_');
  return 'rss-folder-menu-' + encoded;
}

export function RssSourcesSidebar({
  feeds,
  folders,
  ungrouped,
  selection,
  collapsedFolders,
  busy,
  onSelect,
  onToggleFolder,
  onRefreshFeed,
  onRefreshFolder,
  onMarkFeedRead,
  onMarkFolderRead,
  onEditFeed,
  onCopyFeedUrl,
  onRemoveFeed,
  onRenameFolder,
  onUngroupFolder,
}: {
  feeds: ReadonlyArray<RssFeed>;
  folders: ReadonlyArray<[string, RssFeed[]]>;
  ungrouped: ReadonlyArray<RssFeed>;
  selection: RssSelection;
  collapsedFolders: Record<string, boolean>;
  busy: boolean;
  onSelect: (next: RssSelection) => void;
  onToggleFolder: (folder: string) => void;
  onRefreshFeed: (feed: RssFeed) => void;
  onRefreshFolder: (folder: string) => void;
  onMarkFeedRead: (feed: RssFeed) => void;
  onMarkFolderRead: (folder: string) => void;
  onEditFeed: (feed: RssFeed) => void;
  onCopyFeedUrl: (feed: RssFeed) => void;
  onRemoveFeed: (feed: RssFeed) => void;
  onRenameFolder: (folder: string) => void;
  onUngroupFolder: (folder: string) => void;
}) {
  const activeFeedId = selection.kind === 'feed' ? selection.feedId : null;
  const totalUnread = feeds.reduce((n, f) => n + f.unread, 0);

  function renderFeedRow(feed: RssFeed, nested: boolean) {
    const selected = feed.id === activeFeedId;
    const menuId = 'rss-feed-menu-' + feed.id;
    const tooltip = feed.error ? `${feed.title}（上次刷新失败：${feed.error}）` : feed.title;
    return (
      <div
        key={feed.id}
        data-rss-menu-row
        data-selected={selected}
        className={'rss-source-row' + (nested ? ' rss-source-row-nested' : '')}
        onContextMenu={openRssContextMenu}
      >
        <span aria-hidden="true" className="rss-tree-spacer" onClick={() => onSelect({ kind: 'feed', feedId: feed.id })} />
        <button
          type="button"
          className={'rss-source' + (nested ? ' rss-source-nested' : '')}
          aria-pressed={selected}
          onClick={() => onSelect({ kind: 'feed', feedId: feed.id })}
          title={tooltip}
        >
          <Icon name="rss" size={14} />
          <span>{feed.title}</span>
          {feed.error && <Icon name="alert" size={12} label={'刷新失败：' + feed.error} className="rss-error-icon" />}
          <small>{feed.unread}</small>
        </button>
        <RssRowMenu id={menuId} label={'管理订阅 ' + feed.title} title="订阅操作">
          <button type="button" role="menuitem" disabled={busy} onClick={() => onRefreshFeed(feed)}>
            <Icon name="refresh" size={14} />刷新订阅
          </button>
          <button type="button" role="menuitem" disabled={busy || feed.unread === 0} onClick={() => onMarkFeedRead(feed)}>
            <Icon name="listChecks" size={14} />全部标为已读
          </button>
          <button type="button" role="menuitem" disabled={busy} onClick={() => onEditFeed(feed)}>
            <Icon name="pencil" size={14} />编辑订阅
          </button>
          <button type="button" role="menuitem" onClick={() => onCopyFeedUrl(feed)}>
            <Icon name="copy" size={14} />复制订阅地址
          </button>
          <button type="button" role="menuitem" className="rss-menu-danger" disabled={busy} onClick={() => onRemoveFeed(feed)}>
            <Icon name="trash" size={14} />移除订阅
          </button>
        </RssRowMenu>
      </div>
    );
  }

  return (
    <aside className="rss-sources" aria-label="订阅源">
      <h2>订阅源</h2>
      <div className="rss-source-row" data-selected={selection.kind === 'all'}>
        <span aria-hidden="true" className="rss-tree-spacer" onClick={() => onSelect({ kind: 'all' })} />
        <button
          type="button"
          className="rss-source"
          aria-pressed={selection.kind === 'all'}
          onClick={() => onSelect({ kind: 'all' })}
        >
          <Icon name="inbox" size={16} />
          <span>全部文章</span>
          <small>{totalUnread}</small>
        </button>
      </div>

      {folders.map(([folder, folderFeeds]) => {
        const collapsed = Boolean(collapsedFolders[folder]);
        const unreadCount = folderFeeds.reduce((n, f) => n + f.unread, 0);
        const hasFolderError = folderFeeds.some((f) => Boolean(f.error));
        const selectedFolder = selection.kind === 'folder' && selection.folder === folder;
        const menuId = folderMenuId(folder);
        return (
          <div key={folder} className="rss-folder-group">
            <div
              className="rss-folder-row"
              data-rss-menu-row
              data-selected={selectedFolder}
              onContextMenu={openRssContextMenu}
            >
              <button
                type="button"
                className="rss-folder-toggle"
                aria-label={collapsed ? `展开分组 ${folder}` : `收起分组 ${folder}`}
                aria-expanded={!collapsed}
                onClick={() => onToggleFolder(folder)}
              >
                <Icon name={collapsed ? 'chevronRight' : 'chevronDown'} size={12} />
              </button>
              <button
                type="button"
                className="rss-folder-select"
                aria-pressed={selectedFolder}
                onClick={() => onSelect({ kind: 'folder', folder })}
                title={folder}
              >
                <Icon name="folder" size={14} />
                <span>{folder}</span>
                {collapsed && hasFolderError && (
                  <Icon name="alert" size={12} label={`分组「${folder}」内有刷新失败的订阅`} className="rss-error-icon" />
                )}
                <small>{unreadCount}</small>
              </button>
              <RssRowMenu id={menuId} label={'管理分组 ' + folder} title="分组操作">
                <button type="button" role="menuitem" disabled={busy} onClick={() => onRefreshFolder(folder)}>
                  <Icon name="refresh" size={14} />刷新此分组
                </button>
                <button type="button" role="menuitem" disabled={busy || unreadCount === 0} onClick={() => onMarkFolderRead(folder)}>
                  <Icon name="listChecks" size={14} />全部标为已读
                </button>
                <button type="button" role="menuitem" disabled={busy} onClick={() => onRenameFolder(folder)}>
                  <Icon name="pencil" size={14} />重命名分组
                </button>
                <button type="button" role="menuitem" disabled={busy} onClick={() => onUngroupFolder(folder)}>
                  <Icon name="folderInput" size={14} />取消分组
                </button>
              </RssRowMenu>
            </div>
            {!collapsed && folderFeeds.map((feed) => renderFeedRow(feed, true))}
          </div>
        );
      })}

      {ungrouped.map((feed) => renderFeedRow(feed, false))}
    </aside>
  );
}

export function RssArticleRow({
  item,
  feedTitle,
  selected,
  timeLabel,
  onOpen,
  onToggleRead,
  onToggleStarred,
  onOpenOriginal,
}: {
  item: RssItem;
  feedTitle?: string;
  selected: boolean;
  timeLabel: string;
  onOpen: () => void;
  onToggleRead: () => void;
  onToggleStarred: () => void;
  onOpenOriginal: () => void;
}) {
  const menuId = 'rss-article-menu-' + item.id;
  return (
    <div className="rss-article-entry">
      <div
        className="rss-item-row"
        data-rss-menu-row
        data-selected={selected}
        onContextMenu={openRssContextMenu}
      >
      <button
        type="button"
        className="rss-item"
        data-read={item.read}
        aria-pressed={selected}
        onClick={onOpen}
      >
        <span className="rss-item-title">
          {!item.read && <i aria-label="未读" />}
          {item.title}
        </span>
        {item.snippet && <span className="rss-item-snippet">{item.snippet}</span>}
        <span className="rss-metadata">
          {feedTitle} · {timeLabel}
          {item.starred && <span className="rss-starred-badge"> · 已收藏</span>}
        </span>
      </button>
      <div className="rss-item-actions">
        <button
          type="button"
          className="btn btn-ghost btn-icon btn-sm rss-row-action rss-star-action"
          data-starred={item.starred}
          aria-label={(item.starred ? '取消收藏 ' : '收藏 ') + item.title}
          title={item.starred ? '取消收藏' : '收藏'}
          onClick={onToggleStarred}
        >
          <Icon name="star" size={14} />
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-icon btn-sm rss-row-action"
          aria-label={(item.read ? '标为未读 ' : '标为已读 ') + item.title}
          title={item.read ? '标为未读' : '标为已读'}
          onClick={onToggleRead}
        >
          <Icon name={item.read ? 'eyeOff' : 'check'} size={14} />
        </button>
        <RssRowMenu id={menuId} label={'文章操作 ' + item.title} title="文章操作">
          <button type="button" role="menuitem" onClick={onToggleRead}>
            <Icon name={item.read ? 'eyeOff' : 'check'} size={14} />
            {item.read ? '标为未读' : '标为已读'}
          </button>
          <button type="button" role="menuitem" onClick={onToggleStarred}>
            <Icon name="star" size={14} />
            {item.starred ? '取消收藏' : '收藏'}
          </button>
          {item.link && (
            <button type="button" role="menuitem" onClick={onOpenOriginal}>
              <Icon name="link" size={14} />打开原文
            </button>
          )}
        </RssRowMenu>
      </div>
      </div>
    </div>
  );
}
