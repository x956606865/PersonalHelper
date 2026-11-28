import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { RssFeed, RssSettings } from '../../contracts/rss';
import { success } from '../../contracts/result';
import { Icon } from '../components/icon';
import { Dialog, Notice, useToast } from '../components/ui';
import { api } from '../lib/bridge';
import { useLive } from '../lib/live';
import { AddFeedDialog, cleanRssError, EditFeedDialog, RenameFolderDialog, RssSettingsDialog } from './rss-dialogs';
import {
  captureArticleNavAnchor,
  resolveArticleNeighbors,
  RssArticleRow,
  RssSourcesSidebar,
  type RssArticleNavAnchor,
  type RssSelection,
} from './rss-menus';
import { RssReaderBody } from './rss-reader-body';
import './rss.css';

const rss = () => api.rss!;
const time = (ms: number) =>
  new Date(ms).toLocaleString('zh-CN', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

type FilterMode = 'all' | 'unread' | 'starred';

const DEFAULT_SETTINGS: RssSettings = { autoRefreshMinutes: 60, retentionDays: 90, showImages: true, muteKeywords: [] };
const SPLIT_VIEW_QUERY = '(min-width: 1240px)';

function subscribeSplitView(callback: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const media = window.matchMedia(SPLIT_VIEW_QUERY);
  media.addEventListener('change', callback);
  return () => media.removeEventListener('change', callback);
}

function getSplitViewSnapshot(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(SPLIT_VIEW_QUERY).matches;
}

function useWideSplitView(): boolean {
  return useSyncExternalStore(subscribeSplitView, getSplitViewSnapshot, () => false);
}

function Reader({
  id,
  feeds,
  showImages,
  splitView,
  prevId,
  nextId,
  onNavigate,
  back,
}: {
  id: string;
  feeds: RssFeed[];
  showImages: boolean;
  splitView: boolean;
  prevId?: string;
  nextId?: string;
  onNavigate: (targetId: string) => void;
  back: () => void;
}) {
  const article = useLive(async () => success(await rss().article(id)), [rss().subscribe], [id]);
  const [error, setError] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [preferFull, setPreferFull] = useState<boolean | undefined>(undefined);
  const autoAttempted = useRef(false);
  const item = article.data;
  const feed = item ? feeds.find((f) => f.id === item.feedId) : undefined;
  const defaultFullText = Boolean(feed?.fetchFullText);
  const showingFull = Boolean(item?.fullDoc) && (preferFull ?? defaultFullText);

  async function extractFullText() {
    if (extracting) return;
    setExtracting(true);
    setError('');
    try {
      await rss().fetchFullArticle(id);
      setPreferFull(true);
      article.reload();
    } catch (e) {
      setError(cleanRssError(e));
    } finally {
      setExtracting(false);
    }
  }

  useEffect(() => {
    if (defaultFullText && item && item.link && !item.fullDoc && !autoAttempted.current) {
      autoAttempted.current = true;
      void extractFullText();
    }
  }, [defaultFullText, item]);

  async function toggleRead() {
    if (!item) return;
    try {
      await rss().markRead(id, !item.read);
    } catch (e) {
      setError(cleanRssError(e));
    }
  }

  async function toggleStarred() {
    if (!item) return;
    try {
      await rss().setStarred(id, !item.starred);
    } catch (e) {
      setError(cleanRssError(e));
    }
  }

  return (
    <section className="rss-reader" aria-label="文章阅读">
      <header className="rss-reader-tools">
        <div className="rss-reader-nav">
          {!splitView && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={back}>
              <Icon name="arrowLeft" size={14} />文章列表
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={!prevId}
            onClick={() => prevId && onNavigate(prevId)}
          >
            <Icon name="chevronUp" size={14} />上一篇
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={!nextId}
            onClick={() => nextId && onNavigate(nextId)}
          >
            <Icon name="chevronDown" size={14} />下一篇
          </button>
        </div>
        {item && (
          <div className="rss-reader-actions">
            {item.link && (
              item.fullDoc ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  aria-pressed={showingFull}
                  disabled={extracting}
                  onClick={() => setPreferFull(!showingFull)}
                >
                  <Icon name="book" size={14} />{showingFull ? '显示源内容' : '显示全文'}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={extracting}
                  onClick={() => void extractFullText()}
                >
                  <Icon name="book" size={14} />{extracting ? '提取中…' : '提取全文'}
                </button>
              )
            )}
            <button type="button" className="btn btn-ghost btn-sm" aria-pressed={item.starred} onClick={() => void toggleStarred()}>
              <Icon name="star" size={14} />{item.starred ? '取消收藏' : '收藏'}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void toggleRead()}>
              {item.read ? '标为未读' : '标为已读'}
            </button>
            {item.link && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void rss().openOriginal(id).catch((e) => setError(cleanRssError(e)))}
              >
                <Icon name="link" size={14} />打开原文
              </button>
            )}
          </div>
        )}
      </header>
      {(error || article.error) && <Notice tone="error">{error || article.error?.message}</Notice>}
      {item && (
        <article data-selectable>
          <div className="rss-metadata">
            {feed?.title} · {time(item.published ?? item.received)}
            {showingFull && ' · 已切换为提取全文'}
          </div>
          <h2>{item.title}</h2>
          <RssReaderBody
            doc={showingFull && item.fullDoc ? item.fullDoc : item.doc}
            imageProxyUrls={item.imageProxyUrls}
            showImages={showImages}
            onOpenLink={(url) => void rss().openLink(url).catch((e) => setError(cleanRssError(e)))}
          />
        </article>
      )}
    </section>
  );
}

