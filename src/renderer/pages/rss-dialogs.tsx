import { useEffect, useState } from 'react';
import type { RssAutoRefreshMinutes, RssFeed, RssImageCacheStats, RssRetentionDays, RssSettings } from '../../contracts/rss';
import { Dialog, Notice } from '../components/ui';
import { api } from '../lib/bridge';

const rss = () => api.rss!;

export function cleanRssError(error: unknown): string {
  return String(error).replace(/^Error: (Error invoking remote method '[^']+': Error: )?/, '');
}

const AUTO_REFRESH_OPTIONS: ReadonlyArray<{ value: RssAutoRefreshMinutes; label: string }> = [
  { value: 0, label: '仅手动刷新' },
  { value: 15, label: '每 15 分钟' },
  { value: 30, label: '每 30 分钟' },
  { value: 60, label: '每 1 小时（默认）' },
  { value: 180, label: '每 3 小时' },
  { value: 360, label: '每 6 小时' },
];

const RETENTION_OPTIONS: ReadonlyArray<{ value: RssRetentionDays; label: string }> = [
  { value: 30, label: '保留最近 30 天' },
  { value: 90, label: '保留最近 90 天（默认）' },
  { value: 180, label: '保留最近 180 天' },
  { value: 0, label: '永久保留' },
];

export function AddFeedDialog({
  folders,
  added,
  close,
}: {
  folders: ReadonlyArray<string>;
  added: (id: string) => void;
  close: () => void;
}) {
  const [url, setUrl] = useState('');
  const [customTitle, setCustomTitle] = useState('');
  const [folder, setFolder] = useState('');
  const [fetchFullText, setFetchFullText] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit() {
    if (!url.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const id = await rss().add(url.trim(), {
        customTitle: customTitle.trim() || null,
        folder: folder.trim() || null,
        fetchFullText,
      });
      added(id);
    } catch (e) {
      setError(cleanRssError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title="添加订阅"
      onClose={() => { if (!busy) close(); }}
      footer={<>
        <button className="btn btn-secondary" disabled={busy} onClick={close}>取消</button>
        <button className="btn btn-primary" form="rss-add-form" disabled={!url.trim() || busy}>
          {busy ? '正在读取…' : '订阅'}
        </button>
      </>}
    >
      <form id="rss-add-form" className="rss-dialog-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <label className="field">
          订阅地址
          <input
            autoFocus
            className="input full"
            type="url"
            placeholder="https://example.com 或订阅源地址"
            required
            disabled={busy}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <span className="rss-field-hint">支持 RSS、Atom、JSON Feed 地址，也可直接粘贴博客主页自动发现。</span>
        </label>
        <label className="field">
          显示名称（选填）
          <input
            className="input full"
            type="text"
            maxLength={200}
            placeholder="留空则使用订阅源自带标题"
            disabled={busy}
            value={customTitle}
            onChange={(e) => setCustomTitle(e.target.value)}
          />
        </label>
        <label className="field">
          分组（选填）
          <input
            className="input full"
            type="text"
            list="rss-folder-suggestions"
            maxLength={80}
            placeholder="例如：技术博客、产品动态"
            disabled={busy}
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
          />
        </label>
        {folders.length > 0 && (
          <datalist id="rss-folder-suggestions">
            {folders.map((name) => <option key={name} value={name} />)}
          </datalist>
        )}
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={fetchFullText}
            disabled={busy}
            onChange={(e) => setFetchFullText(e.target.checked)}
          />
          默认提取原文全文（适合仅提供简短摘要的订阅源）
        </label>
      </form>
      {error && <Notice tone="error">{error}</Notice>}
    </Dialog>
  );
}

export function EditFeedDialog({
  feed,
  folders,
  saved,
  close,
}: {
  feed: RssFeed;
  folders: ReadonlyArray<string>;
  saved: () => void;
  close: () => void;
}) {
  const [customTitle, setCustomTitle] = useState(feed.customTitle ?? '');
  const [folder, setFolder] = useState(feed.folder ?? '');
  const [fetchFullText, setFetchFullText] = useState(feed.fetchFullText);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await rss().updateFeed(feed.id, {
        customTitle: customTitle.trim() || null,
        folder: folder.trim() || null,
        fetchFullText,
      });
      saved();
    } catch (e) {
      setError(cleanRssError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title="编辑订阅"
      description={feed.url}
      onClose={() => { if (!busy) close(); }}
      footer={<>
        <button className="btn btn-secondary" disabled={busy} onClick={close}>取消</button>
        <button className="btn btn-primary" form="rss-edit-form" disabled={busy}>
          {busy ? '保存中…' : '保存'}
        </button>
      </>}
    >
      <form id="rss-edit-form" className="rss-dialog-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <label className="field">
          显示名称
          <input
            autoFocus
            className="input full"
            type="text"
            maxLength={200}
            placeholder={feed.sourceTitle}
            disabled={busy}
            value={customTitle}
            onChange={(e) => setCustomTitle(e.target.value)}
          />
          <span className="rss-field-hint">留空将恢复为源标题「{feed.sourceTitle}」</span>
        </label>
        <label className="field">
          分组
          <input
            className="input full"
            type="text"
            list="rss-edit-folder-suggestions"
            maxLength={80}
            placeholder="留空表示不分组"
            disabled={busy}
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
          />
        </label>
        {folders.length > 0 && (
          <datalist id="rss-edit-folder-suggestions">
            {folders.map((name) => <option key={name} value={name} />)}
          </datalist>
        )}
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={fetchFullText}
            disabled={busy}
            onChange={(e) => setFetchFullText(e.target.checked)}
          />
          默认提取原文全文（打开文章时自动抓取网页正文）
        </label>
      </form>
      {error && <Notice tone="error">{error}</Notice>}
    </Dialog>
  );
}

export function RenameFolderDialog({
  folder,
  folders,
  saved,
  close,
}: {
  folder: string;
  folders: ReadonlyArray<string>;
  saved: (nextName: string) => void;
  close: () => void;
}) {
  const [name, setName] = useState(folder);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const trimmed = name.trim();

  async function submit() {
    if (!trimmed || busy) return;
    if (trimmed === folder) {
      close();
      return;
    }
    setBusy(true);
    setError('');
    try {
      await rss().renameFolder(folder, trimmed);
      saved(trimmed);
    } catch (e) {
      setError(cleanRssError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title="重命名分组"
      description={`将分组「${folder}」下的所有订阅移至新分组名称`}
      onClose={() => { if (!busy) close(); }}
      footer={<>
        <button className="btn btn-secondary" disabled={busy} onClick={close}>取消</button>
        <button className="btn btn-primary" form="rss-rename-folder-form" disabled={!trimmed || busy}>
          {busy ? '保存中…' : '保存'}
        </button>
      </>}
    >
      <form id="rss-rename-folder-form" className="rss-dialog-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <label className="field">
          分组名称
          <input
            autoFocus
            className="input full"
            type="text"
            list="rss-rename-folder-suggestions"
            maxLength={80}
            required
            disabled={busy}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <span className="rss-field-hint">若输入已有分组名称，两个分组下的订阅将自动合并。</span>
        </label>
        {folders.length > 1 && (
          <datalist id="rss-rename-folder-suggestions">
            {folders.filter((n) => n !== folder).map((n) => <option key={n} value={n} />)}
          </datalist>
        )}
      </form>
      {error && <Notice tone="error">{error}</Notice>}
    </Dialog>
  );
}

function formatCacheSize(bytes: number): string {
  if (bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export function RssSettingsDialog({
  initial,
  saved,
  close,
}: {
  initial: RssSettings;
  saved: () => void;
  close: () => void;
}) {
  const [autoRefreshMinutes, setAutoRefreshMinutes] = useState<RssAutoRefreshMinutes>(initial.autoRefreshMinutes);
  const [retentionDays, setRetentionDays] = useState<RssRetentionDays>(initial.retentionDays);
  const [showImages, setShowImages] = useState<boolean>(initial.showImages);
  const [muteText, setMuteText] = useState<string>(initial.muteKeywords.join('\n'));
  const [cacheStats, setCacheStats] = useState<RssImageCacheStats>();
  const [clearingCache, setClearingCache] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    void rss().getImageCacheStats().then(
      (stats) => { if (alive) setCacheStats(stats); },
      () => undefined,
    );
    return () => { alive = false; };
  }, []);

  async function handleClearCache() {
    if (clearingCache || busy) return;
    setClearingCache(true);
    setError('');
    try {
      const next = await rss().clearImageCache();
      setCacheStats(next);
    } catch (e) {
      setError(cleanRssError(e));
    } finally {
      setClearingCache(false);
    }
  }

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const muteKeywords = muteText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      await rss().setSettings({ autoRefreshMinutes, retentionDays, showImages, muteKeywords });
      saved();
    } catch (e) {
      setError(cleanRssError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title="RSS 阅读设置"
      onClose={() => { if (!busy) close(); }}
      footer={<>
        <button className="btn btn-secondary" disabled={busy} onClick={close}>取消</button>
        <button className="btn btn-primary" form="rss-settings-form" disabled={busy}>
          {busy ? '保存中…' : '保存设置'}
        </button>
      </>}
    >
      <form id="rss-settings-form" className="rss-dialog-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <label className="field">
          自动刷新频率
          <select
            className="input full"
            disabled={busy}
            value={autoRefreshMinutes}
            onChange={(e) => setAutoRefreshMinutes(Number(e.target.value) as RssAutoRefreshMinutes)}
          >
            {AUTO_REFRESH_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
          <span className="rss-field-hint">应用运行期间按所选间隔在后台受控并发刷新到期订阅。</span>
        </label>
        <label className="field">
          历史文章缓存保留期
          <select
            className="input full"
            disabled={busy}
            value={retentionDays}
            onChange={(e) => setRetentionDays(Number(e.target.value) as RssRetentionDays)}
          >
            {RETENTION_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
          <span className="rss-field-hint">仅自动清理超期的已读且未收藏文章；未读与收藏内容永久保留。</span>
        </label>
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={showImages}
            disabled={busy}
            onChange={(e) => setShowImages(e.target.checked)}
          />
          自动显示文章配图（经工作台安全代理加载；关闭后可按需点击加载）
        </label>
        <label className="field">
          关键词静音过滤
          <textarea
            className="input full rss-mute-textarea"
            rows={3}
            disabled={busy}
            placeholder="每行一个关键词，例如：赞助、广告、招聘"
            value={muteText}
            onChange={(e) => setMuteText(e.target.value)}
          />
          <span className="rss-field-hint">新入库的文章标题或正文包含任一关键词时将自动标为已读，仍可搜索查看。</span>
        </label>
        <div className="rss-cache-row">
          <div>
            <div className="rss-cache-title">离线图片缓存</div>
            <div className="rss-field-hint">
              {cacheStats
                ? `已缓存 ${cacheStats.count} 张图片（${formatCacheSize(cacheStats.totalBytes)} / 上限 ${formatCacheSize(cacheStats.maxBytes)}）`
                : '正在统计本地缓存占用…'}
            </div>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={busy || clearingCache || !cacheStats || cacheStats.count === 0}
            onClick={() => void handleClearCache()}
          >
            {clearingCache ? '清空中…' : '清空图片缓存'}
          </button>
        </div>
      </form>
      {error && <Notice tone="error">{error}</Notice>}
    </Dialog>
  );
}
