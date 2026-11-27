import { useEffect, useMemo, useState } from 'react';
import type { RssFeed, RssSettings } from '../../contracts/rss';
import { success } from '../../contracts/result';
import { Icon } from '../components/icon';
import { Dialog, Notice, useToast } from '../components/ui';
import { api } from '../lib/bridge';
import { useLive } from '../lib/live';
import { AddFeedDialog, cleanRssError, EditFeedDialog, RssSettingsDialog } from './rss-dialogs';
import { RssReaderBody } from './rss-reader-body';
import './rss.css';

const rss = () => api.rss!;
const time = (ms: number) =>
  new Date(ms).toLocaleString('zh-CN', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

type Selection =
  | { kind: 'all' }
  | { kind: 'folder'; folder: string }
  | { kind: 'feed'; feedId: string };

type FilterMode = 'all' | 'unread' | 'starred';

const DEFAULT_SETTINGS: RssSettings = { autoRefreshMinutes: 60, retentionDays: 90, showImages: true };

function Reader({ id, feeds, showImages, back }: { id: string; feeds: RssFeed[]; showImages: boolean; back: () => void }) {
  const article = useLive(async () => success(await rss().article(id)), [rss().subscribe], [id]);
  const [error, setError] = useState('');
  const item = article.data;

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
        <button className="btn btn-ghost btn-sm" onClick={back}>
          <Icon name="arrowLeft" size={14} />文章列表
        </button>
        {item && (
          <div>
            <button className="btn btn-ghost btn-sm" aria-pressed={item.starred} onClick={() => void toggleStarred()}>
              <Icon name="star" size={14} />{item.starred ? '取消收藏' : '收藏'}
            </button>
            <button className="btn btn-ghost btn-sm" onClick={() => void toggleRead()}>
              {item.read ? '标为未读' : '标为已读'}
            </button>
            {item.link && (
              <button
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
            {feeds.find((f) => f.id === item.feedId)?.title} · {time(item.published ?? item.received)}
          </div>
          <h2>{item.title}</h2>
          <RssReaderBody
            doc={item.doc}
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
  const [selection, setSelection] = useState<Selection>({ kind: 'all' });
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});
  const [filter, setFilter] = useState<FilterMode>('all');
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(60);
  const [article, setArticle] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<RssFeed>();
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

  function select(next: Selection) {
    setSelection(next);
    setArticle(undefined);
    setLimit(60);
    setError('');
  }

  useEffect(() => {
    if (feedId && view.data?.requestedFeed === feedId && !current) {
      select({ kind: 'all' });
    } else if (folderScope && view.data?.requestedFolder === folderScope && !grouped.folderNames.includes(folderScope)) {
      select({ kind: 'all' });
    }
  }, [feedId, folderScope, view.data, current, grouped.folderNames]);

  const allowedFeedIds = useMemo(() => {
    if (feedId) return new Set([feedId]);
    if (folderScope) return new Set(feeds.filter((f) => f.folder === folderScope).map((f) => f.id));
    return null;
  }, [feeds, feedId, folderScope]);

  const items = (view.data?.items ?? []).filter(
    (item) => (!allowedFeedIds || allowedFeedIds.has(item.feedId)) && (!onlyUnread || !item.read) && (!onlyStarred || item.starred),
  );

  const scopeUnread = useMemo(() => {
    if (current) return current.unread;
    if (folderScope) return feeds.filter((f) => f.folder === folderScope).reduce((n, f) => n + f.unread, 0);
    return feeds.reduce((n, f) => n + f.unread, 0);
  }, [feeds, current, folderScope]);

  async function refresh() {
    setBusy(true);
    setError('');
    try {
      if (current) {
        await rss().refresh(current.id);
      } else {
        const result = await rss().refreshScope({ folder: folderScope });
        if (result.failures.length > 0) {
          setError(result.failures.map((f) => `${f.title}：${f.error}`).join('；'));
        }
      }
    } catch (e) {
      setError((current ? current.title + '：' : '') + cleanRssError(e));
    } finally {
      setBusy(false);
    }
  }

  async function markScopeRead() {
    if (busy || scopeUnread === 0) return;
    setBusy(true);
    setError('');
    try {
      const count = await rss().markAllRead({ feedId, folder: folderScope });
      if (count > 0) toast('success', `已将 ${count} 篇文章标为已读`);
    } catch (e) {
      setError(cleanRssError(e));
    } finally {
      setBusy(false);
    }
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
    setArticle(id);
    setError('');
    void rss().markRead(id, true).catch((e) => setError(cleanRssError(e)));
  }

  async function remove() {
    if (!removing) return;
    setBusy(true);
    try {
      await rss().remove(removing.id);
      select({ kind: 'all' });
    } catch (e) {
      setError(cleanRssError(e));
    } finally {
      setBusy(false);
      setRemoving(undefined);
    }
  }

  const feedNames = useMemo(() => new Map(feeds.map((f) => [f.id, f.title])), [feeds]);
  const heading = current?.title ?? (folderScope ? folderScope : '全部文章');

  return (
    <main className="page rss-page">
      <header className="rss-title">
        <h1 className="page-title">RSS 阅读</h1>
        <div className="rss-actions">
          <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void handleImportOpml()}>
            <Icon name="upload" size={14} />导入 OPML
          </button>
          <button className="btn btn-secondary btn-sm" disabled={busy || !feeds.length} onClick={() => void handleExportOpml()}>
            <Icon name="download" size={14} />导出 OPML
          </button>
          <button
            className="btn btn-ghost btn-icon btn-sm"
            aria-label="阅读设置"
            title="阅读设置"
            disabled={busy}
            onClick={() => setConfiguring(true)}
          >
            <Icon name="settings" size={16} />
          </button>
          <button className="btn btn-primary" disabled={busy} onClick={() => setAdding(true)}>
            <Icon name="plus" size={16} />添加订阅
          </button>
        </div>
      </header>

      <div className="rss-layout">
        <aside className="rss-sources" aria-label="订阅源">
          <h2>订阅源</h2>
          <button
            className="rss-source"
            aria-pressed={selection.kind === 'all'}
            onClick={() => select({ kind: 'all' })}
          >
            <Icon name="inbox" size={16} />
            <span>全部文章</span>
            <small>{feeds.reduce((n, f) => n + f.unread, 0)}</small>
          </button>

          {grouped.folders.map(([folder, folderFeeds]) => {
            const collapsed = Boolean(collapsedFolders[folder]);
            const unreadCount = folderFeeds.reduce((n, f) => n + f.unread, 0);
            const selectedFolder = selection.kind === 'folder' && selection.folder === folder;
            return (
              <div key={folder} className="rss-folder-group">
                <div className="rss-folder-row" data-selected={selectedFolder}>
                  <button
                    type="button"
                    className="rss-folder-toggle"
                    aria-label={collapsed ? `展开分组 ${folder}` : `收起分组 ${folder}`}
                    aria-expanded={!collapsed}
                    onClick={() => setCollapsedFolders((prev) => ({ ...prev, [folder]: !collapsed }))}
                  >
                    <Icon name={collapsed ? 'chevronRight' : 'chevronDown'} size={12} />
                  </button>
                  <button
                    type="button"
                    className="rss-folder-select"
                    aria-pressed={selectedFolder}
                    onClick={() => select({ kind: 'folder', folder })}
                    title={folder}
                  >
                    <Icon name="folder" size={14} />
                    <span>{folder}</span>
                    <small>{unreadCount}</small>
                  </button>
                </div>
                {!collapsed && folderFeeds.map((feed) => (
                  <button
                    key={feed.id}
                    className="rss-source rss-source-nested"
                    aria-pressed={feed.id === feedId}
                    onClick={() => select({ kind: 'feed', feedId: feed.id })}
                    title={feed.title}
                  >
                    <Icon name="rss" size={14} />
                    <span>{feed.title}</span>
                    <small>{feed.unread}</small>
                  </button>
                ))}
              </div>
            );
          })}

          {grouped.ungrouped.map((feed) => (
            <button
              key={feed.id}
              className="rss-source"
              aria-pressed={feed.id === feedId}
              onClick={() => select({ kind: 'feed', feedId: feed.id })}
              title={feed.title}
            >
              <Icon name="rss" size={14} />
              <span>{feed.title}</span>
              <small>{feed.unread}</small>
            </button>
          ))}
        </aside>

        <div className="rss-content">
          {(error || view.error) && <Notice tone="error">{error || view.error?.message}</Notice>}
          {article ? (
            <Reader key={article} id={article} feeds={feeds} showImages={settings.showImages} back={() => setArticle(undefined)} />
          ) : (
            <>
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
                    <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void markScopeRead()}>
                      <Icon name="listChecks" size={14} />全部标为已读
                    </button>
                  )}
                  <button className="btn btn-secondary btn-sm" onClick={() => void refresh()} disabled={busy || !feeds.length}>
                    <Icon name="refresh" size={14} />{busy ? '刷新中…' : '刷新'}
                  </button>
                  {current && (
                    <>
                      <button
                        className="btn btn-ghost btn-icon btn-sm"
                        aria-label="编辑订阅"
                        title="编辑订阅"
                        disabled={busy}
                        onClick={() => setEditing(current)}
                      >
                        <Icon name="pencil" size={14} />
                      </button>
                      <button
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
                        onClick={() => { setFilter(mode); setLimit(60); }}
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
                      onChange={(e) => { setQuery(e.target.value); setLimit(60); }}
                    />
                    {query && (
                      <button
                        type="button"
                        className="rss-search-clear"
                        aria-label="清空搜索"
                        onClick={() => { setQuery(''); setLimit(60); }}
                      >
                        <Icon name="x" size={12} />
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div className="rss-articles">
                {items.map((item) => (
                  <button key={item.id} className="rss-item" data-read={item.read} onClick={() => open(item.id)}>
                    <span className="rss-item-title">
                      {!item.read && <i aria-label="未读" />}
                      {item.title}
                    </span>
                    <span className="rss-metadata">
                      {feedNames.get(item.feedId)} · {time(item.published ?? item.received)}
                      {item.starred && <span className="rss-starred-badge"> · 已收藏</span>}
                    </span>
                  </button>
                ))}
                {view.data?.more && (
                  <button className="btn btn-secondary btn-sm rss-more" onClick={() => setLimit(limit + 60)}>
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
            </>
          )}
        </div>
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
            <button className="btn btn-secondary" disabled={busy} onClick={() => setRemoving(undefined)}>取消</button>
            <button className="btn btn-danger" disabled={busy} onClick={() => void remove()}>移除订阅</button>
          </>}
        >
          将同时删除此订阅在本机保存的文章。
        </Dialog>
      )}
    </main>
  );
}