export function RssPage() {
  const toast = useToast();
  const splitView = useWideSplitView();
  const listScrollRef = useRef<HTMLElement>(null);
  const savedScrollTop = useRef(0);

  const [selection, setSelection] = useState<RssSelection>({ kind: 'all' });
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});
  const [filter, setFilter] = useState<FilterMode>('all');
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(60);
  const [article, setArticle] = useState<string>();
  const [navAnchor, setNavAnchor] = useState<RssArticleNavAnchor | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<RssFeed>();
  const [renamingFolder, setRenamingFolder] = useState<string>();
  const [removing, setRemoving] = useState<RssFeed>();
  const [configuring, setConfiguring] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const feedId = selection.kind === 'feed' ? selection.feedId : null;
  const folderScope = selection.kind === 'folder' ? selection.folder : null;
  const onlyUnread = filter === 'unread';
  const onlyStarred = filter === 'starred';
  const trimmedQuery = query.trim();

  const view = useLive(
    async () =>
      success({
        ...(await rss().list(feedId, onlyUnread, limit, {
          folder: folderScope,
          starred: onlyStarred,
          query: trimmedQuery || undefined,
        })),
        requestedFeed: feedId,
        requestedFolder: folderScope,
      }),
    [rss().subscribe],
    [feedId, folderScope, onlyUnread, onlyStarred, trimmedQuery, limit],
  );

  const feeds = view.data?.feeds ?? [];
  const settings = view.data?.settings ?? DEFAULT_SETTINGS;
  const current = feedId ? feeds.find((f) => f.id === feedId) : undefined;

  const grouped = useMemo(() => {
    const folders = new Map<string, RssFeed[]>();
    const ungrouped: RssFeed[] = [];
    for (const feed of feeds) {
      if (feed.folder) {
        const list = folders.get(feed.folder) ?? [];
        list.push(feed);
        folders.set(feed.folder, list);
      } else {
        ungrouped.push(feed);
      }
    }
    return {
      folders: [...folders.entries()].sort(([a], [b]) => a.localeCompare(b, 'zh-CN')),
      ungrouped,
      folderNames: [...folders.keys()].sort((a, b) => a.localeCompare(b, 'zh-CN')),
    };
  }, [feeds]);

  function resetListScroll() {
    savedScrollTop.current = 0;
    if (listScrollRef.current) listScrollRef.current.scrollTop = 0;
  }

  function select(next: RssSelection) {
    setSelection(next);
    setArticle(undefined);
    setNavAnchor(null);
    setLimit(60);
    setError('');
    resetListScroll();
  }

  useEffect(() => {
    if (feedId && view.data?.requestedFeed === feedId && !current) {
      select({ kind: 'all' });
    } else if (folderScope && view.data?.requestedFolder === folderScope && !grouped.folderNames.includes(folderScope)) {
      select({ kind: 'all' });
    }
  }, [feedId, folderScope, view.data, current, grouped.folderNames]);

  useLayoutEffect(() => {
    if ((splitView || !article) && listScrollRef.current) {
      listScrollRef.current.scrollTop = savedScrollTop.current;
    }
  }, [article, splitView]);

  const allowedFeedIds = useMemo(() => {
    if (feedId) return new Set([feedId]);
    if (folderScope) return new Set(feeds.filter((f) => f.folder === folderScope).map((f) => f.id));
    return null;
  }, [feeds, feedId, folderScope]);

  const items = (view.data?.items ?? []).filter(
    (item) => (!allowedFeedIds || allowedFeedIds.has(item.feedId)) && (!onlyUnread || !item.read) && (!onlyStarred || item.starred),
  );

  useEffect(() => {
    if (!article) return;
    const snap = captureArticleNavAnchor(items, article);
    if (snap) setNavAnchor(snap);
  }, [items, article]);

  const neighborIds = useMemo(
    () => resolveArticleNeighbors(items, article, navAnchor),
    [items, article, navAnchor],
  );

  const scopeUnread = useMemo(() => {
    if (current) return current.unread;
    if (folderScope) return feeds.filter((f) => f.folder === folderScope).reduce((n, f) => n + f.unread, 0);
    return feeds.reduce((n, f) => n + f.unread, 0);
  }, [feeds, current, folderScope]);

  async function refreshTarget(target?: { feed?: RssFeed; folder?: string | null }) {
    setBusy(true);
    setError('');
    try {
      const targetFeed = target?.feed ?? (target === undefined ? current : undefined);
      const targetFolder = target?.folder !== undefined ? target.folder : folderScope;
      if (targetFeed) {
        await rss().refresh(targetFeed.id);
      } else {
        const result = await rss().refreshScope({ folder: targetFolder });
        if (result.failures.length > 0) {
          setError(result.failures.map((f) => `${f.title}：${f.error}`).join('；'));
        }
      }
    } catch (e) {
      const prefix = target?.feed ? target.feed.title + '：' : current && !target ? current.title + '：' : '';
      setError(prefix + cleanRssError(e));
    } finally {
      setBusy(false);
    }
  }

  async function markTargetRead(scope: { feedId?: string | null; folder?: string | null }) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const count = await rss().markAllRead(scope);
      if (count > 0) toast('success', `已将 ${count} 篇文章标为已读`);
    } catch (e) {
      setError(cleanRssError(e));
    } finally {
      setBusy(false);
    }
  }

  async function ungroupFolder(folder: string) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const count = await rss().renameFolder(folder, null);
      if (selection.kind === 'folder' && selection.folder === folder) {
        setSelection({ kind: 'all' });
      }
      if (count > 0) toast('success', `已取消分组「${folder}」（共 ${count} 个订阅源）`);
    } catch (e) {
      setError(cleanRssError(e));
    } finally {
      setBusy(false);
    }
  }

  function copyFeedUrl(feed: RssFeed) {
    void navigator.clipboard.writeText(feed.url).then(
      () => toast('success', '已复制订阅地址'),
      () => toast('error', '没有复制成功'),
    );
  }

  async function handleImportOpml() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const summary = await rss().importOpml();
      if (summary.canceled) return;
      const parts = [`新增 ${summary.added} 个订阅`];
      if (summary.existing > 0) parts.push(`跳过已存在 ${summary.existing} 个`);
      if (summary.failed.length > 0) parts.push(`${summary.failed.length} 个源首次抓取失败`);
      toast(summary.failed.length > 0 ? 'info' : 'success', 'OPML 导入完成：' + parts.join('，'));
      view.reload();
    } catch (e) {
      setError(cleanRssError(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleExportOpml() {
    if (busy || !feeds.length) return;
    setBusy(true);
    setError('');
    try {
      const result = await rss().exportOpml();
      if (!result.canceled) toast('success', `已导出 ${result.count} 个订阅源`);
    } catch (e) {
      setError(cleanRssError(e));
    } finally {
      setBusy(false);
    }
  }

  function open(id: string) {
    if (listScrollRef.current && !(!splitView && article)) {
      savedScrollTop.current = listScrollRef.current.scrollTop;
    }
    const snap = captureArticleNavAnchor(items, id);
    if (snap) setNavAnchor(snap);
    setArticle(id);
    setError('');
    void rss().markRead(id, true).catch((e) => setError(cleanRssError(e)));
  }

  async function remove() {
    if (!removing) return;
    setBusy(true);
    try {
      const removedId = removing.id;
      await rss().remove(removedId);
      if (feedId === removedId) select({ kind: 'all' });
    } catch (e) {
      setError(cleanRssError(e));
    } finally {
      setBusy(false);
      setRemoving(undefined);
    }
  }

  const feedNames = useMemo(() => new Map(feeds.map((f) => [f.id, f.title])), [feeds]);
  const heading = current?.title ?? (folderScope ? folderScope : '全部文章');
  const hideListInNarrow = !splitView && Boolean(article);

  return (
    <main className="page rss-page">
      <header className="rss-title">
        <h1 className="page-title">RSS 阅读</h1>
        <div className="rss-actions">
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void handleImportOpml()}>
            <Icon name="upload" size={14} />导入 OPML
          </button>
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy || !feeds.length} onClick={() => void handleExportOpml()}>
            <Icon name="download" size={14} />导出 OPML
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm"
            aria-label="阅读设置"
            title="阅读设置"
            disabled={busy}
            onClick={() => setConfiguring(true)}
          >
            <Icon name="settings" size={16} />
          </button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => setAdding(true)}>
            <Icon name="plus" size={16} />添加订阅
          </button>
        </div>
      </header>

      <div className="rss-layout" data-split={splitView}>
        <RssSourcesSidebar
          feeds={feeds}
          folders={grouped.folders}
          ungrouped={grouped.ungrouped}
          selection={selection}
          collapsedFolders={collapsedFolders}
          busy={busy}
          onSelect={select}
          onToggleFolder={(folder) => setCollapsedFolders((prev) => ({ ...prev, [folder]: !prev[folder] }))}
          onRefreshFeed={(feed) => void refreshTarget({ feed })}
          onRefreshFolder={(folder) => void refreshTarget({ folder })}
          onMarkFeedRead={(feed) => void markTargetRead({ feedId: feed.id })}
          onMarkFolderRead={(folder) => void markTargetRead({ folder })}
          onEditFeed={(feed) => setEditing(feed)}
          onCopyFeedUrl={copyFeedUrl}
          onRemoveFeed={(feed) => setRemoving(feed)}
          onRenameFolder={(folder) => setRenamingFolder(folder)}
          onUngroupFolder={(folder) => void ungroupFolder(folder)}
        />

        <section
          ref={listScrollRef}
          className="rss-list-pane"
          aria-label="文章列表区"
          hidden={hideListInNarrow}
          onScroll={(e) => {
            if (!hideListInNarrow) savedScrollTop.current = e.currentTarget.scrollTop;
          }}
        >
          {(error || view.error) && !hideListInNarrow && <Notice tone="error">{error || view.error?.message}</Notice>}
          <header className="rss-list-head">
            <div>
              <h2>{heading}</h2>
              {current && (
                <div className="rss-metadata">
                  {current.refreshed > 0 ? `更新于 ${time(current.refreshed)}` : '尚未成功抓取'}
                  {current.folder ? ` · ${current.folder}` : ''}
                </div>
              )}
            </div>
            <div className="rss-actions">
              {scopeUnread > 0 && (
                <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void markTargetRead({ feedId, folder: folderScope })}>
                  <Icon name="listChecks" size={14} />全部标为已读
                </button>
              )}
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void refreshTarget()} disabled={busy || !feeds.length}>
                <Icon name="refresh" size={14} />{busy ? '刷新中…' : '刷新'}
              </button>
              {current && (
                <>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon btn-sm"
                    aria-label="编辑订阅"
                    title="编辑订阅"
                    disabled={busy}
                    onClick={() => setEditing(current)}
                  >
                    <Icon name="pencil" size={14} />
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon btn-sm"
                    aria-label="移除订阅"
                    title="移除订阅"
                    disabled={busy}
                    onClick={() => setRemoving(current)}
                  >
                    <Icon name="trash" size={14} />
                  </button>
                </>
              )}
            </div>
          </header>

          {current?.error && !error && <Notice tone="warning">上次刷新失败：{current.error}</Notice>}

          {feeds.length > 0 && (
            <div className="rss-toolbar">
              <div className="rss-filters" aria-label="阅读状态">
                {([
                  ['all', '全部'],
                  ['unread', '未读'],
                  ['starred', '收藏'],
                ] as const).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={filter === mode}
                    onClick={() => { setFilter(mode); setNavAnchor(null); setLimit(60); resetListScroll(); }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="rss-search">
                <Icon name="search" size={14} />
                <input
                  type="search"
                  className="rss-search-input"
                  aria-label="搜索文章"
                  placeholder="搜索标题或正文…"
                  value={query}
                  onChange={(e) => { setQuery(e.target.value); setNavAnchor(null); setLimit(60); resetListScroll(); }}
                />
                {query && (
                  <button
                    type="button"
                    className="rss-search-clear"
                    aria-label="清空搜索"
                    onClick={() => { setQuery(''); setNavAnchor(null); setLimit(60); resetListScroll(); }}
                  >
                    <Icon name="x" size={12} />
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="rss-articles">
            {items.map((item) => (
              <RssArticleRow
                key={item.id}
                item={item}
                feedTitle={feedNames.get(item.feedId)}
                selected={article === item.id}
                timeLabel={time(item.published ?? item.received)}
                onOpen={() => open(item.id)}
                onToggleRead={() => void rss().markRead(item.id, !item.read).catch((e) => setError(cleanRssError(e)))}
                onToggleStarred={() => void rss().setStarred(item.id, !item.starred).catch((e) => setError(cleanRssError(e)))}
                onOpenOriginal={() => void rss().openOriginal(item.id).catch((e) => setError(cleanRssError(e)))}
              />
            ))}
            {view.data?.more && (
              <button type="button" className="btn btn-secondary btn-sm rss-more" onClick={() => setLimit(limit + 60)}>
                显示更多
              </button>
            )}
            {!items.length && !view.loading && !view.error && (
              <div className="rss-empty">
                <Icon name="rss" size={20} />
                <p>
                  {!feeds.length
                    ? '添加第一个 RSS 或 Atom 订阅，或导入 OPML 列表开始阅读。'
                    : trimmedQuery
                      ? '没有匹配当前搜索词的文章'
                      : onlyStarred
                        ? '还没有收藏的文章'
                        : onlyUnread
                          ? '没有未读文章'
                          : '订阅源暂无文章'}
                </p>
              </div>
            )}
          </div>
        </section>

        {(splitView || article) && (
          <div className="rss-content">
            {hideListInNarrow && (error || view.error) && <Notice tone="error">{error || view.error?.message}</Notice>}
            {article ? (
              <Reader
                key={article}
                id={article}
                feeds={feeds}
                showImages={settings.showImages}
                splitView={splitView}
                prevId={neighborIds.prevId}
                nextId={neighborIds.nextId}
                onNavigate={open}
                back={() => setArticle(undefined)}
              />
            ) : (
              <div className="rss-reader-placeholder">
                <Icon name="book" size={20} />
                <p>从中间列表选择一篇文章即可在此处阅读正文</p>
              </div>
            )}
          </div>
        )}
      </div>

      {adding && (
        <AddFeedDialog
          folders={grouped.folderNames}
          close={() => setAdding(false)}
          added={(id) => {
            select({ kind: 'feed', feedId: id });
            setFilter('all');
            setAdding(false);
            view.reload();
          }}
        />
      )}
      {editing && (
        <EditFeedDialog
          feed={editing}
          folders={grouped.folderNames}
          close={() => setEditing(undefined)}
          saved={() => {
            setEditing(undefined);
            view.reload();
          }}
        />
      )}
      {renamingFolder && (
        <RenameFolderDialog
          folder={renamingFolder}
          folders={grouped.folderNames}
          close={() => setRenamingFolder(undefined)}
          saved={(nextName) => {
            if (selection.kind === 'folder' && selection.folder === renamingFolder) {
              setSelection({ kind: 'folder', folder: nextName });
            }
            setRenamingFolder(undefined);
            toast('success', `分组已更新为「${nextName}」`);
            view.reload();
          }}
        />
      )}
      {configuring && (
        <RssSettingsDialog
          initial={settings}
          close={() => setConfiguring(false)}
          saved={() => {
            setConfiguring(false);
            toast('success', '阅读设置已保存');
            view.reload();
          }}
        />
      )}
      {removing && (
        <Dialog
          title={'移除「' + removing.title + '」？'}
          onClose={() => { if (!busy) setRemoving(undefined); }}
          footer={<>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setRemoving(undefined)}>取消</button>
            <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void remove()}>移除订阅</button>
          </>}
        >
          将同时删除此订阅在本机保存的文章。
        </Dialog>
      )}
    </main>
  );
}
